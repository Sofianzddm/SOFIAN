"use client";

import { useState } from "react";

export type SalesWritingMeta = {
  writingProvider?: string;
  promptVersion?: string;
  decision?: string;
  angleUsed?: string;
  commercialOpportunityChosen?: string;
  commercialOpportunityReason?: string;
  commercialOpportunityFacts?: string[];
  writingQc?: {
    passed?: boolean;
    blocking?: string[];
    warnings?: string[];
  };
  writingMetrics?: {
    model?: string;
    durationMs?: number;
    llmCalls?: number;
    rewriteCount?: number;
    estimatedCostUsd?: number;
    totalEstimatedCostUsd?: number;
    draftsCount?: number;
    inputTokens?: number;
    outputTokens?: number;
  };
  needsManualReview?: boolean;
  writingDebug?: {
    promptVersion?: string;
    libraryExampleCount?: number;
    libraryExampleIds?: string[];
    recipientsCount?: number;
    strategicFactsCount?: number;
    joeyCold?: boolean;
    gmailForbidden?: boolean;
    systemPrompt?: string;
    systemPromptChars?: number;
    mode?: string;
    diagnostics?: string[];
    writingContext?: unknown;
  } | null;
};

export type WritingComparePayload = {
  grok?: {
    subject?: string;
    body?: string;
    durationMs?: number;
    model?: string;
    error?: string | null;
  };
  salesWritingAgent?: {
    subject?: string;
    body?: string;
    durationMs?: number;
    model?: string;
    metrics?: { estimatedCostUsd?: number };
    decision?: string;
    error?: string | null;
  };
};

/**
 * Panneau tech + feedback Writing Library + compare admin.
 * N’écrase jamais le brouillon actif lors d’une comparaison.
 */
