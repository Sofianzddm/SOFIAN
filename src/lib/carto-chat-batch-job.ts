/**
 * Batch carto ChatGPT Contabo — pool ~5, save brouillon DB, triage humaine.
 */
import { prisma } from "@/lib/prisma";
import {
  appBaseUrl,
  internalJobHeaders,
} from "@/lib/internal-job-auth";
import {
  buildCartoChatResearchPrompt,
  type CartoChatMarket,
} from "@/lib/carto-chat-vps/chat-prompt";
import {
  buildUserChatPrompt,
  runChatPaste,
  runChatReadScreen,
} from "@/lib/carto-chat-vps/discover";
import {
  cartoChatVpsAskAsync,
  cartoChatVpsCancel,
  cartoChatVpsHealth,
  cartoChatVpsReadLast,
  type CartoChatVpsHealth,
} from "@/lib/carto-chat-vps/vps-client";
import {
  answerHasEndMarker,
  stripEndMarker,
} from "@/lib/carto-chat-vps/end-marker";
import { commitCartoAiPipeline } from "@/lib/carto-ai/run-pipeline";
import type { CartoAiContactCandidate } from "@/lib/carto-ai/types";
import {
  awaitingSourceKindForMission,
  countEmailableByMarketForMarque,
  countEmailableByMarketForMarques,
  emailableCountForTalentMarket,
  needsEnrichissementContacts,
  type AwaitingSourceKind,
} from "@/lib/resolve-awaiting-enrichissement";
import { isBelgianPays } from "@/lib/pays";

/** Parallélisme cible = slots carto Contabo (défaut 5). */
export const CARTO_CHAT_BATCH_PARALLEL = Math.max(
  1,
  Math.min(8, Number(process.env.CARTO_CHAT_BATCH_PARALLEL || 5) || 5)
);

/** Préfixe durable — ne doit JAMAIS être clear par le tick Contabo OK. */
export const CARTO_CHAT_BATCH_OPS_PAUSE_PREFIX = "PAUSE_OPS:";

export function isCartoChatBatchOpsPause(
  error: string | null | undefined
): boolean {
  return Boolean(
    error &&
      (/^PAUSE_OPS:/i.test(error) ||
        /batch en pause|chat coincé|pause manuelle/i.test(error))
  );
}

/** Cap import file enrichissement (analyses Chat). */
export const CARTO_CHAT_BATCH_AWAITING_CAP = 200;

/** Évite N ticks parallèles. TTL : un lock mort (requête abort) ne bloque pas forever. */
const batchTickInFlight = new Map<string, number>();
const BATCH_TICK_LOCK_TTL_MS = 45_000;

/** Cache /health : Contabo est lent (10–25s) — ne pas le marteler. */
let cartoHealthCache: { at: number; value: CartoChatVpsHealth } | null = null;
const HEALTH_CACHE_FRESH_MS = 3_000;
const HEALTH_CACHE_STALE_MS = 45_000;

async function getCartoHealthForBatch(): Promise<CartoChatVpsHealth> {
  const now = Date.now();
  if (
    cartoHealthCache &&
    now - cartoHealthCache.at < HEALTH_CACHE_FRESH_MS &&
    cartoHealthCache.value.ok
  ) {
    return cartoHealthCache.value;
  }
  try {
    const health = await cartoChatVpsHealth({
      kind: "carto",
      timeoutMs: 28_000,
    });
    if (health.ok) {
      cartoHealthCache = { at: now, value: health };
      return health;
    }
    // Timeout / 5xx : garder un health OK récent plutôt que pause fake
    if (
      cartoHealthCache?.value.ok &&
      now - cartoHealthCache.at < HEALTH_CACHE_STALE_MS
    ) {
      console.warn(
        "[carto-chat-batch] health KO, reuse cache",
        health.error || "fail"
      );
      return cartoHealthCache.value;
    }
    return health;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (
      cartoHealthCache?.value.ok &&
      now - cartoHealthCache.at < HEALTH_CACHE_STALE_MS
    ) {
      console.warn("[carto-chat-batch] health throw, reuse cache:", msg);
      return cartoHealthCache.value;
    }
    return { ok: false, error: msg };
  }
}

/** pipeline indiv → projet outreach → gift. */
function sourcePriority(kind: AwaitingSourceKind): number {
  if (kind === "pipeline") return 0;
  if (kind === "projet") return 1;
  return 2;
}

export type CartoChatBatchMarket = "FR" | "BENELUX";

export type CartoChatBatchSeedItem = {
  company: string;
  market?: CartoChatBatchMarket;
  domain?: string | null;
  language?: "fr" | "en";
  marqueId?: string | null;
};

function normMarket(raw: string | null | undefined): CartoChatBatchMarket {
  const m = String(raw || "FR").trim().toUpperCase();
  if (m === "BENELUX" || m === "BE" || m === "BELGIQUE" || m === "BELGIUM") {
    return "BENELUX";
  }
  return "FR";
}

/**
 * Marchés encore à enrichir pour une fiche (missions awaiting + seuil emails).
 * Talent belge → BE ; sinon → FR. Les deux si les deux manquent.
 */
export async function resolveMarketsNeededForMarque(
  marqueId: string
): Promise<CartoChatBatchMarket[]> {
  const id = String(marqueId || "").trim();
  if (!id) return [];

  const [awaiting, counts] = await Promise.all([
    prisma.contactMission.findMany({
      where: {
        marqueId: id,
        awaitingContactsCompletion: true,
        status: { not: "CANCELLED" },
      },
      select: { talent: { select: { pays: true } } },
      take: 200,
    }),
    countEmailableByMarketForMarque(id),
  ]);

  const markets = new Set<CartoChatBatchMarket>();
  if (awaiting.length === 0) {
    // Pas en file : si FR ou BE est sous le seuil, proposer le marché manquant.
    if (needsEnrichissementContacts(counts.fr)) markets.add("FR");
    if (needsEnrichissementContacts(counts.be)) markets.add("BENELUX");
    return [...markets];
  }

  for (const m of awaiting) {
    const belgian = isBelgianPays(m.talent?.pays);
    const n = emailableCountForTalentMarket(counts, m.talent?.pays);
    if (needsEnrichissementContacts(n)) {
      markets.add(belgian ? "BENELUX" : "FR");
    }
  }
  return [...markets];
}

/**
 * Seeds depuis la file /enrichissement (1 item Chat par marché manquant).
 * Priorité : pipeline indiv → projet outreach → gift. Cap 200 analyses.
 */
export async function buildSeedsFromAwaitingEnrichissement(): Promise<
  CartoChatBatchSeedItem[]
