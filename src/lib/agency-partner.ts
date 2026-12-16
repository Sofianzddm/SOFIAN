/**
 * Résolution / création d'une agence partenaire (model Partner) par nom, pour
 * la prospection agences. Permet de saisir une agence en champ libre : on
 * réutilise un Partner existant (nom insensible à la casse) ou on en crée un
 * nouveau avec un slug unique (talent book par défaut, /partners/{slug}).
 *
 * Lien Marque ↔ Partner : enregistrement CRM uniquement (pas d'enrôlement
 * Outreach Clients — le contact reste côté AgencyContact).
 *
 * Sync carto : si un contact marque a un email @woo.paris / @nicework.fr / …,
 * on rattache automatiquement l'agence sur la fiche CRM.
 */

import { prisma } from "@/lib/prisma";
import {
  emailDomain,
  isGenericEmailDomain,
} from "@/lib/marque-resolver";
import {
  KNOWN_AGENCY_DOMAINS,
  agencyNameFromEmailDomain,
  agencyNameFromPerimetre,
  inferPartnerMarket,
  inferPartnerMarketFromEvidence,
  isAgencyAsClientMarque,
  isNotAgencyBrandName,
  type PartnerMarket,
} from "@/lib/agency-domains";
import { tryEnrollAgencyAfterEmailComplete } from "@/lib/agency-contact-email";

export {
  KNOWN_AGENCY_DOMAINS,
  agencyNameFromEmailDomain,
  agencyNameFromPerimetre,
  inferPartnerMarket,
  inferPartnerMarketFromEvidence,
  isAgencyAsClientMarque,
  isNotAgencyBrandName,
};
export type { PartnerMarket };

/** Alias de noms Partner déjà en base → nom canonique. */
const AGENCY_NAME_ALIASES: Record<string, string[]> = {
  "WOÔ": [
    "WOÔ",
    "WOO",
    "Woo",
    "WOO Paris",
    "WOO - Groupe L'oreal",
    "WOO - Groupe L’oreal",
    "WOÔ (groupe Olyn)",
  ],
  "Nice Work": ["Nice Work", "NiceWork", "Nice Work Paris", "Nice work"],
  Monks: ["Monks", "MediaMonks", "Media Monks", "MEDIA MONKS PARIS", "Monks Paris"],
  YKONE: ["YKONE", "Ykone"],
  Matriochka: ["Matriochka", "Matriochka Influences"],
  Obviously: ["Obviously", "Obviously.com"],
  "The Utopia": ["The Utopia", "theutopia", "Utopia"],
  Burson: ["Burson", "Burson Global", "BCW"],
  "Allegria Paris": ["Allegria Paris", "allegriaparis", "Allegria"],
  "WE MAJE": ["WE MAJE", "We Maje", "WeMaje", "WE MAJE DAYS"],
  Newscreen: ["Newscreen", "New screen", "New Screen"],
  "Marie-Antoinette": ["Marie-Antoinette", "Marie Antoinette"],
  "Øconnection": [
    "Øconnection",
    "Oconnection",
    "O Connection",
    "Øconnection / Øcube",
    "Ocube",
  ],
  "Jack Taylor": ["Jack Taylor", "Jack Taylor Worldwide"],
  "Dire Agency": ["Dire Agency", "Dire"],
  "Havas Play France": ["Havas Play France", "Havas Play"],
  UPR: ["UPR", "UPR Benelux"],
  "187 COM": ["187 COM", "187", "187com"],
  DEPT: ["DEPT", "DEPT®", "Deptagency", "Dept Agency"],
  "Meet Up Agency": ["Meet Up Agency", "Meet Up", "meetupagency", "Meetup Agency"],
  Monet: ["Monet", "Monet RP"],
  MNSTR: ["MNSTR", "MNSTR, cite Hasbro"],
  FCINQ: ["FCINQ", "FCINQ — Groupe Australie.GAD", "FCINQ - Groupe Australie.GAD"],
  "Publicis Consultants": [
    "Publicis Consultants",
    "Publicis Consultat",
    "Publicis Consultant",
  ],
  "Pascale Venot": [
    "Pascale Venot",
    "Bureau de Presse Pascale Venot",
  ],
  "BeInfluence France": ["BeInfluence France", "BeInfluence"],
  "Progress Communications": [
    "Progress Communications",
    "Progress Communications Belgium",
  ],
  "Fuse France": ["Fuse France", "Fuse"],
  Dresscode: ["Dresscode", "Dresscode Press Office"],
  Wonderful: [
    "Wonderful",
    "Wonderful - Full Influence",
    "Wonderful / Full Influence",
  ],
  Reeach: ["Reeach", "Reeach Agency"],
};

