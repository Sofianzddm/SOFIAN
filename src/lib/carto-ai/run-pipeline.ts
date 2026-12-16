/**
 * Commit pipeline : import contacts CARTO → enrichissement auto → enrollment.
 * FR → fiche marque CRM · BENELUX → fiche benelux_companies.
 * Étape 2 lab : skipAutoEnrich → BrandEnrichPanel.
 */

import { prisma } from "@/lib/prisma";
import { findOrCreateMarque } from "@/lib/marque-resolver";
import { findOrCreateBeneluxCompany } from "@/lib/benelux-company";
import { contactPersonKey } from "@/lib/contact-person-key";
import { domainFromWebsite } from "@/lib/email-pattern";
import { compareEnrichmentProviders } from "@/lib/enrichment/compare";
import { writeMarqueContactEmail } from "@/lib/marque-contact-email";
import { writeBeneluxContactEmail } from "@/lib/benelux-contact-email";
import {
  queueMarqueEnrichissement,
  queueBeneluxEnrichissement,
  tryEnrollMarqueAfterEmailComplete,
  tryEnrollBeneluxAfterEmailComplete,
} from "@/lib/envoyer-marque-outreach";
import { CARTO_AI_MAX_CONTACTS } from "@/lib/carto-ai/constants";
import type { CartoAiContactCandidate } from "@/lib/carto-ai/types";
import {
  ingestCartoAgencyContacts,
  isCartoAgencyRow,
  syncMarqueAgenciesFromCartoContacts,
} from "@/lib/agency-partner";
import { CANNES_CONTACT_SOURCE } from "@/lib/cannes-partenaires/contacts";

function clean(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim() : "";
  return s || null;
}

export type CartoAiFicheMarket = "FR" | "BENELUX" | "BOTH";

export type CartoAiCommitResult = {
  marqueId: string;
  company: string;
  market: CartoAiFicheMarket;
  fichePath: string;
  /** Présent si market=BOTH — fiche Benelux créée/liée. */
  marqueIdBe?: string;
  fichePathBe?: string;
  created: number;
  skipped: number;
  emailsAuto: number;
  queued: number;
  enrolled: number;
  contactIds: string[];
  /** Contacts « Agence … » détournés vers Partner / file Agences. */
  agencyCreated?: number;
  agencyQueued?: number;
  agencyEnrolled?: number;
  agencyNames?: string[];
};

