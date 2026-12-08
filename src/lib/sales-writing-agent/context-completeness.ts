/**
 * Garde-fous : ne pas rédiger silencieusement avec un contexte talent/marque insuffisant.
 */

export type WritingContextGap = {
  code:
    | "MISSING_BRAND_RESEARCH"
    | "MISSING_TALENT_RESEARCH"
    | "THIN_TALENT_BLOCK"
    | "MISSING_RECIPIENTS"
    | "CI_ONLY_NO_RESEARCH";
  message: string;
};

export function assessWritingContextCompleteness(args: {
  brandContextBlock?: string | null;
  talentBlock?: string | null;
  hasBrandResearchFields?: boolean;
  hasTalentResearchFields?: boolean;
  recipientCount: number;
  hasCommercialIntel?: boolean;
  joeyCold?: boolean;
}): {
  ok: boolean;
  missing: WritingContextGap[];
} {
  const missing: WritingContextGap[] = [];
  const brand = String(args.brandContextBlock || "").trim();
  const talent = String(args.talentBlock || "").trim();

  if (args.recipientCount <= 0) {
    missing.push({
      code: "MISSING_RECIPIENTS",
      message:
        "Aucun destinataire mission/CRM — les contacts découverts par CI ne sont pas autorisés automatiquement.",
    });
  }

  const brandOk =
    args.hasBrandResearchFields === true ||
    (brand.length >= 40 &&
      !/brand research absente|aucun\)|\(none\)/i.test(brand));
  const talentOk =
    args.hasTalentResearchFields === true ||
    (talent.length >= 60 &&
      !/talent research absente|analyse talent vide|\(aucun\)|\(none\)/i.test(
        talent
      ));

  if (!brandOk) {
    missing.push({
      code: "MISSING_BRAND_RESEARCH",
      message:
        "Brand Research manquante ou trop pauvre — lance l’analyse marque avant rédaction.",
    });
  }
  if (!talentOk) {
    missing.push({
      code: "MISSING_TALENT_RESEARCH",
      message:
        "Talent Research manquante ou trop pauvre — ne pas générer un mail générique.",
    });
  } else if (talent.length > 0 && talent.length < 80) {
    missing.push({
      code: "THIN_TALENT_BLOCK",
      message:
        "Bloc talent trop court pour une présentation crédible — complète Talent Research.",
    });
  }

  if (
    args.hasCommercialIntel &&
    !brandOk &&
    !talentOk &&
    !args.joeyCold
  ) {
    missing.push({
      code: "CI_ONLY_NO_RESEARCH",
      message:
        "Snapshot CI présent mais Brand/Talent Research absents — le parcours normal doit les charger avant rédaction.",
    });
  }

  // THIN_TALENT_BLOCK seul = warning non bloquant si talentOk déjà false on a MISSING
  const blocking = missing.filter((m) => m.code !== "THIN_TALENT_BLOCK");
  return {
    ok: blocking.length === 0,
    missing,
  };
}
