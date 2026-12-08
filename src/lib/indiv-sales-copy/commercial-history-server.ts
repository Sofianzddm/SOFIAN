/**
 * Synthèse historique commercial — pipeline indiv (Leyna).
 *
 * 1) Scan factuel API Gmail (invalidation / opt-out) via getLeynaExchangeContext
 * 2) Synthèse prioritaire : ChatGPT **web** Contabo (OUTREACH_CHAT_VPS) — comme Casting Outreach
 * 3) Fallback : OpenAI API gpt-4o puis Grok
 */

import OpenAI from "openai";
import prisma from "@/lib/prisma";
import { getLeynaExchangeContext } from "@/lib/leyna-exchange-context";
import { xaiResponse } from "@/lib/xai";
import {
  appendEndMarkerInstruction,
  answerHasEndMarker,
  createEndMarker,
  stripEndMarker,
} from "@/lib/carto-chat-vps/end-marker";
import {
  cartoChatVpsAskAsync,
  cartoChatVpsReadLast,
  isOutreachChatVpsConfigured,
} from "@/lib/carto-chat-vps/vps-client";
import {
  INDIV_COMMERCIAL_HISTORY_TTL_MS,
  buildIndivCommercialHistoryPrompt,
  emptyIndivCommercialSynthesis,
  parseIndivCommercialHistorySynthesis,
  type IndivCommercialExchangeRef,
  type IndivCommercialHistoryResult,
  type IndivCommercialHistorySynthesis,
} from "@/lib/indiv-sales-copy/commercial-history";

const OPENAI_MODEL = "gpt-4o";

function maxLastExchangeAt(
  hits: Array<{ lastExchangeAt?: string | null }>
): Date | null {
  let max = 0;
  for (const h of hits) {
    if (!h.lastExchangeAt) continue;
    const t = new Date(h.lastExchangeAt).getTime();
    if (!Number.isNaN(t) && t > max) max = t;
  }
  return max > 0 ? new Date(max) : null;
}

function buildExchangeRefs(
  hits: Array<{
    email?: string;
    subject?: string | null;
    lastExchangeAt?: string | null;
    notes?: string;
    status?: string;
  }>
): IndivCommercialExchangeRef[] {
  return hits
    .slice(0, 12)
    .map((h): IndivCommercialExchangeRef | null => {
      const summary = String(h.notes || h.subject || h.status || "")
        .trim()
        .slice(0, 280);
      if (!summary && !h.subject) return null;
      return {
        date: h.lastExchangeAt
          ? new Date(h.lastExchangeAt).toLocaleDateString("fr-FR")
          : null,
        subject: h.subject ?? null,
        contact: null,
        email: h.email || null,
        summary: summary || String(h.subject || "échange"),
      };
    })
    .filter((x): x is IndivCommercialExchangeRef => Boolean(x));
}

function buildDossierFromScan(
  ctx: Awaited<ReturnType<typeof getLeynaExchangeContext>>
): string {
  const parts = (ctx.contacts || []).map((h, i) => {
    const when = h.lastExchangeAt
      ? new Date(h.lastExchangeAt).toLocaleDateString("fr-FR")
      : "?";
    return `${i + 1}. [${h.status}] ${h.email}${
      h.subject ? ` « ${h.subject} »` : ""
    } (${when})
Ton: ${h.tone || "—"}
Talents pitchés: ${(h.talentsPitched || []).join(", ") || "—"}
Talents refusés: ${(h.talentsRefused || []).join(", ") || "—"}
Alertes: ${(h.alerts || []).join(" | ") || "—"}
Notes:
${String(h.notes || "").slice(0, 1600)}`;
  });
  return [
    `Alertes agrégées: ${(ctx.alerts || []).join(" | ") || "aucune"}`,
    `Banner: ${ctx.bannerLabel || "—"}`,
    parts.join("\n\n———\n\n"),
  ]
    .join("\n\n")
    .slice(0, 24000);
}

function extractJsonObject(raw: string): unknown | null {
  const text = stripEndMarker(String(raw || "")).trim();
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] || text).trim();
  try {
    return JSON.parse(candidate);
  } catch {
    /* brace slice */
  }
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * ChatGPT web Contabo (kind=outreach) — même infra que Casting Outreach.
 */