async function findPartnerByCanonicalOrAlias(
  canonicalName: string
): Promise<{ id: string; name: string; slug: string; market: string } | null> {
  const aliases = AGENCY_NAME_ALIASES[canonicalName] || [canonicalName];
  for (const alias of aliases) {
    const hit = await prisma.partner.findFirst({
      where: {
        name: { equals: alias, mode: "insensitive" },
        isActive: true,
        NOT: { name: { contains: "[fusionné" } },
      },
      select: { id: true, name: true, slug: true, market: true },
    });
    if (hit) return hit;
  }
  // Contient (ex. "WOO - Groupe L'oreal") — privilégie les fiches actives.
  const fuzzy = await prisma.partner.findFirst({
    where: {
      isActive: true,
      NOT: { name: { contains: "[fusionné" } },
      OR: aliases.map((a) => ({
        name: { contains: a, mode: "insensitive" as const },
      })),
    },
    select: { id: true, name: true, slug: true, market: true },
  });
  return fuzzy;
}

export function slugifyPartner(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .substring(0, 50);
}

export async function generateUniquePartnerSlug(baseSlug: string): Promise<string> {
  const base = baseSlug || "agence";
  let slug = base;
  let counter = 1;
  for (;;) {
    const existing = await prisma.partner.findUnique({ where: { slug } });
    if (!existing) return slug;
    slug = `${base}-${counter}`;
    counter += 1;
  }
}

/**
 * Aligne Partner.market (+ targets ouverts) sur un marché cible.
 * Autorise FR ↔ BENELUX quand les preuves (emails / nom) le demandent —
 * le hint carto BE ne doit plus laisser une agence .fr coincée en BENELUX.
 */
async function setPartnerMarket(
  partner: { id: string; market: string },
  market: PartnerMarket
): Promise<{ id: string; name: string; slug: string; market: string } | null> {
  if (partner.market === market) return null;

  const updated = await prisma.partner.update({
    where: { id: partner.id },
    data: { market },
    select: { id: true, name: true, slug: true, market: true },
  });
  await prisma.agencyOutreachTarget.updateMany({
    where: {
      partnerId: partner.id,
      status: { in: ["TO_CONTACT", "WAITING", "TO_RECONTACT"] },
      market: { not: market },
    },
    data: { market },
  });
  return updated;
}

async function promotePartnerToBenelux(partner: {
  id: string;
  market: string;
}): Promise<{ id: string; name: string; slug: string; market: string } | null> {
  return setPartnerMarket(partner, "BENELUX");
}

/**
 * Recalcule le marché d'une agence à partir de son nom + emails contacts.
 * Corrige les bascules erronées (agence FR vue depuis une carto BE → BENELUX).
 */
export async function reconcilePartnerMarket(partnerId: string): Promise<{
  id: string;
  name: string;
  slug: string;
  market: string;
  changed: boolean;
  from: string;
  to: string;
}> {
  const partner = await prisma.partner.findUnique({
    where: { id: partnerId },
    select: {
      id: true,
      name: true,
      slug: true,
      market: true,
      contactEmail: true,
      agencyContacts: {
        where: { excluded: false },
        select: { email: true },
        take: 200,
      },
    },
  });
  if (!partner) {
    throw new Error(`Partner introuvable: ${partnerId}`);
  }

  const emails = [
    partner.contactEmail,
    ...partner.agencyContacts.map((c) => c.email),
  ];
  const to = inferPartnerMarketFromEvidence({
    name: partner.name,
    emails,
  });
  const from = partner.market === "BENELUX" ? "BENELUX" : "FR";
  if (from === to) {
    return {
      id: partner.id,
      name: partner.name,
      slug: partner.slug,
      market: from,
      changed: false,
      from,
      to,
    };
  }

  const updated = await setPartnerMarket(partner, to);
  return {
    id: partner.id,
    name: updated?.name || partner.name,
    slug: updated?.slug || partner.slug,
    market: to,
    changed: true,
    from,
    to,
  };
}

function canonicalPartnerName(raw: string): string {
  const key = raw.trim().toLowerCase();
  for (const [canon, aliases] of Object.entries(AGENCY_NAME_ALIASES)) {
    if (canon.toLowerCase() === key) return canon;
    if (aliases.some((a) => a.toLowerCase() === key)) return canon;
  }
  return raw.trim();
}

