/**
 * Bascule les fausses « agences » (Puig, Deciem, …) vers des fiches Marque
 * + enrôlement Outreach Clients FR si pas déjà suivi.
 *
 * Usage: npx tsx scripts/enroll-brands-as-marques.ts
 */
import { PrismaClient } from "@prisma/client";
import { findOrCreateMarque } from "../src/lib/marque-resolver";

const prisma = new PrismaClient();
let ACTOR = "";

async function ensureMarque(name: string) {
  const r = await findOrCreateMarque({ name, source: "IMPORT" });
  return r.marqueId;
}

async function upsertMarqueContact(opts: {
  marqueId: string;
  prenom: string;
  nom: string | null;
  email: string;
  poste?: string | null;
  language?: string;
}) {
  const email = opts.email.toLowerCase().trim();
  const existing = await prisma.marqueContact.findFirst({
    where: {
      marqueId: opts.marqueId,
      email: { equals: email, mode: "insensitive" },
    },
  });
  if (existing) {
    await prisma.marqueContact.update({
      where: { id: existing.id },
      data: {
        prenom: opts.prenom || existing.prenom,
        nom: opts.nom || existing.nom,
        poste: opts.poste || existing.poste,
        outreachExcluded: false,
        emailLookupStatus: "FOUND",
        emailSuggested: null,
      },
    });
    return existing.id;
  }
  const created = await prisma.marqueContact.create({
    data: {
      marqueId: opts.marqueId,
      prenom: opts.prenom || null,
      nom: opts.nom || opts.prenom || "Contact",
      email,
      poste: opts.poste || null,
      language: opts.language === "en" ? "en" : "fr",
      source: "IMPORT",
      emailLookupStatus: "FOUND",
      outreachExcluded: false,
    },
  });
  return created.id;
}

async function enrollFr(opts: {
  marqueId: string;
  marqueContactId: string;
  company: string;
  prenom: string;
  nom: string | null;
  email: string;
  language?: string;
}) {
  const email = opts.email.toLowerCase();
  const existing = await prisma.outreachTarget.findUnique({
    where: { email },
    select: { id: true, status: true, marqueId: true },
  });
  if (existing) {
    // Rattache à la bonne marque si orphelin / autre fiche
    if (existing.marqueId !== opts.marqueId) {
      await prisma.outreachTarget.update({
        where: { id: existing.id },
        data: {
          marqueId: opts.marqueId,
          marqueContactId: opts.marqueContactId,
          company: opts.company,
          firstname: opts.prenom,
          lastname: opts.nom,
        },
      });
      return "linked";
    }
    return "already";
  }

  // Pas d'enrôlement agence concurrent
  const agency = await prisma.agencyOutreachTarget.findUnique({
    where: { email },
    select: { id: true },
  });
  if (agency) return "agency";

  await prisma.outreachTarget.create({
    data: {
      marqueId: opts.marqueId,
      marqueContactId: opts.marqueContactId,
      firstname: opts.prenom || "Contact",
      lastname: opts.nom,
      email,
      company: opts.company,
      language: opts.language === "en" ? "en" : "fr",
      createdById: ACTOR,
    },
  });
  return "created";
}

async function moveAgencyContactsToMarque(
  partnerNamePattern: string,
  marqueId: string,
  companyName: string,
  emailFilter?: (email: string) => boolean
) {
  const contacts = await prisma.agencyContact.findMany({
    where: {
      partner: { name: { contains: partnerNamePattern, mode: "insensitive" } },
      email: { not: null },
    },
  });

  const stats = { moved: 0, enrolled: 0, already: 0, skipped: 0 };
  for (const c of contacts) {
    const email = (c.email || "").toLowerCase();
    if (!email) continue;
    if (emailFilter && !emailFilter(email)) {
      stats.skipped += 1;
      continue;
    }
    const contactId = await upsertMarqueContact({
      marqueId,
      prenom: c.prenom,
      nom: c.nom,
      email,
      poste: c.poste,
      language: c.language,
    });
    stats.moved += 1;
    const r = await enrollFr({
      marqueId,
      marqueContactId: contactId,
      company: companyName,
      prenom: c.prenom,
      nom: c.nom,
      email,
      language: c.language,
    });
    if (r === "created") stats.enrolled += 1;
    else if (r === "already" || r === "linked") stats.already += 1;
    else stats.skipped += 1;
  }
  return stats;
}

