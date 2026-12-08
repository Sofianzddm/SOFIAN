/**
 * Analyse Commercial Intelligence seule (sans rédaction).
 * POST : lance / réutilise · GET : lit snapshot + progression.
 * INDIV Leyna uniquement — Joey / SOLO / MULTI non concernés ici.
 */

import { NextRequest, NextResponse } from "next/server";
import { getAppSession } from "@/lib/getAppSession";
import { isInternalJobAuth } from "@/lib/internal-job-auth";
import prisma from "@/lib/prisma";
import { isJoeySender } from "@/lib/outreach-mail-vps/prompt";

export const maxDuration = 300;

const ALLOWED_ROLES = [
  "CASTING_MANAGER",
  "STRATEGY_PLANNER",
  "HEAD_OF_SALES",
  "BUSINESS_DEVELOPER",
  "ADMIN",
] as const;

async function requireUser(request: NextRequest) {
  const internal = isInternalJobAuth(request);
  if (internal) return { internal: true as const, role: "ADMIN", userId: null };
  const session = await getAppSession(request);
  if (!session?.user) {
    return { error: NextResponse.json({ error: "Non autorisé" }, { status: 401 }) };
  }
  const role = String(session.user.role || "");
  if (!ALLOWED_ROLES.includes(role as (typeof ALLOWED_ROLES)[number])) {
    return {
      error: NextResponse.json(
        { error: "Permissions insuffisantes" },
        { status: 403 }
      ),
    };
  }
  return {
    internal: false as const,
    role,
    userId: String(session.user.id || ""),
  };
}

