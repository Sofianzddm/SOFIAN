/**
 * EXPÉRIMENTAL — Astra Unified CI & Writing (hors V1).
 *
 * Une seule conversation gpt-6.2-astra (reasoning medium) :
 * analyse commerciale (submit_analysis) → gates backend → rédaction EDITORIAL.
 *
 * - Pas de Compact Context comme pont.
 * - Writing Library désactivée.
 * - Replay-only : sources Gmail = pack enregistré ; aucun nouvel appel Gmail silencieux.
 * - Joey : zéro Gmail / zéro dérivé CI.
 *
 * Ne pas brancher dans casting-indiv-draft-job / generate-email prod.
 */

import OpenAI from "openai";
import {
  assertCanDraftCommercial,
  snapshotCommercialIntelligence,
  type CommercialIntelAnalysis,
  type CommercialIntelResult,
  type CommercialIntelRunMetrics,
} from "@/lib/commercial-intelligence-agent";
import type { CommercialIntelVolumeMetrics } from "@/lib/commercial-intelligence-agent/types";
import {
  resolveCommercialSendGatesFromSnapshot,
  type CommercialSendGates,
} from "@/lib/commercial-intelligence-agent/send-gates";
import {
  emptyMetrics,
  extractUsageDetail,
  recordStepCost,
} from "@/lib/commercial-intelligence-agent/metrics";
import { softParseSubmittedAnalysis } from "@/lib/commercial-intelligence-agent/finalize";
import {
  parseCommercialIntelAnalysis,
  SUBMIT_ANALYSIS_JSON_SCHEMA,
} from "@/lib/commercial-intelligence-agent/schema";
import { runSalesWritingQc } from "./quality";
import { polishSalesWritingLinks } from "./link-polish";
import { plainTextFromHtml } from "./schema";
import type { SalesWritingContextBundle } from "./types";
import { SALES_WRITING_PROMPT_VERSION } from "./version";

export const ASTRA_UNIFIED_EXPERIMENT_ID =
  "astra-unified-ci-writing-v0-2026-12-07" as const;

const MODEL = "gpt-6.2-astra";
const REASONING: "medium" = "medium";

const FREE_WRITING_EDITORIAL = `Tu es avant tout un commercial en Talent Management, pas un concepteur-rédacteur publicitaire. Le premier mail doit donner envie de découvrir le talent et d'échanger avec l'agence. Valorise sa personnalité, son actualité, ses contenus et les raisons pour lesquelles tu as pensé à cette marque. Une idée créative peut renforcer la proposition, mais elle n'est pas obligatoire. Ne développe pas systématiquement un scénario de vidéo, un déroulé de Reel ou des livrables. Laisse au client la possibilité d'exprimer ses besoins. Privilégie une véritable conversation commerciale.`;

export type UnifiedRecipient = {
  email: string;
  name: string | null;
  useTutoiement: boolean;
};

export type RecordedGmailEvidencePack = {
  sufficient: boolean;
  limitations: string[];
  /** Faits bruts — sans decision / angle / writingInstructions du CI A. */
  packText: string;
  volumeMetrics: CommercialIntelVolumeMetrics | null;
  verifiedThreadIds: string[];
  sourceMessageIds: string[];
  sourceThreadIds: string[];
};

export type UnifiedDraftOut = {
  email: string;
  name: string | null;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  decision: string;
  angleUsed: string;
  commercialOpportunityChosen: string;
  commercialOpportunityReason: string;
  commercialOpportunityFacts: string[];
  qc: { passed: boolean; blocking: string[]; warnings: string[] };
};

export type UnifiedRunResult = {
  experimentId: string;
  model: string;
  reasoning: string;
  joeyCold: boolean;
  skipped?: boolean;
  skipReason?: string;
  sourceParity: {
    mode: "recorded_replay" | "joey_cold_no_gmail";
    gmailLiveCalls: 0;
    recordedSufficient: boolean;
    limitations: string[];
  };
  analysis: CommercialIntelAnalysis | null;
  commercialIntelligenceSnap: Record<string, unknown> | null;
  sendGates: CommercialSendGates | null;
  drafts: UnifiedDraftOut[];
  metrics: {
    durationMs: number;
    turns: number;
    toolCalls: number;
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
    estimatedCostUsd: number;
    costByStep: Array<{
      step: string;
      inputTokens: number;
      outputTokens: number;
      cachedTokens: number;
      estimatedCostUsd: number;
      durationMs: number;
    }>;
    toolTrace: Array<{ name: string; ok: boolean; summary: string }>;
  };
};