async function main() {
  const admin = await prisma.user.findFirst({
    where: { role: "ADMIN", actif: true },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  if (!admin) throw new Error("no admin");
  ACTOR = admin.id;

  const report: Record<string, unknown> = {};

  // ——— Puig ———
  {
    const marqueId = await ensureMarque("Puig");
    const stats = await moveAgencyContactsToMarque("Puig", marqueId, "Puig");
    // Un-exclude @puig.com contacts wrongly excluded when routed to agency
    await prisma.marqueContact.updateMany({
      where: {
        email: { endsWith: "@puig.com", mode: "insensitive" },
        outreachExcluded: true,
      },
      data: { outreachExcluded: false },
    });
    report.Puig = { marqueId, ...stats };
  }

  // ——— Deciem / The Ordinary ———
  {
    const marqueId = await ensureMarque("The Ordinary");
    // Alias Deciem
    await findOrCreateMarque({ name: "Deciem", source: "IMPORT" });
    const stats = await moveAgencyContactsToMarque(
      "deciem",
      marqueId,
      "The Ordinary"
    );
    await prisma.marqueContact.updateMany({
      where: {
        email: { endsWith: "@deciem.com", mode: "insensitive" },
        outreachExcluded: true,
      },
      data: { outreachExcluded: false },
    });
    report.Deciem = { marqueId, ...stats };
  }

  // ——— Interparfums ———
  {
    const marqueId = await ensureMarque("Interparfums");
    const lacoste = await ensureMarque("Lacoste");
    const ipStats = await moveAgencyContactsToMarque(
      "Interparfums",
      marqueId,
      "Interparfums",
      (e) => e.endsWith("@interparfums.fr") || e.endsWith("@interparfums.com")
    );
    const lacosteStats = await moveAgencyContactsToMarque(
      "Interparfums",
      lacoste,
      "Lacoste",
      (e) => e.endsWith("@lacoste.com")
    );
    await prisma.marqueContact.updateMany({
      where: {
        email: { endsWith: "@interparfums.fr", mode: "insensitive" },
        outreachExcluded: true,
      },
      data: { outreachExcluded: false },
    });
    report.Interparfums = { marqueId, ipStats, lacosteStats };
  }

  // ——— KIKO — déjà OK, just ensure ———
  {
    const marqueId = await ensureMarque("KIKO Milano");
    const count = await prisma.marqueContact.count({ where: { marqueId } });
    const enrolled = await prisma.outreachTarget.count({
      where: { marqueId },
    });
    report.Kiko = { marqueId, contacts: count, enrolled };
  }

  // ——— Oviva ———
  {
    const marqueId = await ensureMarque("Oviva");
    report.Oviva = { marqueId, contacts: 0, note: "fiche créée (pas de contacts connus)" };
  }

  // ——— Spring Health ———
  {
    const marqueId = await ensureMarque("Spring Health");
    // Contact mal placé sur Babbel
    const wrong = await prisma.marqueContact.findFirst({
      where: {
        email: { equals: "rockford.yapp@springhealth.com", mode: "insensitive" },
      },
    });
    if (wrong && wrong.marqueId !== marqueId) {
      // Déplace vers Spring Health
      const dup = await prisma.marqueContact.findFirst({
        where: {
          marqueId,
          email: { equals: "rockford.yapp@springhealth.com", mode: "insensitive" },
        },
      });
      if (dup) {
        await prisma.marqueContact.delete({ where: { id: wrong.id } });
      } else {
        await prisma.marqueContact.update({
          where: { id: wrong.id },
          data: {
            marqueId,
            outreachExcluded: false,
            emailLookupStatus: "FOUND",
          },
        });
      }
    }
    const contactId = await upsertMarqueContact({
      marqueId,
      prenom: "Rockford",
      nom: "Yapp IV",
      email: "rockford.yapp@springhealth.com",
      language: "en",
    });
    const enroll = await enrollFr({
      marqueId,
      marqueContactId: contactId,
      company: "Spring Health",
      prenom: "Rockford",
      nom: "Yapp IV",
      email: "rockford.yapp@springhealth.com",
      language: "en",
    });
    // Agency leftover
    await moveAgencyContactsToMarque("Spring Health", marqueId, "Spring Health");
    report.SpringHealth = { marqueId, enroll };
  }

  // ——— JPMorganChase ———
  {
    const marqueId = await ensureMarque("JPMorganChase");
    report.JPMorganChase = {
      marqueId,
      contacts: 0,
      note: "fiche créée (pas de contacts connus)",
    };
  }

  // ——— Omio ———
  {
    const marqueId = await ensureMarque("Omio");
    const stats = await moveAgencyContactsToMarque("Omio", marqueId, "Omio");
    report.Omio = { marqueId, ...stats };
  }

  console.log(JSON.stringify(report, null, 2));

  // Vérif finale
  const names = [
    "Puig",
    "The Ordinary",
    "Interparfums",
    "KIKO Milano",
    "Oviva",
    "Spring Health",
    "JPMorganChase",
    "Omio",
  ];
  const verify = [];
  for (const n of names) {
    const m = await prisma.marque.findFirst({
      where: { nom: { equals: n, mode: "insensitive" } },
      select: {
        nom: true,
        id: true,
        _count: { select: { contacts: true } },
      },
    });
    if (!m) {
      verify.push({ name: n, ok: false });
      continue;
    }
    const enrolled = await prisma.outreachTarget.count({
      where: { marqueId: m.id },
    });
    const agencyLeft = await prisma.agencyOutreachTarget.count({
      where: {
        email: {
          in: (
            await prisma.marqueContact.findMany({
              where: { marqueId: m.id, email: { not: null } },
              select: { email: true },
            })
          )
            .map((c) => (c.email || "").toLowerCase())
            .filter(Boolean),
        },
      },
    });
    verify.push({
      name: m.nom,
      contacts: m._count.contacts,
      enrolledFr: enrolled,
      stillAgencyTargets: agencyLeft,
    });
  }
  console.log("VERIFY", JSON.stringify(verify, null, 2));
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
