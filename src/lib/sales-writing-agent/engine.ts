/**
 * Moteur Sales Writing Agent — 1 appel LLM (+ 1 réécriture max si QC bloquant).
 * Aucun scan Gmail. Aucun fallback silencieux vers Grok.
 */

import OpenAI from "openai";
import { estimateCostUsd } from "@/lib/commercial-intelligence-agent/metrics";
import { resolveSalesWritingAccess } from "./access";
import {
  getSalesWritingModel,
  getSalesWritingRewriteModel,
  salesWritingSoftBudgetUsd,
} from "./models";
import {
  buildSalesWritingSystemPrompt,
  type SalesWritingPromptProfile,
} from "./prompt";
import { polishSalesWritingLinks } from "./link-polish";
import {
  formatQcFeedback,
  runSalesWritingQc,
} from "./quality";
import { resolveSwaTemplateVars } from "./recipient-drafts";
import {
  parseSalesWritingLlmOutput,
  plainTextFromHtml,
  type SalesWritingLlmOutput,
} from "./schema";
import type {
  RunSalesWritingAgentArgs,
  SalesWritingDraftResult,
  SalesWritingRawLlmIoCapture,
  SalesWritingRunMetrics,
} from "./types";
import { SALES_WRITING_PROMPT_VERSION } from "./version";

const USER_PROMPT_SINGLE =
  "Rédige le mail commercial et réponds UNIQUEMENT en JSON valide selon le schéma demandé.";
const USER_PROMPT_SINGLE_COMPACT =
  "Rédige le mail commercial. Un seul champ body (pas bodyHtml/bodyText séparés). JSON valide uniquement selon le schéma demandé.";

function extractOutputText(response: unknown): string {
  const r = response as {
    output_text?: string;
    output?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }>;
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

function extractUsage(response: unknown): {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
} {
  const u = (response as { usage?: Record<string, number> })?.usage || {};
  return {
    inputTokens: Number(u.input_tokens || u.prompt_tokens || 0) || 0,
    outputTokens: Number(u.output_tokens || u.completion_tokens || 0) || 0,
    cachedTokens:
      Number(
        (u as { input_tokens_details?: { cached_tokens?: number } })
          .input_tokens_details?.cached_tokens ||
          u.cached_tokens ||
          0
      ) || 0,
  };
}

async function callWritingLlm(args: {
  model: string;
  systemPrompt: string;
  userPrompt: string;
  reasoningEffort?: RunSalesWritingAgentArgs["reasoningEffort"];
}): Promise<{
  parsed: SalesWritingLlmOutput | null;
  rawText: string;
  parsedJson: unknown;
  usage: { inputTokens: number; outputTokens: number; cachedTokens: number };
}> {
  const apiKey = String(process.env.OPENAI_API_KEY || "").trim();
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY manquant — Sales Writing Agent impossible.");
  }
  const client = new OpenAI({ apiKey });
  const payload: Record<string, unknown> = {
    model: args.model,
    store: false,
    input: [
      {
        role: "system",
        content: [{ type: "input_text", text: args.systemPrompt }],
      },
      {
        role: "user",
        content: [
          {
            type: "input_text",
            text: args.userPrompt,
          },
        ],
      },
    ],
    text: {
      format: {
        type: "json_object",
      },
    },
  };
  if (args.reasoningEffort) {
    payload.reasoning = { effort: args.reasoningEffort };
  }
  const response = await (client as any).responses.create(payload);
  const rawText = extractOutputText(response);
  let parsed: SalesWritingLlmOutput | null = null;
  let parsedJson: unknown = null;
  try {
    const json = JSON.parse(rawText);
    parsedJson = json;
    parsed = parseSalesWritingLlmOutput(json);
  } catch {
    // tentative extraction objet JSON
    const m = rawText.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        const json = JSON.parse(m[0]);
        parsedJson = json;
        parsed = parseSalesWritingLlmOutput(json);
      } catch {
        parsed = null;
      }
    }
  }
  return { parsed, rawText, parsedJson, usage: extractUsage(response) };
}

function emptyMetrics(model: string): SalesWritingRunMetrics {
  return {
    model,
    durationMs: 0,
    llmCalls: 0,
    rewriteCount: 0,
    inputTokens: 0,
    outputTokens: 0,
    estimatedCostUsd: 0,
    softBudgetUsd: salesWritingSoftBudgetUsd(),
    overBudget: false,
  };
}

