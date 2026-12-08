"use client";

/**
 * Commercial Intelligence — Glow Up
 * Rapport d'intelligence commerciale structuré (wizard INDIV + carte).
 * Aucune donnée fictive : absences explicites vs non trouvé vs vérifié.
 */

import { useMemo, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Loader2,
  Mail,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import {
  evidenceLabel,
  listEvidence,
  talentPitchEvidence,
  type EvidenceState,
  type ReportTimelineEvent,
} from "@/lib/commercial-intelligence-agent/report-model";

const LICORICE = "#1A1110";
const OLD_ROSE = "#C08B8B";
const TEA_GREEN = "#C8F285";
const CREAM = "#FBF7F2";
const LINE = "color-mix(in srgb, #C08B8B 28%, transparent)";

type GmailLink = { threadId: string; url: string; verified?: boolean };

type Contact = {
  name?: string;
  email?: string | null;
  role?: string | null;
  proximity?: string | null;
  notes?: string | null;
};

export type CommercialIntelSnap = {
  version?: string;
  title?: string;
  global?: {
    relationshipStatus?: string;
    commercialPressure?: string;
    decision?: string;
    decisionReason?: string;
    contacts?: Contact[];
    preferredContact?: Contact | null;
    confirmedPaidCollaborations?: string[];
    confirmedGiftingCollaborations?: string[];
    previousTalentPitches?: string[];
    inboundOpportunities?: string[];
    historicalBudgetConstraints?: string[];
    activeNegotiations?: string[];
    unansweredClientRequests?: string[];
    optOutSignals?: string[];
    lastInboundAt?: string | null;
    lastOutboundAt?: string | null;
    sourceThreadIds?: string[];
    scanStatus?: string;
    coverage?: {
      searchesPerformed?: number;
      messagesListed?: number;
      messagesRead?: number;
      threadsRead?: number;
      periodStart?: string | null;
      periodEnd?: string | null;
      incomplete?: boolean;
    };
    limitations?: string[];
    intermediaries?: Array<{
      name?: string;
      type?: string;
      market?: string | null;
      role?: string | null;
      emails?: string[];
    }>;
    collaborationOutcomes?: Array<{
      summary?: string;
      status?: string;
      kind?: string;
      date?: string | null;
    }>;
    evidenceClaims?: Array<{
      claim?: string;
      topic?: string;
      state?: string;
      note?: string | null;
    }>;
    demandItems?: Array<{
      summary?: string;
      kind?: string;
    }>;
  };
  context?: {
    decision?: string;
    decisionReason?: string;
    recommendedAngle?: string;
    writingInstructions?: string[];
    talentPreviouslyPitched?: boolean | null;
    commercialPressure?: string;
    relationshipStatus?: string;
    scanStatus?: string;
    limitations?: string[];
    previousTalentPitches?: string[];
    inboundOpportunities?: string[];
    contacts?: Contact[];
    preferredContact?: Contact | null;
    lastInboundAt?: string | null;
    lastOutboundAt?: string | null;
    coverage?: {
      periodStart?: string | null;
      periodEnd?: string | null;
      incomplete?: boolean;
      messagesRead?: number;
      threadsRead?: number;
      searchesPerformed?: number;
    };
  };
  metrics?: {
    model?: string;
    tier?: string;
    durationMs?: number;
    toolCalls?: number;
    searches?: number;
    messagesListed?: number;
    messagesRead?: number;
    threadsRead?: number;
    estimatedCostUsd?: number;
    cachedTokens?: number;
    inputTokens?: number;
    outputTokens?: number;
    reasoningTokens?: number;
    fromCacheGlobal?: boolean;
    fromCacheContext?: boolean;
    costByStep?: Array<{
      step?: string;
      inputTokens?: number;
      outputTokens?: number;
      cachedTokens?: number;
      reasoningTokens?: number;
      estimatedCostUsd?: number;
      durationMs?: number;
    }>;
    progress?: Array<{
      step?: string;
      label?: string;
      at?: string;
      detail?: string | null;
    }>;
  };
  volumeMetrics?: {
    outbound7d?: number | null;
    outbound30d?: number | null;
    outbound90d?: number | null;
    outbound365d?: number | null;
    inbound7d?: number | null;
    inbound30d?: number | null;
    inbound90d?: number | null;
    inbound365d?: number | null;
    scopeQuery?: string | null;
    recipients?: Array<{
      email?: string;
      outbound7d?: number | null;
      outbound30d?: number | null;
      outbound90d?: number | null;
      outbound365d?: number | null;
      inbound7d?: number | null;
      inbound30d?: number | null;
      inbound90d?: number | null;
      inbound365d?: number | null;
      lastOutboundAt?: string | null;
      lastInboundAt?: string | null;
      consecutiveUnansweredOutbound?: number | null;
      daysSinceLastOutbound?: number | null;
      distinctProposals?: number | null;
      followUpCount?: number | null;
      directMessages?: number | null;
      ccOnlyMessages?: number | null;
    }>;
    source?: string;
  };
  timeline?: ReportTimelineEvent[];
  gmailLinks?: GmailLink[];
  suspendProspecting?: boolean;
  suspendReason?: string | null;
  /** Gates déterministes (indépendants de la reco LLM). */
  sendGates?: {
    canDraft?: boolean;
    commerciallyEligible?: boolean;
    canSend?: boolean;
    requiresHumanApproval?: boolean;
    blockingReasons?: string[];
    cooldownUntil?: string | null;
    hasSendableRecipient?: boolean;
    decision?: string;
    pressureHigh?: boolean;
  };
  canDraft?: boolean;
  commerciallyEligible?: boolean;
  canSend?: boolean;
  requiresHumanApproval?: boolean;
  blockingReasons?: string[];
  cooldownUntil?: string | null;
  hasSendableRecipient?: boolean;
};

export type CommercialIntelLiveProgress = {
  step?: string;
  label?: string;
  detail?: string | null;
  at?: string;
  brandName?: string;
};

const STEP_DEFS = [
  { id: "cache_check", label: "Vérification du cache" },
  { id: "preflight", label: "Préparation dossier" },
  { id: "contacts", label: "Identification des contacts" },
  { id: "gmail_search", label: "Recherche Gmail" },
  { id: "thread_read", label: "Lecture des conversations" },
  { id: "analysis", label: "Analyse de la relation" },
  { id: "synthesis_done", label: "Recommandation finale" },
  { id: "drafting", label: "Rédaction" },
] as const;

function decisionStyle(decision: string | undefined): {
  bg: string;
  fg: string;
  label: string;
} {
  const d = String(decision || "").toUpperCase();
  if (d === "PROCEED")
    return { bg: "color-mix(in srgb, #C8F285 55%, white)", fg: LICORICE, label: "PROCEED" };
  if (d === "ADAPT")
    return { bg: "#FEF3C7", fg: "#92400E", label: "ADAPT" };
  if (d === "BLOCK")
    return { bg: "#FEE2E2", fg: "#991B1B", label: "BLOCK" };
  if (d === "MANUAL_REVIEW")
    return { bg: "#E0E7FF", fg: "#3730A3", label: "MANUAL_REVIEW" };
  return { bg: "#F3F4F6", fg: "#4B5563", label: d || "—" };
}

function formatWhen(iso?: string | null): string {
  if (!iso) return "—";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString("fr-FR", {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return String(iso);
  }
}

function Metric({
  label,
  value,
  hint,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
}) {
  return (
    <div
      className="rounded-xl border px-3 py-2.5"
      style={{ borderColor: LINE, background: "white" }}
      title={hint}
    >
      <p
        className="m-0 text-[10px] font-semibold uppercase tracking-[0.06em] opacity-55"
        style={{ color: LICORICE }}
      >
        {label}
      </p>
      <p className="m-0 mt-1 text-[15px] font-semibold" style={{ color: LICORICE }}>
        {value}
      </p>
    </div>
  );
}

function Section({
  title,
  children,
  defaultOpen = true,
}: {
  title: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section
      className="overflow-hidden rounded-2xl border"
      style={{ borderColor: LINE, background: "white" }}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left"
      >
        <h3
          className="m-0 text-[13px] font-semibold tracking-tight"
          style={{ color: LICORICE, fontFamily: "Spectral, Georgia, serif" }}
        >
          {title}
        </h3>
        {open ? (
          <ChevronDown className="h-4 w-4 opacity-50" />
        ) : (
          <ChevronRight className="h-4 w-4 opacity-50" />
        )}
      </button>
      {open ? (
        <div className="border-t px-4 pb-4 pt-3" style={{ borderColor: LINE }}>
          {children}
        </div>
      ) : null}
    </section>
  );
}

function EvidencePill({ state }: { state: EvidenceState }) {
  const colors: Record<EvidenceState, { bg: string; fg: string }> = {
    found: { bg: "color-mix(in srgb, #C8F285 50%, white)", fg: LICORICE },
    verified_absent: { bg: "#E5E7EB", fg: "#374151" },
    not_found: { bg: "#F3F4F6", fg: "#6B7280" },
    unknown: { bg: "#FEF3C7", fg: "#92400E" },
  };
  const c = colors[state];
  return (
    <span
      className="inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold"
      style={{ background: c.bg, color: c.fg }}
    >
      {evidenceLabel(state)}
    </span>
  );
}

function FactRow({
  label,
  items,
  emptyState = "not_found",
}: {
  label: string;
  items?: string[] | null;
  emptyState?: EvidenceState;
}) {
  const list = Array.isArray(items)
    ? items.map((x) => String(x || "").trim()).filter(Boolean)
    : [];
  const state = list.length > 0 ? "found" : emptyState;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <p className="m-0 text-[12px] font-semibold" style={{ color: LICORICE }}>
          {label}
        </p>
        <EvidencePill state={state} />
      </div>
      {list.length > 0 ? (
        <ul className="m-0 list-none space-y-1 p-0">
          {list.map((x, i) => (
            <li
              key={`${label}-${i}`}
              className="rounded-lg px-2.5 py-1.5 text-[12px] leading-snug"
              style={{ background: CREAM, color: LICORICE }}
            >
              {x}
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-[12px] opacity-55" style={{ color: LICORICE }}>
          {state === "verified_absent"
            ? "Absence vérifiée dans la couverture analysée."
            : state === "unknown"
              ? "Non établi — couverture insuffisante."
              : "Aucun élément trouvé dans les sources lues."}
        </p>
      )}
    </div>
  );
}

function numOrDash(n: number | null | undefined): ReactNode {
  if (typeof n === "number" && Number.isFinite(n)) return n;
  return (
    <span className="text-[12px] font-medium opacity-50">Non mesuré</span>
  );
}

export function CommercialIntelPanel({
  intel,
  liveProgress,
  loading = false,
  accent = OLD_ROSE,
  variant = "wizard",
  onRefresh,
  onGenerateMail,
  onOpenSources,
  onAcknowledgeCommercialSend,
  refreshDisabled,
  generateDisabled,
  generateBlockedReason,
  acknowledgeBusy = false,
}: {
  intel: CommercialIntelSnap | null | undefined;
  liveProgress?: CommercialIntelLiveProgress | null;
  loading?: boolean;
  accent?: string;
  variant?: "wizard" | "card" | "compact";
  onRefresh?: () => void;
  onGenerateMail?: () => void;
  onOpenSources?: () => void;
  /** Validation humaine explicite avant « Prêt à envoyer ». */
  onAcknowledgeCommercialSend?: (justification: string) => void | Promise<void>;
  refreshDisabled?: boolean;
  generateDisabled?: boolean;
  generateBlockedReason?: string | null;
  acknowledgeBusy?: boolean;
}) {
  const [techOpen, setTechOpen] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [approvalJustification, setApprovalJustification] = useState("");

  const hasReport = Boolean(intel?.context || intel?.global);
  const showProgress = loading || Boolean(liveProgress);

  const progressList = useMemo(() => {
    const fromSnap = Array.isArray(intel?.metrics?.progress)
      ? intel!.metrics!.progress!
      : [];
    if (liveProgress?.step) {
      return [
        ...fromSnap,
        {
          step: liveProgress.step,
          label: liveProgress.label,
          detail: liveProgress.detail,
          at: liveProgress.at,
        },
      ];
    }
    return fromSnap;
  }, [intel, liveProgress]);

  const lastStep = progressList[progressList.length - 1]?.step || "";
  const lastIdx = STEP_DEFS.findIndex((s) => s.id === lastStep);

  const g = intel?.global || {};
  const ctx = intel?.context || {};
  const m = intel?.metrics || {};
  const vol = intel?.volumeMetrics || {};
  const decision = ctx.decision || g.decision;
  const dStyle = decisionStyle(decision);
  const timeline = Array.isArray(intel?.timeline) ? intel!.timeline! : [];
  const contacts = [
    ...(Array.isArray(ctx.contacts) ? ctx.contacts : []),
    ...(Array.isArray(g.contacts) ? g.contacts : []),
  ];
  const seenEmails = new Set<string>();
  const uniqueContacts = contacts.filter((c) => {
    const key = `${c.email || ""}|${c.name || ""}`.toLowerCase();
    if (seenEmails.has(key)) return false;
    seenEmails.add(key);
    return Boolean(c.name || c.email);
  });
  const preferred = ctx.preferredContact || g.preferredContact || null;
  const pitchState = talentPitchEvidence(ctx.talentPreviouslyPitched);
  const writing = Array.isArray(ctx.writingInstructions)
    ? ctx.writingInstructions.filter(Boolean)
    : [];
  const gmailLinks = Array.isArray(intel?.gmailLinks) ? intel!.gmailLinks! : [];
  const collabCount =
    (g.confirmedPaidCollaborations?.length || 0) +
    (g.confirmedGiftingCollaborations?.length || 0);

  const gates = intel?.sendGates || {
    canDraft: intel?.canDraft,
    commerciallyEligible: intel?.commerciallyEligible,
    canSend: intel?.canSend,
    requiresHumanApproval: intel?.requiresHumanApproval,
    blockingReasons: intel?.blockingReasons,
    cooldownUntil: intel?.cooldownUntil,
    hasSendableRecipient: intel?.hasSendableRecipient,
  };
  const commerciallyEligible =
    gates.commerciallyEligible === true ||
    (gates.commerciallyEligible === undefined && gates.canDraft === true);
  const requiresApproval =
    gates.requiresHumanApproval === true ||
    (commerciallyEligible &&
      gates.canSend === false &&
      gates.hasSendableRecipient !== false);
  const gateReasons = Array.isArray(gates.blockingReasons)
    ? gates.blockingReasons.filter(Boolean)
    : [];

  const executiveLines = [
    ctx.decisionReason || g.decisionReason,
    ctx.relationshipStatus || g.relationshipStatus,
    ctx.commercialPressure || g.commercialPressure
      ? `Pression commerciale : ${ctx.commercialPressure || g.commercialPressure}`
      : null,
    ctx.recommendedAngle ? `Angle : ${ctx.recommendedAngle}` : null,
  ]
    .map((x) => String(x || "").trim())
    .filter(Boolean)
    .slice(0, 5);

  if (!hasReport && !showProgress) return null;

  const compact = variant === "compact";
  const detailDefaultOpen = !compact;

  return (
    <div
      className={compact ? "space-y-3" : "space-y-3 rounded-2xl border p-3 sm:p-4"}
      style={
        compact
          ? { color: LICORICE }
          : {
              borderColor: LINE,
              background: `linear-gradient(180deg, ${CREAM} 0%, #fff 42%)`,
              color: LICORICE,
            }
      }
    >
      {/* Header — masqué en compact (le wizard INDIV fournit déjà le hero) */}
      {!compact ? (
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <p
              className="m-0 text-[10px] font-semibold uppercase tracking-[0.14em]"
              style={{ color: accent }}
            >
              Glow Up Agency
            </p>
            <h2
              className="m-0 mt-0.5 text-[17px] font-semibold leading-tight sm:text-[19px]"
              style={{ fontFamily: "Spectral, Georgia, serif", color: LICORICE }}
            >
              Commercial Intelligence
            </h2>
            {intel?.version ? (
              <p className="m-0 mt-0.5 text-[11px] opacity-50">{intel.version}</p>
            ) : null}
          </div>
          {decision ? (
            <span
              className="rounded-full px-2.5 py-1 text-[11px] font-bold tracking-wide"
              style={{ background: dStyle.bg, color: dStyle.fg }}
            >
              {dStyle.label}
            </span>
          ) : showProgress ? (
            <span
              className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold"
              style={{ background: CREAM, color: LICORICE }}
            >
              <Loader2 className="h-3 w-3 animate-spin" />
              Analyse en cours
            </span>
          ) : null}
        </div>
      ) : null}

      {/* Gates déterministes — rédaction ≠ envoi */}
      {hasReport &&
      (gates.canDraft !== undefined ||
        gates.canSend !== undefined ||
        requiresApproval ||
        gateReasons.length > 0) ? (
        <div
          className="rounded-2xl border px-3 py-3"
          style={{
            borderColor: requiresApproval
              ? "color-mix(in srgb, #D97706 45%, transparent)"
              : LINE,
            background: requiresApproval ? "#FFFBEB" : "white",
          }}
        >
          <p className="m-0 mb-1.5 text-[11px] font-semibold uppercase tracking-wide opacity-55">
            Autorisations commerciales
          </p>
          <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold">
            <span
              className="rounded-full px-2 py-0.5"
              style={{
                background:
                  gates.canDraft === false
                    ? "#FEE2E2"
                    : "color-mix(in srgb, #C8F285 55%, white)",
                color: gates.canDraft === false ? "#991B1B" : LICORICE,
              }}
            >
              Rédaction {gates.canDraft === false ? "bloquée" : "OK"}
            </span>
            <span
              className="rounded-full px-2 py-0.5"
              style={{
                background: commerciallyEligible
                  ? "color-mix(in srgb, #C8F285 40%, white)"
                  : "#FEE2E2",
                color: commerciallyEligible ? LICORICE : "#991B1B",
              }}
              title="Politique commerciale (indépendante du destinataire)"
            >
              {commerciallyEligible
                ? "Éligible commercialement"
                : "Non éligible"}
            </span>
            <span
              className="rounded-full px-2 py-0.5"
              style={{
                background:
                  gates.canSend === true
                    ? "color-mix(in srgb, #C8F285 55%, white)"
                    : "#FEE2E2",
                color: gates.canSend === true ? LICORICE : "#991B1B",
              }}
              title="Autorisation effective d’envoi (destinataire + gates)"
            >
              Envoi {gates.canSend === true ? "autorisé" : "non autorisé"}
            </span>
            {gates.hasSendableRecipient === false ? (
              <span
                className="rounded-full px-2 py-0.5"
                style={{ background: "#FEF3C7", color: "#92400E" }}
              >
                Destinataire manquant
              </span>
            ) : null}
            {requiresApproval ? (
              <span
                className="rounded-full px-2 py-0.5"
                style={{ background: "#FEF3C7", color: "#92400E" }}
              >
                Validation humaine requise
              </span>
            ) : null}
          </div>
          {gateReasons.length > 0 ? (
            <ul className="mt-2 mb-0 list-disc space-y-0.5 pl-4 text-[12px] opacity-80">
              {gateReasons.slice(0, 4).map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          ) : null}
          {gates.cooldownUntil ? (
            <p className="m-0 mt-1.5 text-[11px] opacity-60">
              Cooldown jusqu’au{" "}
              {new Date(gates.cooldownUntil).toLocaleDateString("fr-FR")}
            </p>
          ) : null}
          {requiresApproval &&
          gates.canDraft !== false &&
          onAcknowledgeCommercialSend ? (
            <div className="mt-2 space-y-1.5">
              <textarea
                value={approvalJustification}
                onChange={(e) => setApprovalJustification(e.target.value)}
                rows={2}
                placeholder="Justification de la validation humaine (obligatoire)…"
                className="w-full rounded-xl border px-2.5 py-2 text-[12px]"
                style={{ borderColor: LINE, color: LICORICE }}
              />
              <button
                type="button"
                disabled={
                  acknowledgeBusy ||
                  approvalJustification.trim().length < 5
                }
                onClick={() =>
                  void onAcknowledgeCommercialSend(
                    approvalJustification.trim()
                  )
                }
                className="rounded-xl px-3 py-1.5 text-[12px] font-semibold disabled:opacity-50"
                style={{ background: TEA_GREEN, color: LICORICE }}
              >
                {acknowledgeBusy
                  ? "Enregistrement…"
                  : "Valider l’envoi commercial"}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Progress */}
      {showProgress ? (
        <div
          className="rounded-2xl border px-3 py-3"
          style={{ borderColor: LINE, background: "white" }}
        >
          <p className="m-0 mb-2 text-[11px] font-semibold uppercase tracking-wide opacity-55">
            Progression
          </p>
          <ol className="m-0 grid list-none gap-1.5 p-0 sm:grid-cols-2">
            {STEP_DEFS.filter((s) => s.id !== "drafting" || lastStep === "drafting").map(
              (s, i) => {
                const done = lastIdx >= i;
                const active = lastStep === s.id;
                const event = [...progressList]
                  .reverse()
                  .find((p) => p.step === s.id);
                return (
                  <li
                    key={s.id}
                    className="flex items-start gap-2 rounded-xl px-2 py-1.5 text-[12px]"
                    style={{
                      background: active
                        ? `color-mix(in srgb, ${accent} 14%, white)`
                        : done
                          ? CREAM
                          : "transparent",
                      opacity: done || active ? 1 : 0.45,
                    }}
                  >
                    <span
                      className="mt-0.5 h-2 w-2 shrink-0 rounded-full"
                      style={{
                        background: done || active ? accent : "#D1D5DB",
                      }}
                    />
                    <span>
                      <span className="font-medium">{s.label}</span>
                      {event?.detail ? (
                        <span className="mt-0.5 block text-[11px] opacity-60">
                          {String(event.detail).slice(0, 80)}
                        </span>
                      ) : null}
                    </span>
                  </li>
                );
              }
            )}
          </ol>
          <div className="mt-3 flex flex-wrap gap-3 text-[11px] opacity-70">
            <span>{m.searches ?? "—"} recherches</span>
            <span>{m.threadsRead ?? "—"} conversations</span>
            <span>
              {typeof m.durationMs === "number"
                ? `${Math.round(m.durationMs / 1000)}s`
                : liveProgress?.at
                  ? "…"
                  : "—"}
            </span>
            <span>
              {typeof m.estimatedCostUsd === "number"
                ? `~$${m.estimatedCostUsd.toFixed(3)}`
                : "coût…"}
            </span>
          </div>
        </div>
      ) : null}

      {hasReport ? (
        <>
          {/* Métadonnées réelles — toujours visibles (pas de fallback silencieux) */}
          <div
            className="flex flex-wrap gap-x-3 gap-y-1 rounded-xl border px-3 py-2 text-[11px]"
            style={{ borderColor: LINE, background: "white", color: LICORICE }}
          >
            <span className="font-semibold opacity-70">
              {intel?.version || "version —"}
            </span>
            <span>
              modèle{" "}
              <span className="font-semibold">{m.model || "—"}</span>
              {m.tier ? ` · ${m.tier}` : ""}
            </span>
            <span>
              coût{" "}
              <span className="font-semibold">
                {typeof m.estimatedCostUsd === "number"
                  ? `$${m.estimatedCostUsd.toFixed(4)}`
                  : "—"}
              </span>
            </span>
            <span>
              durée{" "}
              <span className="font-semibold">
                {typeof m.durationMs === "number"
                  ? `${Math.round(m.durationMs / 1000)}s`
                  : "—"}
              </span>
            </span>
            <span>
              couverture{" "}
              <span className="font-semibold">
                {m.threadsRead ?? g.coverage?.threadsRead ?? "—"} thr ·{" "}
                {m.messagesRead ?? g.coverage?.messagesRead ?? "—"} msgs
                {g.coverage?.incomplete || ctx.coverage?.incomplete
                  ? " · incomplète"
                  : ""}
              </span>
            </span>
            {(m.fromCacheGlobal || m.fromCacheContext) && (
              <span className="font-semibold opacity-70">cache hit</span>
            )}
          </div>

          {/* 1. Executive Summary — masqué en compact (déjà dans le hero wizard) */}
          {!compact ? (
            <Section title="1. Executive Summary">
              <div className="space-y-2">
                {executiveLines.map((line, i) => (
                  <p
                    key={i}
                    className="m-0 text-[13px] leading-relaxed"
                    style={{ color: LICORICE }}
                  >
                    {line}
                  </p>
                ))}
                <div className="mt-2 flex flex-wrap gap-2">
                  <span
                    className="rounded-full px-2.5 py-1 text-[11px] font-semibold"
                    style={{ background: dStyle.bg, color: dStyle.fg }}
                  >
                    Décision · {dStyle.label}
                  </span>
                  <span
                    className="rounded-full px-2.5 py-1 text-[11px] font-medium"
                    style={{ background: CREAM }}
                  >
                    Relation ·{" "}
                    {ctx.relationshipStatus || g.relationshipStatus || "—"}
                  </span>
                  <span
                    className="rounded-full px-2.5 py-1 text-[11px] font-medium"
                    style={{ background: CREAM }}
                  >
                    Scan · {ctx.scanStatus || g.scanStatus || "—"}
                  </span>
                </div>
              </div>
            </Section>
          ) : null}

          {/* 2. Indicateurs */}
          <Section
            title={compact ? "Indicateurs Gmail" : "2. Indicateurs commerciaux"}
            defaultOpen
          >
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Metric label="Envois 7 j" value={numOrDash(vol.outbound7d)} />
              <Metric label="Envois 30 j" value={numOrDash(vol.outbound30d)} hint="Count Gmail backend to:@domaine" />
              <Metric label="Envois 90 j" value={numOrDash(vol.outbound90d)} />
              <Metric label="Envois 365 j" value={numOrDash(vol.outbound365d)} />
              <Metric label="Réponses 7 j" value={numOrDash(vol.inbound7d)} />
              <Metric label="Réponses 30 j" value={numOrDash(vol.inbound30d)} hint="Count Gmail backend from:@domaine" />
              <Metric label="Réponses 90 j" value={numOrDash(vol.inbound90d)} />
              <Metric label="Réponses 365 j" value={numOrDash(vol.inbound365d)} />
              <Metric
                label="Dernier envoi"
                value={
                  g.lastOutboundAt || ctx.lastOutboundAt ? (
                    <span className="text-[12px] font-semibold">
                      {formatWhen(g.lastOutboundAt || ctx.lastOutboundAt)}
                    </span>
                  ) : (
                    <span className="text-[12px] font-medium opacity-50">
                      Non trouvé
                    </span>
                  )
                }
              />
              <Metric
                label="Dernière réponse"
                value={
                  g.lastInboundAt || ctx.lastInboundAt ? (
                    <span className="text-[12px] font-semibold">
                      {formatWhen(g.lastInboundAt || ctx.lastInboundAt)}
                    </span>
                  ) : (
                    <span className="text-[12px] font-medium opacity-50">
                      Non trouvé
                    </span>
                  )
                }
              />
              <Metric
                label="Pression"
                value={
                  <span className="text-[13px]">
                    {ctx.commercialPressure || g.commercialPressure || (
                      <span className="opacity-50">Non établie</span>
                    )}
                  </span>
                }
              />
              <Metric label="Collabs confirmées" value={collabCount} />
            </div>
            {Array.isArray(vol.recipients) && vol.recipients.length > 0 ? (
              <div className="mt-3 space-y-2">
                <p className="m-0 text-[11px] font-semibold uppercase tracking-wide opacity-55">
                  Par destinataire
                </p>
                {vol.recipients.slice(0, 6).map((r) => (
                  <div
                    key={r.email || Math.random()}
                    className="rounded-xl px-3 py-2 text-[12px]"
                    style={{ background: CREAM }}
                  >
                    <p className="m-0 font-semibold">{r.email}</p>
                    <p className="mb-0 mt-1 opacity-70">
                      out 7/30/90/365 : {numOrDash(r.outbound7d)}/
                      {numOrDash(r.outbound30d)}/{numOrDash(r.outbound90d)}/
                      {numOrDash(r.outbound365d)} · in :{" "}
                      {numOrDash(r.inbound7d)}/{numOrDash(r.inbound30d)}/
                      {numOrDash(r.inbound90d)}/{numOrDash(r.inbound365d)}
                    </p>
                    <p className="mb-0 mt-0.5 opacity-70">
                      dernier envoi {formatWhen(r.lastOutboundAt) || "—"} ·
                      dernière réponse {formatWhen(r.lastInboundAt) || "—"} ·
                      streak sans réponse{" "}
                      {numOrDash(r.consecutiveUnansweredOutbound)} · j depuis
                      envoi {numOrDash(r.daysSinceLastOutbound)} · propositions{" "}
                      {numOrDash(r.distinctProposals)} · relances{" "}
                      {numOrDash(r.followUpCount)}
                    </p>
                    <p className="mb-0 mt-0.5 opacity-55">
                      direct {numOrDash(r.directMessages)} · CC only{" "}
                      {numOrDash(r.ccOnlyMessages)}
                    </p>
                  </div>
                ))}
              </div>
            ) : null}
            {Array.isArray(g.intermediaries) && g.intermediaries.length > 0 ? (
              <div className="mt-3 space-y-1.5">
                <p className="m-0 text-[11px] font-semibold uppercase tracking-wide opacity-55">
                  Intermédiaires
                </p>
                {g.intermediaries.slice(0, 8).map((i, idx) => (
                  <p key={`${i.name}-${idx}`} className="m-0 text-[12px]">
                    <span className="font-semibold">{i.name}</span>
                    {i.type ? ` · ${i.type}` : ""}
                    {i.market ? ` · ${i.market}` : ""}
                    {i.role ? ` — ${i.role}` : ""}
                  </p>
                ))}
              </div>
            ) : null}
            {vol.source && vol.source !== "gmail_backend_count" ? (
              <p className="mb-0 mt-2 text-[11px] opacity-50">
                Volumes non mesurés côté backend pour cette analyse (cache ou
                domaine inconnu).
              </p>
            ) : (
              <p className="mb-0 mt-2 text-[11px] opacity-50">
                Volumes = counts Gmail Leyna (backend)
                {vol.scopeQuery ? ` · périmètre ${vol.scopeQuery}` : ""} — pas
                d’estimation modèle. Auto-replies exclus du raisonnement
                « dernière réponse ».
              </p>
            )}
          </Section>

          {/* 3. Interlocuteurs */}
          <Section
            title={compact ? "Interlocuteurs prioritaires" : "3. Interlocuteurs"}
            defaultOpen
          >
            {uniqueContacts.length === 0 ? (
              <p className="m-0 text-[12px] opacity-55">
                Aucun interlocuteur identifié dans les sources lues.
              </p>
            ) : (
              <div className="space-y-2">
                {uniqueContacts.slice(0, compact ? 6 : 12).map((c, i) => {
                  const isPref =
                    preferred &&
                    ((preferred.email &&
                      c.email &&
                      preferred.email.toLowerCase() ===
                        c.email.toLowerCase()) ||
                      preferred.name === c.name);
                  return (
                    <div
                      key={`${c.email || c.name}-${i}`}
                      className="rounded-xl border px-3 py-2.5"
                      style={{
                        borderColor: isPref ? accent : LINE,
                        background: isPref
                          ? `color-mix(in srgb, ${accent} 8%, white)`
                          : CREAM,
                      }}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <p
                          className="m-0 text-[13px] font-semibold"
                          style={{ color: LICORICE }}
                        >
                          {c.name || "Sans nom"}
                        </p>
                        {isPref ? (
                          <span
                            className="rounded-full px-2 py-0.5 text-[10px] font-bold"
                            style={{ background: accent, color: "#fff" }}
                          >
                            Prioritaire
                          </span>
                        ) : null}
                      </div>
                      <p className="m-0 mt-0.5 text-[12px] opacity-70">
                        {[c.role, c.email].filter(Boolean).join(" · ") || "—"}
                      </p>
                      {!compact ? (
                        <p className="m-0 mt-1 text-[11px] opacity-60">
                          {[
                            c.proximity
                              ? `Proximité / ton : ${c.proximity}`
                              : null,
                            c.notes || null,
                          ]
                            .filter(Boolean)
                            .join(" · ") || "Historique / marché : non précisé"}
                        </p>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </Section>

          {/* Alertes commerciales (compact : visibles tout de suite) */}
          {compact &&
          ((g.optOutSignals || []).length > 0 ||
            intel?.suspendProspecting ||
            (g.unansweredClientRequests || []).length > 0 ||
            (g.activeNegotiations || []).length > 0) ? (
            <Section title="Alertes commerciales" defaultOpen>
              <div className="space-y-2">
                {intel?.suspendProspecting ? (
                  <p className="m-0 rounded-lg px-2.5 py-2 text-[12px] font-semibold text-rose-800" style={{ background: "#FEF2F2" }}>
                    {intel.suspendReason || "Prospection suspendue"}
                  </p>
                ) : null}
                <FactRow label="Opt-out / restrictions" items={g.optOutSignals} emptyState="not_found" />
                <FactRow label="Demandes client en attente" items={g.unansweredClientRequests} />
                <FactRow label="Négociations ouvertes" items={g.activeNegotiations} />
              </div>
            </Section>
          ) : null}

          {/* 4. Timeline — replié en compact */}
          <Section
            title={compact ? "Historique commercial" : "4. Historique commercial"}
            defaultOpen={detailDefaultOpen}
          >
            {timeline.length === 0 ? (
              <p className="m-0 text-[12px] opacity-55">
                Aucun événement daté extractible des faits vérifiés.
              </p>
            ) : (
              <ol className="relative m-0 list-none space-y-0 p-0">
                {timeline.map((ev, i) => (
                  <li key={ev.id} className="relative flex gap-3 pb-4">
                    <div className="flex w-3 flex-col items-center">
                      <span
                        className="mt-1.5 h-2.5 w-2.5 rounded-full"
                        style={{ background: accent }}
                      />
                      {i < timeline.length - 1 ? (
                        <span
                          className="mt-1 w-px flex-1"
                          style={{ background: LINE }}
                        />
                      ) : null}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="m-0 text-[11px] font-semibold opacity-55">
                        {ev.dateLabel}
                        {ev.outcome ? ` · ${ev.outcome}` : ""}
                      </p>
                      <p className="m-0 mt-0.5 text-[12px] leading-snug">
                        {ev.summary}
                      </p>
                      {ev.gmailUrl ? (
                        <a
                          href={ev.gmailUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium underline-offset-2 hover:underline"
                          style={{ color: accent }}
                        >
                          Ouvrir dans Gmail
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </Section>

          {/* 5. Situation actuelle */}
          <Section
            title={
              compact
                ? "Situation commerciale"
                : "5. Situation commerciale actuelle"
            }
            defaultOpen={detailDefaultOpen}
          >
            <div className="space-y-3">
              <FactRow
                label="Collaborations rémunérées"
                items={g.confirmedPaidCollaborations}
              />
              <FactRow
                label="Giftings"
                items={g.confirmedGiftingCollaborations}
              />
              <FactRow
                label="Contraintes budgétaires"
                items={g.historicalBudgetConstraints}
                emptyState="unknown"
              />
              {!compact ? (
                <>
                  <FactRow
                    label="Négociations ouvertes"
                    items={g.activeNegotiations}
                  />
                  <FactRow
                    label="Demandes client en attente"
                    items={g.unansweredClientRequests}
                  />
                  <FactRow
                    label="Opt-out / restrictions"
                    items={[
                      ...(g.optOutSignals || []),
                      ...(ctx.limitations || []).filter((l) =>
                        /opt.?out|refus|block/i.test(l)
                      ),
                    ]}
                    emptyState={
                      intel?.suspendProspecting ? "found" : "not_found"
                    }
                  />
                </>
              ) : null}
            </div>
          </Section>

          {/* 6. Talent */}
          <Section
            title={compact ? "Analyse talent" : "6. Analyse spécifique au talent"}
            defaultOpen={detailDefaultOpen}
          >
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <p className="m-0 text-[12px] font-semibold">
                  Talent déjà proposé
                </p>
                <EvidencePill state={pitchState} />
                <span className="text-[12px] opacity-70">
                  {ctx.talentPreviouslyPitched === true
                    ? "Oui"
                    : ctx.talentPreviouslyPitched === false
                      ? "Non (absence vérifiée sur la couverture)"
                      : "Non établi"}
                </span>
              </div>
              <FactRow
                label="Précédents retours / pitches"
                items={
                  ctx.previousTalentPitches?.length
                    ? ctx.previousTalentPitches
                    : g.previousTalentPitches
                }
                emptyState={
                  pitchState === "verified_absent"
                    ? "verified_absent"
                    : listEvidence(
                        ctx.previousTalentPitches?.length
                          ? ctx.previousTalentPitches
                          : g.previousTalentPitches
                      )
                }
              />
              <div>
                <p className="m-0 text-[12px] font-semibold">Meilleur angle</p>
                <p className="m-0 mt-1 text-[13px] leading-snug">
                  {ctx.recommendedAngle || (
                    <span className="opacity-50">Non établi</span>
                  )}
                </p>
              </div>
              <FactRow
                label="Opportunité identifiée"
                items={
                  ctx.inboundOpportunities?.length
                    ? ctx.inboundOpportunities
                    : g.inboundOpportunities
                }
              />
            </div>
          </Section>

          {/* 7. Recommandation */}
          <Section
            title={
              compact
                ? "Recommandation commerciale"
                : "7. Recommandation du directeur commercial IA"
            }
            defaultOpen
          >
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="rounded-xl px-3 py-2.5" style={{ background: CREAM }}>
                <p className="m-0 text-[10px] font-semibold uppercase opacity-50">
                  Prospecter maintenant ?
                </p>
                <p className="m-0 mt-1 text-[13px] font-semibold">
                  {intel?.suspendProspecting || decision === "BLOCK"
                    ? "Non — bloqué"
                    : gates.cooldownUntil &&
                        new Date(gates.cooldownUntil).getTime() > Date.now()
                      ? `Non — cooldown jusqu’au ${new Date(
                          gates.cooldownUntil
                        ).toLocaleDateString("fr-FR")}`
                      : gates.canSend === false &&
                          gates.requiresHumanApproval === true
                        ? "Pas d’envoi immédiat — validation humaine / gates"
                        : decision === "MANUAL_REVIEW"
                          ? "Revue manuelle requise"
                          : decision === "ADAPT" || decision === "PROCEED"
                            ? gates.canSend === true
                              ? "Oui, avec adaptation"
                              : "Rédaction OK — envoi non autorisé pour l’instant"
                            : "Non établi"}
                </p>
              </div>
              <div className="rounded-xl px-3 py-2.5" style={{ background: CREAM }}>
                <p className="m-0 text-[10px] font-semibold uppercase opacity-50">
                  Qui contacter ?
                </p>
                <p className="m-0 mt-1 text-[13px] font-semibold">
                  {preferred
                    ? `${preferred.name || ""}${
                        preferred.email ? ` · ${preferred.email}` : ""
                      }`
                    : uniqueContacts[0]
                      ? `${uniqueContacts[0].name || ""}${
                          uniqueContacts[0].email
                            ? ` · ${uniqueContacts[0].email}`
                            : ""
                        }`
                      : "Non établi"}
                </p>
              </div>
              <div className="rounded-xl px-3 py-2.5 sm:col-span-2" style={{ background: CREAM }}>
                <p className="m-0 text-[10px] font-semibold uppercase opacity-50">
                  Approche
                </p>
                <p className="m-0 mt-1 text-[13px] leading-snug">
                  {ctx.recommendedAngle ||
                    ctx.decisionReason ||
                    "Non établi"}
                </p>
              </div>
              <div className="rounded-xl px-3 py-2.5 sm:col-span-2" style={{ background: CREAM }}>
                <p className="m-0 text-[10px] font-semibold uppercase opacity-50">
                  Éléments à éviter
                </p>
                <ul className="mb-0 mt-1 list-disc pl-4 text-[12px]">
                  {(writing.filter((w) =>
                    /éviter|ne pas|pas de|interdiction|restriction/i.test(w)
                  ).length
                    ? writing.filter((w) =>
                        /éviter|ne pas|pas de|interdiction|restriction/i.test(w)
                      )
                    : [
                        "Ne pas inventer d’historique",
                        "Ne pas proposer de gifting spontanément",
                      ]
                  ).map((x, i) => (
                    <li key={i}>{x}</li>
                  ))}
                </ul>
              </div>
            </div>
          </Section>

          {/* 8. Consignes rédactionnelles */}
          <Section
            title={compact ? "Consignes rédactionnelles" : "8. Consignes rédactionnelles"}
            defaultOpen={detailDefaultOpen}
          >
            {writing.length === 0 ? (
              <p className="m-0 text-[12px] opacity-55">
                Aucune consigne structurée transmise au moteur de rédaction.
              </p>
            ) : (
              <ul className="m-0 list-none space-y-1.5 p-0">
                {writing.map((x, i) => (
                  <li
                    key={i}
                    className="rounded-lg border px-3 py-2 text-[12px] leading-snug"
                    style={{ borderColor: LINE, background: "white" }}
                  >
                    {x}
                  </li>
                ))}
              </ul>
            )}
            {!compact ? (
              <p className="mb-0 mt-2 text-[11px] opacity-50">
                Ces consignes sont exactement celles injectées dans la rédaction
                INDIV.
              </p>
            ) : null}
          </Section>

          {/* 9. Sources / tech (repliable) */}
          <section
            className="overflow-hidden rounded-2xl border"
            style={{ borderColor: LINE, background: "white" }}
          >
            <button
              type="button"
              onClick={() => setTechOpen((v) => !v)}
              className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left"
            >
              <h3
                className="m-0 text-[13px] font-semibold"
                style={{
                  color: LICORICE,
                  fontFamily: "Spectral, Georgia, serif",
                }}
              >
                9. Sources et transparence
              </h3>
              {techOpen ? (
                <ChevronDown className="h-4 w-4 opacity-50" />
              ) : (
                <ChevronRight className="h-4 w-4 opacity-50" />
              )}
            </button>
            {techOpen ? (
              <div
                className="grid gap-2 border-t px-4 pb-4 pt-3 sm:grid-cols-2"
                style={{ borderColor: LINE }}
              >
                <Metric label="Modèle" value={<span className="text-[13px]">{m.model || "—"}</span>} />
                <Metric label="Tier" value={<span className="text-[13px]">{m.tier || "—"}</span>} />
                <Metric label="Appels outils" value={m.toolCalls ?? "—"} />
                <Metric label="Messages lus" value={m.messagesRead ?? "—"} />
                <Metric label="Conversations uniques" value={m.threadsRead ?? "—"} />
                <Metric label="Recherches" value={m.searches ?? "—"} />
                <Metric
                  label="Période couverte"
                  value={
                    <span className="text-[11px] font-semibold leading-snug">
                      {g.coverage?.periodStart || ctx.coverage?.periodStart
                        ? `${formatWhen(
                            g.coverage?.periodStart || ctx.coverage?.periodStart
                          )} → ${formatWhen(
                            g.coverage?.periodEnd || ctx.coverage?.periodEnd
                          )}`
                        : "Non établie"}
                    </span>
                  }
                />
                <Metric
                  label="Couverture"
                  value={
                    <span className="text-[13px]">
                      {ctx.scanStatus || g.scanStatus || "—"}
                      {g.coverage?.incomplete || ctx.coverage?.incomplete
                        ? " · incomplète"
                        : ""}
                    </span>
                  }
                />
                <Metric
                  label="Coût API"
                  value={
                    typeof m.estimatedCostUsd === "number"
                      ? `$${m.estimatedCostUsd.toFixed(4)}`
                      : "—"
                  }
                />
                <Metric
                  label="Durée"
                  value={
                    typeof m.durationMs === "number"
                      ? `${Math.round(m.durationMs / 1000)}s`
                      : "—"
                  }
                />
                <Metric
                  label="Cache"
                  value={
                    <span className="text-[12px]">
                      {m.fromCacheGlobal || m.fromCacheContext
                        ? [
                            m.fromCacheGlobal ? "global" : null,
                            m.fromCacheContext ? "context" : null,
                          ]
                            .filter(Boolean)
                            .join(" + ")
                        : "non"}
                    </span>
                  }
                />
                <Metric
                  label="Tokens"
                  value={
                    <span className="text-[11px] font-semibold">
                      in {m.inputTokens ?? "—"} · out {m.outputTokens ?? "—"} ·
                      cached {m.cachedTokens ?? "—"}
                    </span>
                  }
                />
                {Array.isArray(m.costByStep) && m.costByStep.length > 0 ? (
                  <div className="sm:col-span-2 mt-1">
                    <p
                      className="m-0 mb-1.5 text-[11px] font-semibold uppercase tracking-wide opacity-60"
                      style={{ color: LICORICE }}
                    >
                      Tokens par appel LLM
                    </p>
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-left text-[11px]">
                        <thead>
                          <tr style={{ color: "rgba(28,25,23,0.55)" }}>
                            <th className="py-1 pr-2 font-medium">Étape</th>
                            <th className="py-1 pr-2 font-medium">in</th>
                            <th className="py-1 pr-2 font-medium">out</th>
                            <th className="py-1 pr-2 font-medium">cached</th>
                            <th className="py-1 pr-2 font-medium">$</th>
                            <th className="py-1 font-medium">ms</th>
                          </tr>
                        </thead>
                        <tbody>
                          {m.costByStep.map((s, i) => (
                            <tr
                              key={`${s.step || "step"}-${i}`}
                              style={{ borderTop: `1px solid ${LINE}` }}
                            >
                              <td className="py-1 pr-2 font-medium">
                                {s.step || `step_${i + 1}`}
                              </td>
                              <td className="py-1 pr-2 tabular-nums">
                                {s.inputTokens ?? "—"}
                              </td>
                              <td className="py-1 pr-2 tabular-nums">
                                {s.outputTokens ?? "—"}
                              </td>
                              <td className="py-1 pr-2 tabular-nums">
                                {s.cachedTokens ?? "—"}
                              </td>
                              <td className="py-1 pr-2 tabular-nums">
                                {typeof s.estimatedCostUsd === "number"
                                  ? s.estimatedCostUsd.toFixed(4)
                                  : "—"}
                              </td>
                              <td className="py-1 tabular-nums">
                                {typeof s.durationMs === "number"
                                  ? Math.round(s.durationMs)
                                  : "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>

          {/* Sources Gmail */}
          {gmailLinks.length > 0 ? (
            <div>
              <button
                type="button"
                onClick={() => {
                  setSourcesOpen((v) => !v);
                  onOpenSources?.();
                }}
                className="inline-flex items-center gap-1 text-[12px] font-semibold"
                style={{ color: accent }}
              >
                {sourcesOpen ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
                Consulter les sources Gmail ({gmailLinks.length})
              </button>
              {sourcesOpen ? (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {gmailLinks.map((l) => (
                    <a
                      key={l.threadId}
                      href={l.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium hover:bg-black/[0.03]"
                      style={{ borderColor: LINE, color: LICORICE }}
                    >
                      {l.threadId.slice(0, 10)}…
                      <ExternalLink className="h-3 w-3 opacity-50" />
                    </a>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {intel?.suspendProspecting ? (
            <div
              className="flex items-start gap-2 rounded-xl border px-3 py-2.5"
              style={{ borderColor: "#FECACA", background: "#FEF2F2" }}
            >
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-700" />
              <p className="m-0 text-[12px] font-semibold text-rose-800">
                Prospection suspendue —{" "}
                {intel.suspendReason || "restriction commerciale"}
              </p>
            </div>
          ) : null}

          {/* Actions */}
          {(onRefresh || onGenerateMail || onOpenSources) && (
            <div className="flex flex-wrap gap-2 pt-1">
              {onRefresh ? (
                <button
                  type="button"
                  onClick={onRefresh}
                  disabled={refreshDisabled || loading}
                  className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-[12px] font-semibold disabled:opacity-50"
                  style={{ borderColor: LINE, color: LICORICE, background: "white" }}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Actualiser l’analyse
                </button>
              ) : null}
              {onOpenSources && gmailLinks.length > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setSourcesOpen(true);
                    onOpenSources();
                    const first = gmailLinks[0];
                    if (first?.url) window.open(first.url, "_blank", "noopener");
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-[12px] font-semibold"
                  style={{ borderColor: LINE, color: LICORICE, background: "white" }}
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Sources Gmail
                </button>
              ) : null}
              {onGenerateMail ? (
                <button
                  type="button"
                  onClick={onGenerateMail}
                  disabled={
                    generateDisabled ||
                    loading ||
                    intel?.suspendProspecting === true ||
                    decision === "BLOCK"
                  }
                  title={
                    generateBlockedReason ||
                    (intel?.suspendProspecting || decision === "BLOCK"
                      ? "Prospection bloquée"
                      : decision === "MANUAL_REVIEW"
                        ? "Revue manuelle recommandée avant rédaction"
                        : undefined)
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-[12px] font-semibold disabled:opacity-50"
                  style={{
                    background: TEA_GREEN,
                    color: LICORICE,
                  }}
                >
                  <Mail className="h-3.5 w-3.5" />
                  Générer le mail
                </button>
              ) : null}
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
