/**
 * Commercial Intelligence Agent — router adaptatif + Responses API.
 *
 * Politique données Gmail / OpenAI :
 * - store: false TOUJOURS — ne pas conserver les réponses (et contenus Gmail)
 *   30 jours côté OpenAI via previous_response_id / dashboard logs.
 * - previous_response_id NON utilisé pour « économiser » : la doc OpenAI confirme
 *   que tous les tokens d'historique de la chaîne sont re-facturés en input.
 * - Prompt caching : préfixe system stable + début de user inchangé entre tours
 *   pour maximiser input_tokens_details.cached_tokens.
 */

import OpenAI from "openai";
import {
  buildCommercialIntelSystemPrompt,
  buildCommercialIntelUserPrompt,
  buildShortContextUserPrompt,
} from "./prompts";
import {
  emptyFailedAnalysis,
} from "./schema";
import {
  buildContextKey,
  GLOBAL_CONTEXT_KEY,
  latestExchangeFromAnalysis,
  lightGmailHasNewerExchange,
  persistAnalysisCache,
  readCacheRow,
  withMarqueAnalysisLock,
} from "./cache";
import {
  emptyMetrics,
  estimateCostUsd,
  extractUsageDetail,
  pushProgress,
  recordStepCost,
} from "./metrics";
import {
  budgetUsdForTier,
  getCommercialIntelComplexModel,
  getCommercialIntelModel,
  getCommercialIntelSimpleModel,
  maxToolCallsForTier,
  modelForTier,
} from "./models";
import {
  runCommercialIntelPreflight,
  type ComplexityTier,
  type PreflightDossier,
} from "./preflight";
import {
  buildCommercialIntelToolDefs,
  createToolCounters,
  executeCommercialIntelTool,
  seedCountersFromPreflight,
  type ToolCounters,
} from "./tools";
import { enforceAnalysisGuards } from "./sanitize";
import {
  SUBMIT_ONLY_TOOLS,
  softParseSubmittedAnalysis,
  buildPartialAnalysisFromCollectedEvidence,
} from "./finalize";
import type {
  CommercialIntelAnalysis,
  CommercialIntelMission,
  CommercialIntelProgress,
  CommercialIntelResult,
  CommercialIntelRunMetrics,
  CommercialIntelVolumeMetrics,
} from "./types";

export {
  getCommercialIntelModel,
  getCommercialIntelSimpleModel,
  getCommercialIntelComplexModel,
};

