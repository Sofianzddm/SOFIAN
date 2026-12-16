/**
 * Passage d'une marque (carto influence) vers l'outreach clients.
 *
 * Règles métier :
 * 1. Une marque passe en outreach dès que la carto influence est présente
 *    (l'AO n'est plus un prérequis — utile si la feuille Achats manque encore).
 * 2. Les contacts influence sans email partent en enrichissement
 *    (emailLookupStatus=QUEUED) avec une suggestion de motif si possible.
 * 3. Dès qu'un contact influence a un email → enrôlement immédiat (FR et/ou BE
 *    selon son marché). Les autres QUEUED n'attendent pas.
 * 4. Les contacts AO ne vont jamais dans le cycle outreach.
 * 5. FR+BE : même email dans les deux pipelines (marché frère autorisé).
 */

import { prisma } from "@/lib/prisma";
import { findCrossPipelineConflict } from "@/lib/outreach-bridge";
import {
  detectEmailPattern,
  domainFromWebsite,
  suggestEmailsForContact,
} from "@/lib/email-pattern";
import { notifyEnrichissementReady } from "@/lib/emails/notify-enrichissement";
import {
  contactPersonKey,
  dismissBeneluxEnrichissementDuplicates,
  dismissMarqueEnrichissementDuplicates,
} from "@/lib/contact-person-key";
import {
  ENROLLABLE_BENELUX_CONTACT_WHERE,
  ENROLLABLE_CONTACT_WHERE,
} from "@/lib/diffusion-opt-out";
import { resolvePortfolioSender } from "@/lib/marque-portfolio-server";

export type EnvoyerOutreachResult =
  | {
      ok: true;
      status: "enrolled" | "queued" | "already_ready";
      message: string;
      enrolled: number;
      queued: number;
      missingAo: false;
      missingInfluence: false;
    }
  | {
      ok: false;
      error: string;
      missingAo?: boolean;
      missingInfluence?: boolean;
      statusCode: number;
    };

const isValidEmail = (value: string): boolean =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

async function buildPatternForMarque(marqueId: string, siteWeb: string | null) {
  const known = await prisma.marqueContact.findMany({
    where: {
      marqueId,
      email: { not: null },
      OR: [{ source: "CARTO" }, { source: "AO" }, { source: null }],
    },
    select: { email: true, prenom: true, nom: true },
    take: 50,
  });
  const withEmail = known.filter((k): k is typeof k & { email: string } => Boolean(k.email));
  const pattern = detectEmailPattern(withEmail);
  const fallbackDomain = pattern?.domain || domainFromWebsite(siteWeb);
  return { pattern, fallbackDomain };
}

/**
 * Enrôle tous les contacts influence qui ont un email et ne sont pas déjà
 * dans un cycle / exclus. Retourne le nombre créé.
 */