export async function findOrCreatePartnerByName(
  name: string,
  createdBy?: string | null,
  marketHint?: PartnerMarket | null
): Promise<{ id: string; name: string; slug: string; market: string }> {
  const trimmed = canonicalPartnerName(name);
  // Signaux nom seuls : « Top Secret BE » → BENELUX.
  // Hint = contexte (enrichissement BE / import) : sert à la création SEULEMENT
  // si le nom ne tranche pas. Ne reclasse jamais une fiche existante via hint
  // (Nice Work vue depuis une marque BE reste FR).
  const fromSignals = inferPartnerMarket({ name: trimmed });
  const createMarket = inferPartnerMarket({
    name: trimmed,
    hint: marketHint,
  });

  // Alias connus (WOO Paris → WOÔ, etc.) avant toute création.
  const viaAlias = await findPartnerByCanonicalOrAlias(trimmed);
  if (viaAlias) {
    if (fromSignals === "BENELUX" && viaAlias.market !== "BENELUX") {
      const aligned = await promotePartnerToBenelux(viaAlias);
      return aligned || viaAlias;
    }
    return viaAlias;
  }

  const existing = await prisma.partner.findFirst({
    where: {
      name: { equals: trimmed, mode: "insensitive" },
      isActive: true,
      NOT: { name: { contains: "[fusionné" } },
    },
    select: { id: true, name: true, slug: true, market: true },
  });
  if (existing) {
    if (fromSignals === "BENELUX" && existing.market !== "BENELUX") {
      const aligned = await promotePartnerToBenelux(existing);
      return aligned || existing;
    }
    // Ne PAS forcer BENELUX depuis un hint carto BE sur une fiche déjà FR.
    return existing;
  }

  // Filet anti-doublon : même nom écrit différemment (accents, espaces,
  // ponctuation) → même slug normalisé → on réutilise la fiche existante.
  const baseSlug = slugifyPartner(trimmed);
  if (baseSlug) {
    const bySlug = await prisma.partner.findUnique({
      where: { slug: baseSlug },
      select: { id: true, name: true, slug: true, market: true },
    });
    if (bySlug) {
      if (fromSignals === "BENELUX" && bySlug.market !== "BENELUX") {
        const aligned = await promotePartnerToBenelux(bySlug);
        return aligned || bySlug;
      }
      return bySlug;
    }
  }

  const slug = await generateUniquePartnerSlug(baseSlug);
  return prisma.partner.create({
    data: {
      name: trimmed,
      slug,
      market: createMarket,
      ...(createdBy ? { createdBy } : {}),
    },
    select: { id: true, name: true, slug: true, market: true },
  });
}

/**
 * Attache une agence (Partner) à une fiche marque. Idempotent.
 * Ne crée pas de MarqueContact et n'enrôle pas l'outreach clients.
 */
export async function linkPartnerToMarque(input: {
  marqueId: string;
  partnerId: string;
  source?: string;
  createdById?: string | null;
}): Promise<{ id: string; created: boolean }> {
  const existing = await prisma.marquePartner.findUnique({
    where: {
      marqueId_partnerId: {
        marqueId: input.marqueId,
        partnerId: input.partnerId,
      },
    },
    select: { id: true },
  });
  if (existing) return { id: existing.id, created: false };

  const created = await prisma.marquePartner.create({
    data: {
      marqueId: input.marqueId,
      partnerId: input.partnerId,
      source: (input.source || "INBOUND").trim() || "INBOUND",
      createdById: input.createdById || null,
    },
    select: { id: true },
  });
  return { id: created.id, created: true };
}

/** Retire le lien CRM marque ↔ agence. Idempotent. */
export async function unlinkPartnerFromMarque(input: {
  marqueId: string;
  partnerId: string;
}): Promise<{ removed: boolean }> {
  const result = await prisma.marquePartner.deleteMany({
    where: {
      marqueId: input.marqueId,
      partnerId: input.partnerId,
    },
  });
  return { removed: result.count > 0 };
}

/**
 * Résout une agence à partir d'un email (domaine connu ou Partner déjà en base
 * via AgencyContact / contactEmail).
 */
export async function resolveAgencyFromEmail(
  rawEmail: string | null | undefined
): Promise<{ name: string; domain: string; partnerId?: string } | null> {
  const domain = emailDomain(rawEmail);
  if (!domain || isGenericEmailDomain(domain)) return null;

  const known = KNOWN_AGENCY_DOMAINS[domain];
  if (known) {
    const existing = await findPartnerByCanonicalOrAlias(known);
    if (existing) {
      return { name: known, domain, partnerId: existing.id };
    }
    return { name: known, domain };
  }

  const colleague = await prisma.agencyContact.findFirst({
    where: { email: { endsWith: `@${domain}`, mode: "insensitive" } },
    select: { partner: { select: { id: true, name: true } } },
  });
  if (colleague?.partner) {
    return {
      name: colleague.partner.name,
      domain,
      partnerId: colleague.partner.id,
    };
  }

  const partner = await prisma.partner.findFirst({
    where: { contactEmail: { endsWith: `@${domain}`, mode: "insensitive" } },
    select: { id: true, name: true },
  });
  if (partner) {
    return { name: partner.name, domain, partnerId: partner.id };
  }

  return null;
}

