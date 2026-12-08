import { syncMarqueAgenciesFromCartoContacts } from "@/lib/agency-partner";
import { prisma } from "@/lib/prisma";

const exemples = [
  "olaplex",
  "Maybelline",
  "Fenty Beauty",
  "Avène",
  "Bondi Sands",
  "Biotherm",
  "Amika",
  "Azzaro",
  "Armani Beauty",
];

async function main() {
  for (const nom of exemples) {
    const m =
      (await prisma.marque.findFirst({
        where: { nom: { equals: nom, mode: "insensitive" } },
        select: { id: true, nom: true },
      })) ||
      (await prisma.marque.findFirst({
        where: { nom: { contains: nom, mode: "insensitive" } },
        select: { id: true, nom: true },
      }));
    if (!m) {
      console.log("skip", nom);
      continue;
    }
    const r = await syncMarqueAgenciesFromCartoContacts({ marqueId: m.id });
    console.log(
      m.nom,
      "→ linked",
      r.linked,
      r.partners.map((p) => p.name).join(", ") || "(none)"
    );
  }
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