> {
  const awaiting = await prisma.contactMission.findMany({
    where: {
      awaitingContactsCompletion: true,
      status: { not: "CANCELLED" },
      marqueId: { not: null },
    },
    select: {
      marqueId: true,
      targetBrand: true,
      campaignId: true,
      strategyReason: true,
      updatedAt: true,
      talent: { select: { pays: true } },
      marque: { select: { id: true, nom: true } },
      campaign: {
        select: {
          events: {
            where: { type: "CREATED" as const },
            select: { type: true },
            take: 1,
          },
        },
      },
    },
    orderBy: { updatedAt: "desc" },
    take: 2000,
  });

  const marqueIds = [
    ...new Set(
      awaiting.map((a) => String(a.marqueId || "").trim()).filter(Boolean)
    ),
  ];
  const countsMap = await countEmailableByMarketForMarques(marqueIds);

  type Agg = {
    company: string;
    marqueId: string;
    market: CartoChatBatchMarket;
    priority: number;
    updatedAt: number;
  };
  /** clé = marqueId::market */
  const byKey = new Map<string, Agg>();

  for (const row of awaiting) {
    const mid = String(row.marqueId || "").trim();
    if (!mid) continue;
    const company = String(row.marque?.nom || row.targetBrand || "").trim();
    if (!company) continue;
    const counts = countsMap.get(mid) || { fr: 0, be: 0 };
    const belgian = isBelgianPays(row.talent?.pays);
    const n = emailableCountForTalentMarket(counts, row.talent?.pays);
    if (!needsEnrichissementContacts(n)) continue;

    const kind = awaitingSourceKindForMission({
      campaignId: row.campaignId,
      strategyReason: row.strategyReason,
      campaignHasCreatedEvent: (row.campaign?.events?.length || 0) > 0,
    });
    const market: CartoChatBatchMarket = belgian ? "BENELUX" : "FR";
    const priority = sourcePriority(kind);
    const updatedAt = row.updatedAt?.getTime() || 0;
    const key = `${mid}::${market}`;
    const prev = byKey.get(key);
    if (
      !prev ||
      priority < prev.priority ||
      (priority === prev.priority && updatedAt > prev.updatedAt)
    ) {
      byKey.set(key, {
        company,
        marqueId: mid,
        market,
        priority,
        updatedAt,
      });
    }
  }

  const ranked = [...byKey.values()].sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
    return a.company.localeCompare(b.company, "fr");
  });

  return ranked.slice(0, CARTO_CHAT_BATCH_AWAITING_CAP).map((r) => ({
    company: r.company,
    market: r.market,
    marqueId: r.marqueId,
  }));
}

