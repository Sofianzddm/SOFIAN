/**
 * Génération multi-destinataires — couche AU-DESSUS du moteur single-draft.
 * Ne modifie pas engine.ts : 1 appel GPT-5.2 → N brouillons personnalisés.
 * QC + décisions par destinataire via quality.ts / scopes individuels.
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
  buildFreeWritingMultiSystemPrompt,
  type SalesWritingPromptProfile,
} from "./prompt";
import { buildCompactMultiSystemPrompt } from "./prompt-compact";
import { polishSalesWritingLinks } from "./link-polish";
import { formatQcFeedback, runSalesWritingQc } from "./quality";
import { resolveSwaTemplateVars } from "./recipient-drafts";
import { deriveBodyRepresentations, plainTextFromHtml } from "./schema";
import { runSalesWritingAgent } from "./engine";
import type {
  RecipientWritingScope,
  RunSalesWritingAgentArgs,
  SalesWritingContextBundle,
  SalesWritingDecision,
  SalesWritingDraftResult,
  SalesWritingRawLlmIoCapture,
  SalesWritingRunMetrics,
} from "./types";
import { SALES_WRITING_PROMPT_VERSION } from "./version";

const USER_PROMPT_MULTI =
  "Génère les brouillons multi-destinataires et réponds UNIQUEMENT en JSON valide (clé drafts).";
const USER_PROMPT_MULTI_COMPACT =
  "Génère les brouillons multi-destinataires. Un seul champ body par draft (pas bodyHtml/bodyText séparés). JSON valide uniquement (clé drafts).";
const USER_PROMPT_MULTI_FREE =
  "Génère les brouillons multi-destinataires. Un seul champ body par draft. JSON valide uniquement (clé drafts).";

export type RecipientDraftResult = {
  email: string;
  name?: string | null;
  decision: SalesWritingDecision;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  angleUsed: string;
  commercialOpportunityChosen?: string;
  commercialOpportunityReason?: string;
  commercialOpportunityFacts?: string[];
  language: "fr" | "en";
  qc: { passed: boolean; blocking: string[]; warnings: string[] };
  blockedReason?: string | null;
  noAngleReason?: string | null;
};

export type MultiDraftResult = {
  drafts: RecipientDraftResult[];
  /** Premier brouillon utilisable (compat chemin single). */
  primary: RecipientDraftResult | null;
  metrics: SalesWritingRunMetrics & {
    draftsCount: number;
    totalEstimatedCostUsd: number;
  };
  promptVersion: string;
  model: string;
  /** Admin only — capture brute 1er appel + rewrite. */
  rawLlmIo?: SalesWritingRawLlmIoCapture | null;
};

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

function contextForRecipient(
  ctx: SalesWritingContextBundle,
  recipient: RecipientWritingScope
): SalesWritingContextBundle {
  return { ...ctx, recipients: [recipient] };
}

