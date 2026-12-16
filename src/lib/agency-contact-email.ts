import { prisma } from "@/lib/prisma";
import { findCrossPipelineConflict } from "@/lib/outreach-bridge";
import {
  isForbiddenCastingRecipient,
  loadCastingRecipientBlocklist,
} from "@/lib/casting-recipient-guard";
import { inferPartnerMarketFromEvidence } from "@/lib/agency-domains";

/**
 * Écrit l'email d'un contact agence en respectant `@@unique([partnerId, email])`.
 *
 * Si un frère de la même agence porte déjà cet email, le contact courant est un
 * doublon : on le sort de la file (`FOUND` + `excluded`) sans violer la contrainte.
 */
export async function writeAgencyContactEmail(
  id: string,
  partnerId: string,
  email: string
): Promise<{ deduped: boolean; blockedAsTalent?: boolean }> {
  const normalized = String(email || "")
    .trim()
    .toLowerCase();

  const contact = await prisma.agencyContact.findFirst({
    where: { id, partnerId },
    select: { prenom: true, nom: true },
  });
  if (contact) {
    const blocklist = await loadCastingRecipientBlocklist();
    if (
      isForbiddenCastingRecipient(
        {
          email: normalized,
          prenom: contact.prenom,
          nom: contact.nom,
        },
        blocklist
      )
    ) {
      await prisma.agencyContact.update({
        where: { id },
        data: {
          emailLookupStatus: "FOUND",
          emailSuggested: null,
          excluded: true,
        },
      });
      return { deduped: false, blockedAsTalent: true };
    }
  }

  const sibling = await prisma.agencyContact.findFirst({
    where: { partnerId, email: normalized, id: { not: id } },
    select: { id: true },
  });

  if (sibling) {
    await prisma.agencyContact.update({
      where: { id },
      data: {
        emailLookupStatus: "FOUND",
        emailSuggested: null,
        excluded: true,
      },
    });
    return { deduped: true };
  }

  await prisma.agencyContact.update({
    where: { id },
    data: {
      email: normalized,
      emailLookupStatus: "FOUND",
      emailSuggested: null,
    },
  });
  return { deduped: false };
}

/** Enrôle dans agency-outreach les contacts d'une agence qui ont un email. */
export async function tryEnrollAgencyAfterEmailComplete(opts: {
  partnerId: string;
  userId: string;
  /** Si fourni, n'enrôle que ces contacts (ceux validés au « Prêt »). */
  contactIds?: string[];
}): Promise<{ enrolled: number; alreadyTracked: number; stillQueued: number }> {
  const partner = await prisma.partner.findUnique({
    where: { id: opts.partnerId },
    select: {
      id: true,
      name: true,
      slug: true,
      market: true,
      agencyContacts: {
        where: {
          excluded: false,
          ...(opts.contactIds?.length ? { id: { in: opts.contactIds } } : {}),
        },
        select: {
          id: true,
          prenom: true,
          nom: true,
          email: true,
          language: true,
          emailLookupStatus: true,
        },
      },
    },
  });
  if (!partner) return { enrolled: 0, alreadyTracked: 0, stillQueued: 0 };

  // Si on valide toute la fiche (sans filtre d'ids), on attend qu'il ne reste
  // plus aucun mail manquant sur l'agence hors exclus.
  if (!opts.contactIds?.length) {
    const missingEmail = await prisma.agencyContact.count({
      where: {
        partnerId: opts.partnerId,
        excluded: false,
        emailLookupStatus: { not: "NOT_FOUND" },
        OR: [{ email: null }, { email: "" }],
      },
    });
    if (missingEmail > 0) {
      return { enrolled: 0, alreadyTracked: 0, stillQueued: missingEmail };
    }
  }

  // Filet : aligne le marché sur nom + emails (Top Secret BE → BENELUX,
  // agence .fr vue depuis carto BE → FR).
  const evidenceMarket = inferPartnerMarketFromEvidence({
    name: partner.name,
    emails: partner.agencyContacts.map((c) => c.email),
  });
  let market = evidenceMarket;
  if (partner.market !== evidenceMarket) {
    await prisma.partner.update({
      where: { id: partner.id },
      data: { market: evidenceMarket },
    });
  }
  let enrolled = 0;
  /** Déjà en cycle agence (souvent via une autre marque) — on garde le lien. */
  let alreadyTracked = 0;

  for (const c of partner.agencyContacts) {
    const email = (c.email || "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) continue;

    const conflict = await findCrossPipelineConflict(email, "agency");
    if (conflict) continue;

    const existing = await prisma.agencyOutreachTarget.findUnique({
      where: { email },
      select: { id: true, partnerId: true, agencyContactId: true },
    });
    if (existing) {
      // Même agence : déjà suivi (ex. autre marque) → on rattache le contact
      // courant et on compte comme présent, sans recréer la cible.
      if (existing.partnerId === partner.id) {
        if (existing.agencyContactId !== c.id) {
          await prisma.agencyOutreachTarget.update({
            where: { id: existing.id },
            data: { agencyContactId: c.id },
          });
        }
        await prisma.agencyContact.update({
          where: { id: c.id },
          data: { emailLookupStatus: "FOUND", emailSuggested: null, excluded: false },
        });
        alreadyTracked += 1;
      }
      continue;
    }

    await prisma.agencyOutreachTarget.create({
      data: {
        partnerId: partner.id,
        agencyContactId: c.id,
        firstname: c.prenom || c.nom || "Contact",
        lastname: c.nom || null,
        email,
        company: partner.name,
        partnerSlug: partner.slug,
        language: c.language === "en" ? "en" : "fr",
        market,
        createdById: opts.userId,
      },
    });
    await prisma.agencyContact.update({
      where: { id: c.id },
      data: { emailLookupStatus: "FOUND", emailSuggested: null },
    });
    enrolled += 1;
  }

  return { enrolled, alreadyTracked, stillQueued: 0 };
}
