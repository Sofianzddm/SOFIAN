/** Rôles autorisés à ajouter / envoyer le contrat talent d’une collaboration. */
export const COLLAB_CONTRAT_TALENT_ROLES = [
  "ADMIN",
  "TM",
  "ASSISTANTE_TM",
] as const;

export function canManageCollabContratTalent(
  role: string | null | undefined
): boolean {
  return (COLLAB_CONTRAT_TALENT_ROLES as readonly string[]).includes(
    String(role || "")
  );
}
