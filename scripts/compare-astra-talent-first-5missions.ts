/**
 * Bench isolé — Talent First vs V1 EDITORIAL sur 5 missions (dont 2 Joey cold).
 * Astra Medium. Même variante rédactionnelle que BMW Talent First.
 * Pas de Grok/Gmail/Library/envoi. Hors production.
 *
 *   pnpm exec tsx scripts/compare-astra-talent-first-5missions.ts
 */
import "dotenv/config";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import OpenAI from "openai";
import { PrismaClient } from "@prisma/client";
import { resolveTalentCustomKitUrl } from "../src/lib/custom-kit-media";
import { normalizeInstagramHandle } from "../src/lib/social-links";
import { estimateCostUsd } from "../src/lib/commercial-intelligence-agent/metrics";
import {
  buildCompactSalesWritingContext,
  buildFreeWritingMultiSystemPrompt,
  runSalesWritingQc,
  resolveRecipientTutoiement,
} from "../src/lib/sales-writing-agent";
import { polishSalesWritingLinks as polishLinks } from "../src/lib/sales-writing-agent/link-polish";
import { plainTextFromHtml } from "../src/lib/sales-writing-agent/schema";
import { resolveSwaTemplateVars } from "../src/lib/sales-writing-agent/recipient-drafts";
import { SALES_WRITING_PROMPT_VERSION } from "../src/lib/sales-writing-agent/version";
import type { SalesWritingContextBundle } from "../src/lib/sales-writing-agent/types";

process.env.SALES_WRITING_MODEL = "gpt-6.2-astra";
process.env.SALES_WRITING_FREE_WRITING_EDITORIAL = "1";
process.env.SALES_WRITING_AGENT_ENABLED =
  process.env.SALES_WRITING_AGENT_ENABLED || "1";

const MODEL = "gpt-6.2-astra";
const OUT_DIR = join(process.env.HOME || "/Users/sofian", "Desktop");
const TMP_DIR = join(process.cwd(), "tmp");
const prisma = new PrismaClient();

type CaseDef = {
  id: string;
  label: string;
  joeyCold: boolean;
  forceRecipients?: Array<{ email: string; name: string }>;
  maxRecipients?: number;
};

/** 5 missions : marques/talents distincts, 2 Joey cold. Pas BMW. */
const CASES: CaseDef[] = [
  {
    id: "cmx3gbufp003ljm08cif6hvsp",
    label: "Leyna · Red Bull × Arthur → Emma",
    joeyCold: false,
    maxRecipients: 1,
  },
  {
    id: "cmwt3pgxh000bjv07yxccdcl9",
    label: "Leyna · House of CB × Océane → Chantelle",
    joeyCold: false,
    forceRecipients: [
      { email: "chantelle.stokes@houseofcb.com", name: "Chantelle Stokes" },
    ],
  },
  {
    id: "cmw51fkxb0005l207terh7u50",
    label: "Leyna · Kodak × Florence → Mathilde",
    joeyCold: false,
    maxRecipients: 1,
  },
  {
    id: "cmx3hspk4000kjj08yfpe98nu",
    label: "Joey cold · Nike × Arthur",
    joeyCold: true,
    forceRecipients: [
      { email: "influence@nike.example", name: "Influence Nike" },
    ],
  },
  {
    id: "cmwkrdp1i0004k308o76p3cnl",
    label: "Joey cold · Therabody × Marius",
    joeyCold: true,
    forceRecipients: [
      { email: "influence@therabody.example", name: "Influence Therabody" },
    ],
  },
];