/**
 * Scanne les contacts d'une marque : dès qu'un email @monks.com / @woo.paris /
 * @nicework.fr / … apparaît :
 *  1) rattache l'agence Partner sur la fiche marque (source CARTO)
 *  2) crée/maj le contact dans la fiche agence (AgencyContact)
 * Idempotent — n'enrôle pas l'outreach.
 */
export async function syncMarqueAgenciesFromCartoContacts(opts: {
  marqueId: string;
  createdById?: string | null;
}): Promise<{
  linked: number;
  agencyContactsUpserted: number;
  partners: { id: string; name: string }[];
}> {
  const contacts = await prisma.marqueContact.findMany({
    where: {
      marqueId: opts.marqueId,
      OR: [{ source: "CARTO" }, { source: null }, { source: "AO" }],
    },
    select: {
      id: true,
      email: true,
      perimetre: true,
      prenom: true,
      nom: true,
      poste: true,
      language: true,
    },
    take: 500,
  });

  type Bucket = {
    name: string;
    partnerId?: string;
    people: {
      marqueContactId: string;
      email: string;
      prenom: string;
      nom: string | null;
      poste: string | null;
      language: string;
    }[];
  };

  const byName = new Map<string, Bucket>();

  const addPerson = (
    key: string,
    name: string,
    partnerId: string | undefined,
    person: Bucket["people"][number] | null
  ) => {
    let bucket = byName.get(key);
    if (!bucket) {
      bucket = { name, partnerId, people: [] };
      byName.set(key, bucket);
    } else if (partnerId && !bucket.partnerId) {
      bucket.partnerId = partnerId;
    }
    if (person && !bucket.people.some((p) => p.email === person.email)) {
      bucket.people.push(person);
    }
  };

  for (const c of contacts) {
    const email = (c.email || "").trim().toLowerCase();
    const fromEmail = await resolveAgencyFromEmail(email || null);
    if (fromEmail) {
      const key = fromEmail.name.toLowerCase();
      addPerson(
        key,
        fromEmail.name,
        fromEmail.partnerId,
        email
          ? {
              marqueContactId: c.id,
              email,
              prenom: (c.prenom || "").trim() || c.nom.trim() || "Contact",
              nom: c.prenom ? c.nom.trim() : null,
              poste: c.poste,
              language: c.language || "fr",
            }
          : null
      );
      continue;
    }
    const fromPerim = agencyNameFromPerimetre(c.perimetre);
    if (fromPerim) {
      // Périmètre « Agence X » sans email : lie l'agence CRM ; le contact
      // reste enrichissable, puis route vers prospection agence au « Prêt ».
      addPerson(fromPerim.toLowerCase(), fromPerim, undefined, null);
    }
  }

  const partners: { id: string; name: string }[] = [];
  let linked = 0;
  let agencyContactsUpserted = 0;

  for (const entry of byName.values()) {
    let resolved = entry.partnerId
      ? await prisma.partner.findUnique({
          where: { id: entry.partnerId },
          select: { id: true, name: true, slug: true, market: true },
        })
      : null;
    if (!resolved) {
      resolved = await findPartnerByCanonicalOrAlias(entry.name);
    }
    if (!resolved) {
      resolved = await findOrCreatePartnerByName(
        entry.name,
        opts.createdById || null,
        "FR"
      );
    } else if (
      inferPartnerMarket({ name: resolved.name }) === "BENELUX"
    ) {
      resolved = (await promotePartnerToBenelux(resolved)) || resolved;
    }

    const result = await linkPartnerToMarque({
      marqueId: opts.marqueId,
      partnerId: resolved.id,
      source: "CARTO",
      createdById: opts.createdById || null,
    });
    if (result.created) linked += 1;
    if (!partners.some((p) => p.id === resolved!.id)) {
      partners.push({ id: resolved.id, name: resolved.name });
    }

    for (const person of entry.people) {
      try {
        const existing = await prisma.agencyContact.findFirst({
          where: {
            partnerId: resolved.id,
            email: { equals: person.email, mode: "insensitive" },
          },
          select: { id: true },
        });
        if (existing) {
          await prisma.agencyContact.update({
            where: { id: existing.id },
            data: {
              prenom: person.prenom,
              nom: person.nom,
              poste: person.poste,
              language: person.language === "en" ? "en" : "fr",
            },
          });
        } else {
          await prisma.agencyContact.create({
            data: {
              partnerId: resolved.id,
              prenom: person.prenom,
              nom: person.nom,
              email: person.email,
              poste: person.poste,
              language: person.language === "en" ? "en" : "fr",
              createdById: opts.createdById || null,
            },
          });
        }
        agencyContactsUpserted += 1;
        // Hors outreach clients — visible uniquement côté Agences.
        await prisma.marqueContact.update({
          where: { id: person.marqueContactId },
          data: { outreachExcluded: true },
        });
      } catch (e) {
        console.warn("[agency-partner] upsert AgencyContact:", person.email, e);
      }
    }
  }

  return { linked, agencyContactsUpserted, partners };
}

