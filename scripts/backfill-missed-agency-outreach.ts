/**
 * Backfill rapide : contacts « Agence X » encore en outreach marque/BE
 * → Partner + /agency-outreach (marché FR ou BENELUX selon la source).
 *
 * Usage: npx tsx scripts/backfill-missed-agency-outreach.ts
 */
import { PrismaClient } from "@prisma/client";
import {
  agencyNameFromEmailDomain,
  agencyNameFromPerimetre,
  inferPartnerMarket,
} from "../src/lib/agency-domains";
import {
  findOrCreatePartnerByName,
  linkPartnerToMarque,
} from "../src/lib/agency-partner";
import { findOrCreateMarque } from "../src/lib/marque-resolver";

const prisma = new PrismaClient();
const ACTOR = "backfill-missed-agency";

function isStrictAgencyPerim(perimetre: string | null | undefined): boolean {
  return /^(?:autre\s+)?agence\s+.+/i.test((perimetre || "").trim());
}

function resolveAgencyName(opts: {
  perimetre?: string | null;
  email?: string | null;
}): string | null {
  const known =
    agencyNameFromPerimetre(opts.perimetre) ||
    agencyNameFromEmailDomain(opts.email);
  if (known) return known;
  const raw = (opts.perimetre || "").trim();
  const m = raw.match(/^(?:autre\s+)?agence\s+(.+)$/i);
  if (!m?.[1]) return null;
  let name = m[1].trim().replace(/\s+/g, " ");
  // Couper notes / em-dash / parenthèses longues
  name = name.split(/\s+[—–]\s+/)[0]?.trim() || name;
  name = name.replace(/\s*\([^)]{20,}\)\s*$/, "").trim();
  if (!name || /^marque$/i.test(name) || /^groupe$/i.test(name)) return null;
  // Trop long = périmètre pourri, pas un nom d'agence
  if (name.length > 60) return null;
  return name;
}

type SourceRow = {
  market: "FR" | "BENELUX";
  contactId: string;
  marqueId: string | null;
  brandName: string;
  companyId: string | null;
  prenom: string;
  nom: string | null;
  email: string;
  poste: string | null;
  language: string;
  linkedinUrl: string | null;
  perimetre: string | null;
};

async function loadCandidates(): Promise<SourceRow[]> {
  const [fr, be] = await Promise.all([
    prisma.marqueContact.findMany({
      where: {
        source: "CARTO",
        email: { not: null },
        NOT: { email: "" },
        OR: [
          { perimetre: { startsWith: "Agence", mode: "insensitive" } },
          { perimetre: { startsWith: "Autre agence", mode: "insensitive" } },
        ],
      },
      select: {
        id: true,
        prenom: true,
        nom: true,
        email: true,
        poste: true,
        perimetre: true,
        language: true,
        linkedinUrl: true,
        marqueId: true,
        marque: { select: { nom: true } },
      },
    }),
    prisma.beneluxContact.findMany({
      where: {
        source: "CARTO",
        email: { not: null },
        NOT: { email: "" },
        OR: [
          { perimetre: { startsWith: "Agence", mode: "insensitive" } },
          { perimetre: { startsWith: "Autre agence", mode: "insensitive" } },
        ],
      },
      select: {
        id: true,
        prenom: true,
        nom: true,
        email: true,
        poste: true,
        perimetre: true,
        language: true,
        linkedinUrl: true,
        companyId: true,
        company: { select: { nom: true, linkedMarqueId: true } },
      },
    }),
  ]);

  const out: SourceRow[] = [];
  for (const r of fr) {
    if (!isStrictAgencyPerim(r.perimetre)) continue;
    const email = (r.email || "").trim().toLowerCase();
    if (!email.includes("@")) continue;
    out.push({
      market: "FR",
      contactId: r.id,
      marqueId: r.marqueId,
      brandName: r.marque.nom,
      companyId: null,
      prenom: (r.prenom || "").trim() || (r.nom || "").trim() || "Contact",
      nom: r.prenom ? (r.nom || "").trim() || null : null,
      email,
      poste: r.poste,
      language: r.language === "en" ? "en" : "fr",
      linkedinUrl: r.linkedinUrl,
      perimetre: r.perimetre,
    });
  }
  for (const r of be) {
    if (!isStrictAgencyPerim(r.perimetre)) continue;
    const email = (r.email || "").trim().toLowerCase();
    if (!email.includes("@")) continue;
    out.push({
      market: "BENELUX",
      contactId: r.id,
      marqueId: r.company.linkedMarqueId,
      brandName: r.company.nom,
      companyId: r.companyId,
      prenom: (r.prenom || "").trim() || (r.nom || "").trim() || "Contact",
      nom: r.prenom ? (r.nom || "").trim() || null : null,
      email,
      poste: r.poste,
      language: r.language === "en" ? "en" : "fr",
      linkedinUrl: r.linkedinUrl,
      perimetre: r.perimetre,
    });
  }
  return out;
}