export function buildMultiSystemPrompt(
  ctx: SalesWritingContextBundle,
  correctionFeedback?: string | null,
  profile: SalesWritingPromptProfile = "no_contradiction_with_examples"
): string {
  if (profile === "compact_context") {
    return buildCompactMultiSystemPrompt(ctx, correctionFeedback);
  }
  if (profile === "free_writing") {
    return buildFreeWritingMultiSystemPrompt(ctx, correctionFeedback);
  }
  const base = buildSalesWritingSystemPrompt(ctx, correctionFeedback, profile);
  const n = ctx.recipients.length;
  const list = ctx.recipients
    .map(
      (r, i) =>
        `${i + 1}. ${r.name || "?"} <${r.email}> · familiarity=${r.familiarity} · tutoiement=${r.useTutoiement}`
    )
    .join("\n");

  const extra =
    ctx.language === "en"
      ? `

MULTI-RECIPIENT MODE (mandatory):
You must produce exactly ${n} distinct personalized drafts — one per recipient below.
Shared brand/talent/strategy context is common. Familiarity, greeting, anchors and tone MUST be individualized.
Never attribute another person's familiarity to this recipient.
Never copy-paste the same body with only the first name changed when relationship differs.
Do NOT mix recipients in one email.

RECIPIENTS TO COVER:
${list}

Output JSON only:
{
  "drafts": [
    {
      "email": "exact recipient email",
      "decision": "DRAFT_READY|NEEDS_REWRITE|NO_RELEVANT_ANGLE|BLOCKED",
      "subject": "...",
      "bodyHtml": "...",
      "bodyText": "...",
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
One object per recipient email. Same order as the list.`
      : `

MODE MULTI-DESTINATAIRES (obligatoire) :
Tu dois produire exactement ${n} brouillons distincts et personnalisés — un par destinataire ci-dessous.
Le contexte marque/talent/stratégie est commun. Familiarité, salut, ancrage et ton DOIVENT être individualisés.
N’attribue jamais la familiarité d’une personne à une autre.
Ne te contente pas de changer le prénom si la relation diffère.
Ne mélange jamais plusieurs destinataires dans un même mail.
Arbitrage Head of Sales PAR destinataire (commercialOpportunityChosen / Reason / Facts).

DESTINATAIRES À COUVRIR :
${list}

Sortie JSON uniquement :
{
  "drafts": [
    {
      "email": "email exact du destinataire",
      "decision": "DRAFT_READY|NEEDS_REWRITE|NO_RELEVANT_ANGLE|BLOCKED",
      "subject": "...",
      "bodyHtml": "...",
      "bodyText": "...",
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
Un objet par email destinataire. Même ordre que la liste.`;

  return `${base}\n${extra}`;
}

type RawMultiDraft = {
  email: string;
  decision: SalesWritingDecision;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  angleUsed: string;
  commercialOpportunityChosen?: string;
  commercialOpportunityReason?: string;
  commercialOpportunityFacts?: string[];
  language: "fr" | "en";
  blockedReason?: string | null;
  noAngleReason?: string | null;
};

function parseMultiDrafts(raw: unknown, expectedEmails: string[]): RawMultiDraft[] {
  if (!raw || typeof raw !== "object") return [];
  const drafts = (raw as { drafts?: unknown }).drafts;
  if (!Array.isArray(drafts)) return [];
  const byEmail = new Map<string, RawMultiDraft>();
  for (const item of drafts) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const email = String(o.email || "").trim().toLowerCase();
    if (!email.includes("@")) continue;
    const decision = String(o.decision || "DRAFT_READY").trim() as SalesWritingDecision;
    const okDecision = [
      "DRAFT_READY",
      "NEEDS_REWRITE",
      "NO_RELEVANT_ANGLE",
      "BLOCKED",
    ].includes(decision);
    const singleBody = String(o.body || "").trim();
    let bodyHtml = String(o.bodyHtml || "").trim();
    let bodyText = String(o.bodyText || "").trim();
    if (singleBody && (!bodyHtml || !bodyText)) {
      const derived = deriveBodyRepresentations(singleBody);
      if (!bodyHtml) bodyHtml = derived.bodyHtml;
      if (!bodyText) bodyText = derived.bodyText;
    }
    if (!bodyText && bodyHtml) {
      bodyText = bodyHtml
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    }
    byEmail.set(email, {
      email,
      decision: okDecision ? decision : "NEEDS_REWRITE",
      subject: String(o.subject || "").trim(),
      bodyHtml,
      bodyText,
      angleUsed: String(o.angleUsed || "").trim(),
      commercialOpportunityChosen: String(
        o.commercialOpportunityChosen || o.angleUsed || ""
      ).trim(),
      commercialOpportunityReason: String(
        o.commercialOpportunityReason || ""
      ).trim(),
      commercialOpportunityFacts: Array.isArray(o.commercialOpportunityFacts)
        ? o.commercialOpportunityFacts.map((x) => String(x).trim()).filter(Boolean)
        : [],
      language: o.language === "en" ? "en" : "fr",
      blockedReason: o.blockedReason == null ? null : String(o.blockedReason),
      noAngleReason: o.noAngleReason == null ? null : String(o.noAngleReason),
    });
  }
  // Ordre attendu ; placeholders manquants → NEEDS_REWRITE vide
  return expectedEmails.map((email) => {
    const hit = byEmail.get(email);
    if (hit) return hit;
    return {
      email,
      decision: "NEEDS_REWRITE" as const,
      subject: "",
      bodyHtml: "",
      bodyText: "",
      angleUsed: "",
      commercialOpportunityChosen: "",
      commercialOpportunityReason: "",
      commercialOpportunityFacts: [],
      language: "fr" as const,
      blockedReason: null,
      noAngleReason: null,
    };
  });
}

