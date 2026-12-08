import prisma from "@/lib/prisma";
import {
  countGmailMessages,
  readGmailThread,
  searchGmailMessages,
} from "@/lib/gmail";
import { PORTFOLIO_FALLBACK_FROM_EMAIL } from "@/lib/marque-portfolio";
import { SUBMIT_ANALYSIS_JSON_SCHEMA } from "./schema";
import type { CommercialIntelAnalysis } from "./types";
import { parseCommercialIntelAnalysis } from "./schema";

export const COMMERCIAL_INTEL_MAILBOX = PORTFOLIO_FALLBACK_FROM_EMAIL; // leyna@…

/** Compteurs backend — uniques vs cumulés, partagés global+context. */
export type ToolCounters = {
  searchesCumulative: number;
  countsCumulative: number;
  messagesListedCumulative: number;
  messagesReadCumulative: number;
  threadsReadCumulative: number;
  /** Uniques (taille des sets) — source de vérité métriques. */
  searches: number;
  messagesListed: number;
  messagesRead: number;
  threadsRead: number;
  uniqueMessageIdsListed: Set<string>;
  uniqueMessageIdsRead: Set<string>;
  uniqueThreadIdsRead: Set<string>;
  uniqueSearchQueries: Set<string>;
  /** Cache threadId → payload compact (preflight + lectures) pour re-servir sans re-fetch. */
  threadPayloadCache: Map<string, unknown>;
  maxMessagesRead: number;
  maxCounts: number;
};

export function createToolCounters(
  maxMessagesRead: number,
  maxCounts = 6
): ToolCounters {
  return {
    searchesCumulative: 0,
    countsCumulative: 0,
    messagesListedCumulative: 0,
    messagesReadCumulative: 0,
    threadsReadCumulative: 0,
    searches: 0,
    messagesListed: 0,
    messagesRead: 0,
    threadsRead: 0,
    uniqueMessageIdsListed: new Set(),
    uniqueMessageIdsRead: new Set(),
    uniqueThreadIdsRead: new Set(),
    uniqueSearchQueries: new Set(),
    threadPayloadCache: new Map(),
    maxMessagesRead,
    maxCounts,
  };
}

function syncUniqueSizes(c: ToolCounters) {
  c.searches = c.uniqueSearchQueries.size;
  c.messagesListed = c.uniqueMessageIdsListed.size;
  c.messagesRead = c.uniqueMessageIdsRead.size;
  c.threadsRead = c.uniqueThreadIdsRead.size;
}

/** Déclarations tools Responses API. */
export function buildCommercialIntelToolDefs(opts?: {
  omitCrmTalent?: boolean;
}) {
  const tools = [
    {
      type: "function" as const,
      name: "search_gmail",
      description:
        "Recherche Gmail avancée (syntaxe q) sur la boîte Leyna. Paginer via pageToken. Préférer ceci + read_gmail_thread aux counts répétés.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: { type: "string" },
          maxResults: { type: "number" },
          pageToken: { type: ["string", "null"] },
        },
      },
    },
    {
      type: "function" as const,
      name: "read_gmail_thread",
      description:
        "Lit une conversation Gmail par threadId. Si déjà lue (preflight), renvoie d’abord un stub (ids + faits). forceReload=true pour les corps complets ; messageId pour un message précis.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["threadId"],
        properties: {
          threadId: { type: "string" },
          forceReload: {
            type: ["boolean", "null"],
            description:
              "true = renvoyer les corps complets (cache local si dispo, sinon Gmail). Liberté d’investigation conservée.",
          },
          messageId: {
            type: ["string", "null"],
            description:
              "Si fourni : renvoyer ce message en entier (depuis cache ou Gmail) sans tout le fil.",
          },
        },
      },
    },
    {
      type: "function" as const,
      name: "count_gmail_messages",
      description:
        "Compte exact dédupliqué. À utiliser avec parcimonie (max ~4 queries stratégiques). Ne jamais estimer.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: { type: "string" },
        },
      },
    },
    {
      type: "function" as const,
      name: "get_brand_contacts",
      description:
        "Contacts CRM, domaines, marchés et restrictions commerciales de la marque.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["brandId"],
        properties: {
          brandId: { type: "string" },
        },
      },
    },
    {
      type: "function" as const,
      name: "get_talent_profile",
      description:
        "Profil talent (réseaux, stats, niches, liens) pour contextualiser l'analyse.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["talentId"],
        properties: {
          talentId: { type: "string" },
        },
      },
    },
    {
      type: "function" as const,
      name: "submit_analysis",
      description:
        "Soumet la synthèse commerciale structurée finale. À appeler une seule fois quand l'analyse est terminée.",
      parameters: SUBMIT_ANALYSIS_JSON_SCHEMA,
    },
  ];
  if (opts?.omitCrmTalent) {
    return tools.filter(
      (t) => t.name !== "get_brand_contacts" && t.name !== "get_talent_profile"
    );
  }
  return tools;
}

