import { prisma } from "@/lib/prisma";

const DEFAULT_VENTURES = [
  {
    name: "Glow Up",
    slug: "glow-up",
    color: "#111111",
    notes: "Agence influence / casting / ops",
    sortOrder: 0,
  },
  {
    name: "SDS Pilates",
    slug: "sds-pilates",
    color: "#333333",
    notes: "Studio pilates",
    sortOrder: 1,
  },
  {
    name: "Sds MOVES",
    slug: "sds-moves",
    color: "#555555",
    notes: "Marque / mouvement",
    sortOrder: 2,
  },
  {
    name: "Soleil du sud",
    slug: "soleil-du-sud",
    color: "#777777",
    notes: "Soleil du sud",
    sortOrder: 3,
  },
] as const;

/** Crée les boîtes par défaut si la table est vide. */
export async function ensureDefaultVentures(): Promise<void> {
  const count = await prisma.bureauVenture.count();
  if (count > 0) return;
  await prisma.bureauVenture.createMany({
    data: DEFAULT_VENTURES.map((v) => ({ ...v })),
  });
}