function extractFunctionCalls(response: unknown): Array<{
  callId: string;
  name: string;
  arguments: string;
}> {
  const output = Array.isArray((response as { output?: unknown[] })?.output)
    ? ((response as { output: unknown[] }).output as Array<Record<string, unknown>>)
    : [];
  const out: Array<{ callId: string; name: string; arguments: string }> = [];
  for (const item of output) {
    if (String(item?.type || "") === "function_call") {
      out.push({
        callId: String(item.call_id || item.id || ""),
        name: String(item.name || ""),
        arguments:
          typeof item.arguments === "string"
            ? item.arguments
            : JSON.stringify(item.arguments || {}),
      });
    }
  }
  return out;
}

function asStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => String(x || "").trim()).filter(Boolean);
}

/**
 * Construit un pack de preuves Gmail **sans** conclusions du bras A
 * (pas de decision / recommendedAngle / writingInstructions).
 */
export function buildRecordedGmailEvidencePack(
  ciSnap: Record<string, unknown> | null | undefined
): RecordedGmailEvidencePack {
  const limitations: string[] = [];
  if (!ciSnap || typeof ciSnap !== "object") {
    return {
      sufficient: false,
      limitations: ["Aucun snapshot commercialIntelligence enregistré."],
      packText: "",
      volumeMetrics: null,
      verifiedThreadIds: [],
      sourceMessageIds: [],
      sourceThreadIds: [],
    };
  }

  const global = (ciSnap.global || {}) as Record<string, unknown>;
  const context = (ciSnap.context || {}) as Record<string, unknown>;
  const metrics = (ciSnap.metrics || {}) as Record<string, unknown>;
  const volumeMetrics = (ciSnap.volumeMetrics ||
    null) as CommercialIntelVolumeMetrics | null;

  const verifiedThreadIds = asStringArray(metrics.verifiedThreadIds);
  const sourceThreadIds = [
    ...new Set([
      ...asStringArray(global.sourceThreadIds),
      ...asStringArray(context.sourceThreadIds),
      ...verifiedThreadIds,
    ]),
  ];
  const sourceMessageIds = [
    ...new Set([
      ...asStringArray(global.sourceMessageIds),
      ...asStringArray(context.sourceMessageIds),
      ...asStringArray(metrics.verifiedMessageIds),
    ]),
  ];

  const claims = [
    ...(Array.isArray(context.evidenceClaims) ? context.evidenceClaims : []),
    ...(Array.isArray(global.evidenceClaims) ? global.evidenceClaims : []),
  ] as Array<Record<string, unknown>>;

  const claimLines = claims
    .map((c) => {
      const note = String(c.note || "").trim();
      const claim = String(c.claim || "").trim();
      const threads = asStringArray(c.sourceThreadIds).join(",");
      // Priorité aux notes (citations) ; claim sans décision A si trop « reco »
      if (note) return `- [${threads || "?"}] ${note.slice(0, 500)}`;
      if (claim) return `- [${threads || "?"}] ${claim.slice(0, 400)}`;
      return null;
    })
    .filter(Boolean);

  const contacts = [
    ...(Array.isArray(context.contacts) ? context.contacts : []),
    ...(Array.isArray(global.contacts) ? global.contacts : []),
  ] as Array<Record<string, unknown>>;
  const seen = new Set<string>();
  const contactLines: string[] = [];
  for (const c of contacts) {
    const email = String(c.email || "")
      .trim()
      .toLowerCase();
    const key = email || String(c.name || "");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    contactLines.push(
      `- ${c.name || "?"} <${email || "n/a"}> · ${c.role || "?"} · ${
        c.proximity || "?"
      } · notes: ${String(c.notes || "").slice(0, 220)}`
    );
  }

  const timeline = Array.isArray(ciSnap.timeline) ? ciSnap.timeline : [];
  const timelineLines = timeline.slice(0, 16).map((t) => {
    const row = t as Record<string, unknown>;
    return `- ${row.at || row.date || "?"} · ${String(
      row.summary || row.label || row.text || ""
    ).slice(0, 160)}`;
  });

  const factualLists = {
    inboundOpportunities: [
      ...asStringArray(context.inboundOpportunities),
      ...asStringArray(global.inboundOpportunities),
    ].slice(0, 12),
    historicalBudgetConstraints: [
      ...asStringArray(context.historicalBudgetConstraints),
      ...asStringArray(global.historicalBudgetConstraints),
    ].slice(0, 8),
    previousTalentPitches: [
      ...asStringArray(context.previousTalentPitches),
      ...asStringArray(global.previousTalentPitches),
    ].slice(0, 8),
    confirmedPaid: [
      ...asStringArray(context.confirmedPaidCollaborations),
      ...asStringArray(global.confirmedPaidCollaborations),
    ].slice(0, 6),
    confirmedGifting: [
      ...asStringArray(context.confirmedGiftingCollaborations),
      ...asStringArray(global.confirmedGiftingCollaborations),
    ].slice(0, 6),
    optOutSignals: [
      ...asStringArray(context.optOutSignals),
      ...asStringArray(global.optOutSignals),
    ].slice(0, 6),
    unanswered: [
      ...asStringArray(context.unansweredClientRequests),
      ...asStringArray(global.unansweredClientRequests),
    ].slice(0, 6),
  };

  const vol = volumeMetrics;
  const volText = vol
    ? [
        `scopeQuery: ${vol.scopeQuery || "—"}`,
        `outbound 7/30/90/365: ${vol.outbound7d}/${vol.outbound30d}/${vol.outbound90d}/${vol.outbound365d}`,
        `inbound 7/30/90/365: ${vol.inbound7d}/${vol.inbound30d}/${vol.inbound90d}/${vol.inbound365d}`,
        `source: ${vol.source}`,
        ...(vol.recipients || []).slice(0, 8).map(
          (r) =>
            `  · ${r.email}: out90=${r.outbound90d} in90=${r.inbound90d} lastIn=${r.lastInboundAt || "—"} lastOut=${r.lastOutboundAt || "—"} streak=${r.consecutiveUnansweredOutbound}`
        ),
      ].join("\n")
    : "(volumeMetrics absents)";

  const hasQuotes = claimLines.length >= 1;
  const hasThreads = sourceThreadIds.length >= 1;
  const hasContacts = contactLines.length >= 1;
  const hasVolumes = Boolean(vol && vol.source === "gmail_backend_count");

  const sufficient =
    hasThreads && (hasQuotes || hasContacts) && (hasVolumes || hasQuotes);

  if (!hasThreads) limitations.push("Aucun threadId vérifié / sourcé dans le snapshot.");
  if (!hasQuotes)
    limitations.push("Aucune citation message (evidenceClaims.note) dans le snapshot.");
  if (!hasContacts) limitations.push("Aucun contact CI enregistré.");
  if (!hasVolumes)
    limitations.push("volumeMetrics Gmail backend absents ou unavailable.");
  if (!sufficient) {
    limitations.push(
      "Pack enregistré insuffisant pour un replay fidèle — refus de nouvel appel Gmail silencieux."
    );
  }

  const packText = [
    "=== PREUVES GMAIL ENREGISTRÉES (replay — pas de live search) ===",
    `Threads sourcés (${sourceThreadIds.length}): ${sourceThreadIds.slice(0, 20).join(", ")}`,
    `Messages sourcés (${sourceMessageIds.length}): ${sourceMessageIds.slice(0, 24).join(", ")}`,
    "",
    "CONTACTS OBSERVÉS:",
    contactLines.join("\n") || "(aucun)",
    "",
    "CITATIONS / PREUVES MESSAGE:",
    claimLines.join("\n") || "(aucune)",
    "",
    "LISTES FACTUELLES:",
    `inboundOpportunities: ${factualLists.inboundOpportunities.join(" | ") || "—"}`,
    `budgets: ${factualLists.historicalBudgetConstraints.join(" | ") || "—"}`,
    `previousTalentPitches: ${factualLists.previousTalentPitches.join(" | ") || "—"}`,
    `paid: ${factualLists.confirmedPaid.join(" | ") || "—"}`,
    `gifting: ${factualLists.confirmedGifting.join(" | ") || "—"}`,
    `optOut: ${factualLists.optOutSignals.join(" | ") || "—"}`,
    `unanswered: ${factualLists.unanswered.join(" | ") || "—"}`,
    "",
    "TIMELINE:",
    timelineLines.join("\n") || "(vide)",
    "",
    "VOLUMES BACKEND:",
    volText,
    "",
    "INTERDICTION: ne pas inventer d'échanges. Si une info manque, limitations + scanStatus=partial.",
    "Ne reprends PAS une décision ou un angle déjà formulés ailleurs — analyse toi-même.",
  ].join("\n");

  return {
    sufficient,
    limitations,
    packText,
    volumeMetrics,
    verifiedThreadIds,
    sourceMessageIds,
    sourceThreadIds,
  };
}

