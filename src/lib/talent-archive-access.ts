/**
 * Consultation des talents archivés — réservée à Sofian et Maud.
 */

export const ARCHIVED_TALENTS_VIEWER_EMAILS = [
  "sofian@glowupagence.fr",
  "s.zeddam@glowupagence.fr",
  "maud@glowupagence.fr",
] as const;

export function canViewArchivedTalents(
  email: string | null | undefined
): boolean {
  if (!email) return false;
  const normalized = email.trim().toLowerCase();
  return (ARCHIVED_TALENTS_VIEWER_EMAILS as readonly string[]).includes(
    normalized
  );
}
