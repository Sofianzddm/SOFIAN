/**
 * Re-finalise le snapshot BMW sans rescan Gmail complet.
 * 1 lecture ciblée du message pinné + merge déterministe + gates + volumes scoped.
 */
import { PrismaClient } from "@prisma/client";
import { countGmailMessages, readGmailThread } from "../src/lib/gmail";
import {
  extractVerifiedStrategicOpportunities,
  mergeVerifiedStrategicOpportunities,
  siblingBrandQueryExclusion,
} from "../src/lib/commercial-intelligence-agent/strategic-facts";
import { computeCommercialSendGates } from "../src/lib/commercial-intelligence-agent/send-gates";

const MAILBOX = "leyna@glowupagence.fr";
const prisma = new PrismaClient();
const MISSION = "cmx3gaqwf0044l308wjvg22uv";
const PINNED_MSG = "1a23bc039a4fb276";

async function main() {
  const mission = await prisma.contactMission.findUnique({
    where: { id: MISSION },
    select: { castingResearchSnapshot: true },
  });
  const snap = {
    ...((mission?.castingResearchSnapshot as Record<string, unknown>) || {}),
  };
  const ci = { ...(snap.commercialIntelligence as Record<string, any>) };
  if (!ci?.global) throw new Error("no CI on mission");

  let facts = extractVerifiedStrategicOpportunities([], "BMW");
  try {
    const th = await readGmailThread({
      mailboxEmail: MAILBOX,
      threadId: PINNED_MSG,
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
    facts = extractVerifiedStrategicOpportunities([fakeThread as any], "BMW");
    console.log(
      JSON.stringify(
        {
          threadId: th.threadId,
          msgCount: th.messages.length,
          hasPinned: th.messages.some((m) => m.id === PINNED_MSG),
          facts,
        },
        null,
        2
      )
    );
  } catch (e) {
    console.error("read pinned failed", e instanceof Error ? e.message : e);
  }

  const before = [...(ci.global.inboundOpportunities || [])];
  ci.global = mergeVerifiedStrategicOpportunities(ci.global, facts);
  ci.context = mergeVerifiedStrategicOpportunities(ci.context, facts);

  const sibling = siblingBrandQueryExclusion("BMW");
  const base = sibling ? ` ${sibling}` : "";
  const [out365all, out365scoped, out30scoped] = await Promise.all([
    countGmailMessages({
      mailboxEmail: MAILBOX,
      query: `to:@bmw.com newer_than:365d -in:spam -in:trash`,
    }),
    countGmailMessages({
      mailboxEmail: MAILBOX,
      query: `to:@bmw.com newer_than:365d${base} -in:spam -in:trash`,
    }),
    countGmailMessages({
      mailboxEmail: MAILBOX,
      query: `to:@bmw.com newer_than:30d${base} -in:spam -in:trash`,
    }),
  ]);

  if (ci.volumeMetrics) {
    ci.volumeMetrics = {
      ...ci.volumeMetrics,
      outbound365d: out365scoped.count,
      outbound30d: out30scoped.count,
      scopeQuery: `(from:@bmw.com OR to:@bmw.com) ${sibling}`.trim(),
    };
  }

  // Mission sans clientContacts → pas de destinataire d'envoi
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
  ci.hasSendableRecipient = gates.hasSendableRecipient;
  ci.commerciallyEligible = gates.commerciallyEligible;
  ci.requiresHumanApproval = gates.requiresHumanApproval;
  ci.blockingReasons = gates.blockingReasons;

  snap.commercialIntelligence = ci;
  snap.commercialIntelligenceSavedAt = new Date().toISOString();
  await prisma.contactMission.update({
    where: { id: MISSION },
    data: { castingResearchSnapshot: snap as any },
  });

  console.log(
    JSON.stringify(
      {
        ok: true,
        factsMerged: facts.length,
        inboundBeforeSample: before.slice(0, 2),
        inboundAfterSample: (ci.global.inboundOpportunities || []).slice(0, 5),
        hasPinnedFact: JSON.stringify(ci.global.inboundOpportunities || []).includes(
          PINNED_MSG
        ),
        has2027Reco: /recommandation.{0,40}2027|2027.{0,40}recommandation/i.test(
          JSON.stringify(ci.global.inboundOpportunities || [])
        ),
        hasVisioJan: /visio|janvier/i.test(
          JSON.stringify(ci.global.inboundOpportunities || [])
        ),
        volume: {
          out365all: out365all.count,
          out365bmwScoped: out365scoped.count,
          out30bmwScoped: out30scoped.count,
        },
        canSend: ci.canSend,
        hasSendableRecipient: ci.hasSendableRecipient,
        blocking: ci.blockingReasons,
      },
      null,
      2
    )
  );
}

main().finally(() => prisma.$disconnect());
