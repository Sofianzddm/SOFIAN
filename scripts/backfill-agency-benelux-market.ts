/**
 * Backfill : agences mal classées FR → BENELUX + migration Top Secret
 * (contacts @top-secret.be encore dans Prospection Benelux marques).
 *
 * Usage: npx tsx scripts/backfill-agency-benelux-market.ts
 */
import { PrismaClient } from "@prisma/client";
import { inferPartnerMarket } from "../src/lib/agency-domains";
import {
  findOrCreatePartnerByName,
  linkPartnerToMarque,
} from "../src/lib/agency-partner";

const prisma = new PrismaClient();

async function promoteMisclassifiedPartners() {
  const partners = await prisma.partner.findMany({
    select: { id: true, name: true, market: true },
  });

  let promoted = 0;
  for (const p of partners) {
    if (p.market === "BENELUX") continue;
    if (inferPartnerMarket({ name: p.name }) !== "BENELUX") continue;

    await prisma.partner.update({
      where: { id: p.id },
      data: { market: "BENELUX" },
    });
    const updatedTargets = await prisma.agencyOutreachTarget.updateMany({
      where: { partnerId: p.id, market: { not: "BENELUX" } },
      data: { market: "BENELUX" },
    });
    promoted += 1;
    console.log(
      `✓ Partner « ${p.name} » FR → BENELUX (${updatedTargets.count} cible(s))`
    );
  }
  return promoted;
}

async function migrateTopSecretFromBenelux() {
  const contacts = await prisma.beneluxContact.findMany({
    where: {
      OR: [
        { email: { contains: "@top-secret.be", mode: "insensitive" } },
        { email: { contains: "@topsecret.be", mode: "insensitive" } },
        { perimetre: { contains: "Top Secret", mode: "insensitive" } },
      ],
    },
    select: {
      id: true,
      prenom: true,
      nom: true,
      email: true,
      poste: true,
      language: true,
      company: { select: { linkedMarqueId: true } },
    },
  });

  const partner = await findOrCreatePartnerByName(
    "Top Secret Communication",
    null,
    "BENELUX"
  );
  // Force BENELUX même si déjà existant autrement.
  if (partner.market !== "BENELUX") {
    await prisma.partner.update({
      where: { id: partner.id },
      data: { market: "BENELUX" },
    });
  }

  let migrated = 0;
  let linkedMarques = 0;

  for (const c of contacts) {
    if (c.company.linkedMarqueId) {
      const link = await linkPartnerToMarque({
        marqueId: c.company.linkedMarqueId,
        partnerId: partner.id,
        source: "CARTO",
      });
      if (link.created) linkedMarques += 1;
    }

    await prisma.beneluxContact.update({
      where: { id: c.id },
      data: { outreachExcluded: true },
    });

    const email = (c.email || "").trim().toLowerCase();
    if (!email || !email.includes("@")) continue;

    // Sortir du cycle Benelux marques.
    await prisma.beneluxOutreachTarget.deleteMany({ where: { email } });

    const prenom = (c.prenom || "").trim() || (c.nom || "").trim() || "Contact";
    const nom = c.prenom ? (c.nom || "").trim() || null : null;
    const language = c.language === "en" ? "en" : "fr";

    const agencyContact = await prisma.agencyContact.upsert({
      where: { partnerId_email: { partnerId: partner.id, email } },
      update: {
        prenom,
        nom,
        poste: c.poste,
        language,
        emailLookupStatus: "FOUND",
        emailSuggested: null,
        excluded: false,
      },
      create: {
        partnerId: partner.id,
        prenom,
        nom,
        email,
        poste: c.poste,
        language,
        emailLookupStatus: "FOUND",
      },
    });

    const existingAgency = await prisma.agencyOutreachTarget.findUnique({
      where: { email },
      select: { id: true },
    });
    if (!existingAgency) {
      await prisma.agencyOutreachTarget.create({
        data: {
          partnerId: partner.id,
          agencyContactId: agencyContact.id,
          firstname: prenom,
          lastname: nom,
          email,
          company: partner.name,
          partnerSlug: partner.slug,
          language,
          market: "BENELUX",
          createdById: "backfill-agency-benelux",
        },
      });
    } else {
      await prisma.agencyOutreachTarget.update({
        where: { id: existingAgency.id },
        data: {
          partnerId: partner.id,
          agencyContactId: agencyContact.id,
          company: partner.name,
          partnerSlug: partner.slug,
          market: "BENELUX",
        },
      });
    }
    migrated += 1;
    console.log(`✓ ${email} → Prospection Agences BENELUX`);
  }

  return { partnerId: partner.id, migrated, linkedMarques, scanned: contacts.length };
}

async function main() {
  console.log("— Promote partners mal classés —");
  const promoted = await promoteMisclassifiedPartners();
  console.log(`Promus : ${promoted}\n`);

  console.log("— Migrate Top Secret (@top-secret.be) —");
  const top = await migrateTopSecretFromBenelux();
  console.log(
    `Top Secret : ${top.migrated} contact(s) migrés / ${top.scanned} scannés, partner=${top.partnerId}`
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