async function callMultiLlm(args: {
  model: string;
  systemPrompt: string;
  userPrompt: string;
  reasoningEffort?: RunSalesWritingAgentArgs["reasoningEffort"];
}): Promise<{
  raw: unknown;
  rawText: string;
  usage: { inputTokens: number; outputTokens: number; cachedTokens: number };
}> {
  const apiKey = String(process.env.OPENAI_API_KEY || "").trim();
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY manquant — Sales Writing multi-draft impossible.");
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
    text: { format: { type: "json_object" } },
  };
  if (args.reasoningEffort) {
    payload.reasoning = { effort: args.reasoningEffort };
  }
  const response = await (client as any).responses.create(payload);
  const rawText = extractOutputText(response);
  let raw: unknown = null;
  try {
    raw = JSON.parse(rawText);
  } catch {
    const m = rawText.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        raw = JSON.parse(m[0]);
      } catch {
        raw = null;
      }
    }
  }
  if (!raw) {
    throw new Error(
      "Sales Writing multi-draft : réponse LLM non parseable (pas de fallback silencieux)."
    );
  }
  return { raw, rawText, usage: extractUsage(response) };
}

function finalizeRecipientDraft(
  raw: RawMultiDraft,
  recipient: RecipientWritingScope,
  ctx: SalesWritingContextBundle
): RecipientDraftResult {
  const scoped = contextForRecipient(ctx, recipient);
  let decision = raw.decision;
  // Résoudre les jetons AVANT QC — sinon {{ contact.company }} → PLACEHOLDER_LEAK
  // déclenche un rewrite LLM inutile (constaté BMW: 2 appels / 1 rewrite).
  const firstName =
    String(recipient.name || "")
      .trim()
      .split(/\s+/)[0] || "";
  const subjectResolved = resolveSwaTemplateVars(raw.subject, {
    company: ctx.brandName,
    firstname: firstName,
    ownerFirstname: ctx.senderFirstName,
  });
  const bodyResolved = resolveSwaTemplateVars(raw.bodyHtml, {
    company: ctx.brandName,
    firstname: firstName,
    ownerFirstname: ctx.senderFirstName,
  });
  const bodyHtml = polishSalesWritingLinks(bodyResolved, scoped);
  // bodyText toujours dérivé du HTML final (après polish liens), jamais du raw LLM
  const bodyText = plainTextFromHtml(bodyHtml);
  const qc = runSalesWritingQc({
    subject: subjectResolved,
    bodyHtml,
    bodyText,
    language: raw.language || ctx.language,
    context: scoped,
  });
  if (decision === "DRAFT_READY" && !qc.passed) {
    decision = "NEEDS_REWRITE";
  }
  return {
    email: recipient.email,
    name: recipient.name || null,
    decision,
    subject: subjectResolved,
    bodyHtml,
    bodyText,
    angleUsed: raw.angleUsed,
    commercialOpportunityChosen: raw.commercialOpportunityChosen || "",
    commercialOpportunityReason: raw.commercialOpportunityReason || "",
    commercialOpportunityFacts: raw.commercialOpportunityFacts || [],
    language: raw.language || ctx.language,
    qc: {
      passed: qc.passed && decision === "DRAFT_READY",
      blocking: qc.blocking,
      warnings: qc.warnings,
    },
    blockedReason: decision === "BLOCKED" ? raw.blockedReason || "blocked" : null,
    noAngleReason:
      decision === "NO_RELEVANT_ANGLE"
        ? raw.noAngleReason || "no_relevant_angle"
        : null,
  };
}

