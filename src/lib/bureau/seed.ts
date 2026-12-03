import { prisma } from "@/lib/prisma";

const DEFAULT_VENTURES = [
  {
    name: "Glow Up",
    slug: "glow-up",
    color: "#C45B7A",
    notes: "Agence influence / casting / ops",
    sortOrder: 0,
  },
  {
    name: "Marque vêtements",
    slug: "marque-vetements",
    color: "#2F4F4F",
    notes: "Marque perso",
    sortOrder: 1,
  },
  {
    name: "Studio pilates",
    slug: "studio-pilates",
    color: "#6B8E6B",
    notes: "Studio pilates",
    sortOrder: 2,
  },
] as const;

/** Crée les 3 boîtes par défaut si la table est vide. */
export async function ensureDefaultVentures(): Promise<void> {
  const count = await prisma.bureauVenture.count();
  if (count > 0) return;
  await prisma.bureauVenture.createMany({
    data: DEFAULT_VENTURES.map((v) => ({ ...v })),
  });
}