/** Parse lignes « Marque » ou « Marque | FR » / « Marque | BE ». */
export function parseBatchListText(
  text: string,
  defaultMarket: CartoChatBatchMarket = "FR"
): CartoChatBatchSeedItem[] {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const out: CartoChatBatchSeedItem[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    const parts = line.split("|").map((p) => p.trim());
    const company = parts[0] || "";
    if (!company) continue;
    const market =
      parts.length >= 2 && parts[1]
        ? normMarket(parts[1])
        : defaultMarket;
    const key = `${company.toLowerCase()}::${market}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ company, market });
  }
  return out;
}

export async function createCartoChatBatchJob(opts: {
  userId: string;
  items: CartoChatBatchSeedItem[];
  defaultMarket?: CartoChatBatchMarket;
  /** Si true et marqueId connu / trouvé : market = marchés manquants enrichissement. */
  autoDetectMarket?: boolean;
}): Promise<{ jobId: string; totalItems: number }> {
  const defaultMarket = normMarket(opts.defaultMarket);
  let seeds = opts.items
    .map((it) => ({
      company: String(it.company || "").trim(),
      market: it.market ? normMarket(it.market) : defaultMarket,
      domain: it.domain?.trim() || null,
      language: (it.language === "en" ? "en" : "fr") as "fr" | "en",
      marqueId: it.marqueId?.trim() || null,
    }))
    .filter((it) => it.company.length > 0);

  if (seeds.length === 0) {
    throw new Error("Aucune marque dans la liste");
  }
  if (seeds.length > 200) {
    throw new Error("Maximum 200 marques par batch");
  }

  if (opts.autoDetectMarket) {
    const expanded: typeof seeds = [];
    for (const seed of seeds) {
      let marqueId = seed.marqueId;
      if (!marqueId) {
        const hit = await prisma.marque.findFirst({
          where: { nom: { equals: seed.company, mode: "insensitive" } },
          select: { id: true },
        });
        marqueId = hit?.id || null;
      }
      if (!marqueId) {
        expanded.push({ ...seed, marqueId: null });
        continue;
      }
      const markets = await resolveMarketsNeededForMarque(marqueId);
      if (markets.length === 0) {
        // Fiche déjà OK → skip
        continue;
      }
      for (const market of markets) {
        expanded.push({ ...seed, marqueId, market });
      }
    }
    seeds = expanded;
    if (seeds.length === 0) {
      throw new Error(
        "Aucune marque à enrichir (FR/BE déjà au seuil, ou introuvables)"
      );
    }
  }

  const job = await prisma.cartoChatBatchJob.create({
    data: {
      userId: opts.userId,
      status: "pending",
      defaultMarket,
      totalItems: seeds.length,
      items: {
        create: seeds.map((s, i) => ({
          company: s.company,
          domain: s.domain,
          market: s.market,
          language: s.language,
          marqueId: s.marqueId,
          sortOrder: i,
          status: "pending",
        })),
      },
    },
    select: { id: true, totalItems: true },
  });

  return { jobId: job.id, totalItems: job.totalItems };
}

async function refreshJobCounters(jobId: string) {
  const [awaitingTriage, completedChat, failed, running] = await Promise.all([
    prisma.cartoChatBatchItem.count({
      where: { jobId, status: "awaiting_triage" },
    }),
    prisma.cartoChatBatchItem.count({
      where: { jobId, status: { in: ["awaiting_triage", "committed"] } },
    }),
    prisma.cartoChatBatchItem.count({
      where: { jobId, status: "failed" },
    }),
    prisma.cartoChatBatchItem.findMany({
      where: { jobId, status: "running" },
      orderBy: { sortOrder: "asc" },
      select: { company: true, market: true },
      take: 8,
    }),
  ]);

  const pendingOrRunning = await prisma.cartoChatBatchItem.count({
    where: { jobId, status: { in: ["pending", "running"] } },
  });

  const job = await prisma.cartoChatBatchJob.findUnique({
    where: { id: jobId },
    select: { cancelRequested: true, status: true },
  });

  if (!job) return;

  const runningLabel =
    running.length === 0
      ? null
      : running
          .map(
            (r) =>
              `${r.company} · ${r.market === "BENELUX" ? "BE" : "FR"}`
          )
          .join(" · ");

  if (job.cancelRequested) {
    await prisma.cartoChatBatchJob.update({
      where: { id: jobId },
      data: {
        status: "cancelled",
        finishedAt: new Date(),
        currentBrandName: null,
        awaitingTriage,
        completed: completedChat,
        failed,
      },
    });
    return;
  }

  const done = pendingOrRunning === 0;
  const status = done
    ? completedChat === 0 && failed > 0
      ? "failed"
      : "completed"
    : "running";

  await prisma.cartoChatBatchJob.update({
    where: { id: jobId },
    data: {
      status,
      awaitingTriage,
      completed: completedChat,
      failed,
      currentBrandName: runningLabel,
      ...(done ? { finishedAt: new Date() } : { finishedAt: null }),
      ...(job.status === "pending" ? { startedAt: new Date() } : {}),
    },
  });
}

type HealthSnapshot = Awaited<ReturnType<typeof cartoChatVpsHealth>>;

const MIN_CHAT_ANSWER_FOR_TRIAGE = 8000;

async function promoteItemToAwaitingTriage(opts: {
  id: string;
  chatAnswer: string | null;
  contacts: CartoAiContactCandidate[];
  agencies?: unknown;
}): Promise<"awaiting_triage"> {
  await prisma.cartoChatBatchItem.update({
    where: { id: opts.id },
    data: {
      status: "awaiting_triage",
      finishedAt: new Date(),
      chatAnswer: opts.chatAnswer,
      structuredContacts: opts.contacts,
      agencies: opts.agencies || [],
      error: null,
    },
  });
  return "awaiting_triage";
}

/**
 * Structure → à trier. La réponse vit en DB : supprimer le fil ChatGPT
 * après capture ne fait plus perdre l’item.
 */
async function structureItemToTriage(opts: {
  id: string;
  company: string;
  domain: string | null;
  language: string;
  market: CartoChatMarket;
  endMarker: string | null;
  chatAnswer: string;
  ageMs: number;
}): Promise<"awaiting_triage" | "failed" | "still_running"> {
  // Persiste la prose AVANT structure — fil Contabo peut disparaître ensuite
  if (opts.chatAnswer.length >= 40) {
    await prisma.cartoChatBatchItem.update({
      where: { id: opts.id },
      data: { chatAnswer: opts.chatAnswer },
    });
  }

  try {
    const result = await runChatPaste({
      company: opts.company,
      domain: opts.domain,
      language: opts.language === "en" ? "en" : "fr",
      market: opts.market,
      chatAnswer: opts.chatAnswer,
    });
    if (!result.contacts?.length) {
      if (opts.ageMs < 20 * 60_000) return "still_running";
      await prisma.cartoChatBatchItem.update({
        where: { id: opts.id },
        data: {
          status: "failed",
          finishedAt: new Date(),
          chatAnswer: opts.chatAnswer,
          error: "0 contact extrait après structure",
        },
      });
      return "failed";
    }
    return promoteItemToAwaitingTriage({
      id: opts.id,
      chatAnswer: result.chatAnswer || opts.chatAnswer,
      contacts: result.contacts,
      agencies: result.agencies || [],
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (
      /timeout|abort|fetch failed|ECONN|rate.?limit|429/i.test(msg) &&
      opts.ageMs < 25 * 60_000
    ) {
      return "still_running";
    }
    // Réponse déjà en DB → ne pas griller : retenter plus tard
    if (opts.chatAnswer.length >= MIN_CHAT_ANSWER_FOR_TRIAGE && opts.ageMs < 25 * 60_000) {
      return "still_running";
    }
    await prisma.cartoChatBatchItem.update({
      where: { id: opts.id },
      data: {
        status: "failed",
        finishedAt: new Date(),
        chatAnswer: opts.chatAnswer,
        error: msg.slice(0, 800),
      },
    });
    return "failed";
  }
}

async function tryCompleteRunningItem(
  item: {
    id: string;
    jobId: string;
    company: string;
    domain: string | null;
    market: string;
    language: string;
    endMarker: string | null;
    startedAt?: Date | null;
    chatAnswer?: string | null;
    structuredContacts?: unknown;
    agencies?: unknown;
  },
  health: HealthSnapshot | null
): Promise<"awaiting_triage" | "failed" | "still_running"> {
  // Toujours recharger : contacts / chatAnswer déjà capturés survivent au fil Chat
  const fresh = await prisma.cartoChatBatchItem.findUnique({
    where: { id: item.id },
    select: {
      endMarker: true,
      status: true,
      startedAt: true,
      chatAnswer: true,
      structuredContacts: true,
      agencies: true,
    },
  });
  if (!fresh) return "failed";
  if (fresh.status === "awaiting_triage" || fresh.status === "committed") {
    return "awaiting_triage";
  }
  if (fresh.status !== "running") return "still_running";

  const savedContacts = Array.isArray(fresh.structuredContacts)
    ? (fresh.structuredContacts as CartoAiContactCandidate[])
    : [];
  if (savedContacts.length > 0) {
    return promoteItemToAwaitingTriage({
      id: item.id,
      chatAnswer: fresh.chatAnswer || null,
      contacts: savedContacts,
      agencies: fresh.agencies,
    });
  }

  if (!fresh.endMarker && !item.endMarker) {
    const started = fresh.startedAt || item.startedAt;
    const ageMs = started ? Date.now() - started.getTime() : 0;
    // Déjà une prose en DB (fil capturé puis perdu) → structure quand même
    if ((fresh.chatAnswer || "").length >= MIN_CHAT_ANSWER_FOR_TRIAGE) {
      const market: CartoChatMarket =
        item.market === "BENELUX" ? "BENELUX" : "FR";
      return structureItemToTriage({
        id: item.id,
        company: item.company,
        domain: item.domain,
        language: item.language,
        market,
        endMarker: null,
        chatAnswer: String(fresh.chatAnswer),
        ageMs,
      });
    }
    if (ageMs < 3 * 60_000) return "still_running";
    await prisma.cartoChatBatchItem.update({
      where: { id: item.id },
      data: {
        status: "failed",
        finishedAt: new Date(),
        error: "Marker manquant après démarrage (VPS n’a pas renvoyé de jeton)",
      },
    });
    return "failed";
  }

  item = {
    ...item,
    endMarker: fresh.endMarker || item.endMarker,
    chatAnswer: fresh.chatAnswer,
    startedAt: fresh.startedAt || item.startedAt,
  };

  const started = item.startedAt ? item.startedAt.getTime() : 0;
  const ageMs = started ? Date.now() - started : 0;
  const market: CartoChatMarket =
    item.market === "BENELUX" ? "BENELUX" : "FR";
  const savedAnswer = String(item.chatAnswer || "").trim();

  // Contabo down / déco → si prose déjà en DB, structure quand même (fil optionnel)
  if (!health?.ok || health.loggedIn === false) {
    if (savedAnswer.length >= MIN_CHAT_ANSWER_FOR_TRIAGE) {
      return structureItemToTriage({
        id: item.id,
        company: item.company,
        domain: item.domain,
        language: item.language,
        market,
        endMarker: item.endMarker,
        chatAnswer: savedAnswer,
        ageMs,
      });
    }
    return "still_running";
  }

  const ourJob =
    (health.jobs || []).find((j) => j.endMarker === item.endMarker) || null;

  const state = String(ourJob?.state || "");
  const chars = Number(ourJob?.answerChars || 0);
  const certified = Boolean(ourJob?.hasCertifiedAnswer);

  // Encore clairement en cours → attendre (sauf si bloqué très longtemps)
  if (
    (state === "queued" || state === "running") &&
    !certified &&
    chars < MIN_CHAT_ANSWER_FOR_TRIAGE &&
    savedAnswer.length < MIN_CHAT_ANSWER_FOR_TRIAGE &&
    ageMs < 25 * 60_000
  ) {
    return "still_running";
  }

  if (state === "error") {
    const errMsg = String(ourJob?.error || "Erreur session Chat");
    // Annulé sans assez de texte → retry file (sauf si déjà capturé en DB)
    if (
      /annul/i.test(errMsg) &&
      chars < MIN_CHAT_ANSWER_FOR_TRIAGE &&
      savedAnswer.length < MIN_CHAT_ANSWER_FOR_TRIAGE
    ) {
      await prisma.cartoChatBatchItem.update({
        where: { id: item.id },
        data: {
          status: "pending",
          endMarker: null,
          startedAt: null,
          finishedAt: null,
          error: "retry: annulé Contabo — remis en file",
        },
      });
      return "failed";
    }
    const recoverable =
      certified ||
      chars >= MIN_CHAT_ANSWER_FOR_TRIAGE ||
      savedAnswer.length >= MIN_CHAT_ANSWER_FOR_TRIAGE ||
      (chars >= 8000 && /ancrages livrable/i.test(errMsg));
    if (!recoverable) {
      await prisma.cartoChatBatchItem.update({
        where: { id: item.id },
        data: {
          status: "failed",
          finishedAt: new Date(),
          error: errMsg.slice(0, 800),
        },
      });
      return "failed";
    }
  }

  const ready =
    certified ||
    state === "done" ||
    state === "error" ||
    savedAnswer.length >= MIN_CHAT_ANSWER_FOR_TRIAGE ||
    // Job sorti de /health (Contabo chargé / prune / fil ChatGPT effacé)
    (!ourJob && ageMs >= 4 * 60_000) ||
    chars >= MIN_CHAT_ANSWER_FOR_TRIAGE;

  if (!ready) return "still_running";

  // 1) Prose déjà en DB → structure sans relire le fil (suppression OK)
  if (savedAnswer.length >= MIN_CHAT_ANSWER_FOR_TRIAGE) {
    return structureItemToTriage({
      id: item.id,
      company: item.company,
      domain: item.domain,
      language: item.language,
      market,
      endMarker: item.endMarker,
      chatAnswer: savedAnswer,
      ageMs,
    });
  }

  // 2) Lire Contabo (mémoire job d’abord) — pas besoin du fil à l’écran
  try {
    let raw = "";
    try {
      const read = await cartoChatVpsReadLast({
        endMarker: item.endMarker || undefined,
        kind: "carto",
      });
      raw = String(read.answer || "");
    } catch {
      raw = "";
    }

    if (
      item.endMarker &&
      raw &&
      !answerHasEndMarker(raw, item.endMarker) &&
      raw.length < MIN_CHAT_ANSWER_FOR_TRIAGE
    ) {
      // Fallback structure via read_screen (match marque + strip)
      const result = await runChatReadScreen({
        company: item.company,
        domain: item.domain,
        language: item.language === "en" ? "en" : "fr",
        market,
        endMarker: item.endMarker,
      });
      if (result.contacts?.length) {
        return promoteItemToAwaitingTriage({
          id: item.id,
          chatAnswer: result.chatAnswer || null,
          contacts: result.contacts,
          agencies: result.agencies || [],
        });
      }
      if (ageMs < 20 * 60_000) return "still_running";
      await prisma.cartoChatBatchItem.update({
        where: { id: item.id },
        data: {
          status: "failed",
          finishedAt: new Date(),
          chatAnswer: result.chatAnswer || null,
          error: "0 contact extrait après structure",
        },
      });
      return "failed";
    }

    const answer = item.endMarker
      ? stripEndMarker(raw, item.endMarker)
      : raw.trim();

    if (answer.length >= 40) {
      return structureItemToTriage({
        id: item.id,
        company: item.company,
        domain: item.domain,
        language: item.language,
        market,
        endMarker: item.endMarker,
        chatAnswer: answer,
        ageMs,
      });
    }

    // Dernier recours : read_screen classique
    const result = await runChatReadScreen({
      company: item.company,
      domain: item.domain,
      language: item.language === "en" ? "en" : "fr",
      market,
      endMarker: item.endMarker,
    });
    if (!result.contacts?.length) {
      if (ageMs < 20 * 60_000) return "still_running";
      await prisma.cartoChatBatchItem.update({
        where: { id: item.id },
        data: {
          status: "failed",
          finishedAt: new Date(),
          chatAnswer: result.chatAnswer || null,
          error: "0 contact extrait après structure",
        },
      });
      return "failed";
    }
    return promoteItemToAwaitingTriage({
      id: item.id,
      chatAnswer: result.chatAnswer || null,
      contacts: result.contacts,
      agencies: result.agencies || [],
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // Fil disparu mais prose déjà capturée ailleurs dans ce tick → recharger
    const again = await prisma.cartoChatBatchItem.findUnique({
      where: { id: item.id },
      select: { chatAnswer: true },
    });
    const againAnswer = String(again?.chatAnswer || "").trim();
    if (againAnswer.length >= MIN_CHAT_ANSWER_FOR_TRIAGE) {
      return structureItemToTriage({
        id: item.id,
        company: item.company,
        domain: item.domain,
        language: item.language,
        market,
        endMarker: item.endMarker,
        chatAnswer: againAnswer,
        ageMs,
      });
    }
    if (
      /marker manquant|encore ancienne|autre marque|ne mentionne pas|absent des onglets/i.test(
        msg
      )
    ) {
      return "still_running";
    }
    if (
      /timeout|abort|fetch failed|ECONN|injoignable/i.test(msg) &&
      ageMs < 25 * 60_000
    ) {
      return "still_running";
    }
    await prisma.cartoChatBatchItem.update({
      where: { id: item.id },
      data: {
        status: "failed",
        finishedAt: new Date(),
        error: msg.slice(0, 800),
      },
    });
    return "failed";
  }
}

/**
 * Relais strict :
 * - 0 running DB → OK pour lancer le 1er
 * - sinon CHAQUE running DB doit être visible sur Contabo AVEC chars > 1
 * - si marker pas encore sur Contabo → BLOQUER (évite burst 4 d’un coup)
 * - + tous les jobs Contabo carto actifs doivent aussi avoir chars > 1
 */
function canStartNextBrand(
  dbRunning: { endMarker: string | null }[],
  health: HealthSnapshot | null
): boolean {
  if (!health?.ok) return false;
  if (dbRunning.length >= CARTO_CHAT_BATCH_PARALLEL) return false;

  const live = (health.jobs || []).filter((j) => {
    const kind = String(j.kind || "carto").toLowerCase();
    if (kind === "outreach") return false;
    return ["queued", "running"].includes(String(j.state || ""));
  });

  // Uniquement les jobs Contabo de CE batch (markers DB).
  // Les orphelins d’un ancien batch (ex. CFAB chars=0) ne doivent PAS bloquer.
  const ourMarkers = new Set(
    dbRunning
      .map((i) => String(i.endMarker || "").trim())
      .filter(Boolean)
  );
  const liveOurs = live.filter((j) =>
    ourMarkers.has(String(j.endMarker || "").trim())
  );
  if (liveOurs.some((j) => Number(j.answerChars || 0) <= 1)) return false;

  for (const item of dbRunning) {
    if (!item.endMarker) return false;
    const job = (health.jobs || []).find(
      (j) => j.endMarker === item.endMarker
    );
    // Pas encore apparu dans /health → attendre (NE PAS lancer un autre)
    if (!job) return false;
    if (Number(job.answerChars || 0) <= 1) return false;
  }

  return true;
}

function normalizeBrandHint(raw: string): string {
  return String(raw || "")
    .replace(/\*+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * Match marque Contabo ↔ DB.
 * Interdit `includes` naïf : "paloma".includes("alo") === true (bug Alo→Paloma).
 */
function brandsMatch(company: string, hint: string): boolean {
  const c = normalizeBrandHint(company);
  const h = normalizeBrandHint(hint);
  if (!c || !h) return false;
  if (c === h) return true;
  if (c.startsWith(h + " ") || h.startsWith(c + " ")) return true;
  if (c.startsWith(h + "-") || c.endsWith(" " + h) || c.endsWith("-" + h)) {
    return true;
  }
  // Sous-chaîne seulement si le hint est assez long (OVERSTIM, etc.)
  if (
    h.length >= 5 &&
    (c.includes(h) || (c.length >= 5 && h.includes(c)))
  ) {
    return true;
  }
  // Mot entier (Alo ≠ Paloma)
  const words = c.split(/[^a-z0-9.]+/).filter(Boolean);
  return words.includes(h);
}

/**
 * Recolle les jobs Contabo → items DB (marker d’abord, puis nom strict).
 */
async function reconcileContaboJobsToDb(
  jobId: string,
  health: HealthSnapshot
): Promise<{ company: string; state: string; endMarker: string }[]> {
  const vpsJobs = (health.jobs || []).filter((j) => {
    const kind = String(j.kind || "carto").toLowerCase();
    if (kind === "outreach") return false;
    const st = String(j.state || "");
    return ["queued", "running", "done", "error"].includes(st);
  });

  const items = await prisma.cartoChatBatchItem.findMany({
    where: {
      jobId,
      status: { in: ["pending", "running", "failed"] },
    },
    select: {
      id: true,
      company: true,
      status: true,
      endMarker: true,
      sortOrder: true,
      startedAt: true,
    },
  });

  const live: { company: string; state: string; endMarker: string }[] = [];
  const claimed = new Set<string>();
  const liveMarkers = new Set(
    vpsJobs.map((j) => String(j.endMarker || "").trim()).filter(Boolean)
  );

  for (const j of vpsJobs) {
    const marker = String(j.endMarker || "").trim();
    const hintRaw = String(j.companyHint || "").replace(/\*+/g, "").trim();
    const hint = normalizeBrandHint(hintRaw);
    const state = String(j.state || "running");
    if (!marker) continue;

    let item =
      items.find((i) => i.endMarker === marker && !claimed.has(i.id)) ||
      null;

    if (!item && hint) {
      item =
        items.find((i) => !claimed.has(i.id) && brandsMatch(i.company, hint)) ||
        null;
    }

    const label = item?.company || hintRaw || marker.slice(-8);
    live.push({ company: label, state, endMarker: marker });

    if (!item) continue;
    claimed.add(item.id);

    // UNIQUEMENT sync marker si déjà running — JAMAIS pending→running
    // (sinon demote/pause → Contabo orphelin → burst Accor+Alo re-promus)
    if (state === "queued" || state === "running") {
      if (item.status === "running" && item.endMarker !== marker) {
        await prisma.cartoChatBatchItem.update({
          where: { id: item.id },
          data: {
            endMarker: marker,
            startedAt: item.startedAt || new Date(),
            finishedAt: null,
            error: null,
          },
        });
      }
    }
  }

  // Fantômes DB : running sans marker Contabo depuis >2 min → pending
  for (const i of items) {
    if (i.status !== "running") continue;
    if (i.endMarker && liveMarkers.has(i.endMarker)) continue;
    const age = i.startedAt ? Date.now() - i.startedAt.getTime() : 0;
    if (age < 120_000) continue;
    await prisma.cartoChatBatchItem.update({
      where: { id: i.id },
      data: {
        status: "pending",
        endMarker: null,
        startedAt: null,
        finishedAt: null,
        error: "retry: fantôme Contabo — remis en file",
      },
    });
  }

  return live;
}

/** Démarre au plus 1 pending (jamais de boucle multi-start). */
async function startNextPendingItems(jobId: string, _maxStarts: number) {
  // Toujours 1 max — le param est ignoré (anti-burst)
  void _maxStarts;
  cartoHealthCache = null;
  const gateHealth = await getCartoHealthForBatch();
  if (!gateHealth.ok || gateHealth.loggedIn === false) return 0;
  if (gateHealth.slots?.free != null && Number(gateHealth.slots.free) <= 0) {
    return 0;
  }

  type Claim = {
    id: string;
    company: string;
    market: string;
    prompt: string;
    endMarker: string;
    jobWasPending: boolean;
  };

  let claim: Claim | null = null;
  try {
    // FOR UPDATE sur le job = mutex réel (Serializable ne suffit pas :
    // 2 TX qui claim des pending différents ne conflictent pas).
    claim = await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM carto_chat_batch_jobs WHERE id = ${jobId} FOR UPDATE
        `;

        const dbRunning = await tx.cartoChatBatchItem.findMany({
          where: { jobId, status: "running" },
          select: { endMarker: true },
        });
        if (!canStartNextBrand(dbRunning, gateHealth)) return null;

        const fresh = await tx.cartoChatBatchJob.findUnique({
          where: { id: jobId },
          select: { cancelRequested: true, status: true },
        });
        if (!fresh || fresh.cancelRequested || fresh.status === "cancelled") {
          return null;
        }

        const next = await tx.cartoChatBatchItem.findFirst({
          where: { jobId, status: "pending" },
          orderBy: { sortOrder: "asc" },
        });
        if (!next) return null;

        const market: CartoChatMarket =
          next.market === "BENELUX" ? "BENELUX" : "FR";
        const chatPrompt = buildCartoChatResearchPrompt({
          marque: next.company,
          market,
        });
        // Marker AVANT l’appel VPS — évite le faux « Marker manquant » du tick parallèle
        const { prompt, endMarker } = buildUserChatPrompt(
          next.company,
          chatPrompt
        );

        const upd = await tx.cartoChatBatchItem.updateMany({
          where: { id: next.id, status: "pending" },
          data: {
            status: "running",
            startedAt: new Date(),
            endMarker,
            error: null,
          },
        });
        if (upd.count === 0) return null;

        return {
          id: next.id,
          company: next.company,
          market: next.market,
          prompt,
          endMarker,
          jobWasPending: fresh.status === "pending",
        };
      },
      { maxWait: 8_000, timeout: 20_000 }
    );
  } catch (e) {
    console.warn(
      "[carto-chat-batch] start claim conflict (anti-burst):",
      e instanceof Error ? e.message : e
    );
    return 0;
  }

  if (!claim) return 0;

  const marketLabel = claim.market === "BENELUX" ? "BE" : "FR";
  try {
    await cartoChatVpsAskAsync({
      prompt: claim.prompt,
      timeoutMs: 540_000,
      endMarker: claim.endMarker,
      kind: "carto",
    });
    await prisma.cartoChatBatchJob.update({
      where: { id: jobId },
      data: {
        status: "running",
        ...(claim.jobWasPending ? { startedAt: new Date() } : {}),
        currentBrandName: `${claim.company} · ${marketLabel}`,
      },
    });
    cartoHealthCache = null;
    return 1;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const transient =
      /fetch failed|ECONNRESET|ECONNREFUSED|timeout|occupé|busy|slots|abort|502|503/i.test(
        msg
      );
    if (transient) {
      await prisma.cartoChatBatchItem.update({
        where: { id: claim.id },
        data: {
          status: "pending",
          startedAt: null,
          endMarker: null,
          error: `retry: ${msg.slice(0, 400)}`,
        },
      });
      return 0;
    }
    await prisma.cartoChatBatchItem.update({
      where: { id: claim.id },
      data: {
        status: "failed",
        finishedAt: new Date(),
        error: msg.slice(0, 800),
      },
    });
    return 0;
  }
}