export async function GET(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if ("error" in auth && auth.error) return auth.error;

    const missionId = String(
      request.nextUrl.searchParams.get("missionId") || ""
    ).trim();
    if (!missionId) {
      return NextResponse.json(
        { error: "missionId requis" },
        { status: 400 }
      );
    }

    const {
      canRunCommercialIntelAgent,
      readMissionCommercialIntel,
    } = await import("@/lib/commercial-intelligence-agent");

    const adminTest =
      String(request.nextUrl.searchParams.get("adminTest") || "")
        .trim()
        .toLowerCase() === "1" ||
      String(request.nextUrl.searchParams.get("adminTest") || "")
        .trim()
        .toLowerCase() === "true";

    const access = canRunCommercialIntelAgent({
      contactMissionId: missionId,
      role: auth.role,
      adminTest,
    });

    const data = await readMissionCommercialIntel(missionId);
    const storedAccess = data.access || access.reason;
    return NextResponse.json({
      agentAvailable: access.allowed,
      accessReason: access.reason,
      commercialIntelligence: data.snapshot,
      liveProgress: data.live,
      savedAt: data.savedAt,
      source: data.source,
      accessStored: data.access,
      fresh: data.fresh,
      testPhaseHumanApprovalRequired:
        storedAccess === "admin_test" ||
        storedAccess === "mission_allowlist" ||
        access.reason === "admin_test" ||
        access.reason === "mission_allowlist",
    });
  } catch (e) {
    console.error("GET /api/casting/commercial-intelligence:", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Erreur" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if ("error" in auth && auth.error) return auth.error;

    const body = await request.json().catch(() => null);
    const missionId = String(body?.contactMissionId || body?.missionId || "").trim();
    const force = Boolean(body?.force);
    const adminTest = Boolean(body?.adminTest);
    const recipientEmails = Array.isArray(body?.recipientEmails)
      ? body.recipientEmails
          .map((e: unknown) => String(e || "").trim().toLowerCase())
          .filter((e: string) => e.includes("@"))
      : [];

    if (!missionId) {
      return NextResponse.json(
        { error: "contactMissionId requis" },
        { status: 400 }
      );
    }

    const {
      canRunCommercialIntelAgent,
      runCommercialIntelligenceAgent,
      snapshotCommercialIntelligence,
      readMissionCommercialIntel,
      persistCommercialIntelOnMission,
      writeCommercialIntelProgress,
      isFreshCommercialIntelOnMission,
      isValidCommercialIntelSnapshot,
    } = await import("@/lib/commercial-intelligence-agent");

    const access = canRunCommercialIntelAgent({
      contactMissionId: missionId,
      role: auth.role,
      adminTest,
    });

    if (!access.allowed) {
      return NextResponse.json(
        {
          error:
            "Commercial Intelligence Agent indisponible (feature flag off). Rapport legacy Leyna uniquement.",
          agentAvailable: false,
          accessReason: access.reason,
          code: "CI_AGENT_DISABLED",
        },
        { status: 403 }
      );
    }

    const mission = await prisma.contactMission.findUnique({
      where: { id: missionId },
      select: {
        id: true,
        marqueId: true,
        talentId: true,
        targetBrand: true,
        clientContacts: true,
        castingResearchSnapshot: true,
        marque: { select: { id: true, nom: true } },
        talent: { select: { id: true, prenom: true, nom: true } },
      },
    });

    if (!mission) {
      return NextResponse.json({ error: "Mission introuvable" }, { status: 404 });
    }
    if (!mission.marqueId || !mission.marque) {
      return NextResponse.json(
        { error: "marqueId manquant sur la mission" },
        { status: 400 }
      );
    }
    if (!mission.talentId || !mission.talent) {
      return NextResponse.json(
        { error: "talent manquant sur la mission" },
        { status: 400 }
      );
    }

    // Joey : pas d’agent Gmail
    try {
      const { resolveIndivAssignedSender } = await import(
        "@/lib/indiv-sales-copy/mission-sender-server"
      );
      const portfolio = await resolveIndivAssignedSender({
        contactMissionId: mission.id,
        marqueId: mission.marqueId,
        strictNoSilentLeynaFallback: true,
      });
      const fromEmail = (portfolio.fromEmail || "").trim().toLowerCase();
      if (isJoeySender(fromEmail) || portfolio.voice === "joey") {
        return NextResponse.json(
          {
            error:
              "Compte Joey — cold prospecting, Commercial Intelligence Gmail non applicable.",
            code: "JOEY_COLD",
            agentAvailable: true,
            accessReason: access.reason,
          },
          { status: 400 }
        );
      }
    } catch {
      /* si résolution échoue, on laisse l’agent gérer */
    }

    const existingSnap =
      mission.castingResearchSnapshot &&
      typeof mission.castingResearchSnapshot === "object" &&
      !Array.isArray(mission.castingResearchSnapshot)
        ? (mission.castingResearchSnapshot as Record<string, unknown>)
        : {};

    if (
      !force &&
      isFreshCommercialIntelOnMission(existingSnap) &&
      isValidCommercialIntelSnapshot(existingSnap.commercialIntelligence)
    ) {
      const data = await readMissionCommercialIntel(missionId);
      return NextResponse.json({
        reused: true,
        agentAvailable: true,
        accessReason: access.reason,
        commercialIntelligence: data.snapshot,
        savedAt: data.savedAt,
        source: data.source,
        fresh: true,
      });
    }

    const brandName =
      String(mission.marque.nom || mission.targetBrand || "").trim() ||
      "Marque";
    const talentName =
      `${mission.talent.prenom || ""} ${mission.talent.nom || ""}`.trim() ||
      "Talent";

    let emails = recipientEmails;
    if (emails.length === 0 && Array.isArray(mission.clientContacts)) {
      emails = (mission.clientContacts as Array<{ email?: string }>)
        .map((c) => String(c.email || "").trim().toLowerCase())
        .filter((e) => e.includes("@"));
    }

    await writeCommercialIntelProgress(missionId, {
      step: "cache_check",
      label: "Démarrage analyse commerciale",
      detail: brandName,
      brandName,
    });

    let lastProgressWrite = 0;
    const intel = await runCommercialIntelligenceAgent({
      marqueId: mission.marqueId,
      brandName,
      talentId: mission.talentId,
      talentName,
      recipientEmails: emails,
      contactMissionId: mission.id,
      force,
      onProgress: async (p) => {
        const now = Date.now();
        if (now - lastProgressWrite < 700) return;
        lastProgressWrite = now;
        await writeCommercialIntelProgress(missionId, {
          step: p.step,
          label: p.label,
          detail: p.detail ?? null,
          brandName,
        });
      },
    });

    const snapshot = snapshotCommercialIntelligence(intel, {
      missionRecipientEmails: emails,
    }) as Record<string, unknown>;
    await persistCommercialIntelOnMission({
      contactMissionId: missionId,
      snapshot,
      accessReason: access.reason,
    });

    return NextResponse.json({
      reused: false,
      agentAvailable: true,
      accessReason: access.reason,
      commercialIntelligence: snapshot,
      savedAt: new Date().toISOString(),
      source: "commercial-intel-agent",
      fresh: true,
      suspendProspecting: intel.suspendProspecting,
      suspendReason: intel.suspendReason,
      decision: intel.context.decision,
    });
  } catch (e) {
    console.error("POST /api/casting/commercial-intelligence:", e);
    return NextResponse.json(
      {
        error: e instanceof Error ? e.message : "Analyse commerciale impossible",
        code: "CI_AGENT_FAILED",
      },
      { status: 500 }
    );
  }
}
