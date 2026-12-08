import type {
  CommercialIntelProgress,
  CommercialIntelRunMetrics,
  CommercialIntelStepCost,
} from "./types";

/** Tarifs standard USD / 1M tokens (OpenAI, déc. 2026 — short context). */
const MODEL_PRICES: Record<
  string,
  { input: number; cached: number; output: number }
> = {
  // GPT-6.2 (pricing officiel Standard)
  "gpt-6.2-astra": { input: 8.0, cached: 0.4, output: 40 },
  "gpt-6.2-sol": { input: 2.0, cached: 0.1, output: 10 },
  "gpt-5.2": { input: 1.75, cached: 0.175, output: 14 },
  "gpt-5.1": { input: 1.25, cached: 0.125, output: 10 },
  "gpt-5": { input: 1.25, cached: 0.125, output: 10 },
  "gpt-5-mini": { input: 0.25, cached: 0.025, output: 2 },
  "gpt-5-nano": { input: 0.05, cached: 0.005, output: 0.4 },
  "gpt-4.1": { input: 2.0, cached: 0.5, output: 8 },
  "gpt-4.1-mini": { input: 0.4, cached: 0.1, output: 1.6 },
  "gpt-4.1-nano": { input: 0.1, cached: 0.025, output: 0.4 },
  "gpt-4o": { input: 2.5, cached: 1.25, output: 10 },
  "gpt-4o-mini": { input: 0.15, cached: 0.075, output: 0.6 },
};

export function pricingForModel(model: string): {
  input: number;
  cached: number;
  output: number;
} {
  const key = String(model || "")
    .trim()
    .toLowerCase();
  if (MODEL_PRICES[key]) return MODEL_PRICES[key];
  const base = key.replace(/-\d{4}-\d{2}-\d{2}$/, "");
  if (MODEL_PRICES[base]) return MODEL_PRICES[base];
  return {
    input: Number(process.env.COMMERCIAL_INTEL_PRICE_INPUT_PER_M || "") || 1.75,
    cached:
      Number(process.env.COMMERCIAL_INTEL_PRICE_CACHED_PER_M || "") || 0.175,
    output:
      Number(process.env.COMMERCIAL_INTEL_PRICE_OUTPUT_PER_M || "") || 14,
  };
}

export function estimateCostUsd(args: {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens?: number;
}): number {
  const p = pricingForModel(args.model);
  const cached = Math.min(args.cachedTokens || 0, args.inputTokens);
  const uncachedIn = Math.max(0, args.inputTokens - cached);
  return (
    (uncachedIn / 1_000_000) * p.input +
    (cached / 1_000_000) * p.cached +
    (args.outputTokens / 1_000_000) * p.output
  );
}

export function emptyMetrics(
  model: string,
  extras?: Partial<CommercialIntelRunMetrics>
): CommercialIntelRunMetrics {
  return {
    model,
    tier: "unknown",
    durationMs: 0,
    toolCalls: 0,
    searches: 0,
    messagesListed: 0,
    messagesRead: 0,
    threadsRead: 0,
    searchesCumulative: 0,
    countsCumulative: 0,
    messagesListedCumulative: 0,
    messagesReadCumulative: 0,
    threadsReadCumulative: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: 0,
    costByStep: [],
    fromCacheGlobal: false,
    fromCacheContext: false,
    progress: [],
    toolTrace: [],
    verifiedThreadIds: [],
    verifiedMessageIds: [],
    ...extras,
  };
}

export function pushProgress(
  list: CommercialIntelProgress[],
  step: CommercialIntelProgress["step"],
  label: string,
  detail?: string | null
): CommercialIntelProgress {
  const p: CommercialIntelProgress = {
    step,
    label,
    at: new Date().toISOString(),
    detail: detail ?? null,
  };
  list.push(p);
  return p;
}

export function extractUsageDetail(response: any): {
  input: number;
  output: number;
  cached: number;
  reasoning: number;
} {
  const usage = response?.usage || {};
  const inputDetails =
    usage.input_tokens_details || usage.input_token_details || {};
  const outputDetails =
    usage.output_tokens_details || usage.output_token_details || {};
  return {
    input: Number(usage.input_tokens || usage.prompt_tokens || 0) || 0,
    output: Number(usage.output_tokens || usage.completion_tokens || 0) || 0,
    cached:
      Number(inputDetails.cached_tokens || usage.cached_tokens || 0) || 0,
    reasoning:
      Number(outputDetails.reasoning_tokens || usage.reasoning_tokens || 0) ||
      0,
  };
}

export function recordStepCost(
  metrics: CommercialIntelRunMetrics,
  step: string,
  usage: { input: number; output: number; cached: number; reasoning: number },
  durationMs: number,
  modelOverride?: string
): CommercialIntelStepCost {
  const model = modelOverride || metrics.model;
  const row: CommercialIntelStepCost = {
    step,
    inputTokens: usage.input,
    outputTokens: usage.output,
    cachedTokens: usage.cached,
    reasoningTokens: usage.reasoning,
    estimatedCostUsd: estimateCostUsd({
      model,
      inputTokens: usage.input,
      outputTokens: usage.output,
      cachedTokens: usage.cached,
    }),
    durationMs,
  };
  metrics.costByStep.push(row);
  metrics.inputTokens += usage.input;
  metrics.outputTokens += usage.output;
  metrics.cachedTokens += usage.cached;
  metrics.reasoningTokens += usage.reasoning;
  metrics.totalTokens = metrics.inputTokens + metrics.outputTokens;
  return row;
}