function toResult(args: {
  parsed: SalesWritingLlmOutput;
  qc: ReturnType<typeof runSalesWritingQc>;
  metrics: SalesWritingRunMetrics;
  rewriteCount: number;
  comparisonOnly?: boolean;
  promptProfile?: SalesWritingPromptProfile;
  rawLlmIo?: SalesWritingRawLlmIoCapture | null;
}): SalesWritingDraftResult {
  const { parsed, qc, metrics, rewriteCount } = args;
  let decision = parsed.decision;
  // QC technique bloquant → jamais DRAFT_READY
  if (decision === "DRAFT_READY" && !qc.passed) {
    decision = "NEEDS_REWRITE";
  }
  // Distinguer BLOCKED vs NO_RELEVANT_ANGLE (ne pas fusionner)
  return {
    decision,
    subject: parsed.subject,
    bodyHtml: parsed.bodyHtml,
    bodyText: parsed.bodyText,
    language: parsed.language,
    angleUsed: parsed.angleUsed,
    commercialOpportunityChosen: parsed.commercialOpportunityChosen || "",
    commercialOpportunityReason: parsed.commercialOpportunityReason || "",
    commercialOpportunityFacts: parsed.commercialOpportunityFacts || [],
    rewriteCount,
    qc: {
      passed: qc.passed && decision === "DRAFT_READY",
      blocking: qc.blocking,
      warnings: qc.warnings,
    },
    blockedReason: decision === "BLOCKED" ? parsed.blockedReason || "blocked" : null,
    noAngleReason:
      decision === "NO_RELEVANT_ANGLE"
        ? parsed.noAngleReason || "no_relevant_angle"
        : null,
    metrics,
    promptVersion:
      args.promptProfile === "compact_context"
        ? `${SALES_WRITING_PROMPT_VERSION}+compact_context`
        : args.promptProfile === "free_writing"
          ? `${SALES_WRITING_PROMPT_VERSION}+free_writing`
          : SALES_WRITING_PROMPT_VERSION,
    model: metrics.model,
    isComparisonOnly: Boolean(args.comparisonOnly),
    rawLlmIo: args.rawLlmIo || null,
  };
}

/**
 * Point d'entrée principal.
 * @throws si accès refusé ou OPENAI manquant — pas de fallback silencieux.
 */
