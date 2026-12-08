/**
 * Isolation rédactionnelle FREE_WRITING + Compact Context.
 * A gpt-5.2/none · B gpt-5.2/medium · C gpt-6.2-sol/medium · D gpt-6.2-astra/medium
 *
 * Réutilise A/B depuis compact-vs-free-writing.json si match exact.
 * Aucun Gmail, aucun envoi, hors prod.
 *
 *   pnpm exec tsx scripts/compare-free-writing-models.ts
 */
import "dotenv/config";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "fs";
import { join } from "path";
import { createHash, randomBytes } from "crypto";
import OpenAI from "openai";
import { PrismaClient } from "@prisma/client";
import { resolveTalentCustomKitUrl } from "../src/lib/custom-kit-media";
import { normalizeInstagramHandle } from "../src/lib/social-links";
import {
  buildCompactSalesWritingContext,
  buildFreeWritingMultiSystemPrompt,
  resolveRecipientTutoiement,
  runSalesWritingQc,
  resolveSwaTemplateVars,
} from "../src/lib/sales-writing-agent";
import { deriveBodyRepresentations } from "../src/lib/sales-writing-agent/schema";
import { polishSalesWritingLinks } from "../src/lib/sales-writing-agent/link-polish";
import type { SalesWritingContextBundle } from "../src/lib/sales-writing-agent/types";

const BMW = "cmx3gaqwf0044l308wjvg22uv";
const HOKA = "cmww1qevx0009jk08e4deun3r";
const PREV = join(
  process.env.HOME || "/Users/sofian",
  "Desktop",
  "compact-vs-free-writing.json"
);

/** Tarifs locaux comparaison uniquement (USD / 1M) — hors moteur prod. */
const PRICE: Record<string, { input: number; cached: number; output: number }> = {
  "gpt-5.2": { input: 1.75, cached: 0.175, output: 14 },
  "gpt-5.2-2025-12-11": { input: 1.75, cached: 0.175, output: 14 },
  // Placeholders alignés usage OpenAI listé ; ajuster si grille officielle distincte.
  "gpt-6.2-sol": { input: 1.75, cached: 0.175, output: 14 },
  "gpt-6.2-astra": { input: 1.75, cached: 0.175, output: 14 },
};

const USER_PROMPT =
  "Génère les brouillons multi-destinataires. Un seul champ body par draft. JSON valide uniquement (clé drafts).";

const prisma = new PrismaClient();
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

type ConfigDef = {
  code: "A" | "B" | "C" | "D";
  model: string;
  reasoningEffort: "none" | "medium";
  reuseFrom?: "B_free_writing" | "C_free_writing_reasoning_medium";
};

const CONFIGS: ConfigDef[] = [
  {
    code: "A",
    model: "gpt-5.2",
    reasoningEffort: "none",
    reuseFrom: "B_free_writing", // run précédent : free_writing sans reasoning (= none défaut)
  },
  {
    code: "B",
    model: "gpt-5.2",
    reasoningEffort: "medium",
    reuseFrom: "C_free_writing_reasoning_medium",
  },
  { code: "C", model: "gpt-6.2-sol", reasoningEffort: "medium" },
  { code: "D", model: "gpt-6.2-astra", reasoningEffort: "medium" },
];