/** Identique au bench BMW Talent First — ne pas modifier. */
const TALENT_FIRST_INSTRUCTIONS = `Tu es un excellent commercial chez Glow Up Agency, une agence de Talent Management.

Ton métier est de représenter les talents de l'agence, de susciter l'intérêt des marques et de créer des opportunités commerciales.

Analyse librement les informations disponibles. Comprends la relation avec le destinataire, son actualité et les opportunités commerciales.

Présente le talent en valorisant sa personnalité, ses contenus, ses projets et son actualité.

Le premier mail doit donner envie au destinataire de découvrir le talent et d'échanger avec nous.

Tu n'as pas besoin de proposer un concept publicitaire, une activation ou une démonstration produit pour justifier la pertinence d'un talent. En l'absence de brief précis, privilégie la présentation du profil.

Les recherches marque servent à comprendre le client. Leurs informations ne doivent être utilisées dans le mail que lorsqu'elles apportent une réelle valeur commerciale.

Rédige comme un commercial humain, chaleureux, spontané et professionnel.

Respecte les faits, la relation individuelle, les liens fournis et les contraintes commerciales. Environ 80 à 110 mots.`;

const JSON_CONTRACT_SINGLE = `Réponds UNIQUEMENT en JSON valide (contrat application) :
{
  "decision": "DRAFT_READY|NEEDS_REWRITE|NO_RELEVANT_ANGLE|BLOCKED",
  "subject": "...",
  "body": "...",
  "angleUsed": "...",
  "commercialOpportunityChosen": "...",
  "commercialOpportunityReason": "...",
  "commercialOpportunityFacts": ["..."],
  "language": "fr|en",
  "blockedReason": null,
  "noAngleReason": null,
  "selfQcNotes": []
}
Un seul champ body (prose naturelle ; HTML minimal seulement pour les liens fournis). Pas d'envoi automatique.

angleUsed : décris simplement la raison commerciale de présenter ce talent à CE destinataire (personnalité, actualité, relation, opportunité). Aucun concept créatif, scénario pub, activation ou démo produit n'est requis. L'absence de concept publicitaire n'est PAS une absence d'angle commercial.`;

const JSON_CONTRACT_MULTI_SUFFIX = (n: number, list: string) => `
MODE MULTI-DESTINATAIRES : produis exactement ${n} brouillons distincts (un par destinataire).
DESTINATAIRES :
${list}

JSON uniquement :
{
  "drafts": [
    {
      "email": "email exact du destinataire",
      "decision": "DRAFT_READY|NEEDS_REWRITE|NO_RELEVANT_ANGLE|BLOCKED",
      "subject": "...",
      "body": "...",
      "angleUsed": "...",
      "commercialOpportunityChosen": "...",
      "commercialOpportunityReason": "...",
      "commercialOpportunityFacts": ["..."],
      "language": "fr|en",
      "blockedReason": null,
      "noAngleReason": null
    }
  ]
}
Un objet par email, même ordre.
angleUsed = raison commerciale de présenter le talent (pas un concept pub). Absence de concept ≠ absence d'angle.`;

function stripCreativeInvitesFromBrief(brief: string): string {
  return brief
    .split("\n")
    .filter((line) => {
      const t = line.trim();
      if (/rapprochement créatif/i.test(t)) return false;
      if (/idée créative peut renforcer/i.test(t)) return false;
      if (/exemples concrets et une seule idée principale/i.test(t)) return false;
      return true;
    })
    .join("\n");
}

function formatRecipients(ctx: SalesWritingContextBundle): string {
  return (
    "PÉRIMÈTRES DESTINATAIRES (strict — jamais mélanger familiarité entre personnes) :\n" +
    ctx.recipients
      .map((r, i) => {
        const guards = r.multiSolicitGuard.length
          ? r.multiSolicitGuard.join("; ")
          : "none";
        return `${i + 1}. ${r.name || "?"} <${r.email}> | familiarity=${r.familiarity} | tutoiement=${r.useTutoiement} | relation=${r.relationshipSummary} | multi-solicit=${guards}`;
      })
      .join("\n")
  );
}