function contactFields(row: CartoAiContactCandidate) {
  const marche =
    row.marche === "EU" || row.marche === "INT" ? row.marche : "FR";
  const noteBits = [
    marche === "FR" ? "France" : marche === "EU" ? "Europe" : "International",
    clean(row.note),
    row.sources?.length ? `Sources: ${row.sources.join(", ")}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const perimetre = clean(row.perimetre) || (noteBits || null);
  const priorite = clean(row.priorite)
    ? `${clean(row.priorite)} · ${marche}`
    : marche;
  return { perimetre, priorite };
}

async function commitFrance(opts: {
  company: string;
  marqueId?: string | null;
  domain?: string | null;
  language: "fr" | "en";
  selectedRows: CartoAiContactCandidate[];
  userId: string;
  skipAutoEnrich?: boolean;
  /**
   * Cannes Partenaires : contacts hors cycle outreach FR + hors file
   * /enrichissement globale. Enrichissement via module Cannes uniquement.
   */
  cannesIsolated?: boolean;
}): Promise<CartoAiCommitResult> {
  const company = opts.company.trim();
  const allRows = opts.selectedRows.slice(0, CARTO_AI_MAX_CONTACTS);
  // Agences → aussi Partner / Prospection Agences, MAIS restent sur la fiche
  // marque pour l'enrichissement (BrandEnrichPanel). Ne plus les retirer.
  const agencyRows = opts.cannesIsolated
    ? []
    : allRows.filter((r) => isCartoAgencyRow({ perimetre: r.perimetre }));
  const rows = allRows;

  let marqueId = opts.marqueId?.trim() || "";
  if (marqueId) {
    const exists = await prisma.marque.findUnique({
      where: { id: marqueId },
      select: { id: true },
    });
    if (!exists) throw new Error("Fiche marque introuvable");
  } else {
    const resolved = await findOrCreateMarque({
      name: company || "Marque",
      source: "IMPORT",
      createDefaults: opts.domain
        ? {
            siteWeb: opts.domain.startsWith("http")
              ? opts.domain
              : `https://${opts.domain}`,
          }
        : undefined,
    });
    marqueId = resolved.marqueId;
  }

  let agencyCreated = 0;
  let agencyQueued = 0;
  let agencyEnrolled = 0;
  let agencyNames: string[] = [];
  if (agencyRows.length > 0) {
    const agency = await ingestCartoAgencyContacts({
      rows: agencyRows.map((r) => ({
        prenom: r.prenom,
        nom: r.nom,
        poste: r.poste,
        perimetre: contactFields(r).perimetre,
        linkedinUrl: r.linkedinUrl,
        language: opts.language,
      })),
      userId: opts.userId,
      marketHint: "FR",
      marqueId,
    });
    agencyCreated = agency.created;
    agencyQueued = agency.queued;
    agencyEnrolled = agency.enrolled;
    agencyNames = agency.partners.map((p) => p.name);
  }

  const cartoSource = opts.cannesIsolated ? CANNES_CONTACT_SOURCE : "CARTO";
  const marque = await prisma.marque.findUnique({
    where: { id: marqueId },
    select: {
      id: true,
      nom: true,
      siteWeb: true,
      contacts: {
        // Cannes : dédup uniquement parmi les contacts isolés (jamais le CRM outreach).
        where: { source: cartoSource },
        select: { prenom: true, nom: true, email: true, linkedinUrl: true },
      },
    },
  });
  if (!marque) throw new Error("Marque introuvable");

  if (opts.domain && !marque.siteWeb) {
    await prisma.marque.update({
      where: { id: marqueId },
      data: {
        siteWeb: opts.domain.startsWith("http")
          ? opts.domain
          : `https://${opts.domain}`,
      },
    });
  }

  const existingNames = new Set(
    marque.contacts
      .map((c) => contactPersonKey(c.prenom, c.nom))
      .filter(Boolean)
  );
  const existingLinkedin = new Set(
    marque.contacts
      .map((c) => (c.linkedinUrl || "").trim().toLowerCase())
      .filter(Boolean)
  );

  let created = 0;
  let skipped = 0;
  const contactIds: string[] = [];

  for (const row of rows) {
    const prenom = clean(row.prenom);
    const nom = clean(row.nom) || prenom;
    if (!nom) {
      skipped += 1;
      continue;
    }
    const nameKey = contactPersonKey(prenom, nom);
    const li = clean(row.linkedinUrl)?.toLowerCase() || null;
    if (
      (nameKey && existingNames.has(nameKey)) ||
      (li && existingLinkedin.has(li))
    ) {
      const existing = await prisma.marqueContact.findFirst({
        where: {
          marqueId,
          source: cartoSource,
          OR: [
            ...(li
              ? [{ linkedinUrl: { equals: li, mode: "insensitive" as const } }]
              : []),
            {
              nom: { equals: nom, mode: "insensitive" },
              ...(prenom
                ? { prenom: { equals: prenom, mode: "insensitive" as const } }
                : {}),
            },
          ],
        },
        select: { id: true, language: true },
      });
      if (existing) {
        contactIds.push(existing.id);
        // Re-commit carto avec EN/FR : mettre à jour la langue même si le contact existe déjà
        // (sinon l'UI « EN » n'a aucun effet et l'envoi Joey reste en FR).
        const wantLang = opts.language === "en" ? "en" : "fr";
        const patch: {
          language?: string;
          outreachExcluded?: boolean;
          emailLookupStatus?: string | null;
        } = {};
        if (String(existing.language || "").toLowerCase() !== wantLang) {
          patch.language = wantLang;
        }
        if (opts.cannesIsolated) {
          patch.outreachExcluded = true;
          // Pas de QUEUED global : la file /enrichissement filtre outreachExcluded=false
        }
        if (Object.keys(patch).length > 0) {
          await prisma.marqueContact.update({
            where: { id: existing.id },
            data: patch,
          });
        }
      }
      skipped += 1;
      continue;
    }

    const fields = contactFields(row);
    const contact = await prisma.marqueContact.create({
      data: {
        marqueId,
        prenom,
        nom,
        email: null,
        poste: clean(row.poste),
        perimetre: fields.perimetre,
        localisation: clean(row.localisation),
        priorite: fields.priorite,
        linkedinUrl: clean(row.linkedinUrl),
        language: opts.language,
        // CANNES_CARTO = isolé : invisible outreach / file enrichissement / CRM marques
        source: cartoSource,
        outreachExcluded: Boolean(opts.cannesIsolated),
        // Cannes : pas de QUEUED → invisible dans /enrichissement global
        emailLookupStatus: opts.cannesIsolated ? null : undefined,
      },
    });
    contactIds.push(contact.id);
    if (nameKey) existingNames.add(nameKey);
    if (li) existingLinkedin.add(li);
    created += 1;
  }

  // Isolation Cannes : jamais de file enrichissement outreach / enrollment FR
  const queue = opts.cannesIsolated
    ? { ok: true as const, queued: 0 }
    : await queueMarqueEnrichissement({ marqueId });
  const queued = queue.ok ? queue.queued : 0;

  let emailsAuto = 0;
  let enrolled = 0;

  if (!opts.skipAutoEnrich && !opts.cannesIsolated) {
    const domain =
      opts.domain?.replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0] ||
      domainFromWebsite(marque.siteWeb);

    const enrichedIds: string[] = [];
    const toEnrich = await prisma.marqueContact.findMany({
      where: {
        id: { in: contactIds },
        marqueId,
        OR: [{ email: null }, { email: "" }],
      },
      select: {
        id: true,
        prenom: true,
        nom: true,
        linkedinUrl: true,
      },
    });

    for (const c of toEnrich) {
      try {
        const result = await compareEnrichmentProviders({
          prenom: c.prenom,
          nom: c.nom,
          linkedinUrl: c.linkedinUrl,
          company: marque.nom,
          domain,
        });
        if (result.agreement.length >= 1) {
          await writeMarqueContactEmail(c.id, marqueId, result.agreement[0]!);
          emailsAuto += 1;
          enrichedIds.push(c.id);
        }
      } catch (e) {
        console.warn(`[carto-ai] enrich ${c.id}:`, e);
      }
    }

    const enroll = await tryEnrollMarqueAfterEmailComplete({
      marqueId,
      userId: opts.userId,
      contactIds: enrichedIds.length ? enrichedIds : undefined,
    });
    enrolled = enroll.enrolled;
  }

  // Cannes : jamais de sync agences / prospection — hors CRM outreach.
  if (!opts.cannesIsolated) {
    try {
      await syncMarqueAgenciesFromCartoContacts({
        marqueId,
        createdById: opts.userId,
      });
    } catch (e) {
      console.warn("[carto-ai] sync agences:", e);
    }

    // Contacts déjà emailés (carto / auto-enrich) → prospection agence si domaine.
    try {
      const { routeMarqueContactToAgencyProspecting } = await import(
        "@/lib/agency-partner"
      );
      for (const cid of contactIds) {
        await routeMarqueContactToAgencyProspecting({
          marqueId,
          marqueContactId: cid,
          userId: opts.userId,
        });
      }
    } catch (e) {
      console.warn("[carto-ai] route agences:", e);
    }
  }

  console.log(
    `[carto-ai] commit marque=${marque.nom} created=${created} auto=${emailsAuto} enrolled=${enrolled} agency=${agencyCreated}+q${agencyQueued} skipAuto=${Boolean(opts.skipAutoEnrich)}`
  );

  return {
    marqueId,
    company: marque.nom,
    market: "FR",
    fichePath: `/marques/${marqueId}`,
    created,
    skipped,
    emailsAuto,
    queued: Math.max(0, queued - emailsAuto),
    enrolled,
    contactIds,
    agencyCreated,
    agencyQueued,
    agencyEnrolled,
    agencyNames,
  };
}

