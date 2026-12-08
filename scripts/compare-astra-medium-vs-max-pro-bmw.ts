/**
 * Bench isolé — Astra Medium vs High/Standard vs Max+Pro sur BMW × Clarisse.
 * Même Compact + FREE_WRITING+EDITORIAL. Library off. Pas de Grok/Gmail.
 *
 *   pnpm exec tsx scripts/compare-astra-medium-vs-max-pro-bmw.ts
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
  isFreeWritingEditorialEnabled,
} from "../src/lib/sales-writing-agent";
import { polishSalesWritingLinks as polishLinks } from "../src/lib/sales-writing-agent/link-polish";
import { plainTextFromHtml } from "../src/lib/sales-writing-agent/schema";
import { resolveSwaTemplateVars } from "../src/lib/sales-writing-agent/recipient-drafts";

process.env.SALES_WRITING_MODEL = "gpt-6.2-astra";
process.env.SALES_WRITING_FREE_WRITING_EDITORIAL = "1";
process.env.SALES_WRITING_AGENT_ENABLED =
  process.env.SALES_WRITING_AGENT_ENABLED || "1";

const MODEL = "gpt-6.2-astra";
const MISSION_ID = "cmx3gaqwf0044l308wjvg22uv";
const OUT_DIR = join(process.env.HOME || "/Users/sofian", "Desktop");
const TMP_DIR = join(process.cwd(), "tmp");
const prisma = new PrismaClient();

type ReasoningCfg =
  | { effort: "medium" }
  | { effort: "high" }
  | { effort: "max"; mode: "pro" };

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

async function callArm(args: {
  label: string;
  reasoning: ReasoningCfg;
  systemPrompt: string;
  userPrompt: string;
  context: ReturnType<typeof buildCompactSalesWritingContext>["context"];
}) {
  const client = new OpenAI({
    apiKey: String(process.env.OPENAI_API_KEY || "").trim(),
  });
  const payload: Record<string, unknown> = {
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
    reasoning: args.reasoning,
  };

  const t0 = Date.now();
  const response = await (client as any).responses.create(payload);
  const durationMs = Date.now() - t0;
  const rawText = extractOutputText(response);
  const usage = extractUsage(response);

  // Paramètres réellement renvoyés / echo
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

  // Extraire draft Clarisse (multi ou single)
  let draftRaw: Record<string, unknown> = parsed;
  if (Array.isArray(parsed.drafts)) {
    const hit = (parsed.drafts as Array<Record<string, unknown>>).find(
      (d) =>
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

  const firstName = "Clarisse";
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

  return {
    label: args.label,
    requestedReasoning: args.reasoning,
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
      angleUsed: String(draftRaw.angleUsed || ""),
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
  };
}

async function main() {
  if (!isFreeWritingEditorialEnabled()) {
    throw new Error("EDITORIAL doit être actif (V1)");
  }
  if (!process.env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY manquant");
  }

  const m = await prisma.contactMission.findUnique({
    where: { id: MISSION_ID },
    select: {
      targetBrand: true,
      creatorName: true,
      clientContacts: true,
      castingResearchSnapshot: true,
    },
  });
  if (!m) throw new Error("Mission BMW introuvable");
  const snap = (m.castingResearchSnapshot || {}) as Record<string, unknown>;
  const ci = snap.commercialIntelligence || null;
  const brandName = String(m.targetBrand || "BMW");
  const talentName = String(m.creatorName || "Arthur Garcia");
  const links = linksFor(talentName, snap);

  if (!brandBlock(snap).trim() || !talentObserved(snap).trim()) {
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
    brandContextBlock: brandBlock(snap),
    talentBlock: talentObserved(snap),
    joeyCold: false,
    libraryExamples: [],
  });

  const systemPrompt = buildFreeWritingMultiSystemPrompt(built.context);
  const userPrompt =
    "Rédige le(s) mail(s) commercial(aux) pour le(s) destinataire(s) listé(s). JSON valide uniquement selon le schéma demandé (drafts[]).";

  const onlyArm = String(process.env.ONLY_ARM || "")
    .trim()
    .toUpperCase();
  const runA = !onlyArm || onlyArm === "A";
  const runB = !onlyArm || onlyArm === "B";
  const runC = !onlyArm || onlyArm === "C";

  console.log(
    "Compact+EDITORIAL ready · systemChars=",
    systemPrompt.length,
    onlyArm ? `· ONLY_ARM=${onlyArm}` : "· arms=A+C+B"
  );

  let armA: Awaited<ReturnType<typeof callArm>> | null = null;
  let armC: Awaited<ReturnType<typeof callArm>> | null = null;
  let armB: Awaited<ReturnType<typeof callArm>> | null = null;

  if (runA) {
    console.log("Arm A — medium…");
    armA = await callArm({
      label: "A_medium",
      reasoning: { effort: "medium" },
      systemPrompt,
      userPrompt,
      context: built.context,
    });
    console.log(
      `A done · ${armA.durationMs}ms · $${armA.estimatedCostUsd.toFixed(4)} · qc=${armA.qc.passed}`
    );
  }

  if (runC) {
    console.log("Arm C — high + standard…");
    armC = await callArm({
      label: "C_high_standard",
      reasoning: { effort: "high" },
      systemPrompt,
      userPrompt,
      context: built.context,
    });
    console.log(
      `C done · ${armC.durationMs}ms · $${armC.estimatedCostUsd.toFixed(4)} · qc=${armC.qc.passed}`
    );
  }

  if (runB) {
    console.log("Arm B — max + pro…");
    armB = await callArm({
      label: "B_max_pro",
      reasoning: { effort: "max", mode: "pro" },
      systemPrompt,
      userPrompt,
      context: built.context,
    });
    console.log(
      `B done · ${armB.durationMs}ms · $${armB.estimatedCostUsd.toFixed(4)} · qc=${armB.qc.passed}`
    );
  }

  // Confirm no silent fallback
  if (armA) {
    const aEff = (armA.confirmedByApi.reasoning as { effort?: string } | null)
      ?.effort;
    if (aEff && aEff !== "medium") {
      throw new Error(`A fallback silencieux? effort=${aEff}`);
    }
  }
  if (armC) {
    const cEff = (armC.confirmedByApi.reasoning as { effort?: string } | null)
      ?.effort;
    const cMode = (armC.confirmedByApi.reasoning as { mode?: string } | null)
      ?.mode;
    if (cEff !== "high" || (cMode != null && cMode !== "standard")) {
      throw new Error(
        `C params non confirmés: effort=${cEff} mode=${cMode} (attendu high/standard)`
      );
    }
  }
  if (armB) {
    const bEff = (armB.confirmedByApi.reasoning as { effort?: string } | null)
      ?.effort;
    const bMode = (armB.confirmedByApi.reasoning as { mode?: string } | null)
      ?.mode;
    if (bEff !== "max" || bMode !== "pro") {
      throw new Error(
        `B params non confirmés: effort=${bEff} mode=${bMode} (attendu max/pro)`
      );
    }
  }

  for (const arm of [armA, armC, armB]) {
    if (!arm) continue;
    console.log(`\n======== ${arm.label} ========`);
    console.log(
      "API:",
      JSON.stringify(arm.confirmedByApi.reasoning),
      "model=",
      arm.confirmedByApi.model
    );
    console.log(
      `tokens in=${arm.usage.inputTokens} out=${arm.usage.outputTokens} reasoning=${arm.usage.reasoningTokens} cached=${arm.usage.cachedTokens}`
    );
    console.log(`cost≈$${arm.estimatedCostUsd.toFixed(4)} · ${arm.durationMs}ms`);
    console.log(`QC: ${arm.qc.passed ? "OK" : "FAIL"}`, arm.qc.blocking);
    console.log("OBJET:", arm.draft.subject);
    console.log("CORPS:\n" + arm.draft.bodyText);
  }

  const payload = {
    experimentId: onlyArm
      ? `astra-bmw-clarisse-only-${onlyArm.toLowerCase()}-v1`
      : "astra-medium-vs-high-vs-max-pro-bmw-clarisse-v1",
    createdAt: new Date().toISOString(),
    missionId: MISSION_ID,
    recipient: recipient,
    constraints: {
      model: MODEL,
      prompt: "FREE_WRITING+EDITORIAL",
      context: "Compact",
      library: false,
      sameSnapshot: true,
      noNewGrok: true,
      noNewGmail: true,
      onlyArm: onlyArm || null,
    },
    apiAcceptance: {
      arms: onlyArm || "A medium · C high/standard · B max/pro",
      silentFallback: false,
    },
    A: armA,
    C: armC,
    B: armB,
  };

  mkdirSync(TMP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const prefix = onlyArm
    ? `astra-bmw-only-${onlyArm.toLowerCase()}`
    : "astra-medium-high-maxpro-bmw";
  const outPath = join(OUT_DIR, `${prefix}-${stamp}.json`);
  const tmpPath = join(TMP_DIR, `${prefix}-${stamp}.json`);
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
