// POST /api/webhooks/docuseal — Réception des événements DocuSeal (signature complétée, etc.)
import React from "react";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { Resend } from "resend";
import { render } from "@react-email/render";
import { SignatureCompletedEmail } from "@/lib/emails/SignatureCompletedEmail";
import { ContratGlowUpEmail } from "@/lib/emails/ContratGlowUpEmail";
import { DocumentSigneEmail } from "@/lib/emails/DocumentSigneEmail";
import {
  getAgenceSignatureEmail,
  getAgenceSignatureName,
  isAgenceSubmitter,
} from "@/lib/agence-signature";
import { fetchDocusealSignedPdf } from "@/lib/docuseal-signed-pdf";
import { v2 as cloudinary, type UploadApiResponse } from "cloudinary";

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

function uploadPdfBufferToCloudinary(
  buffer: Buffer,
  options: { folder: string; public_id: string }
): Promise<UploadApiResponse> {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: options.folder,
        public_id: options.public_id,
        resource_type: "auto",
      },
      (error, result) => {
        if (error || !result) {
          reject(error ?? new Error("Upload Cloudinary échoué"));
          return;
        }
        resolve(result);
      }
    );
    stream.end(buffer);
  });
}

type DocuSealPayload = {
  event_type?: string;
  event_name?: string;
  submission?: { id?: number };
  id?: number;
  submission_id?: number;
  data?: {
    id?: number;
    submission_id?: number;
    submission?: { id?: number };
    submitters?: Array<{ email?: string; name?: string; role?: string }>;
    documents?: Array<{ url?: string }>;
    audit_log_url?: string;
  };
  document_url?: string;
  documents?: Array<{ url?: string }>;
  submitter?: { email?: string };
  submitters?: Array<{ email?: string; completed_at?: string }>;
};

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => ({}))) as DocuSealPayload;

  console.log("WEBHOOK RECU", body.event_type ?? body.event_name ?? "(absent)");
  console.log("=== DOCUSEAL WEBHOOK ===");
  console.log("event_type:", body.event_type ?? body.event_name ?? "(absent)");
  console.log("body complet:", JSON.stringify(body, null, 2));

  // Retourner 200 immédiatement pour éviter retry DocuSeal (traitement en arrière-plan)
  processDocuSealWebhook(body).catch((err) =>
    console.error("DocuSeal webhook processing error:", err)
  );
  return NextResponse.json({ received: true }, { status: 200 });
}

