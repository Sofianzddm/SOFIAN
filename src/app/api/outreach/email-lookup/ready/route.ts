import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAppSession } from "@/lib/getAppSession";
import { findCrossPipelineConflict } from "@/lib/outreach-bridge";
import {
  tryEnrollMarqueAfterEmailComplete,
  tryEnrollBeneluxAfterEmailComplete,
} from "@/lib/envoyer-marque-outreach";
import { writeBeneluxContactEmail } from "@/lib/benelux-contact-email";
import {
  writeAgencyContactEmail,
  tryEnrollAgencyAfterEmailComplete,
} from "@/lib/agency-contact-email";
import { writeMarqueContactEmail } from "@/lib/marque-contact-email";
import { refreshFwClientStatut } from "@/lib/fw-prospection";
import {
  routeBeneluxContactToAgencyProspecting,
  routeMarqueContactToAgencyProspecting,
} from "@/lib/agency-partner";

/**
 * POST → valide toute la fiche enrichissement d'un coup (« Prêt »).
 * Body: {
 *   market: "FR" | "BENELUX" | "AGENCY",
 *   marqueId: string,  // companyId si BENELUX, partnerId si AGENCY
 *   contacts: [{ id: string, email?: string, notFound?: boolean, bothMarkets?: boolean }]
 * }
 *
 * Un contact peut être complété (email) ou marqué introuvable (notFound).
 * Seuls ceux avec email partent ensuite en outreach.
 */

const ALLOWED_ROLES = ["ADMIN", "CASTING_MANAGER"] as const;

const isValidEmail = (value: string): boolean =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

async function markNotFound(
  market: "FR" | "BENELUX" | "AGENCY" | "FW",
  contactId: string,
  parentId: string
): Promise<"ok" | "not_found"> {
  if (market === "FW") {
    const contact = await prisma.fwContact.findFirst({
      where: { id: contactId, clientId: parentId },
      select: { id: true },
    });
    if (!contact) return "not_found";
    await prisma.fwContact.update({
      where: { id: contactId },
      data: { emailLookupStatus: "NOT_FOUND", email: null },
    });
    return "ok";
  }
  if (market === "AGENCY") {
    const contact = await prisma.agencyContact.findFirst({
      where: { id: contactId, partnerId: parentId },
      select: { id: true },
    });
    if (!contact) return "not_found";
    await prisma.agencyContact.update({
      where: { id: contactId },
      data: { emailLookupStatus: "NOT_FOUND", emailSuggested: null },
    });
    return "ok";
  }
  if (market === "BENELUX") {
    const contact = await prisma.beneluxContact.findFirst({
      where: { id: contactId, companyId: parentId },
      select: { id: true },
    });
    if (!contact) return "not_found";
    await prisma.beneluxContact.update({
      where: { id: contactId },
      data: { emailLookupStatus: "NOT_FOUND", emailSuggested: null },
    });
    return "ok";
  }
  const contact = await prisma.marqueContact.findFirst({
    where: { id: contactId, marqueId: parentId },
    select: { id: true },
  });
  if (!contact) return "not_found";
  await prisma.marqueContact.update({
    where: { id: contactId },
    data: { emailLookupStatus: "NOT_FOUND", emailSuggested: null },
  });
  return "ok";
}

