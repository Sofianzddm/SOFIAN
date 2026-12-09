/**
 * Helpers marché CRM (FR / BENELUX / BOTH) — safe client + serveur.
 * Pas d’import Prisma ici.
 */

/** FR / BE seuls, ou BOTH = même email présent sur les 2 fiches (FR+BE). */
export type CrmContactMarket = "FR" | "BENELUX" | "BOTH";

/** Talent FR → FR + BOTH ; talent BE → BENELUX + BOTH. */
export function contactMatchesMarket(
  market: CrmContactMarket | "FR" | "BENELUX" | null | undefined,
  want: "FR" | "BENELUX"
): boolean {
  if (market === "BOTH") return true;
  return market === want;
}

export function normalizeContactMarket(
  market: string | null | undefined
): CrmContactMarket | null {
  const u = String(market || "")
    .trim()
    .toUpperCase();
  if (u === "BOTH") return "BOTH";
  if (u === "BENELUX" || u === "BE") return "BENELUX";
  if (u === "FR" || u === "FRANCE") return "FR";
  return null;
}

/**
 * Clients injectés dans le prompt / rédaction pipeline indiv.
 *
 * - Talent belge : si au moins un client BE/BOTH est dispo → **uniquement** ceux-là
 *   (jamais les FR seuls). Sinon liste vide (ne pas polluer avec la fiche FR).
 * - Talent non belge : FR + BOTH uniquement (contacts sans flag marché = FR legacy).
 */
export function selectContactsForTalentMarket<
  T extends { market?: string | null },
>(contacts: T[], opts: { talentBelgian: boolean }): T[] {
  const rows = Array.isArray(contacts) ? contacts : [];
  if (opts.talentBelgian) {
    return rows.filter((c) =>
      contactMatchesMarket(normalizeContactMarket(c.market) || undefined, "BENELUX")
    );
  }
  return rows.filter((c) => {
    const m = normalizeContactMarket(c.market);
    if (!m) return true;
    return contactMatchesMarket(m, "FR");
  });
}
