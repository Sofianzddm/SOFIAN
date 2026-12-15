import React from "react";
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import prisma from "@/lib/prisma";
import { Resend } from "resend";
import { render } from "@react-email/render";
import { ContratMarqueApprouveEmail } from "@/lib/emails/ContratMarqueApprouveEmail";
import { isSalesCollab } from "@/lib/contratMarqueAccess";
import { getDestinatairesNotification } from "@/lib/delegations";
import {
  findJuristesContratMarque,
  isContratMarqueExcludedNotificationEmail,
} from "@/lib/contratMarqueNotifications";
import { ContratMarqueModificationsDemandeesEmail } from "@/lib/emails/ContratMarqueModificationsDemandeesEmail";

export const runtime = "nodejs";
export const maxDuration = 60;

const DOCUSEAL_SUBMISSIONS = "https://api.docuseal.com/submissions";
const DOCUSEAL_SUBMISSIONS_PDF = "https://api.docuseal.com/submissions/pdf";
const DOCUSEAL_SIGNING_BASE = "https://docuseal.com/s";

type DocuSealSubmitterRow = {
  role?: string;
  embed_src?: string | null;
  url?: string | null;
  submission_url?: string | null;
  slug?: string | null;
  submission_id?: number;
};

function getSubmitterSigningUrl(s: DocuSealSubmitterRow): string | null {
  const raw =
    s.embed_src?.trim() ||
    s.url?.trim() ||
    s.submission_url?.trim() ||
    (s.slug?.trim() ? `${DOCUSEAL_SIGNING_BASE}/${s.slug.trim()}` : "");
  return raw && raw.startsWith("http") ? raw : null;
}

type StatutPayload = {
  statut?: "APPROUVE" | "A_MODIFIER" | "SIGNE";
  mode?: "DOCUSEAL" | "EXTERNE";
  versionId?: string;
};