async function synthesizeWithChatGptWeb(args: {
  brandName: string;
  talentName: string;
  pollTimeoutMs: number;
}): Promise<IndivCommercialHistorySynthesis | null> {
  if (!isOutreachChatVpsConfigured()) return null;

  const basePrompt = buildIndivCommercialHistoryPrompt({
    brandName: args.brandName,
    talentName: args.talentName,
    mode: "chatgpt-web",
  });
  const endMarker = createEndMarker();
  const { prompt } = appendEndMarkerInstruction(basePrompt, endMarker);

  try {
    const started = await cartoChatVpsAskAsync({
      kind: "outreach",
      prompt,
      endMarker,
      timeoutMs: Math.max(args.pollTimeoutMs, 180_000),
      // Un cran au-dessus d’Instant : raisonnement + recherches Gmail
      effortLevel: 3,
    });
    const marker = started.endMarker || endMarker;
    const deadline = Date.now() + args.pollTimeoutMs;
    let lastAnswer = "";

    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 8_000));
      try {
        const read = await cartoChatVpsReadLast({
          kind: "outreach",
          endMarker: marker,
          timeoutMs: 25_000,
        });
        lastAnswer = String(read.answer || "");
        if (
          lastAnswer.length > 200 &&
          answerHasEndMarker(lastAnswer, marker)
        ) {
          const parsed = extractJsonObject(lastAnswer);
          if (parsed) {
            return parseIndivCommercialHistorySynthesis(parsed);
          }
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (!/timeout|injoignable|abort|fetch failed/i.test(msg)) {
          console.warn("[indiv-commercial-history] VPS read soft:", msg);
        }
      }
    }

    // Dernière tentative même sans marker certifié
    if (lastAnswer.length > 200) {
      const parsed = extractJsonObject(lastAnswer);
      if (parsed) return parseIndivCommercialHistorySynthesis(parsed);
    }
    console.warn(
      "[indiv-commercial-history] ChatGPT web timeout sans JSON exploitable"
    );
    return null;
  } catch (e) {
    console.warn(
      "[indiv-commercial-history] ChatGPT web soft-fail:",
      e instanceof Error ? e.message : e
    );
    return null;
  }
}

async function synthesizeWithOpenAiApi(
  prompt: string
): Promise<IndivCommercialHistorySynthesis | null> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) return null;
  try {
    const openai = new OpenAI({ apiKey });
    const safe = prompt.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
    const completion = await openai.chat.completions.create({
      model: OPENAI_MODEL,
      temperature: 0.2,
      max_tokens: 2200,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "Tu es directeur commercial senior Glow Up. JSON strict uniquement. N’invente aucun fait. Distingue faits et hypothèses.",
        },
        { role: "user", content: safe },
      ],
    });
    const raw = completion.choices[0]?.message?.content || "";
    return parseIndivCommercialHistorySynthesis(JSON.parse(raw));
  } catch (e) {
    console.warn(
      "[indiv-commercial-history] OpenAI API soft-fail:",
      e instanceof Error ? e.message : e
    );
    return null;
  }
}

async function synthesizeWithGrok(
  prompt: string
): Promise<IndivCommercialHistorySynthesis | null> {
  try {
    const text = await xaiResponse(prompt, {
      model: "grok-4.20-0309-non-reasoning",
      timeoutMs: 90_000,
    });
    const raw = String(text || "").trim();
    const jsonSlice =
      raw.includes("{") && raw.includes("}")
        ? raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)
        : raw;
    return parseIndivCommercialHistorySynthesis(JSON.parse(jsonSlice));
  } catch (e) {
    console.warn(
      "[indiv-commercial-history] Grok soft-fail:",
      e instanceof Error ? e.message : e
    );
    return null;
  }
}

function cacheNeedsRefresh(row: { analyzedAt: Date }): boolean {
  return Date.now() - row.analyzedAt.getTime() > INDIV_COMMERCIAL_HISTORY_TTL_MS;
}

function invalidatedByNewerExchange(
  cachedLatest: Date | null,
  scanLatest: Date | null
): boolean {
  if (!scanLatest) return false;
  if (!cachedLatest) return true;
  return scanLatest.getTime() > cachedLatest.getTime() + 60_000;
}