async function processDocuSealWebhook(body: DocuSealPayload) {
  try {
    const eventType = body.event_type ?? body.event_name ?? "";
    const isFormCompleted = eventType === "form.completed";
    const isSubmissionCompleted =
      eventType === "submission.completed" || eventType === "SubmissionCompleted";
    const isCompleted = isFormCompleted || isSubmissionCompleted;

    if (!isCompleted) {
      console.log("DocuSeal webhook: event ignoré", eventType);
      return;
    }

    // ——— submission.completed : flow dédié (body.data.id = ID submission DocuSeal = signatureSubmissionId en DB) ———
    if (isSubmissionCompleted) {
      // Ne pas utiliser body.data.submitters[].id (ID signataire) — uniquement body.data.id (ID submission)
      const submissionId =
        body.data?.id != null ? String(body.data.id) : null;

      if (!submissionId) {
        console.warn("Webhook DocuSeal: submission.completed sans body.data.id (requis pour signatureSubmissionId)", body);
        return;
      }

      try {
        const document = await prisma.document.findFirst({
          where: { signatureSubmissionId: submissionId },
          include: {
            collaboration: {
              include: { talent: true, marque: true },
            },
          },
        });

        if (!document) {
          const collabContrat = await prisma.collaboration.findFirst({
            where: { contratSubmissionId: submissionId },
          });
          if (collabContrat) {
            const now = new Date();
            const signedDocumentUrl =
              body.data?.documents?.[0]?.url ??
              body.document_url?.trim() ??
              body.documents?.[0]?.url?.trim() ??
              null;
            await prisma.collaboration.update({
              where: { id: collabContrat.id },
              data: {
                contratStatut: "SIGNE",
                contratSigneAt: now,
                ...(collabContrat.contratTalentSigneAt == null
                  ? { contratTalentSigneAt: now }
                  : {}),
              },
            });
            console.log(
              "Collaboration contrat: submission.completed → SIGNE",
              collabContrat.id
            );
            const titre =
              collabContrat.contratTitre?.trim() ||
              `Contrat collaboration ${collabContrat.reference}`;
            await envoyerEmailsDocumentSigneComplet({
              submissionId,
              body,
              titre,
              signedDocumentUrl,
              kind: "contrat",
            }).catch((err) =>
              console.error("Collaboration contrat: erreur email PDF signé", err)
            );
          } else if (await handleContratMarqueCompleted(submissionId, body)) {
            // Contrat marque → SIGNE
          } else if (await handleTalentContratCompleted(submissionId, body)) {
            // Contrat talent (fiche talent) marqué SIGNE
          } else if (await handleSignatureDocumentCompleted(submissionId, body)) {
            // Document entreprise (hub /signatures) marqué SIGNE
          } else if (await handleRhTimesheetCompleted(submissionId, body)) {
            // Feuille de temps RH → SIGNED
          } else {
            console.log(
              "Document non trouvé pour submission:",
              body.data?.id ?? submissionId
            );
          }
          return;
        }
        console.log("DOCUMENT TROUVE", document.id);

        const signedDocumentUrl =
          body.data?.documents?.[0]?.url ??
          body.document_url?.trim() ??
          body.documents?.[0]?.url?.trim();
        const now = new Date();

        await prisma.document.update({
          where: { id: document.id },
          data: {
            signatureStatus: "SIGNED",
            signatureSignedAt: now,
            ...(signedDocumentUrl ? { signedDocumentUrl } : {}),
            signaturesCount: 2,
          },
        });
        console.log("DOCUMENT MIS A JOUR");

        const emails = (body.data?.submitters ?? body.submitters ?? [])
          .map((s: { email?: string }) => s?.email?.trim())
          .filter((e): e is string => !!e);
        console.log("=== ENVOI EMAIL CONFIRMATION ===");
        console.log("destinataires:", emails);

        const fromEmail = process.env.RESEND_FROM_EMAIL?.trim();
        const resendKey = process.env.RESEND_API_KEY;
        if (!resendKey || !fromEmail) {
          console.warn(
            "Webhook DocuSeal: RESEND_API_KEY ou RESEND_FROM_EMAIL manquant (vérifier Vercel → Settings → Environment Variables), email non envoyé"
          );
          return;
        }
        if (emails.length === 0) {
          console.warn("Webhook DocuSeal: aucun destinataire (body.data.submitters vide), email non envoyé");
          return;
        }

        const talent = document.collaboration?.talent;
        const marque = document.collaboration?.marque;
        const finalSignedUrl =
          signedDocumentUrl ??
          (document as { signedDocumentUrl?: string | null }).signedDocumentUrl ??
          (document.collaborationId && process.env.NEXT_PUBLIC_BASE_URL
            ? `${String(process.env.NEXT_PUBLIC_BASE_URL).replace(/\/$/, "")}/collaborations/${document.collaborationId}`
            : "#");
        const montantHT = Number((document as { montantHT?: unknown }).montantHT) ?? 0;
        const talentNomFull = [talent?.prenom, talent?.nom].filter(Boolean).join(" ") || "";
        const locale = (document as { langueDocument?: string }).langueDocument === "en" ? "en" : "fr";
        const clientSubmitter = body.data?.submitters?.find((s) => s.role === "Client");
        const signerName = clientSubmitter?.name?.trim() ?? (locale === "en" ? "you" : "vous");

        let html: string;
        try {
          html = await render(
            React.createElement(SignatureCompletedEmail, {
              signerName,
              documentReference: document.reference,
              talentNom: talentNomFull,
              marqueNom: marque?.nom ?? "",
              montantHT,
              signedDocumentUrl: finalSignedUrl,
              auditLogUrl: body.data?.audit_log_url ?? undefined,
              locale,
            })
          );
          console.log("HTML généré, longueur:", html.length);
        } catch (err) {
          console.error("Erreur render React Email:", err);
          throw err;
        }

        const resend = new Resend(resendKey);
        const sendResult = await resend.emails.send({
          from: fromEmail.includes("<") ? fromEmail : `Glow Up Agence <${fromEmail}>`,
          to: emails,
          subject:
            locale === "en"
              ? `Quote ${document.reference} signed - ${talent?.prenom ?? ""} x ${marque?.nom ?? ""}`
              : `Devis ${document.reference} signé - ${talent?.prenom ?? ""} x ${marque?.nom ?? ""}`,
          html,
        });

        if (sendResult.error) {
          console.error("Webhook DocuSeal: Resend a retourné une erreur:", sendResult.error);
        } else {
          console.log("EMAIL ENVOYE");
          console.log("Webhook DocuSeal: email confirmation envoyé avec succès");
        }
      } catch (err) {
        console.error("Webhook DocuSeal: erreur traitement submission.completed", err);
      }
      return;
    }

    // ——— form.completed / form.started / form.viewed : body.data.id = ID submitter ❌, body.data.submission_id = ID submission ✅ ———
    const submissionIdRaw = body.data?.submission_id ?? body.data?.submission?.id;
    const submissionId = submissionIdRaw != null ? String(submissionIdRaw) : null;

    if (!submissionId) {
      console.warn("Webhook DocuSeal: submission id manquant (body.data.submission_id ou body.data.submission.id)", body);
      return;
    }

    const document = await prisma.document.findFirst({
      where: { signatureSubmissionId: submissionId },
      select: { id: true, createdById: true, signaturesTotal: true },
    });

    if (!document) {
      const collabContrat = await prisma.collaboration.findFirst({
        where: { contratSubmissionId: submissionId },
        include: {
          talent: { select: { prenom: true, nom: true } },
          marque: { select: { nom: true } },
        },
      });
      if (collabContrat) {
        const submittersRaw = body.submitters ?? body.data?.submitters ?? [];
        const submitters = submittersRaw as Array<{
          completed_at?: string | null;
          status?: string;
        }>;
        const completedCount = submitters.filter((s) => {
          const hasCompletedAt = !!(s.completed_at && String(s.completed_at).trim());
          return hasCompletedAt || s.status === "completed";
        }).length;
        // Upload libre : N signataires stockés ; template classique = 2 (Talent + Agence)
        const storedSigners = Array.isArray(collabContrat.contratSignataires)
          ? collabContrat.contratSignataires.length
          : 0;
        const totalSignataires =
          storedSigners > 0
            ? storedSigners
            : submitters.length > 0
              ? submitters.length
              : 2;
        const current = collabContrat.contratStatut;
        let nextStatut = current;
        if (completedCount >= totalSignataires) nextStatut = "SIGNE";
        else if (completedCount >= 1) {
          nextStatut =
            totalSignataires <= 1 ? "SIGNE" : "EN_ATTENTE_AGENCE";
        } else {
          if (current === "EN_ATTENTE_TALENT") {
            nextStatut =
              totalSignataires <= 1 ? "SIGNE" : "EN_ATTENTE_AGENCE";
          } else if (current === "EN_ATTENTE_AGENCE") nextStatut = "SIGNE";
        }
        const now = new Date();
        await prisma.collaboration.update({
          where: { id: collabContrat.id },
          data: {
            contratStatut: nextStatut,
            ...(nextStatut === "EN_ATTENTE_AGENCE" && !collabContrat.contratTalentSigneAt
              ? { contratTalentSigneAt: now }
              : {}),
            ...(nextStatut === "SIGNE"
              ? {
                  contratSigneAt: now,
                  ...(!collabContrat.contratTalentSigneAt ? { contratTalentSigneAt: now } : {}),
                }
              : {}),
          },
        });
        console.log("Collaboration contrat: form.completed", {
          submissionId,
          completedCount,
          nextStatut,
        });
        // Talent a signé → envoyer le lien de signature à contrat@ (comme pour TalentContrat)
        if (nextStatut === "EN_ATTENTE_AGENCE" && current !== "EN_ATTENTE_AGENCE") {
          const titre =
            `Contrat ${collabContrat.talent.prenom} ${collabContrat.talent.nom} x ${collabContrat.marque.nom}`.trim();
          await envoyerLienSignatureAgence(submissionId, titre).catch((err) =>
            console.error("Collaboration contrat: erreur envoi lien agence", err)
          );
        }
      } else if (await handleContratMarqueFormCompleted(submissionId, body)) {
        // Contrat marque : reste EN_SIGNATURE jusqu'à completion totale
      } else if (await handleTalentContratFormCompleted(submissionId, body)) {
        // Contrat talent (fiche talent) : statut avancé
      } else if (await handleSignatureDocumentFormCompleted(submissionId, body)) {
        // Document entreprise (hub /signatures) : compteur signatures
      } else if (await handleRhTimesheetCompleted(submissionId, body)) {
        // Feuille de temps RH (1 signataire) → SIGNED
      } else {
        console.log(
          "DocuSeal webhook: document non trouvé pour submissionId",
          submissionId
        );
      }
      return;
    }

    const systemUserId =
      document.createdById ??
      (await prisma.user.findFirst({ where: { role: "ADMIN" }, select: { id: true } }))?.id;

    if (!systemUserId) {
      console.error("Webhook DocuSeal: aucun userId pour DocumentEvent");
      return;
    }

    const documentUrl =
      body.document_url?.trim() ||
      body.data?.documents?.[0]?.url?.trim() ||
      (Array.isArray(body.documents) && body.documents[0]?.url ? body.documents[0].url.trim() : undefined);
    const submitters = body.submitters ?? body.data?.submitters ?? [];
    const signerEmail =
      body.submitter?.email?.trim() ||
      (Array.isArray(submitters) && submitters.length > 0
        ? submitters.find((s: { email?: string }) => s.email)?.email?.trim()
        : undefined);

    const now = new Date();
    const updateData: {
      signedDocumentUrl?: string;
      signaturesCount?: number | { increment: number };
    } = {};
    if (documentUrl) updateData.signedDocumentUrl = documentUrl;
    updateData.signaturesCount = { increment: 1 };

    try {
      await prisma.document.update({
        where: { id: document.id },
        data: updateData,
      });
    } catch (err) {
      console.error("Webhook DocuSeal: erreur update document (form.completed)", err);
      return;
    }
    // Un événement "Signé par [email]" par form.completed (un signataire a signé) ; pas d’event en double sur submission.completed
    const eventDescription = signerEmail ? `Signé par ${signerEmail}` : "Document signé électroniquement";
    try {
      await prisma.documentEvent.create({
        data: {
          documentId: document.id,
          type: "SIGNED",
          description: eventDescription,
          userId: systemUserId,
        },
      });
    } catch (err) {
      console.error("Webhook DocuSeal: erreur création DocumentEvent", err);
    }

    console.log("DocuSeal webhook: traitement form.completed OK, document.id =", document.id);
  } catch (error) {
    console.error("Erreur webhook DocuSeal (traitement):", error);
  }
}