const SUBMIT_DRAFTS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["drafts"],
  properties: {
    drafts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "email",
          "decision",
          "subject",
          "body",
          "angleUsed",
          "commercialOpportunityChosen",
          "commercialOpportunityReason",
          "commercialOpportunityFacts",
          "language",
        ],
        properties: {
          email: { type: "string" },
          decision: {
            type: "string",
            enum: [
              "DRAFT_READY",
              "NEEDS_REWRITE",
              "NO_RELEVANT_ANGLE",
              "BLOCKED",
            ],
          },
          subject: { type: "string" },
          body: { type: "string" },
          angleUsed: { type: "string" },
          commercialOpportunityChosen: { type: "string" },
          commercialOpportunityReason: { type: "string" },
          commercialOpportunityFacts: {
            type: "array",
            items: { type: "string" },
          },
          language: { type: "string", enum: ["fr", "en"] },
          blockedReason: { type: ["string", "null"] },
          noAngleReason: { type: ["string", "null"] },
        },
      },
    },
  },
};

function buildSystemPrompt(args: {
  joeyCold: boolean;
  brandName: string;
  talentName: string;
  senderFirstName: string;
}): string {
  const joey = args.joeyCold
    ? `\nJOEY COLD — INTERDIT: historique Gmail, citations de threads, pression commerciale dérivée d'une boîte. Prospection froide uniquement.\n`
    : `\nTu analyses toi-même la relation commerciale à partir des PREUVES ENREGISTRÉES fournies (replay). Conserve le raisonnement dans cette conversation.\n`;

  return `EXPERIMENT: ${ASTRA_UNIFIED_EXPERIMENT_ID}
MODEL: ${MODEL} · reasoning=${REASONING}
PROMPT_BASE: ${SALES_WRITING_PROMPT_VERSION} · unified_ci_writing (hors V1)

Tu es Leyna/Joey chez Glow Up Agency. Dans CETTE conversation unique tu dois :
1) Analyser la relation commerciale (nuances, pression, contacts, opportunités réelles).
2) Appeler obligatoirement l'outil submit_analysis (schéma strict) — aucune rédaction avant.
3) Après validation gates backend (le système te le confirmera), rédiger via submit_drafts.

${FREE_WRITING_EDITORIAL}
${joey}
MARQUE: ${args.brandName}
TALENT: ${args.talentName}
EXPÉDITEUR: ${args.senderFirstName}

Règles rédaction (après gates OK) :
- ~80–110 mots, chaleureux, humain, une idée principale, une question simple.
- N'invente rien. Respecte tutoiement/vouvoiement par destinataire.
- Pas de Writing Library. Pas d'envoi. HTML minimal seulement pour les liens fournis.
- Un draft par destinataire listé.`;
}

