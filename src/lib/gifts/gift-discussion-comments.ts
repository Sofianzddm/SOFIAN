/**
 * Commentaires auto générés par le suivi marques (contact / relance / réponse).
 * Ils doublonnent l’onglet Marques — on ne les affiche plus dans la discussion.
 */
const MARQUE_SYSTEM_PREFIXES = [
  "[Contact marques]",
  "[Relance marque]",
  "[Relance auto J+",
  "[Réponse marque]",
] as const;

export function isGiftMarqueSystemComment(
  contenu: string | null | undefined
): boolean {
  const text = String(contenu || "").trimStart();
  return MARQUE_SYSTEM_PREFIXES.some((prefix) => text.startsWith(prefix));
}

export function filterGiftDiscussionComments<
  T extends { contenu?: string | null },
>(comments: T[] | null | undefined): T[] {
  if (!comments?.length) return [];
  return comments.filter((c) => !isGiftMarqueSystemComment(c.contenu));
}