/**
 * Dès qu'un MarqueContact a un email d'agence : CRM fiche marque + fiche
 * Partner, exclusion outreach clients, enrôlement prospection agence.
 * Utilisé par lab/carto2 (Prêt enrichissement) et filet anti-enrôlement client.
 */
async function resolvePartnerForRouting(opts: {
  partnerId?: string | null;
  overrideName?: string;
  fromEmail?: { partnerId?: string; name: string } | null;
  fromPerim?: string | null;
  email?: string | null;
  userId: string;
  marketHint?: PartnerMarket | null;
}): Promise<{ id: string; name: string; slug: string; market: string }> {
  let partner = opts.partnerId
    ? await prisma.partner.findUnique({
        where: { id: opts.partnerId },
        select: { id: true, name: true, slug: true, market: true },
      })
    : opts.fromEmail?.partnerId
      ? await prisma.partner.findUnique({
          where: { id: opts.fromEmail.partnerId },
          select: { id: true, name: true, slug: true, market: true },
        })
      : null;

  const canonical =
    (opts.overrideName || "").trim() ||
    opts.fromEmail?.name ||
    opts.fromPerim ||
    partner?.name ||
    "Agence";

  const market = inferPartnerMarket({
    name: canonical,
    email: opts.email,
    hint: opts.marketHint,
  });

  if (!partner && (opts.overrideName || "").trim()) {
    partner = await findOrCreatePartnerByName(
      (opts.overrideName || "").trim(),
      opts.userId,
      market
    );
  }
  if (!partner) {
    partner = await findPartnerByCanonicalOrAlias(canonical);
  }
  if (!partner) {
    partner = await findOrCreatePartnerByName(canonical, opts.userId, market);
  } else if (
    inferPartnerMarket({ name: partner.name, email: opts.email }) === "BENELUX"
  ) {
    partner =
      (await promotePartnerToBenelux(partner)) || partner;
  }

  return partner;
}

