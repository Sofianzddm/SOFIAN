/**
 * Persistance du rapport CI sur ContactMission.castingResearchSnapshot
 * — indépendante de la rédaction.
 */

import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { COMMERCIAL_INTEL_TTL_MS } from "./cache";

export type MissionCiLiveProgress = {
  step?: string;
  label?: string;
  detail?: string | null;
  at?: string;
  brandName?: string;
};

function asSnapObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return { ...(raw as Record<string, unknown>) };
  }
  return {};
}

export function isValidCommercialIntelSnapshot(
  snap: unknown
): snap is Record<string, unknown> {
  if (!snap || typeof snap !== "object" || Array.isArray(snap)) return false;
  const s = snap as Record<string, unknown>;
  const ctx = s.context as { decision?: string } | undefined;
  const global = s.global as { decision?: string } | undefined;
  const decision = String(ctx?.decision || global?.decision || "").trim();
  if (!decision) return false;
  // Snapshot agent ou rapport UI : decision + (version|title|metrics)
  return Boolean(s.version || s.title || s.metrics || s.global || s.context);
}

export function isFreshCommercialIntelOnMission(
  missionSnap: Record<string, unknown> | null | undefined
): boolean {
  if (!missionSnap) return false;
  const ci = missionSnap.commercialIntelligence;
  if (!isValidCommercialIntelSnapshot(ci)) return false;
  const savedAt = String(
    missionSnap.commercialIntelligenceSavedAt || ""
  ).trim();
  if (!savedAt) return true; // présent mais sans date → réutiliser (écrit avant ce champ)
  const t = Date.parse(savedAt);
  if (!Number.isFinite(t)) return true;
  return Date.now() - t < COMMERCIAL_INTEL_TTL_MS;
}

export async function mergeMissionCastingSnapshot(
  contactMissionId: string,
  patch: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const mid = String(contactMissionId || "").trim();
  if (!mid) throw new Error("contactMissionId manquant");
  const row = await prisma.contactMission.findUnique({
    where: { id: mid },
    select: { castingResearchSnapshot: true },
  });
  const prev = asSnapObject(row?.castingResearchSnapshot);
  const next = { ...prev, ...patch };
  await prisma.contactMission.update({
    where: { id: mid },
    data: { castingResearchSnapshot: next as Prisma.InputJsonValue },
  });
  return next;
}

export async function writeCommercialIntelProgress(
  contactMissionId: string,
  progress: MissionCiLiveProgress
): Promise<void> {
  try {
    await mergeMissionCastingSnapshot(contactMissionId, {
      commercialIntelligenceLive: {
        ...progress,
        at: progress.at || new Date().toISOString(),
      },
    });
  } catch {
    /* non-bloquant */
  }
}

export async function persistCommercialIntelOnMission(args: {
  contactMissionId: string;
  snapshot: Record<string, unknown>;
  accessReason?: string;
}): Promise<Record<string, unknown>> {
  return mergeMissionCastingSnapshot(args.contactMissionId, {
    commercialIntelligence: args.snapshot,
    commercialIntelligenceSavedAt: new Date().toISOString(),
    commercialIntelligenceSource: "commercial-intel-agent",
    commercialIntelligenceAccess: args.accessReason || "flag_global",
    commercialIntelligenceLive: null,
  });
}

export async function readMissionCommercialIntel(
  contactMissionId: string
): Promise<{
  snapshot: Record<string, unknown> | null;
  live: MissionCiLiveProgress | null;
  savedAt: string | null;
  source: string | null;
  access: string | null;
  fresh: boolean;
}> {
  const row = await prisma.contactMission.findUnique({
    where: { id: contactMissionId },
    select: { castingResearchSnapshot: true },
  });
  const snap = asSnapObject(row?.castingResearchSnapshot);
  const ci = isValidCommercialIntelSnapshot(snap.commercialIntelligence)
    ? (snap.commercialIntelligence as Record<string, unknown>)
    : null;
  const live =
    snap.commercialIntelligenceLive &&
    typeof snap.commercialIntelligenceLive === "object"
      ? (snap.commercialIntelligenceLive as MissionCiLiveProgress)
      : null;
  return {
    snapshot: ci,
    live,
    savedAt: snap.commercialIntelligenceSavedAt
      ? String(snap.commercialIntelligenceSavedAt)
      : null,
    source: snap.commercialIntelligenceSource
      ? String(snap.commercialIntelligenceSource)
      : null,
    access: snap.commercialIntelligenceAccess
      ? String(snap.commercialIntelligenceAccess)
      : null,
    fresh: isFreshCommercialIntelOnMission(snap),
  };
}
