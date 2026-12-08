/**
 * Preflight Gmail/CRM côté backend — zéro LLM (V5).
 * - Premier échange historique systématique
 * - Priorité inbound (casting / invitations)
 * - Si peu d'inbound → lecture de tous les fils entrants
 * - Probe pitch talent (nom / prénom / social) — sans règles marque-spécifiques
 * - Volumes 7/30/90/365 + pression par destinataire
 * - Signaux auto-reply / CC / intermédiaires
 */

import prisma from "@/lib/prisma";
import {
  countGmailMessages,
  readGmailThread,
  searchGmailMessages,
  type GmailSearchHit,
  type GmailThreadMessage,
} from "@/lib/gmail";
import { COMMERCIAL_INTEL_MAILBOX, compactMailBody } from "./tools";
import {
  isAttributedToBrand,
  scoreBrandEntityMatch,
  scoreTalentEntityMatch,
  type BrandEntityContext,
} from "./entity-resolve";
import {
  emptyRecipientPressure,
  looksLikeAutoReply,
} from "./reasoning-v5";
import {
  brandLineScopeNote,
  extractVerifiedStrategicOpportunities,
  isStrategicOpportunityText,
  siblingBrandQueryExclusion,
  type VerifiedStrategicOpportunity,
} from "./strategic-facts";
import type {
  CommercialIntelIntermediary,
  CommercialIntelRecipientPressure,
  CommercialIntelVolumeMetrics,
} from "./types";

export type ComplexityTier = "empty" | "simple" | "complex";

export type PreflightHit = {
  id: string;
  threadId: string;
  date: string | null;
  from: string;
  to: string;
  subject: string;
  snippet: string;
};

export type PreflightThread = {
  threadId: string;
  subject: string;
  messageCount: number;
  excerpt: string;
  hasClientReply: boolean;
  messageIds: string[];
  payload: unknown;
  bucket: string;
};

export type PreflightDossier = {
  brandId: string;
  brandName: string;
  website: string | null;
  domainGuess: string | null;
  crmContacts: Array<{
    name: string;
    email: string | null;
    role: string | null;
    optOut: boolean;
  }>;
  talent: {
    id: string | null;
    name: string;
    instagram: string | null;
    niches: string[];
    igFollowers: number | null;
  } | null;
  counts: {
    brandMention: number;
    inboundDomain: number | null;
    outboundDomain: number | null;
    outbound7d: number | null;
    outbound30d: number | null;
    outbound90d: number | null;
    outbound365d: number | null;
    inbound7d: number | null;
    inbound30d: number | null;
    inbound90d: number | null;
    inbound365d: number | null;
    scopeQuery: string | null;
  };
  /** Pression par destinataire CRM / carte (counts Gmail). */
  recipientPressure: CommercialIntelRecipientPressure[];
  /** Agences / filiales / partenaires détectés hors domaine officiel. */
  intermediariesHint: CommercialIntelIntermediary[];
  /** Délégations internes Glow Up (ex. prêts/giftings → Ambre). */
  internalHandoffs: string[];
  /** Opportunités stratégiques extraites des threads lus (conservation post-submit). */
  verifiedStrategicOpportunities: VerifiedStrategicOpportunity[];
  searchHits: PreflightHit[];
  threads: PreflightThread[];
  firstExchange: {
    threadId: string;
    date: string | null;
    subject: string;
    from: string;
    entityStrength?: string;
  } | null;
  talentPitchHits: PreflightHit[];
  signals: {
    hasInbound: boolean;
    hasBudgetKeyword: boolean;
    hasGiftKeyword: boolean;
    hasNegociationKeyword: boolean;
    hasOptOutKeyword: boolean;
    uniqueThreads: number;
    oldestHitAt: string | null;
    newestHitAt: string | null;
    inboundFullyRead: boolean;
    inboundThreadsRead: number;
    talentPitchProbeDone: boolean;
    talentPitchHitCount: number;
  };
  tier: ComplexityTier;
  compactText: string;
  error?: string;
};

function guessDomain(website: string | null, emails: string[]): string | null {
  for (const e of emails) {
    const m = e.toLowerCase().match(/@([a-z0-9.-]+\.[a-z]{2,})$/);
    if (m && !/gmail|outlook|hotmail|yahoo|glowup/i.test(m[1])) return m[1];
  }
  if (website) {
    try {
      const host = new URL(
        website.startsWith("http") ? website : `https://${website}`
      ).hostname.replace(/^www\./, "");
      if (host.includes(".")) return host;
    } catch {
      /* ignore */
    }
  }
  return null;
}

/** Domaine marque le plus fréquent dans les hits Gmail (fallback BMW sans siteWeb/destinataire). */
function guessDomainFromHits(hits: PreflightHit[]): string | null {
  const counts = new Map<string, number>();
  for (const h of hits) {
    for (const raw of [h.from, h.to]) {
      const email = extractEmailAddress(raw);
      const dom = domainOfEmail(email);
      if (!dom) continue;
      if (/gmail|outlook|hotmail|yahoo|glowup|googlemail|skema|ykone/i.test(dom)) {
        continue;
      }
      counts.set(dom, (counts.get(dom) || 0) + 1);
    }
  }
  let best: string | null = null;
  let bestN = 0;
  for (const [d, n] of counts) {
    if (n > bestN) {
      best = d;
      bestN = n;
    }
  }
  return bestN >= 2 ? best : best;
}