async function commitBenelux(opts: {
  company: string;
  companyId?: string | null;
  domain?: string | null;
  language: "fr" | "en";
  selectedRows: CartoAiContactCandidate[];
  userId: string;
  skipAutoEnrich?: boolean;
}): Promise<CartoAiCommitResult> {
  const companyName = opts.company.trim();
  const allRows = opts.selectedRows.slice(0, CARTO_AI_MAX_CONTACTS);
  // Agences → aussi Partner / Prospection Agences, MAIS restent sur la fiche
  // Benelux pour l'enrichissement. Ne plus les retirer de la liste.
  const agencyRows = allRows.filter((r) =>
    isCartoAgencyRow({ perimetre: r.perimetre })
  );
  const rows = allRows;

  let companyId = opts.companyId?.trim() || "";
  if (companyId) {
    const exists = await prisma.beneluxCompany.findUnique({
      where: { id: companyId },
      select: { id: true },
    });
    if (!exists) throw new Error("Fiche Benelux introuvable");
  } else {
    const resolved = await findOrCreateBeneluxCompany(
      companyName || "Entreprise",
      opts.userId
    );
    companyId = resolved.id;
  }

  const company = await prisma.beneluxCompany.findUnique({
    where: { id: companyId },
    select: {
      id: true,
      nom: true,
      siteWeb: true,
      linkedMarqueId: true,
      contacts: {
        where: { source: "CARTO" },
        select: { prenom: true, nom: true, email: true, linkedinUrl: true },
      },
    },
  });
  if (!company) throw new Error("Entreprise Benelux introuvable");

  let agencyCreated = 0;
  let agencyQueued = 0;
  let agencyEnrolled = 0;
  let agencyNames: string[] = [];
  if (agencyRows.length > 0) {
    // Toujours un lien CRM marque ↔ agence (onglet Agences de la fiche).
    let linkMarqueId = company.linkedMarqueId;
    if (!linkMarqueId) {
      const twin = await findOrCreateMarque({
        name: company.nom || companyName || "Marque",
        source: "IMPORT",
      });
      linkMarqueId = twin.marqueId;
      await prisma.beneluxCompany.update({
        where: { id: companyId },
        data: { linkedMarqueId: linkMarqueId },
      });
    }
    const agency = await ingestCartoAgencyContacts({
      rows: agencyRows.map((r) => ({
        prenom: r.prenom,
        nom: r.nom,
        poste: r.poste,
        perimetre: contactFields(r).perimetre,
        linkedinUrl: r.linkedinUrl,
        language: opts.language,
      })),
      userId: opts.userId,
      marketHint: "BENELUX",
      marqueId: linkMarqueId,
    });
    agencyCreated = agency.created;
    agencyQueued = agency.queued;
    agencyEnrolled = agency.enrolled;
    agencyNames = agency.partners.map((p) => p.name);
  }

  if (opts.domain && !company.siteWeb) {
    await prisma.beneluxCompany.update({
      where: { id: companyId },
      data: {
        siteWeb: opts.domain.startsWith("http")
          ? opts.domain
          : `https://${opts.domain}`,
      },
    });
  }

  const existingNames = new Set(
    company.contacts
      .map((c) => contactPersonKey(c.prenom, c.nom))
      .filter(Boolean)
  );
  const existingLinkedin = new Set(
    company.contacts
      .map((c) => (c.linkedinUrl || "").trim().toLowerCase())
      .filter(Boolean)
  );

  let created = 0;
  let skipped = 0;
  const contactIds: string[] = [];

  for (const row of rows) {
    const prenom = clean(row.prenom);
    const nom = clean(row.nom) || prenom;
    if (!nom) {
      skipped += 1;
      continue;
    }
    const nameKey = contactPersonKey(prenom, nom);
    const li = clean(row.linkedinUrl)?.toLowerCase() || null;
    if (
      (nameKey && existingNames.has(nameKey)) ||
      (li && existingLinkedin.has(li))
    ) {
      const existing = await prisma.beneluxContact.findFirst({
        where: {
          companyId,
          source: "CARTO",
          OR: [
            ...(li
              ? [{ linkedinUrl: { equals: li, mode: "insensitive" as const } }]
              : []),
            {
              nom: { equals: nom, mode: "insensitive" },
              ...(prenom
                ? { prenom: { equals: prenom, mode: "insensitive" as const } }
                : {}),
            },
          ],
        },
        select: { id: true, language: true },
      });
      if (existing) {
        contactIds.push(existing.id);
        // Aligné sur commitFrance : re-commit EN/FR met à jour la langue
        // même si le contact BE existe déjà (sinon l’UI EN n’a aucun effet).
        const wantLang = opts.language === "en" ? "en" : "fr";
        if (String(existing.language || "").toLowerCase() !== wantLang) {
          await prisma.beneluxContact.update({
            where: { id: existing.id },
            data: { language: wantLang },
          });
        }
      }
      skipped += 1;
      continue;
    }

    const fields = contactFields(row);
    const contact = await prisma.beneluxContact.create({
      data: {
        companyId,
        prenom: prenom || nom || "Contact",
        nom: prenom ? nom : null,
        email: null,
        poste: clean(row.poste),
        perimetre: fields.perimetre,
        localisation: clean(row.localisation),
        priorite: fields.priorite,
        linkedinUrl: clean(row.linkedinUrl),
        language: opts.language,
        source: "CARTO",
        outreachExcluded: false,
      },
    });
    contactIds.push(contact.id);
    if (nameKey) existingNames.add(nameKey);
    if (li) existingLinkedin.add(li);
    created += 1;
  }

  const queue = await queueBeneluxEnrichissement({ companyId });
  const queued = queue.ok ? queue.queued : 0;

  let emailsAuto = 0;
  let enrolled = 0;

  if (!opts.skipAutoEnrich) {
    const domain =
      opts.domain?.replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0] ||
      domainFromWebsite(company.siteWeb);

    const enrichedIds: string[] = [];
    const toEnrich = await prisma.beneluxContact.findMany({
      where: {
        id: { in: contactIds },
        companyId,
        OR: [{ email: null }, { email: "" }],
      },
      select: {
        id: true,
        prenom: true,
        nom: true,
        linkedinUrl: true,
      },
    });

    for (const c of toEnrich) {
      try {
        const result = await compareEnrichmentProviders({
          prenom: c.prenom,
          nom: c.nom || c.prenom || "",
          linkedinUrl: c.linkedinUrl,
          company: company.nom,
          domain,
        });
        if (result.agreement.length >= 1) {
          await writeBeneluxContactEmail(c.id, companyId, result.agreement[0]!);
          emailsAuto += 1;
          enrichedIds.push(c.id);
        }
      } catch (e) {
        console.warn(`[carto-ai] enrich BE ${c.id}:`, e);
      }
    }

    const enroll = await tryEnrollBeneluxAfterEmailComplete({
      companyId,
      userId: opts.userId,
      contactIds: enrichedIds.length ? enrichedIds : undefined,
    });
    enrolled = enroll.enrolled;
  }

  console.log(
    `[carto-ai] commit BE company=${company.nom} created=${created} auto=${emailsAuto} enrolled=${enrolled} agency=${agencyCreated}+q${agencyQueued} skipAuto=${Boolean(opts.skipAutoEnrich)}`
  );

  return {
    marqueId: companyId,
    company: company.nom,
    market: "BENELUX",
    fichePath: `/marques/benelux/${companyId}`,
    created,
    skipped,
    emailsAuto,
    queued: Math.max(0, queued - emailsAuto),
    enrolled,
    contactIds,
    agencyCreated,
    agencyQueued,
    agencyEnrolled,
    agencyNames,
  };
}