function buildTalentFirstMultiSystemPrompt(
  ctx: SalesWritingContextBundle
): string {
  const briefRaw = String(ctx.commercialIntelSummary || "").trim();
  const brief = stripCreativeInvitesFromBrief(briefRaw);
  const dataBlock = [
    `MARQUE : ${ctx.brandName}`,
    `TALENT : ${ctx.talentName}`,
    `EXPÉDITEUR : ${ctx.senderFirstName}`,
    ctx.gmailForbidden ? "JOEY COLD : zéro historique Gmail." : null,
    "",
    formatRecipients(ctx),
    "",
    brief,
    "",
    `LIENS FOURNIS :`,
    `- IG HTML : ${ctx.talentInstagramHtml || "(aucun)"}`,
    `- Kit média : ${ctx.mediaKitUrl || "(aucun)"}`,
  ]
    .filter((x) => x !== null)
    .join("\n");

  const n = ctx.recipients.length;
  const list = ctx.recipients
    .map(
      (r, i) =>
        `${i + 1}. ${r.name || "?"} <${r.email}> · familiarity=${r.familiarity} · tutoiement=${r.useTutoiement}`
    )
    .join("\n");

  return `PROMPT VERSION: ${SALES_WRITING_PROMPT_VERSION} · PROFILE: talent_first (experimental, offline bench only)

${TALENT_FIRST_INSTRUCTIONS}

INFORMATIONS FOURNIES :
${dataBlock}

${JSON_CONTRACT_SINGLE}
${JSON_CONTRACT_MULTI_SUFFIX(n, list)}`;
}

function extractOutputText(response: unknown): string {
  const r = response as {
    output_text?: string;
    output?: Array<{
      type?: string;
      content?: Array<{ type?: string; text?: string }>;
    }>;
  };
  if (typeof r?.output_text === "string" && r.output_text.trim()) {
    return r.output_text;
  }
  const parts: string[] = [];
  for (const item of r?.output || []) {
    for (const c of item.content || []) {
      if (c?.type === "output_text" && typeof c.text === "string") {
        parts.push(c.text);
      }
    }
  }
  return parts.join("\n");
}

function extractUsage(response: unknown) {
  const u = (response as { usage?: Record<string, unknown> })?.usage || {};
  const inDet = (u.input_tokens_details || {}) as Record<string, number>;
  const outDet = (u.output_tokens_details || {}) as Record<string, number>;
  return {
    inputTokens: Number(u.input_tokens || 0) || 0,
    outputTokens: Number(u.output_tokens || 0) || 0,
    cachedTokens: Number(inDet.cached_tokens || u.cached_tokens || 0) || 0,
    reasoningTokens: Number(outDet.reasoning_tokens || 0) || 0,
  };
}