// ============================================
// Contrats talent (fiche talent) — TalentContrat
// ============================================

/** submission.completed → contrat talent SIGNE (+ PDF signé). Renvoie true si un contrat a matché. */
async function handleRhTimesheetCompleted(
  submissionId: string,
  body: DocuSealPayload
): Promise<boolean> {
  const { completeTimesheetFromDocuSeal } = await import(
    "@/lib/rh/timesheet-docuseal"
  );
  const signedPdfUrl =
    body.data?.documents?.[0]?.url ??
    body.document_url?.trim() ??
    body.documents?.[0]?.url?.trim() ??
    null;
  const signerName =
    body.data?.submitters?.find((s) => s.role === "Collaborateur")?.name ||
    body.data?.submitters?.[0]?.name ||
    null;
  const updated = await completeTimesheetFromDocuSeal({
    submissionId,
    signedPdfUrl,
    signatureName: signerName,
  });
  if (updated) {
    console.log("RH timesheet DocuSeal → SIGNED", updated.id, submissionId);
    return true;
  }
  return false;
}

async function handleTalentContratCompleted(
  submissionId: string,
  body: DocuSealPayload
): Promise<boolean> {
  const contrat = await prisma.talentContrat.findFirst({
    where: { submissionId },
  });
  if (!contrat) return false;

  const signedDocumentUrl =
    body.data?.documents?.[0]?.url ??
    body.document_url?.trim() ??
    body.documents?.[0]?.url?.trim();
  const now = new Date();

  await prisma.talentContrat.update({
    where: { id: contrat.id },
    data: {
      statut: "SIGNE",
      signeAt: now,
      ...(contrat.talentSigneAt == null ? { talentSigneAt: now } : {}),
      ...(signedDocumentUrl ? { signedDocumentUrl } : {}),
    },
  });
  console.log("TalentContrat: submission.completed → SIGNE", contrat.id);

  await envoyerEmailsDocumentSigneComplet({
    submissionId,
    body,
    titre: contrat.titre,
    signedDocumentUrl,
    kind: "contrat",
  }).catch((err) =>
    console.error("TalentContrat: erreur email PDF signé", err)
  );

  return true;
}

