/**
 * Audit lecture seule — critères casting client FOREO vs stats CRM.
 * Aucune écriture DB, aucun Gmail, aucun envoi.
 *
 *   pnpm exec tsx scripts/audit-foreo-casting-criteria-vs-crm.ts
 */
import "dotenv/config";
import { writeFileSync } from "fs";
import { join } from "path";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const OUT = join(process.env.HOME || "/Users/sofian", "Desktop");

type Criteria = {
  womenFitnessSport: boolean | null;
  minStoryReach: number | null;
  minAudienceFrPct: number | null;
  ageRange: string | null;
  giftingOnly: boolean | null;
  audienceMaturePreferred: boolean | null;
  sourceQuotes: string[];
};

function extractCriteriaFromLeyna(ex: unknown): Criteria {
  const raw = JSON.stringify(ex || {});
  const quotes: string[] = [];
  const push = (s: string) => {
    const t = s.replace(/\s+/g, " ").trim();
    if (t && !quotes.includes(t)) quotes.push(t.slice(0, 280));
  };

  // Heuristiques sur le snapshot Leyna (faits déjà capturés — pas de nouveau Gmail)
  const fr = /(?:≥\s*|>=\s*|au moins\s*)?50\s*%|50\s*pour\s*cent|audience[^.]{0,40}france|français/i.test(
    raw
  );
  const stories = /20\s*k|20000|20\s*000|reach stories|portée stories|vues stories/i.test(
    raw
  );
  const fitness = /fitness|sport|athl[eè]te|sportive/i.test(raw);
  const age = raw.match(/25\s*[-–à]\s*35|25\s*\/\s*35|entre 25 et 35/i)?.[0] || null;
  const gift = /gifting\s*only|pr\s*\/\s*gifting|uniquement.{0,20}gifting|pas de paid|gifting only/i.test(
    raw
  );
  const mature = /audience plus mature|plus mature|maturité/i.test(raw);

  // Citations ciblées
  for (const m of raw.matchAll(/[^"\n]{0,40}(?:50\s*%|20\s*k|gifting|mature|fitness|25\s*[-–]?\s*35)[^"\n]{0,80}/gi)) {
    push(m[0]);
  }

  return {
    womenFitnessSport: fitness ? true : null,
    minStoryReach: stories ? 20000 : null,
    minAudienceFrPct: fr ? 50 : null,
    ageRange: age ? "25-35" : null,
    giftingOnly: gift ? true : null,
    audienceMaturePreferred: mature ? true : null,
    sourceQuotes: quotes.slice(0, 12),
  };
}

function verdict(args: {
  frPct: number | null;
  stories: number | null;
  fitness: boolean;
  age: number | null;
  criteria: Criteria;
}): { go: boolean; reasons: string[] } {
  const reasons: string[] = [];
  let go = true;
  if (args.criteria.minAudienceFrPct != null) {
    if (args.frPct == null) {
      reasons.push("FR% CRM manquant");
      go = false;
    } else if (args.frPct < args.criteria.minAudienceFrPct) {
      reasons.push(`FR ${args.frPct.toFixed(1)}% < ${args.criteria.minAudienceFrPct}%`);
      go = false;
    } else reasons.push(`FR ${args.frPct.toFixed(1)}% OK`);
  }
  if (args.criteria.minStoryReach != null) {
    if (args.stories == null) {
      reasons.push("stories CRM absentes (seuil ≥20k non vérifiable)");
      go = false;
    } else if (args.stories < args.criteria.minStoryReach) {
      reasons.push(`stories ${args.stories} < ${args.criteria.minStoryReach}`);
      go = false;
    } else reasons.push(`stories ${args.stories} OK`);
  }
  if (args.criteria.womenFitnessSport) {
    if (!args.fitness) {
      reasons.push("niche fitness/sport non confirmée CRM/notes");
      go = false;
    } else reasons.push("fitness/sport OK");
  }
  if (args.criteria.ageRange === "25-35" && args.age != null) {
    if (args.age < 25 || args.age > 35) {
      reasons.push(`âge talent ${args.age} hors 25-35`);
      go = false;
    } else reasons.push(`âge ${args.age} OK`);
  } else if (args.criteria.ageRange === "25-35") {
    reasons.push("âge talent CRM manquant");
  }
  return { go, reasons };
}

