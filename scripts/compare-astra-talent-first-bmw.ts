/**
 * Bench isolé — Astra TALENT FIRST (expérimental) vs FREE_WRITING+EDITORIAL V1.
 * Même Compact / recherches / CI / liens. Library off. Pas de Grok/Gmail/envoi.
 * Ne touche PAS la production ni prompt.ts / compact-context.ts.
 *
 *   pnpm exec tsx scripts/compare-astra-talent-first-bmw.ts
 */
import "dotenv/config";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "fs";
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
const MISSION_ID = "cmx3gaqwf0044l308wjvg22uv";
const OUT_DIR = join(process.env.HOME || "/Users/sofian", "Desktop");
const TMP_DIR = join(process.cwd(), "tmp");
const prisma = new PrismaClient();

const PRIOR_HIGH_PATH = join(
  OUT_DIR,
  "astra-bmw-only-c-2026-12-07T21-24-51-154Z.json"
);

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

/** Retire les invitations au rapprochement créatif du brief (variante isolée uniquement). */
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
  mentionsVocal: boolean;
  signals: string[];
} {
  const signals: string[] = [];
  const vocal = /assistant vocal/i.test(text);
  if (vocal) signals.push("assistant_vocal");
  const demo =
    /je l['']imagine|on découvrirait|on suivrait|déroulé|scénario|reel|démonstration|feature|fonction au fil/i.test(
      text
    );
  if (demo) signals.push("product_demo_or_scenario");
  const concept =
    /activation|concept (pub|créatif)|campagne (vidéo|contenu)|pour faire découvrir un usage/i.test(
      text
    );
  if (concept) signals.push("ad_concept");
  return {
    hasProductDemo: demo,
    hasAdConcept: concept,
    mentionsVocal: vocal,
    signals,
  };
}

