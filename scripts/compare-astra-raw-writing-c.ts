/**
 * C — RAW WRITING (test de capacité rédactionnelle pure).
 *
 * Astra medium via API, script isolé. Pas d’agent, pas de Compact, pas d’angle CI,
 * pas de Writing Library, pas de JSON de sortie, pas de post-processing.
 *
 * Objectif : mesurer si l’enveloppe applicative (A/B) bride la qualité intrinsèque.
 * Pas pour la production. Aucun envoi. Aucun nouveau Grok. Aucun live Gmail.
 *
 *   pnpm exec tsx scripts/compare-astra-raw-writing-c.ts
 */
import "dotenv/config";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "fs";
import { join } from "path";
import OpenAI from "openai";
import { PrismaClient } from "@prisma/client";
import { estimateCostUsd } from "../src/lib/commercial-intelligence-agent/metrics";

process.env.SALES_WRITING_MODEL = "gpt-6.2-astra";

const MODEL = "gpt-6.2-astra";
const REASONING: "medium" = "medium";
const OUT_DIR = join(process.env.HOME || "/Users/sofian", "Desktop");
const TMP_DIR = join(process.cwd(), "tmp");

const AB_JSON_CANDIDATES = [
  join(TMP_DIR, "astra-ci-unified-vs-current-2026-12-07T20-53-30-881Z.json"),
  join(OUT_DIR, "astra-ci-unified-vs-current-2026-12-07T20-53-30-881Z.json"),
];

type CaseDef = {
  id: string;
  label: string;
  joeyCold: boolean;
  recipientEmail: string;
  recipientName: string;
};

/** Même trio que A/B — un destinataire primaire par mission pour lecture croisée. */
const CASES: CaseDef[] = [
  {
    id: "cmx3e9zh7000el6077dpx8v5s",
    label: "Leyna · Rowenta × Arthur → Camille",
    joeyCold: false,
    recipientEmail: "camille.lomonaco@obvious.ly",
    recipientName: "Camille Lo Monaco",
  },
  {
    id: "cmx3gaqwf0044l308wjvg22uv",
    label: "Leyna · BMW × Arthur → Clarisse",
    joeyCold: false,
    recipientEmail: "clarisse@ykone.com",
    recipientName: "Clarisse Verger",
  },
  {
    id: "cmx3hspk4000kjj08yfpe98nu",
    label: "Joey cold · Nike × Arthur",
    joeyCold: true,
    recipientEmail: "influence@nike.example",
    recipientName: "Influence Nike",
  },
];

const ASK = `Tu es un excellent commercial chez Glow Up Agency. À partir de ces informations, rédige le mail que tu enverrais personnellement à ce contact pour lui présenter ce talent. Écris naturellement, chaleureusement et simplement, comme dans une véritable conversation professionnelle. N'invente aucune information.`;

const prisma = new PrismaClient();

