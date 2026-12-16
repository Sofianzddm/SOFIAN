/**
 * Recalcule Partner.market (+ targets ouverts) via emails contacts + nom.
 * Corrige les agences FR basculées BENELUX (carto BE) et l'inverse.
 *
 * Usage: npx tsx scripts/fix-agency-markets.ts
 */
import { PrismaClient } from "@prisma/client";
import { inferPartnerMarketFromEvidence } from "../src/lib/agency-domains";

const prisma = new PrismaClient();

async function main() {
  const partners = await prisma.partner.findMany({
    select: {
      id: true,
      name: true,
      market: true,
      contactEmail: true,
      agencyContacts: {
        where: { excluded: false },
        select: { email: true },
        take: 200,
      },
    },
    orderBy: { name: "asc" },
  });

  let toFr = 0;
  let toBe = 0;
  let unchanged = 0;
  const samples: { name: string; from: string; to: string }[] = [];

  for (const p of partners) {
    const from = p.market === "BENELUX" ? "BENELUX" : "FR";
    const to = inferPartnerMarketFromEvidence({
      name: p.name,
      emails: [p.contactEmail, ...p.agencyContacts.map((c) => c.email)],
    });

    if (from === to) {
      unchanged += 1;
      continue;
    }

    await prisma.partner.update({
      where: { id: p.id },
      data: { market: to },
    });
    const targets = await prisma.agencyOutreachTarget.updateMany({
      where: {
        partnerId: p.id,
        status: { in: ["TO_CONTACT", "WAITING", "TO_RECONTACT"] },
        market: { not: to },
      },
      data: { market: to },
    });

    if (to === "FR") toFr += 1;
    else toBe += 1;
    if (samples.length < 40) {
      samples.push({ name: p.name, from, to });
    }
    console.log(
      `${from} → ${to} | ${p.name} (targets maj: ${targets.count})`
    );
  }

  // Nettoie les Partners « pourris » issus de périmètres carto trop longs
  // (doublons vides ou quasi vides, noms type description de marque).
  const junk = await prisma.partner.findMany({
    where: {
      OR: [
        { name: { contains: "— Smeg" } },
        { name: { contains: "cité parmi" } },
        { name: { contains: "portefeuille clients" } },
        { name: { contains: "RP Hasbro" } },
        { name: { contains: "division Talents" } },
      ],
    },
    select: {
      id: true,
      name: true,
      market: true,
      _count: {
        select: {
          agencyContacts: true,
          agencyOutreachTargets: true,
          marques: true,
        },
      },
    },
  });

  const junkReport: {
    id: string;
    name: string;
    action: string;
  }[] = [];

  for (const j of junk) {
    if (
      j._count.agencyContacts === 0 &&
      j._count.agencyOutreachTargets === 0
    ) {
      // Garde le lien CRM marques puis soft-désactive (évite casser l'historique).
      await prisma.partner.update({
        where: { id: j.id },
        data: { isActive: false },
      });
      junkReport.push({
        id: j.id,
        name: j.name,
        action: "désactivé (vide)",
      });
    } else {
      junkReport.push({
        id: j.id,
        name: j.name,
        action: `gardé (${j._count.agencyContacts} contacts) — à fusionner manuellement`,
      });
    }
  }

  const after = await prisma.partner.groupBy({
    by: ["market"],
    _count: true,
  });

  console.log(
    JSON.stringify(
      {
        changedToFr: toFr,
        changedToBe: toBe,
        unchanged,
        samples,
        junkReport,
        after,
      },
      null,
      2
    )
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