async function callArm(args: {
  label: string;
  systemPrompt: string;
  userPrompt: string;
  context: SalesWritingContextBundle;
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
  const reasoningEcho =
    (response as { reasoning?: unknown })?.reasoning ?? null;
  const modelEcho = String((response as { model?: string })?.model || MODEL);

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
    const hit = (parsed.drafts as Array<Record<string, unknown>>).find((d) =>
      String(d.email || "")
        .toLowerCase()
        .includes("clarisse@ykone.com")
    );
    draftRaw = hit || (parsed.drafts[0] as Record<string, unknown>) || parsed;
  }

  let subject = String(draftRaw.subject || "").trim();
  let bodyField = String(
    draftRaw.body || draftRaw.bodyHtml || draftRaw.bodyText || ""
  ).trim();
  let bodyHtml = bodyField.includes("<")
    ? bodyField
    : bodyField.replace(/\n/g, "<br />");

  subject = resolveSwaTemplateVars(subject, {
    company: args.context.brandName,
    firstname: "Clarisse",
    ownerFirstname: args.context.senderFirstName,
  });
  bodyHtml = resolveSwaTemplateVars(bodyHtml, {
    company: args.context.brandName,
    firstname: "Clarisse",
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
  const bias = detectCreativeBias(`${bodyText}\n${angleUsed}`);

  return {
    label: args.label,
    systemPromptChars: args.systemPrompt.length,
    requestedReasoning: { effort: "medium" },
    confirmedByApi: {
      model: modelEcho,
      reasoning: reasoningEcho,
      status: (response as { status?: string })?.status ?? null,
    },
    durationMs,
    usage,
    estimatedCostUsd: cost,
    rawText,
    draft: {
      email: "clarisse@ykone.com",
      name: "Clarisse Verger",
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

async function main() {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY manquant");
  }

  const m = await prisma.contactMission.findUnique({
    where: { id: MISSION_ID },
    select: {
      targetBrand: true,
      creatorName: true,
      castingResearchSnapshot: true,
    },
  });
  if (!m) throw new Error("Mission BMW introuvable");
  const snap = (m.castingResearchSnapshot || {}) as Record<string, unknown>;
  const ci = snap.commercialIntelligence || null;
  const brandName = String(m.targetBrand || "BMW");
  const talentName = String(m.creatorName || "Arthur Garcia");
  const links = linksFor(talentName, snap);
  const bb = brandBlock(snap);
  const tb = talentObserved(snap);
  if (!bb.trim() || !tb.trim()) {
    throw new Error("Research manquante — pas de nouveau Grok");
  }
  if (!ci) throw new Error("CI snap manquant — pas de nouveau scan");

  const recipient = {
    email: "clarisse@ykone.com",
    name: "Clarisse Verger",
    useTutoiement: resolveRecipientTutoiement({
      email: "clarisse@ykone.com",
      name: "Clarisse Verger",
      joeyCold: false,
      ciSnap: ci,
    }),
  };

  const built = buildCompactSalesWritingContext({
    language: "fr",
    brandName,
    talentName,
    talentInstagramHtml: links.igHtml,
    mediaKitUrl: links.kitUrl,
    senderVoice: "leyna",
    senderFirstName: "Leyna",
    recipients: [recipient],
    commercialIntelSnap: ci as object,
    brandContextBlock: bb,
    talentBlock: tb,
    joeyCold: false,
    libraryExamples: [],
  });

  const userPrompt =
    "Rédige le(s) mail(s) commercial(aux) pour le(s) destinataire(s) listé(s). JSON valide uniquement selon le schéma demandé (drafts[]).";

  const systemV1 = buildFreeWritingMultiSystemPrompt(built.context);
  const systemTF = buildTalentFirstMultiSystemPrompt(built.context);

  console.log(
    `Same Compact · V1 systemChars=${systemV1.length} · TalentFirst systemChars=${systemTF.length}`
  );
  console.log(
    "Creative line stripped:",
    /rapprochement créatif/i.test(systemV1) &&
      !/rapprochement créatif/i.test(systemTF)
  );

  console.log("Arm V1 — FREE_WRITING+EDITORIAL · medium…");
  const armV1 = await callArm({
    label: "V1_medium_editorial",
    systemPrompt: systemV1,
    userPrompt,
    context: built.context,
  });
  console.log(
    `V1 done · ${armV1.durationMs}ms · $${armV1.estimatedCostUsd.toFixed(4)} · qc=${armV1.qc.passed} · bias=${armV1.creativeBias.signals.join(",") || "none"}`
  );

  console.log("Arm TF — TALENT FIRST · medium…");
  const armTF = await callArm({
    label: "TF_medium_talent_first",
    systemPrompt: systemTF,
    userPrompt,
    context: built.context,
  });
  console.log(
    `TF done · ${armTF.durationMs}ms · $${armTF.estimatedCostUsd.toFixed(4)} · qc=${armTF.qc.passed} · bias=${armTF.creativeBias.signals.join(",") || "none"}`
  );

  let priorHigh: Record<string, unknown> | null = null;
  if (existsSync(PRIOR_HIGH_PATH)) {
    const prior = JSON.parse(readFileSync(PRIOR_HIGH_PATH, "utf8"));
    priorHigh = prior.C || null;
  }

  for (const arm of [armV1, armTF]) {
    console.log(`\n======== ${arm.label} ========`);
    console.log(
      "API:",
      JSON.stringify(arm.confirmedByApi.reasoning),
      "model=",
      arm.confirmedByApi.model
    );
    console.log(
      `tokens in=${arm.usage.inputTokens} out=${arm.usage.outputTokens} reasoning=${arm.usage.reasoningTokens} · $${arm.estimatedCostUsd.toFixed(4)} · ${arm.durationMs}ms`
    );
    console.log(`QC: ${arm.qc.passed ? "OK" : "FAIL"}`, arm.qc.blocking);
    console.log("bias:", arm.creativeBias);
    console.log("angleUsed:", arm.draft.angleUsed);
    console.log("OBJET:", arm.draft.subject);
    console.log("CORPS:\n" + arm.draft.bodyText);
  }

  if (priorHigh) {
    const ph = priorHigh as {
      draft?: { subject?: string; bodyText?: string; angleUsed?: string };
      durationMs?: number;
      estimatedCostUsd?: number;
    };
    console.log("\n======== PRIOR High STANDARD (référence) ========");
    console.log(
      `cost≈$${Number(ph.estimatedCostUsd || 0).toFixed(4)} · ${ph.durationMs}ms`
    );
    console.log("angleUsed:", ph.draft?.angleUsed);
    console.log("OBJET:", ph.draft?.subject);
    console.log("CORPS:\n" + ph.draft?.bodyText);
  }

  const payload = {
    experimentId: "astra-talent-first-vs-v1-bmw-clarisse-v0",
    createdAt: new Date().toISOString(),
    missionId: MISSION_ID,
    recipient,
    constraints: {
      model: MODEL,
      reasoning: { effort: "medium" },
      sameSnapshot: true,
      library: false,
      noNewGrok: true,
      noNewGmail: true,
      noProdChange: true,
      talentFirstChanges:
        "instructions rédactionnelles only + strip rapprochement créatif + angleUsed clarification",
    },
    prompts: {
      v1Chars: systemV1.length,
      talentFirstChars: systemTF.length,
      talentFirstInstructions: TALENT_FIRST_INSTRUCTIONS,
    },
    V1_medium: armV1,
    TF_medium: armTF,
    priorHighStandardPath: existsSync(PRIOR_HIGH_PATH) ? PRIOR_HIGH_PATH : null,
    priorHighStandard: priorHigh,
  };

  mkdirSync(TMP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outPath = join(OUT_DIR, `astra-talent-first-bmw-${stamp}.json`);
  const tmpPath = join(TMP_DIR, `astra-talent-first-bmw-${stamp}.json`);
  writeFileSync(outPath, JSON.stringify(payload, null, 2));
  writeFileSync(tmpPath, JSON.stringify(payload, null, 2));
  writeFileSync(
    join(OUT_DIR, `astra-talent-first-system-prompt-${stamp}.txt`),
    systemTF
  );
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
