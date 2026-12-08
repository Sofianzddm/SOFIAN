import { searchGmailMessages, readGmailThread } from "../src/lib/gmail";
import {
  extractVerifiedStrategicOpportunities,
  mergeVerifiedStrategicOpportunities,
} from "../src/lib/commercial-intelligence-agent/strategic-facts";
import { PrismaClient } from "@prisma/client";

const MAILBOX = "leyna@glowupagence.fr";
const PINNED = "1a23bc039a4fb276";
const MISSION = "cmx3gaqwf0044l308wjvg22uv";
const prisma = new PrismaClient();

async function main() {
  const s = await searchGmailMessages({
    mailboxEmail: MAILBOX,
    query: `BMW (recommandation OR 2027 OR visio) (janvier OR février OR pret OR prêt) -in:spam -in:trash`,
    maxResults: 15,
  });
  console.log(
    "hits",
    s.messages.map((m) => ({
      id: m.id,
      thr: m.threadId,
      subj: m.subject.slice(0, 90),
      from: m.from.slice(0, 50),
      date: m.date,
    }))
  );

  let facts: ReturnType<typeof extractVerifiedStrategicOpportunities> = [];
  const seen = new Set<string>();
  for (const m of s.messages) {
    if (!m.threadId || seen.has(m.threadId)) continue;
    seen.add(m.threadId);
    const th = await readGmailThread({
      mailboxEmail: MAILBOX,
      threadId: m.threadId,
      maxBodyChars: 2200,
    });
    const pinned = th.messages.find((x) => x.id === PINNED);
    const strategic = th.messages.find((x) =>
      /recommandation|2027|visio/i.test(`${x.subject} ${x.body}`)
    );
    if (!pinned && !strategic) continue;
    console.log(
      JSON.stringify(
        {
          threadId: th.threadId,
          subject: th.subject,
          pinned: pinned
            ? {
                id: pinned.id,
                from: pinned.from,
                body: String(pinned.body || "").replace(/\s+/g, " ").slice(0, 600),
              }
            : null,
          strategicId: strategic?.id,
        },
        null,
        2
      )
    );
    const fakeThread = {
      threadId: th.threadId,
      subject: th.subject,
      messageCount: th.messages.length,
      excerpt: "",
      hasClientReply: true,
      messageIds: th.messages.map((x) => x.id),
      bucket: "inbound_strategic",
      payload: {
        messages: th.messages.map((x) => ({
          id: x.id,
          from: x.from,
          date: x.date,
          subject: x.subject,
          body: x.body,
          isOwn: x.isOwn,
          isAutoReply: false,
        })),
      },
    };
    facts = extractVerifiedStrategicOpportunities([fakeThread as any], "BMW");
    if (facts.some((f) => f.messageId === PINNED) || facts.length) break;
  }

  console.log("facts", JSON.stringify(facts, null, 2));

  if (facts.length) {
    const mission = await prisma.contactMission.findUnique({
      where: { id: MISSION },
      select: { castingResearchSnapshot: true },
    });
    const snap = {
      ...((mission?.castingResearchSnapshot as Record<string, unknown>) || {}),
    };
    const ci = { ...(snap.commercialIntelligence as any) };
    ci.global = mergeVerifiedStrategicOpportunities(ci.global, facts);
    ci.context = mergeVerifiedStrategicOpportunities(ci.context, facts);
    snap.commercialIntelligence = ci;
    snap.commercialIntelligenceSavedAt = new Date().toISOString();
    await prisma.contactMission.update({
      where: { id: MISSION },
      data: { castingResearchSnapshot: snap as any },
    });
    console.log(
      JSON.stringify(
        {
          merged: true,
          inbound: (ci.global.inboundOpportunities || []).filter((x: string) =>
            /2027|visio|1a23bc|recommandation|f[eé]vrier/i.test(x)
          ),
        },
        null,
        2
      )
    );
  }
}

main().finally(() => prisma.$disconnect());