function brandBlock(snap: Record<string, unknown>): string {
  const br = snap.brandResearch as Record<string, string> | undefined;
  if (!br) return "";
  return [
    br.newProducts ? `New products: ${br.newProducts}` : "",
    br.brandPositioning ? `Positioning: ${br.brandPositioning}` : "",
    br.influenceStrategy ? `Influence: ${br.influenceStrategy}` : "",
    br.recentCampaigns ? `Campaigns: ${br.recentCampaigns}` : "",
    br.availabilityFrEu ? `Availability: ${br.availabilityFrEu}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function talentObserved(snap: Record<string, unknown>): string {
  const list = Array.isArray(snap.talentResearch)
    ? (snap.talentResearch as Array<Record<string, string>>)
    : [];
  const t0 = list[0];
  if (!t0) return "";
  return [
    t0.whoTheyAre,
    t0.whatTheyDo,
    t0.profileAnalysis,
    t0.contentThemes,
    t0.proofPoints,
  ]
    .filter(Boolean)
    .join("\n");
}

function linksFor(talentName: string, snap: Record<string, unknown>) {
  const list = Array.isArray(snap.talentResearch)
    ? (snap.talentResearch as Array<Record<string, string>>)
    : [];
  const blob = JSON.stringify(list[0] || {});
  const m =
    blob.match(/instagram\.com\/([A-Za-z0-9._]+)/i) ||
    blob.match(/@([A-Za-z0-9._]+)/);
  const handle = m?.[1] ? normalizeInstagramHandle(m[1]) : null;
  const igHtml = handle
    ? `<a href="https://instagram.com/${handle}"><strong>${talentName}</strong></a>`
    : null;
  const kitUrl = resolveTalentCustomKitUrl({ fullName: talentName });
  return { igHtml, kitUrl };
}

function detectCreativeBias(text: string): {
  hasProductDemo: boolean;
  hasAdConcept: boolean;
  mentionsProductFeaturePitch: boolean;
  signals: string[];
} {
  const signals: string[] = [];
  const feature =
    /assistant vocal|je l['']imagine|on découvrirait|on suivrait|déroulé|scénario|démonstration produit|usage concret|feature|pour faire découvrir/i.test(
      text
    );
  if (feature) signals.push("product_feature_pitch");
  const demo =
    /je le verrais bien|mini[- ]concept|activation (vidéo|contenu|réel)|concept (pub|créatif|campagne)|reel où|format (de )?contenu (où|pour)/i.test(
      text
    );
  if (demo) signals.push("ad_concept_or_activation");
  const scenario =
    /on le suivrait|dans une vidéo|pour une campagne|idée de contenu|proposition créative/i.test(
      text
    );
  if (scenario) signals.push("creative_scenario");
  return {
    hasProductDemo: feature,
    hasAdConcept: demo || scenario,
    mentionsProductFeaturePitch: feature,
    signals: [...new Set(signals)],
  };
}

async function callArm(args: {
  label: string;
  systemPrompt: string;
  userPrompt: string;
  context: SalesWritingContextBundle;
  primaryEmail: string;
}) {
  const client = new OpenAI({
    apiKey: String(process.env.OPENAI_API_KEY || "").trim(),
  });
  const payload = {
    model: MODEL,
    store: false,
    input: [
      {
        role: "system",
        content: [{ type: "input_text", text: args.systemPrompt }],
      },
      {
        role: "user",
        content: [{ type: "input_text", text: args.userPrompt }],
      },
    ],
    text: { format: { type: "json_object" } },
    reasoning: { effort: "medium" as const },
  };

  const t0 = Date.now();
  const response = await (client as any).responses.create(payload);
  const durationMs = Date.now() - t0;
  const rawText = extractOutputText(response);
  const usage = extractUsage(response);

  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    const m = rawText.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        parsed = JSON.parse(m[0]);
      } catch {
        parsed = null;
      }
    }
  }
  if (!parsed) {
    throw new Error(`${args.label}: JSON non parseable — pas de fallback`);
  }

  let draftRaw: Record<string, unknown> = parsed;
  if (Array.isArray(parsed.drafts)) {
    const want = args.primaryEmail.toLowerCase();
    const hit = (parsed.drafts as Array<Record<string, unknown>>).find(
      (d) => String(d.email || "").toLowerCase() === want
    );
    draftRaw = hit || (parsed.drafts[0] as Record<string, unknown>) || parsed;
  }

  const firstName =
    String(args.context.recipients[0]?.name || "")
      .trim()
      .split(/\s+/)[0] || "";

  let subject = String(draftRaw.subject || "").trim();
  let bodyField = String(
    draftRaw.body || draftRaw.bodyHtml || draftRaw.bodyText || ""
  ).trim();
  let bodyHtml = bodyField.includes("<")
    ? bodyField
    : bodyField.replace(/\n/g, "<br />");

  subject = resolveSwaTemplateVars(subject, {
    company: args.context.brandName,
    firstname: firstName,
    ownerFirstname: args.context.senderFirstName,
  });
  bodyHtml = resolveSwaTemplateVars(bodyHtml, {
    company: args.context.brandName,
    firstname: firstName,
    ownerFirstname: args.context.senderFirstName,
  });
  bodyHtml = polishLinks(bodyHtml, args.context);
  const bodyText = plainTextFromHtml(bodyHtml);

  const qc = runSalesWritingQc({
    subject,
    bodyHtml,
    bodyText,
    language: "fr",
    context: args.context,
  });

  const cost = estimateCostUsd({
    model: MODEL,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cachedTokens: usage.cachedTokens,
  });

  const angleUsed = String(draftRaw.angleUsed || "");
  const bias = detectCreativeBias(`${bodyText}\n${angleUsed}\n${subject}`);

  return {
    label: args.label,
    systemPromptChars: args.systemPrompt.length,
    requestedReasoning: { effort: "medium" },
    confirmedByApi: {
      model: String((response as { model?: string })?.model || MODEL),
      reasoning: (response as { reasoning?: unknown })?.reasoning ?? null,
      status: (response as { status?: string })?.status ?? null,
    },
    durationMs,
    usage,
    estimatedCostUsd: cost,
    rawText,
    draft: {
      email: String(draftRaw.email || args.primaryEmail),
      decision: String(draftRaw.decision || ""),
      subject,
      bodyHtml,
      bodyText,
      angleUsed,
      commercialOpportunityChosen: String(
        draftRaw.commercialOpportunityChosen || ""
      ),
      commercialOpportunityReason: String(
        draftRaw.commercialOpportunityReason || ""
      ),
      commercialOpportunityFacts: Array.isArray(
        draftRaw.commercialOpportunityFacts
      )
        ? draftRaw.commercialOpportunityFacts
        : [],
    },
    qc,
    creativeBias: bias,
  };
}

function pickRecipients(
  c: CaseDef,
  m: { clientContacts: unknown },
  ci: unknown
): Array<{ email: string; name: string; useTutoiement: boolean }> {
  if (c.forceRecipients?.length) {
    return c.forceRecipients.map((r) => ({
      email: r.email,
      name: r.name,
      useTutoiement: resolveRecipientTutoiement({
        email: r.email,
        name: r.name,
        joeyCold: c.joeyCold,
        ciSnap: c.joeyCold ? null : ci,
      }),
    }));
  }
  const contacts = Array.isArray(m.clientContacts)
    ? (m.clientContacts as Array<{ email?: string; name?: string }>)
    : [];
  const max = c.maxRecipients || 1;
  const picked = contacts
    .filter((x) => String(x.email || "").includes("@"))
    .slice(0, max);
  if (!picked.length) {
    throw new Error(`${c.label}: aucun destinataire`);
  }
  return picked.map((r) => {
    const email = String(r.email);
    const name = String(r.name || email.split("@")[0]);
    return {
      email,
      name,
      useTutoiement: resolveRecipientTutoiement({
        email,
        name,
        joeyCold: c.joeyCold,
        ciSnap: c.joeyCold ? null : ci,
      }),
    };
  });
}

async function runCase(c: CaseDef) {
  const m = await prisma.contactMission.findUnique({
    where: { id: c.id },
    select: {
      targetBrand: true,
      creatorName: true,
      clientContacts: true,
      castingResearchSnapshot: true,
    },
  });
  if (!m) throw new Error(`Mission introuvable: ${c.id}`);
  const snap = (m.castingResearchSnapshot || {}) as Record<string, unknown>;
  const ci = c.joeyCold ? null : snap.commercialIntelligence || null;
  const brandName = String(m.targetBrand || "");
  const talentName = String(m.creatorName || "");
  const bb = brandBlock(snap);
  const tb = talentObserved(snap);
  if (!bb.trim() || !tb.trim()) {
    throw new Error(`${c.label}: research manquante — pas de nouveau Grok`);
  }
  if (!c.joeyCold && !ci) {
    // Kodak etc. may lack CI — Compact still builds with null snap
  }

  const recipients = pickRecipients(c, m, ci);
  const links = linksFor(talentName, snap);

  const built = buildCompactSalesWritingContext({
    language: "fr",
    brandName,
    talentName,
    talentInstagramHtml: links.igHtml,
    mediaKitUrl: links.kitUrl,
    senderVoice: c.joeyCold ? "joey" : "leyna",
    senderFirstName: c.joeyCold ? "Joey" : "Leyna",
    recipients,
    commercialIntelSnap: ci as object | null,
    brandContextBlock: bb,
    talentBlock: tb,
    joeyCold: c.joeyCold,
    libraryExamples: [],
  });

  const userPrompt =
    "Rédige le(s) mail(s) commercial(aux) pour le(s) destinataire(s) listé(s). JSON valide uniquement selon le schéma demandé (drafts[]).";

  const systemV1 = buildFreeWritingMultiSystemPrompt(built.context);
  const systemTF = buildTalentFirstMultiSystemPrompt(built.context);

  console.log(`\n##### ${c.label}`);
  console.log(
    `brand=${brandName} talent=${talentName} joeyCold=${c.joeyCold} to=${recipients[0].email}`
  );
  console.log(
    `systemChars V1=${systemV1.length} TF=${systemTF.length}`
  );

  console.log("  V1 medium…");
  const v1 = await callArm({
    label: `V1_${c.id.slice(0, 8)}`,
    systemPrompt: systemV1,
    userPrompt,
    context: built.context,
    primaryEmail: recipients[0].email,
  });
  console.log(
    `  V1 done · ${v1.durationMs}ms · $${v1.estimatedCostUsd.toFixed(4)} · qc=${v1.qc.passed} · bias=${v1.creativeBias.signals.join(",") || "none"}`
  );

  console.log("  TF medium…");
  const tf = await callArm({
    label: `TF_${c.id.slice(0, 8)}`,
    systemPrompt: systemTF,
    userPrompt,
    context: built.context,
    primaryEmail: recipients[0].email,
  });
  console.log(
    `  TF done · ${tf.durationMs}ms · $${tf.estimatedCostUsd.toFixed(4)} · qc=${tf.qc.passed} · bias=${tf.creativeBias.signals.join(",") || "none"}`
  );

  return {
    case: c,
    brandName,
    talentName,
    recipient: recipients[0],
    systemChars: { v1: systemV1.length, tf: systemTF.length },
    V1: v1,
    TF: tf,
  };
}

async function main() {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY manquant");
  }

  const results = [];
  for (const c of CASES) {
    results.push(await runCase(c));
  }

  console.log("\n\n========== COMPARAISON ==========");
  for (const r of results) {
    console.log(`\n=== ${r.case.label} ===`);
    console.log(
      `V1 bias=${r.V1.creativeBias.signals.join(",") || "none"} | TF bias=${r.TF.creativeBias.signals.join(",") || "none"}`
    );
    console.log("--- V1 ---");
    console.log("OBJET:", r.V1.draft.subject);
    console.log("ANGLE:", r.V1.draft.angleUsed);
    console.log(r.V1.draft.bodyText);
    console.log("--- TF ---");
    console.log("OBJET:", r.TF.draft.subject);
    console.log("ANGLE:", r.TF.draft.angleUsed);
    console.log(r.TF.draft.bodyText);
  }

  const summary = {
    v1BiasCount: results.filter((r) => r.V1.creativeBias.signals.length > 0)
      .length,
    tfBiasCount: results.filter((r) => r.TF.creativeBias.signals.length > 0)
      .length,
    v1QcPass: results.filter((r) => r.V1.qc.passed).length,
    tfQcPass: results.filter((r) => r.TF.qc.passed).length,
    n: results.length,
  };
  console.log("\nSUMMARY", summary);

  const payload = {
    experimentId: "astra-talent-first-vs-v1-5missions-v0",
    createdAt: new Date().toISOString(),
    constraints: {
      model: MODEL,
      reasoning: { effort: "medium" },
      talentFirstInstructionsUnchanged: true,
      library: false,
      noNewGrok: true,
      noNewGmail: true,
      noProdChange: true,
    },
    summary,
    missions: results,
  };

  mkdirSync(TMP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outPath = join(OUT_DIR, `astra-talent-first-5missions-${stamp}.json`);
  const tmpPath = join(TMP_DIR, `astra-talent-first-5missions-${stamp}.json`);
  writeFileSync(outPath, JSON.stringify(payload, null, 2));
  writeFileSync(tmpPath, JSON.stringify(payload, null, 2));
  console.log("\nWrote", outPath);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
