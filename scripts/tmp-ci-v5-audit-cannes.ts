/**
 * Audit technique V5 — perte info message Cannes + métriques Emma.
 * Lecture seule — aucun envoi.
 */
import { PrismaClient } from "@prisma/client";
import { readGmailThread, searchGmailMessages } from "../src/lib/gmail";
import { runCommercialIntelPreflight } from "../src/lib/commercial-intelligence-agent/preflight";

const MSG_ID = "19e2b14351d2023e";
const MAILBOX = "leyna@glowupagence.fr";
const prisma = new PrismaClient();

async function main() {
  const brand = await prisma.marque.findFirst({
    where: {
      OR: [
        { nom: { contains: "Redbull", mode: "insensitive" } },
        { nom: { contains: "Red Bull", mode: "insensitive" } },
      ],
    },
    select: { id: true, nom: true },
  });
  if (!brand) throw new Error("Redbull missing");
  const talent = await prisma.talent.findFirst({
    where: {
      prenom: { contains: "Arthur", mode: "insensitive" },
      nom: { contains: "Garcia", mode: "insensitive" },
    },
    select: { id: true, prenom: true, nom: true },
  });

  const may = await searchGmailMessages({
    mailboxEmail: MAILBOX,
    query: `(from:@redbull.com OR to:@redbull.com) after:2026/05/14 before:2026/05/16`,
    maxResults: 30,
  });
  const mayHit = may.messages.find((m) => m.id === MSG_ID);
  console.log(
    "may15 hits",
    JSON.stringify(
      may.messages.map((m) => ({
        id: m.id,
        thr: m.threadId,
        date: m.date,
        from: (m.from || "").slice(0, 50),
        subj: (m.subject || "").slice(0, 70),
      })),
      null,
      2
    )
  );

  let fullMsg: Record<string, unknown> | null = null;
  if (mayHit?.threadId) {
    const th = await readGmailThread({
      mailboxEmail: MAILBOX,
      threadId: mayHit.threadId,
      maxBodyChars: 5000,
    });
    const m = th.messages.find((x) => x.id === MSG_ID);
    const last = th.messages[th.messages.length - 1];
    fullMsg = m
      ? {
          id: m.id,
          from: m.from,
          to: m.to,
          cc: m.cc,
          date: m.date,
          isOwn: m.isOwn,
          bodyLen: m.body.length,
          body: m.body.slice(0, 1200),
          subject: m.subject,
          threadId: th.threadId,
          threadMsgCount: th.messages.length,
          lastMsg: {
            id: last?.id,
            from: last?.from,
            date: last?.date,
            isOwn: last?.isOwn,
            body: String(last?.body || "").slice(0, 240),
          },
          allIds: th.messages.map((x) => x.id),
        }
      : { missingInThread: true, threadId: mayHit.threadId };
  }

  const dossier = await runCommercialIntelPreflight({
    marqueId: brand.id,
    brandName: brand.nom,
    talentId: talent?.id || null,
    talentName: talent ? `${talent.prenom} ${talent.nom}` : "Arthur Garcia",
    recipientEmails: ["emma.kayser@redbull.com"],
  });

  const msgInHits = dossier.searchHits.some((h) => h.id === MSG_ID);
  let threadContaining: Record<string, unknown> | null = null;
  let payloadMsg: Record<string, unknown> | null = null;
  for (const t of dossier.threads) {
    if ((t.messageIds || []).includes(MSG_ID)) {
      const payload = t.payload as {
        messages?: Array<Record<string, unknown>>;
      };
      const messages = payload?.messages || [];
      const m = messages.find((x) => x.id === MSG_ID);
      threadContaining = {
        threadId: t.threadId,
        bucket: t.bucket,
        subject: t.subject,
        messageCount: t.messageCount,
        excerptLen: t.excerpt.length,
        payloadMsgCount: messages.length,
        messageIdsCount: (t.messageIds || []).length,
        inExcerptPayload: Boolean(m),
      };
      if (m) {
        payloadMsg = {
          id: m.id,
          from: m.from,
          to: m.to,
          date: m.date,
          isOwn: m.isOwn,
          bodyLen: String(m.body || "").length,
          body: String(m.body || "").slice(0, 600),
        };
      } else {
        payloadMsg = {
          missingFromTop6Excerpt: true,
          payloadIds: messages.map((x) => x.id),
        };
      }
    }
  }

  const emma = dossier.recipientPressure.find((r) =>
    (r.email || "").includes("emma.kayser")
  );

  console.log(
    JSON.stringify(
      {
        fullMsg,
        preflight: {
          tier: dossier.tier,
          threadsRead: dossier.threads.length,
          messagesInPayloads: dossier.threads.reduce(
            (s, t) =>
              s +
              (((t.payload as { messages?: unknown[] })?.messages || [])
                .length || 0),
            0
          ),
          messageIdsTotal: dossier.threads.reduce(
            (s, t) => s + (t.messageIds || []).length,
            0
          ),
          msgInHits,
          msgInThreads: Boolean(threadContaining),
          threadContaining,
          payloadMsg,
          compactHasCannes: /cannes|canette/i.test(dossier.compactText),
          compactHasMsgId: dossier.compactText.includes(MSG_ID),
          buckets: dossier.threads.map((t) => `${t.bucket}:${t.threadId.slice(0, 12)}`),
        },
        emmaPressure: emma || null,
        counts: dossier.counts,
      },
      null,
      2
    )
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