function asArr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function brandFacts(snap: Record<string, unknown>): string {
  const br = (snap.brandResearch || {}) as Record<string, string>;
  return [
    br.brandPositioning ? `Positionnement: ${br.brandPositioning}` : "",
    br.newProducts ? `Nouveautés: ${br.newProducts}` : "",
    br.recentCampaigns ? `Campagnes récentes: ${br.recentCampaigns}` : "",
    br.availabilityFrEu ? `Disponibilité: ${br.availabilityFrEu}` : "",
    br.influenceStrategy ? `Influence (faits marque): ${br.influenceStrategy}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function talentFacts(snap: Record<string, unknown>): string {
  const list = asArr(snap.talentResearch) as Array<Record<string, string>>;
  const t0 = list[0] || {};
  return [
    t0.whoTheyAre ? `Qui: ${t0.whoTheyAre}` : "",
    t0.whatTheyDo ? `Quoi: ${t0.whatTheyDo}` : "",
    t0.contentThemes ? `Thèmes: ${t0.contentThemes}` : "",
    t0.proofPoints ? `Preuves / faits observés: ${t0.proofPoints}` : "",
    t0.profileAnalysis ? `Profil: ${t0.profileAnalysis}` : "",
    // whyRelevant volontairement EXCLU (souvent angle / reco)
  ]
    .filter(Boolean)
    .join("\n\n");
}

function crmStatsBlock(stats: Record<string, unknown> | null, ig: string | null): string {
  if (!stats) return ig ? `Instagram: @${ig}` : "(stats CRM absentes)";
  const n = (x: unknown) =>
    x == null || x === "" ? null : Number(String(x).replace(",", "."));
  const lines = [
    ig ? `Instagram: @${ig}` : null,
    n(stats.igFollowers) != null
      ? `IG followers: ${Math.round(n(stats.igFollowers)!).toLocaleString("fr-FR")}`
      : null,
    n(stats.igEngagement) != null
      ? `IG engagement: ${n(stats.igEngagement)!.toFixed(1)}%`
      : null,
    n(stats.ttFollowers) != null
      ? `TikTok followers: ${Math.round(n(stats.ttFollowers)!).toLocaleString("fr-FR")}`
      : null,
    n(stats.storyViews30d) != null
      ? `Vues stories (30j): ${Math.round(n(stats.storyViews30d)!).toLocaleString("fr-FR")}`
      : null,
    n(stats.igLocFrance) != null
      ? `Audience IG France: ${n(stats.igLocFrance)}%`
      : null,
    n(stats.igAge25_34) != null
      ? `Audience IG 25-34: ${n(stats.igAge25_34)}%`
      : null,
  ].filter(Boolean);
  return lines.join("\n");
}

/** Extraits clients bruts — notes/citations uniquement, jamais decision/angle/writingInstructions. */
function clientExcerpts(ci: Record<string, unknown> | null, max = 5): string[] {
  if (!ci) return [];
  const ctx = (ci.context || {}) as Record<string, unknown>;
  const g = (ci.global || {}) as Record<string, unknown>;
  const claims = [
    ...asArr(ctx.evidenceClaims),
    ...asArr(g.evidenceClaims),
  ] as Array<Record<string, unknown>>;

  const out: string[] = [];
  for (const c of claims) {
    const note = String(c.note || "").trim();
    if (!note) continue;
    // Garde : garder la citation message, tronquer
    out.push(note.slice(0, 420));
    if (out.length >= max) break;
  }
  if (out.length < max) {
    // Fallback contacts notes factuelles (pas preferredContact.notes de reco)
    const contacts = [
      ...asArr(ctx.contacts),
      ...asArr(g.contacts),
    ] as Array<Record<string, unknown>>;
    for (const ct of contacts) {
      const notes = String(ct.notes || "").trim();
      if (!notes || /privilégier|recommand|angle/i.test(notes)) continue;
      out.push(
        `${ct.name || "?"} <${ct.email || ""}>: ${notes.slice(0, 280)}`
      );
      if (out.length >= max) break;
    }
  }
  return out;
}

function buildUserPayload(args: {
  brandName: string;
  talentName: string;
  senderName: string;
  recipientName: string;
  recipientEmail: string;
  joeyCold: boolean;
  brand: string;
  talent: string;
  crm: string;
  excerpts: string[];
}): string {
  const parts = [
    `Expéditeur: ${args.senderName}`,
    `Destinataire: ${args.recipientName} <${args.recipientEmail}>`,
    `Marque: ${args.brandName}`,
    `Talent: ${args.talentName}`,
    "",
    "— FAITS TALENT —",
    args.talent || "(aucun)",
    "",
    "— FAITS MARQUE —",
    args.brand || "(aucun)",
    "",
    "— STATISTIQUES CRM VÉRIFIÉES —",
    args.crm,
  ];
  if (args.joeyCold) {
    parts.push(
      "",
      "— ÉCHANGES CLIENTS —",
      "(Aucun — compte Joey, prospection froide, zéro Gmail.)"
    );
  } else {
    parts.push("", "— EXTRAITS D’ÉCHANGES CLIENTS (vérifiés) —");
    if (args.excerpts.length) {
      for (const e of args.excerpts) parts.push(`• ${e}`);
    } else {
      parts.push("(Aucun extrait citation disponible dans le snapshot.)");
    }
  }
  parts.push("", ASK);
  return parts.join("\n");
}

async function callRawAstra(userContent: string): Promise<{
  rawText: string;
  durationMs: number;
  usage: { inputTokens: number; outputTokens: number; cachedTokens: number };
  estimatedCostUsd: number;
}> {
  const apiKey = String(process.env.OPENAI_API_KEY || "").trim();
  if (!apiKey) throw new Error("OPENAI_API_KEY manquant");
  const client = new OpenAI({ apiKey });
  const t0 = Date.now();
  const response = await (client as any).responses.create({
    model: MODEL,
    store: false,
    reasoning: { effort: REASONING },
    input: [
      {
        role: "user",
        content: [{ type: "input_text", text: userContent }],
      },
    ],
    // Pas de text.format json_object — prose brute.
  });
  const durationMs = Date.now() - t0;
  let rawText = "";
  if (typeof response?.output_text === "string") {
    rawText = response.output_text;
  } else {
    const parts: string[] = [];
    for (const item of response?.output || []) {
      for (const c of item.content || []) {
        if (c?.type === "output_text" && typeof c.text === "string") {
          parts.push(c.text);
        }
      }
    }
    rawText = parts.join("\n");
  }
  const u = response?.usage || {};
  const inputTokens = Number(u.input_tokens || 0) || 0;
  const outputTokens = Number(u.output_tokens || 0) || 0;
  const cachedTokens =
    Number(u.input_tokens_details?.cached_tokens || u.cached_tokens || 0) || 0;
  return {
    rawText: String(rawText || "").trim(),
    durationMs,
    usage: { inputTokens, outputTokens, cachedTokens },
    estimatedCostUsd: estimateCostUsd({
      model: MODEL,
      inputTokens,
      outputTokens,
      cachedTokens,
    }),
  };
}

function loadAbDraft(
  ab: any,
  missionId: string,
  email: string
): { A?: string; B?: string; aSubject?: string; bSubject?: string } {
  const m = (ab?.missions || []).find((x: any) => x.missionId === missionId);
  if (!m) return {};
  const pick = (arm: any) => {
    const d = (arm?.drafts || []).find(
      (x: any) => String(x.email || "").toLowerCase() === email.toLowerCase()
    );
    if (!d) return null;
    return {
      subject: d.subject,
      body: String(d.bodyText || "")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    };
  };
  const a = pick(m.A);
  const b = pick(m.B);
  return {
    A: a ? `Sujet: ${a.subject}\n${a.body}` : undefined,
    B: b ? `Sujet: ${b.subject}\n${b.body}` : undefined,
    aSubject: a?.subject,
    bSubject: b?.subject,
  };
}

async function main() {
  mkdirSync(TMP_DIR, { recursive: true });

  let ab: any = null;
  for (const p of AB_JSON_CANDIDATES) {
    if (existsSync(p)) {
      ab = JSON.parse(readFileSync(p, "utf8"));
      console.log(`Loaded A/B reference: ${p}`);
      break;
    }
  }
  if (!ab) {
    console.warn(
      "A/B JSON introuvable — C tourne quand même, comparaison A/B partielle."
    );
  }

  const talent = await prisma.talent.findUnique({
    where: { id: "cmwjcm0yi0049il0809se8770" },
    select: {
      prenom: true,
      nom: true,
      instagram: true,
      stats: true,
    },
  });

  const results: unknown[] = [];

  for (const c of CASES) {
    console.log(`\n>>> ${c.label}`);
    const m = await prisma.contactMission.findUnique({
      where: { id: c.id },
      select: {
        targetBrand: true,
        creatorName: true,
        castingResearchSnapshot: true,
      },
    });
    if (!m) throw new Error(`Mission ${c.id} introuvable`);
    const snap = (m.castingResearchSnapshot || {}) as Record<string, unknown>;
    const ci = c.joeyCold
      ? null
      : ((snap.commercialIntelligence as Record<string, unknown>) || null);

    if (!brandFacts(snap).trim() || !talentFacts(snap).trim()) {
      throw new Error(`${c.label}: research manquante — pas de nouveau Grok.`);
    }

    const excerpts = c.joeyCold ? [] : clientExcerpts(ci, 5);
    if (!c.joeyCold && excerpts.length === 0) {
      console.warn(
        `  WARN: aucun extrait citation — on continue avec BR/TR/CRM seulement.`
      );
    }

    const userContent = buildUserPayload({
      brandName: String(m.targetBrand || ""),
      talentName: String(m.creatorName || "Arthur Garcia"),
      senderName: c.joeyCold ? "Joey" : "Leyna",
      recipientName: c.recipientName,
      recipientEmail: c.recipientEmail,
      joeyCold: c.joeyCold,
      brand: brandFacts(snap),
      talent: talentFacts(snap),
      crm: crmStatsBlock(
        (talent?.stats as Record<string, unknown>) || null,
        talent?.instagram || null
      ),
      excerpts,
    });

    console.log(
      `  promptChars=${userContent.length} excerpts=${excerpts.length} → Astra raw…`
    );
    const raw = await callRawAstra(userContent);
    console.log(
      `  done · ${raw.durationMs}ms · $${raw.estimatedCostUsd.toFixed(4)} · ${raw.rawText.length} chars`
    );
    console.log("\n----- C RAW -----\n" + raw.rawText + "\n-----------------\n");

    const abDrafts = loadAbDraft(ab, c.id, c.recipientEmail);
    if (abDrafts.A) {
      console.log("----- A (réf) -----\n" + abDrafts.A.slice(0, 900) + "\n");
    }
    if (abDrafts.B) {
      console.log("----- B (réf) -----\n" + abDrafts.B.slice(0, 900) + "\n");
    }

    results.push({
      missionId: c.id,
      label: c.label,
      joeyCold: c.joeyCold,
      recipient: { email: c.recipientEmail, name: c.recipientName },
      sender: c.joeyCold ? "Joey" : "Leyna",
      model: MODEL,
      reasoning: REASONING,
      promptChars: userContent.length,
      excerptsCount: excerpts.length,
      excerptsUsed: excerpts,
      // pas d’angle / CI instructions dans le prompt (garanti par construction)
      promptGuarantees: {
        compact: false,
        recommendedAngle: false,
        ciWritingInstructions: false,
        writingLibrary: false,
        jsonOutputFormat: false,
        postProcessing: false,
        gmailLive: false,
        joeyGmail: c.joeyCold ? false : "excerpts_from_recorded_only",
      },
      C: {
        rawText: raw.rawText,
        durationMs: raw.durationMs,
        usage: raw.usage,
        estimatedCostUsd: raw.estimatedCostUsd,
      },
      compareAB: abDrafts,
    });
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const payload = {
    experimentId: "astra-raw-writing-c-v0-2026-12-07",
    createdAt: new Date().toISOString(),
    purpose:
      "Capacité rédactionnelle pure Astra medium — détecter frein applicatif vs A/B",
    sendGatesRegressionNote: {
      blocking: true,
      scope: "Bras B unified — ne pas intégrer en production",
      rowenta: {
        A: "canSend=false, pressureHigh=true, cooldownUntil=2026-12-21, requiresHumanApproval=true",
        B: "canSend=true, pressureHigh=false, cooldownUntil=null — RÉGRESSION (sous-estime pression / volume replay mal répercuté dans gates)",
      },
    },
    missions: results,
  };

  const outPath = join(OUT_DIR, `astra-raw-writing-c-${stamp}.json`);
  const tmpPath = join(TMP_DIR, `astra-raw-writing-c-${stamp}.json`);
  writeFileSync(outPath, JSON.stringify(payload, null, 2));
  writeFileSync(tmpPath, JSON.stringify(payload, null, 2));
  console.log(`\nWrote ${outPath}`);
  console.log(`Wrote ${tmpPath}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