export async function routeMarqueContactToAgencyProspecting(opts: {
  marqueId: string;
  marqueContactId: string;
  userId: string;
  /** Override UI étape 2 : Partner choisi. */
  partnerId?: string | null;
  /** Override UI étape 2 : nom libre → findOrCreate. */
  partnerName?: string | null;
  /** Override UI : forcer client direct (pas de routage agence). */
  forceClient?: boolean;
  /** Contexte marché de la fiche source (FR enrichissement → FR). */
  marketHint?: PartnerMarket | null;
}): Promise<{
  routed: boolean;
  partnerId?: string;
  partnerName?: string;
  agencyContactId?: string;
  enrolled: boolean;
}> {
  if (opts.forceClient) return { routed: false, enrolled: false };

  const contact = await prisma.marqueContact.findFirst({
    where: { id: opts.marqueContactId, marqueId: opts.marqueId },
    select: {
      id: true,
      email: true,
      prenom: true,
      nom: true,
      poste: true,
      language: true,
      perimetre: true,
      marque: { select: { nom: true } },
    },
  });
  if (!contact) return { routed: false, enrolled: false };

  const email = (contact.email || "").trim().toLowerCase();
  // Exception : prospection directe de l'agence-as-marque (ex. Reech en FR clients)
  // → ne pas rerouter vers Prospection Agences.
  if (isAgencyAsClientMarque(contact.marque?.nom, email)) {
    return { routed: false, enrolled: false };
  }
  const overrideName = (opts.partnerName || "").trim();
  const hasOverride = Boolean(opts.partnerId || overrideName);
  const marketHint = opts.marketHint === "BENELUX" ? "BENELUX" : "FR";

  if (!email || !email.includes("@")) {
    // Sans email : on lie l'agence sur la fiche marque, mais on NE sort PAS
    // de la file d'enrichissement — l'étape 2 doit encore trouver le mail
    // et confirmer / choisir l'agence.
    const fromPerim = agencyNameFromPerimetre(contact.perimetre);
    if (!hasOverride && !fromPerim) return { routed: false, enrolled: false };
    const partner = await resolvePartnerForRouting({
      partnerId: opts.partnerId,
      overrideName,
      fromPerim,
      userId: opts.userId,
      marketHint,
    });
    await linkPartnerToMarque({
      marqueId: opts.marqueId,
      partnerId: partner.id,
      source: "CARTO",
      createdById: opts.userId,
    });
    const nextPerim =
      contact.perimetre?.trim() ||
      (overrideName || fromPerim ? `Agence ${partner.name}` : null);
    if (nextPerim && nextPerim !== contact.perimetre) {
      await prisma.marqueContact.update({
        where: { id: contact.id },
        data: { perimetre: nextPerim },
      });
    }
    return {
      routed: true,
      partnerId: partner.id,
      partnerName: partner.name,
      enrolled: false,
    };
  }

  const fromEmail = hasOverride ? null : await resolveAgencyFromEmail(email);
  const fromPerim =
    !hasOverride && !fromEmail
      ? agencyNameFromPerimetre(contact.perimetre)
      : null;
  if (!hasOverride && !fromEmail && !fromPerim) {
    return { routed: false, enrolled: false };
  }

  const partner = await resolvePartnerForRouting({
    partnerId: opts.partnerId,
    overrideName,
    fromEmail,
    fromPerim,
    email,
    userId: opts.userId,
    marketHint,
  });

  await linkPartnerToMarque({
    marqueId: opts.marqueId,
    partnerId: partner.id,
    source: "CARTO",
    createdById: opts.userId,
  });

  const prenom =
    (contact.prenom || "").trim() || contact.nom.trim() || "Contact";
  const nom = contact.prenom ? contact.nom.trim() : null;
  const language = contact.language === "en" ? "en" : "fr";

  let agencyContact = await prisma.agencyContact.findFirst({
    where: {
      partnerId: partner.id,
      email: { equals: email, mode: "insensitive" },
    },
    select: { id: true },
  });
  if (agencyContact) {
    await prisma.agencyContact.update({
      where: { id: agencyContact.id },
      data: {
        prenom,
        nom,
        poste: contact.poste,
        language,
        emailLookupStatus: "FOUND",
        emailSuggested: null,
        excluded: false,
      },
    });
  } else {
    agencyContact = await prisma.agencyContact.create({
      data: {
        partnerId: partner.id,
        prenom,
        nom,
        email,
        poste: contact.poste,
        language,
        emailLookupStatus: "FOUND",
        createdById: opts.userId,
      },
      select: { id: true },
    });
  }

  await prisma.marqueContact.update({
    where: { id: contact.id },
    data: {
      outreachExcluded: true,
      emailLookupStatus: "FOUND",
      emailSuggested: null,
    },
  });

  const enroll = await tryEnrollAgencyAfterEmailComplete({
    partnerId: partner.id,
    userId: opts.userId,
    contactIds: [agencyContact.id],
  });
  // Déjà en cycle (souvent via une autre marque) = quand même « mis ».

  return {
    routed: true,
    partnerId: partner.id,
    partnerName: partner.name,
    agencyContactId: agencyContact.id,
    enrolled: enroll.enrolled > 0 || enroll.alreadyTracked > 0,
  };
}

/**
 * Même logique que routeMarqueContactToAgencyProspecting, depuis une fiche
 * Benelux : contact agence → Partner (marché BENELUX si signaux / hint) +
 * prospection agences, hors cycle Benelux marques.
 */
