import { prisma } from "@/lib/prisma";

async function main() {
  const id = "cmt790zhh000dl204ggw3a66g";
  const m = await prisma.marque.findUnique({
    where: { id },
    select: {
      id: true,
      nom: true,
      _count: { select: { contacts: true, partners: true } },
    },
  });
  console.log(JSON.stringify(m, null, 2));

  // Reproduce the include that was failing
  try {
    const full = await prisma.marque.findUnique({
      where: { id },
      include: {
        contacts: {
          take: 1,
          include: {
            sousMarques: { include: { marque: { select: { id: true, nom: true } } } },
          },
        },
        partners: {
          take: 3,
          select: {
            id: true,
            source: true,
            partner: { select: { id: true, name: true } },
          },
        },
      },
    });
    console.log("full ok", full?.nom, "contacts", full?.contacts.length, "partners", full?.partners.length);
  } catch (e) {
    console.error("full failed", e instanceof Error ? e.message : e);
  }

  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