function assertLeynaOnly() {
  return COMMERCIAL_INTEL_MAILBOX;
}

/** Retire signatures, disclaimers, et historiques cités pour réduire les tokens. */
export function compactMailBody(raw: string, maxChars = 1400): string {
  let t = String(raw || "").replace(/\r/g, "");
  // Coupures classiques de reply / forward
  t = t.split(/\nOn .+ wrote:\n/i)[0] || t;
  t = t.split(/\nLe .+ a écrit\s*:/i)[0] || t;
  t = t.split(/\n-----Original Message-----/i)[0] || t;
  t = t.split(/\nFrom:\s.+\nSent:\s/i)[0] || t;
  // Signature / disclaimer
  t = t.split(/\n--\s*\n/)[0] || t;
  t = t.split(/\n_{5,}\n/)[0] || t;
  t = t.replace(
    /Ce message et toutes les pi[eè]ces jointes[\s\S]{0,800}$/i,
    ""
  );
  t = t.replace(
    /This (e-?mail|message)[\s\S]{0,200}confidential[\s\S]{0,600}$/i,
    ""
  );
  t = t.replace(
    /Disclaimer[\s\S]{0,600}$/i,
    ""
  );
  t = t.replace(/\n{3,}/g, "\n\n").trim();
  return t.slice(0, maxChars);
}

/** Enregistre les lectures preflight dans les compteurs (sources vérifiées). */
export function seedCountersFromPreflight(
  counters: ToolCounters,
  threadIds: string[],
  messageIds: string[],
  listedIds: string[],
  countsDone: number,
  threadPayloads?: Array<{ threadId: string; payload: unknown }>
) {
  for (const id of threadIds) {
    if (id) counters.uniqueThreadIdsRead.add(id);
  }
  for (const id of messageIds) {
    if (id) counters.uniqueMessageIdsRead.add(id);
  }
  for (const id of listedIds) {
    if (id) counters.uniqueMessageIdsListed.add(id);
  }
  for (const row of threadPayloads || []) {
    if (row.threadId) counters.threadPayloadCache.set(row.threadId, row.payload);
  }
  counters.countsCumulative += Math.max(0, countsDone);
  counters.threadsReadCumulative += threadIds.filter(Boolean).length;
  counters.messagesReadCumulative += messageIds.filter(Boolean).length;
  counters.messagesListedCumulative += listedIds.filter(Boolean).length;
  syncUniqueSizes(counters);
}

