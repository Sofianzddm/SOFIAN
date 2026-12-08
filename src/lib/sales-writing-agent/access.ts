/**
 * Accès Sales Writing Agent — flag séparé de Commercial Intelligence.
 * Désactivé par défaut pendant les tests admin.
 */

export type SalesWritingAccess = {
  allowed: boolean;
  reason: string;
  adminTest: boolean;
};

export function isSalesWritingAgentEnabled(): boolean {
  const v = String(process.env.SALES_WRITING_AGENT_ENABLED || "")
    .trim()
    .toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "on";
}

/**
 * Autorise le run si flag global OU adminTest explicite (serveur + workers).
 */
export function resolveSalesWritingAccess(opts?: {
  adminTest?: boolean;
}): SalesWritingAccess {
  const adminTest = Boolean(opts?.adminTest);
  if (isSalesWritingAgentEnabled()) {
    return {
      allowed: true,
      reason: "flag_enabled",
      adminTest,
    };
  }
  if (adminTest) {
    return {
      allowed: true,
      reason: "admin_test",
      adminTest: true,
    };
  }
  return {
    allowed: false,
    reason: "flag_disabled",
    adminTest: false,
  };
}