export async function routeBeneluxContactToAgencyProspecting(opts: {
  companyId: string;
  beneluxContactId: string;
  userId: string;
  partnerId?: string | null;
  partnerName?: string | null;
  forceClient?: boolean;
}): Promise<{
  routed: boolean;
  partnerId?: string;
  partnerName?: string;
  agencyContactId?: string;
  enrolled: boolean;
}> {
  if (opts.forceClient) return { routed: false, enrolled: false };

  const contact = await prisma.beneluxContact.findFirst({
    where: { id: opts.beneluxContactId, companyId: opts.companyId },
    select: {
      id: true,
      email: true,
      prenom: true,
      nom: true,
      poste: true,
      language: true,
      perimetre: true,
      company: { select: { nom: true, linkedMarqueId: true } },
    },
  });
  if (!contact) return { routed: false, enrolled: false };

  const email = (contact.email || "").trim().toLowerCase();
  const overrideName = (opts.partnerName || "").trim();
  const hasOverride = Boolean(opts.partnerId || overrideName);

  if (!email || !email.includes("@")) {
    const fromPerim = agencyNameFromPerimetre(contact.perimetre);
    if (!hasOverride && !fromPerim) return { routed: false, enrolled: false };
    const partner = await resolvePartnerForRouting({
      partnerId: opts.partnerId,
      overrideName,
      fromPerim,
      userId: opts.userId,
      marketHint: "BENELUX",
    });
    if (contact.company.linkedMarqueId) {
      await linkPartnerToMarque({
        marqueId: contact.company.linkedMarqueId,
        partnerId: partner.id,
        source: "CARTO",
        createdById: opts.userId,
      });
    }
    return {
      routed: true,
      partnerId: partner.id,
      partnerName: partner.name,
      enrolled: false,
    };
  }

  const fromEmail = hasOverride ? null : await resolveAgencyFromEmail(email);
  const fromPerim =
    !hasOverride && !fromEmail
      ? agencyNameFromPerimetre(contact.perimetre)
      : null;
  if (!hasOverride && !fromEmail && !fromPerim) {
    return { routed: false, enrolled: false };
  }

  const partner = await resolvePartnerForRouting({
    partnerId: opts.partnerId,
    overrideName,
    fromEmail,
    fromPerim,
    email,
    userId: opts.userId,
    marketHint: "BENELUX",
  });

  if (contact.company.linkedMarqueId) {
    await linkPartnerToMarque({
      marqueId: contact.company.linkedMarqueId,
      partnerId: partner.id,
      source: "CARTO",
      createdById: opts.userId,
    });
  }

  const prenom =
    (contact.prenom || "").trim() || (contact.nom || "").trim() || "Contact";
  const nom = contact.prenom ? (contact.nom || "").trim() || null : null;
  const language = contact.language === "en" ? "en" : "fr";

  let agencyContact = await prisma.agencyContact.findFirst({
    where: {
      partnerId: partner.id,
      email: { equals: email, mode: "insensitive" },
    },
    select: { id: true },
  });
  if (agencyContact) {
    await prisma.agencyContact.update({
      where: { id: agencyContact.id },
      data: {
        prenom,
        nom,
        poste: contact.poste,
        language,
        emailLookupStatus: "FOUND",
        emailSuggested: null,
        excluded: false,
      },
    });
  } else {
    agencyContact = await prisma.agencyContact.create({
      data: {
        partnerId: partner.id,
        prenom,
        nom,
        email,
        poste: contact.poste,
        language,
        emailLookupStatus: "FOUND",
        createdById: opts.userId,
      },
      select: { id: true },
    });
  }

  await prisma.beneluxContact.update({
    where: { id: contact.id },
    data: {
      outreachExcluded: true,
      emailLookupStatus: "FOUND",
      emailSuggested: null,
    },
  });

  const enroll = await tryEnrollAgencyAfterEmailComplete({
    partnerId: partner.id,
    userId: opts.userId,
    contactIds: [agencyContact.id],
  });

  return {
    routed: true,
    partnerId: partner.id,
    partnerName: partner.name,
    agencyContactId: agencyContact.id,
    enrolled: enroll.enrolled > 0 || enroll.alreadyTracked > 0,
  };
}

export type CartoAgencyIngestRow = {
  prenom?: string | null;
  nom?: string | null;
  poste?: string | null;
  perimetre?: string | null;
  linkedinUrl?: string | null;
  email?: string | null;
  language?: string | null;
};

/**
 * Commit carto pipeline2 : les contacts « Agence … » vont DIRECTEMENT sur
 * Partner / AgencyContact (file /enrichissement onglet Agences ou cycle),
 * jamais en outreach marque / Benelux clients.
 */
