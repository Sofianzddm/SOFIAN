/**
 * Patch snapshot BMW en place : faits Clarisse, canSend, volumes scoped.
 * Pas de rescan agent / pas de LLM.
 */
import { PrismaClient } from "@prisma/client";
import { readGmailThread, countGmailMessages } from "../src/lib/gmail";
import {
  extractVerifiedStrategicOpportunities,
  mergeVerifiedStrategicOpportunities,
  siblingBrandQueryExclusion,
  brandLineScopeNote,
} from "../src/lib/commercial-intelligence-agent/strategic-facts";
import { computeCommercialSendGates } from "../src/lib/commercial-intelligence-agent/send-gates";

const MAILBOX = "leyna@glowupagence.fr";
const MISSION = "cmx3gaqwf0044l308wjvg22uv";
const THREAD = "1a2307e85f27fbb7";
const prisma = new PrismaClient();

async function main() {
  const th = await readGmailThread({
    mailboxEmail: MAILBOX,
    threadId: THREAD,
    maxBodyChars: 2200,
  });
  const fakeThread = {
    threadId: th.threadId,
    subject: th.subject,
    messageCount: th.messages.length,
    excerpt: "",
    hasClientReply: true,
    messageIds: th.messages.map((m) => m.id),
    bucket: "inbound_strategic",
    payload: {
      messages: th.messages.map((m) => ({
        id: m.id,
        from: m.from,
        date: m.date,
        subject: m.subject,
        body: m.body,
        isOwn: m.isOwn,
        isAutoReply: false,
      })),
    },
  };
  const facts = extractVerifiedStrategicOpportunities(
    [fakeThread as any],
    "BMW"
  );

  const sibling = siblingBrandQueryExclusion("BMW");
  const base = sibling ? ` ${sibling}` : "";
  const [out365, out30] = await Promise.all([
    countGmailMessages({
      mailboxEmail: MAILBOX,
      query: `to:@bmw.com newer_than:365d${base} -in:spam -in:trash`,
    }),
    countGmailMessages({
      mailboxEmail: MAILBOX,
      query: `to:@bmw.com newer_than:30d${base} -in:spam -in:trash`,
    }),
  ]);

  const mission = await prisma.contactMission.findUnique({
    where: { id: MISSION },
    select: { castingResearchSnapshot: true },
  });
  const snap = {
    ...((mission?.castingResearchSnapshot as Record<string, unknown>) || {}),
  };
  const ci = { ...(snap.commercialIntelligence as any) };

  // Reset inbound to LLM base then merge (évite doubles)
  // On merge sur l’état actuel — dedupeTexts gère les doublons.
  ci.global = mergeVerifiedStrategicOpportunities(ci.global, facts);
  ci.context = mergeVerifiedStrategicOpportunities(ci.context, facts);

  if (ci.volumeMetrics) {
    ci.volumeMetrics = {
      ...ci.volumeMetrics,
      outbound365d: out365.count,
      outbound30d: out30.count,
      scopeQuery: `(from:@bmw.com OR to:@bmw.com) ${sibling}`.trim(),
      scopeNote: brandLineScopeNote("BMW"),
    };
  }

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
    hasSendableRecipient: false,
  });
  ci.sendGates = gates;
  ci.canDraft = gates.canDraft;
  ci.canSend = gates.canSend;
  ci.hasSendableRecipient = false;
  ci.commerciallyEligible = gates.commerciallyEligible;
  ci.requiresHumanApproval = gates.requiresHumanApproval;
  ci.blockingReasons = gates.blockingReasons;

  // Limitation entity scope si absente
  const note = brandLineScopeNote("BMW");
  for (const side of ["global", "context"] as const) {
    const lim = [...(ci[side]?.limitations || [])];
    if (note && !lim.some((l: string) => /MINI|Motorrad|Scope volumes/i.test(l))) {
      lim.push(note);
      ci[side] = { ...ci[side], limitations: lim };
    }
  }

  snap.commercialIntelligence = ci;
  snap.commercialIntelligenceSavedAt = new Date().toISOString();
  await prisma.contactMission.update({
    where: { id: MISSION },
    data: { castingResearchSnapshot: snap as any },
  });

  console.log(
    JSON.stringify(
      {
        facts: facts.map((f) => ({
          id: f.messageId,
          line: f.brandLine,
          summary: f.summary.slice(0, 140),
        })),
        inboundStrategic: (ci.global.inboundOpportunities || []).filter(
          (x: string) => /1a23bc|2027|visio|Motorrad|MINI/i.test(x)
        ),
        canSend: ci.canSend,
        hasSendableRecipient: ci.hasSendableRecipient,
        out365scoped: out365.count,
        scopeNote: note,
      },
      null,
      2
    )
  );
}

main().finally(() => prisma.$disconnect());