export async function processCartoChatBatchTick(
  jobId: string
): Promise<{
  processed: number;
  started: number;
  done: boolean;
  /** Contabo offline — ne pas re-kick immédiatement. */
  paused?: boolean;
  /** Tick déjà en cours — ignore. */
  skipped?: boolean;
  status: string;
  awaitingTriage: number;
  currentBrandName: string | null;
  error?: string | null;
  liveContabo?: { company: string; state: string; endMarker: string }[];
  runningNow?: {
    company: string;
    market: string;
    sortOrder: number;
    endMarker: string | null;
  }[];
}> {
  const lockAt = batchTickInFlight.get(jobId);
  if (lockAt && Date.now() - lockAt < BATCH_TICK_LOCK_TTL_MS) {
    const runningNow = await prisma.cartoChatBatchItem.findMany({
      where: { jobId, status: "running" },
      orderBy: { sortOrder: "asc" },
      select: {
        company: true,
        market: true,
        sortOrder: true,
        endMarker: true,
      },
    });
    const jobSnap = await prisma.cartoChatBatchJob.findUnique({
      where: { id: jobId },
      select: {
        status: true,
        awaitingTriage: true,
        currentBrandName: true,
        error: true,
      },
    });
    return {
      processed: 0,
      started: 0,
      done: false,
      skipped: true,
      status: jobSnap?.status || "running",
      awaitingTriage: jobSnap?.awaitingTriage || 0,
      currentBrandName: jobSnap?.currentBrandName || null,
      error: jobSnap?.error || null,
      runningNow,
      liveContabo: runningNow.map((r) => ({
        company: r.company,
        state: "running",
        endMarker: r.endMarker || "",
      })),
    };
  }
  batchTickInFlight.set(jobId, Date.now());
  try {
    return await processCartoChatBatchTickUnlocked(jobId);
  } finally {
    batchTickInFlight.delete(jobId);
  }
}