/**
 * form.completed → avance le statut du contrat talent
 * (EN_ATTENTE_TALENT → EN_ATTENTE_AGENCE → SIGNE) et envoie son lien
 * de signature à l'agence quand c'est son tour. Renvoie true si un contrat a matché.
 */
async function handleTalentContratFormCompleted(
  submissionId: string,
  body: DocuSealPayload
): Promise<boolean> {
  const contrat = await prisma.talentContrat.findFirst({
    where: { submissionId },
    include: { talent: { select: { prenom: true, nom: true } } },
  });
  if (!contrat) return false;

  const submittersRaw = body.submitters ?? body.data?.submitters ?? [];
  const submitters = submittersRaw as Array<{
    completed_at?: string | null;
    status?: string;
  }>;
  const completedCount = submitters.filter((s) => {
    const hasCompletedAt = !!(s.completed_at && String(s.completed_at).trim());
    return hasCompletedAt || s.status === "completed";
  }).length;

  const totalSignataires = contrat.avecSignatureAgence ? 2 : 1;
  const current = contrat.statut;
  let nextStatut = current;
  if (completedCount >= totalSignataires) nextStatut = "SIGNE";
  else if (completedCount >= 1) nextStatut = "EN_ATTENTE_AGENCE";
  else {
    if (current === "EN_ATTENTE_TALENT") {
      nextStatut = totalSignataires === 1 ? "SIGNE" : "EN_ATTENTE_AGENCE";
    } else if (current === "EN_ATTENTE_AGENCE") {
      nextStatut = "SIGNE";
    }
  }

  const now = new Date();
  await prisma.talentContrat.update({
    where: { id: contrat.id },
    data: {
      statut: nextStatut,
      ...(nextStatut !== "EN_ATTENTE_TALENT" && !contrat.talentSigneAt
        ? { talentSigneAt: now }
        : {}),
      ...(nextStatut === "SIGNE" ? { signeAt: now } : {}),
    },
  });
  console.log("TalentContrat: form.completed", { submissionId, completedCount, nextStatut });

  // Le talent a signé → envoyer son lien de signature à l'agence (email branded)
  if (nextStatut === "EN_ATTENTE_AGENCE" && current !== "EN_ATTENTE_AGENCE") {
    await envoyerLienSignatureAgence(submissionId, contrat.titre).catch((err) =>
      console.error("TalentContrat: erreur envoi lien agence", err)
    );
  }
  return true;
}

