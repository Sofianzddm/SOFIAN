/**
 * Accès Commercial Intelligence Agent — flag global + allowlist admin missions.
 * Prod : flag off ; test ciblé via COMMERCIAL_INTEL_ALLOW_MISSION_IDS ou ADMIN+adminTest.
 */

export function isCommercialIntelAgentEnabled(): boolean {
  const v = String(process.env.COMMERCIAL_INTEL_AGENT_ENABLED || "")
    .trim()
    .toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

/** Missions autorisées au nouvel agent même si le flag global est off. */
export function commercialIntelAllowlistedMissionIds(): Set<string> {
  const raw = String(process.env.COMMERCIAL_INTEL_ALLOW_MISSION_IDS || "").trim();
  if (!raw) return new Set();
  return new Set(
    raw
      .split(/[,;\s]+/)
      .map((x) => x.trim())
      .filter(Boolean)
  );
}

export function isCommercialIntelAllowlistedMission(
  contactMissionId: string | null | undefined
): boolean {
  const id = String(contactMissionId || "").trim();
  if (!id) return false;
  return commercialIntelAllowlistedMissionIds().has(id);
}

/**
 * Autorisation d’exécuter l’agent pour une mission INDIV.
 * - Flag global ON → toutes les missions Leyna INDIV
 * - Mission dans COMMERCIAL_INTEL_ALLOW_MISSION_IDS → OK
 * - ADMIN + adminTest → OK (test UI ciblé)
 */
export function canRunCommercialIntelAgent(args: {
  contactMissionId?: string | null;
  role?: string | null;
  adminTest?: boolean;
}): { allowed: boolean; reason: string } {
  if (isCommercialIntelAgentEnabled()) {
    return { allowed: true, reason: "flag_global" };
  }
  if (isCommercialIntelAllowlistedMission(args.contactMissionId)) {
    return { allowed: true, reason: "mission_allowlist" };
  }
  if (
    args.adminTest &&
    String(args.role || "").toUpperCase() === "ADMIN" &&
    String(args.contactMissionId || "").trim()
  ) {
    return { allowed: true, reason: "admin_test" };
  }
  return {
    allowed: false,
    reason: "disabled",
  };
}