function envInt(name: string, fallback: number): number {
  const n = Number(process.env[name] || "");
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export {
  isCommercialIntelAgentEnabled,
  canRunCommercialIntelAgent,
  isCommercialIntelAllowlistedMission,
} from "./access";
import { isCommercialIntelAgentEnabled } from "./access";

function extractFunctionCalls(response: any): Array<{
  callId: string;
  name: string;
  arguments: string;
}> {
  const output = Array.isArray(response?.output) ? response.output : [];
  const functionCalls: Array<{
    callId: string;
    name: string;
    arguments: string;
  }> = [];
  for (const item of output) {
    if (String(item?.type || "") === "function_call") {
      functionCalls.push({
        callId: String(item.call_id || item.id || ""),
        name: String(item.name || ""),
        arguments:
          typeof item.arguments === "string"
            ? item.arguments
            : JSON.stringify(item.arguments || {}),
      });
    }
  }
  return functionCalls;
}

/**
 * Conserve le préfixe stable (system + user) intact pour le prompt caching.
 * Compacte les sorties outils anciennes ; garde les N derniers tours détaillés.
 */
function compactConversation(input: any[], keepRecentToolOutputs = 4): any[] {
  if (input.length <= 2 + keepRecentToolOutputs * 2) return input;
  const head = input.slice(0, 2);
  const rest = input.slice(2);
  const compacted: any[] = [];
  let toolOutputsSeen = 0;
  // Parcourt depuis la fin pour garder les sorties récentes intactes
  const marked = rest.map((item) => ({ ...item }));
  for (let i = marked.length - 1; i >= 0; i--) {
    const item = marked[i];
    if (item?.type === "function_call_output") {
      toolOutputsSeen += 1;
      if (toolOutputsSeen > keepRecentToolOutputs) {
        const raw = String(item.output || "");
        marked[i] = {
          ...item,
          output: JSON.stringify({
            compacted: true,
            preview: raw.slice(0, 400),
            note: "Sortie outil antérieure compactée (budget tokens).",
          }),
        };
      }
    }
  }
  compacted.push(...marked);
  return [...head, ...compacted];
}

function emptyAnalysisFromPreflight(
  dossier: PreflightDossier
): CommercialIntelAnalysis {
  return {
    brandId: dossier.brandId,
    analyzedAt: new Date().toISOString(),
    scanStatus: "empty",
    coverage: {
      searchesPerformed: 1,
      messagesListed: 0,
      messagesRead: 0,
      threadsRead: 0,
      periodStart: null,
      periodEnd: null,
      incomplete: false,
    },
    relationshipStatus: "Aucun historique Gmail trouvé pour cette marque",
    contacts: dossier.crmContacts.map((c) => ({
      name: c.name,
      email: c.email,
      role: c.role,
      proximity: null,
      notes: c.optOut ? "opt-out CRM" : null,
    })),
    preferredContact: null,
    confirmedPaidCollaborations: [],
    confirmedGiftingCollaborations: [],
    previousTalentPitches: [],
    inboundOpportunities: [],
    historicalBudgetConstraints: [],
    activeNegotiations: [],
    unansweredClientRequests: [],
    optOutSignals: dossier.crmContacts
      .filter((c) => c.optOut)
      .map((c) => `CRM opt-out: ${c.email || c.name}`),
    commercialPressure: "nulle",
    lastInboundAt: null,
    lastOutboundAt: null,
    talentPreviouslyPitched: false,
    recommendedAngle: "Prospection froide possible — aucun historique détecté.",
    writingInstructions: [
      "Aucun historique Gmail trouvé — traiter comme premier contact Glow Up.",
    ],
    decision: dossier.crmContacts.some((c) => c.optOut) ? "BLOCK" : "PROCEED",
    decisionReason: dossier.crmContacts.some((c) => c.optOut)
      ? "Opt-out CRM détecté sans historique Gmail."
      : "Aucun historique — prospection froide autorisée.",
    sourceMessageIds: [],
    sourceThreadIds: [],
    limitations: ["preflight_empty_no_llm"],
  };
}

async function runAgentLoop(args: {
  mode: "global" | "context";
  mission: CommercialIntelMission;
  model: string;
  tier: ComplexityTier;
  budgetUsd: number;
  maxToolCalls: number;
  globalSummary?: string | null;
  preflightText?: string | null;
  progress: CommercialIntelProgress[];
  metrics: CommercialIntelRunMetrics;
  counters: ToolCounters;
  onProgress?: CommercialIntelMission["onProgress"];
  skipCrmAndTalentTools?: boolean;
  shortContext?: boolean;
  /** Dossier preflight — pour finalisation forcée sans re-Gmail. */
  dossier?: PreflightDossier | null;
}): Promise<CommercialIntelAnalysis> {
  const timeoutMs = envInt("COMMERCIAL_INTEL_TIMEOUT_MS", 240_000);
  const started = Date.now();
  let spentUsd = 0;
  /** Réserve le dernier slot outil pour submit / finalize. */
  const investigateCap = Math.max(1, args.maxToolCalls - 1);

  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    return emptyFailedAnalysis(
      args.mission.marqueId,
      "OPENAI_API_KEY manquante — analyse commerciale impossible."
    );
  }

  const client = new OpenAI({ apiKey });
  const tools = buildCommercialIntelToolDefs({
    omitCrmTalent: Boolean(args.skipCrmAndTalentTools),
  });

  const system = buildCommercialIntelSystemPrompt();
  const user = args.shortContext
    ? buildShortContextUserPrompt({
        brandId: args.mission.marqueId,
        brandName: args.mission.brandName,
        talentId: args.mission.talentId,
        talentName: args.mission.talentName,
        recipientEmails: args.mission.recipientEmails,
        globalSummary: args.globalSummary || "",
        preflightText: args.preflightText,
      })
    : buildCommercialIntelUserPrompt({
        brandId: args.mission.marqueId,
        brandName: args.mission.brandName,
        talentId: args.mission.talentId,
        talentName: args.mission.talentName,
        recipientEmails: args.mission.recipientEmails,
        mode: args.mode,
        globalSummary: args.globalSummary,
        skipCrmAndTalentTools: args.skipCrmAndTalentTools,
        preflightText: args.preflightText,
        tier: args.tier,
        budgetUsd: args.budgetUsd,
      });

  // Préfixe stable : system puis user — ne jamais muter ces 2 messages
  let input: any[] = [
    { role: "system", content: system },
    { role: "user", content: user },
  ];

  let submitted: CommercialIntelAnalysis | null = null;
  let toolCalls = 0;
  let turn = 0;
  let budgetHit = false;

  const emit = async (
    step: CommercialIntelProgress["step"],
    label: string,
    detail?: string
  ) => {
    const p = pushProgress(args.progress, step, label, detail);
    if (args.onProgress) await args.onProgress(p);
  };

  await emit(
    args.mode === "global" ? "gmail_search" : "analysis",
    args.shortContext
      ? "Contextualisation talent (appel court)"
      : args.mode === "global"
        ? `Analyse globale (${args.tier} / ${args.model})`
        : `Analyse contextuelle (${args.tier} / ${args.model})`
  );

  while (toolCalls < investigateCap) {
    if (Date.now() - started > timeoutMs) {
      budgetHit = true;
      break;
    }
    if (spentUsd >= args.budgetUsd && args.budgetUsd > 0) {
      budgetHit = true;
      await emit(
        "analysis",
        "Plafond budget atteint — passage en finalisation",
        `$${spentUsd.toFixed(4)} / $${args.budgetUsd.toFixed(2)}`
      );
      break;
    }

    turn += 1;
    input = compactConversation(input, args.shortContext ? 3 : 5);

    const t0 = Date.now();
    // store:false — pas de rétention OpenAI 30j des contenus Gmail.
    // Pas de previous_response_id : re-facture l'historique ; on gère nous-mêmes
    // un préfixe stable pour le prompt caching.
    const response = await (client as any).responses.create({
      model: args.model,
      input,
      tools,
      store: false,
    });
    const usage = extractUsageDetail(response);
    const stepCost = recordStepCost(
      args.metrics,
      `${args.mode}_turn_${turn}`,
      usage,
      Date.now() - t0,
      args.model
    );
    spentUsd += stepCost.estimatedCostUsd;

    const functionCalls = extractFunctionCalls(response);
    if (functionCalls.length === 0) {
      const text =
        typeof response?.output_text === "string"
          ? response.output_text
          : "";
      if (text.trim().startsWith("{")) {
        const soft = softParseSubmittedAnalysis(
          (() => {
            try {
              return JSON.parse(text);
            } catch {
              return null;
            }
          })(),
          args.mission.marqueId
        );
        if (soft) {
          submitted = soft;
          break;
        }
      }
      // Pas de tool call = fin d'investigation → finalisation (pas FAILED silencieux)
      break;
    }

    const outputItems = Array.isArray(response?.output) ? response.output : [];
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

    for (const call of functionCalls) {
      // Dernier slot réservé : n'accepter que submit_analysis
      if (
        toolCalls >= investigateCap &&
        call.name !== "submit_analysis"
      ) {
        continue;
      }
      toolCalls += 1;
      args.metrics.toolCalls += 1;
      let parsedArgs: unknown = {};
      try {
        parsedArgs = JSON.parse(call.arguments || "{}");
      } catch {
        parsedArgs = {};
      }

      if (call.name === "search_gmail") {
        await emit(
          "gmail_search",
          "Recherche Gmail",
          String((parsedArgs as any)?.query || "")
        );
      } else if (call.name === "read_gmail_thread") {
        await emit(
          "thread_read",
          "Lecture conversation",
          String((parsedArgs as any)?.threadId || "")
        );
      } else if (call.name === "get_brand_contacts") {
        await emit("contacts", "Contacts CRM");
      } else if (call.name === "submit_analysis") {
        await emit("analysis", "Soumission synthèse");
      }

      const toolT0 = Date.now();
      const exec = await executeCommercialIntelTool(
        call.name,
        parsedArgs,
        args.counters
      );
      args.metrics.toolTrace.push({
        name: call.name,
        ok: exec.ok,
        ms: Date.now() - toolT0,
        summary: exec.summary,
      });

      if (call.name === "submit_analysis" && exec.ok) {
        submitted = exec.result as CommercialIntelAnalysis;
      }

      const outStr = JSON.stringify(exec.result);
      input.push({
        type: "function_call_output",
        call_id: call.callId,
        output: outStr.slice(0, 16_000),
      });

      if (submitted) break;
      if (toolCalls >= investigateCap) break;
      if (spentUsd >= args.budgetUsd && args.budgetUsd > 0) {
        budgetHit = true;
        break;
      }
    }

    syncMetricsFromCounters(args.metrics, args.counters);
    if (submitted || budgetHit) break;
  }

  // ——— Finalisation forcée (sans nouveau Gmail) si pas de submit ———
  if (!submitted) {
    await emit(
      "analysis",
      "Finalisation forcée — synthèse depuis faits déjà collectés",
      budgetHit ? "budget/timeout" : "pas de submit_analysis"
    );

    // 1) Un tour LLM dédié : uniquement submit_analysis (tool_choice forcé)
    try {
      turn += 1;
      input = compactConversation(input, 4);
      input.push({
        role: "user",
        content:
          "STOP investigation. Appele maintenant submit_analysis avec les faits déjà établis. scanStatus=partial, decision=MANUAL_REVIEW si couverture incomplète. N'invente rien. Ne relance aucun outil Gmail.",
      });
      const tFin = Date.now();
      const finResp = await (client as any).responses.create({
        model: args.model,
        input,
        tools: SUBMIT_ONLY_TOOLS,
        tool_choice: { type: "function", name: "submit_analysis" },
        store: false,
      });
      const finUsage = extractUsageDetail(finResp);
      spentUsd += recordStepCost(
        args.metrics,
        `${args.mode}_finalize_${turn}`,
        finUsage,
        Date.now() - tFin,
        args.model
      ).estimatedCostUsd;

      const finCalls = extractFunctionCalls(finResp);
      for (const call of finCalls) {
        if (call.name !== "submit_analysis") continue;
        toolCalls += 1;
        args.metrics.toolCalls += 1;
        let parsedArgs: unknown = {};
        try {
          parsedArgs = JSON.parse(call.arguments || "{}");
        } catch {
          parsedArgs = {};
        }
        const exec = await executeCommercialIntelTool(
          "submit_analysis",
          parsedArgs,
          args.counters
        );
        args.metrics.toolTrace.push({
          name: "submit_analysis",
          ok: exec.ok,
          ms: 0,
          summary: `forced_finalize: ${exec.summary}`,
        });
        if (exec.ok) {
          submitted = exec.result as CommercialIntelAnalysis;
          if (submitted.scanStatus === "ok") {
            submitted = {
              ...submitted,
              scanStatus: "partial",
              coverage: { ...submitted.coverage, incomplete: true },
              limitations: [
                ...submitted.limitations,
                "forced_finalize_submit — non présenté comme rapport final validé",
              ],
            };
          }
        }
      }
    } catch (e) {
      args.metrics.toolTrace.push({
        name: "submit_analysis",
        ok: false,
        ms: 0,
        summary: `forced_finalize_error: ${
          e instanceof Error ? e.message : String(e)
        }`,
      });
    }
  }

  if (!submitted) {
    // 2) Fallback déterministe depuis preflight / compteurs — jamais emptyFailed si preuves
    const hasEvidence =
      args.counters.uniqueThreadIdsRead.size > 0 ||
      Boolean(args.dossier?.threads?.length) ||
      Boolean(args.preflightText);
    const reason = budgetHit
      ? `Plafond budget/timeout (~$${spentUsd.toFixed(4)}) — finalisation déterministe partielle, revue humaine.`
      : toolCalls >= investigateCap
        ? `Limite d'investigation atteinte (${investigateCap} outils) sans submit — finalisation déterministe partielle.`
        : "Pas de submit_analysis agent — finalisation déterministe partielle depuis preuves déjà collectées.";

    if (hasEvidence) {
      const partial = buildPartialAnalysisFromCollectedEvidence({
        brandId: args.mission.marqueId,
        brandName: args.mission.brandName,
        talentName: args.mission.talentName,
        counters: args.counters,
        dossier: args.dossier || null,
        preflightText: args.preflightText,
        reason,
      });
      return enforceAnalysisGuards(partial, args.counters, {
        brandName: args.mission.brandName,
        intermediariesHint: args.dossier?.intermediariesHint || [],
        internalHandoffs: args.dossier?.internalHandoffs || [],
        verifiedStrategicOpportunities:
          args.dossier?.verifiedStrategicOpportunities || [],
        talentName: args.mission.talentName,
      });
    }

    return enforceAnalysisGuards(
      emptyFailedAnalysis(args.mission.marqueId, reason),
      args.counters,
      { brandName: args.mission.brandName }
    );
  }

  if (budgetHit && submitted.scanStatus === "ok") {
    submitted = {
      ...submitted,
      scanStatus: "partial",
      coverage: { ...submitted.coverage, incomplete: true },
      limitations: [
        ...submitted.limitations,
        "budget_pressure_during_run",
      ],
    };
  }

  return enforceAnalysisGuards(submitted, args.counters, {
    brandName: args.mission.brandName,
  });
}