// ============================================
// Contrat marque — Collaboration.contratMarqueSubmissionId
// ============================================

async function depositContratMarqueSignedPdfFromDocuseal(
  collab: {
    id: string;
    reference: string;
    contratMarquePdfUrl: string | null;
    contratMarqueVersionActuelle: number | null;
    contratMarquePdfOfficielSigneDeposeAt: Date | null;
  },
  submissionId: string
): Promise<string | null> {
  if (collab.contratMarquePdfOfficielSigneDeposeAt) {
    return collab.contratMarquePdfUrl;
  }

  const fetched = await fetchDocusealSignedPdf(submissionId);
  if (!fetched.ok) {
    console.error("Contrat marque: fetch PDF DocuSeal échoué", fetched.error);
    return null;
  }

  const uploaded = await uploadPdfBufferToCloudinary(fetched.buffer, {
    folder: "glowup-contrats-marques",
    public_id: `${collab.reference}-signe-${Date.now()}`,
  });
  const url = uploaded.secure_url;
  const lastVersion = await prisma.contratMarqueVersion.findFirst({
    where: { collaborationId: collab.id },
    orderBy: { numero: "desc" },
  });
  const oldPdfUrl = collab.contratMarquePdfUrl?.trim() ?? "";

  const newVersion = await prisma.$transaction(async (tx) => {
    if (lastVersion) {
      return tx.contratMarqueVersion.create({
        data: {
          collaborationId: collab.id,
          numero: lastVersion.numero + 1,
          pdfUrl: url,
          statut: "SIGNE",
        },
      });
    }
    if (oldPdfUrl) {
      const v1 = await tx.contratMarqueVersion.create({
        data: {
          collaborationId: collab.id,
          numero: 1,
          pdfUrl: oldPdfUrl,
          statut: "SIGNE",
        },
      });
      await tx.contratMarqueAnnotation.updateMany({
        where: { collaborationId: collab.id, versionId: null },
        data: { versionId: v1.id },
      });
      return tx.contratMarqueVersion.create({
        data: {
          collaborationId: collab.id,
          numero: 2,
          pdfUrl: url,
          statut: "SIGNE",
        },
      });
    }
    return tx.contratMarqueVersion.create({
      data: {
        collaborationId: collab.id,
        numero: 1,
        pdfUrl: url,
        statut: "SIGNE",
      },
    });
  });

  await prisma.collaboration.update({
    where: { id: collab.id },
    data: {
      contratMarquePdfUrl: url,
      contratMarqueVersionActuelle: newVersion.numero,
      contratMarquePdfOfficielSigneDeposeAt: new Date(),
    },
  });
  console.log("Contrat marque: PDF officiel signé déposé depuis DocuSeal", collab.id);
  return url;
}