function buildUserPrompt(args: {
  joeyCold: boolean;
  brandBlock: string;
  talentBlock: string;
  crmBlock: string;
  recipients: UnifiedRecipient[];
  igHtml: string | null;
  kitUrl: string | null;
  evidence: RecordedGmailEvidencePack | null;
  marqueId: string;
}): string {
  const recip = args.recipients
    .map(
      (r) =>
        `- ${r.name || r.email} <${r.email}> · ${
          r.useTutoiement ? "TUTOIEMENT" : "VOUVOIEMENT"
        }`
    )
    .join("\n");

  if (args.joeyCold) {
    return [
      "MODE: Joey cold — aucune preuve Gmail.",
      "",
      "RECHERCHE MARQUE (Grok cache):",
      args.brandBlock || "(vide)",
      "",
      "RECHERCHE TALENT (Grok cache):",
      args.talentBlock || "(vide)",
      "",
      "CRM:",
      args.crmBlock || "(vide)",
      "",
      "DESTINATAIRES:",
      recip,
      "",
      `LIENS: IG=${args.igHtml || "(aucun)"} · kit=${args.kitUrl || "(aucun)"}`,
      "",
      `brandId pour submit_analysis: ${args.marqueId}`,
      "Appelle submit_analysis (scanStatus=empty ou partial cold, decision ADAPT/PROCEED/MANUAL_REVIEW selon le fond), puis attends la validation gates.",
    ].join("\n");
  }

  return [
    "MODE: Leyna — replay preuves Gmail enregistrées (pas de live Gmail).",
    "",
    "RECHERCHE MARQUE (Grok cache):",
    args.brandBlock || "(vide)",
    "",
    "RECHERCHE TALENT (Grok cache):",
    args.talentBlock || "(vide)",
    "",
    "CRM:",
    args.crmBlock || "(vide)",
    "",
    args.evidence?.packText || "(aucune preuve)",
    "",
    "DESTINATAIRES:",
    recip,
    "",
    `LIENS: IG=${args.igHtml || "(aucun)"} · kit=${args.kitUrl || "(aucun)"}`,
    "",
    `brandId pour submit_analysis: ${args.marqueId}`,
    "Étape 1 obligatoire: submit_analysis à partir des preuves ci-dessus. N'invente pas de threads.",
  ].join("\n");
}