/**
 * Joey : ne pas appeler.
 * Leyna : scan factuel + synthèse ChatGPT **web** (Contabo outreach).
 */
export async function getOrRefreshIndivCommercialHistory(args: {
  marqueId: string | null | undefined;
  brandName: string;
  talentName: string;
  recipientEmails?: string[];
  agencyName?: string | null;
  force?: boolean;
  preloadedCtx?: Awaited<ReturnType<typeof getLeynaExchangeContext>> | null;
  /** Poll ChatGPT web (défaut 8 min job ; passer ~90s depuis generate-email). */
  vpsPollTimeoutMs?: number;
  /** Si false, saute Contabo et part en fallback API (ex. timeout court). */
  preferChatGptWeb?: boolean;
}): Promise<IndivCommercialHistoryResult> {
  const marqueId = String(args.marqueId || "").trim();
  const brandName = String(args.brandName || "").trim() || "la marque";
  const talentName = String(args.talentName || "").trim() || "le talent";
  const preferWeb = args.preferChatGptWeb !== false;
  const vpsPollTimeoutMs = Math.max(
    45_000,
    Number(args.vpsPollTimeoutMs) || 480_000
  );

  const ctx =
    args.preloadedCtx ||
    (await getLeynaExchangeContext({
      recipientEmails: args.recipientEmails || [],
      brandName,
      agencyName: args.agencyName || null,
      talentNames: [talentName],
      skipOpsSynthesis: true,
    }));

  const scanLatest = maxLastExchangeAt(ctx.contacts || []);
  const exchangeRefs = buildExchangeRefs(ctx.contacts || []);

  if (marqueId && !args.force) {
    const row = await prisma.marqueCommercialHistoryCache.findUnique({
      where: { marqueId_contextKey: { marqueId, contextKey: "global" } },
    });
    if (
      row &&
      !cacheNeedsRefresh(row) &&
      !invalidatedByNewerExchange(row.latestExchangeAt, scanLatest)
    ) {
      return {
        synthesis: parseIndivCommercialHistorySynthesis(row.synthesis),
        analyzedAt: row.analyzedAt.toISOString(),
        latestExchangeAt: row.latestExchangeAt?.toISOString() || null,
        exchangeRefs: Array.isArray(row.exchangeRefs)
          ? (row.exchangeRefs as IndivCommercialExchangeRef[])
          : exchangeRefs,
        scanStatus:
          (row.scanStatus as IndivCommercialHistoryResult["scanStatus"]) ||
          "empty",
        fromCache: true,
        source: row.source || "chatgpt-web",
      };
    }
  }

  if (ctx.scanStatus === "failed" && !preferWeb) {
    const synthesis = emptyIndivCommercialSynthesis({
      noHistory: false,
      scanFailed: true,
      relationStatus: "Historique Gmail non vérifié (échec technique)",
      prospectNow: null,
      conclusion:
        "L’historique commercial n’a pas pu être vérifié — ne pas inventer de relation ; cold prudent.",
    });
    const result: IndivCommercialHistoryResult = {
      synthesis,
      analyzedAt: new Date().toISOString(),
      latestExchangeAt: null,
      exchangeRefs: [],
      scanStatus: "failed",
      fromCache: false,
      source: "scan-failed",
    };
    if (marqueId) await persistCache(marqueId, brandName, talentName, result);
    return result;
  }

  // 1) ChatGPT web Contabo (prioritaire)
  let synthesis: IndivCommercialHistorySynthesis | null = null;
  let source = "fallback";

  if (preferWeb) {
    synthesis = await synthesizeWithChatGptWeb({
      brandName,
      talentName,
      pollTimeoutMs: vpsPollTimeoutMs,
    });
    if (synthesis) source = "chatgpt-web";
  }

  // 2) Fallbacks API (dossier factuel)
  if (!synthesis) {
    const dossier = buildDossierFromScan(ctx);
    const apiPrompt = buildIndivCommercialHistoryPrompt({
      brandName,
      talentName,
      dossier,
      hasExchange: Boolean(ctx.hasExchange),
      scanStatus: ctx.scanStatus,
      mode: "api",
    });
    const viaApi = await synthesizeWithOpenAiApi(apiPrompt);
    if (viaApi) {
      synthesis = viaApi;
      source = "openai-api";
    } else {
      const viaGrok = await synthesizeWithGrok(apiPrompt);
      if (viaGrok) {
        synthesis = viaGrok;
        source = "grok";
      }
    }
  }

  if (!synthesis) {
    if (!ctx.hasExchange && ctx.scanStatus === "empty") {
      synthesis = emptyIndivCommercialSynthesis({
        noHistory: true,
        conclusion: "Aucun historique commercial identifié",
        relationStatus: "Aucun historique commercial identifié",
      });
      source = "empty-scan";
    } else {
      synthesis = emptyIndivCommercialSynthesis({
        noHistory: !ctx.hasExchange,
        scanFailed: ctx.scanStatus === "failed",
        relationStatus: ctx.hasExchange
          ? "Historique trouvé — synthèse auto partielle"
          : "Aucun historique commercial identifié",
        conclusion: ctx.hasExchange
          ? "Historique présent mais synthèse IA indisponible — exploiter uniquement les alertes / refus factuels, sans inventer."
          : "Aucun historique commercial identifié",
        facts: (ctx.alerts || []).slice(0, 8),
        mustAvoid: (ctx.contacts || [])
          .flatMap((c) =>
            (c.talentsRefused || []).map((t) => `Ne pas reproposer ${t}`)
          )
          .slice(0, 8),
        keyExchanges: exchangeRefs.slice(0, 5),
      });
      source = "fallback";
    }
  }

  const alertBlob = `${(ctx.alerts || []).join(" ")} ${synthesis.mustAvoid.join(" ")}`.toLowerCase();
  if (
    /ne (plus|pas) (nous |me )?contact|opt[- ]?out|désinscri|stop (mail|email)|ne plus écrire/i.test(
      alertBlob
    )
  ) {
    synthesis.suspendProspecting = true;
    synthesis.suspendReason =
      synthesis.suspendReason ||
      "Signal opt-out / demande de ne plus être contacté détecté dans l’historique.";
    synthesis.prospectNow = false;
    if (!synthesis.mustAvoid.some((m) => /opt|contact/i.test(m))) {
      synthesis.mustAvoid = [
        "Ne pas relancer — demande de ne plus être contacté",
        ...synthesis.mustAvoid,
      ].slice(0, 10);
    }
  }

  const result: IndivCommercialHistoryResult = {
    synthesis,
    analyzedAt: new Date().toISOString(),
    latestExchangeAt: scanLatest?.toISOString() || null,
    exchangeRefs: synthesis.keyExchanges?.length
      ? synthesis.keyExchanges
      : exchangeRefs,
    scanStatus:
      synthesis.scanFailed
        ? "failed"
        : synthesis.noHistory
          ? "none"
          : ctx.hasExchange || source === "chatgpt-web"
            ? "ok"
            : "empty",
    fromCache: false,
    source,
  };
  if (marqueId) await persistCache(marqueId, brandName, talentName, result);
  return result;
}

async function persistCache(
  marqueId: string,
  brandName: string,
  talentName: string,
  result: IndivCommercialHistoryResult
) {
  try {
    await prisma.marqueCommercialHistoryCache.upsert({
      where: { marqueId_contextKey: { marqueId, contextKey: "global" } },
      create: {
        marqueId,
        brandName,
        talentName,
        analyzedAt: new Date(result.analyzedAt),
        latestExchangeAt: result.latestExchangeAt
          ? new Date(result.latestExchangeAt)
          : null,
        exchangeRefs: result.exchangeRefs,
        synthesis: result.synthesis,
        scanStatus: result.scanStatus,
        source: result.source,
      },
      update: {
        brandName,
        talentName,
        analyzedAt: new Date(result.analyzedAt),
        latestExchangeAt: result.latestExchangeAt
          ? new Date(result.latestExchangeAt)
          : null,
        exchangeRefs: result.exchangeRefs,
        synthesis: result.synthesis,
        scanStatus: result.scanStatus,
        source: result.source,
      },
    });
  } catch (e) {
    console.warn(
      "[indiv-commercial-history] persist soft-fail:",
      e instanceof Error ? e.message : e
    );
  }
}