function syncMetricsFromCounters(
  metrics: CommercialIntelRunMetrics,
  counters: ToolCounters
) {
  metrics.searches = counters.searches;
  metrics.messagesListed = counters.messagesListed;
  metrics.messagesRead = counters.messagesRead;
  metrics.threadsRead = counters.threadsRead;
  metrics.searchesCumulative = counters.searchesCumulative;
  metrics.countsCumulative = counters.countsCumulative;
  metrics.messagesListedCumulative = counters.messagesListedCumulative;
  metrics.messagesReadCumulative = counters.messagesReadCumulative;
  metrics.threadsReadCumulative = counters.threadsReadCumulative;
  metrics.verifiedThreadIds = Array.from(counters.uniqueThreadIdsRead);
  metrics.verifiedMessageIds = Array.from(counters.uniqueMessageIdsRead);
}

function summarizeGlobal(a: CommercialIntelAnalysis): string {
  return [
    `relation: ${a.relationshipStatus}`,
    `pression: ${a.commercialPressure}`,
    `decision: ${a.decision} — ${a.decisionReason}`,
    `scanStatus: ${a.scanStatus}`,
    `contacts: ${a.contacts
      .slice(0, 8)
      .map((c) => `${c.name}<${c.email || ""}>${c.role ? ` (${c.role})` : ""}`)
      .join("; ")}`,
    `preferred: ${
      a.preferredContact
        ? `${a.preferredContact.name}<${a.preferredContact.email || ""}>`
        : "—"
    }`,
    `paid: ${a.confirmedPaidCollaborations.slice(0, 5).join(" | ")}`,
    `gifting: ${a.confirmedGiftingCollaborations.slice(0, 5).join(" | ")}`,
    `budgets: ${a.historicalBudgetConstraints.slice(0, 5).join(" | ")}`,
    `pitches: ${a.previousTalentPitches.slice(0, 6).join(" | ")}`,
    `inbound: ${a.inboundOpportunities.slice(0, 4).join(" | ")}`,
    `optOut: ${a.optOutSignals.join(" | ")}`,
    `threadsLus: ${a.sourceThreadIds.slice(0, 10).join(",")}`,
    `limitations: ${a.limitations.join(" | ")}`,
  ].join("\n");
}