export async function commitCartoAiPipeline(opts: {
  company: string;
  /** Fiche FR (marqueId) ou Benelux (companyId). Absente → find-or-create par nom. */
  marqueId?: string | null;
  domain?: string | null;
  language: "fr" | "en";
  market?: CartoAiFicheMarket;
  selectedRows: CartoAiContactCandidate[];
  userId: string;
  skipAutoEnrich?: boolean;
  /**
   * market=BOTH :
   * - true (défaut) → mêmes contacts sur FR + BE (parcours FR+BE lab)
   * - false → contacts FR + coquille BE vide (parcours « FR → puis BE »)
   */
  mirrorBeContacts?: boolean;
  /** Cannes Partenaires — hors outreach FR / file enrichissement globale. */
  cannesIsolated?: boolean;
}): Promise<CartoAiCommitResult> {
  const company = opts.company.trim();
  if (!company && !opts.marqueId) throw new Error("Fiche requise");
  if (!opts.selectedRows.length) throw new Error("Aucun contact sélectionné");

  if (opts.market === "BOTH") {
    const fr = await commitFrance({
      company: company || "Marque",
      marqueId: opts.marqueId,
      domain: opts.domain,
      language: opts.language,
      selectedRows: opts.selectedRows,
      userId: opts.userId,
      skipAutoEnrich: opts.skipAutoEnrich,
      cannesIsolated: opts.cannesIsolated,
    });
    const beName = fr.company || company || "Entreprise";
    const mirror = opts.mirrorBeContacts !== false;

    if (mirror) {
      // FR+BE : mêmes contacts sur les deux fiches (pas de 2ᵉ analyse).
      const be = await commitBenelux({
        company: beName,
        companyId: null,
        domain: opts.domain,
        language: opts.language,
        selectedRows: opts.selectedRows,
        userId: opts.userId,
        skipAutoEnrich: opts.skipAutoEnrich,
      });
      try {
        await prisma.beneluxCompany.update({
          where: { id: be.marqueId },
          data: { linkedMarqueId: fr.marqueId },
        });
      } catch (e) {
        console.warn("[carto-ai] link BE→FR:", e);
      }
      const agencyNames = Array.from(
        new Set([...(fr.agencyNames || []), ...(be.agencyNames || [])])
      );
      return {
        marqueId: fr.marqueId,
        company: fr.company,
        market: "BOTH",
        fichePath: fr.fichePath,
        marqueIdBe: be.marqueId,
        fichePathBe: be.fichePath,
        created: fr.created + be.created,
        skipped: fr.skipped + be.skipped,
        emailsAuto: fr.emailsAuto + be.emailsAuto,
        queued: fr.queued + be.queued,
        enrolled: fr.enrolled + be.enrolled,
        contactIds: [...fr.contactIds, ...be.contactIds],
        agencyCreated: (fr.agencyCreated || 0) + (be.agencyCreated || 0),
        agencyQueued: (fr.agencyQueued || 0) + (be.agencyQueued || 0),
        agencyEnrolled: (fr.agencyEnrolled || 0) + (be.agencyEnrolled || 0),
        agencyNames,
      };
    }

    // FR → puis BE : coquille Benelux liée, contacts = 2ᵉ carto plus tard.
    const beShell = await findOrCreateBeneluxCompany(beName, opts.userId);
    try {
      await prisma.beneluxCompany.update({
        where: { id: beShell.id },
        data: { linkedMarqueId: fr.marqueId },
      });
    } catch (e) {
      console.warn("[carto-ai] link BE→FR:", e);
    }
    return {
      marqueId: fr.marqueId,
      company: fr.company,
      market: "BOTH",
      fichePath: fr.fichePath,
      marqueIdBe: beShell.id,
      fichePathBe: `/marques/benelux/${beShell.id}`,
      created: fr.created,
      skipped: fr.skipped,
      emailsAuto: fr.emailsAuto,
      queued: fr.queued,
      enrolled: fr.enrolled,
      contactIds: fr.contactIds,
      agencyCreated: fr.agencyCreated,
      agencyQueued: fr.agencyQueued,
      agencyEnrolled: fr.agencyEnrolled,
      agencyNames: fr.agencyNames,
    };
  }

  if (opts.market === "BENELUX") {
    return commitBenelux({
      company: company || "Entreprise",
      companyId: opts.marqueId,
      domain: opts.domain,
      language: opts.language,
      selectedRows: opts.selectedRows,
      userId: opts.userId,
      skipAutoEnrich: opts.skipAutoEnrich,
    });
  }

  return commitFrance({
    company: company || "Marque",
    marqueId: opts.marqueId,
    domain: opts.domain,
    language: opts.language,
    selectedRows: opts.selectedRows,
    userId: opts.userId,
    skipAutoEnrich: opts.skipAutoEnrich,
    cannesIsolated: opts.cannesIsolated,
  });
}