export async function enrollInfluenceContacts(opts: {
  marqueId: string;
  company: string;
  createdById: string;
  /** Emails volontairement placés « FR + BE » : le marché frère n'est pas un conflit. */
  crossMarketEmails?: Set<string>;
  /** Si fourni, n'enrôle que ces contacts (ex. Prêt Unique FR hors conflits). */
  contactIds?: string[];
}): Promise<number> {
  const contacts = await prisma.marqueContact.findMany({
    where: {
      marqueId: opts.marqueId,
      source: "CARTO",
      ...ENROLLABLE_CONTACT_WHERE,
      email: { not: null },
      outreachTargets: { none: {} },
      ...(opts.contactIds?.length ? { id: { in: opts.contactIds } } : {}),
    },
    select: {
      id: true,
      prenom: true,
      nom: true,
      email: true,
      language: true,
    },
  });

  const { isForbiddenCastingRecipient, loadCastingRecipientBlocklist } =
    await import("@/lib/casting-recipient-guard");
  const blocklist = await loadCastingRecipientBlocklist();

  const { routeMarqueContactToAgencyProspecting } = await import(
    "@/lib/agency-partner"
  );

  const portfolioFrom = await resolvePortfolioSender(opts.marqueId);

  let enrolled = 0;
  for (const c of contacts) {
    const email = (c.email || "").trim().toLowerCase();
    if (!isValidEmail(email)) continue;

    // Domaine / périmètre agence → prospection agence, jamais outreach clients.
    const routed = await routeMarqueContactToAgencyProspecting({
      marqueId: opts.marqueId,
      marqueContactId: c.id,
      userId: opts.createdById,
      marketHint: "FR",
    });
    if (routed.routed) continue;

    if (
      isForbiddenCastingRecipient(
        { email, prenom: c.prenom, nom: c.nom },
        blocklist,
        { brand: opts.company }
      )
    ) {
      await prisma.marqueContact.update({
        where: { id: c.id },
        data: { outreachExcluded: true },
      });
      continue;
    }

    // FR ↔ BE autorisé (talents différents) : le marché frère n'est pas un conflit.
    const conflict = await findCrossPipelineConflict(email, "client", {
      allowClientBeneluxSibling: true,
    });
    if (conflict) continue;

    const existing = await prisma.outreachTarget.findUnique({
      where: { email },
      select: { id: true },
    });
    if (existing) continue;

    try {
      await prisma.outreachTarget.create({
        data: {
          marqueId: opts.marqueId,
          marqueContactId: c.id,
          firstname: c.prenom || c.nom,
          lastname: c.prenom ? c.nom : null,
          email,
          company: opts.company,
          language: c.language === "en" ? "en" : "fr",
          fromEmail: portfolioFrom.fromEmail,
          createdById: opts.createdById,
        },
      });
    } catch (err) {
      if ((err as { code?: string })?.code === "P2002") continue;
      throw err;
    }
    await prisma.marqueContact.update({
      where: { id: c.id },
      data: {
        emailLookupStatus: "FOUND",
        emailSuggested: null,
      },
    });
    enrolled += 1;
  }
  return enrolled;
}

/**
 * Met en file d'enrichissement tous les contacts influence sans email
 * (suggestions de motif si possible). Ne vérifie PAS l'AO — c'est pour
 * /enrichissement après drop d'une carto. L'enrôlement outreach part dès
 * que les mails sont complétés (ou marqués introuvables), via
 * envoyerMarqueEnOutreach / tryEnrollMarqueAfterEmailComplete.
 */
export async function queueMarqueEnrichissement(opts: {
  marqueId: string;
}): Promise<
  | { ok: true; queued: number; company: string; message: string }
  | { ok: false; error: string; statusCode: number }
> {
  // Homonymes déjà emailés sur la fiche → hors file (évite Delqué ×2 etc.).
  await dismissMarqueEnrichissementDuplicates(opts.marqueId);

  const marque = await prisma.marque.findUnique({
    where: { id: opts.marqueId },
    select: {
      id: true,
      nom: true,
      siteWeb: true,
      contacts: {
        // Influence (CARTO), achats/AO, et contacts CRM sans source (fiche
        // manuelle / gift) : on complète les emails manquants. Seuls les
        // CARTO seront ensuite enrôlés en outreach (cf. enrollInfluenceContacts).
        where: {
          OR: [{ source: "CARTO" }, { source: "AO" }, { source: null }],
          ...ENROLLABLE_CONTACT_WHERE,
        },
        select: {
          id: true,
          prenom: true,
          nom: true,
          email: true,
          emailLookupStatus: true,
        },
      },
    },
  });

  if (!marque) {
    return { ok: false, error: "Marque introuvable.", statusCode: 404 };
  }

  const knownEmailKeys = new Set(
    marque.contacts
      .filter((c) => Boolean(c.email?.trim()))
      .map((c) => contactPersonKey(c.prenom, c.nom))
      .filter(Boolean)
  );

  const withoutEmail = marque.contacts.filter((c) => {
    if (c.email?.trim()) return false;
    if (c.emailLookupStatus === "NOT_FOUND") return false;
    const key = contactPersonKey(c.prenom, c.nom);
    // Sécurité : ne pas remettre en file un homonyme déjà emailé.
    if (key && knownEmailKeys.has(key)) return false;
    return true;
  });
  if (withoutEmail.length === 0) {
    return {
      ok: true,
      queued: 0,
      company: marque.nom,
      message: `Carto ${marque.nom} : tous les contacts ont déjà un email.`,
    };
  }

  const { pattern, fallbackDomain } = await buildPatternForMarque(
    marque.id,
    marque.siteWeb
  );
  const now = new Date();
  // Contacts réellement nouveaux (pas déjà en file) → base de la notification.
  const newlyQueued = withoutEmail.filter(
    (c) => c.emailLookupStatus !== "QUEUED"
  ).length;
  for (const c of withoutEmail) {
    const suggestions = suggestEmailsForContact({
      prenom: c.prenom,
      nom: c.nom,
      pattern,
      fallbackDomain,
    });
    await prisma.marqueContact.update({
      where: { id: c.id },
      data: {
        emailLookupStatus: "QUEUED",
        emailLookupQueuedAt:
          c.emailLookupStatus === "QUEUED" ? undefined : now,
        emailSuggested: suggestions[0]?.email || null,
      },
    });
  }

  if (newlyQueued > 0) {
    await notifyEnrichissementReady({
      company: marque.nom,
      market: "FR",
      count: newlyQueued,
    });
  }

  return {
    ok: true,
    queued: withoutEmail.length,
    company: marque.nom,
    message: `${marque.nom} : ${withoutEmail.length} email${withoutEmail.length > 1 ? "s" : ""} à trouver.`,
  };
}