export async function POST(request: NextRequest) {
  try {
    const session = await getAppSession(request);
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }
    const role = session.user.role || "";
    if (!ALLOWED_ROLES.includes(role as (typeof ALLOWED_ROLES)[number])) {
      return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
    }

    const body = (await request.json().catch(() => ({}))) as {
      market?: string;
      marqueId?: string;
      contacts?: Array<{
        id?: string;
        email?: string;
        notFound?: boolean;
        bothMarkets?: boolean;
        /** Étape 2 enrichissement : Partner choisi. */
        agencyPartnerId?: string | null;
        /** Étape 2 : nom libre → crée / réutilise l'agence. */
        agencyName?: string | null;
        /** Étape 2 : forcer client direct (pas de routage agence). */
        forceClient?: boolean;
      }>;
    };

    const marketRaw = (body.market || "FR").toUpperCase();
    const market =
      marketRaw === "BENELUX"
        ? "BENELUX"
        : marketRaw === "AGENCY"
          ? "AGENCY"
          : marketRaw === "FW"
            ? "FW"
            : "FR";
    const marqueId = String(body.marqueId || "").trim();
    const rows = Array.isArray(body.contacts) ? body.contacts : [];

    if (!marqueId || rows.length === 0) {
      return NextResponse.json({ error: "Contacts requis." }, { status: 400 });
    }

    // Onglet Agences : réservé ADMIN.
    if ((market === "AGENCY" || market === "FW") && role !== "ADMIN") {
      return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
    }

    const ownPipeline =
      market === "BENELUX" ? "benelux" : market === "AGENCY" ? "agency" : "client";
    const saved: string[] = [];
    let notFoundCount = 0;
    const crossMarketEmails = new Set<string>();
    /** Ids avec email valide — seuls candidats à l'enrôlement. */
    const enrollableIds: string[] = [];
    /**
     * Emails déjà suivis dans un autre pipeline : on enregistre quand même
     * le CRM (sortie de QUEUED), mais on n'enrôle pas dans le cycle local.
     */
    const skippedAlreadyTracked: string[] = [];
    /** Contacts FR détournés vers prospection agence (domaine / périmètre). */
    const routedToAgency: string[] = [];
    let agencyEnrolled = 0;

    for (const row of rows) {
      const id = String(row.id || "").trim();
      if (!id) {
        return NextResponse.json({ error: "Contact invalide." }, { status: 400 });
      }

      if (row.notFound) {
        const result = await markNotFound(market, id, marqueId);
        if (result === "not_found") {
          return NextResponse.json({ error: "Contact introuvable." }, { status: 404 });
        }
        notFoundCount += 1;
        continue;
      }

      const email = String(row.email || "")
        .trim()
        .toLowerCase();
      if (!isValidEmail(email)) {
        return NextResponse.json(
          { error: `Email invalide pour un contact (${email || "vide"}).` },
          { status: 400 }
        );
      }

      const bothMarkets = row.bothMarkets === true;
      // FR ↔ BE : marchés parallèles (talents différents) → jamais un conflit.
      // Seul un conflit agences (ou autre pipeline) bloque l'enrôlement local.
      const allowFrBeSibling =
        ownPipeline === "client" || ownPipeline === "benelux";

      const isAlreadyTracked = async (isAo: boolean): Promise<boolean> => {
        if (isAo) return false;
        const conflict = await findCrossPipelineConflict(email, ownPipeline, {
          allowClientBeneluxSibling: allowFrBeSibling || bothMarkets,
        });
        if (conflict) {
          skippedAlreadyTracked.push(
            `${email} (déjà suivi dans ${conflict.label} — ${conflict.company})`
          );
          return true;
        }
        if (bothMarkets || allowFrBeSibling) crossMarketEmails.add(email);
        return false;
      };

      let blockedFromCycle = false;

      if (market === "FW") {
        const contact = await prisma.fwContact.findFirst({
          where: { id, clientId: marqueId },
          select: { id: true, firstName: true, lastName: true },
        });
        if (!contact) {
          return NextResponse.json({ error: "Contact introuvable." }, { status: 404 });
        }
        const { isForbiddenCastingRecipient, loadCastingRecipientBlocklist } =
          await import("@/lib/casting-recipient-guard");
        const blocklist = await loadCastingRecipientBlocklist();
        if (
          isForbiddenCastingRecipient(
            {
              email,
              firstname: contact.firstName,
              lastname: contact.lastName,
            },
            blocklist
          )
        ) {
          return NextResponse.json(
            {
              error:
                "Cet email correspond à un talent Glow Up ou un domaine bloqué — non enregistré.",
            },
            { status: 422 }
          );
        }
        await prisma.fwContact.update({
          where: { id },
          data: {
            email,
            emailLookupStatus: "FOUND",
            emailLookupQueuedAt: null,
          },
        });
      } else if (market === "AGENCY") {
        const contact = await prisma.agencyContact.findFirst({
          where: { id, partnerId: marqueId },
          select: { id: true },
        });
        if (!contact) {
          return NextResponse.json({ error: "Contact introuvable." }, { status: 404 });
        }
        blockedFromCycle = await isAlreadyTracked(false);
        const written = await writeAgencyContactEmail(id, marqueId, email);
        if (written.blockedAsTalent) {
          return NextResponse.json(
            {
              error:
                "Cet email correspond à un talent Glow Up ou un domaine bloqué — non enregistré.",
            },
            { status: 422 }
          );
        }
      } else if (market === "BENELUX") {
        const contact = await prisma.beneluxContact.findFirst({
          where: { id, companyId: marqueId },
          select: { id: true, source: true },
        });
        if (!contact) {
          return NextResponse.json({ error: "Contact introuvable." }, { status: 404 });
        }
        const written = await writeBeneluxContactEmail(id, marqueId, email);
        if (written.blockedAsTalent) {
          return NextResponse.json(
            {
              error:
                "Cet email correspond à un talent Glow Up ou un domaine bloqué — non enregistré.",
            },
            { status: 422 }
          );
        }
        // Agence détectée sur une marque BE → Prospection Agences (marché BE),
        // pas Outreach Benelux clients.
        if (contact.source !== "AO") {
          const routed = await routeBeneluxContactToAgencyProspecting({
            companyId: marqueId,
            beneluxContactId: id,
            userId: session.user.id,
            partnerId: row.agencyPartnerId || null,
            partnerName: row.agencyName || null,
            forceClient: row.forceClient === true,
          });
          if (routed.routed) {
            routedToAgency.push(
              routed.partnerName
                ? `${email} → ${routed.partnerName}`
                : email
            );
            if (routed.enrolled) agencyEnrolled += 1;
            blockedFromCycle = true;
          }
        }
        if (!blockedFromCycle) {
          blockedFromCycle = await isAlreadyTracked(contact.source === "AO");
        }
      } else {
        const contact = await prisma.marqueContact.findFirst({
          where: { id, marqueId },
          select: { id: true, source: true },
        });
        if (!contact) {
          return NextResponse.json({ error: "Contact introuvable." }, { status: 404 });
        }
        const written = await writeMarqueContactEmail(id, marqueId, email);
        if (written.blockedAsTalent) {
          return NextResponse.json(
            {
              error:
                "Cet email correspond à un talent Glow Up ou un domaine bloqué — non enregistré.",
            },
            { status: 422 }
          );
        }
        // Lab/carto2 / enrichissement → prospection agence.
        // Toujours tenter le routage agence AVANT le garde « déjà suivi » :
        // un contact Zmirov/Heaven déjà en cycle pour une autre marque doit
        // quand même être rattaché à CETTE fiche (Partner + AgencyContact).
        if (contact.source !== "AO") {
          const routed = await routeMarqueContactToAgencyProspecting({
            marqueId,
            marqueContactId: id,
            userId: session.user.id,
            partnerId: row.agencyPartnerId || null,
            partnerName: row.agencyName || null,
            forceClient: row.forceClient === true,
            marketHint: "FR",
          });
          if (routed.routed) {
            routedToAgency.push(
              routed.partnerName
                ? `${email} → ${routed.partnerName}`
                : email
            );
            if (routed.enrolled) agencyEnrolled += 1;
            blockedFromCycle = true;
          }
        }
        // Pas agence → conflit cross-pipeline bloque seulement l'enrôlement client.
        if (!blockedFromCycle) {
          blockedFromCycle = await isAlreadyTracked(contact.source === "AO");
        }
      }
      saved.push(email);
      // Conflit cross-pipeline / routage agence → CRM OK, pas d'enrôlement clients.
      if (!blockedFromCycle) enrollableIds.push(id);
    }

    const skippedNote =
      skippedAlreadyTracked.length > 0
        ? ` · ${skippedAlreadyTracked.length} hors cycle (déjà suivi ailleurs)`
        : "";

    if (market === "FW") {
      await refreshFwClientStatut(marqueId);
      return NextResponse.json({
        ok: true,
        saved: saved.length,
        notFound: notFoundCount,
        skippedAlreadyTracked: skippedAlreadyTracked.length,
        skippedDetails: skippedAlreadyTracked,
        enrolled: saved.length,
        message:
          saved.length > 0
            ? `${saved.length} email(s) notés — maison prête dans Fashion Week.${skippedNote}`
            : skippedAlreadyTracked.length > 0
              ? `${saved.length} email(s) notés hors cycle (déjà suivi ailleurs).`
              : `${notFoundCount} contact(s) marqués sans email.`,
      });
    }

    if (market === "AGENCY") {
      // Uniquement les ids non bloqués par un conflit cross-pipeline.
      const enroll =
        enrollableIds.length > 0
          ? await tryEnrollAgencyAfterEmailComplete({
              partnerId: marqueId,
              userId: session.user.id,
              contactIds: enrollableIds,
            })
          : { enrolled: 0, stillQueued: 0 };
      return NextResponse.json({
        ok: true,
        saved: saved.length,
        notFound: notFoundCount,
        skippedAlreadyTracked: skippedAlreadyTracked.length,
        skippedDetails: skippedAlreadyTracked,
        enrolled: enroll.enrolled,
        message:
          enroll.enrolled > 0
            ? `${enroll.enrolled} contact(s) envoyés dans « À contacter » agences.${skippedNote}`
            : saved.length > 0
              ? `${saved.length} email(s) enregistrés.${skippedNote}`
              : skippedAlreadyTracked.length > 0
                ? `Fiche sortie de file : ${skippedAlreadyTracked.length} déjà suivi(s) ailleurs (hors cycle).`
                : `${notFoundCount} contact(s) marqués sans email.`,
      });
    }

    // N'enrôler que si au moins un contact n'est pas bloqué par un conflit.
    const enroll =
      enrollableIds.length === 0
        ? { enrolled: 0, stillQueued: 0 }
        : market === "BENELUX"
          ? await tryEnrollBeneluxAfterEmailComplete({
              companyId: marqueId,
              userId: session.user.id,
              crossMarketEmails,
              contactIds: enrollableIds,
            })
          : await tryEnrollMarqueAfterEmailComplete({
              marqueId,
              userId: session.user.id,
              crossMarketEmails,
              contactIds: enrollableIds,
            });

    // Auto FR + BE : si la même personne existe déjà sur le marché frère,
    // on l'enrôle aussi (sans inventer de fiche).
    const {
      enrollExistingBeSiblings,
      enrollExistingFrSiblings,
    } = await import("@/lib/cross-market-enroll");
    const sibling =
      enrollableIds.length === 0
        ? { enrolled: 0, matched: 0 }
        : market === "BENELUX"
          ? await enrollExistingFrSiblings({
              companyId: marqueId,
              userId: session.user.id,
              contactIds: enrollableIds,
            })
          : await enrollExistingBeSiblings({
              marqueId,
              userId: session.user.id,
              contactIds: enrollableIds,
            });

    let awaitingNote = "";
    if (saved.length > 0 && (market === "FR" || market === "BENELUX")) {
      const { resolveAwaitingEnrichissementForMarque } = await import(
        "@/lib/resolve-awaiting-enrichissement"
      );
      let resolveMarqueId = market === "FR" ? marqueId : null;
      if (market === "BENELUX") {
        const be = await prisma.beneluxCompany.findUnique({
          where: { id: marqueId },
          select: { linkedMarqueId: true },
        });
        resolveMarqueId = be?.linkedMarqueId || null;
      }
      if (resolveMarqueId) {
        // Enrichissement UI (Prêt / save contact) = validation humaine :
        // sortir la file Attente même avec 1 seul email (comme « Contacts prêts »).
        const resolved = await resolveAwaitingEnrichissementForMarque({
          marqueId: resolveMarqueId,
          actorId: session.user.id,
          force: true,
        });
        if (resolved.resolvedCount > 0) {
          awaitingNote = ` · ${resolved.resolvedCount} demande(s) casting débloquée(s) (${resolved.sourceLabel}).`;
        }
      }
    }

    const totalEnrolled = enroll.enrolled + sibling.enrolled;
    const crossNote =
      sibling.matched > 0
        ? sibling.enrolled > 0
          ? ` · auto FR + BE (${sibling.enrolled} sur marché frère)`
          : ` · aussi présent(e) sur marché frère (déjà en cycle)`
        : "";
    const agencyNote =
      routedToAgency.length > 0
        ? ` · ${routedToAgency.length} vers prospection agence${
            agencyEnrolled > 0 ? ` (${agencyEnrolled} enrôlé${agencyEnrolled > 1 ? "s" : ""})` : ""
          }`
        : "";
    const suffix =
      sibling.matched > 0
        ? " FR + BE"
        : market === "BENELUX"
          ? " BENELUX"
          : "";
    const message =
      totalEnrolled > 0
        ? `${totalEnrolled} contact(s) envoyés dans « À contacter »${suffix}.${skippedNote}${crossNote}${agencyNote}${awaitingNote}`
        : saved.length > 0
          ? `${saved.length} email(s) enregistrés${suffix}.${skippedNote}${crossNote}${agencyNote}${awaitingNote}`
          : skippedAlreadyTracked.length > 0
            ? `Fiche sortie de file${suffix} : ${skippedAlreadyTracked.length} déjà suivi(s) ailleurs (hors cycle).`
            : `${notFoundCount} contact(s) marqués sans email${suffix}.`;

    return NextResponse.json({
      ok: true,
      saved: saved.length,
      notFound: notFoundCount,
      skippedAlreadyTracked: skippedAlreadyTracked.length,
      skippedDetails: skippedAlreadyTracked,
      routedToAgency: routedToAgency.length,
      agencyEnrolled,
      routedToAgencyDetails: routedToAgency,
      enrolled: totalEnrolled,
      enrolledLocal: enroll.enrolled,
      enrolledSibling: sibling.enrolled,
      siblingMatched: sibling.matched,
      crossMarket: sibling.matched > 0,
      message,
    });
  } catch (error) {
    console.error("POST /api/outreach/email-lookup/ready:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Erreur serveur" },
      { status: 500 }
    );
  }
}