export async function ingestCartoAgencyContacts(opts: {
  rows: CartoAgencyIngestRow[];
  userId: string;
  marketHint: PartnerMarket;
  /** Lien CRM marque FR (si dispo). */
  marqueId?: string | null;
}): Promise<{
  created: number;
  queued: number;
  enrolled: number;
  skipped: number;
  partners: { id: string; name: string }[];
}> {
  let created = 0;
  let queued = 0;
  let enrolled = 0;
  let skipped = 0;
  const partners: { id: string; name: string }[] = [];

  for (const row of opts.rows) {
    const agencyName =
      agencyNameFromPerimetre(row.perimetre) ||
      agencyNameFromEmailDomain(row.email) ||
      looseAgencyNameFromPerimetre(row.perimetre) ||
      null;
    if (!agencyName || isNotAgencyBrandName(agencyName)) {
      skipped += 1;
      continue;
    }

    const partner = await findOrCreatePartnerByName(
      agencyName,
      opts.userId,
      opts.marketHint
    );
    if (!partners.some((p) => p.id === partner.id)) {
      partners.push({ id: partner.id, name: partner.name });
    }

    if (opts.marqueId) {
      await linkPartnerToMarque({
        marqueId: opts.marqueId,
        partnerId: partner.id,
        source: "CARTO",
        createdById: opts.userId,
      });
    }

    const prenom =
      (row.prenom || "").trim() || (row.nom || "").trim() || "Contact";
    const nom = row.prenom ? (row.nom || "").trim() || null : null;
    const language = row.language === "en" ? "en" : "fr";
    const email = (row.email || "").trim().toLowerCase();
    const hasEmail = Boolean(email && email.includes("@"));
    const linkedinUrl = (row.linkedinUrl || "").trim() || null;

    let agencyContact = hasEmail
      ? await prisma.agencyContact.findFirst({
          where: {
            partnerId: partner.id,
            email: { equals: email, mode: "insensitive" },
          },
          select: { id: true, email: true },
        })
      : await prisma.agencyContact.findFirst({
          where: {
            partnerId: partner.id,
            email: null,
            prenom: { equals: prenom, mode: "insensitive" },
            ...(nom
              ? { nom: { equals: nom, mode: "insensitive" } }
              : { OR: [{ nom: null }, { nom: "" }] }),
          },
          select: { id: true, email: true },
        });

    if (agencyContact) {
      await prisma.agencyContact.update({
        where: { id: agencyContact.id },
        data: {
          prenom,
          nom,
          poste: (row.poste || "").trim() || null,
          linkedinUrl: linkedinUrl || undefined,
          language,
          excluded: false,
          ...(hasEmail
            ? {
                email,
                emailLookupStatus: "FOUND",
                emailSuggested: null,
              }
            : {
                emailLookupStatus: "QUEUED",
                emailLookupQueuedAt: new Date(),
              }),
        },
      });
    } else {
      agencyContact = await prisma.agencyContact.create({
        data: {
          partnerId: partner.id,
          prenom,
          nom,
          email: hasEmail ? email : null,
          poste: (row.poste || "").trim() || null,
          linkedinUrl,
          language,
          createdById: opts.userId,
          ...(hasEmail
            ? { emailLookupStatus: "FOUND" as const }
            : {
                emailLookupStatus: "QUEUED" as const,
                emailLookupQueuedAt: new Date(),
              }),
        },
        select: { id: true, email: true },
      });
      created += 1;
    }

    if (hasEmail) {
      const enroll = await tryEnrollAgencyAfterEmailComplete({
        partnerId: partner.id,
        userId: opts.userId,
        contactIds: [agencyContact.id],
      });
      if (enroll.enrolled > 0 || enroll.alreadyTracked > 0) enrolled += 1;
    } else {
      queued += 1;
    }
  }

  // Ré-aligne le marché sur les emails réellement ingérés (évite agence FR
  // créée via hint BENELUX d'une carto BE).
  for (const p of partners) {
    try {
      await reconcilePartnerMarket(p.id);
    } catch (e) {
      console.warn("[agency-partner] reconcile market:", p.name, e);
    }
  }

  return { created, queued, enrolled, skipped, partners };
}

/** Extraire un nom d'agence même si le libellé n'est pas pile « Agence X ». */
function looseAgencyNameFromPerimetre(
  perimetre: string | null | undefined
): string | null {
  const raw = (perimetre || "").trim();
  if (!raw || !/\bagence\b/i.test(raw)) return null;
  const after = raw.match(/\bagence\s+(.+)$/i);
  if (after?.[1]) {
    const name = after[1].trim().replace(/\s+/g, " ");
    if (
      name &&
      !/^marque$/i.test(name) &&
      !/^groupe$/i.test(name) &&
      !isNotAgencyBrandName(name)
    ) {
      return name;
    }
  }
  return null;
}

/**
 * True si on peut résoudre un nom d'agence (sinon le contact reste sur la
 * fiche marque — jamais drop silencieux).
 */
export function isCartoAgencyRow(row: {
  perimetre?: string | null;
  email?: string | null;
}): boolean {
  const name =
    agencyNameFromPerimetre(row.perimetre) ||
    agencyNameFromEmailDomain(row.email) ||
    looseAgencyNameFromPerimetre(row.perimetre);
  if (!name) return false;
  if (isNotAgencyBrandName(name)) return false;
  return true;
}
