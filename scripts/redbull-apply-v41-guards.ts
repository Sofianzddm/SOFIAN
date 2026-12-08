/**
 * Applique les garde-fous V4.1 (gifting/budget/négo) sur le snapshot Red Bull
 * sans rescan Gmail / sans LLM.
 */
import { PrismaClient } from "@prisma/client";
import { createToolCounters } from "../src/lib/commercial-intelligence-agent/tools";
import { enforceAnalysisGuards } from "../src/lib/commercial-intelligence-agent/sanitize";
import { computeCommercialSendGates } from "../src/lib/commercial-intelligence-agent/send-gates";

const MISSION = "cmx3gbufp003ljm08cif6hvsp";
const prisma = new PrismaClient();

async function main() {
  const m = await prisma.contactMission.findUnique({
    where: { id: MISSION },
    select: { castingResearchSnapshot: true },
  });
  const snap = {
    ...((m?.castingResearchSnapshot as Record<string, unknown>) || {}),
  };
  const ci = { ...(snap.commercialIntelligence as any) };
  if (!ci?.global) throw new Error("no CI");

  const counters = createToolCounters(100, 5);
  for (const id of ci.metrics?.verifiedThreadIds || []) {
    counters.uniqueThreadIdsRead.add(String(id));
  }
  for (const id of ci.metrics?.verifiedMessageIds || []) {
    counters.uniqueMessageIdsRead.add(String(id));
  }

  ci.global = enforceAnalysisGuards(ci.global, counters, {
    brandName: "Redbull",
  });
  ci.context = enforceAnalysisGuards(ci.context, counters, {
    brandName: "Redbull",
  });

  const gates = computeCommercialSendGates({
    decision: ci.context?.decision || ci.global?.decision,
    commercialPressure:
      ci.context?.commercialPressure || ci.global?.commercialPressure,
    scanStatus: ci.context?.scanStatus || ci.global?.scanStatus,
    suspendProspecting: ci.suspendProspecting,
    optOutSignals: [
      ...(ci.global?.optOutSignals || []),
      ...(ci.context?.optOutSignals || []),
    ],
    lastOutboundAt:
      ci.global?.lastOutboundAt || ci.context?.lastOutboundAt || null,
    recipientLastOutboundAt: ci.volumeMetrics?.recipients
      ?.map((r: { lastOutboundAt?: string | null }) => r.lastOutboundAt)
      .filter(Boolean)
      .sort()
      .at(-1),
    hasSendableRecipient: Boolean(ci.hasSendableRecipient),
    cooldownDays: 14,
  });
  // Preserve existing cooldown if richer
  if (ci.sendGates?.cooldownUntil && !gates.cooldownUntil) {
    gates.cooldownUntil = ci.sendGates.cooldownUntil;
    gates.requiresHumanApproval = true;
    gates.canSend = false;
    if (!gates.blockingReasons.some((b) => /cooldown/i.test(b))) {
      gates.blockingReasons.push(
        `Cooldown pression élevée jusqu’au ${new Date(
          gates.cooldownUntil
        ).toLocaleDateString("fr-FR")}`
      );
    }
  }
  ci.sendGates = gates;
  ci.canDraft = gates.canDraft;
  ci.canSend = gates.canSend;
  ci.requiresHumanApproval = gates.requiresHumanApproval;
  ci.blockingReasons = gates.blockingReasons;
  ci.cooldownUntil = gates.cooldownUntil;

  snap.commercialIntelligence = ci;
  await prisma.contactMission.update({
    where: { id: MISSION },
    data: { castingResearchSnapshot: snap as any },
  });

  console.log(
    JSON.stringify(
      {
        giftings: ci.global.confirmedGiftingCollaborations,
        budgets: ci.global.historicalBudgetConstraints,
        negociations: ci.global.activeNegotiations,
        unanswered: (ci.global.unansweredClientRequests || []).slice(0, 5),
        canSend: ci.canSend,
        cooldownUntil: ci.cooldownUntil,
      },
      null,
      2
    )
  );
}

main().finally(() => prisma.$disconnect());