async function handleContratMarqueCompleted(
  submissionId: string,
  body: DocuSealPayload
): Promise<boolean> {
  const collab = await prisma.collaboration.findFirst({
    where: {
      OR: [
        { contratMarqueSubmissionId: submissionId },
        { contratSubmissionId: submissionId },
      ],
    },
    include: {
      talent: { select: { prenom: true, nom: true } },
      marque: { select: { nom: true } },
    },
  });
  if (!collab) return false;

  let signedDocumentUrl =
    body.data?.documents?.[0]?.url ??
    body.document_url?.trim() ??
    body.documents?.[0]?.url?.trim() ??
    null;
  const now = new Date();
  const currentVer = collab.contratMarqueVersionActuelle
    ? await prisma.contratMarqueVersion.findFirst({
        where: {
          collaborationId: collab.id,
          numero: collab.contratMarqueVersionActuelle,
        },
      })
    : null;
  if (currentVer) {
    await prisma.contratMarqueVersion.update({
      where: { id: currentVer.id },
      data: { statut: "SIGNE" },
    });
  }
  await prisma.collaboration.update({
    where: { id: collab.id },
    data: {
      contratMarqueStatut: "SIGNE",
      contratMarqueSigneAt: now,
      contratMarqueMode: "DOCUSEAL",
    },
  });
  console.log("Contrat marque: submission.completed → SIGNE", collab.id);

  // Dépose automatiquement le PDF officiel (évite le lien console DocuSeal → Not authorized)
  try {
    const depositedUrl = await depositContratMarqueSignedPdfFromDocuseal(collab, submissionId);
    if (depositedUrl) signedDocumentUrl = depositedUrl;
  } catch (err) {
    console.error("Contrat marque: dépôt auto PDF signé échoué", err);
  }

  const titre = `Contrat marque — ${collab.talent.prenom} ${collab.talent.nom} x ${collab.marque.nom}`;
  await envoyerEmailsDocumentSigneComplet({
    submissionId,
    body,
    titre,
    signedDocumentUrl,
    kind: "document",
  }).catch((err) => console.error("Contrat marque: erreur email PDF signé", err));

  return true;
}

async function handleContratMarqueFormCompleted(
  submissionId: string,
  body: DocuSealPayload
): Promise<boolean> {
  const collab = await prisma.collaboration.findFirst({
    where: {
      OR: [
        { contratMarqueSubmissionId: submissionId },
        { contratSubmissionId: submissionId },
      ],
    },
  });
  if (!collab) return false;

  const submittersRaw = body.submitters ?? body.data?.submitters ?? [];
  const submitters = submittersRaw as Array<{
    completed_at?: string | null;
    status?: string;
  }>;
  const completedCount = submitters.filter((s) => {
    const hasCompletedAt = !!(s.completed_at && String(s.completed_at).trim());
    return hasCompletedAt || s.status === "completed";
  }).length;
  const storedSigners = Array.isArray(collab.contratMarqueSignataires)
    ? collab.contratMarqueSignataires.length
    : 0;
  const total =
    storedSigners > 0 ? storedSigners : submitters.length > 0 ? submitters.length : 1;

  if (completedCount >= total) {
    const now = new Date();
    const currentVer = collab.contratMarqueVersionActuelle
      ? await prisma.contratMarqueVersion.findFirst({
          where: {
            collaborationId: collab.id,
            numero: collab.contratMarqueVersionActuelle,
          },
        })
      : null;
    if (currentVer) {
      await prisma.contratMarqueVersion.update({
        where: { id: currentVer.id },
        data: { statut: "SIGNE" },
      });
    }
    await prisma.collaboration.update({
      where: { id: collab.id },
      data: {
        contratMarqueStatut: "SIGNE",
        contratMarqueSigneAt: now,
        contratMarqueMode: "DOCUSEAL",
      },
    });
  }
  console.log("Contrat marque: form.completed", {
    submissionId,
    completedCount,
    total,
  });
  return true;
}

// ============================================
// Documents entreprise (hub /signatures) — SignatureDocument
// ============================================