/**
 * 1 destinataire → délègue au moteur single (inchangé).
 * 2+ destinataires → 1 appel multi + QC par destinataire (+ 1 rewrite groupé max).
 */
export async function runSalesWritingMultiDraft(
  args: RunSalesWritingAgentArgs
): Promise<MultiDraftResult> {
  const access = resolveSalesWritingAccess({ adminTest: args.adminTest });
  if (!access.allowed) {
    throw new Error(
      `Sales Writing Agent désactivé (${access.reason}). Active SALES_WRITING_AGENT_ENABLED ou adminTest.`
    );
  }

  const ctx = args.context;
  if (ctx.recipients.length <= 1) {
    const single = await runSalesWritingAgent(args);
    const email = ctx.recipients[0]?.email || "unknown@recipient.local";
    const draft: RecipientDraftResult = {
      email,
      name: ctx.recipients[0]?.name || null,
      decision: single.decision,
      subject: single.subject,
      bodyHtml: single.bodyHtml,
      bodyText: single.bodyText,
      angleUsed: single.angleUsed,
      commercialOpportunityChosen: single.commercialOpportunityChosen,
      commercialOpportunityReason: single.commercialOpportunityReason,
      commercialOpportunityFacts: single.commercialOpportunityFacts,
      language: single.language,
      qc: single.qc,
      blockedReason: single.blockedReason,
      noAngleReason: single.noAngleReason,
    };
    // Propager raw I/O aussi en mono-destinataire (délégation engine)
    return {
      drafts: [draft],
      primary: draft,
      metrics: {
        ...single.metrics,
        draftsCount: 1,
        totalEstimatedCostUsd: single.metrics.estimatedCostUsd,
        overBudget:
          single.metrics.estimatedCostUsd > single.metrics.softBudgetUsd,
      },
      promptVersion: single.promptVersion,
      model: single.model,
      rawLlmIo: single.rawLlmIo || null,
    };
  }

  const tStart = Date.now();
  const model = getSalesWritingModel();
  let inputTokens = 0;
  let outputTokens = 0;
  let estimatedCostUsd = 0;
  let llmCalls = 0;
  let rewriteCount = 0;
  let feedback = args.correctionFeedback || null;
  let drafts: RecipientDraftResult[] = [];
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
      ? USER_PROMPT_MULTI_COMPACT
      : promptProfile === "free_writing"
        ? USER_PROMPT_MULTI_FREE
        : USER_PROMPT_MULTI;

  const rawLlmIo: SalesWritingRawLlmIoCapture | null = args.captureRawLlmIo
    ? { passes: [] }
    : null;

  const maxPasses = 2;
  for (let pass = 0; pass < maxPasses; pass++) {
    const useModel = pass === 0 ? model : getSalesWritingRewriteModel();
    const systemPrompt = buildMultiSystemPrompt(ctx, feedback, promptProfile);
    const { raw, rawText, usage } = await callMultiLlm({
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
        parsedJson: raw,
      });
    }
    llmCalls += 1;
    inputTokens += usage.inputTokens;
    outputTokens += usage.outputTokens;
    estimatedCostUsd += estimateCostUsd({
      model: useModel,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cachedTokens: usage.cachedTokens,
    });

    const expected = ctx.recipients.map((r) => r.email);
    const parsed = parseMultiDrafts(raw, expected);
    drafts = ctx.recipients.map((recipient, i) =>
      finalizeRecipientDraft(parsed[i] || parsed[0]!, recipient, ctx)
    );

    const needsRewrite = drafts.some(
      (d) =>
        (!d.qc.passed && d.decision !== "BLOCKED" && d.decision !== "NO_RELEVANT_ANGLE") ||
        d.decision === "NEEDS_REWRITE"
    );
    if (!needsRewrite || pass === 1) break;

    rewriteCount = 1;
    const parts = drafts
      .filter((d) => !d.qc.passed || d.decision === "NEEDS_REWRITE")
      .map((d) => {
        const r = ctx.recipients.find((x) => x.email === d.email)!;
        const qc = runSalesWritingQc({
          subject: d.subject,
          bodyHtml: d.bodyHtml,
          bodyText: d.bodyText,
          language: d.language,
          context: contextForRecipient(ctx, r),
        });
        return `<${d.email}>\n${formatQcFeedback(qc)}`;
      });
    feedback = parts.join("\n\n");
  }

  // Revalidation finale
  drafts = drafts.map((d) => {
    const r = ctx.recipients.find((x) => x.email === d.email);
    if (!r) return d;
    return finalizeRecipientDraft(
      {
        email: d.email,
        decision: d.decision,
        subject: d.subject,
        bodyHtml: d.bodyHtml,
        bodyText: d.bodyText,
        angleUsed: d.angleUsed,
        commercialOpportunityChosen: d.commercialOpportunityChosen,
        commercialOpportunityReason: d.commercialOpportunityReason,
        commercialOpportunityFacts: d.commercialOpportunityFacts,
        language: d.language,
        blockedReason: d.blockedReason,
        noAngleReason: d.noAngleReason,
      },
      r,
      ctx
    );
  });

  const softBudget = salesWritingSoftBudgetUsd();
  const overBudget = estimatedCostUsd > softBudget;
  const metrics = {
    model,
    durationMs: Date.now() - tStart,
    llmCalls,
    rewriteCount,
    inputTokens,
    outputTokens,
    estimatedCostUsd,
    softBudgetUsd: softBudget,
    overBudget,
    draftsCount: drafts.length,
    totalEstimatedCostUsd: estimatedCostUsd,
  };

  const primary =
    drafts.find((d) => d.decision === "DRAFT_READY" && d.qc.passed) ||
    drafts.find((d) => d.subject && d.bodyHtml) ||
    drafts[0] ||
    null;

  return {
    drafts,
    primary,
    metrics,
    promptVersion:
      promptProfile === "compact_context"
        ? `${SALES_WRITING_PROMPT_VERSION}+compact_context`
        : promptProfile === "free_writing"
          ? `${SALES_WRITING_PROMPT_VERSION}+free_writing`
          : SALES_WRITING_PROMPT_VERSION,
    model,
    rawLlmIo,
  };
}