function brandBlock(snap: Record<string, unknown>): string {
  const br = snap.brandResearch as Record<string, string> | undefined;
  if (!br) return "";
  return [
    br.newProducts ? `New products: ${br.newProducts}` : "",
    br.brandPositioning ? `Positioning: ${br.brandPositioning}` : "",
    br.influenceStrategy ? `Influence: ${br.influenceStrategy}` : "",
    br.recentCampaigns ? `Campaigns: ${br.recentCampaigns}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function talentBlock(snap: Record<string, unknown>): string {
  const list = Array.isArray(snap.talentResearch)
    ? (snap.talentResearch as Array<Record<string, string>>)
    : [];
  const t0 = list[0];
  if (!t0) return "";
  return [t0.whoTheyAre, t0.whatTheyDo, t0.contentThemes, t0.whyRelevant, t0.proofPoints]
    .filter(Boolean)
    .join("\n");
}

function estimateCost(
  model: string,
  inputTokens: number,
  outputTokens: number,
  cachedTokens: number
): number {
  const p = PRICE[model] || PRICE["gpt-5.2"];
  const cached = Math.min(cachedTokens, inputTokens);
  const uncached = Math.max(0, inputTokens - cached);
  return (
    (uncached / 1e6) * p.input +
    (cached / 1e6) * p.cached +
    (outputTokens / 1e6) * p.output
  );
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
  const details = (u.output_tokens_details || {}) as Record<string, number>;
  const inDetails = (u.input_tokens_details || {}) as Record<string, number>;
  return {
    inputTokens: Number(u.input_tokens || 0) || 0,
    outputTokens: Number(u.output_tokens || 0) || 0,
    cachedTokens: Number(inDetails.cached_tokens || 0) || 0,
    reasoningTokens: Number(details.reasoning_tokens || 0) || 0,
    totalTokens: Number(u.total_tokens || 0) || 0,
  };
}

async function resolveLinks(talentId: string | null | undefined, talentName: string) {
  let prenom = "";
  let nom = "";
  let instagram: string | null = null;
  if (talentId) {
    const t = await prisma.talent.findUnique({
      where: { id: talentId },
      select: { prenom: true, nom: true, instagram: true },
    });
    if (t) {
      prenom = t.prenom || "";
      nom = t.nom || "";
      instagram = t.instagram;
    }
  }
  if (!prenom) {
    const parts = talentName.trim().split(/\s+/);
    prenom = parts[0] || "";
    nom = parts.slice(1).join(" ") || "";
  }
  const kitUrl = resolveTalentCustomKitUrl({ prenom, nom, fullName: talentName });
  const handle = normalizeInstagramHandle(instagram);
  const igHtml = handle
    ? `<a href="https://instagram.com/${handle}"><strong>${prenom} ${nom}</strong></a>`
    : null;
  return { igHtml, kitUrl };
}

async function buildMission(id: string, joeyCold: boolean) {
  const m = await prisma.contactMission.findUnique({
    where: { id },
    select: {
      id: true,
      targetBrand: true,
      creatorName: true,
      talentId: true,
      clientContacts: true,
      castingResearchSnapshot: true,
    },
  });
  if (!m) throw new Error(`mission ${id}`);
  const snap = (m.castingResearchSnapshot || {}) as Record<string, unknown>;
  const talentName = String(m.creatorName || "");
  const brandName = String(m.targetBrand || "");
  const links = await resolveLinks(m.talentId, talentName);

  let recipients: Array<{ email: string; name: string | null; useTutoiement: boolean }>;
  if (joeyCold) {
    recipients = [
      { email: "influence@hoka.example", name: "Influence Hoka", useTutoiement: false },
    ];
  } else {
    const contacts = Array.isArray(m.clientContacts)
      ? (m.clientContacts as Array<Record<string, unknown>>)
      : [];
    recipients = contacts
      .map((ct) => {
        const email = String(ct.email || "").trim().toLowerCase();
        if (!email.includes("@")) return null;
        const name =
          [ct.firstname, ct.lastname]
            .map((x) => String(x || "").trim())
            .filter(Boolean)
            .join(" ") || null;
        return {
          email,
          name,
          useTutoiement: resolveRecipientTutoiement({
            email,
            name,
            joeyCold: false,
            ciSnap: snap.commercialIntelligence,
          }),
        };
      })
      .filter(Boolean) as typeof recipients;
  }

  const built = buildCompactSalesWritingContext({
    language: "fr",
    brandName,
    talentName,
    talentInstagramHtml: links.igHtml,
    mediaKitUrl: links.kitUrl,
    senderVoice: joeyCold ? "joey" : "leyna",
    senderFirstName: joeyCold ? "Joey" : "Leyna",
    recipients,
    commercialIntelSnap: joeyCold
      ? null
      : ((snap.commercialIntelligence as object) || null),
    brandContextBlock: brandBlock(snap),
    talentBlock: talentBlock(snap),
    joeyCold,
  });

  return {
    missionId: id,
    brandName,
    talentName,
    links,
    context: built.context,
    systemPrompt: buildFreeWritingMultiSystemPrompt(built.context, null),
  };
}

function finalizeDrafts(
  parsed: unknown,
  ctx: SalesWritingContextBundle
) {
  const draftsRaw = (parsed as { drafts?: unknown })?.drafts;
  if (!Array.isArray(draftsRaw)) return [];
  return ctx.recipients.map((recipient) => {
    const hit =
      draftsRaw.find(
        (d) =>
          d &&
          typeof d === "object" &&
          String((d as any).email || "")
            .trim()
            .toLowerCase() === recipient.email
      ) || draftsRaw[0];
    const o = (hit && typeof hit === "object" ? hit : {}) as Record<string, unknown>;
    const singleBody = String(o.body || "").trim();
    let bodyHtml = String(o.bodyHtml || "").trim();
    let bodyText = String(o.bodyText || "").trim();
    if (singleBody && (!bodyHtml || !bodyText)) {
      const derived = deriveBodyRepresentations(singleBody);
      if (!bodyHtml) bodyHtml = derived.bodyHtml;
      if (!bodyText) bodyText = derived.bodyText;
    }
    const firstName =
      String(recipient.name || "")
        .trim()
        .split(/\s+/)[0] || "";
    const tpl = {
      company: ctx.brandName,
      firstname: firstName,
      ownerFirstname: ctx.senderFirstName,
    };
    let subject = resolveSwaTemplateVars(String(o.subject || ""), tpl);
    bodyHtml = resolveSwaTemplateVars(bodyHtml, tpl);
    bodyHtml = polishSalesWritingLinks(bodyHtml, {
      ...ctx,
      recipients: [recipient],
    });
    if (!bodyText && bodyHtml) {
      bodyText = bodyHtml
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    } else {
      bodyText = resolveSwaTemplateVars(bodyText, tpl);
    }
    const decision = String(o.decision || "DRAFT_READY");
    const qc = runSalesWritingQc({
      subject,
      bodyHtml,
      bodyText,
      language: o.language === "en" ? "en" : "fr",
      context: { ...ctx, recipients: [recipient] },
    });
    let finalDecision = decision;
    if (finalDecision === "DRAFT_READY" && !qc.passed) {
      finalDecision = "NEEDS_REWRITE";
    }
    return {
      email: recipient.email,
      name: recipient.name,
      decision: finalDecision,
      subject,
      bodyHtml,
      bodyText,
      angleUsed: String(o.angleUsed || ""),
      commercialOpportunityChosen: String(
        o.commercialOpportunityChosen || o.angleUsed || ""
      ),
      commercialOpportunityReason: String(o.commercialOpportunityReason || ""),
      commercialOpportunityFacts: Array.isArray(o.commercialOpportunityFacts)
        ? o.commercialOpportunityFacts.map(String)
        : [],
      qc: {
        passed: qc.passed && finalDecision === "DRAFT_READY",
        blocking: qc.blocking,
        warnings: qc.warnings,
      },
    };
  });
}

async function callConfig(args: {
  model: string;
  reasoningEffort: "none" | "medium";
  systemPrompt: string;
  context: SalesWritingContextBundle;
}) {
  const apiPayload = {
    model: args.model,
    store: false,
    reasoning: { effort: args.reasoningEffort },
    input: [
      {
        role: "system",
        content: [{ type: "input_text", text: "[SYSTEM_PROMPT — see systemPrompt field]" }],
      },
      {
        role: "user",
        content: [{ type: "input_text", text: USER_PROMPT }],
      },
    ],
    text: { format: { type: "json_object" } },
  };

  const livePayload = {
    model: args.model,
    store: false,
    reasoning: { effort: args.reasoningEffort },
    input: [
      {
        role: "system",
        content: [{ type: "input_text", text: args.systemPrompt }],
      },
      {
        role: "user",
        content: [{ type: "input_text", text: USER_PROMPT }],
      },
    ],
    text: { format: { type: "json_object" } },
  };

  const t0 = Date.now();
  const response: any = await openai.responses.create(livePayload);
  const durationMs = Date.now() - t0;
  const rawText = extractOutputText(response);
  const usage = extractUsage(response);
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    const m = rawText.match(/\{[\s\S]*\}/);
    if (m) parsed = JSON.parse(m[0]);
  }
  if (!parsed) throw new Error(`JSON non parseable (${args.model})`);

  const drafts = finalizeDrafts(parsed, args.context);
  const estimatedCostUsd = estimateCost(
    String(response.model || args.model),
    usage.inputTokens,
    usage.outputTokens,
    usage.cachedTokens
  );

  return {
    ok: true as const,
    requestedModel: args.model,
    effectiveModel: String(response.model || args.model),
    reasoningEffortRequested: args.reasoningEffort,
    reasoningEffortInPayload: args.reasoningEffort,
    apiPayloadExact: {
      ...apiPayload,
      // system prompt length only in anonymized payload; full in technical dump
      systemPromptChars: args.systemPrompt.length,
      userPrompt: USER_PROMPT,
    },
    systemPrompt: args.systemPrompt,
    usage,
    estimatedCostUsd,
    durationMs,
    rawResponseText: rawText,
    parsedJson: parsed,
    drafts,
    reused: false,
  };
}

function adaptReused(prev: any, code: string, expectedEffort: string) {
  const metrics = prev.metrics || {};
  const rawPass = prev.rawLlmIo?.passes?.[0] || null;
  return {
    ok: true as const,
    requestedModel: "gpt-5.2",
    effectiveModel: prev.model || "gpt-5.2",
    reasoningEffortRequested: expectedEffort,
    reasoningEffortInPayload:
      prev.reasoningEffort === null || prev.reasoningEffort === undefined
        ? expectedEffort === "none"
          ? "(omitted — OpenAI default none)"
          : prev.reasoningEffort
        : prev.reasoningEffort,
    apiPayloadExact: {
      model: prev.model || "gpt-5.2",
      store: false,
      reasoning:
        expectedEffort === "none" && !prev.reasoningEffort
          ? "(field omitted in original run = default none)"
          : { effort: prev.reasoningEffort || expectedEffort },
      text: { format: { type: "json_object" } },
      userPrompt: rawPass?.userPrompt || USER_PROMPT,
      systemPromptChars: String(rawPass?.systemPrompt || "").length || null,
      note: "réutilisé depuis compact-vs-free-writing.json",
    },
    systemPrompt: rawPass?.systemPrompt || null,
    usage: {
      inputTokens: metrics.inputTokens ?? null,
      outputTokens: metrics.outputTokens ?? null,
      cachedTokens: null,
      reasoningTokens: null,
      totalTokens: null,
      note: "reasoning_tokens non capturés sur le run réutilisé",
    },
    estimatedCostUsd: metrics.estimatedCostUsd,
    durationMs: metrics.durationMs,
    rawResponseText: rawPass?.rawResponseText || null,
    parsedJson: rawPass?.parsedJson || null,
    drafts: prev.drafts,
    reused: true,
    reusedSource: code,
  };
}

async function main() {
  const prevAll = existsSync(PREV)
    ? (JSON.parse(readFileSync(PREV, "utf8")) as Array<Record<string, any>>)
    : [];

  const missions = [
    { id: BMW, label: "BMW × Arthur", joeyCold: false },
    { id: HOKA, label: "Joey cold × Hoka / Arthur", joeyCold: true },
  ];

  const technical: unknown[] = [];
  const anonBlocks: string[] = [
    "JUGEMENT ANONYMISÉ — mails par configuration (modèle masqué)",
    `Généré ${new Date().toISOString()}`,
    "Juge d’abord ce fichier ; la clé modèle est dans free-writing-models-KEY.txt",
    "",
  ];
  const keyBlocks: string[] = [
    "CLÉ MODÈLE (à ouvrir APRÈS jugement)",
    "",
  ];

  // Shuffle mapping Config1..4 → A..D per mission? User wants anonymized by configuration.
  // Global shuffle once for consistency across missions.
  const codes = ["A", "B", "C", "D"] as const;
  const shuffled = [...codes].sort(() => randomBytes(1)[0] - 128);
  const anonLabel: Record<string, string> = {};
  shuffled.forEach((code, i) => {
    anonLabel[code] = `Config ${i + 1}`;
  });
  keyBlocks.push(
    ...Object.entries(anonLabel).map(
      ([code, label]) => {
        const cfg = CONFIGS.find((c) => c.code === code)!;
        return `${label} = ${code} · ${cfg.model} · reasoning=${cfg.reasoningEffort}`;
      }
    )
  );

  for (const mission of missions) {
    console.log(`\n▶ ${mission.label}`);
    const built = await buildMission(mission.id, mission.joeyCold);
    const prevRow = prevAll.find((r) => r.missionId === mission.id) || null;
    const missionResults: Record<string, any> = {};

    for (const cfg of CONFIGS) {
      let result: any;
      if (cfg.reuseFrom && prevRow?.[cfg.reuseFrom]?.ok) {
        console.log(`  ${cfg.code} réutilisé (${cfg.model}/${cfg.reasoningEffort})`);
        result = adaptReused(
          prevRow[cfg.reuseFrom],
          cfg.reuseFrom,
          cfg.reasoningEffort
        );
      } else {
        console.log(`  ${cfg.code} run ${cfg.model}/${cfg.reasoningEffort}…`);
        try {
          result = await callConfig({
            model: cfg.model,
            reasoningEffort: cfg.reasoningEffort,
            systemPrompt: built.systemPrompt,
            context: built.context,
          });
          console.log(
            `     $${result.estimatedCostUsd.toFixed(4)} · ${result.durationMs}ms · reasoningTok=${result.usage.reasoningTokens} · model=${result.effectiveModel}`
          );
        } catch (e: any) {
          result = {
            ok: false,
            requestedModel: cfg.model,
            reasoningEffortRequested: cfg.reasoningEffort,
            error: String(e?.message || e).slice(0, 500),
            reused: false,
          };
          console.log("     ERROR", result.error);
        }
      }
      missionResults[cfg.code] = result;
    }

    technical.push({
      case: mission.label,
      missionId: mission.id,
      joeyCold: mission.joeyCold,
      verifiedLinks: built.links,
      systemPromptChars: built.systemPrompt.length,
      systemPromptHash: createHash("sha256")
        .update(built.systemPrompt)
        .digest("hex")
        .slice(0, 16),
      anonMapping: anonLabel,
      results: missionResults,
    });

    anonBlocks.push(`\n${"=".repeat(88)}\n## ${mission.label}\n${"=".repeat(88)}`);
    // Present in shuffled Config order
    for (const code of shuffled) {
      const label = anonLabel[code];
      const r = missionResults[code];
      anonBlocks.push(`\n### ${label}`);
      if (!r?.ok) {
        anonBlocks.push(`ERROR: ${r?.error || "unknown"}`);
        continue;
      }
      anonBlocks.push(
        `durée=${r.durationMs}ms · coût≈$${Number(r.estimatedCostUsd).toFixed(4)} · réutilisé=${r.reused} · reasoning_tokens=${r.usage?.reasoningTokens ?? "n/a"}`
      );
      for (const d of r.drafts || []) {
        anonBlocks.push(
          `\n--- ${d.email} · décision=${d.decision} · QC=${d.qc?.passed} · blocking=${(d.qc?.blocking || []).join(",") || "—"} ---`
        );
        anonBlocks.push(`Objet: ${d.subject}`);
        anonBlocks.push(`Opportunité: ${d.commercialOpportunityChosen}`);
        anonBlocks.push(`\n${d.bodyText}\n`);
      }
    }
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = join(process.cwd(), "tmp");
  mkdirSync(outDir, { recursive: true });
  const desk = process.env.HOME || "/Users/sofian";
  const anonPath = join(desk, "Desktop", "free-writing-models-ANON.txt");
  const keyPath = join(desk, "Desktop", "free-writing-models-KEY.txt");
  const techPath = join(desk, "Desktop", "free-writing-models-TECHNICAL.json");
  writeFileSync(anonPath, anonBlocks.join("\n"), "utf8");
  writeFileSync(keyPath, keyBlocks.join("\n") + "\n", "utf8");
  writeFileSync(techPath, JSON.stringify(technical, null, 2), "utf8");
  writeFileSync(
    join(outDir, `free-writing-models-${stamp}.json`),
    JSON.stringify(technical, null, 2),
    "utf8"
  );
  console.log(`\n✅ Anonymisé: ${anonPath}`);
  console.log(`   Clé modèles: ${keyPath}`);
  console.log(`   Technique: ${techPath}`);
  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