function baseUrl() {
  return (process.env.NEXT_PUBLIC_BASE_URL || "https://app.glowupagence.fr").replace(/\/$/, "");
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }

    const role = session.user.role as string;
    const isAdmin = role === "ADMIN";
    const isJuriste = role === "JURISTE";
    const isHoI = role === "HEAD_OF_INFLUENCE";

    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as StatutPayload;
    const statut = body.statut;
    if (!statut || !["APPROUVE", "A_MODIFIER", "SIGNE"].includes(statut)) {
      return NextResponse.json({ error: "Statut invalide" }, { status: 400 });
    }

    const juristeCanLaunchDocuseal = isJuriste && body.mode === "DOCUSEAL";
    const juristeCanMarkExternalSigned = isJuriste && body.mode === "EXTERNE";
    if (statut === "SIGNE" && !isAdmin && !isHoI && !juristeCanLaunchDocuseal && !juristeCanMarkExternalSigned) {
      return NextResponse.json(
        { error: "Seuls ADMIN/HEAD_OF_INFLUENCE/JURISTE peuvent finaliser le statut signé selon le mode choisi." },
        { status: 403 }
      );
    }

    if ((statut === "APPROUVE" || statut === "A_MODIFIER") && !isAdmin && !isJuriste && !isHoI) {
      return NextResponse.json({ error: "Accès interdit" }, { status: 403 });
    }

    if (isJuriste && statut === "A_MODIFIER") {
      const collabCheck = await prisma.collaboration.findUnique({
        where: { id },
        select: { contratMarqueVersionActuelle: true },
      });
      const currentVer = collabCheck?.contratMarqueVersionActuelle
        ? await prisma.contratMarqueVersion.findFirst({
            where: { collaborationId: id, numero: collabCheck.contratMarqueVersionActuelle },
          })
        : null;
      const whereAnnot: {
        collaborationId: string;
        OR?: ({ versionId: string | null } | { versionId: string })[];
        versionId?: string;
      } = { collaborationId: id };
      if (currentVer) {
        if (currentVer.numero === 1) {
          whereAnnot.OR = [{ versionId: currentVer.id }, { versionId: null }];
        } else {
          whereAnnot.versionId = currentVer.id;
        }
      }
      const n = await prisma.contratMarqueAnnotation.count({ where: whereAnnot });
      if (n === 0) {
        return NextResponse.json(
          { error: "Ajoutez au moins une annotation avant de demander des modifications." },
          { status: 400 }
        );
      }
    }

    let docusealSubmissionId: string | undefined;
    let docusealSigningUrl: string | undefined;
    if (statut === "SIGNE" && body.mode === "DOCUSEAL") {
      const docusealKey = process.env.DOCUSEAL_API_KEY?.trim();
      const juristeEmail =
        (session.user.email && String(session.user.email).trim()) ||
        process.env.AGENCE_SIGNATURE_EMAIL?.trim();
      const missing: string[] = [];
      if (!docusealKey) missing.push("DOCUSEAL_API_KEY");
      if (!juristeEmail) missing.push("SESSION_USER_EMAIL (ou AGENCE_SIGNATURE_EMAIL)");
      if (!docusealKey || !juristeEmail) {
        return NextResponse.json(
          {
            error: `Configuration DocuSeal incomplète: ${missing.join(", ")}`,
            missing,
          },
          { status: 503 }
        );
      }

      const collabDs = await prisma.collaboration.findUnique({
        where: { id },
        include: {
          talent: {
            select: {
              prenom: true,
              nom: true,
              raisonSociale: true,
              siret: true,
              adresse: true,
              codePostal: true,
              ville: true,
              pays: true,
            },
          },
          marque: { select: { nom: true } },
          livrables: { orderBy: { createdAt: "asc" } },
        },
      });
      if (!collabDs) {
        return NextResponse.json({ error: "Collaboration non trouvée" }, { status: 404 });
      }
      if (!collabDs.contratMarquePdfUrl?.trim()) {
        return NextResponse.json(
          { error: "Aucun PDF contrat disponible pour la signature électronique." },
          { status: 400 }
        );
      }

      const pdfRes = await fetch(collabDs.contratMarquePdfUrl);
      if (!pdfRes.ok) {
        return NextResponse.json(
          { error: "Impossible de récupérer le PDF contrat pour DocuSeal." },
          { status: 502 }
        );
      }
      const pdfArrayBuffer = await pdfRes.arrayBuffer();
      const pdfBase64 = Buffer.from(pdfArrayBuffer).toString("base64");

      const docusealRes = await fetch(DOCUSEAL_SUBMISSIONS_PDF, {
        method: "POST",
        headers: {
          "X-Auth-Token": docusealKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: `Contrat marque ${collabDs.reference}`,
          send_email: false,
          documents: [
            {
              name: "contrat-marque",
              file: pdfBase64,
              fields: [
                {
                  name: "Signature Juriste",
                  type: "signature",
                  role: "Juriste",
                  required: true,
                  areas: [
                    {
                      page: 1,
                      x: 0.62,
                      y: 0.9,
                      w: 0.3,
                      h: 0.06,
                    },
                  ],
                },
              ],
            },
          ],
          submitters: [
            {
              email: juristeEmail,
              role: "Juriste",
              name: session.user.name?.trim() || "Juriste Glow Up",
              order: 1,
            },
          ],
        }),
      });
      if (!docusealRes.ok) {
        const err = await docusealRes.text();
        return NextResponse.json(
          { error: `DocuSeal: ${err || docusealRes.statusText}` },
          { status: 502 }
        );
      }
      const d = await docusealRes.json();
      const rows = (Array.isArray(d) ? d : []) as DocuSealSubmitterRow[];
      const first = rows[0] ?? null;
      docusealSubmissionId = first?.submission_id != null ? String(first.submission_id) : undefined;
      if (!docusealSubmissionId) {
        return NextResponse.json({ error: "Réponse DocuSeal invalide" }, { status: 502 });
      }
      docusealSigningUrl = getSubmitterSigningUrl(
        rows.find((r) => r.role === "Juriste") ?? first ?? {}
      ) ?? undefined;
    }

    const data: {
      contratMarqueStatut: string;
      contratMarqueApprouveAt?: Date;
      contratMarqueSigneAt?: Date;
      contratMarqueMode?: string;
      contratSubmissionId?: string;
      contratMarqueSubmissionId?: string;
    } = { contratMarqueStatut: statut };
    if (statut === "APPROUVE") {
      data.contratMarqueApprouveAt = new Date();
    }
    if (statut === "SIGNE") {
      data.contratMarqueSigneAt = new Date();
      data.contratMarqueMode = body.mode ?? "EXTERNE";
      if (docusealSubmissionId) {
        data.contratSubmissionId = docusealSubmissionId;
        data.contratMarqueSubmissionId = docusealSubmissionId;
      }
    }

    const collabBefore = await prisma.collaboration.findUnique({
      where: { id },
      include: {
        talent: { select: { id: true, prenom: true, nom: true, managerId: true } },
        marque: { select: { nom: true } },
        accountManager: { select: { role: true } },
      },
    });
    if (!collabBefore) {
      return NextResponse.json({ error: "Collaboration non trouvée" }, { status: 404 });
    }

    if (body.versionId) {
      const ver = await prisma.contratMarqueVersion.findFirst({
        where: { id: body.versionId, collaborationId: id },
      });
      if (!ver) {
        return NextResponse.json({ error: "Version introuvable" }, { status: 404 });
      }
      await prisma.contratMarqueVersion.update({
        where: { id: body.versionId },
        data: {
          statut,
          ...(statut === "APPROUVE" ? { approuveAt: new Date() } : {}),
          ...(statut === "A_MODIFIER" ? { modifDemandeAt: new Date() } : {}),
        },
      });
    }

    await prisma.collaboration.update({
      where: { id },
      data,
    });

    const label = `${collabBefore.talent.prenom} ${collabBefore.talent.nom} x ${collabBefore.marque.nom}`;
    const reviewPath = `/collaborations/${id}/contrat-marque`;
    const isHeadOfSalesCollab = isSalesCollab(collabBefore);
    const destTmIds = isHeadOfSalesCollab
      ? []
      : await getDestinatairesNotification(collabBefore.talent.id);

    if (statut === "APPROUVE") {
      const juristes = await findJuristesContratMarque();
      const recipientIds = new Map<string, string>();
      juristes.forEach((j) => recipientIds.set(j.id, j.id));
      for (const destId of destTmIds) recipientIds.set(destId, destId);

      const notifs = [...recipientIds.keys()].map((userId) =>
        prisma.notification.create({
          data: {
            userId,
            type: "CONTRAT_MARQUE_APPROUVE",
            titre: "✅ Contrat approuvé — signature requise",
            message: `${label} — Contrat approuvé par le juriste, signature requise.`,
            lien: reviewPath,
            collabId: id,
          },
        })
      );
      await Promise.all(notifs);

      const resendKey = process.env.RESEND_API_KEY?.trim();
      if (resendKey) {
        const resend = new Resend(resendKey);
        const reviewUrl = `${baseUrl()}${reviewPath}`;
        const html = await render(
          React.createElement(ContratMarqueApprouveEmail, {
            talentMarqueLabel: label,
            reviewUrl,
          })
        );
        const emailsOut: string[] = [];
        const seen = new Set<string>();
        const push = (raw: string | null | undefined) => {
          const e = raw?.trim();
          if (!e || isContratMarqueExcludedNotificationEmail(e)) return;
          const k = e.toLowerCase();
          if (seen.has(k)) return;
          seen.add(k);
          emailsOut.push(e);
        };
        for (const j of juristes) push(j.email);
        if (destTmIds.length > 0) {
          const tms = await prisma.user.findMany({
            where: { id: { in: destTmIds } },
            select: { email: true },
          });
          for (const tm of tms) push(tm.email);
        }
        for (const to of emailsOut) {
          try {
            await resend.emails.send({
              from: "Glow Up <contrat@glowupagence.fr>",
              to,
              subject: `✅ Contrat approuvé — ${label}`,
              html,
            });
          } catch (err) {
            console.error("Erreur envoi email approbation contrat marque:", to, err);
          }
        }
      }
    }

    if (statut === "A_MODIFIER") {
      if (isHeadOfSalesCollab) {
        console.info("POST contrat-marque/statut A_MODIFIER: notif TM ignorée (collab HEAD_OF_SALES)");
      } else if (destTmIds.length === 0) {
        console.warn("POST contrat-marque/statut A_MODIFIER: pas de TM / relai sur le talent");
      } else {
        await prisma.notification.createMany({
          data: destTmIds.map((userId) => ({
            userId,
            type: "CONTRAT_MARQUE_MODIFICATIONS",
            titre: "⚠️ Modifications demandées sur le contrat marque",
            message: `${label} — Le juriste demande des modifications.`,
            lien: reviewPath,
            collabId: id,
          })),
        });
      }

      const resendKeyModif = process.env.RESEND_API_KEY?.trim();
      if (resendKeyModif && destTmIds.length > 0) {
        const tmUsers = await prisma.user.findMany({
          where: { id: { in: destTmIds } },
          select: { email: true },
        });
        const resendModif = new Resend(resendKeyModif);
        const reviewUrlModif = `${baseUrl()}${reviewPath}`;
        const htmlModif = await render(
          React.createElement(ContratMarqueModificationsDemandeesEmail, {
            talentMarqueLabel: label,
            reviewUrl: reviewUrlModif,
          })
        );
        const seenModif = new Set<string>();
        for (const tmUser of tmUsers) {
          const to = tmUser.email?.trim();
          if (!to || isContratMarqueExcludedNotificationEmail(to)) continue;
          const k = to.toLowerCase();
          if (seenModif.has(k)) continue;
          seenModif.add(k);
          try {
            await resendModif.emails.send({
              from: "Glow Up <contrat@glowupagence.fr>",
              to,
              subject: `⚠️ Modifications demandées — contrat marque (${label})`,
              html: htmlModif,
            });
          } catch (err) {
            console.error("Erreur envoi email modifications contrat marque:", to, err);
          }
        }
      }
    }

    return NextResponse.json({
      success: true,
      submissionId: docusealSubmissionId ?? null,
      signingUrl: docusealSigningUrl ?? null,
    });
  } catch (error) {
    console.error("POST contrat-marque/statut:", error);
    const message = error instanceof Error ? error.message : "Erreur inconnue";
    return NextResponse.json(
      { error: `Erreur lors de la mise à jour du statut: ${message}` },
      { status: 500 }
    );
  }
}