export function SalesWritingTechPanel({
  meta,
  compare,
  accent = "#C4A4A4",
  onSaveFeedback,
  onCompare,
  compareBusy,
}: {
  meta: SalesWritingMeta | null;
  compare?: WritingComparePayload | null;
  accent?: string;
  onSaveFeedback?: (payload: {
    initialDraft: string;
    correctedDraft: string;
    note: string;
    correctionComment: string;
  }) => Promise<void> | void;
  onCompare?: () => void;
  compareBusy?: boolean;
}) {
  const [open, setOpen] = useState(true);
  const [note, setNote] = useState("");
  const [comment, setComment] = useState("");
  const [corrected, setCorrected] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  if (!meta?.writingProvider && !compare) return null;

  const m = meta?.writingMetrics;
  const costNum =
    typeof m?.totalEstimatedCostUsd === "number"
      ? m.totalEstimatedCostUsd
      : typeof m?.estimatedCostUsd === "number"
        ? m.estimatedCostUsd
        : null;
  const cost = costNum != null ? `$${costNum.toFixed(4)}` : "—";
  const dur =
    typeof m?.durationMs === "number"
      ? `${(m.durationMs / 1000).toFixed(1)}s`
      : "—";
  const draftsCount =
    typeof m?.draftsCount === "number" ? m.draftsCount : null;

  return (
    <div
      className="mt-3 rounded-lg border px-3 py-2 text-[12px]"
      style={{ borderColor: `${accent}55`, background: `${accent}12` }}
    >
      <button
        type="button"
        className="flex w-full items-center justify-between font-medium"
        onClick={() => setOpen((v) => !v)}
      >
        <span>
          Sales Writing · {meta?.writingProvider || "compare"} · {meta?.promptVersion || ""}
        </span>
        <span className="opacity-60">{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <div className="mt-2 space-y-2 opacity-90">
          {meta?.writingProvider && (
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <span>décision: {meta.decision || "—"}</span>
              <span>modèle: {m?.model || "—"}</span>
              <span>coût total: {cost}</span>
              {draftsCount != null ? <span>brouillons: {draftsCount}</span> : null}
              <span>durée: {dur}</span>
              <span>LLM: {m?.llmCalls ?? "—"}</span>
              <span>rewrite: {m?.rewriteCount ?? 0}</span>
              {meta.needsManualReview ? (
                <span className="text-amber-700">revue manuelle</span>
              ) : null}
            </div>
          )}
          {meta?.angleUsed ? (
            <p className="opacity-80">angle: {meta.angleUsed}</p>
          ) : null}

          {meta?.commercialOpportunityChosen ||
          meta?.commercialOpportunityReason ||
          (meta?.commercialOpportunityFacts &&
            meta.commercialOpportunityFacts.length > 0) ? (
            <details className="rounded border border-black/10 bg-white/60 p-2" open>
              <summary className="cursor-pointer font-medium">
                Opportunité commerciale retenue
              </summary>
              <div className="mt-2 space-y-1 text-[11px]">
                {meta.commercialOpportunityChosen ? (
                  <p>
                    <span className="font-medium">Retenue :</span>{" "}
                    {meta.commercialOpportunityChosen}
                  </p>
                ) : null}
                {meta.commercialOpportunityReason ? (
                  <p>
                    <span className="font-medium">Pourquoi :</span>{" "}
                    {meta.commercialOpportunityReason}
                  </p>
                ) : null}
                {meta.commercialOpportunityFacts?.length ? (
                  <ul className="m-0 list-disc pl-4">
                    {meta.commercialOpportunityFacts.map((f) => (
                      <li key={f.slice(0, 48)}>{f}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </details>
          ) : null}

          {meta?.writingDebug ? (
            <details className="rounded border border-black/10 bg-white/60 p-2">
              <summary className="cursor-pointer font-medium">
                Writing Context & prompt exact (admin)
              </summary>
              <div className="mt-2 space-y-2 text-[11px]">
                <div className="flex flex-wrap gap-x-3 gap-y-1 opacity-80">
                  <span>mode: {meta.writingDebug.mode || "—"}</span>
                  <span>
                    library: {meta.writingDebug.libraryExampleCount ?? 0} exemple(s)
                  </span>
                  <span>
                    faits strat.: {meta.writingDebug.strategicFactsCount ?? 0}
                  </span>
                  <span>
                    destinataires: {meta.writingDebug.recipientsCount ?? 0}
                  </span>
                  <span>
                    prompt: {meta.writingDebug.systemPromptChars ?? 0} car.
                  </span>
                </div>
                {meta.writingDebug.diagnostics?.length ? (
                  <ul className="m-0 list-disc pl-4 text-amber-900">
                    {meta.writingDebug.diagnostics.map((d) => (
                      <li key={d}>{d}</li>
                    ))}
                  </ul>
                ) : null}
                <details>
                  <summary className="cursor-pointer font-medium">
                    writingContext JSON
                  </summary>
                  <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-black/[0.04] p-2">
                    {JSON.stringify(meta.writingDebug.writingContext, null, 2)}
                  </pre>
                </details>
                <details>
                  <summary className="cursor-pointer font-medium">
                    systemPrompt complet
                  </summary>
                  <pre className="mt-1 max-h-80 overflow-auto whitespace-pre-wrap rounded bg-black/[0.04] p-2">
                    {meta.writingDebug.systemPrompt || "(vide)"}
                  </pre>
                </details>
              </div>
            </details>
          ) : null}
          {meta?.writingQc?.blocking?.length ? (
            <p className="text-red-700">
              QC bloquant: {meta.writingQc.blocking.join(", ")}
            </p>
          ) : null}
          {meta?.writingQc?.warnings?.length ? (
            <p className="text-amber-800">
              warnings: {meta.writingQc.warnings.join(", ")}
            </p>
          ) : null}

          {onCompare ? (
            <button
              type="button"
              disabled={compareBusy}
              onClick={onCompare}
              className="rounded border px-2 py-1 text-[11px] font-medium disabled:opacity-50"
              style={{ borderColor: accent, color: accent }}
            >
              {compareBusy ? "Comparaison…" : "Comparer Grok vs Sales Writing"}
            </button>
          ) : null}

          {compare ? (
            <div className="grid gap-2 md:grid-cols-2">
              <div className="rounded border border-black/10 p-2">
                <div className="mb-1 font-medium">Grok</div>
                <div className="opacity-70">
                  {compare.grok?.durationMs
                    ? `${(compare.grok.durationMs / 1000).toFixed(1)}s`
                    : "—"}{" "}
                  · {compare.grok?.model || "—"}
                  {compare.grok?.error ? ` · err: ${compare.grok.error}` : ""}
                </div>
                <div className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap text-[11px]">
                  <strong>{compare.grok?.subject}</strong>
                  {"\n"}
                  {stripHtml(compare.grok?.body || "")}
                </div>
              </div>
              <div className="rounded border border-black/10 p-2">
                <div className="mb-1 font-medium">Sales Writing Agent</div>
                <div className="opacity-70">
                  {compare.salesWritingAgent?.durationMs
                    ? `${(compare.salesWritingAgent.durationMs / 1000).toFixed(1)}s`
                    : "—"}{" "}
                  · {compare.salesWritingAgent?.model || "—"} · $
                  {compare.salesWritingAgent?.metrics?.estimatedCostUsd?.toFixed(4) ??
                    "—"}
                  {compare.salesWritingAgent?.error
                    ? ` · err: ${compare.salesWritingAgent.error}`
                    : ""}
                </div>
                <div className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap text-[11px]">
                  <strong>{compare.salesWritingAgent?.subject}</strong>
                  {"\n"}
                  {stripHtml(compare.salesWritingAgent?.body || "")}
                </div>
              </div>
            </div>
          ) : null}

          {onSaveFeedback ? (
            <div className="space-y-1 border-t border-black/10 pt-2">
              <div className="font-medium">Writing Library (feedback explicite)</div>
              <textarea
                className="w-full rounded border border-black/15 bg-white/70 p-1.5 text-[11px]"
                rows={3}
                placeholder="Version corrigée (obligatoire pour enregistrer)"
                value={corrected}
                onChange={(e) => setCorrected(e.target.value)}
              />
              <input
                className="w-full rounded border border-black/15 bg-white/70 p-1.5 text-[11px]"
                placeholder="Note"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
              <textarea
                className="w-full rounded border border-black/15 bg-white/70 p-1.5 text-[11px]"
                rows={2}
                placeholder="Pourquoi ces corrections ?"
                value={comment}
                onChange={(e) => setComment(e.target.value)}
              />
              <button
                type="button"
                disabled={saving || !corrected.trim()}
                className="rounded border px-2 py-1 text-[11px] font-medium disabled:opacity-50"
                style={{ borderColor: accent }}
                onClick={async () => {
                  setSaving(true);
                  setSavedMsg(null);
                  try {
                    await onSaveFeedback({
                      initialDraft: "",
                      correctedDraft: corrected,
                      note,
                      correctionComment: comment,
                    });
                    setSavedMsg("Exemple enregistré.");
                  } catch (e) {
                    setSavedMsg(
                      e instanceof Error ? e.message : "Échec enregistrement"
                    );
                  } finally {
                    setSaving(false);
                  }
                }}
              >
                {saving ? "Enregistrement…" : "Enregistrer l’exemple"}
              </button>
              {savedMsg ? <p className="opacity-70">{savedMsg}</p> : null}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

function stripHtml(html: string): string {
  return String(html || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 2000);
}
