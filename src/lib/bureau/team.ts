import { prisma } from "@/lib/prisma";
import { displayName } from "@/lib/rh/auth";

/** Roster équipe Glow Up pour suggestions de délégation ChatGPT. */
export async function loadBureauTeamRoster() {
  const employees = await prisma.rhEmployee.findMany({
    where: {
      user: { actif: true, role: { notIn: ["TALENT", "COMPTABLE", "JURISTE"] } },
    },
    select: {
      id: true,
      jobTitle: true,
      department: true,
      user: { select: { prenom: true, nom: true, email: true, role: true } },
    },
    orderBy: [{ department: "asc" }, { jobTitle: "asc" }],
    take: 80,
  });

  return employees.map((e) => ({
    id: e.id,
    name: displayName({
      prenom: e.user.prenom || "",
      nom: e.user.nom || "",
    }),
    jobTitle: e.jobTitle || null,
    department: e.department || null,
    role: e.user.role,
    email: e.user.email,
  }));
}