/** File enrichissement pour une entreprise BENELUX. */
export async function queueBeneluxEnrichissement(opts: {
  companyId: string;
}): Promise<
  | { ok: true; queued: number; company: string; message: string }
  | { ok: false; error: string; statusCode: number }
> {
  await dismissBeneluxEnrichissementDuplicates(opts.companyId);

  const company = await prisma.beneluxCompany.findUnique({
    where: { id: opts.companyId },
    select: {
      id: true,
      nom: true,
      siteWeb: true,
      contacts: {
        where: {
          source: { in: ["CARTO", "AO"] },
          ...ENROLLABLE_BENELUX_CONTACT_WHERE,
        },
        select: {
          id: true,
          prenom: true,
          nom: true,
          email: true,
          emailLookupStatus: true,
        },
      },
    },
  });

  if (!company) {
    return { ok: false, error: "Entreprise BENELUX introuvable.", statusCode: 404 };
  }

  const knownEmailKeys = new Set(
    company.contacts
      .filter((c) => Boolean(c.email?.trim()))
      .map((c) => contactPersonKey(c.prenom, c.nom))
      .filter(Boolean)
  );

  const withoutEmail = company.contacts.filter((c) => {
    if (c.email?.trim()) return false;
    if (c.emailLookupStatus === "NOT_FOUND") return false;
    const key = contactPersonKey(c.prenom, c.nom);
    if (key && knownEmailKeys.has(key)) return false;
    return true;
  });
  if (withoutEmail.length === 0) {
    return {
      ok: true,
      queued: 0,
      company: company.nom,
      message: `Carto ${company.nom} : tous les contacts ont déjà un email.`,
    };
  }

  const known = await prisma.beneluxContact.findMany({
    where: { companyId: company.id, email: { not: null } },
    select: { email: true, prenom: true, nom: true },
    take: 50,
  });
  const pattern = detectEmailPattern(
    known.filter((k): k is typeof k & { email: string } => Boolean(k.email))
  );
  const fallbackDomain = pattern?.domain || domainFromWebsite(company.siteWeb);
  const now = new Date();
  const newlyQueued = withoutEmail.filter(
    (c) => c.emailLookupStatus !== "QUEUED"
  ).length;
  for (const c of withoutEmail) {
    const suggestions = suggestEmailsForContact({
      prenom: c.prenom,
      nom: c.nom,
      pattern,
      fallbackDomain,
    });
    await prisma.beneluxContact.update({
      where: { id: c.id },
      data: {
        emailLookupStatus: "QUEUED",
        emailLookupQueuedAt: c.emailLookupStatus === "QUEUED" ? undefined : now,
        emailSuggested: suggestions[0]?.email || null,
      },
    });
  }

  if (newlyQueued > 0) {
    await notifyEnrichissementReady({
      company: company.nom,
      market: "BENELUX",
      count: newlyQueued,
    });
  }

  return {
    ok: true,
    queued: withoutEmail.length,
    company: company.nom,
    message: `${company.nom} (BENELUX) : ${withoutEmail.length} email${withoutEmail.length > 1 ? "s" : ""} à trouver.`,
  };
}

/**
 * Action principale : « Envoyer la carto en outreach ».
 */