export async function executeCommercialIntelTool(
  name: string,
  argsRaw: unknown,
  counters: ToolCounters
): Promise<{ ok: boolean; result: unknown; summary: string }> {
  const args =
    argsRaw && typeof argsRaw === "object"
      ? (argsRaw as Record<string, unknown>)
      : {};

  try {
    if (name === "search_gmail") {
      const mailbox = assertLeynaOnly();
      const query = String(args.query || "").trim();
      if (!query) {
        return {
          ok: false,
          result: { error: "query requis" },
          summary: "search empty",
        };
      }
      counters.searchesCumulative += 1;
      counters.uniqueSearchQueries.add(query.toLowerCase());
      const page = await searchGmailMessages({
        mailboxEmail: mailbox,
        query,
        maxResults: Math.min(40, Number(args.maxResults) || 30),
        pageToken: args.pageToken ? String(args.pageToken) : null,
      });
      counters.messagesListedCumulative += page.messages.length;
      for (const m of page.messages) {
        if (m.id) counters.uniqueMessageIdsListed.add(m.id);
      }
      syncUniqueSizes(counters);
      // Déduplique par threadId : 1 hit représentatif / thread
      const seenThreads = new Set<string>();
      const deduped: typeof page.messages = [];
      for (const m of page.messages) {
        if (m.threadId && seenThreads.has(m.threadId)) continue;
        if (m.threadId) seenThreads.add(m.threadId);
        deduped.push(m);
      }
      return {
        ok: true,
        result: {
          messages: deduped.slice(0, 20).map((m) => ({
            id: m.id,
            threadId: m.threadId,
            date: m.date,
            from: m.from.slice(0, 80),
            to: m.to.slice(0, 80),
            subject: m.subject.slice(0, 100),
            snippet: m.snippet.slice(0, 120),
          })),
          threadsUniqueInPage: seenThreads.size,
          nextPageToken: page.nextPageToken,
          resultSizeEstimate: page.resultSizeEstimate,
        },
        summary: `search « ${query.slice(0, 60)} » → ${deduped.length} thr/${page.messages.length} msgs${
          page.nextPageToken ? " +page" : ""
        }`,
      };
    }

    if (name === "read_gmail_thread") {
      const mailbox = assertLeynaOnly();
      const threadId = String(args.threadId || "").trim();
      if (!threadId) {
        return {
          ok: false,
          result: { error: "threadId requis" },
          summary: "read missing id",
        };
      }
      if (counters.uniqueMessageIdsRead.size >= counters.maxMessagesRead) {
        return {
          ok: false,
          result: {
            error: `Limite messages uniques lus atteinte (${counters.maxMessagesRead})`,
          },
          summary: "read capped",
        };
      }
      const forceReload = Boolean(
        (args as { forceReload?: boolean }).forceReload
      );
      const wantMessageId = String(
        (args as { messageId?: string | null }).messageId || ""
      ).trim();

      // Déjà en cache preflight :
      // - défaut = stub (ids + faits) pour ne pas ré-injecter les corps
      // - messageId / forceReload = profondeur d’investigation à la demande
      if (counters.threadPayloadCache.has(threadId)) {
        const cached = counters.threadPayloadCache.get(threadId) as {
          threadId?: string;
          subject?: string;
          messageCount?: number;
          messages?: Array<{
            id?: string;
            from?: string;
            to?: string;
            cc?: string;
            date?: string | null;
            subject?: string;
            body?: string;
            isOwn?: boolean;
            isBounce?: boolean;
            isAutoReply?: boolean;
          }>;
          fromPreflight?: boolean;
        };
        const msgs = cached?.messages || [];
        if (wantMessageId) {
          const m = msgs.find((x) => x.id === wantMessageId);
          if (m) {
            return {
              ok: true,
              result: {
                threadId,
                subject: cached?.subject || "",
                fromCache: true,
                message: {
                  id: m.id,
                  from: m.from,
                  to: m.to,
                  cc: m.cc,
                  date: m.date,
                  subject: m.subject,
                  isOwn: m.isOwn,
                  body: m.body,
                },
                note: "Message demandé renvoyé en entier depuis le cache local (pas de nouvel appel Gmail).",
              },
              summary: `read msg ${wantMessageId.slice(0, 12)}… cache`,
            };
          }
          // message absent du cache → bascule lecture Gmail ci-dessous
        } else if (forceReload) {
          return {
            ok: true,
            result: {
              ...cached,
              fromCache: true,
              forceReload: true,
              note: "Corps complets depuis cache local (forceReload) — pas de nouvel appel Gmail.",
            },
            summary: `read cache-full ${threadId.slice(0, 12)}…`,
          };
        } else {
          const strategicRe =
            /opportun|recommandation|2027|visio|rendez[- ]?vous|pr[eê]t|loan|gift|gifting|f[eé]vrier|janvier|motorrad|mini/i;
          const factRefs = msgs
            .filter((m) =>
              strategicRe.test(`${m.subject || ""} ${m.body || ""}`)
            )
            .slice(-4)
            .map((m) => {
              const body = String(m.body || "").replace(/\s+/g, " ");
              const facts: string[] = [];
              if (/recommandation/i.test(body) && /2027|2026/i.test(body)) {
                facts.push("recommandation 2027 en construction");
              }
              if (/visio/i.test(body) && /janvier/i.test(body)) {
                facts.push("visio début janvier");
              }
              if (/pr[eê]t/i.test(body) && /f[eé]vrier|janvier/i.test(body)) {
                facts.push("prêts jusqu’à début février");
              }
              if (/motorrad/i.test(`${m.subject || ""} ${body}`)) {
                facts.push("ligne BMW Motorrad");
              }
              if (/\bmini\b/i.test(`${m.subject || ""} ${body}`)) {
                facts.push("ligne MINI");
              }
              return {
                messageId: m.id,
                from: String(m.from || "").slice(0, 60),
                date: m.date,
                facts:
                  facts.length > 0
                    ? facts
                    : ["signal stratégique — forceReload ou messageId pour le corps"],
              };
            });
          return {
            ok: true,
            result: {
              threadId,
              subject: cached?.subject || "",
              messageCount: cached?.messageCount || 0,
              fromCache: true,
              fromPreflight: Boolean(cached?.fromPreflight),
              note: "Déjà lu — référence par messageId + faits. Appeler avec forceReload=true ou messageId=<id> pour le corps original.",
              factRefs,
              messageIds: msgs.map((m) => m.id).filter(Boolean).slice(0, 16),
            },
            summary: `read cache-stub ${threadId.slice(0, 12)}…`,
          };
        }
      }
      const thread = await readGmailThread({
        mailboxEmail: mailbox,
        threadId,
        maxBodyChars: 2200,
      });
      counters.threadsReadCumulative += 1;
      counters.uniqueThreadIdsRead.add(threadId);
      counters.messagesReadCumulative += thread.messages.length;
      for (const m of thread.messages) {
        if (m.id) counters.uniqueMessageIdsRead.add(m.id);
      }
      syncUniqueSizes(counters);
      // Derniers messages chrono + pin opportunités stratégiques + sample IN — max 8.
      const chronological = [...thread.messages].sort((a, b) => {
        const ta = a.date ? Date.parse(a.date) : 0;
        const tb = b.date ? Date.parse(b.date) : 0;
        return ta - tb;
      });
      const lastChrono = chronological.slice(-4);
      const strategicRe =
        /opportun|recommandation|2027|visio|rendez[- ]?vous|pr[eê]t|loan|gift|gifting|f[eé]vrier|janvier/i;
      const strategicPinned = chronological.filter((m) =>
        strategicRe.test(`${m.subject || ""} ${m.body || ""}`)
      );
      const prioritized = [...thread.messages].sort((a, b) => {
        const score = (m: typeof a) =>
          (m.isOwn ? 0 : 2) +
          (m.isBounce ? -2 : 0) +
          (strategicRe.test(`${m.subject || ""} ${m.body || ""}`) ? 4 : 0);
        return score(b) - score(a);
      });
      const picked = new Map<string, (typeof thread.messages)[number]>();
      for (const m of [
        ...strategicPinned.slice(-3),
        ...lastChrono,
        ...prioritized,
      ]) {
        if (!m.id || picked.has(m.id)) continue;
        picked.set(m.id, m);
        if (picked.size >= 8) break;
      }
      const payload = {
        threadId: thread.threadId,
        subject: thread.subject,
        messageCount: thread.messages.length,
        messages: [...picked.values()]
          .sort((a, b) => {
            const ta = a.date ? Date.parse(a.date) : 0;
            const tb = b.date ? Date.parse(b.date) : 0;
            return ta - tb;
          })
          .map((m) => {
            const auto =
              /\b(auto[- ]?reply|automatic reply|out of office|absence du bureau|r[ée]ponse automatique|noreply|no-reply)\b/i.test(
                `${m.subject}\n${m.body}`
              );
            const glowUpCcOnly =
              /@glowupagence\.fr/i.test(m.cc || "") &&
              !/@glowupagence\.fr/i.test(m.to || "");
            return {
              id: m.id,
              from: m.from,
              to: m.to,
              cc: m.cc,
              date: m.date,
              subject: m.subject,
              isOwn: m.isOwn,
              isBounce: m.isBounce,
              isAutoReply: auto,
              glowUpCcOnly,
              body: compactMailBody(m.body, 1200),
            };
          }),
      };
      counters.threadPayloadCache.set(threadId, payload);
      if (wantMessageId) {
        const full = chronological.find((m) => m.id === wantMessageId);
        if (full) {
          return {
            ok: true,
            result: {
              threadId,
              subject: thread.subject,
              fromCache: false,
              message: {
                id: full.id,
                from: full.from,
                to: full.to,
                cc: full.cc,
                date: full.date,
                subject: full.subject,
                isOwn: full.isOwn,
                body: compactMailBody(full.body, 1800),
              },
              note: "Message demandé renvoyé en entier depuis Gmail.",
            },
            summary: `read msg ${wantMessageId.slice(0, 12)}… gmail`,
          };
        }
      }
      return {
        ok: true,
        result: payload,
        summary: `read thread ${threadId.slice(0, 12)}… (${thread.messages.length} msgs)`,
      };
    }

    if (name === "count_gmail_messages") {
      const mailbox = assertLeynaOnly();
      const query = String(args.query || "").trim();
      if (!query) {
        return {
          ok: false,
          result: { error: "query requis" },
          summary: "count empty",
        };
      }
      if (counters.countsCumulative >= counters.maxCounts) {
        return {
          ok: false,
          result: {
            error: `Limite counts atteinte (${counters.maxCounts}). Lis des threads à la place.`,
          },
          summary: "count capped",
        };
      }
      counters.countsCumulative += 1;
      const counted = await countGmailMessages({
        mailboxEmail: mailbox,
        query,
      });
      return {
        ok: true,
        result: counted,
        summary: `count « ${query.slice(0, 50)} » = ${counted.count}${
          counted.truncated ? " (truncated)" : ""
        }`,
      };
    }

    if (name === "get_brand_contacts") {
      const brandId = String(args.brandId || "").trim();
      if (!brandId) {
        return {
          ok: false,
          result: { error: "brandId requis" },
          summary: "crm missing",
        };
      }
      const marque = await prisma.marque.findUnique({
        where: { id: brandId },
        select: {
          id: true,
          nom: true,
          siteWeb: true,
          secteur: true,
          pays: true,
          assignedTo: { select: { prenom: true, nom: true, email: true } },
          contacts: {
            select: {
              prenom: true,
              nom: true,
              email: true,
              poste: true,
              language: true,
              diffusionOptOut: true,
              outreachExcluded: true,
              principal: true,
              perimetre: true,
              localisation: true,
            },
            take: 80,
          },
        },
      });
      if (!marque) {
        return {
          ok: false,
          result: { error: "Marque introuvable" },
          summary: "crm 404",
        };
      }
      return {
        ok: true,
        result: {
          brandId: marque.id,
          brandName: marque.nom,
          website: marque.siteWeb,
          sector: marque.secteur,
          country: marque.pays,
          assignedBd: marque.assignedTo
            ? `${marque.assignedTo.prenom} ${marque.assignedTo.nom}`.trim()
            : null,
          contacts: marque.contacts.map((c) => ({
            name: `${c.prenom || ""} ${c.nom || ""}`.trim(),
            email: c.email,
            role: c.poste,
            language: c.language,
            principal: c.principal,
            market: c.perimetre || c.localisation,
            diffusionOptOut: c.diffusionOptOut,
            outreachExcluded: c.outreachExcluded,
          })),
        },
        summary: `crm ${marque.nom} (${marque.contacts.length} contacts)`,
      };
    }

    if (name === "get_talent_profile") {
      const talentId = String(args.talentId || "").trim();
      if (!talentId) {
        return {
          ok: false,
          result: { error: "talentId requis" },
          summary: "talent missing",
        };
      }
      const talent = await prisma.talent.findUnique({
        where: { id: talentId },
        select: {
          id: true,
          prenom: true,
          nom: true,
          instagram: true,
          tiktok: true,
          youtube: true,
          niches: true,
          presentation: true,
          stats: {
            select: {
              igFollowers: true,
              ttFollowers: true,
            },
          },
        },
      });
      if (!talent) {
        return {
          ok: false,
          result: { error: "Talent introuvable" },
          summary: "talent 404",
        };
      }
      return {
        ok: true,
        result: {
          talentId: talent.id,
          name: `${talent.prenom} ${talent.nom}`.trim(),
          instagram: talent.instagram,
          tiktok: talent.tiktok,
          youtube: talent.youtube,
          niches: talent.niches,
          presentation: String(talent.presentation || "").slice(0, 800),
          igFollowers: talent.stats?.igFollowers ?? null,
          ttFollowers: talent.stats?.ttFollowers ?? null,
        },
        summary: `talent ${talent.prenom} ${talent.nom}`,
      };
    }

    if (name === "submit_analysis") {
      try {
        const parsed = parseCommercialIntelAnalysis(args);
        return {
          ok: true,
          result: parsed,
          summary: `submit decision=${parsed.decision} status=${parsed.scanStatus}`,
        };
      } catch (e) {
        const { softParseSubmittedAnalysis } = await import("./finalize");
        const brandId = String(
          (args as { brandId?: string })?.brandId || ""
        );
        const soft = softParseSubmittedAnalysis(args, brandId || "unknown");
        if (soft) {
          return {
            ok: true,
            result: soft,
            summary: `submit soft-parse decision=${soft.decision} status=${soft.scanStatus}`,
          };
        }
        const msg = e instanceof Error ? e.message : String(e);
        return {
          ok: false,
          result: { error: `submit_analysis invalide: ${msg.slice(0, 400)}` },
          summary: "submit validation failed",
        };
      }
    }

    return {
      ok: false,
      result: { error: `Outil inconnu: ${name}` },
      summary: `unknown ${name}`,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, result: { error: msg }, summary: `${name} error` };
  }
}

export type { CommercialIntelAnalysis };
