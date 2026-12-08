/**
 * Modèle d'affichage du rapport Commercial Intelligence — Glow Up.
 * Dérive uniquement des faits présents dans le snapshot (zéro invention).
 */

export type EvidenceState =
  | "found"
  | "verified_absent"
  | "not_found"
  | "unknown";

export type ReportTimelineEvent = {
  id: string;
  date: string | null;
  dateLabel: string;
  summary: string;
  outcome: string | null;
  threadId: string | null;
  gmailUrl: string | null;
  kind: string;
};

export type VolumeMetrics = {
  outbound7d?: number | null;
  outbound30d: number | null;
  outbound90d: number | null;
  outbound365d: number | null;
  inbound7d?: number | null;
  inbound30d: number | null;
  inbound90d: number | null;
  inbound365d: number | null;
  scopeQuery?: string | null;
  recipients?: Array<Record<string, unknown>>;
  source: "gmail_backend_count" | "unavailable";
};

function gmailThreadUrl(threadId: string): string {
  return `https://mail.google.com/mail/u/0/#all/${threadId}`;
}

/** Extrait une date ISO ou FR approximative depuis un texte libre. */
export function extractDateFromText(text: string): string | null {
  const iso = text.match(/\b(20\d{2}-\d{2}-\d{2})(?:T[\d:.]+Z?)?/);
  if (iso) return iso[1];
  const fr = text.match(
    /\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](20\d{2})\b/
  );
  if (fr) {
    const d = fr[1].padStart(2, "0");
    const m = fr[2].padStart(2, "0");
    return `${fr[3]}-${m}-${d}`;
  }
  const monthYear = text.match(
    /\b(janvier|février|fevrier|mars|avril|mai|juin|juillet|août|aout|septembre|octobre|novembre|décembre|decembre)\s+(20\d{2})\b/i
  );
  if (monthYear) {
    const months: Record<string, string> = {
      janvier: "01",
      février: "02",
      fevrier: "02",
      mars: "03",
      avril: "04",
      mai: "05",
      juin: "06",
      juillet: "07",
      août: "08",
      aout: "08",
      septembre: "09",
      octobre: "10",
      novembre: "11",
      décembre: "12",
      decembre: "12",
    };
    const mo = months[monthYear[1].toLowerCase()];
    if (mo) return `${monthYear[2]}-${mo}-01`;
  }
  // V5 : ne jamais inventer un 1er janvier à partir d'une année seule.
  return null;
}

function extractThreadId(text: string): string | null {
  const m = text.match(/\b(?:thread|thr|fil)[=:\s]+([a-f0-9]{10,})/i);
  if (m) return m[1];
  const bare = text.match(/\b([0-9a-f]{16,})\b/i);
  return bare ? bare[1] : null;
}

