"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { CartoAiContactCandidate } from "@/lib/carto-ai/types";

type BatchJobSummary = {
  id: string;
  status: string;
  totalItems: number;
  completed: number;
  failed: number;
  awaitingTriage: number;
  currentBrandName: string | null;
  defaultMarket: string;
  error: string | null;
  createdAt: string;
  updatedAt: string;
};

type CartoChatVpsPreviewResultAgencies = Array<{
  name: string;
  role: string | null;
  note: string | null;
  primary?: boolean;
}>;

type BatchItem = {
  id: string;
  company: string;
  market: string;
  domain?: string | null;
  language?: string | null;
  status: string;
  error: string | null;
  marqueId: string | null;
  chatAnswer?: string | null;
  structuredContacts: CartoAiContactCandidate[] | null;
  agencies?: CartoChatVpsPreviewResultAgencies | null;
  committedMarqueId: string | null;
  sortOrder: number;
};

type BatchJobDetail = BatchJobSummary & {
  items: BatchItem[];
};

/** Draft batch prêt → ouvrir le classement lab (comme après Analyse). */
export type CartoChatBatchEnrichOpen = {
  itemId: string;
  company: string;
  market: "FR" | "BENELUX";
  domain: string | null;
  language: "fr" | "en";
  marqueId: string | null;
  contacts: CartoAiContactCandidate[];
  agencies: CartoChatVpsPreviewResultAgencies;
  chatAnswer: string;
};

  type CartoChatBatchPanelProps = {
  onOpenEnrichment?: (
    payload: CartoChatBatchEnrichOpen
  ) => void | Promise<void>;
};

function marketLabel(m: string) {
  return m === "BENELUX" ? "🇧🇪 BE" : "🇫🇷 FR";
}

function statusLabel(s: string) {
  switch (s) {
    case "pending":
      return "en file";
    case "running":
      return "Chat…";
    case "awaiting_triage":
      return "à trier";
    case "committed":
      return "enregistré";
    case "failed":
      return "échec";
    case "rejected":
      return "rejeté";
    case "completed":
      return "terminé";
    case "cancelled":
      return "annulé";
    default:
      return s;
  }
}

/** Préfère le job avec des items à trier, sinon le running le plus avancé. */
function pickBestJobId(jobs: BatchJobSummary[]): string | null {
  if (!jobs.length) return null;
  const withTriage = jobs
    .filter((j) => j.awaitingTriage > 0)
    .sort((a, b) => b.awaitingTriage - a.awaitingTriage);
  if (withTriage[0]) return withTriage[0].id;
  const running = jobs.find((j) =>
    ["pending", "running"].includes(j.status)
  );
  return running?.id || jobs[0]?.id || null;
}

type BatchTab = "lancer" | "trier" | "suivi";