async function handleSignatureDocumentCompleted(
  submissionId: string,
  body: DocuSealPayload
): Promise<boolean> {
  const document = await prisma.signatureDocument.findFirst({
    where: { submissionId },
  });
  if (!document) return false;

  const signedDocumentUrl =
    body.data?.documents?.[0]?.url ??
    body.document_url?.trim() ??
    body.documents?.[0]?.url?.trim();
  const now = new Date();

  await prisma.signatureDocument.update({
    where: { id: document.id },
    data: {
      statut: "SIGNE",
      signeAt: now,
      signaturesCompleted: document.signaturesTotal,
      ...(signedDocumentUrl ? { signedDocumentUrl } : {}),
    },
  });
  console.log("SignatureDocument: submission.completed → SIGNE", document.id);

  await envoyerEmailsDocumentSigneComplet({
    submissionId,
    body,
    titre: document.titre,
    signedDocumentUrl,
    kind: "document",
  }).catch((err) =>
    console.error("SignatureDocument: erreur email PDF signé", err)
  );

  return true;
}

async function handleSignatureDocumentFormCompleted(
  submissionId: string,
  body: DocuSealPayload
): Promise<boolean> {
  const document = await prisma.signatureDocument.findFirst({
    where: { submissionId },
  });
  if (!document) return false;

  const submittersRaw = body.submitters ?? body.data?.submitters ?? [];
  const submitters = submittersRaw as Array<{
    completed_at?: string | null;
    status?: string;
  }>;
  const completedCount = submitters.filter((s) => {
    const hasCompletedAt = !!(s.completed_at && String(s.completed_at).trim());
    return hasCompletedAt || s.status === "completed";
  }).length;

  const total = Math.max(document.signaturesTotal, 1);
  const nextStatut = completedCount >= total ? "SIGNE" : "EN_ATTENTE";
  const now = new Date();

  await prisma.signatureDocument.update({
    where: { id: document.id },
    data: {
      statut: nextStatut,
      signaturesCompleted: Math.min(completedCount, total),
      ...(nextStatut === "SIGNE" ? { signeAt: now } : {}),
    },
  });
  console.log("SignatureDocument: form.completed", {
    submissionId,
    completedCount,
    nextStatut,
  });
  return true;
}

/**
 * From Resend pour un destinataire donné.
 * Évite From = To (ex. contrat@ → contrat@) qui est souvent filtré / invisible dans Gmail Workspace.
 */
function resendFromAddress(toEmail: string): string {
  const configured = process.env.RESEND_FROM_EMAIL?.trim() || "contrat@glowupagence.fr";
  const to = toEmail.trim().toLowerCase();
  const fromAddr = configured.includes("<")
    ? (configured.match(/<([^>]+)>/)?.[1] ?? configured).trim().toLowerCase()
    : configured.toLowerCase();
  if (to && to === fromAddr) {
    return "Glow Up Agence <notifications@glowupagence.fr>";
  }
  return configured.includes("<") ? configured : `Glow Up Agence <${configured}>`;
}

/**
 * Quand toutes les parties ont signé : envoie le PDF final
 * UNIQUEMENT aux signataires de la submission DocuSeal (pas d'autres destinataires).
 */
