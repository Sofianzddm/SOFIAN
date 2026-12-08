import { createHash } from "crypto";
import prisma from "@/lib/prisma";
import { searchGmailMessages } from "@/lib/gmail";
import { COMMERCIAL_INTEL_MAILBOX } from "./tools";
import type { CommercialIntelAnalysis } from "./types";
import { parseCommercialIntelAnalysis } from "./schema";

export const COMMERCIAL_INTEL_TTL_MS = 48 * 60 * 60 * 1000;
export const GLOBAL_CONTEXT_KEY = "global";

const locks = new Map<string, Promise<void>>();

export function buildContextKey(args: {
  talentId: string | null;
  recipientEmails: string[];
}): string {
  const talent = String(args.talentId || "").trim() || "no-talent";
  const emails = [...args.recipientEmails]
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
    .sort()
    .join(",");
  return createHash("sha256")
    .update(`${talent}|${emails}`)
    .digest("hex")
    .slice(0, 32);
}

export async function withMarqueAnalysisLock<T>(
  marqueId: string,
  fn: () => Promise<T>
): Promise<T> {
  const key = `ci:${marqueId}`;
  const prev = locks.get(key) || Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  locks.set(
    key,
    prev.then(() => gate)
  );
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(key) === gate) locks.delete(key);
  }
}

function isFresh(analyzedAt: Date): boolean {
  return Date.now() - analyzedAt.getTime() < COMMERCIAL_INTEL_TTL_MS;
}

/**
 * Vérification Gmail légère : y a-t-il un message plus récent que latestExchangeAt ?
 */
export async function lightGmailHasNewerExchange(args: {
  brandName: string;
  latestExchangeAt: Date | null;
}): Promise<{ newer: boolean; latestSeen: string | null; error?: string }> {
  try {
    const brand = String(args.brandName || "").trim();
    if (!brand) return { newer: false, latestSeen: null };
    const q = `"${brand.replace(/"/g, "")}" newer_than:60d`;
    const page = await searchGmailMessages({
      mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
      query: q,
      maxResults: 15,
    });
    let maxTs = 0;
    for (const m of page.messages) {
      const t = m.internalDate || (m.date ? Date.parse(m.date) : 0);
      if (t > maxTs) maxTs = t;
    }
    const latestSeen = maxTs > 0 ? new Date(maxTs).toISOString() : null;
    if (!args.latestExchangeAt) {
      return { newer: page.messages.length > 0, latestSeen };
    }
    const baseline = args.latestExchangeAt.getTime() + 60_000;
    return { newer: maxTs > baseline, latestSeen };
  } catch (e) {
    return {
      newer: false,
      latestSeen: null,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

export async function readCacheRow(args: {
  marqueId: string;
  contextKey: string;
}): Promise<{
  analysis: CommercialIntelAnalysis;
  analyzedAt: Date;
  latestExchangeAt: Date | null;
  source: string;
  scanStatus: string;
} | null> {
  const row = await prisma.marqueCommercialHistoryCache.findUnique({
    where: {
      marqueId_contextKey: {
        marqueId: args.marqueId,
        contextKey: args.contextKey,
      },
    },
  });
  if (!row) return null;
  if (!isFresh(row.analyzedAt)) return null;
  // Ne jamais réutiliser un failed comme synthèse valide.
  if (row.scanStatus === "failed") return null;
  try {
    const analysis = parseCommercialIntelAnalysis(row.synthesis);
    if (analysis.scanStatus === "failed") return null;
    return {
      analysis,
      analyzedAt: row.analyzedAt,
      latestExchangeAt: row.latestExchangeAt,
      source: row.source,
      scanStatus: row.scanStatus,
    };
  } catch {
    return null;
  }
}

export async function persistAnalysisCache(args: {
  marqueId: string;
  brandName: string;
  talentName: string | null;
  contextKey: string;
  scope: "global" | "context";
  analysis: CommercialIntelAnalysis;
  latestExchangeAt: Date | null;
}): Promise<void> {
  // Interdit : persister failed comme cache valide.
  if (args.analysis.scanStatus === "failed") return;

  await prisma.marqueCommercialHistoryCache.upsert({
    where: {
      marqueId_contextKey: {
        marqueId: args.marqueId,
        contextKey: args.contextKey,
      },
    },
    create: {
      marqueId: args.marqueId,
      contextKey: args.contextKey,
      scope: args.scope,
      brandName: args.brandName,
      talentName: args.talentName,
      analyzedAt: new Date(),
      latestExchangeAt: args.latestExchangeAt,
      exchangeRefs: {
        sourceMessageIds: args.analysis.sourceMessageIds,
        sourceThreadIds: args.analysis.sourceThreadIds,
      },
      synthesis: args.analysis as object,
      scanStatus: args.analysis.scanStatus,
      source: "commercial-intel-agent",
    },
    update: {
      scope: args.scope,
      brandName: args.brandName,
      talentName: args.talentName,
      analyzedAt: new Date(),
      latestExchangeAt: args.latestExchangeAt,
      exchangeRefs: {
        sourceMessageIds: args.analysis.sourceMessageIds,
        sourceThreadIds: args.analysis.sourceThreadIds,
      },
      synthesis: args.analysis as object,
      scanStatus: args.analysis.scanStatus,
      source: "commercial-intel-agent",
    },
  });
}

export function latestExchangeFromAnalysis(
  analysis: CommercialIntelAnalysis
): Date | null {
  const dates = [analysis.lastInboundAt, analysis.lastOutboundAt]
    .map((d) => (d ? Date.parse(d) : NaN))
    .filter((n) => Number.isFinite(n));
  if (dates.length === 0) return null;
  return new Date(Math.max(...dates));
}