async function processCartoChatBatchTickUnlocked(
  jobId: string
): Promise<{
  processed: number;
  started: number;
  done: boolean;
  paused?: boolean;
  status: string;
  awaitingTriage: number;
  currentBrandName: string | null;
  error?: string | null;
  liveContabo?: { company: string; state: string; endMarker: string }[];
  runningNow?: {
    company: string;
    market: string;
    sortOrder: number;
    endMarker: string | null;
    answerChars?: number;
    phase?: string;
    contaboState?: string;
  }[];
}> {
  let job = await prisma.cartoChatBatchJob.findUnique({
    where: { id: jobId },
  });
  if (!job) {
    return {
      processed: 0,
      started: 0,
      done: true,
      status: "missing",
      awaitingTriage: 0,
      currentBrandName: null,
    };
  }

  // Annulation définitive seulement (cancelRequested seul = pause soft anti-burst)
  if (job.status === "cancelled") {
    await refreshJobCounters(jobId);
    return {
      processed: 0,
      started: 0,
      done: true,
      status: "cancelled",
      awaitingTriage: job.awaitingTriage,
      currentBrandName: null,
    };
  }

  if (["completed", "failed"].includes(job.status)) {
    return {
      processed: 0,
      started: 0,
      done: true,
      status: job.status,
      awaitingTriage: job.awaitingTriage,
      currentBrandName: null,
    };
  }

  // Pause opérateur / cancelRequested : suivre chars + compléter, zéro start
  const completeOnly =
    job.cancelRequested ||
    job.status === "paused" ||
    isCartoChatBatchOpsPause(job.error);

  if (completeOnly && job.status !== "paused") {
    const pauseError =
      job.error && isCartoChatBatchOpsPause(job.error)
        ? job.error
        : `${CARTO_CHAT_BATCH_OPS_PAUSE_PREFIX} batch stoppé`;
    await prisma.cartoChatBatchJob.update({
      where: { id: jobId },
      data: { status: "paused", error: pauseError },
    });
    job = { ...job, status: "paused", error: pauseError };
  }

  // Health avec cache (évite spam + faux Contabo KO)
  const health = await getCartoHealthForBatch();

  const contaboDown = !health?.ok;
  const loggedOut = health?.ok === true && health.loggedIn === false;

  if (contaboDown || loggedOut) {
    // Probe léger : si le proxy répond (401 sans auth), Contabo n’est pas « mort »
    // — souvent juste /health CDP trop lent. Soft-pause sans paniquer l’UI.
    let proxyUp = false;
    try {
      const base = (process.env.CARTO_CHAT_VPS_URL || "").replace(/\/$/, "");
      if (base) {
        const probe = await fetch(`${base}/health`, {
          method: "GET",
          cache: "no-store",
          signal: AbortSignal.timeout(4_000),
        });
        proxyUp = probe.status === 401 || probe.status === 200;
      }
    } catch {
      proxyUp = false;
    }

    const msg = loggedOut
      ? "Session ChatGPT déconnectée sur Contabo — reconnecte puis le batch reprend"
      : proxyUp
        ? "Contabo lent (health CDP) — pause des démarrages, reprise auto"
        : "Contabo injoignable (timeout) — reconnecte / restart worker puis le batch reprend";

    const runningNow = await prisma.cartoChatBatchItem.findMany({
      where: { jobId, status: "running" },
      orderBy: { sortOrder: "asc" },
      select: { company: true, market: true, sortOrder: true, endMarker: true },
    });
    await prisma.cartoChatBatchJob.update({
      where: { id: jobId },
      data: {
        // Soft pause proxy-up : ne pas coller une grosse erreur rouge permanente
        // completeOnly : ne pas écraser la pause opérateur
        error: completeOnly
          ? job.error
          : proxyUp && !loggedOut
            ? null
            : msg,
        status: completeOnly ? "paused" : "running",
        currentBrandName:
          runningNow.length > 0
            ? runningNow
                .map(
                  (r) =>
                    `${r.company} · ${r.market === "BENELUX" ? "BE" : "FR"}`
                )
                .join(" · ")
            : null,
      },
    });
    await refreshJobCounters(jobId);
    const latest = await prisma.cartoChatBatchJob.findUnique({
      where: { id: jobId },
      select: {
        status: true,
        awaitingTriage: true,
        currentBrandName: true,
        error: true,
      },
    });
    return {
      processed: 0,
      started: 0,
      done: false,
      paused: true,
      status: latest?.status || (completeOnly ? "paused" : "running"),
      awaitingTriage: latest?.awaitingTriage || 0,
      currentBrandName: latest?.currentBrandName || null,
      error: latest?.error || (completeOnly ? job.error : proxyUp ? null : msg),
      liveContabo: [],
      runningNow,
    };
  }

  // Contabo OK → clear erreur transient, JAMAIS une pause opérateur
  if (!isCartoChatBatchOpsPause(job.error)) {
    await prisma.cartoChatBatchJob.update({
      where: { id: jobId },
      data: { error: null },
    });
  }

  // Remonter échecs transients — JAMAIS si pause opérateur
  // (PAUSE_OPS contient « Contabo » → matchait et clearait la pause !)
  if (
    job.error &&
    !isCartoChatBatchOpsPause(job.error) &&
    /Contabo|Session ChatGPT/i.test(job.error)
  ) {
    const failed = await prisma.cartoChatBatchItem.findMany({
      where: { jobId, status: "failed" },
      select: { id: true, error: true },
      take: 100,
    });
    const retryIds = failed
      .filter((f) =>
        /injoignable|tunnel|timeout|abort|browser has been closed|Target page|context or browser|ECONN|fetch failed|occupé|busy|slots|Session ChatGPT|Contabo|Annulé|fantôme|hors ordre/i.test(
          String(f.error || "")
        )
      )
      .map((f) => f.id);
    if (retryIds.length) {
      await prisma.cartoChatBatchItem.updateMany({
        where: { id: { in: retryIds } },
        data: {
          status: "pending",
          error: "retry: Contabo OK — reprise file",
          finishedAt: null,
          startedAt: null,
          endMarker: null,
        },
      });
    }
    await prisma.cartoChatBatchJob.update({
      where: { id: jobId },
      data: { error: null },
    });
  }

  // Sync Contabo → DB (match strict, anti Alo→Paloma)
  let liveContabo = await reconcileContaboJobsToDb(jobId, health);

  const running = await prisma.cartoChatBatchItem.findMany({
    where: { jobId, status: "running" },
    orderBy: { sortOrder: "asc" },
  });
  liveContabo = [
    ...running.map((r) => ({
      company: r.company,
      state: "running" as const,
      endMarker: r.endMarker || "",
    })),
    ...liveContabo.filter(
      (j) =>
        j.endMarker &&
        !running.some((r) => r.endMarker === j.endMarker) &&
        ["queued", "running"].includes(j.state)
    ),
  ];

  let processed = 0;
  for (const item of running) {
    if (
      item.startedAt &&
      Date.now() - item.startedAt.getTime() > 45 * 60_000
    ) {
      await prisma.cartoChatBatchItem.update({
        where: { id: item.id },
        data: {
          status: "failed",
          finishedAt: new Date(),
          error: "Timeout 45 min — relance l’item",
        },
      });
      processed += 1;
      continue;
    }
    const outcome = await tryCompleteRunningItem(item, health);
    if (outcome !== "still_running") processed += 1;
  }

  const stillRunningItems = await prisma.cartoChatBatchItem.findMany({
    where: { jobId, status: "running" },
    select: { endMarker: true, startedAt: true, company: true },
    orderBy: { sortOrder: "asc" },
  });
  const stillRunning = stillRunningItems.length;
  const cartoBusyOnVps = (health.jobs || []).filter((j) => {
    const kind = String(j.kind || "carto").toLowerCase();
    if (kind === "outreach") return false;
    return ["queued", "running"].includes(String(j.state || ""));
  }).length;
  const cartoBusy = Math.max(
    stillRunning,
    cartoBusyOnVps,
    Number(
      (health as { cartoRunning?: number }).cartoRunning ??
        health.runningCount ??
        0
    )
  );
  const free = Math.max(0, CARTO_CHAT_BATCH_PARALLEL - cartoBusy);

  // 1 start max — jamais en completeOnly (pause / anti-burst)
  let started = 0;
  if (!completeOnly && free > 0) {
    started = await startNextPendingItems(jobId, 1);
  }

  await refreshJobCounters(jobId);
  const latest = await prisma.cartoChatBatchJob.findUnique({
    where: { id: jobId },
    select: {
      status: true,
      awaitingTriage: true,
      currentBrandName: true,
      error: true,
    },
  });

  const status = latest?.status || (completeOnly ? "paused" : "running");
  const done = ["completed", "failed", "cancelled"].includes(status);

  // Liste live + chars Contabo (même affichage que carto pipeline indiv)
  const runningRows = await prisma.cartoChatBatchItem.findMany({
    where: { jobId, status: "running" },
    orderBy: { sortOrder: "asc" },
    select: { company: true, market: true, sortOrder: true, endMarker: true },
  });
  const runningNow = runningRows.map((r) => {
    const j =
      (health.jobs || []).find((x) => x.endMarker === r.endMarker) || null;
    const chars = Number(j?.answerChars || 0);
    const st = String(j?.state || "");
    const certified = Boolean(j?.hasCertifiedAnswer);
    let phase = "Chat…";
    if (st === "queued") phase = "En file";
    else if (st === "running" || st === "queued") {
      phase =
        chars > 0
          ? `Analyse · ${chars.toLocaleString("fr-FR")} chars`
          : "Chat…";
    } else if (st === "done" || certified || (chars >= 8000 && st !== "error")) {
      phase = "Classification contacts…";
    } else if (!j && r.endMarker) {
      phase = "Classification contacts…";
    } else if (st === "error" && chars >= 8000) {
      phase = "Classification contacts…";
    }
    return {
      ...r,
      answerChars: chars,
      phase,
      contaboState: st || undefined,
    };
  });

  return {
    processed,
    started,
    done,
    paused: completeOnly,
    status,
    awaitingTriage: latest?.awaitingTriage || 0,
    currentBrandName: latest?.currentBrandName || null,
    error: latest?.error || null,
    liveContabo,
    runningNow,
  };
}

