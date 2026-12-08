import prisma from "@/lib/prisma";
import { KNOWN_AGENCY_DOMAINS } from "@/lib/agency-partner";

async function main() {
  const email = "joyce.shembo@monks.com";
  const domain = "monks.com";

  const partnerByName = await prisma.partner.findMany({
    where: { name: { contains: "monk", mode: "insensitive" } },
    select: {
      id: true,
      name: true,
      slug: true,
      contactEmail: true,
      market: true,
      _count: { select: { agencyContacts: true, marques: true } },
    },
  });

  const agencyContacts = await prisma.agencyContact.findMany({
    where: {
      OR: [
        { email: { equals: email, mode: "insensitive" } },
        { email: { endsWith: `@${domain}`, mode: "insensitive" } },
      ],
    },
    select: {
      id: true,
      prenom: true,
      nom: true,
      email: true,
      partner: { select: { name: true } },
    },
    take: 20,
  });

  const marqueContacts = await prisma.marqueContact.findMany({
    where: {
      OR: [
        { email: { equals: email, mode: "insensitive" } },
        { email: { endsWith: `@${domain}`, mode: "insensitive" } },
      ],
    },
    select: {
      prenom: true,
      nom: true,
      email: true,
      poste: true,
      perimetre: true,
      source: true,
      marque: { select: { id: true, nom: true } },
    },
    take: 20,
  });

  console.log("known domain:", KNOWN_AGENCY_DOMAINS[domain] || null);
  console.log("partners:", JSON.stringify(partnerByName, null, 2));
  console.log("agencyContacts:", JSON.stringify(agencyContacts, null, 2));
  console.log("marqueContacts:", JSON.stringify(marqueContacts, null, 2));
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