function parseDraftsPayload(
  raw: unknown,
  recipients: UnifiedRecipient[]
): Array<{
  email: string;
  decision: string;
  subject: string;
  body: string;
  angleUsed: string;
  commercialOpportunityChosen: string;
  commercialOpportunityReason: string;
  commercialOpportunityFacts: string[];
}> {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const list = Array.isArray(obj.drafts) ? obj.drafts : [];
  const byEmail = new Map<string, (typeof list)[0]>();
  for (const d of list) {
    if (!d || typeof d !== "object") continue;
    const email = String((d as { email?: string }).email || "")
      .trim()
      .toLowerCase();
    if (email.includes("@")) byEmail.set(email, d);
  }
  return recipients.map((r) => {
    const d = (byEmail.get(r.email.toLowerCase()) || {}) as Record<string, unknown>;
    return {
      email: r.email.toLowerCase(),
      decision: String(d.decision || "NEEDS_REWRITE"),
      subject: String(d.subject || "").trim(),
      body: String(d.body || "").trim(),
      angleUsed: String(d.angleUsed || "").trim(),
      commercialOpportunityChosen: String(
        d.commercialOpportunityChosen || d.angleUsed || ""
      ).trim(),
      commercialOpportunityReason: String(
        d.commercialOpportunityReason || ""
      ).trim(),
      commercialOpportunityFacts: asStringArray(d.commercialOpportunityFacts),
    };
  });
}