function envInt(name: string, fallback: number): number {
  const n = Number(process.env[name] || "");
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function hitFromSearch(m: GmailSearchHit): PreflightHit {
  return {
    id: m.id,
    threadId: m.threadId,
    date: m.date,
    from: m.from,
    to: m.to,
    subject: m.subject,
    snippet: m.snippet.slice(0, 140),
  };
}

function isInboundFromDomain(from: string, domain: string | null): boolean {
  if (/@glowupagence\.fr/i.test(from)) return false;
  if (!domain) return !/@glowupagence\.fr/i.test(from);
  return new RegExp(domain.replace(/\./g, "\\."), "i").test(from);
}

function castingInviteSignal(subject: string, snippet: string): boolean {
  return /casting|invitation|invite|brief|partenariat|partnership|collab|looking for|int[eé]ress|opportun|shoot|campaign|campagne|s[eé]lection/i.test(
    `${subject} ${snippet}`
  );
}

/** Opportunité stratégique inbound (recommandation année N+1, visio, prêts…). */
function strategicOpportunitySignal(text: string): boolean {
  return isStrategicOpportunityText(text);
}

/**
 * Termes de recherche talent — jamais le prénom seul (homonymes).
 * Full name + nom de famille (+ handle IG).
 */
function talentSearchTerms(talent: PreflightDossier["talent"]): string[] {
  if (!talent?.name) return [];
  const full = talent.name.trim();
  const parts = full
    .split(/\s+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);
  const terms: string[] = [];
  if (full) terms.push(`"${full}"`);
  // Nom de famille uniquement (dernier token) — pas le prénom
  if (parts.length >= 2) {
    const last = parts[parts.length - 1];
    if (last.length >= 3) terms.push(last);
  }
  const ig = String(talent.instagram || "")
    .replace(/^@/, "")
    .trim();
  if (ig) {
    terms.push(ig);
    terms.push(`@${ig}`);
  }
  return [...new Set(terms)].slice(0, 6);
}

/**
 * Délégations internes Glow Up (prêts / giftings).
 * Un simple CC ≠ responsable ops — exige mention explicite Ambre + lexique prêt/gift
 * dans le corps / sujet (pas seulement la présence en copie).
 */
export function discoverInternalHandoffs(threads: PreflightThread[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const th of threads) {
    const payload = th.payload as
      | {
          messages?: Array<{
            from?: string;
            to?: string;
            cc?: string;
            body?: string;
            subject?: string;
          }>;
        }
      | undefined;
    for (const m of payload?.messages || []) {
      const bodySubj = `${m.subject || ""} ${m.body || ""}`;
      const headers = `${m.from || ""} ${m.to || ""} ${m.cc || ""}`;
      if (!/@glowupagence\.fr/i.test(headers) && !/@glowupagence\.fr/i.test(bodySubj)) {
        continue;
      }
      const giftLex =
        /pr[eê]t|loan|gift|gifting|cadeau|seeding|dotation|envoi (de )?produit/i.test(
          bodySubj
        );
      if (!giftLex) continue;

      // Responsable ops : Ambre nommée dans le corps/sujet OU From Ambre — pas un simple CC
      const ambreInContent =
        /\bambre\b/i.test(bodySubj) ||
        /ambre@[^\s>]*glowupagence/i.test(bodySubj);
      const ambreFrom = /ambre@[^\s>]*glowupagence/i.test(m.from || "");
      const ambreDelegatedInText =
        /\bambre\b.{0,40}(g[eè]re|s'occupe|d[eé]l[eé]gu|pour les pr[eê]ts|gift)/i.test(
          bodySubj
        ) ||
        /(pr[eê]ts?|giftings?).{0,40}\bambre\b/i.test(bodySubj);

      if (ambreInContent || ambreFrom || ambreDelegatedInText) {
        // Si seulement en CC sans être citée dans le corps → ignorer
        const onlyCc =
          /ambre@[^\s>]*glowupagence/i.test(m.cc || "") &&
          !ambreInContent &&
          !ambreFrom &&
          !ambreDelegatedInText;
        if (onlyCc) continue;
        const line =
          "Prêts / giftings délégués à Ambre (Glow Up) — ne pas promettre d’envoi produit côté commercial sans la coordonner";
        if (!seen.has(line)) {
          seen.add(line);
          out.push(line);
        }
      }
    }
  }
  return out.slice(0, 4);
}

function extractEmailAddress(raw: string): string | null {
  const m = String(raw || "")
    .toLowerCase()
    .match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/);
  return m ? m[0] : null;
}

function domainOfEmail(email: string | null): string | null {
  if (!email || !email.includes("@")) return null;
  return email.split("@")[1] || null;
}

function isGlowUpAddress(raw: string): boolean {
  return /@glowupagence\.fr/i.test(raw);
}

/** Leyna / Glow Up seulement en CC (pas en To). */
function isGlowUpCcOnly(m: {
  to?: string;
  cc?: string;
}): boolean {
  const to = String(m.to || "");
  const cc = String(m.cc || "");
  if (isGlowUpAddress(to)) return false;
  return isGlowUpAddress(cc);
}

function inferIntermediaryType(
  nameOrDomain: string
): CommercialIntelIntermediary["type"] {
  const t = nameOrDomain.toLowerCase();
  if (/agency|agence|media|influence|talent|casting/.test(t)) return "AGENCY";
  if (/distrib|wholesale|retail/.test(t)) return "DISTRIBUTOR";
  if (/holding|group|filiale|subsidiary|intl|international/.test(t)) {
    return "SUBSIDIARY";
  }
  if (/partner|parten/.test(t)) return "PARTNER";
  return "UNKNOWN";
}

/**
 * Intermédiaires : domaines non-officiels vus en From/To/Cc des threads lus.
 */
export function discoverIntermediariesFromThreads(args: {
  brandDomain: string | null;
  threads: Array<{
    payload?: unknown;
    excerpt?: string;
    subject?: string;
  }>;
}): CommercialIntelIntermediary[] {
  const brandDom = (args.brandDomain || "").toLowerCase();
  const byDomain = new Map<string, CommercialIntelIntermediary>();

  const consider = (raw: string, roleHint: string | null) => {
    const email = extractEmailAddress(raw);
    const dom = domainOfEmail(email);
    if (!dom) return;
    if (brandDom && dom === brandDom) return;
    if (/gmail|outlook|hotmail|yahoo|glowupagence|googlemail/.test(dom)) return;
    const prev = byDomain.get(dom);
    const emails = new Set(prev?.emails || []);
    if (email) emails.add(email);
    byDomain.set(dom, {
      name: prev?.name || dom,
      type: prev?.type || inferIntermediaryType(dom),
      market: prev?.market || null,
      role: prev?.role || roleHint,
      emails: [...emails].slice(0, 6),
      notes:
        prev?.notes ||
        `Domaine distinct de la marque${
          brandDom ? ` (${brandDom})` : ""
        } — vu dans les échanges`,
    });
  };

  for (const th of args.threads) {
    const payload = th.payload as
      | {
          messages?: Array<{ from?: string; to?: string; cc?: string }>;
        }
      | undefined;
    for (const m of payload?.messages || []) {
      consider(String(m.from || ""), "from");
      consider(String(m.to || ""), "to");
      consider(String(m.cc || ""), "cc");
    }
  }

  return [...byDomain.values()].slice(0, 12);
}

/**
 * Streak d'envois Glow Up sans réponse humaine (hors auto-reply).
 */
export function computeConsecutiveUnansweredOutbound(
  messages: GmailThreadMessage[]
): number {
  const sorted = [...messages].sort((a, b) => {
    const ta = a.date ? Date.parse(a.date) : 0;
    const tb = b.date ? Date.parse(b.date) : 0;
    return ta - tb;
  });
  let streak = 0;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const m = sorted[i];
    if (m.isBounce) continue;
    if (
      !m.isOwn &&
      looksLikeAutoReply(m.subject || "", m.body || m.snippet || "")
    ) {
      continue;
    }
    if (m.isOwn) {
      streak += 1;
      continue;
    }
    break;
  }
  return streak;
}