export async function envoyerMarqueEnOutreach(opts: {
  marqueId: string;
  userId: string;
}): Promise<EnvoyerOutreachResult> {
  const marque = await prisma.marque.findUnique({
    where: { id: opts.marqueId },
    select: {
      id: true,
      nom: true,
      siteWeb: true,
      contacts: {
        where: {
          OR: [{ source: "CARTO" }, { source: "AO" }],
          ...ENROLLABLE_CONTACT_WHERE,
        },
        select: {
          id: true,
          prenom: true,
          nom: true,
          email: true,
          source: true,
          emailLookupStatus: true,
        },
      },
    },
  });

  if (!marque) {
    return { ok: false, error: "Marque introuvable.", statusCode: 404 };
  }

  const influence = marque.contacts.filter((c) => c.source === "CARTO");

  if (influence.length === 0) {
    return {
      ok: false,
      error: "Importe d'abord la cartographie influence (feuille 1) avant d'envoyer en outreach.",
      missingInfluence: true,
      statusCode: 400,
    };
  }

  const withoutEmail = influence.filter(
    (c) => !c.email?.trim() && c.emailLookupStatus !== "NOT_FOUND"
  );
  const { pattern, fallbackDomain } = await buildPatternForMarque(
    marque.id,
    marque.siteWeb
  );

  if (withoutEmail.length > 0) {
    const now = new Date();
    for (const c of withoutEmail) {
      const suggestions = suggestEmailsForContact({
        prenom: c.prenom,
        nom: c.nom,
        pattern,
        fallbackDomain,
      });
      await prisma.marqueContact.update({
        where: { id: c.id },
        data: {
          emailLookupStatus: "QUEUED",
          emailLookupQueuedAt: c.emailLookupStatus === "QUEUED" ? undefined : now,
          emailSuggested: suggestions[0]?.email || null,
        },
      });
    }

    return {
      ok: true,
      status: "queued",
      message: `${withoutEmail.length} contact${withoutEmail.length > 1 ? "s" : ""} sans email → enrichissement. La marque entrera en outreach quand les mails seront complétés (ou marqués introuvables).`,
      enrolled: 0,
      queued: withoutEmail.length,
      missingAo: false,
      missingInfluence: false,
    };
  }

  const enrolled = await enrollInfluenceContacts({
    marqueId: marque.id,
    company: marque.nom,
    createdById: opts.userId,
  });

  return {
    ok: true,
    status: enrolled > 0 ? "enrolled" : "already_ready",
    message:
      enrolled > 0
        ? `${enrolled} contact${enrolled > 1 ? "s" : ""} ajouté${enrolled > 1 ? "s" : ""} au cycle Outreach.`
        : "Tous les contacts influence ont déjà un email et sont (ou étaient) dans le cycle.",
    enrolled,
    queued: 0,
    missingAo: false,
    missingInfluence: false,
  };
}

/**
 * Après complétion d'un email (enrichissement) : enrôler immédiatement les
 * contacts influence qui ont déjà un email. On n'attend plus que toute la
 * fiche soit complète (sinon un QUEUED bloque tout le monde).
 */
export async function tryEnrollMarqueAfterEmailComplete(opts: {
  marqueId: string;
  userId: string;
  /** Emails volontairement placés « FR + BE » : le marché frère n'est pas un conflit. */
  crossMarketEmails?: Set<string>;
  /** Si fourni, n'enrôle que ces contacts (ceux validés au « Prêt » hors conflit). */
  contactIds?: string[];
}): Promise<{ enrolled: number; stillQueued: number }> {
  const marque = await prisma.marque.findUnique({
    where: { id: opts.marqueId },
    select: {
      id: true,
      nom: true,
      contacts: {
        where: { source: "CARTO", ...ENROLLABLE_CONTACT_WHERE },
        select: { id: true, email: true, emailLookupStatus: true },
      },
    },
  });
  if (!marque) return { enrolled: 0, stillQueued: 0 };

  const stillQueued = marque.contacts.filter(
    (c) =>
      c.emailLookupStatus === "QUEUED" ||
      (!c.email?.trim() && c.emailLookupStatus !== "NOT_FOUND")
  ).length;

  const enrolled = await enrollInfluenceContacts({
    marqueId: marque.id,
    company: marque.nom,
    createdById: opts.userId,
    crossMarketEmails: opts.crossMarketEmails,
    contactIds: opts.contactIds,
  });
  return { enrolled, stillQueued };
}

/**
 * Enrôle un contact FR précis dès qu'il a un email (sélection marché / Prêt).
 */