function kickBatchJobHttp(jobId: string): void {
  const base = appBaseUrl();
  const url = `${base}/api/lab/carto-pipeline2/batch-jobs/${jobId}/process`;
  void fetch(url, {
    method: "POST",
    headers: internalJobHeaders(),
    body: JSON.stringify({}),
  }).catch((e) => {
    console.warn(`[carto-chat-batch] kick HTTP failed ${jobId}:`, e);
  });
}

async function runInProcessChain(jobId: string): Promise<void> {
  try {
    const tick = await processCartoChatBatchTick(jobId);
    // Pause opérateur → STOP la chaîne (l’UI ne doit plus relancer non plus)
    if (tick.paused && isCartoChatBatchOpsPause(tick.error)) {
      console.warn(`[carto-chat-batch] chain stop — ops pause ${jobId}`);
      return;
    }
    if (!tick.done) {
      // Après un start : laisser Contabo lister le job + chars avant le prochain tick
      const delay = tick.paused
        ? 60_000
        : tick.skipped
          ? 20_000
          : tick.started > 0
            ? 45_000
            : 25_000;
      setTimeout(() => {
        void runInProcessChain(jobId);
      }, delay);
    }
  } catch (e) {
    console.warn(`[carto-chat-batch] in-process chain ${jobId}:`, e);
    kickBatchJobHttp(jobId);
  }
}