async function main() {
  console.log("Chargement candidats…");
  const all = await loadCandidates();
  const emails = [...new Set(all.map((r) => r.email))];
  console.log(`Candidats: ${all.length} lignes · ${emails.length} emails uniques`);

  const already = await prisma.agencyOutreachTarget.findMany({
    where: { email: { in: emails } },
    select: { email: true, market: true },
  });
  const alreadySet = new Set(already.map((a) => a.email.toLowerCase()));
  console.log(`Déjà en agency-outreach: ${alreadySet.size}`);

  // Une ligne par email (préfère BENELUX si les deux)
  const byEmail = new Map<string, SourceRow>();
  for (const row of all) {
    const prev = byEmail.get(row.email);
    if (!prev || (prev.market === "FR" && row.market === "BENELUX")) {
      byEmail.set(row.email, row);
    }
  }

  const todo = [...byEmail.values()].filter((r) => !alreadySet.has(r.email));
  console.log(`À basculer: ${todo.length}`);

  const partnerCache = new Map<
    string,
    { id: string; name: string; slug: string; market: string }
  >();
  const marqueCache = new Map<string, string>();

  let migrated = 0;
  let linked = 0;
  let errors = 0;
  const byAgency = new Map<string, { market: string; n: number }>();

  for (let i = 0; i < todo.length; i++) {
    const row = todo[i]!;
    try {
      const agencyName = resolveAgencyName({
        perimetre: row.perimetre,
        email: row.email,
      });
      if (!agencyName) {
        console.warn(`skip no-name ${row.email} · ${row.perimetre}`);
        continue;
      }

      // Marché = source (FR fiche → FR, BE fiche → BENELUX), sauf signal fort contraire
      const market =
        row.market === "BENELUX"
          ? "BENELUX"
          : inferPartnerMarket({
                name: agencyName,
                email: row.email,
                hint: "FR",
              }) === "BENELUX"
            ? "BENELUX"
            : "FR";

      const cacheKey = `${agencyName.toLowerCase()}::${market}`;
      let partner = partnerCache.get(cacheKey);
      if (!partner) {
        partner = await findOrCreatePartnerByName(agencyName, ACTOR, market);
        if (partner.market !== market) {
          await prisma.partner.update({
            where: { id: partner.id },
            data: { market },
          });
          partner = { ...partner, market };
        }
        partnerCache.set(cacheKey, partner);
      }

      // Lien CRM marque
      let marqueId = row.marqueId;
      if (!marqueId && row.companyId) {
        const cached = marqueCache.get(row.brandName.toLowerCase());
        if (cached) marqueId = cached;
        else {
          const twin = await findOrCreateMarque({
            name: row.brandName || "Marque",
            source: "IMPORT",
          });
          marqueId = twin.marqueId;
          marqueCache.set(row.brandName.toLowerCase(), marqueId);
          await prisma.beneluxCompany.update({
            where: { id: row.companyId },
            data: { linkedMarqueId: marqueId },
          });
        }
      }
      if (marqueId) {
        await linkPartnerToMarque({
          marqueId,
          partnerId: partner.id,
          source: "CARTO",
          createdById: ACTOR,
        });
        linked += 1;
      }

      const agencyContact = await prisma.agencyContact.upsert({
        where: {
          partnerId_email: { partnerId: partner.id, email: row.email },
        },
        update: {
          prenom: row.prenom,
          nom: row.nom,
          poste: row.poste,
          linkedinUrl: row.linkedinUrl || undefined,
          language: row.language,
          emailLookupStatus: "FOUND",
          emailSuggested: null,
          excluded: false,
        },
        create: {
          partnerId: partner.id,
          prenom: row.prenom,
          nom: row.nom,
          email: row.email,
          poste: row.poste,
          linkedinUrl: row.linkedinUrl,
          language: row.language,
          emailLookupStatus: "FOUND",
          createdById: ACTOR,
        },
      });

      // Sortir des pipelines marque / Benelux
      await prisma.outreachTarget.deleteMany({ where: { email: row.email } });
      await prisma.beneluxOutreachTarget.deleteMany({
        where: { email: row.email },
      });

      if (row.market === "FR") {
        await prisma.marqueContact.update({
          where: { id: row.contactId },
          data: {
            outreachExcluded: true,
            emailLookupStatus: "FOUND",
            emailSuggested: null,
          },
        });
      } else {
        await prisma.beneluxContact.update({
          where: { id: row.contactId },
          data: {
            outreachExcluded: true,
            emailLookupStatus: "FOUND",
            emailSuggested: null,
          },
        });
      }

      // Aussi exclure les jumeaux même email sur d'autres fiches
      await prisma.marqueContact.updateMany({
        where: {
          email: { equals: row.email, mode: "insensitive" },
          outreachExcluded: false,
        },
        data: { outreachExcluded: true },
      });
      await prisma.beneluxContact.updateMany({
        where: {
          email: { equals: row.email, mode: "insensitive" },
          outreachExcluded: false,
        },
        data: { outreachExcluded: true },
      });

      const existingTarget = await prisma.agencyOutreachTarget.findUnique({
        where: { email: row.email },
        select: { id: true },
      });
      if (existingTarget) {
        await prisma.agencyOutreachTarget.update({
          where: { id: existingTarget.id },
          data: {
            partnerId: partner.id,
            agencyContactId: agencyContact.id,
            firstname: row.prenom,
            lastname: row.nom,
            company: partner.name,
            partnerSlug: partner.slug,
            language: row.language,
            market,
          },
        });
      } else {
        await prisma.agencyOutreachTarget.create({
          data: {
            partnerId: partner.id,
            agencyContactId: agencyContact.id,
            firstname: row.prenom,
            lastname: row.nom,
            email: row.email,
            company: partner.name,
            partnerSlug: partner.slug,
            language: row.language,
            market,
            createdById: ACTOR,
          },
        });
      }

      migrated += 1;
      const key = `${partner.name} [${market}]`;
      const cur = byAgency.get(key) || { market, n: 0 };
      cur.n += 1;
      byAgency.set(key, cur);

      if ((i + 1) % 10 === 0 || i === todo.length - 1) {
        console.log(`… ${i + 1}/${todo.length} (migrés ${migrated})`);
      }
    } catch (e) {
      errors += 1;
      console.error(`ERR ${row.email}:`, e instanceof Error ? e.message : e);
    }
  }

  // Aligner marché des cibles déjà présentes mais mal taguées (ex. Publicis NL)
  // — uniquement celles issues de ce passage via partner market mismatch
  console.log("\n=== DONE ===");
  console.log(`migrés: ${migrated}`);
  console.log(`liens marque: ${linked}`);
  console.log(`erreurs: ${errors}`);
  console.log(
    "par agence:",
    [...byAgency.entries()]
      .sort((a, b) => b[1].n - a[1].n)
      .map(([k, v]) => `${k} ×${v.n}`)
      .join("\n  ")
  );

  // Vérif restante
  const still = await prisma.agencyOutreachTarget.count({
    where: { email: { in: todo.map((t) => t.email) } },
  });
  console.log(`vérif targets créés parmi todo: ${still}/${todo.length}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