/**
 * Régénération individuelle — réutilise le moteur single-draft intact.
 */
export async function regenerateOneRecipientDraft(args: {
  context: SalesWritingContextBundle;
  recipientEmail: string;
  adminTest?: boolean;
  correctionFeedback?: string | null;
  promptProfile?: SalesWritingPromptProfile;
  captureRawLlmIo?: boolean;
  reasoningEffort?: RunSalesWritingAgentArgs["reasoningEffort"];
}): Promise<{ draft: RecipientDraftResult; single: SalesWritingDraftResult }> {
  const email = String(args.recipientEmail || "").trim().toLowerCase();
  const recipient = args.context.recipients.find((r) => r.email === email);
  if (!recipient) {
    throw new Error(`Destinataire introuvable pour régénération: ${email}`);
  }
  const scoped = contextForRecipient(args.context, recipient);
  const single = await runSalesWritingAgent({
    context: scoped,
    adminTest: args.adminTest,
    correctionFeedback: args.correctionFeedback,
    promptProfile: args.promptProfile,
    captureRawLlmIo: args.captureRawLlmIo,
    reasoningEffort: args.reasoningEffort,
  });
  const draft: RecipientDraftResult = {
    email: recipient.email,
    name: recipient.name || null,
    decision: single.decision,
    subject: single.subject,
    bodyHtml: single.bodyHtml,
    bodyText: single.bodyText,
    angleUsed: single.angleUsed,
    commercialOpportunityChosen: single.commercialOpportunityChosen,
    commercialOpportunityReason: single.commercialOpportunityReason,
    commercialOpportunityFacts: single.commercialOpportunityFacts,
    language: single.language,
    qc: single.qc,
    blockedReason: single.blockedReason,
    noAngleReason: single.noAngleReason,
  };
  return { draft, single };
}
