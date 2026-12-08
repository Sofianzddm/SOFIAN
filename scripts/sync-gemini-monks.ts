import prisma from "@/lib/prisma";
import { syncMarqueAgenciesFromCartoContacts } from "@/lib/agency-partner";

async function main() {
  const id = "cmt790zhh000dl204ggw3a66g";
  const r = await syncMarqueAgenciesFromCartoContacts({ marqueId: id });
  console.log(JSON.stringify(r, null, 2));
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