export async function enrollOneFrContactNow(opts: {
  marqueContactId: string;
  userId: string;
  allowBeneluxSibling?: boolean;
}): Promise<boolean> {
  const contact = await prisma.marqueContact.findUnique({
    where: { id: opts.marqueContactId },
    select: {
      id: true,
      prenom: true,
      nom: true,
      email: true,
      language: true,
      source: true,
      outreachExcluded: true,
      diffusionOptOut: true,
      marqueId: true,
      marque: { select: { nom: true } },
      outreachTargets: { select: { id: true }, take: 1 },
    },
  });
  if (!contact || contact.source !== "CARTO") return false;
  if (contact.outreachExcluded || contact.diffusionOptOut) return false;
  if (contact.outreachTargets.length > 0) return false;
  const email = (contact.email || "").trim().toLowerCase();
  if (!isValidEmail(email)) return false;

  const { routeMarqueContactToAgencyProspecting } = await import(
    "@/lib/agency-partner"
  );
  const routed = await routeMarqueContactToAgencyProspecting({
    marqueId: contact.marqueId,
    marqueContactId: contact.id,
    userId: opts.userId,
    marketHint: "FR",
  });
  if (routed.routed) return false;

  // L'unicité est sur email (pas sur marqueContactId) : un target déjà créé
  // pour cet email (autre fiche / orphelin) ne doit pas retenter un create.
  const existingByEmail = await prisma.outreachTarget.findUnique({
    where: { email },
    select: { id: true },
  });
  if (existingByEmail) return false;

  const { isForbiddenCastingRecipient, loadCastingRecipientBlocklist } =
    await import("@/lib/casting-recipient-guard");
  const blocklist = await loadCastingRecipientBlocklist();
  if (
    isForbiddenCastingRecipient(
      { email, prenom: contact.prenom, nom: contact.nom },
      blocklist,
      { brand: contact.marque?.nom }
    )
  ) {
    await prisma.marqueContact.update({
      where: { id: contact.id },
      data: { outreachExcluded: true },
    });
    return false;
  }

  // FR ↔ BE autorisé (talents différents), même en Unique FR.
  const conflict = await findCrossPipelineConflict(email, "client", {
    allowClientBeneluxSibling: true,
  });
  if (conflict) return false;

  const portfolioFrom = await resolvePortfolioSender(contact.marqueId);

  try {
    await prisma.outreachTarget.create({
      data: {
        marqueId: contact.marqueId,
        marqueContactId: contact.id,
        firstname: contact.prenom || contact.nom,
        lastname: contact.prenom ? contact.nom : null,
        email,
        company: contact.marque.nom,
        language: contact.language === "en" ? "en" : "fr",
        fromEmail: portfolioFrom.fromEmail,
        createdById: opts.userId,
      },
    });
  } catch (err) {
    // Course entre deux enrôlements parallèles (double-clic / set-markets).
    if ((err as { code?: string })?.code === "P2002") return false;
    throw err;
  }
  await prisma.marqueContact.update({
    where: { id: contact.id },
    data: { emailLookupStatus: "FOUND", emailSuggested: null },
  });
  return true;
}

/**
 * Enrôle un contact BE précis dès qu'il a un email (sélection marché / Prêt).
 */
export async function enrollOneBeContactNow(opts: {
  beneluxContactId: string;
  userId: string;
  allowFrSibling?: boolean;
}): Promise<boolean> {
  const contact = await prisma.beneluxContact.findUnique({
    where: { id: opts.beneluxContactId },
    select: {
      id: true,
      prenom: true,
      nom: true,
      email: true,
      language: true,
      source: true,
      outreachExcluded: true,
      companyId: true,
      company: { select: { nom: true } },
      outreachTargets: { select: { id: true }, take: 1 },
    },
  });
  if (!contact || contact.source !== "CARTO") return false;
  if (contact.outreachExcluded) return false;
  if (contact.outreachTargets.length > 0) return false;
  const email = (contact.email || "").trim().toLowerCase();
  if (!isValidEmail(email)) return false;

  // Unicité globale sur email (comme OutreachTarget FR).
  const existingByEmail = await prisma.beneluxOutreachTarget.findUnique({
    where: { email },
    select: { id: true },
  });
  if (existingByEmail) return false;

  // FR ↔ BE autorisé (talents différents), même en Unique BE.
  const conflict = await findCrossPipelineConflict(email, "benelux", {
    allowClientBeneluxSibling: true,
  });
  if (conflict) return false;

  try {
    await prisma.beneluxOutreachTarget.create({
      data: {
        companyId: contact.companyId,
        beneluxContactId: contact.id,
        firstname: contact.prenom || contact.nom || "Contact",
        lastname: contact.nom || null,
        email,
        companyName: contact.company.nom,
        language: contact.language === "en" ? "en" : "fr",
        createdById: opts.userId,
      },
    });
  } catch (err) {
    if ((err as { code?: string })?.code === "P2002") return false;
    throw err;
  }
  await prisma.beneluxContact.update({
    where: { id: contact.id },
    data: { emailLookupStatus: "FOUND", emailSuggested: null },
  });
  return true;
}