export async function runSalesWritingAgent(
  args: RunSalesWritingAgentArgs
): Promise<SalesWritingDraftResult> {
  const access = resolveSalesWritingAccess({ adminTest: args.adminTest });
  if (!access.allowed) {
    throw new Error(
      `Sales Writing Agent désactivé (${access.reason}). Active SALES_WRITING_AGENT_ENABLED ou adminTest.`
    );
  }

  const tStart = Date.now();
  const model = getSalesWritingModel();
  const metrics = emptyMetrics(model);
  const ctx = args.context;

  // Soft block commercial depuis le contexte (decision CI) → BLOCKED distinct
  if (
    /BLOCK|SUSPEND|OPT[_ ]?OUT/i.test(ctx.commercialIntelSummary) &&
    /SUSPEND:|blocking:/i.test(ctx.commercialIntelSummary)
  ) {
    // On laisse le LLM décider aussi, mais on prépare le path BLOCKED si CI suspend
  }

  let feedback = args.correctionFeedback || null;
  let rewriteCount = 0;
  let lastParsed: SalesWritingLlmOutput | null = null;
  let lastQc = runSalesWritingQc({
    subject: "",
    bodyHtml: "",
    bodyText: "",
    language: ctx.language,
    context: ctx,
  });
  // Défaut = variante C ; free_writing / compact_context = expérimentaux (jamais défaut prod)
  const promptProfile: SalesWritingPromptProfile =
    args.promptProfile === "baseline"
      ? "baseline"
      : args.promptProfile === "no_contradiction"
        ? "no_contradiction"
        : args.promptProfile === "free_writing"
          ? "free_writing"
          : args.promptProfile === "compact_context"
            ? "compact_context"
            : "no_contradiction_with_examples";

  const userPrompt =
    promptProfile === "compact_context"
      ? USER_PROMPT_SINGLE_COMPACT
      : USER_PROMPT_SINGLE;

  const rawLlmIo: SalesWritingRawLlmIoCapture | null = args.captureRawLlmIo
    ? { passes: [] }
    : null;

  const maxPasses = 2; // 1 draft + 1 rewrite max
  for (let pass = 0; pass < maxPasses; pass++) {
    const useModel =
      pass === 0 ? model : getSalesWritingRewriteModel();
    metrics.model = useModel;
    const systemPrompt = buildSalesWritingSystemPrompt(
      ctx,
      feedback,
      promptProfile
    );
    const { parsed, rawText, parsedJson, usage } = await callWritingLlm({
      model: useModel,
      systemPrompt,
      userPrompt,
      reasoningEffort: args.reasoningEffort,
    });
    if (rawLlmIo) {
      rawLlmIo.passes.push({
        pass,
        model: useModel,
        systemPrompt,
        userPrompt,
        rawResponseText: rawText,
        parsedJson,
      });
    }
    metrics.llmCalls += 1;
    metrics.inputTokens += usage.inputTokens;
    metrics.outputTokens += usage.outputTokens;
    metrics.estimatedCostUsd += estimateCostUsd({
      model: useModel,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cachedTokens: usage.cachedTokens,
    });

    if (!parsed) {
      throw new Error(
        "Sales Writing Agent : réponse LLM non parseable (pas de fallback silencieux)."
      );
    }
    // Filet liens IG/kit avant QC (même assemblage que generate-email)
    parsed.bodyHtml = polishSalesWritingLinks(parsed.bodyHtml, ctx);
    // Jetons résolus AVANT QC (évite rewrite pour {{ contact.company }})
    const r0 = ctx.recipients[0];
    const firstName =
      String(r0?.name || "")
        .trim()
        .split(/\s+/)[0] || "";
    const tplVars = {
      company: ctx.brandName,
      firstname: firstName,
      ownerFirstname: ctx.senderFirstName,
    };
    parsed.subject = resolveSwaTemplateVars(parsed.subject, tplVars);
    parsed.bodyHtml = resolveSwaTemplateVars(parsed.bodyHtml, tplVars);
    // bodyText toujours dérivé du HTML final (après polish + tokens)
    parsed.bodyText = plainTextFromHtml(parsed.bodyHtml);
    lastParsed = parsed;

    if (parsed.decision === "BLOCKED" || parsed.decision === "NO_RELEVANT_ANGLE") {
      break;
    }

    lastQc = runSalesWritingQc({
      subject: parsed.subject,
      bodyHtml: parsed.bodyHtml,
      bodyText: parsed.bodyText,
      language: parsed.language || ctx.language,
      context: ctx,
    });

    if (lastQc.passed && parsed.decision === "DRAFT_READY") {
      break;
    }

    // Réécriture max 1 fois si QC bloquant ou NEEDS_REWRITE
    if (pass === 0 && (!lastQc.passed || parsed.decision === "NEEDS_REWRITE")) {
      rewriteCount = 1;
      metrics.rewriteCount = 1;
      feedback = formatQcFeedback(lastQc);
      if (parsed.selfQcNotes?.length) {
        feedback += `\nSelf-QC: ${parsed.selfQcNotes.join("; ")}`;
      }
      continue;
    }
    break;
  }

  metrics.durationMs = Date.now() - tStart;
  metrics.overBudget = metrics.estimatedCostUsd > metrics.softBudgetUsd;

  if (!lastParsed) {
    throw new Error("Sales Writing Agent : aucun brouillon produit.");
  }

  lastParsed.bodyHtml = polishSalesWritingLinks(lastParsed.bodyHtml, ctx);
  lastParsed.bodyText = plainTextFromHtml(lastParsed.bodyHtml);

  // Revalider après éventuelle réécriture + polish liens
  lastQc = runSalesWritingQc({
    subject: lastParsed.subject,
    bodyHtml: lastParsed.bodyHtml,
    bodyText: lastParsed.bodyText,
    language: lastParsed.language || ctx.language,
    context: ctx,
  });

  const result = toResult({
    parsed: lastParsed,
    qc: lastQc,
    metrics,
    rewriteCount,
    comparisonOnly: args.comparisonOnly,
    promptProfile,
    rawLlmIo,
  });

  // Réécriture qui échoue au QC → jamais prêt à envoyer
  if (!lastQc.passed && result.decision === "DRAFT_READY") {
    result.decision = "NEEDS_REWRITE";
    result.qc.passed = false;
  }

  return result;
}