function formatDateLabel(iso: string | null): string {
  if (!iso) return "Date non établie";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString("fr-FR", {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return iso;
  }
}

function pushEvent(
  out: ReportTimelineEvent[],
  args: {
    kind: string;
    text: string;
    outcome?: string | null;
    dateOverride?: string | null;
    threadOverride?: string | null;
  }
) {
  const date = args.dateOverride ?? extractDateFromText(args.text);
  const threadId = args.threadOverride ?? extractThreadId(args.text);
  out.push({
    id: `${args.kind}-${out.length}-${(threadId || date || args.text).slice(0, 24)}`,
    date,
    dateLabel: formatDateLabel(date),
    summary: args.text.trim(),
    outcome: args.outcome ?? null,
    threadId,
    gmailUrl: threadId ? gmailThreadUrl(threadId) : null,
    kind: args.kind,
  });
}

/**
 * Timeline chronologique à partir des faits du snapshot uniquement.
 */
export function buildReportTimeline(snap: {
  global?: Record<string, unknown> | null;
  context?: Record<string, unknown> | null;
  gmailLinks?: Array<{ threadId: string; url: string }>;
}): ReportTimelineEvent[] {
  const g = (snap.global || {}) as Record<string, unknown>;
  const c = (snap.context || {}) as Record<string, unknown>;
  const events: ReportTimelineEvent[] = [];

  const arr = (v: unknown) =>
    Array.isArray(v) ? v.map((x) => String(x || "").trim()).filter(Boolean) : [];

  const outcomes = Array.isArray(g.collaborationOutcomes)
    ? (g.collaborationOutcomes as Array<Record<string, unknown>>)
    : [];
  if (outcomes.length > 0) {
    for (const o of outcomes) {
      const status = String(o.status || "UNKNOWN");
      const kind = String(o.kind || "UNKNOWN").toLowerCase();
      const summary = String(o.summary || "").trim();
      if (!summary) continue;
      pushEvent(events, {
        kind: kind === "gifting" ? "gifting" : kind === "paid" ? "paid" : "collab",
        text: summary,
        outcome: `${status}${o.kind ? ` · ${o.kind}` : ""}`,
        dateOverride: o.date ? String(o.date) : null,
        threadOverride: o.sourceThreadId ? String(o.sourceThreadId) : null,
      });
    }
  } else {
    for (const t of arr(g.confirmedPaidCollaborations)) {
      pushEvent(events, {
        kind: "paid",
        text: t,
        outcome: "Collab rémunérée confirmée",
      });
    }
    for (const t of arr(g.confirmedGiftingCollaborations)) {
      pushEvent(events, {
        kind: "gifting",
        text: t,
        outcome: "Gifting confirmé",
      });
    }
    for (const t of arr(g.activeNegotiations)) {
      pushEvent(events, { kind: "nego", text: t, outcome: "Négociation" });
    }
  }
  for (const t of arr(g.previousTalentPitches)) {
    pushEvent(events, { kind: "pitch", text: t, outcome: "Pitch talent" });
  }
  for (const t of arr(c.previousTalentPitches)) {
    pushEvent(events, {
      kind: "pitch",
      text: t,
      outcome: "Pitch talent (contexte)",
    });
  }
  for (const t of arr(g.inboundOpportunities)) {
    pushEvent(events, {
      kind: "inbound",
      text: t,
      outcome: "Opportunité entrante",
    });
  }
  for (const t of arr(g.historicalBudgetConstraints)) {
    const isUnset = /^non [ée]tabli$/i.test(t);
    pushEvent(events, {
      kind: "budget",
      text: t,
      outcome: isUnset
        ? "Budget — Non établi"
        : "Contrainte budgétaire",
    });
  }
  for (const t of arr(g.unansweredClientRequests)) {
    pushEvent(events, {
      kind: "unanswered",
      text: t,
      outcome: "Demande entrante en attente",
    });
  }
  for (const t of arr(g.optOutSignals)) {
    pushEvent(events, {
      kind: "optout",
      text: t,
      outcome: "Opt-out / restriction",
    });
  }
  const intermediaries = Array.isArray(g.intermediaries)
    ? (g.intermediaries as Array<Record<string, unknown>>)
    : [];
  for (const inter of intermediaries) {
    const name = String(inter.name || "").trim();
    if (!name) continue;
    pushEvent(events, {
      kind: "intermediary",
      text: `${name}${inter.type ? ` (${inter.type})` : ""}${
        inter.market ? ` · ${inter.market}` : ""
      }${inter.role ? ` — ${inter.role}` : ""}`,
      outcome: "Intermédiaire commercial",
    });
  }

  if (g.lastInboundAt) {
    pushEvent(events, {
      kind: "last_inbound",
      text: "Dernière réponse client",
      outcome: "Inbound",
      dateOverride: String(g.lastInboundAt),
    });
  }
  if (g.lastOutboundAt) {
    pushEvent(events, {
      kind: "last_outbound",
      text: "Dernier envoi Glow Up",
      outcome: "Outbound",
      dateOverride: String(g.lastOutboundAt),
    });
  }

  // Enrichit les URLs manquantes via gmailLinks (même threadId)
  const linkById = new Map(
    (snap.gmailLinks || []).map((l) => [l.threadId, l.url])
  );
  for (const e of events) {
    if (!e.gmailUrl && e.threadId && linkById.has(e.threadId)) {
      e.gmailUrl = linkById.get(e.threadId) || null;
    }
  }

  events.sort((a, b) => {
    const ta = a.date ? Date.parse(a.date) : 0;
    const tb = b.date ? Date.parse(b.date) : 0;
    if (ta && tb) return ta - tb;
    if (ta) return -1;
    if (tb) return 1;
    return 0;
  });

  // Déduplique les événements qui décrivent le même fait
  const deduped: ReportTimelineEvent[] = [];
  const seenFp = new Set<string>();
  for (const e of events) {
    const fp = `${e.kind}|${e.summary
      .toLowerCase()
      .replace(/\b[0-9a-f]{10,}\b/gi, "")
      .replace(/[^a-z0-9àâäéèêëïîôùûüç]+/gi, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 100)}`;
    if (seenFp.has(fp)) continue;
    seenFp.add(fp);
    deduped.push(e);
  }

  return deduped;
}

export function evidenceLabel(state: EvidenceState): string {
  switch (state) {
    case "found":
      return "Trouvé";
    case "verified_absent":
      return "Absence vérifiée";
    case "not_found":
      return "Non trouvé";
    default:
      return "Non établi";
  }
}

export function talentPitchEvidence(
  value: boolean | null | undefined
): EvidenceState {
  if (value === true) return "found";
  if (value === false) return "verified_absent";
  return "unknown";
}

export function listEvidence(items: unknown): EvidenceState {
  if (!Array.isArray(items)) return "unknown";
  if (items.length > 0) return "found";
  return "not_found";
}