export function kickCartoChatBatchJobProcess(jobId: string): void {
  if (process.env.VERCEL) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { after } = require("next/server") as typeof import("next/server");
      after(() => {
        kickBatchJobHttp(jobId);
      });
    } catch {
      kickBatchJobHttp(jobId);
    }
    return;
  }
  setTimeout(() => {
    void runInProcessChain(jobId);
  }, 50);
}

export async function cancelCartoChatBatchJob(jobId: string, userId: string) {
  const job = await prisma.cartoChatBatchJob.findFirst({
    where: { id: jobId, userId },
  });
  if (!job) throw new Error("Job introuvable");
  await prisma.cartoChatBatchJob.update({
    where: { id: jobId },
    data: { cancelRequested: true },
  });
  // Stoppe seulement la file pending.
  // « À trier » / committed / running déjà capturés restent (fil ChatGPT optionnel).
  await prisma.cartoChatBatchItem.updateMany({
    where: { jobId, status: "pending" },
    data: { status: "rejected", finishedAt: new Date(), error: "Annulé" },
  });
  await refreshJobCounters(jobId);
}

export async function rejectCartoChatBatchItem(
  itemId: string,
  userId: string
) {
  const item = await prisma.cartoChatBatchItem.findFirst({
    where: { id: itemId, job: { userId } },
  });
  if (!item) throw new Error("Item introuvable");
  if (item.status !== "awaiting_triage") {
    throw new Error("Item pas en attente de triage");
  }
  await prisma.cartoChatBatchItem.update({
    where: { id: itemId },
    data: {
      status: "rejected",
      error: "Rejeté au triage",
    },
  });
  await refreshJobCounters(item.jobId);
}

