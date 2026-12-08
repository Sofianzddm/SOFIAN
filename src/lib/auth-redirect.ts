/**
 * Destinations post-login : le middleware pose ?callbackUrl=… (lien email,
 * deep link). On n'accepte que des chemins internes pour éviter l'open redirect.
 */

export function sanitizeInternalCallbackUrl(
  raw: string | null | undefined
): string | null {
  if (!raw) return null;
  let path = raw.trim();
  if (!path) return null;

  try {
    if (path.startsWith("http://") || path.startsWith("https://")) {
      const u = new URL(path);
      path = `${u.pathname}${u.search}${u.hash}`;
    }
  } catch {
    return null;
  }

  if (!path.startsWith("/") || path.startsWith("//")) return null;
  if (path.includes("://")) return null;
  if (path.startsWith("/login") || path.startsWith("/api/")) return null;
  return path;
}

export function resolvePostLoginPath(
  role: string | undefined,
  callbackUrl: string | null | undefined
): string {
  const safe = sanitizeInternalCallbackUrl(callbackUrl);

  if (role === "TALENT") {
    return safe?.startsWith("/talent") ? safe : "/talent/dashboard";
  }
  if (role === "COMMUNITY_MANAGER") {
    if (safe?.startsWith("/community") || safe?.startsWith("/rh")) return safe;
    return "/community";
  }
  if (role === "COMPTABLE") {
    return safe?.startsWith("/comptable") ? safe : "/comptable";
  }
  if (role === "JURISTE") {
    return safe?.startsWith("/juriste") ? safe : "/juriste";
  }
  if (role === "COIFFEUR") {
    return safe?.startsWith("/cannes-2026") ? safe : "/cannes-2026";
  }
  if (role === "ASSISTANTE_TM") {
    if (
      safe?.startsWith("/talents") ||
      safe?.startsWith("/rh") ||
      safe?.startsWith("/kit/") ||
      safe?.startsWith("/simulateur-emv") ||
      safe?.startsWith("/prospection") ||
      safe?.startsWith("/negociations") ||
      safe === "/collaborations" ||
      (safe?.startsWith("/collaborations/") &&
        !safe.startsWith("/collaborations/new") &&
        !safe.includes("/edit") &&
        !safe.includes("/facturer") &&
        !safe.includes("/contrat"))
    ) {
      return safe;
    }
    return "/talents";
  }
  if (role === "STRATEGY_PLANNER") {
    if (safe?.startsWith("/rh")) return safe;
    return safe || "/strategy/projets/villa-cannes";
  }
  if (role === "BUSINESS_DEVELOPER") {
    if (safe && safe !== "/dashboard" && !safe.startsWith("/dashboard/")) {
      return safe;
    }
    return "/collaborations";
  }

  return safe || "/dashboard";
}