/** Enrôle les contacts BENELUX avec email dès qu'il n'en manque plus. */
export async function tryEnrollBeneluxAfterEmailComplete(opts: {
  companyId: string;
  userId: string;
  /** Emails volontairement placés « FR + BE » : le marché frère n'est pas un conflit. */
  crossMarketEmails?: Set<string>;
  /** Si fourni, n'enrôle que ces contacts (ceux validés au « Prêt » hors conflit). */
  contactIds?: string[];
}): Promise<{ enrolled: number; stillQueued: number }> {
  const company = await prisma.beneluxCompany.findUnique({
    where: { id: opts.companyId },
    select: {
      id: true,
      nom: true,
      contacts: {
        where: {
          source: "CARTO",
          ...ENROLLABLE_BENELUX_CONTACT_WHERE,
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
  if (!company) return { enrolled: 0, stillQueued: 0 };

  const missingEmail = company.contacts.filter(
    (c) => !c.email?.trim() && c.emailLookupStatus !== "NOT_FOUND"
  ).length;
  // On enrôle quand même les contacts déjà emailés : sinon un seul QUEUED
  // restant bloque tout le monde (cas FR+BE fréquent).

  const { routeBeneluxContactToAgencyProspecting } = await import(
    "@/lib/agency-partner"
  );

  let enrolled = 0;
  for (const c of company.contacts) {
    const email = (c.email || "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) continue;

    // Domaine / périmètre agence → Prospection Agences, jamais Benelux clients.
    const routed = await routeBeneluxContactToAgencyProspecting({
      companyId: opts.companyId,
      beneluxContactId: c.id,
      userId: opts.userId,
    });
    if (routed.routed) continue;

    // FR ↔ BE autorisé (talents différents) : le marché frère n'est pas un conflit.
    const conflict = await findCrossPipelineConflict(email, "benelux", {
      allowClientBeneluxSibling: true,
    });
    if (conflict) continue;

    const existing = await prisma.beneluxOutreachTarget.findUnique({
      where: { email },
      select: { id: true },
    });
    if (existing) continue;

    try {
      await prisma.beneluxOutreachTarget.create({
        data: {
          companyId: company.id,
          beneluxContactId: c.id,
          firstname: c.prenom || c.nom || "Contact",
          lastname: c.nom || null,
          email,
          companyName: company.nom,
          language: c.language === "en" ? "en" : "fr",
          createdById: opts.userId,
        },
      });
    } catch (err) {
      if ((err as { code?: string })?.code === "P2002") continue;
      throw err;
    }
    await prisma.beneluxContact.update({
      where: { id: c.id },
      data: { emailLookupStatus: "FOUND", emailSuggested: null },
    });
    enrolled += 1;
  }
  return { enrolled, stillQueued: missingEmail };
}

export async function getEmailSuggestionsForContact(contactId: string) {
  const contact = await prisma.marqueContact.findUnique({
    where: { id: contactId },
    select: {
      id: true,
      prenom: true,
      nom: true,
      emailSuggested: true,
      marqueId: true,
      marque: { select: { siteWeb: true } },
    },
  });
  if (!contact) return null;

  const { pattern, fallbackDomain } = await buildPatternForMarque(
    contact.marqueId,
    contact.marque.siteWeb
  );
  const suggestions = suggestEmailsForContact({
    prenom: contact.prenom,
    nom: contact.nom,
    pattern,
    fallbackDomain,
  });
  return { suggestions, pattern, emailSuggested: contact.emailSuggested };
}