/** Après commit lab (classement UI) — marque l’item batch comme enregistré. */
export async function markCartoChatBatchItemCommitted(opts: {
  itemId: string;
  userId: string;
  marqueId?: string | null;
  marqueIdBe?: string | null;
}) {
  const item = await prisma.cartoChatBatchItem.findFirst({
    where: { id: opts.itemId, job: { userId: opts.userId } },
  });
  if (!item) throw new Error("Item introuvable");
  if (!["awaiting_triage", "committed"].includes(item.status)) {
    throw new Error("Item pas en attente de triage");
  }
  await prisma.cartoChatBatchItem.update({
    where: { id: item.id },
    data: {
      status: "committed",
      committedAt: new Date(),
      committedMarqueId: opts.marqueId || item.marqueId || null,
      committedMarqueIdBe: opts.marqueIdBe || null,
      marqueId: opts.marqueId || item.marqueId,
      error: null,
    },
  });
  await refreshJobCounters(item.jobId);
}

export async function commitCartoChatBatchItem(opts: {
  itemId: string;
  userId: string;
  selectedRows?: CartoAiContactCandidate[] | null;
  marqueId?: string | null;
}): Promise<{
  marqueId: string;
  marqueIdBe?: string;
  created: number;
  queued: number;
}> {
  const item = await prisma.cartoChatBatchItem.findFirst({
    where: { id: opts.itemId, job: { userId: opts.userId } },
  });
  if (!item) throw new Error("Item introuvable");
  if (item.status !== "awaiting_triage") {
    throw new Error("Item pas en attente de triage");
  }
  const contacts = (opts.selectedRows && opts.selectedRows.length > 0
    ? opts.selectedRows
    : (item.structuredContacts as CartoAiContactCandidate[] | null)) || [];
  if (!contacts.length) throw new Error("Aucun contact à enregistrer");

  const market = item.market === "BENELUX" ? "BENELUX" : "FR";
  const result = await commitCartoAiPipeline({
    company: item.company,
    marqueId: opts.marqueId || item.marqueId || null,
    domain: item.domain,
    language: item.language === "en" ? "en" : "fr",
    market,
    selectedRows: contacts,
    userId: opts.userId,
    skipAutoEnrich: true,
    mirrorBeContacts: false,
  });

  await prisma.cartoChatBatchItem.update({
    where: { id: item.id },
    data: {
      status: "committed",
      committedAt: new Date(),
      committedMarqueId: result.marqueId || null,
      committedMarqueIdBe: result.marqueIdBe || null,
      marqueId: result.marqueId || item.marqueId,
      error: null,
    },
  });
  await refreshJobCounters(item.jobId);

  return {
    marqueId: result.marqueId,
    marqueIdBe: result.marqueIdBe,
    created: result.created,
    queued: result.queued,
  };
}

export async function getCartoChatBatchJob(jobId: string, userId: string) {
  return prisma.cartoChatBatchJob.findFirst({
    where: { id: jobId, userId },
    include: {
      items: { orderBy: { sortOrder: "asc" } },
    },
  });
}

export async function listCartoChatBatchJobs(userId: string) {
  return prisma.cartoChatBatchJob.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: {
      id: true,
      status: true,
      totalItems: true,
      completed: true,
      failed: true,
      awaitingTriage: true,
      currentBrandName: true,
      defaultMarket: true,
      createdAt: true,
      updatedAt: true,
      finishedAt: true,
      error: true,
    },
  });
}

/** Tous les drafts prêts à trier (tous jobs de l’user) — indépendant du job actif. */
export async function listAwaitingTriageItems(userId: string) {
  return prisma.cartoChatBatchItem.findMany({
    where: {
      status: "awaiting_triage",
      job: { userId },
    },
    orderBy: { finishedAt: "desc" },
    take: 100,
    select: {
      id: true,
      jobId: true,
      company: true,
      market: true,
      domain: true,
      language: true,
      marqueId: true,
      status: true,
      error: true,
      chatAnswer: true,
      structuredContacts: true,
      agencies: true,
      sortOrder: true,
      finishedAt: true,
    },
  });
}