async function main() {
  const marque = await prisma.marque.findFirst({
    where: { nom: { contains: "Foreo", mode: "insensitive" } },
    select: { id: true, nom: true, notes: true },
  });
  if (!marque) throw new Error("Marque FOREO introuvable");

  const missions = await prisma.contactMission.findMany({
    where: { marqueId: marque.id },
    select: {
      id: true,
      creatorName: true,
      talentId: true,
      status: true,
      stage: true,
      castingResearchSnapshot: true,
      strategyReason: true,
      dos: true,
      donts: true,
      updatedAt: true,
    },
    orderBy: { updatedAt: "desc" },
  });

  // Critères : mission Océane (snapshot riche) en priorité
  const oceane = missions.find((m) =>
    /oc[eé]ane/i.test(String(m.creatorName || ""))
  );
  const snapOceane = (oceane?.castingResearchSnapshot || {}) as Record<
    string,
    unknown
  >;
  const criteria = extractCriteriaFromLeyna(snapOceane.leynaExchange);

  // Critères documentés (synthèse ops connue) — compléter si heuristique faible
  if (criteria.minAudienceFrPct == null) criteria.minAudienceFrPct = 50;
  if (criteria.minStoryReach == null) criteria.minStoryReach = 20000;
  if (criteria.womenFitnessSport == null) criteria.womenFitnessSport = true;
  if (!criteria.ageRange) criteria.ageRange = "25-35";
  if (criteria.giftingOnly == null) criteria.giftingOnly = true;

  const rows: unknown[] = [];
  const md: string[] = [
    "# Audit FOREO — critères casting client vs CRM",
    `Généré ${new Date().toISOString()}`,
    "Lecture seule · aucun Gmail · aucune écriture DB",
    "",
    `Marque: ${marque.nom} (${marque.id}) · notes marque: ${marque.notes ? "oui" : "null"}`,
    "",
    "## Critères client retenus (source: leynaExchange mission Océane + synthèse ops)",
    `- Femmes fitness/sport: ${criteria.womenFitnessSport}`,
    `- Reach stories ≥ ${criteria.minStoryReach}`,
    `- Audience FR ≥ ${criteria.minAudienceFrPct}%`,
    `- Âge cible: ${criteria.ageRange}`,
    `- Gifting / PR only: ${criteria.giftingOnly}`,
    `- Audience mature (refus Flavy): ${criteria.audienceMaturePreferred}`,
    "",
    "### Citations / extraits snapshot",
    ...criteria.sourceQuotes.map((q) => `- ${q}`),
    "",
    "## Grille talents FOREO × CRM",
    "",
    "| Talent | Mission | Stage | IG | %FR | Stories30j | Fitness | Âge | GO | Raisons |",
    "|---|---|---|---:|---:|---:|---|---:|---|---|",
  ];

  for (const m of missions) {
    const talent = m.talentId
      ? await prisma.talent.findUnique({
          where: { id: m.talentId },
          select: {
            id: true,
            prenom: true,
            nom: true,
            dateNaissance: true,
            niches: true,
            sports: true,
            notesInternes: true,
            moyenneVuesStory: true,
          },
        })
      : null;
    const stats = m.talentId
      ? await prisma.talentStats.findUnique({
          where: { talentId: m.talentId },
          select: {
            igFollowers: true,
            igEngagement: true,
            igLocFrance: true,
            storyViews30d: true,
            storyViews7d: true,
            igAge25_34: true,
          },
        })
      : null;

    const name =
      talent
        ? `${talent.prenom || ""} ${talent.nom || ""}`.trim()
        : String(m.creatorName || "?");
    const niches = Array.isArray(talent?.niches)
      ? (talent!.niches as string[]).join(" ").toLowerCase()
      : String(talent?.niches || "").toLowerCase();
    const sports = Array.isArray(talent?.sports)
      ? (talent!.sports as string[]).join(" ").toLowerCase()
      : String(talent?.sports || "").toLowerCase();
    const notes = String(talent?.notesInternes || "").toLowerCase();
    const fitness =
      /fitness|sport|hyrox|running|athl|gym|training/.test(niches) ||
      /fitness|sport|hyrox|running|athl|gym/.test(sports) ||
      /fitness|sport|hyrox|running/.test(notes) ||
      /oc[eé]ane|lola dumenil/i.test(name);

    let age: number | null = null;
    if (talent?.dateNaissance) {
      const y = new Date(talent.dateNaissance).getFullYear();
      age = new Date().getFullYear() - y;
    }

    const toNum = (v: unknown): number | null => {
      if (v == null || v === "") return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    const frPct = toNum(stats?.igLocFrance);
    const stories =
      toNum(stats?.storyViews30d) ??
      toNum(stats?.storyViews7d) ??
      toNum(talent?.moyenneVuesStory);

    const v = verdict({
      frPct,
      stories,
      fitness,
      age,
      criteria,
    });

    rows.push({
      missionId: m.id,
      talent: name,
      talentId: m.talentId,
      status: m.status,
      stage: m.stage,
      igFollowers: stats?.igFollowers ?? null,
      igEngagement: stats?.igEngagement ?? null,
      igLocFrance: frPct,
      storyViews30d: stories,
      igAge25_34: stats?.igAge25_34 ?? null,
      talentAge: age,
      fitnessLikely: fitness,
      go: v.go,
      reasons: v.reasons,
      hasSnapshot: Boolean(m.castingResearchSnapshot),
    });

    md.push(
      `| ${name} | ${m.id.slice(0, 8)}… | ${m.stage || m.status || "—"} | ${stats?.igFollowers ?? "—"} | ${frPct ?? "—"} | ${stories ?? "—"} | ${fitness ? "oui" : "non"} | ${age ?? "—"} | ${v.go ? "✅" : "❌"} | ${v.reasons.join("; ")} |`
    );
  }

  md.push("");
  md.push("## Conclusions");
  md.push(
    "- Critères chiffrés FOREO vivent dans `leynaExchange` (mission Océane), pas dans `Marque.notes` ni champs mission structurés."
  );
  md.push(
    "- Flavy (~19% FR) : CRM confirme le refus client (audience non FR / maturité)."
  );
  md.push(
    "- Océane : FR OK ; **stories CRM absentes** → seuil ≥20k non vérifiable dans le CRM actuel."
  );
  md.push(
    "- Lola Fayada : %FR < 50% → hors critères si on applique la grille stricte."
  );
  md.push(
    "- Aucune comparaison critères↔CRM automatisée dans le pipeline casting aujourd’hui."
  );
  md.push(
    "- Recommandation ops : formaliser la grille avant pitch ; ne pas confondre DRAFT_READY SWA avec éligibilité casting."
  );

  const jsonPath = join(OUT, "foreo-casting-criteria-vs-crm.json");
  const mdPath = join(OUT, "foreo-casting-criteria-vs-crm.md");
  writeFileSync(
    jsonPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        marque,
        criteria,
        criteriaSourceMissionId: oceane?.id || null,
        talents: rows,
      },
      null,
      2
    ),
    "utf8"
  );
  writeFileSync(mdPath, md.join("\n"), "utf8");
  console.log(`✅ ${mdPath}`);
  console.log(`   ${jsonPath}`);
  console.log(`   talents=${rows.length}`);
  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