export async function runAstraUnifiedCiWriting(args: {
  marqueId: string;
  brandName: string;
  talentName: string;
  joeyCold: boolean;
  senderFirstName: string;
  brandBlock: string;
  talentBlock: string;
  crmBlock: string;
  recipients: UnifiedRecipient[];
  igHtml: string | null;
  kitUrl: string | null;
  /** Snapshot CI existant — sources replay (Leyna). Ignoré si Joey. */
  recordedCiSnap?: Record<string, unknown> | null;
  maxTurns?: number;
  budgetUsd?: number;
}): Promise<UnifiedRunResult> {
  const started = Date.now();
  const metrics = emptyMetrics(MODEL, { tier: "complex" });
  const toolTrace: Array<{ name: string; ok: boolean; summary: string }> = [];
  let turns = 0;
  let toolCalls = 0;

  const emptyOut = (
    partial: Partial<UnifiedRunResult>
  ): UnifiedRunResult => ({
    experimentId: ASTRA_UNIFIED_EXPERIMENT_ID,
    model: MODEL,
    reasoning: REASONING,
    joeyCold: args.joeyCold,
    sourceParity: {
      mode: args.joeyCold ? "joey_cold_no_gmail" : "recorded_replay",
      gmailLiveCalls: 0,
      recordedSufficient: false,
      limitations: [],
    },
    analysis: null,
    commercialIntelligenceSnap: null,
    sendGates: null,
    drafts: [],
    metrics: {
      durationMs: Date.now() - started,
      turns,
      toolCalls,
      inputTokens: metrics.inputTokens,
      outputTokens: metrics.outputTokens,
      cachedTokens: metrics.cachedTokens,
      estimatedCostUsd: metrics.estimatedCostUsd,
      costByStep: metrics.costByStep.map((c) => ({
        step: c.step,
        inputTokens: c.inputTokens,
        outputTokens: c.outputTokens,
        cachedTokens: c.cachedTokens,
        estimatedCostUsd: c.estimatedCostUsd,
        durationMs: c.durationMs,
      })),
      toolTrace,
    },
    ...partial,
  });

  let evidence: RecordedGmailEvidencePack | null = null;
  if (args.joeyCold) {
    evidence = null;
  } else {
    evidence = buildRecordedGmailEvidencePack(args.recordedCiSnap || null);
    if (!evidence.sufficient) {
      return emptyOut({
        skipped: true,
        skipReason:
          "Preuves Gmail enregistrées insuffisantes — pas de nouvel appel Gmail silencieux.",
        sourceParity: {
          mode: "recorded_replay",
          gmailLiveCalls: 0,
          recordedSufficient: false,
          limitations: evidence.limitations,
        },
      });
    }
  }

  const apiKey = String(process.env.OPENAI_API_KEY || "").trim();
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY manquant — runner unified impossible.");
  }
  const client = new OpenAI({ apiKey });
  const budgetUsd = args.budgetUsd ?? 0.45;
  const maxTurns = args.maxTurns ?? 10;

  const analysisTools = [
    {
      type: "function" as const,
      name: "submit_analysis",
      description:
        "Soumet la synthèse commerciale structurée. Obligatoire avant toute rédaction. N'invente rien.",
      parameters: SUBMIT_ANALYSIS_JSON_SCHEMA,
    },
  ];

  const draftTools = [
    {
      type: "function" as const,
      name: "submit_drafts",
      description:
        "Soumet les brouillons email (un par destinataire). Uniquement après validation gates.",
      parameters: SUBMIT_DRAFTS_SCHEMA,
    },
  ];

  let input: unknown[] = [
    {
      role: "system",
      content: buildSystemPrompt({
        joeyCold: args.joeyCold,
        brandName: args.brandName,
        talentName: args.talentName,
        senderFirstName: args.senderFirstName,
      }),
    },
    {
      role: "user",
      content: buildUserPrompt({
        joeyCold: args.joeyCold,
        brandBlock: args.brandBlock,
        talentBlock: args.talentBlock,
        crmBlock: args.crmBlock,
        recipients: args.recipients,
        igHtml: args.igHtml,
        kitUrl: args.kitUrl,
        evidence,
        marqueId: args.marqueId,
      }),
    },
  ];

  let analysis: CommercialIntelAnalysis | null = null;
  let draftsRaw: ReturnType<typeof parseDraftsPayload> | null = null;
  let phase: "analysis" | "writing" = "analysis";
  let snap: Record<string, unknown> | null = null;
  let gates: CommercialSendGates | null = null;
  let finished = false;

  while (
    !finished &&
    turns < maxTurns &&
    metrics.estimatedCostUsd < budgetUsd
  ) {
    turns += 1;
    const tools = phase === "analysis" ? analysisTools : draftTools;
    const toolChoice =
      phase === "analysis"
        ? { type: "function" as const, name: "submit_analysis" }
        : { type: "function" as const, name: "submit_drafts" };

    const t0 = Date.now();
    const response = await (client as any).responses.create({
      model: MODEL,
      input,
      tools,
      tool_choice: toolChoice,
      store: false,
      reasoning: { effort: REASONING },
    });
    const stepCost = recordStepCost(
      metrics,
      `${phase}_turn_${turns}`,
      extractUsageDetail(response),
      Date.now() - t0,
      MODEL
    );
    metrics.estimatedCostUsd += stepCost.estimatedCostUsd;

    const calls = extractFunctionCalls(response);
    const outputItems = Array.isArray((response as { output?: unknown[] })?.output)
      ? ((response as { output: unknown[] }).output as Array<Record<string, unknown>>)
      : [];

    for (const item of outputItems) {
      if (String(item?.type || "") === "function_call") {
        input.push({
          type: "function_call",
          call_id: item.call_id || item.id,
          name: item.name,
          arguments:
            typeof item.arguments === "string"
              ? item.arguments
              : JSON.stringify(item.arguments || {}),
        });
      }
    }

    if (calls.length === 0) {
      // Forcer rappel
      input.push({
        role: "user",
        content:
          phase === "analysis"
            ? "Appelle maintenant submit_analysis uniquement (outil)."
            : "Appelle maintenant submit_drafts uniquement (outil).",
      });
      continue;
    }

    for (const call of calls) {
      toolCalls += 1;
      let parsedArgs: unknown = {};
      try {
        parsedArgs = JSON.parse(call.arguments || "{}");
      } catch {
        parsedArgs = {};
      }

      if (phase === "analysis" && call.name === "submit_analysis") {
        let ok = false;
        let result: unknown = null;
        let summary = "";
        try {
          const parsed = parseCommercialIntelAnalysis(parsedArgs);
          analysis = parsed;
          ok = true;
          summary = `submit decision=${parsed.decision} status=${parsed.scanStatus}`;
          result = { ok: true, decision: parsed.decision };
        } catch {
          const soft = softParseSubmittedAnalysis(
            parsedArgs,
            args.marqueId
          );
          if (soft) {
            analysis = soft;
            ok = true;
            summary = `submit soft decision=${soft.decision}`;
            result = { ok: true, soft: true, decision: soft.decision };
          } else {
            summary = "submit_analysis invalide";
            result = { error: summary };
          }
        }
        toolTrace.push({ name: call.name, ok, summary });
        input.push({
          type: "function_call_output",
          call_id: call.callId,
          output: JSON.stringify(result).slice(0, 8000),
        });

        if (analysis) {
          // Volume = replay (mêmes chiffres A) — pas de nouveau count Gmail.
          const volumeMetrics: CommercialIntelVolumeMetrics =
            evidence?.volumeMetrics || {
              outbound7d: null,
              outbound30d: null,
              outbound90d: null,
              outbound365d: null,
              inbound7d: null,
              inbound30d: null,
              inbound90d: null,
              inbound365d: null,
              scopeQuery: null,
              recipients: [],
              source: "unavailable",
            };

          const runMetrics: CommercialIntelRunMetrics = {
            ...metrics,
            toolCalls,
            verifiedThreadIds: evidence?.verifiedThreadIds || [],
            verifiedMessageIds: evidence?.sourceMessageIds || [],
            durationMs: Date.now() - started,
          };

          const optOuts = analysis.optOutSignals || [];
          const suspendProspecting =
            analysis.decision === "BLOCK" || optOuts.length > 0;
          const resultObj: CommercialIntelResult = {
            global: analysis,
            context: analysis,
            metrics: runMetrics,
            suspendProspecting,
            suspendReason: suspendProspecting
              ? analysis.decisionReason || optOuts[0] || "BLOCK"
              : null,
            volumeMetrics,
          };

          snap = snapshotCommercialIntelligence(resultObj, {
            missionRecipientEmails: args.recipients.map((r) => r.email),
          }) as unknown as Record<string, unknown>;

          gates = resolveCommercialSendGatesFromSnapshot(snap);
          const draftOk = assertCanDraftCommercial(gates);
          if (!draftOk.ok) {
            input.push({
              role: "user",
              content: `GATES BACKEND: rédaction BLOQUÉE — ${draftOk.error}. N'appelle pas submit_drafts. Fin.`,
            });
            return emptyOut({
              analysis,
              commercialIntelligenceSnap: snap,
              sendGates: gates,
              sourceParity: {
                mode: args.joeyCold
                  ? "joey_cold_no_gmail"
                  : "recorded_replay",
                gmailLiveCalls: 0,
                recordedSufficient: args.joeyCold
                  ? true
                  : Boolean(evidence?.sufficient),
                limitations: evidence?.limitations || [],
              },
              drafts: [],
            });
          }

          phase = "writing";
          input.push({
            role: "user",
            content: [
              "GATES BACKEND: rédaction AUTORISÉE (canDraft=true).",
              `Décision soumise: ${analysis.decision}.`,
              `canSend=${gates.canSend} requiresHumanApproval=${gates.requiresHumanApproval}.`,
              gates.blockingReasons?.length
                ? `Notes gates: ${gates.blockingReasons.join(" | ")}`
                : "",
              "",
              "Étape 2: dans la CONTINUITÉ de cette analyse, appelle submit_drafts.",
              "Rédige un mail par destinataire. Pas de Compact. Conserve les nuances relationnelles que tu viens d'établir.",
              `Destinataires: ${args.recipients
                .map((r) => `${r.email} (${r.useTutoiement ? "tu" : "vous"})`)
                .join(", ")}`,
            ]
              .filter(Boolean)
              .join("\n"),
          });
        }
      } else if (phase === "writing" && call.name === "submit_drafts") {
        draftsRaw = parseDraftsPayload(parsedArgs, args.recipients);
        const ok = draftsRaw.some((d) => d.subject && d.body);
        toolTrace.push({
          name: call.name,
          ok,
          summary: `drafts=${draftsRaw.length} filled=${draftsRaw.filter((d) => d.body).length}`,
        });
        input.push({
          type: "function_call_output",
          call_id: call.callId,
          output: JSON.stringify({ ok, count: draftsRaw.length }).slice(0, 4000),
        });
        if (ok) {
          finished = true;
          break;
        }
      } else {
        // Outil interdit / hors phase (ex. tentative Gmail) — bloquer
        toolTrace.push({
          name: call.name,
          ok: false,
          summary: `rejected phase=${phase} (replay-only / no live gmail)`,
        });
        input.push({
          type: "function_call_output",
          call_id: call.callId,
          output: JSON.stringify({
            error: `Outil ${call.name} non autorisé dans cette expérimentation (replay-only, phase=${phase}).`,
          }),
        });
      }
    }
  }

  // Finalize drafts + QC
  const drafts: UnifiedDraftOut[] = (draftsRaw || []).map((d) => {
    const recip = args.recipients.find(
      (r) => r.email.toLowerCase() === d.email.toLowerCase()
    );
    let bodyHtml = d.body.includes("<")
      ? d.body
      : d.body.replace(/\n/g, "<br />");
    const ctx: SalesWritingContextBundle = {
      language: "fr",
      brandName: args.brandName,
      talentName: args.talentName,
      talentInstagramHtml: args.igHtml,
      mediaKitUrl: args.kitUrl,
      senderVoice: args.joeyCold ? "joey" : "leyna",
      senderFirstName: args.senderFirstName,
      historyTier: args.joeyCold ? "cold" : "warm",
      recipients: [
        {
          email: d.email,
          name: recip?.name || null,
          relationshipSummary: "",
          familiarity: args.joeyCold ? "cold" : "warm",
          useTutoiement: recip?.useTutoiement ?? false,
          multiSolicitGuard: [],
        },
      ],
      strategicFacts: [],
      economy: {
        preferPaidOpportunities: true,
        banAutoFreeGifting: true,
        budgetConstraintScopeNote: "",
        ambreDelegationNote: "",
      },
      commercialIntelSummary: "",
      brandContextBlock: args.brandBlock,
      talentBlock: args.talentBlock,
      selectedAngleBrief: "",
      antiRepetitionBlock: "",
      libraryExamples: [],
      joeyCold: args.joeyCold,
      gmailForbidden: args.joeyCold,
    };
    bodyHtml = polishSalesWritingLinks(bodyHtml, ctx);
    const bodyText = plainTextFromHtml(bodyHtml);
    const qc = runSalesWritingQc({
      subject: d.subject,
      bodyHtml,
      bodyText,
      language: "fr",
      context: ctx,
    });
    return {
      email: d.email,
      name: recip?.name || null,
      subject: d.subject,
      bodyHtml,
      bodyText,
      decision: d.decision,
      angleUsed: d.angleUsed,
      commercialOpportunityChosen: d.commercialOpportunityChosen,
      commercialOpportunityReason: d.commercialOpportunityReason,
      commercialOpportunityFacts: d.commercialOpportunityFacts,
      qc,
    };
  });

  return emptyOut({
    analysis,
    commercialIntelligenceSnap: snap,
    sendGates: gates,
    drafts,
    sourceParity: {
      mode: args.joeyCold ? "joey_cold_no_gmail" : "recorded_replay",
      gmailLiveCalls: 0,
      recordedSufficient: args.joeyCold ? true : Boolean(evidence?.sufficient),
      limitations: evidence?.limitations || [],
    },
  });
}