function seedFromDossier(counters: ToolCounters, dossier: PreflightDossier) {
  const threadIds = dossier.threads.map((t) => t.threadId);
  const messageIds = dossier.threads.flatMap((t) => t.messageIds || []);
  const listedIds = dossier.searchHits.map((h) => h.id).filter(Boolean);
  let countsDone = 1; // brand mention
  if (dossier.counts.inboundDomain != null) countsDone += 1;
  if (dossier.counts.outboundDomain != null) countsDone += 1;
  if (dossier.counts.outbound30d != null) countsDone += 8; // fenêtres 7/30/90/365 in+out
  countsDone += Math.min(5, dossier.recipientPressure?.length || 0) * 2;
  seedCountersFromPreflight(
    counters,
    threadIds,
    messageIds,
    listedIds,
    countsDone,
    dossier.threads.map((t) => ({
      threadId: t.threadId,
      payload: t.payload,
    }))
  );
  counters.uniqueSearchQueries.add("preflight:brand+domain");
  if (dossier.signals.talentPitchProbeDone) {
    counters.uniqueSearchQueries.add("preflight:talent_pitch_probe");
  }
  if (dossier.signals.inboundFullyRead) {
    counters.uniqueSearchQueries.add("preflight:inbound_full");
  }
  counters.searches = counters.uniqueSearchQueries.size;
}