async function countRecipientWindows(email: string): Promise<{
  outbound7d: number;
  outbound30d: number;
  outbound90d: number;
  outbound365d: number;
  inbound7d: number;
  inbound30d: number;
  inbound90d: number;
  inbound365d: number;
}> {
  const e = email.replace(/"/g, "");
  const [
    out7,
    out30,
    out90,
    out365,
    in7,
    in30,
    in90,
    in365,
  ] = await Promise.all([
    countGmailMessages({
      mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
      query: `to:${e} newer_than:7d -in:spam -in:trash`,
    }),
    countGmailMessages({
      mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
      query: `to:${e} newer_than:30d -in:spam -in:trash`,
    }),
    countGmailMessages({
      mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
      query: `to:${e} newer_than:90d -in:spam -in:trash`,
    }),
    countGmailMessages({
      mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
      query: `to:${e} newer_than:365d -in:spam -in:trash`,
    }),
    countGmailMessages({
      mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
      query: `from:${e} newer_than:7d -in:spam -in:trash`,
    }),
    countGmailMessages({
      mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
      query: `from:${e} newer_than:30d -in:spam -in:trash`,
    }),
    countGmailMessages({
      mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
      query: `from:${e} newer_than:90d -in:spam -in:trash`,
    }),
    countGmailMessages({
      mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
      query: `from:${e} newer_than:365d -in:spam -in:trash`,
    }),
  ]);
  return {
    outbound7d: out7.count,
    outbound30d: out30.count,
    outbound90d: out90.count,
    outbound365d: out365.count,
    inbound7d: in7.count,
    inbound30d: in30.count,
    inbound90d: in90.count,
    inbound365d: in365.count,
  };
}

/** Paginate une query jusqu'à maxMessages (unique ids). */
async function searchAllPages(args: {
  query: string;
  maxMessages: number;
  pageSize?: number;
}): Promise<GmailSearchHit[]> {
  const out: GmailSearchHit[] = [];
  const seen = new Set<string>();
  let pageToken: string | null = null;
  const pageSize = args.pageSize || 40;
  for (let page = 0; page < 8; page++) {
    const res = await searchGmailMessages({
      mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
      query: args.query,
      maxResults: Math.min(pageSize, args.maxMessages - out.length),
      pageToken,
    });
    for (const m of res.messages) {
      if (!m.id || seen.has(m.id)) continue;
      seen.add(m.id);
      out.push(m);
      if (out.length >= args.maxMessages) return out;
    }
    pageToken = res.nextPageToken;
    if (!pageToken) break;
  }
  return out;
}

export function classifyComplexity(d: {
  brandMention: number;
  inbound: number;
  uniqueThreads: number;
  hasBudget: boolean;
  hasGift: boolean;
  hasNego: boolean;
  hasOptOut: boolean;
  hasInbound: boolean;
}): ComplexityTier {
  if (d.brandMention === 0 && d.inbound === 0 && d.uniqueThreads === 0) {
    return "empty";
  }
  const complex =
    d.uniqueThreads >= envInt("COMMERCIAL_INTEL_COMPLEX_MIN_THREADS", 8) ||
    d.brandMention >= envInt("COMMERCIAL_INTEL_COMPLEX_MIN_MSGS", 40) ||
    d.hasNego ||
    d.hasOptOut ||
    (d.hasInbound && d.hasBudget) ||
    (d.hasGift && d.uniqueThreads >= 4);
  return complex ? "complex" : "simple";
}

/**
 * Micro-count volumes marque (sans lire les threads) — pour cache hit.
 */
export async function fetchBrandVolumeMetricsOnly(args: {
  marqueId: string;
  brandName: string;
  recipientEmails: string[];
}): Promise<CommercialIntelVolumeMetrics> {
  const unavailable: CommercialIntelVolumeMetrics = {
    outbound7d: null,
    outbound30d: null,
    outbound90d: null,
    outbound365d: null,
    inbound7d: null,
    inbound30d: null,
    inbound90d: null,
    inbound365d: null,
    scopeQuery: null,
    recipients: [],
    lastRecipientInboundAt: null,
    source: "unavailable",
  };
  try {
    const marque = await prisma.marque.findUnique({
      where: { id: args.marqueId },
      select: {
        nom: true,
        siteWeb: true,
        contacts: { select: { email: true }, take: 12 },
      },
    });
    let domain = guessDomain(marque?.siteWeb || null, [
      ...args.recipientEmails,
      ...(marque?.contacts || []).map((c) => String(c.email || "")),
    ]);
    if (!domain) {
      const safe = String(args.brandName || marque?.nom || "")
        .replace(/"/g, "")
        .trim();
      if (safe) {
        const boot = await searchGmailMessages({
          mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
          query: `"${safe}" -in:spam -in:trash`,
          maxResults: 20,
        });
        domain = guessDomainFromHits(boot.messages.map(hitFromSearch));
      }
    }
    if (!domain) return unavailable;
    const siblingX = siblingBrandQueryExclusion(
      String(args.brandName || marque?.nom || "")
    );
    const base = siblingX ? ` ${siblingX}` : "";
    const scopeQuery = siblingX
      ? `(from:@${domain} OR to:@${domain}) ${siblingX}`.trim()
      : `from:@${domain} OR to:@${domain}`;
    const [out7, out30, out90, out365, in7, in30, in90, in365] =
      await Promise.all([
        countGmailMessages({
          mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
          query: `to:@${domain} newer_than:7d${base} -in:spam -in:trash`,
        }),
        countGmailMessages({
          mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
          query: `to:@${domain} newer_than:30d${base} -in:spam -in:trash`,
        }),
        countGmailMessages({
          mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
          query: `to:@${domain} newer_than:90d${base} -in:spam -in:trash`,
        }),
        countGmailMessages({
          mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
          query: `to:@${domain} newer_than:365d${base} -in:spam -in:trash`,
        }),
        countGmailMessages({
          mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
          query: `from:@${domain} newer_than:7d${base} -in:spam -in:trash`,
        }),
        countGmailMessages({
          mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
          query: `from:@${domain} newer_than:30d${base} -in:spam -in:trash`,
        }),
        countGmailMessages({
          mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
          query: `from:@${domain} newer_than:90d${base} -in:spam -in:trash`,
        }),
        countGmailMessages({
          mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
          query: `from:@${domain} newer_than:365d${base} -in:spam -in:trash`,
        }),
      ]);
    const recipientEmails = [
      ...new Set(
        args.recipientEmails
          .map((e) => e.trim().toLowerCase())
          .filter((e) => e.includes("@") && !/@glowupagence\.fr$/i.test(e))
      ),
    ].slice(0, 4);
    const recipients: CommercialIntelRecipientPressure[] = [];
    for (const email of recipientEmails) {
      try {
        const w = await countRecipientWindows(email);
        recipients.push({
          ...emptyRecipientPressure(email),
          ...w,
        });
      } catch {
        recipients.push(emptyRecipientPressure(email));
      }
    }
    return {
      outbound7d: out7.count,
      outbound30d: out30.count,
      outbound90d: out90.count,
      outbound365d: out365.count,
      inbound7d: in7.count,
      inbound30d: in30.count,
      inbound90d: in90.count,
      inbound365d: in365.count,
      scopeQuery,
      scopeNote:
        brandLineScopeNote(String(args.brandName || marque?.nom || "")) || null,
      recipients,
      lastRecipientInboundAt: null,
      source: "gmail_backend_count",
    };
  } catch {
    return unavailable;
  }
}

export async function runCommercialIntelPreflight(args: {
  marqueId: string;
  brandName: string;
  talentId: string | null;
  talentName: string;
  recipientEmails: string[];
}): Promise<PreflightDossier> {
  const brandName = args.brandName.trim();
  const safeBrand = brandName.replace(/"/g, "");

  const marque = await prisma.marque.findUnique({
    where: { id: args.marqueId },
    select: {
      id: true,
      nom: true,
      siteWeb: true,
      contacts: {
        select: {
          prenom: true,
          nom: true,
          email: true,
          poste: true,
          diffusionOptOut: true,
        },
        take: 40,
      },
    },
  });

  const crmContacts = (marque?.contacts || []).map((c) => ({
    name: `${c.prenom || ""} ${c.nom || ""}`.trim(),
    email: c.email,
    role: c.poste,
    optOut: Boolean(c.diffusionOptOut),
  }));

  let talent: PreflightDossier["talent"] = {
    id: args.talentId,
    name: args.talentName,
    instagram: null,
    niches: [],
    igFollowers: null,
  };
  if (args.talentId) {
    const t = await prisma.talent.findUnique({
      where: { id: args.talentId },
      select: {
        id: true,
        prenom: true,
        nom: true,
        instagram: true,
        niches: true,
        stats: { select: { igFollowers: true } },
      },
    });
    if (t) {
      talent = {
        id: t.id,
        name: `${t.prenom} ${t.nom}`.trim(),
        instagram: t.instagram,
        niches: Array.isArray(t.niches) ? t.niches.map(String) : [],
        igFollowers: t.stats?.igFollowers ?? null,
      };
    }
  }

  let domain = guessDomain(
    marque?.siteWeb || null,
    [
      ...args.recipientEmails,
      ...crmContacts.map((c) => c.email || ""),
    ].filter(Boolean)
  );

  const emptyCounts = {
    brandMention: 0,
    inboundDomain: null as number | null,
    outboundDomain: null as number | null,
    outbound7d: null as number | null,
    outbound30d: null as number | null,
    outbound90d: null as number | null,
    outbound365d: null as number | null,
    inbound7d: null as number | null,
    inbound30d: null as number | null,
    inbound90d: null as number | null,
    inbound365d: null as number | null,
    scopeQuery: null as string | null,
  };

  try {
    const brandQ = `"${safeBrand}" OR subject:${safeBrand.split(/\s+/)[0] || safeBrand}`;
    const brandCount = await countGmailMessages({
      mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
      query: `${brandQ} -in:spam -in:trash`,
    });

    let inboundDomain: number | null = null;
    let outboundDomain: number | null = null;
    let outbound7d: number | null = null;
    let outbound30d: number | null = null;
    let outbound90d: number | null = null;
    let outbound365d: number | null = null;
    let inbound7d: number | null = null;
    let inbound30d: number | null = null;
    let inbound90d: number | null = null;
    let inbound365d: number | null = null;
    let scopeQuery: string | null = null;

    const fillDomainCounts = async (dom: string) => {
      // Exclut sous-marques partageant le domaine (ex. MINI sous @bmw.com pour marque BMW)
      const siblingX = siblingBrandQueryExclusion(args.brandName);
      const base = siblingX ? ` ${siblingX}` : "";
      scopeQuery = siblingX
        ? `(from:@${dom} OR to:@${dom}) ${siblingX}`.trim()
        : `from:@${dom} OR to:@${dom}`;
      const [
        inC,
        outC,
        out7,
        out30,
        out90,
        out365,
        in7,
        in30,
        in90,
        in365,
      ] = await Promise.all([
        countGmailMessages({
          mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
          query: `from:@${dom}${base} -in:spam -in:trash`,
        }),
        countGmailMessages({
          mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
          query: `to:@${dom}${base} -in:spam -in:trash`,
        }),
        countGmailMessages({
          mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
          query: `to:@${dom} newer_than:7d${base} -in:spam -in:trash`,
        }),
        countGmailMessages({
          mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
          query: `to:@${dom} newer_than:30d${base} -in:spam -in:trash`,
        }),
        countGmailMessages({
          mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
          query: `to:@${dom} newer_than:90d${base} -in:spam -in:trash`,
        }),
        countGmailMessages({
          mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
          query: `to:@${dom} newer_than:365d${base} -in:spam -in:trash`,
        }),
        countGmailMessages({
          mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
          query: `from:@${dom} newer_than:7d${base} -in:spam -in:trash`,
        }),
        countGmailMessages({
          mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
          query: `from:@${dom} newer_than:30d${base} -in:spam -in:trash`,
        }),
        countGmailMessages({
          mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
          query: `from:@${dom} newer_than:90d${base} -in:spam -in:trash`,
        }),
        countGmailMessages({
          mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
          query: `from:@${dom} newer_than:365d${base} -in:spam -in:trash`,
        }),
      ]);
      inboundDomain = inC.count;
      outboundDomain = outC.count;
      outbound7d = out7.count;
      outbound30d = out30.count;
      outbound90d = out90.count;
      outbound365d = out365.count;
      inbound7d = in7.count;
      inbound30d = in30.count;
      inbound90d = in90.count;
      inbound365d = in365.count;
    };

    if (domain) {
      await fillDomainCounts(domain);
    } else {
      // Bootstrap hits pour découvrir le domaine (ex. BMW sans siteWeb / destinataire)
      const boot = await searchGmailMessages({
        mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
        query: `${brandQ} -in:spam -in:trash`,
        maxResults: 25,
      });
      const bootDomain = guessDomainFromHits(boot.messages.map(hitFromSearch));
      if (bootDomain) {
        domain = bootDomain;
        await fillDomainCounts(domain);
      }
    }

    const baseScope = domain
      ? `(from:@${domain} OR to:@${domain} OR ${brandQ})`
      : `(${brandQ})`;

    const inboundFullMax = envInt("COMMERCIAL_INTEL_INBOUND_FULL_MAX", 25);
    const inboundFullyEligible =
      inboundDomain != null && inboundDomain > 0 && inboundDomain <= inboundFullMax;

    const hits: PreflightHit[] = [];
    const hitIds = new Set<string>();
    const hitBucket = new Map<string, string>();

    const addHits = (msgs: GmailSearchHit[], bucket: string) => {
      for (const m of msgs) {
        if (!m.id || hitIds.has(m.id)) continue;
        hitIds.add(m.id);
        hits.push(hitFromSearch(m));
        if (m.threadId && !hitBucket.has(m.threadId)) {
          hitBucket.set(m.threadId, bucket);
        }
      }
    };

    // 1) Inbound domaine — complet si volume faible, sinon sample
    if (domain) {
      const inboundMsgs = await searchAllPages({
        query: `from:@${domain} -in:spam -in:trash`,
        maxMessages: inboundFullyEligible
          ? Math.max(inboundDomain || 0, inboundFullMax)
          : 30,
      });
      addHits(inboundMsgs, "inbound");
    }

    // 2) Inbound casting / invitations (priorité commerciale)
    {
      const castQ = domain
        ? `from:@${domain} (casting OR invitation OR invite OR brief OR partenariat OR partnership OR collab OR campaign OR campagne OR opportun) -in:spam -in:trash`
        : `${brandQ} (casting OR invitation OR invite OR brief OR partenariat OR collab) -in:spam -in:trash`;
      const castMsgs = await searchGmailMessages({
        mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
        query: castQ,
        maxResults: 20,
      });
      addHits(castMsgs.messages, "inbound_cast");
    }

    // 3) Premier échange — buckets anciens (Gmail = newest-first)
    const earlyBuckets = [
      {
        name: "early_origin",
        query: `${baseScope} after:2018/01/01 before:2024/01/01 -in:spam -in:trash`,
        max: 20,
      },
      {
        name: "early_2024",
        query: `${baseScope} after:2024/01/01 before:2025/01/01 -in:spam -in:trash`,
        max: 15,
      },
      {
        name: "mid_2025",
        query: `${baseScope} after:2025/01/01 before:2026/01/01 -in:spam -in:trash`,
        max: 15,
      },
      {
        name: "recent",
        query: `${baseScope} -in:spam -in:trash`,
        max: 15,
      },
      {
        name: "gifting",
        query: `${baseScope} (gift OR gifting OR seeding OR cadeau OR cannes OR PR) -in:spam -in:trash`,
        max: 12,
      },
    ];
    for (const b of earlyBuckets) {
      const page = await searchGmailMessages({
        mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
        query: b.query,
        maxResults: b.max,
      });
      addHits(page.messages, b.name);
    }

    // 4) Probe pitch talent (full name / nom / IG — jamais prénom seul) × marque
    const talentPitchHits: PreflightHit[] = [];
    let talentPitchProbeDone = false;
    const terms = talentSearchTerms(talent);
    if (terms.length > 0 && talent) {
      const orTerms = terms.join(" OR ");
      const pitchQ = domain
        ? `(from:@${domain} OR to:@${domain}) (${orTerms}) -in:spam -in:trash`
        : `(${brandQ}) (${orTerms}) -in:spam -in:trash`;
      const pitchPage = await searchGmailMessages({
        mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
        query: pitchQ,
        maxResults: 25,
      });
      talentPitchProbeDone = true;
      for (const m of pitchPage.messages) {
        const h = hitFromSearch(m);
        const strength = scoreTalentEntityMatch(h, {
          name: talent.name,
          instagram: talent.instagram,
        });
        // Homonymes (ex. Arthur Norauto) → rejet
        if (strength === "reject" || strength === "weak") continue;
        talentPitchHits.push(h);
        addHits([m], "talent_pitch");
      }
    }

    const blob = hits
      .map((h) => `${h.subject} ${h.snippet}`.toLowerCase())
      .join("\n");
    const hasBudget = /budget|€|eur|tarif|rate card|fee/.test(blob);
    const hasGift = /gift|gifting|cadeau|pr sample|seeding|cannes/.test(blob);
    const hasNego = /n[eé]goc|contrat|deal|collab paid|facture|invoice/.test(
      blob
    );
    // Keyword très strict — un match faible ne doit PAS devenir un BLOCK agent
    const hasOptOut =
      /\b(unsubscribe|opt[-\s]?out|ne plus (nous |me )?contact|retirer? de (la )?liste|stop (all )?email)\b/i.test(
        blob
      );
    const hasInbound = hits.some((h) => isInboundFromDomain(h.from, domain));

    const byThread = new Map<string, PreflightHit[]>();
    for (const h of hits) {
      const arr = byThread.get(h.threadId) || [];
      arr.push(h);
      byThread.set(h.threadId, arr);
    }

    const entityCtx: BrandEntityContext = {
      brandName: marque?.nom || brandName,
      domain,
    };
    const brandNameRe = new RegExp(
      String(marque?.nom || brandName || "a^").replace(
        /[.*+?^${}()|[\]\\]/g,
        "\\$&"
      ),
      "i"
    );

    // Premier échange = plus ancien hit ATTRIBUÉ à la marque (domaine / sujet)
    // — pas une simple occurrence du nom dans une autre conversation.
    const attributedDated = [...hits]
      .filter((h) => h.date)
      .filter((h) => isAttributedToBrand(h, entityCtx, "medium"))
      .sort((a, b) => Date.parse(a.date!) - Date.parse(b.date!));
    const dated = [...hits]
      .filter((h) => h.date)
      .sort((a, b) => Date.parse(a.date!) - Date.parse(b.date!));

    const firstHit = attributedDated[0] || null;
    const firstExchange = firstHit
      ? {
          threadId: firstHit.threadId,
          date: firstHit.date,
          subject: firstHit.subject,
          from: firstHit.from,
          entityStrength: scoreBrandEntityMatch(firstHit, entityCtx),
        }
      : null;

    // Inclut aussi les inbound agence/intermédiaire (Clarisse/Ykone) — pas seulement @domaine marque.
    // Bug BMW : message 1a23bc… ignoré car from:@ykone.com alors que domain=bmw.com.
    const strategicInbound = hits.filter((h) => {
      const text = `${h.subject} ${h.snippet}`;
      if (
        !(
          castingInviteSignal(h.subject, h.snippet) ||
          strategicOpportunitySignal(text)
        )
      ) {
        return false;
      }
      if (isInboundFromDomain(h.from, domain)) return true;
      if (isAttributedToBrand(h, entityCtx, "medium")) return true;
      if (
        brandNameRe.test(text) &&
        !/@glowupagence\.fr/i.test(h.from) &&
        !isGlowUpAddress(h.from)
      ) {
        return true;
      }
      return false;
    });
    // Plafond : +4 si opportunités stratégiques récentes (évite de les perdre au fill)
    const baseCap = inboundFullyEligible
      ? Math.min(22, Math.max(12, inboundDomain || 12))
      : 12;
    const maxPreRead = envInt(
      "COMMERCIAL_INTEL_PREFLIGHT_THREADS",
      strategicInbound.length > 0 ? Math.min(18, baseCap + 4) : baseCap
    );
    const pick = new Set<string>();
    const pickMeta = new Map<string, string>();

    const addPick = (id: string, reason: string) => {
      if (!id || pick.size >= maxPreRead) return;
      if (!pick.has(id)) {
        pick.add(id);
        pickMeta.set(id, reason);
      }
    };

    // Toujours le premier échange
    if (firstExchange) addPick(firstExchange.threadId, "first_exchange");

    // Tous les fils inbound si volume faible
    const inboundThreadIds = [
      ...new Set(
        hits
          .filter((h) => isInboundFromDomain(h.from, domain))
          .map((h) => h.threadId)
      ),
    ];
    if (inboundFullyEligible) {
      for (const tid of inboundThreadIds) {
        addPick(tid, "inbound_full");
      }
    } else {
      // Opportunités stratégiques / casting AVANT talent_pitch (évite faux positifs qui mangent le quota)
      for (const h of strategicInbound) {
        addPick(h.threadId, "inbound_strategic");
      }
      for (const h of hits) {
        if (
          isInboundFromDomain(h.from, domain) &&
          castingInviteSignal(h.subject, h.snippet)
        ) {
          addPick(h.threadId, "inbound_cast");
        }
      }
      const inboundDated = dated.filter((h) =>
        isInboundFromDomain(h.from, domain)
      );
      if (inboundDated[0]) addPick(inboundDated[0].threadId, "inbound_oldest");
      if (inboundDated[inboundDated.length - 1])
        addPick(
          inboundDated[inboundDated.length - 1].threadId,
          "inbound_newest"
        );
    }

    // Talent pitch (déjà filtrés identité) — après opportunités
    for (const h of talentPitchHits) {
      addPick(h.threadId, "talent_pitch");
    }

    // Gifting / budget / mid / recent diversification
    for (const h of hits) {
      const s = `${h.subject} ${h.snippet}`.toLowerCase();
      if (/gift|gifting|seeding|budget|france|collab|cannes|pitch|contrat|deal|invoice|facture|tarif/.test(s)) {
        addPick(h.threadId, "keyword");
      }
    }
    for (const bName of ["early_origin", "early_2024", "mid_2025", "gifting", "recent"]) {
      for (const [tid, bucket] of hitBucket) {
        if (bucket === bName) {
          addPick(tid, bName);
          break;
        }
      }
    }
    if (dated[dated.length - 1])
      addPick(dated[dated.length - 1].threadId, "newest");
    for (const id of byThread.keys()) {
      addPick(id, "fill");
    }

    const threads: PreflightThread[] = [];
    for (const threadId of pick) {
      try {
        const th = await readGmailThread({
          mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
          threadId,
          maxBodyChars: 2000,
        });
        const clientMsgs = th.messages.filter(
          (m) =>
            !m.isOwn &&
            !m.isBounce &&
            !looksLikeAutoReply(m.subject || "", m.body || m.snippet || "")
        );
        // Extrait : derniers messages chrono (preuve d'état final) + sample priorisé IN.
        // Sans ça, une confirmation en fin de fil (ex. réception Cannes) disparaît.
        const chronological = [...th.messages].sort((a, b) => {
          const ta = a.date ? Date.parse(a.date) : 0;
          const tb = b.date ? Date.parse(b.date) : 0;
          return ta - tb;
        });
        const lastChrono = chronological.slice(-4);
        // Pin messages stratégiques (opportunité / prêts / visio) même hors top priorisé
        const strategicPinned = chronological.filter((m) =>
          strategicOpportunitySignal(
            `${m.subject || ""} ${m.body || ""} ${m.snippet || ""}`
          )
        );
        const prioritized = [...th.messages].sort((a, b) => {
          const score = (m: typeof a) =>
            (m.isOwn ? 0 : 3) +
            (m.isBounce ? -3 : 0) +
            (looksLikeAutoReply(m.subject || "", m.body || "") ? -2 : 0) +
            (strategicOpportunitySignal(
              `${m.subject || ""} ${m.body || ""}`
            )
              ? 4
              : 0);
          return score(b) - score(a);
        });
        const picked = new Map<string, (typeof th.messages)[number]>();
        for (const m of [...strategicPinned.slice(-3), ...lastChrono, ...prioritized]) {
          if (!m.id || picked.has(m.id)) continue;
          picked.set(m.id, m);
          if (picked.size >= 8) break;
        }
        const messages = [...picked.values()]
          .sort((a, b) => {
            const ta = a.date ? Date.parse(a.date) : 0;
            const tb = b.date ? Date.parse(b.date) : 0;
            return ta - tb;
          })
          .map((m) => {
            const auto = looksLikeAutoReply(m.subject || "", m.body || "");
            const ccOnly = isGlowUpCcOnly(m);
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
              glowUpCcOnly: ccOnly,
              body: compactMailBody(m.body, 900),
            };
          });
        const excerpt = messages
          .map((m) => {
            const flags = [
              m.isOwn ? "OUT" : "IN",
              m.isAutoReply ? "AUTO" : null,
              m.glowUpCcOnly ? "CC_ONLY" : null,
            ]
              .filter(Boolean)
              .join(",");
            return `[${m.date || "?"} ${flags} id=${m.id}] ${m.from}: ${String(
              m.body
            )
              .replace(/\s+/g, " ")
              .slice(0, 280)}`;
          })
          .join("\n");
        const payload = {
          threadId: th.threadId,
          subject: th.subject,
          messageCount: th.messages.length,
          fromPreflight: true,
          bucket: pickMeta.get(threadId) || hitBucket.get(threadId) || "?",
          consecutiveUnansweredOutbound:
            computeConsecutiveUnansweredOutbound(th.messages),
          messages,
        };
        threads.push({
          threadId,
          subject: th.subject,
          messageCount: th.messages.length,
          excerpt,
          hasClientReply: clientMsgs.length > 0,
          messageIds: th.messages.map((m) => m.id).filter(Boolean),
          payload,
          bucket: String(payload.bucket),
        });
      } catch {
        /* skip */
      }
    }

    const dates = hits
      .map((h) => (h.date ? Date.parse(h.date) : NaN))
      .filter((n) => Number.isFinite(n));
    const oldestHitAt =
      dates.length > 0 ? new Date(Math.min(...dates)).toISOString() : null;
    const newestHitAt =
      dates.length > 0 ? new Date(Math.max(...dates)).toISOString() : null;

    const inboundThreadsRead = threads.filter(
      (t) =>
        t.bucket.startsWith("inbound") ||
        t.hasClientReply ||
        t.bucket === "first_exchange"
    ).length;

    const inboundFullyRead =
      inboundFullyEligible &&
      inboundThreadIds.length > 0 &&
      inboundThreadIds.every((id) => pick.has(id));

    const tier = classifyComplexity({
      brandMention: brandCount.count,
      inbound: inboundDomain || 0,
      uniqueThreads: byThread.size,
      hasBudget,
      hasGift,
      hasNego,
      hasOptOut,
      hasInbound,
    });

    // Pression par destinataire (max 5 pour contenir le coût Gmail)
    const recipientEmails = [
      ...new Set(
        [
          ...args.recipientEmails,
          ...crmContacts.map((c) => c.email || ""),
        ]
          .map((e) => String(e || "").trim().toLowerCase())
          .filter((e) => e.includes("@") && !/@glowupagence\.fr$/i.test(e))
      ),
    ].slice(0, 5);

    const recipientPressure: CommercialIntelRecipientPressure[] = [];
    for (const email of recipientEmails) {
      try {
        const windows = await countRecipientWindows(email);
        const e = email.replace(/"/g, "");
        // Métadonnées Gmail réelles (pas seulement extraits preflight tronqués)
        const [outHits, inHits] = await Promise.all([
          searchGmailMessages({
            mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
            query: `to:${e} -in:spam -in:trash`,
            maxResults: 25,
          }),
          searchGmailMessages({
            mailboxEmail: COMMERCIAL_INTEL_MAILBOX,
            query: `from:${e} -in:spam -in:trash`,
            maxResults: 25,
          }),
        ]);
        const datedOut = outHits.messages
          .filter((m) => m.date && Number.isFinite(Date.parse(m.date)))
          .sort((a, b) => Date.parse(b.date!) - Date.parse(a.date!));
        const datedInHuman = inHits.messages
          .filter((m) => m.date && Number.isFinite(Date.parse(m.date)))
          .filter(
            (m) =>
              !looksLikeAutoReply(m.subject || "", m.snippet || "") &&
              !/mailer-daemon|noreply|no-reply/i.test(m.from || "")
          )
          .sort((a, b) => Date.parse(b.date!) - Date.parse(a.date!));

        const lastOut = datedOut[0]?.date
          ? new Date(datedOut[0].date!).toISOString()
          : null;
        const lastIn = datedInHuman[0]?.date
          ? new Date(datedInHuman[0].date!).toISOString()
          : null;

        // Streak = envois successifs les plus récents sans réponse humaine intercalée.
        // Impossible à établir sans dates → null (jamais 0 fantôme).
        let streak: number | null = null;
        if (datedOut.length > 0) {
          const lastInTs = lastIn ? Date.parse(lastIn) : 0;
          let n = 0;
          for (const m of datedOut) {
            const ts = Date.parse(m.date!);
            if (lastInTs && ts <= lastInTs) break;
            n += 1;
          }
          streak = n;
        }

        const daysSinceLastOutbound =
          lastOut && Number.isFinite(Date.parse(lastOut))
            ? Math.max(
                0,
                Math.round(
                  (Date.now() - Date.parse(lastOut)) / (24 * 3600 * 1000)
                )
              )
            : null;

        // Signaux qualitatifs depuis threads lus (optionnels)
        let direct: number | null = null;
        let ccOnly: number | null = null;
        let followUps: number | null = null;
        let proposals: number | null = null;
        let d = 0;
        let cc = 0;
        let fu = 0;
        let prop = 0;
        let sawPayload = false;
        for (const t of threads) {
          const blob = `${t.excerpt} ${t.subject}`.toLowerCase();
          if (!blob.includes(email)) continue;
          const payload = t.payload as {
            messages?: Array<{
              isOwn?: boolean;
              isBounce?: boolean;
              isAutoReply?: boolean;
              glowUpCcOnly?: boolean;
              subject?: string;
              body?: string;
            }>;
          };
          for (const m of payload.messages || []) {
            sawPayload = true;
            if (m.isBounce || m.isAutoReply) continue;
            if (m.glowUpCcOnly) cc += 1;
            else if (!m.isOwn) d += 1;
            if (m.isOwn) {
              if (
                /relance|follow[- ]?up|je me permets/i.test(
                  `${m.subject || ""} ${m.body || ""}`
                )
              ) {
                fu += 1;
              }
              if (
                /propos|pitch|candidat|talent/i.test(
                  `${m.subject || ""} ${m.body || ""}`
                )
              ) {
                prop += 1;
              }
            }
          }
        }
        if (sawPayload) {
          direct = d;
          ccOnly = cc;
          followUps = fu;
          proposals = prop;
        }

        recipientPressure.push({
          ...emptyRecipientPressure(email),
          ...windows,
          lastOutboundAt: lastOut,
          lastInboundAt: lastIn,
          consecutiveUnansweredOutbound: streak,
          daysSinceLastOutbound,
          distinctProposals: proposals,
          followUpCount: followUps,
          directMessages: direct,
          ccOnlyMessages: ccOnly,
        });
      } catch {
        recipientPressure.push(emptyRecipientPressure(email));
      }
    }

    const intermediariesHint = discoverIntermediariesFromThreads({
      brandDomain: domain,
      threads,
    });
    const internalHandoffs = discoverInternalHandoffs(threads);
    const verifiedStrategicOpportunities = extractVerifiedStrategicOpportunities(
      threads,
      marque?.nom || brandName
    );

    const dossier: PreflightDossier = {
      brandId: args.marqueId,
      brandName: marque?.nom || brandName,
      website: marque?.siteWeb || null,
      domainGuess: domain,
      crmContacts,
      talent,
      counts: {
        brandMention: brandCount.count,
        inboundDomain,
        outboundDomain,
        outbound7d,
        outbound30d,
        outbound90d,
        outbound365d,
        inbound7d,
        inbound30d,
        inbound90d,
        inbound365d,
        scopeQuery,
      },
      recipientPressure,
      intermediariesHint,
      internalHandoffs,
      verifiedStrategicOpportunities,
      searchHits: hits.slice(0, 30),
      threads,
      firstExchange,
      talentPitchHits: talentPitchHits.slice(0, 15),
      signals: {
        hasInbound,
        hasBudgetKeyword: hasBudget,
        hasGiftKeyword: hasGift,
        hasNegociationKeyword: hasNego,
        hasOptOutKeyword: hasOptOut,
        uniqueThreads: byThread.size,
        oldestHitAt,
        newestHitAt,
        inboundFullyRead,
        inboundThreadsRead,
        talentPitchProbeDone,
        talentPitchHitCount: talentPitchHits.length,
      },
      tier,
      compactText: "",
    };
    dossier.compactText = buildCompactDossierText(dossier);
    return dossier;
  } catch (e) {
    return {
      brandId: args.marqueId,
      brandName,
      website: null,
      domainGuess: null,
      crmContacts,
      talent,
      counts: emptyCounts,
      recipientPressure: [],
      intermediariesHint: [],
      internalHandoffs: [],
      verifiedStrategicOpportunities: [],
      searchHits: [],
      threads: [],
      firstExchange: null,
      talentPitchHits: [],
      signals: {
        hasInbound: false,
        hasBudgetKeyword: false,
        hasGiftKeyword: false,
        hasNegociationKeyword: false,
        hasOptOutKeyword: false,
        uniqueThreads: 0,
        oldestHitAt: null,
        newestHitAt: null,
        inboundFullyRead: false,
        inboundThreadsRead: 0,
        talentPitchProbeDone: false,
        talentPitchHitCount: 0,
      },
      tier: "complex",
      compactText: `PREFLIGHT ERROR: ${
        e instanceof Error ? e.message : String(e)
      }`,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

export function buildCompactDossierText(d: PreflightDossier): string {
  const scopeNote = brandLineScopeNote(d.brandName);
  const volLine = `Volumes marque (backend, scope=${d.counts.scopeQuery || "—"}): out7=${d.counts.outbound7d ?? "—"} out30=${d.counts.outbound30d ?? "—"} out90=${d.counts.outbound90d ?? "—"} out365=${d.counts.outbound365d ?? "—"} | in7=${d.counts.inbound7d ?? "—"} in30=${d.counts.inbound30d ?? "—"} in90=${d.counts.inbound90d ?? "—"} in365=${d.counts.inbound365d ?? "—"}`;
  const entityLine = scopeNote
    ? `Entités distinctes: ${scopeNote}`
    : `Entités: traiter la marque cible « ${d.brandName} » sans fusionner filiales / sous-marques / intermédiaires.`;
  const recipLines =
    d.recipientPressure.length > 0
      ? [
          `Pression destinataires (backend, hors auto-reply):`,
          ...d.recipientPressure.map(
            (r) =>
              `- ${r.email} out7/30/90/365=${r.outbound7d}/${r.outbound30d}/${r.outbound90d}/${r.outbound365d} in7/30/90/365=${r.inbound7d}/${r.inbound30d}/${r.inbound90d}/${r.inbound365d} lastOut=${r.lastOutboundAt || "—"} lastIn=${r.lastInboundAt || "—"} streakSansRéponse=${r.consecutiveUnansweredOutbound ?? "—"} joursDepuisOut=${r.daysSinceLastOutbound ?? "—"} propositions≈${r.distinctProposals ?? "—"} relances≈${r.followUpCount ?? "—"} direct=${r.directMessages ?? "—"} ccOnly=${r.ccOnlyMessages ?? "—"}`
          ),
        ]
      : ["Pression destinataires: aucun email CRM/carte"];
  const interLines =
    d.intermediariesHint.length > 0
      ? [
          `Intermédiaires (domaines hors marque, à qualifier):`,
          ...d.intermediariesHint.slice(0, 8).map(
            (i) =>
              `- ${i.name} type=${i.type} market=${i.market || "—"} role=${i.role || "—"} emails=${i.emails.join(",") || "—"}`
          ),
        ]
      : ["Intermédiaires: aucun domaine tiers détecté dans les threads lus"];
  const handoffLines =
    d.internalHandoffs.length > 0
      ? [
          `Délégations internes Glow Up (à transmettre au rédacteur):`,
          ...d.internalHandoffs.map((h) => `- ${h}`),
        ]
      : ["Délégations internes: aucune détectée dans les threads lus"];
  const strategicLines =
    d.verifiedStrategicOpportunities.length > 0
      ? [
          `OPPORTUNITÉS STRATÉGIQUES VÉRIFIÉES (à conserver dans submit_analysis / ne pas omettre):`,
          ...d.verifiedStrategicOpportunities.map(
            (o) =>
              `- ${o.summary} | evidence=${o.evidence.slice(0, 180)}`
          ),
        ]
      : [
          "OPPORTUNITÉS STRATÉGIQUES VÉRIFIÉES: aucune extraite du sample lu",
        ];

  return [
    `Marque: ${d.brandName} (${d.brandId})`,
    `Domaine: ${d.domainGuess || "—"}`,
    entityLine,
    `Counts backend: mention=${d.counts.brandMention} inboundDom=${d.counts.inboundDomain ?? "—"} outboundDom=${d.counts.outboundDomain ?? "—"}`,
    volLine,
    ...recipLines,
    ...interLines,
    ...handoffLines,
    ...strategicLines,
    `Inbound fully read: ${d.signals.inboundFullyRead} (threads inbound lus≈${d.signals.inboundThreadsRead})`,
    `Premier échange (attributé marque, pas mention incidente): ${
      d.firstExchange
        ? `${d.firstExchange.date || "?"} strength=${d.firstExchange.entityStrength || "?"} thr=${d.firstExchange.threadId} from=${d.firstExchange.from.slice(0, 50)} subj=${d.firstExchange.subject.slice(0, 80)}`
        : "non établi — aucune preuve attributée à la marque dans le sample"
    }`,
    `Entity resolution: une occurrence du nom ≠ relation. Domaine/from-to > sujet > mention corps. Signatures / autres marques / maisons mères ≠ cible.`,
    `Investigation: le preflight est un point de départ — approfondis librement hors sample si un fait commercial reste incertain.`,
    `Talent pitch probe: done=${d.signals.talentPitchProbeDone} hits=${d.signals.talentPitchHitCount}`,
    d.talentPitchHits.length
      ? `Talent pitch hits:\n${d.talentPitchHits
          .slice(0, 8)
          .map(
            (h) =>
              `- ${h.date || "?"} thr=${h.threadId.slice(0, 12)} subj=${h.subject.slice(0, 60)} | ${h.snippet}`
          )
          .join("\n")}`
      : "Talent pitch hits: aucun dans la recherche nom/prénom/social × marque",
    `Threads uniques (sample search): ${d.signals.uniqueThreads}`,
    `Période hits: ${d.signals.oldestHitAt || "—"} → ${d.signals.newestHitAt || "—"}`,
    `Signaux: inbound=${d.signals.hasInbound} budget=${d.signals.hasBudgetKeyword} (keyword≠preuve) gift=${d.signals.hasGiftKeyword} nego=${d.signals.hasNegociationKeyword} optOutKeyword=${d.signals.hasOptOutKeyword} (keyword seul ≠ opt-out confirmé)`,
    `CRM: ${d.crmContacts
      .slice(0, 8)
      .map((c) => `${c.name}<${c.email || ""}>${c.optOut ? " OPT-OUT" : ""}`)
      .join(" ; ")}`,
    d.talent
      ? `Talent: ${d.talent.name} ig=${d.talent.instagram || "—"} followers=${d.talent.igFollowers ?? "—"} niches=${d.talent.niches.slice(0, 4).join(",")}`
      : "",
    `HITS (échantillon):`,
    ...d.searchHits.slice(0, 14).map(
      (h) =>
        `- ${h.date || "?"} thr=${h.threadId.slice(0, 12)} from=${h.from.slice(0, 40)} subj=${h.subject.slice(0, 60)} | ${h.snippet}`
    ),
    `THREADS LUS (AUTO=auto-reply exclu du raisonnement réponse ; CC_ONLY=Leyna en copie seulement):`,
    ...d.threads.map(
      (t) =>
        `### ${t.threadId} | [${t.bucket}] ${t.subject} | msgs=${t.messageCount} reply=${t.hasClientReply}\n${t.excerpt}`
    ),
  ]
    .filter(Boolean)
    .join("\n");
}