async function envoyerEmailsDocumentSigneComplet(opts: {
  submissionId: string;
  body: DocuSealPayload;
  titre: string;
  signedDocumentUrl?: string | null;
  kind?: "contrat" | "document";
}) {
  const resendKey = process.env.RESEND_API_KEY?.trim();
  if (!resendKey) {
    console.warn("Document signé: RESEND_API_KEY manquant, emails non envoyés");
    return;
  }

  let signedUrl = opts.signedDocumentUrl?.trim() || "";
  const submittersFromBody = (
    opts.body.data?.submitters ?? opts.body.submitters ?? []
  ) as Array<{ email?: string; name?: string }>;

  let recipients: Array<{ email: string; name: string }> = submittersFromBody
    .map((s) => ({
      email: (s.email || "").trim(),
      name: (s.name || "").trim() || (s.email || "").split("@")[0] || "Signataire",
    }))
    .filter((s) => s.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.email));

  // Compléter via API DocuSeal si webhook incomplet / PDF manquant
  // (toujours strictement les submitters de la submission — jamais d'emails hors liste)
  if ((!signedUrl || recipients.length === 0) && process.env.DOCUSEAL_API_KEY) {
    try {
      const res = await fetch(
        `https://api.docuseal.com/submissions/${opts.submissionId}`,
        { headers: { "X-Auth-Token": process.env.DOCUSEAL_API_KEY } }
      );
      if (res.ok) {
        const submission = (await res.json()) as {
          documents?: Array<{ url?: string }>;
          submitters?: Array<{ email?: string; name?: string }>;
        };
        if (!signedUrl) {
          signedUrl = submission.documents?.[0]?.url?.trim() || "";
        }
        if (recipients.length === 0 && Array.isArray(submission.submitters)) {
          recipients = submission.submitters
            .map((s) => ({
              email: (s.email || "").trim(),
              name:
                (s.name || "").trim() ||
                (s.email || "").split("@")[0] ||
                "Signataire",
            }))
            .filter((s) => s.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.email));
        }
      }
    } catch (err) {
      console.error("Document signé: GET submission DocuSeal échoué", err);
    }
  }

  // Dédupliquer par email (casse ignorée)
  const seen = new Set<string>();
  recipients = recipients.filter((r) => {
    const key = r.email.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  if (!signedUrl) {
    console.warn(
      "Document signé: pas d'URL PDF — emails non envoyés",
      opts.submissionId
    );
    return;
  }
  if (recipients.length === 0) {
    console.warn(
      "Document signé: aucun signataire — emails non envoyés",
      opts.submissionId
    );
    return;
  }

  const resend = new Resend(resendKey);
  const kind = opts.kind ?? "contrat";
  const subjectNoun = kind === "document" ? "Document" : "Contrat";

  for (const recipient of recipients) {
    const html = await render(
      React.createElement(DocumentSigneEmail, {
        signerName: recipient.name,
        documentTitre: opts.titre,
        signedDocumentUrl: signedUrl,
        kind,
      })
    );
    const sendResult = await resend.emails.send({
      from: resendFromAddress(recipient.email),
      to: recipient.email,
      subject: `${subjectNoun} signé — ${opts.titre}`,
      html,
    });
    if (sendResult.error) {
      console.error(
        "Document signé: erreur Resend",
        recipient.email,
        sendResult.error
      );
    } else {
      console.log("Document signé: email envoyé à", recipient.email);
    }
  }
}

/** Récupère le lien de signature de l'agence sur la submission et lui envoie l'email. */
async function envoyerLienSignatureAgence(submissionId: string, contratTitre: string) {
  const docusealKey = process.env.DOCUSEAL_API_KEY;
  const resendKey = process.env.RESEND_API_KEY;
  if (!docusealKey || !resendKey) {
    console.warn("Contrat: DocuSeal/Resend non configuré, email agence non envoyé");
    return;
  }

  const res = await fetch(`https://api.docuseal.com/submissions/${submissionId}`, {
    headers: { "X-Auth-Token": docusealKey },
  });
  if (!res.ok) {
    console.error("Contrat: erreur GET submission", res.status, await res.text());
    return;
  }
  const submission = (await res.json()) as {
    submitters?: Array<{
      email?: string;
      role?: string;
      slug?: string;
      embed_src?: string;
      completed_at?: string | null;
      status?: string;
    }>;
  };
  const agenceEmailConfigured = getAgenceSignatureEmail();
  const agence = (submission.submitters ?? []).find((s) => {
    const pending =
      !(s.completed_at && String(s.completed_at).trim()) && s.status !== "completed";
    if (!pending) return false;
    return isAgenceSubmitter({
      role: s.role,
      email: s.email,
      agenceEmail: agenceEmailConfigured,
    });
  });
  if (!agence) {
    console.warn("Contrat: submitter Agence en attente introuvable", submissionId);
    return;
  }
  const signingUrl =
    agence.embed_src?.trim() ||
    (agence.slug ? `https://docuseal.com/s/${agence.slug}` : null);
  if (!signingUrl) {
    console.warn("Contrat: pas de lien de signature agence", submissionId);
    return;
  }

  const html = await render(
    React.createElement(ContratGlowUpEmail, {
      signerName: getAgenceSignatureName(),
      contratTitre,
      signingUrl,
      isAgence: true,
      talentHasSigned: true,
    })
  );
  const resend = new Resend(resendKey);
  // Toujours envoyer au canonique contrat@, jamais à un email DocuSeal potentiellement typé
  const sendResult = await resend.emails.send({
    from: resendFromAddress(agenceEmailConfigured),
    to: agenceEmailConfigured,
    subject: `À signer — Contrat talent — ${contratTitre}`,
    html,
  });
  if (sendResult.error) {
    console.error("Contrat: erreur Resend lien agence:", sendResult.error);
    return;
  }
  console.log("Contrat: lien signature envoyé à l'agence", agence.email);
}