/**
 * Point d'entrée principal — preflight → router empty/simple/complex → cache dual.
 */
export async function runCommercialIntelligenceAgent(
  mission: CommercialIntelMission
): Promise<CommercialIntelResult> {
  const started = Date.now();
  const progress: CommercialIntelProgress[] = [];
  const metrics = emptyMetrics(getCommercialIntelModel(), { progress });
  const counters = createToolCounters(
    envInt("COMMERCIAL_INTEL_MAX_MESSAGES_READ", 100),
    envInt("COMMERCIAL_INTEL_MAX_COUNTS", 4)
  );

  const emit = async (
    step: CommercialIntelProgress["step"],
    label: string,
    detail?: string
  ) => {
    const p = pushProgress(progress, step, label, detail);
    if (mission.onProgress) await mission.onProgress(p);
  };

  return withMarqueAnalysisLock(mission.marqueId, async () => {
    await emit("cache_check", "Vérification du cache");

    const contextKey = buildContextKey({
      talentId: mission.talentId,
      recipientEmails: mission.recipientEmails,
    });

    let globalCached = mission.force
      ? null
      : await readCacheRow({
          marqueId: mission.marqueId,
          contextKey: GLOBAL_CONTEXT_KEY,
        });

    if (globalCached) {
      const light = await lightGmailHasNewerExchange({
        brandName: mission.brandName,
        latestExchangeAt: globalCached.latestExchangeAt,
      });
      if (light.error) {
        globalCached = null;
        await emit(
          "cache_check",
          "Cache invalidé — vérif Gmail légère en échec",
          light.error
        );
      } else if (light.newer) {
        globalCached = null;
        await emit("cache_check", "Cache invalidé — échange plus récent détecté");
      } else {
        metrics.fromCacheGlobal = true;
        await emit("cache_check", "Cache global marque valide (48h)");
      }
    }

    let dossier: PreflightDossier | null = null;
    let tier: ComplexityTier = "complex";

    if (!globalCached) {
      await emit("preflight", "Preflight Gmail/CRM (backend, zéro LLM)");
      dossier = await runCommercialIntelPreflight({
        marqueId: mission.marqueId,
        brandName: mission.brandName,
        talentId: mission.talentId,
        talentName: mission.talentName,
        recipientEmails: mission.recipientEmails,
      });
      tier = dossier.tier;
      metrics.tier = tier;
      seedFromDossier(counters, dossier);
      await emit(
        "preflight",
        `Preflight terminé — tier=${tier}`,
        `threads=${dossier.signals.uniqueThreads} mention=${dossier.counts.brandMention}`
      );
    } else {
      metrics.tier = "cached";
    }

    let globalAnalysis: CommercialIntelAnalysis;

    if (globalCached) {
      globalAnalysis = globalCached.analysis;
    } else if (tier === "empty" && dossier && !dossier.error) {
      globalAnalysis = emptyAnalysisFromPreflight(dossier);
      await emit("analysis", "Historique vide — aucun appel LLM");
    } else {
      const resolvedTier: ComplexityTier =
        tier === "empty" ? "complex" : tier; // erreur preflight → complex
      const model = modelForTier(resolvedTier) || getCommercialIntelModel();
      metrics.model = model;
      metrics.tier = resolvedTier;
      globalAnalysis = await runAgentLoop({
        mode: "global",
        mission,
        model,
        tier: resolvedTier,
        budgetUsd: budgetUsdForTier(resolvedTier),
        maxToolCalls: maxToolCallsForTier(resolvedTier),
        preflightText: dossier?.compactText || null,
        progress,
        metrics,
        counters,
        onProgress: mission.onProgress,
        skipCrmAndTalentTools: Boolean(
          dossier && dossier.crmContacts.length > 0 && dossier.talent
        ),
        dossier,
      });
      if (
        globalAnalysis.scanStatus === "ok" ||
        globalAnalysis.scanStatus === "empty" ||
        globalAnalysis.scanStatus === "partial"
      ) {
        // Enrichit sources preflight si l'agent les omet
        if (dossier) {
          const preThreads = new Set(dossier.threads.map((t) => t.threadId));
          globalAnalysis = {
            ...globalAnalysis,
            sourceThreadIds: Array.from(
              new Set([
                ...globalAnalysis.sourceThreadIds,
                ...Array.from(preThreads),
              ])
            ),
          };
        }
        await persistAnalysisCache({
          marqueId: mission.marqueId,
          brandName: mission.brandName,
          talentName: mission.talentName,
          contextKey: GLOBAL_CONTEXT_KEY,
          scope: "global",
          analysis: globalAnalysis,
          latestExchangeAt: latestExchangeFromAnalysis(globalAnalysis),
        });
      }
    }

    // ——— Context : appel court (pas un 2e agent complet) ———
    let contextCached = mission.force
      ? null
      : await readCacheRow({
          marqueId: mission.marqueId,
          contextKey,
        });

    if (contextCached && metrics.fromCacheGlobal) {
      metrics.fromCacheContext = true;
      await emit("cache_check", "Cache contextuel talent×destinataires valide");
    } else {
      contextCached = null;
    }

    let contextAnalysis: CommercialIntelAnalysis;
    if (contextCached) {
      contextAnalysis = contextCached.analysis;
    } else if (
      globalAnalysis.scanStatus === "empty" &&
      metrics.tier === "empty"
    ) {
      // Reprend l'empty global, affine talent
      contextAnalysis = {
        ...globalAnalysis,
        talentPreviouslyPitched: false,
        recommendedAngle:
          "Premier contact — aucun historique marque ni pitch talent.",
        writingInstructions: [
          "Aucun historique Gmail — premier contact Glow Up / talent.",
        ],
      };
    } else {
      const ctxModel =
        metrics.tier === "simple"
          ? getCommercialIntelSimpleModel()
          : getCommercialIntelComplexModel();
      const ctxBudget =
        metrics.tier === "simple"
          ? Math.min(budgetUsdForTier("simple") * 0.5, 0.06)
          : Math.min(budgetUsdForTier("complex") * 0.35, 0.12);
      contextAnalysis = await runAgentLoop({
        mode: "context",
        mission,
        model: ctxModel,
        tier: (metrics.tier === "simple" ? "simple" : "complex") as ComplexityTier,
        budgetUsd: ctxBudget,
        maxToolCalls: metrics.tier === "simple" ? 6 : 10,
        globalSummary: summarizeGlobal(globalAnalysis),
        preflightText: dossier?.compactText?.slice(0, 7000) || null,
        progress,
        metrics,
        counters,
        onProgress: mission.onProgress,
        skipCrmAndTalentTools: true,
        shortContext: true,
        dossier,
      });
      if (
        contextAnalysis.scanStatus === "ok" ||
        contextAnalysis.scanStatus === "empty" ||
        contextAnalysis.scanStatus === "partial"
      ) {
        await persistAnalysisCache({
          marqueId: mission.marqueId,
          brandName: mission.brandName,
          talentName: mission.talentName,
          contextKey,
          scope: "context",
          analysis: contextAnalysis,
          latestExchangeAt: latestExchangeFromAnalysis(contextAnalysis),
        });
      }
    }

    // Opt-out CRM réels du dossier
    const crmOptOuts = (dossier?.crmContacts || [])
      .filter((c) => c.optOut)
      .map((c) => `CRM opt-out: ${c.email || c.name}`);

    const weakOptOutRe =
      /signal opt-out|optOutKeyword|keyword seul|non accessible|aucun extrait/i;
    const filterStrongOptOuts = (items: string[]) =>
      items
        .map((x) => String(x || "").trim())
        .filter(Boolean)
        .filter((x) => !weakOptOutRe.test(x));

    globalAnalysis = {
      ...globalAnalysis,
      optOutSignals: filterStrongOptOuts([
        ...globalAnalysis.optOutSignals,
        ...crmOptOuts,
      ]),
    };
    contextAnalysis = {
      ...contextAnalysis,
      optOutSignals: filterStrongOptOuts([
        ...contextAnalysis.optOutSignals,
        ...crmOptOuts,
      ]),
    };

    // Probe talent preflight : 0 hit + aucun pitch listé → false (absence établie)
    if (
      dossier?.signals.talentPitchProbeDone &&
      dossier.signals.talentPitchHitCount === 0 &&
      (contextAnalysis.previousTalentPitches || []).length === 0 &&
      contextAnalysis.talentPreviouslyPitched == null
    ) {
      contextAnalysis = {
        ...contextAnalysis,
        talentPreviouslyPitched: false,
      };
    }

    // BLOCK uniquement sur opt-out fort / marque — pas sur keyword preflight seul
    // ni sur un simple « CRM opt-out » contact (exclure ce contact, rédiger aux autres).
    const optOuts = [
      ...globalAnalysis.optOutSignals,
      ...contextAnalysis.optOutSignals,
    ];
    const isContactLevelCrmOptOut = (s: string) =>
      /^CRM opt-out:\s*/i.test(String(s || "").trim());
    const brandLevelOptOuts = optOuts.filter((s) => !isContactLevelCrmOptOut(s));
    const onlyContactCrmOptOuts =
      optOuts.length > 0 && brandLevelOptOuts.length === 0;
    const softScopeReasonRe =
      /pas de formulation|sans conclure à un opt-out|changement de p[eé]rim[eè]tre|plus en charge de l['’]?influence|restriction op[eé]rationnelle/i;
    const blockFromWeakSignal =
      weakOptOutRe.test(globalAnalysis.decisionReason || "") ||
      weakOptOutRe.test(contextAnalysis.decisionReason || "");
    const blockFromSoftCrmScope =
      softScopeReasonRe.test(globalAnalysis.decisionReason || "") ||
      softScopeReasonRe.test(contextAnalysis.decisionReason || "");

    if (
      (globalAnalysis.decision === "BLOCK" ||
        contextAnalysis.decision === "BLOCK") &&
      (optOuts.length === 0 || onlyContactCrmOptOuts || blockFromSoftCrmScope) &&
      (blockFromWeakSignal || onlyContactCrmOptOuts || blockFromSoftCrmScope)
    ) {
      const why = onlyContactCrmOptOuts
        ? "BLOCK invalidé — opt-out CRM contact isolé (ne pas bloquer toute la marque). "
        : blockFromSoftCrmScope
          ? "BLOCK invalidé — changement de périmètre / pas d’opt-out explicite. "
          : "BLOCK invalidé — signal opt-out non étayé par un extrait lu. ";
      globalAnalysis = {
        ...globalAnalysis,
        decision: "MANUAL_REVIEW",
        decisionReason: why + globalAnalysis.decisionReason,
      };
      contextAnalysis = {
        ...contextAnalysis,
        decision: "MANUAL_REVIEW",
        decisionReason: why + contextAnalysis.decisionReason,
      };
    }

    // Suspendre la prospection = BLOCK marque / opt-out fort — PAS un CRM opt-out contact.
    let suspendProspecting =
      globalAnalysis.decision === "BLOCK" ||
      contextAnalysis.decision === "BLOCK" ||
      brandLevelOptOuts.length > 0;
    let suspendReason: string | null = null;
    if (suspendProspecting) {
      suspendReason =
        contextAnalysis.decision === "BLOCK"
          ? contextAnalysis.decisionReason
          : globalAnalysis.decision === "BLOCK"
            ? globalAnalysis.decisionReason
            : brandLevelOptOuts[0] || "Opt-out / restriction commerciale";
      if (contextAnalysis.decision !== "BLOCK") {
        contextAnalysis = {
          ...contextAnalysis,
          decision: "BLOCK",
          decisionReason: suspendReason,
        };
      }
    } else if (onlyContactCrmOptOuts) {
      // Garder la trace pour ne plus écrire à Xavier, sans figer canDraft.
      suspendReason = null;
      if (
        contextAnalysis.decision !== "MANUAL_REVIEW" &&
        contextAnalysis.decision !== "ADAPT" &&
        contextAnalysis.decision !== "PROCEED"
      ) {
        contextAnalysis = {
          ...contextAnalysis,
          decision: "MANUAL_REVIEW",
          decisionReason:
            `Contact(s) CRM en opt-out — rédiger via un autre interlocuteur. ${contextAnalysis.decisionReason || ""}`.trim(),
        };
      }
    }

    if (
      globalAnalysis.scanStatus === "failed" ||
      contextAnalysis.scanStatus === "failed"
    ) {
      if (
        contextAnalysis.decision === "PROCEED" ||
        contextAnalysis.decision === "ADAPT"
      ) {
        contextAnalysis = {
          ...contextAnalysis,
          decision: "MANUAL_REVIEW",
          decisionReason:
            "Scan Gmail en échec — ne pas traiter comme prospection froide.",
          limitations: [
            ...contextAnalysis.limitations,
            "scan_failed_no_cold",
          ],
        };
      }
    }

    // Volumes : preflight complet, sinon micro-count même sur cache hit (évite « Non mesuré »)
    let volumeMetrics: CommercialIntelVolumeMetrics;
    if (dossier) {
      const { brandLineScopeNote } = await import("./strategic-facts");
      volumeMetrics = {
        outbound7d: dossier.counts.outbound7d,
        outbound30d: dossier.counts.outbound30d,
        outbound90d: dossier.counts.outbound90d,
        outbound365d: dossier.counts.outbound365d,
        inbound7d: dossier.counts.inbound7d,
        inbound30d: dossier.counts.inbound30d,
        inbound90d: dossier.counts.inbound90d,
        inbound365d: dossier.counts.inbound365d,
        scopeQuery: dossier.counts.scopeQuery,
        scopeNote: brandLineScopeNote(mission.brandName) || null,
        recipients: dossier.recipientPressure || [],
        lastRecipientInboundAt:
          dossier.recipientPressure
            ?.map((r) => r.lastInboundAt)
            .filter(Boolean)
            .sort()
            .at(-1) || null,
        source:
          dossier.counts.outbound30d != null ||
          dossier.counts.outbound7d != null
            ? ("gmail_backend_count" as const)
            : ("unavailable" as const),
      };
    } else {
      try {
        const { fetchBrandVolumeMetricsOnly } = await import("./preflight");
        volumeMetrics = await fetchBrandVolumeMetricsOnly({
          marqueId: mission.marqueId,
          brandName: mission.brandName,
          recipientEmails: mission.recipientEmails,
        });
      } catch {
        volumeMetrics = {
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
          lastRecipientInboundAt: null,
          source: "unavailable" as const,
        };
      }
    }

    const guardOpts = {
      brandName: mission.brandName,
      volumeMetrics,
      preflightBudgetKeyword: Boolean(dossier?.signals.hasBudgetKeyword),
      intermediariesHint: dossier?.intermediariesHint || [],
      internalHandoffs: dossier?.internalHandoffs || [],
      verifiedStrategicOpportunities:
        dossier?.verifiedStrategicOpportunities || [],
      talentName: mission.talentName,
      talentInstagram: dossier?.talent?.instagram || null,
    };

    // Re-applique les garde-fous (V5 chronologie + pression + preuves)
    globalAnalysis = enforceAnalysisGuards(
      globalAnalysis,
      counters,
      guardOpts
    );
    contextAnalysis = enforceAnalysisGuards(
      contextAnalysis,
      counters,
      guardOpts
    );

    // Si V5 a élevé la décision vers MANUAL_REVIEW pour sur-sollicitation,
    // ne pas suspendre automatiquement (≠ BLOCK) — revue humaine seulement.
    // Opt-out CRM contact isolé : déjà géré plus haut (pas de suspend marque).
    if (
      contextAnalysis.decision === "BLOCK" ||
      globalAnalysis.decision === "BLOCK" ||
      brandLevelOptOuts.length > 0
    ) {
      suspendProspecting = true;
      suspendReason =
        contextAnalysis.decision === "BLOCK"
          ? contextAnalysis.decisionReason
          : globalAnalysis.decision === "BLOCK"
            ? globalAnalysis.decisionReason
            : brandLevelOptOuts[0] || suspendReason;
    }

    await emit("synthesis_done", "Synthèse commerciale terminée");

    syncMetricsFromCounters(metrics, counters);
    metrics.durationMs = Date.now() - started;
    metrics.estimatedCostUsd = metrics.costByStep.reduce(
      (s, r) => s + r.estimatedCostUsd,
      0
    );
    // Recalcule aussi via totaux (cohérent si mix modèles)
    if (metrics.costByStep.length === 0) {
      metrics.estimatedCostUsd = estimateCostUsd({
        model: metrics.model,
        inputTokens: metrics.inputTokens,
        outputTokens: metrics.outputTokens,
        cachedTokens: metrics.cachedTokens,
      });
    }
    metrics.progress = progress;

    return {
      global: globalAnalysis,
      context: contextAnalysis,
      metrics,
      suspendProspecting,
      suspendReason,
      volumeMetrics,
    };
  });
}
