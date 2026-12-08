/** Formulations marketing artificielles — pipeline indiv. */
export const INDIV_BANNED_PHRASES_FR: string[] = [
  "elle dispose de",
  "il dispose de",
  "véritable adepte",
  "véritable fan",
  "de manière dynamique",
  "de façon dynamique",
  "sportive authentique",
  "profil complémentaire",
  "univers sensoriel",
  "activations en parfaite adéquation",
  "parfaite adéquation",
  "résonne naturellement",
  "fait écho à vos valeurs",
  "opportunité particulièrement juste",
  "dynamique authentique",
  "approche organique",
  "intégration organique",
  "terrain d'expression idéal",
  "terrain d’expression idéal",
  "synergie évidente",
  "belles synergies",
  "une synergie",
  "véritable opportunité de storytelling",
  "opportunité de storytelling",
  "esthétique en phase avec votre image",
  "correspond parfaitement à votre positionnement",
  "en parfaite adéquation avec votre univers",
  "approche proactive et personnalisée",
  "construire de belles synergies",
  "explorer de nouvelles opportunités",
  "créer une connexion authentique",
  "communauté engagée et authentique",
  "adn de marque",
  "univers singulier",
  "approche sensorielle",
  "parfaitement alignée",
  "parfaitement aligné",
  "idéalement positionnée",
  "idéalement positionné",
  "faite pour votre marque",
  "fait pour votre marque",
  "match parfait",
  "cordialement",
];

export const INDIV_BANNED_PHRASES_EN: string[] = [
  "she has at her disposal",
  "true aficionado",
  "true devotee",
  "in a dynamic way",
  "dynamically",
  "authentic athlete",
  "complementary profile",
  "sensory universe",
  "perfectly aligned",
  "naturally resonates",
  "echoes your values",
  "particularly right opportunity",
  "authentic dynamic",
  "organic approach",
  "organic integration",
  "ideal playground",
  "obvious synergy",
  "beautiful synergies",
  "storytelling opportunity",
  "perfectly matches your positioning",
  "authentic connection",
  "engaged authentic community",
  "brand dna",
  "made for your brand",
  "perfect match for",
  "best regards",
];

export function findBannedPhrase(
  text: string,
  language: "fr" | "en"
): string | null {
  const lower = String(text || "").toLowerCase();
  const list =
    language === "en" ? INDIV_BANNED_PHRASES_EN : INDIV_BANNED_PHRASES_FR;
  for (const p of list) {
    if (lower.includes(p.toLowerCase())) return p;
  }
  return null;
}