export function CartoChatBatchPanel({
  onOpenEnrichment,
}: CartoChatBatchPanelProps) {
  const [tab, setTab] = useState<BatchTab>("lancer");
  const [suiviFilter, setSuiviFilter] = useState<
    "all" | "running" | "pending" | "awaiting_triage" | "failed" | "committed"
  >("all");
  const [text, setText] = useState("");
  const [defaultMarket, setDefaultMarket] = useState<"FR" | "BENELUX">("FR");
  const [autoDetect, setAutoDetect] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [jobs, setJobs] = useState<BatchJobSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [detail, setDetail] = useState<BatchJobDetail | null>(null);
  const [triageItems, setTriageItems] = useState<BatchItem[]>([]);
  const [actingId, setActingId] = useState<string | null>(null);
  const [liveRunning, setLiveRunning] = useState<
    {
      company: string;
      market?: string;
      sortOrder?: number;
      state?: string;
      answerChars?: number;
      phase?: string;
      contaboState?: string;
    }[]
  >([]);

  const loadJobs = useCallback(async () => {
    const res = await fetch("/api/lab/carto-pipeline2/batch-jobs", {
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Erreur liste batch");
    const list = (data.jobs || []) as BatchJobSummary[];
    setJobs(list);
    return list;
  }, []);

  const loadTriage = useCallback(async () => {
    const res = await fetch(
      "/api/lab/carto-pipeline2/batch-jobs/awaiting-triage",
      { cache: "no-store" }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Erreur à trier");
    setTriageItems((data.items || []) as BatchItem[]);
    return (data.items || []) as BatchItem[];
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    const res = await fetch(`/api/lab/carto-pipeline2/batch-jobs/${id}`, {
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Erreur job");
    setDetail(data.job as BatchJobDetail);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const [list, items] = await Promise.all([loadJobs(), loadTriage()]);
        const best = pickBestJobId(list);
        if (best) setActiveId((prev) => prev || best);
        if (items.length > 0) setTab("trier");
      } catch (e) {
        setError(e instanceof Error ? e.message : "Erreur");
      }
    })();
  }, [loadJobs, loadTriage]);

  // Si un autre job a des items à trier et l’actif n’en a pas → bascule auto
  useEffect(() => {
    if (!jobs.length) return;
    const active = jobs.find((j) => j.id === activeId);
    if (active && active.awaitingTriage > 0) return;
    const better = pickBestJobId(jobs);
    if (
      better &&
      better !== activeId &&
      (jobs.find((j) => j.id === better)?.awaitingTriage || 0) > 0
    ) {
      setActiveId(better);
    }
  }, [jobs, activeId]);

  // Dès qu’il y a des drafts → onglet À trier
  useEffect(() => {
    if (triageItems.length > 0) setTab("trier");
  }, [triageItems.length]);

  // Affichage : poll GET fréquent. Process Contabo : plus rare (anti-spam).
  useEffect(() => {
    if (!activeId) {
      setDetail(null);
      return;
    }
    let stop = false;
    let uiTimer: ReturnType<typeof setTimeout> | null = null;
    let procTimer: ReturnType<typeof setTimeout> | null = null;

    const refreshUi = async () => {
      try {
        await Promise.all([loadDetail(activeId), loadJobs(), loadTriage()]);
      } catch {
        /* ignore */
      }
      if (!stop) uiTimer = setTimeout(() => void refreshUi(), 8_000);
    };

    const runProcess = async () => {
      try {
        const res = await fetch(
          `/api/lab/carto-pipeline2/batch-jobs/${activeId}/process`,
          { method: "POST" }
        );
        const data = await res.json().catch(() => ({}));
        if (data.error) setError(String(data.error));
        else if (!data.paused) setError(null);
        const fromDb = Array.isArray(data.runningNow)
          ? (data.runningNow as {
              company: string;
              market?: string;
              sortOrder?: number;
              answerChars?: number;
              phase?: string;
              contaboState?: string;
            }[])
          : [];
        if (fromDb.length || !data.skipped) {
          setLiveRunning(fromDb);
        }
        if (!stop) {
          await Promise.all([loadDetail(activeId), loadJobs(), loadTriage()]);
        }
        // Cancelled / done → stop. Pause soft : continuer tant qu’il reste
        // des running (chars + classification), sans nouveau start côté serveur.
        if (data.status === "cancelled" || data.done) {
          return;
        }
        const stillRunning =
          fromDb.length > 0 ||
          (typeof data.awaitingTriage === "number" &&
            Array.isArray(data.runningNow) &&
            data.runningNow.length > 0);
        const opsPause =
          data.status === "paused" ||
          data.paused ||
          (typeof data.error === "string" &&
            (/^PAUSE_OPS:/i.test(data.error) ||
              /batch en pause|chat coincé|pause manuelle/i.test(data.error)));
        if (opsPause && !stillRunning && fromDb.length === 0) {
          return;
        }
        const delay = opsPause ? 12_000 : data.paused ? 20_000 : 12_000;
        if (!stop) procTimer = setTimeout(() => void runProcess(), delay);
      } catch {
        if (!stop) procTimer = setTimeout(() => void runProcess(), 20_000);
      }
    };

    void refreshUi();
    void runProcess();
    return () => {
      stop = true;
      if (uiTimer) clearTimeout(uiTimer);
      if (procTimer) clearTimeout(procTimer);
    };
  }, [activeId, loadDetail, loadJobs, loadTriage]);

  async function startFromText() {
    setBusy(true);
    setError(null);
    setFlash(null);
    try {
      const res = await fetch("/api/lab/carto-pipeline2/batch-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          defaultMarket,
          autoDetectMarket: autoDetect,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Échec lancement");
      setFlash(`Batch lancé · ${data.totalItems} analyse(s)`);
      setActiveId(data.jobId);
      setText("");
      await loadJobs();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur");
    } finally {
      setBusy(false);
    }
  }

  async function startFromAwaiting() {
    setBusy(true);
    setError(null);
    setFlash(null);
    try {
      // Empêche un 2e import pendant qu’un job tourne encore
      const running = jobs.find((j) =>
        ["pending", "running"].includes(j.status)
      );
      if (running) {
        setActiveId(running.id);
        throw new Error(
          "Un batch tourne déjà — clique le job ci-dessous (ou Annuler) avant d’en relancer un"
        );
      }
      const res = await fetch("/api/lab/carto-pipeline2/batch-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fromAwaiting: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Échec import");
      setFlash(
        `Import file · ${data.totalItems} analyse(s) (max 200 · pipeline indiv & projets avant gift)`
      );
      setActiveId(data.jobId);
      await loadJobs();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur");
    } finally {
      setBusy(false);
    }
  }

  async function cancelActive() {
    if (!activeId) return;
    if (!window.confirm("Annuler le batch ? Les marques en file seront stoppées.")) {
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(
        `/api/lab/carto-pipeline2/batch-jobs/${activeId}`,
        { method: "DELETE" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Annulation impossible");
      setFlash("Batch annulé");
      await loadDetail(activeId);
      await loadJobs();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur");
    } finally {
      setBusy(false);
    }
  }

  async function openEnrichment(item: BatchItem) {
    const contacts = Array.isArray(item.structuredContacts)
      ? item.structuredContacts
      : [];
    if (!contacts.length) {
      setError(`Pas de contacts structurés pour ${item.company}`);
      return;
    }
    if (!onOpenEnrichment) {
      setError("Ouvre depuis /lab/carto-pipeline2 pour le classement");
      return;
    }
    setActingId(item.id);
    setError(null);
    try {
      await onOpenEnrichment({
        itemId: item.id,
        company: item.company,
        market: item.market === "BENELUX" ? "BENELUX" : "FR",
        domain: item.domain || null,
        language: item.language === "en" ? "en" : "fr",
        marqueId: item.marqueId,
        contacts,
        agencies: Array.isArray(item.agencies) ? item.agencies : [],
        chatAnswer: item.chatAnswer || "",
      });
      setFlash(
        `${item.company} → classement ci-dessous — fiche CRM rattachée si trouvée, puis « Passer à l’enrichissement »`
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Impossible d’ouvrir le classement");
    } finally {
      setActingId(null);
    }
  }

  async function rejectItem(item: BatchItem) {
    setActingId(item.id);
    setError(null);
    try {
      const res = await fetch(
        `/api/lab/carto-pipeline2/batch-jobs/items/${item.id}/reject`,
        { method: "POST" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Rejet impossible");
      if (activeId) await loadDetail(activeId);
      await Promise.all([loadJobs(), loadTriage()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur");
    } finally {
      setActingId(null);
    }
  }

  const triage = triageItems;

  /** Toujours l’ordre de file (sortOrder) — pas de regroupement par statut. */
  const sortedItems = useMemo(() => {
    if (!detail?.items) return [];
    return [...detail.items].sort((a, b) => a.sortOrder - b.sortOrder);
  }, [detail]);

  const itemCounts = useMemo(() => {
    const c = {
      pending: 0,
      running: 0,
      awaiting_triage: 0,
      committed: 0,
      failed: 0,
      rejected: 0,
      other: 0,
    };
    for (const i of detail?.items || []) {
      if (i.status in c) {
        c[i.status as keyof typeof c] += 1;
      } else {
        c.other += 1;
      }
    }
    return c;
  }, [detail]);

  const filteredSuiviItems = useMemo(() => {
    if (suiviFilter === "all") return sortedItems;
    return sortedItems.filter((i) => i.status === suiviFilter);
  }, [sortedItems, suiviFilter]);

  const activeSummary =
    jobs.find((j) => j.id === activeId) ||
    jobs.find((j) => ["pending", "running"].includes(j.status)) ||
    null;

  const progressDone = activeSummary
    ? activeSummary.completed + activeSummary.failed
    : 0;
  const progressTotal = activeSummary?.totalItems || 0;
  const progressPct =
    progressTotal > 0
      ? Math.min(100, Math.round((progressDone / progressTotal) * 100))
      : 0;

  const triageCount = Math.max(
    triageItems.length,
    jobs.reduce((n, j) => n + (j.awaitingTriage || 0), 0)
  );

  return (
    <div className="space-y-4 rounded-xl border border-indigo-200 bg-indigo-50/40 p-4">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-indigo-700">
          Batch Chat · max 5 en parallèle
        </p>
        <p className="mt-0.5 text-sm text-gray-800">
          Contabo traite la file → brouillon en base → onglet À trier →
          classement + enrichissement comme d’habitude.
        </p>
      </div>

      <div className="flex flex-wrap gap-1 border-b border-indigo-200 pb-px">
        {(
          [
            ["lancer", "Lancer"],
            ["trier", `À trier${triageCount > 0 ? ` (${triageCount})` : ""}`],
            [
              "suivi",
              progressTotal > 0
                ? `Suivi (${progressDone}/${progressTotal})`
                : "Suivi",
            ],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`rounded-t-lg px-3 py-2 text-sm font-medium ${
              tab === id
                ? id === "trier"
                  ? "bg-amber-100 text-amber-950 ring-1 ring-amber-300"
                  : "bg-white text-gray-900 ring-1 ring-indigo-300"
                : "text-gray-600 hover:bg-white/70"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {error && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}
      {flash && (
        <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {flash}
        </p>
      )}

      {tab === "trier" && (
        <div className="space-y-3">
          {triage.length === 0 ? (
            <p className="rounded-lg border border-dashed border-amber-200 bg-amber-50/50 px-4 py-6 text-center text-sm text-amber-900">
              Rien à trier pour l’instant — dès qu’un Chat finit, la marque
              apparaît ici.
            </p>
          ) : (
            <>
              <p className="text-sm text-amber-950">
                Ouvre le classement, coche / décoche, puis « Passer à
                l&apos;enrichissement » en bas de page.
              </p>
              <ul className="space-y-2">
                {triage.map((item) => {
                  const n = Array.isArray(item.structuredContacts)
                    ? item.structuredContacts.length
                    : 0;
                  return (
                    <li
                      key={item.id}
                      className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-white px-3 py-2.5 text-sm"
                    >
                      <span className="font-medium text-gray-900">
                        {item.company}
                      </span>
                      <span className="text-xs text-gray-500">
                        {marketLabel(item.market)} · {n} contact(s)
                      </span>
                      <span className="ml-auto flex gap-2">
                        <button
                          type="button"
                          disabled={actingId === item.id || n === 0}
                          onClick={() => void openEnrichment(item)}
                          className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                        >
                          {actingId === item.id
                            ? "Ouverture…"
                            : "Passer à l\u2019enrichissement"}
                        </button>
                        <button
                          type="button"
                          disabled={actingId === item.id}
                          onClick={() => void rejectItem(item)}
                          className="rounded-md border border-gray-300 px-3 py-1.5 text-xs font-medium text-gray-700 disabled:opacity-50"
                        >
                          Rejeter
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      )}

      {tab === "lancer" && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void startFromAwaiting()}
              disabled={busy}
              className="rounded-lg bg-indigo-700 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              Importer file enrichissement (200 max · indiv/projet d’abord)
            </button>
            <label className="flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
              Défaut
              <select
                value={defaultMarket}
                onChange={(e) =>
                  setDefaultMarket(
                    e.target.value === "BENELUX" ? "BENELUX" : "FR"
                  )
                }
                className="rounded border-gray-300 text-sm"
              >
                <option value="FR">🇫🇷 FR</option>
                <option value="BENELUX">🇧🇪 BE</option>
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                checked={autoDetect}
                onChange={(e) => setAutoDetect(e.target.checked)}
              />
              Auto FR/BE si fiche connue
            </label>
          </div>

          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={4}
            placeholder={
              "Une marque par ligne\nEx. Sephora\nRituals | BE\nCabaia | FR"
            }
            className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
          />

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void startFromText()}
              disabled={busy || !text.trim()}
              className="rounded-lg bg-gray-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              Lancer la liste
            </button>
            {activeId &&
              activeSummary &&
              ["pending", "running"].includes(activeSummary.status) && (
                <button
                  type="button"
                  onClick={() => void cancelActive()}
                  disabled={busy}
                  className="rounded-lg border border-red-300 bg-white px-3 py-2 text-sm font-medium text-red-700 disabled:opacity-50"
                >
                  Annuler
                </button>
              )}
          </div>

          {activeSummary &&
            ["pending", "running"].includes(activeSummary.status) && (
              <p className="text-xs text-indigo-900">
                En cours : {activeSummary.currentBrandName || "démarrage…"} —
                pool{" "}
                {Math.min(
                  5,
                  activeSummary.totalItems - activeSummary.completed
                )}{" "}
                slot(s).
                {triageCount > 0 ? (
                  <>
                    {" "}
                    <button
                      type="button"
                      className="font-semibold text-amber-800 underline"
                      onClick={() => setTab("trier")}
                    >
                      {triageCount} à trier →
                    </button>
                  </>
                ) : null}
              </p>
            )}
        </div>
      )}

      {tab === "suivi" && (
        <div className="space-y-3">
          {jobs.length === 0 ? (
            <p className="text-sm text-gray-600">Aucun job batch pour l’instant.</p>
          ) : (
            <>
              {activeSummary && (
                <div className="rounded-xl border border-indigo-200 bg-white p-3 shadow-sm">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="text-sm font-semibold text-gray-900">
                      {statusLabel(activeSummary.status)}
                      {activeSummary.error ? (
                        <span className="ml-2 text-xs font-normal text-red-600">
                          {activeSummary.error.slice(0, 120)}
                        </span>
                      ) : null}
                    </p>
                    <p className="text-xs tabular-nums text-gray-500">
                      {progressDone}/{progressTotal} traités · {progressPct}%
                    </p>
                  </div>
                  <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-indigo-100">
                    <div
                      className="h-full rounded-full bg-indigo-600 transition-[width] duration-500"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
                    {(
                      [
                        ["running", itemCounts.running, "Chat…", "text-sky-800 bg-sky-50"],
                        ["pending", itemCounts.pending, "en file", "text-gray-700 bg-gray-50"],
                        [
                          "awaiting_triage",
                          itemCounts.awaiting_triage || activeSummary.awaitingTriage,
                          "à trier",
                          "text-amber-900 bg-amber-50",
                        ],
                        [
                          "committed",
                          itemCounts.committed,
                          "enregistré",
                          "text-emerald-800 bg-emerald-50",
                        ],
                        [
                          "failed",
                          itemCounts.failed,
                          "échecs",
                          "text-red-800 bg-red-50",
                        ],
                      ] as const
                    ).map(([key, n, label, cls]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() =>
                          setSuiviFilter((f) => (f === key ? "all" : key))
                        }
                        className={`rounded-lg px-2 py-1.5 text-left ${cls} ${
                          suiviFilter === key ? "ring-2 ring-indigo-400" : ""
                        }`}
                      >
                        <div className="text-lg font-semibold tabular-nums leading-none">
                          {n}
                        </div>
                        <div className="mt-0.5 text-[11px] opacity-80">{label}</div>
                      </button>
                    ))}
                  </div>
                  <div className="mt-3 rounded-lg border border-sky-200 bg-sky-50/80 px-3 py-2">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-sky-800">
                      En cours maintenant (
                      {Math.max(liveRunning.length, itemCounts.running)}/5)
                    </p>
                    {liveRunning.length === 0 && itemCounts.running === 0 ? (
                      <p className="mt-1 text-sm text-sky-800/80">
                        Aucun Chat actif — prochain en file ci-dessous.
                      </p>
                    ) : (
                      <ul className="mt-1 space-y-0.5 text-sm text-sky-950">
                        {(liveRunning.length
                          ? liveRunning
                          : (detail?.items || [])
                              .filter((i) => i.status === "running")
                              .map((i) => ({
                                company: i.company,
                                market: i.market,
                                sortOrder: i.sortOrder,
                              }))
                        ).map((i, idx) => (
                          <li
                            key={`${i.company}-${i.sortOrder ?? idx}`}
                            className="font-medium"
                          >
                            {typeof i.sortOrder === "number" ? (
                              <span className="mr-1 tabular-nums text-[11px] text-sky-600">
                                {i.sortOrder + 1}.
                              </span>
                            ) : null}
                            {i.company}{" "}
                            {i.market ? (
                              <span className="font-normal text-sky-700">
                                · {marketLabel(i.market)}
                              </span>
                            ) : null}
                            {"phase" in i && i.phase ? (
                              <span className="font-normal text-sky-800">
                                {" "}
                                · {i.phase}
                              </span>
                            ) : "answerChars" in i &&
                              typeof i.answerChars === "number" &&
                              i.answerChars > 0 ? (
                              <span className="font-normal tabular-nums text-sky-800">
                                {" "}
                                · Analyse ·{" "}
                                {i.answerChars.toLocaleString("fr-FR")} chars
                              </span>
                            ) : (
                              <span className="font-normal text-sky-700">
                                {" "}
                                · Chat…
                              </span>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                    {/* Prochaine file (ordre réel) */}
                    <p className="mt-2 text-[11px] font-semibold uppercase tracking-wide text-gray-600">
                      Prochaine file
                    </p>
                    <ul className="mt-0.5 space-y-0.5 text-sm text-gray-800">
                      {(detail?.items || [])
                        .filter((i) => i.status === "pending")
                        .slice(0, 5)
                        .map((i) => (
                          <li key={i.id}>
                            <span className="mr-1 tabular-nums text-[11px] text-gray-400">
                              {i.sortOrder + 1}.
                            </span>
                            {i.company}{" "}
                            <span className="text-gray-500">
                              · {marketLabel(i.market)}
                            </span>
                          </li>
                        ))}
                    </ul>
                  </div>
                  {triageCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setTab("trier")}
                      className="mt-2 text-sm font-semibold text-amber-800 underline"
                    >
                      {triageCount} marque(s) prête(s) → À trier
                    </button>
                  )}
                </div>
              )}

              <ul className="space-y-1 text-sm">
                {jobs.slice(0, 8).map((j) => (
                  <li key={j.id}>
                    <button
                      type="button"
                      onClick={() => setActiveId(j.id)}
                      className={`w-full rounded-lg border px-3 py-2 text-left ${
                        activeId === j.id
                          ? "border-indigo-400 bg-white ring-1 ring-indigo-300"
                          : j.awaitingTriage > 0
                            ? "border-amber-300 bg-amber-50/80 hover:bg-amber-50"
                            : "border-gray-200 bg-white/70 hover:bg-white"
                      }`}
                    >
                      <span className="font-medium">{statusLabel(j.status)}</span>
                      {" · "}
                      {j.completed + j.failed}/{j.totalItems}
                      {j.awaitingTriage > 0 ? (
                        <span className="font-semibold text-amber-800">
                          {` · ${j.awaitingTriage} à trier`}
                        </span>
                      ) : null}
                      {j.failed > 0 ? ` · ${j.failed} échec` : ""}
                      {j.currentBrandName ? (
                        <span className="block truncate text-xs text-gray-500">
                          {j.currentBrandName}
                        </span>
                      ) : null}
                    </button>
                  </li>
                ))}
              </ul>

              {detail && sortedItems.length > 0 && (
                <div className="rounded-lg border border-gray-200 bg-white/80">
                  <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 px-3 py-2">
                    <p className="text-xs font-semibold text-gray-700">
                      File ({filteredSuiviItems.length}
                      {suiviFilter !== "all" ? ` · filtre` : ""}/
                      {detail.items.length})
                    </p>
                    {suiviFilter !== "all" && (
                      <button
                        type="button"
                        onClick={() => setSuiviFilter("all")}
                        className="text-[11px] text-indigo-700 underline"
                      >
                        tout voir
                      </button>
                    )}
                  </div>
                  <ul className="max-h-80 space-y-0 overflow-y-auto text-sm">
                    {filteredSuiviItems.map((i) => (
                      <li
                        key={i.id}
                        className={`flex flex-wrap items-baseline gap-x-2 border-b border-gray-50 px-3 py-1.5 last:border-0 ${
                          i.status === "running"
                            ? "bg-sky-50 font-medium text-sky-950"
                            : i.status === "awaiting_triage"
                              ? "bg-amber-50/70 font-medium text-amber-950"
                              : i.status === "failed"
                                ? "text-red-800"
                                : "text-gray-700"
                        }`}
                      >
                        <span className="w-6 shrink-0 tabular-nums text-[11px] text-gray-400">
                          {i.sortOrder + 1}
                        </span>
                        <span className="min-w-0 flex-1 truncate">
                          {i.company}
                        </span>
                        <span className="shrink-0 text-xs opacity-70">
                          {marketLabel(i.market)}
                        </span>
                        <span className="shrink-0 text-xs font-medium">
                          {statusLabel(i.status)}
                        </span>
                        {i.error ? (
                          <span className="w-full truncate text-[11px] text-red-600/90">
                            {i.error.slice(0, 100)}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
