"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Target,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

type Venture = {
  id: string;
  name: string;
  slug: string;
  color: string;
  notes: string | null;
};

type Strategy = {
  id: string;
  title: string;
  intent: string | null;
  deadline: string | null;
  priority: string;
  status: string;
  venture: { id: string; name: string; color: string; slug: string };
  openActionsCount?: number;
};

type Action = {
  id: string;
  title: string;
  notes: string | null;
  dueAt: string | null;
  priority: string;
  status: string;
  estimatedMinutes: number | null;
  venture: { id: string; name: string; color: string; slug: string } | null;
  strategy: { id: string; title: string; deadline?: string | null } | null;
};

type PlanItem = {
  id: string;
  title: string;
  why: string | null;
  sortOrder: number;
  doneAt: string | null;
  actionId: string | null;
};

type TodayPayload = {
  dayYmd: string;
  ventures: Venture[];
  strategies: Strategy[];
  overdueActions: Action[];
  openActions: Action[];
  plan: {
    id: string;
    dayYmd: string;
    summary: string | null;
    model: string | null;
    source: string;
    generatedAt: string;
    items: PlanItem[];
  } | null;
};

type Tab = "today" | "strategies" | "actions" | "ventures";

const PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;
const STRATEGY_STATUSES = ["IDEA", "ACTIVE", "PAUSED", "DONE"] as const;

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("fr-FR", {
    timeZone: "Europe/Paris",
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function priorityClass(p: string): string {
  if (p === "URGENT") return "text-red-700 bg-red-50";
  if (p === "HIGH") return "text-amber-800 bg-amber-50";
  if (p === "LOW") return "text-gray-500 bg-gray-50";
  return "text-glowup-licorice bg-gray-100";
}

export function BureauClient() {
  const [tab, setTab] = useState<Tab>("today");
  const [data, setData] = useState<TodayPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [strategyForm, setStrategyForm] = useState({
    ventureId: "",
    title: "",
    intent: "",
    deadline: "",
    priority: "NORMAL",
    status: "ACTIVE",
  });

  const [actionForm, setActionForm] = useState({
    title: "",
    notes: "",
    dueAt: "",
    priority: "NORMAL",
    ventureId: "",
    strategyId: "",
    estimatedMinutes: "",
  });

  const [ventureForm, setVentureForm] = useState({
    name: "",
    notes: "",
    color: "#C45B7A",
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/bureau/today", { credentials: "include" });
      if (!res.ok) throw new Error("Chargement impossible");
      const json = (await res.json()) as TodayPayload;
      setData(json);
      setStrategyForm((f) => ({
        ...f,
        ventureId: f.ventureId || json.ventures[0]?.id || "",
      }));
      setActionForm((f) => ({
        ...f,
        ventureId: f.ventureId || json.ventures[0]?.id || "",
      }));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erreur");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const doneCount = useMemo(
    () => data?.plan?.items.filter((i) => i.doneAt).length ?? 0,
    [data]
  );

  async function generatePlan() {
    setBusy(true);
    try {
      const res = await fetch("/api/bureau/generate", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Génération échouée");
      toast.success(
        json.usedAi ? "Planning généré (IA)" : "Planning généré (règles)"
      );
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erreur");
    } finally {
      setBusy(false);
    }
  }

  async function toggleItem(id: string, done: boolean) {
    const res = await fetch(`/api/bureau/plan-items/${id}`, {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ done }),
    });
    if (!res.ok) {
      toast.error("Impossible de mettre à jour");
      return;
    }
    setData((prev) => {
      if (!prev?.plan) return prev;
      return {
        ...prev,
        plan: {
          ...prev.plan,
          items: prev.plan.items.map((it) =>
            it.id === id
              ? { ...it, doneAt: done ? new Date().toISOString() : null }
              : it
          ),
        },
      };
    });
  }

  async function createStrategy(e: React.FormEvent) {
    e.preventDefault();
    if (!strategyForm.ventureId || !strategyForm.title.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/bureau/strategies", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...strategyForm,
          deadline: strategyForm.deadline || null,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Erreur");
      toast.success("Stratégie ajoutée");
      setStrategyForm((f) => ({
        ...f,
        title: "",
        intent: "",
        deadline: "",
      }));
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Erreur");
    } finally {
      setBusy(false);
    }
  }

  async function patchStrategy(id: string, patch: Record<string, unknown>) {
    const res = await fetch(`/api/bureau/strategies/${id}`, {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      toast.error("Mise à jour impossible");
      return;
    }
    await load();
  }

  async function createAction(e: React.FormEvent) {
    e.preventDefault();
    if (!actionForm.title.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/bureau/actions", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: actionForm.title,
          notes: actionForm.notes || null,
          dueAt: actionForm.dueAt || null,
          priority: actionForm.priority,
          ventureId: actionForm.ventureId || null,
          strategyId: actionForm.strategyId || null,
          estimatedMinutes: actionForm.estimatedMinutes
            ? Number(actionForm.estimatedMinutes)
            : null,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Erreur");
      toast.success("Action ajoutée");
      setActionForm((f) => ({
        ...f,
        title: "",
        notes: "",
        dueAt: "",
        estimatedMinutes: "",
      }));
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Erreur");
    } finally {
      setBusy(false);
    }
  }

  async function patchAction(id: string, patch: Record<string, unknown>) {
    const res = await fetch(`/api/bureau/actions/${id}`, {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      toast.error("Mise à jour impossible");
      return;
    }
    await load();
  }

  async function createVenture(e: React.FormEvent) {
    e.preventDefault();
    if (!ventureForm.name.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/bureau/ventures", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(ventureForm),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Erreur");
      toast.success("Boîte ajoutée");
      setVentureForm({ name: "", notes: "", color: "#C45B7A" });
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Erreur");
    } finally {
      setBusy(false);
    }
  }

  if (loading && !data) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center text-sm text-gray-500">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        Chargement du bureau…
      </div>
    );
  }

  const tabs: { id: Tab; label: string }[] = [
    { id: "today", label: "Aujourd’hui" },
    { id: "strategies", label: "Stratégies" },
    { id: "actions", label: "Actions" },
    { id: "ventures", label: "Boîtes" },
  ];

  return (
    <div className="mx-auto max-w-4xl space-y-6 pb-16">
      <header className="space-y-2">
        <p className="text-xs uppercase tracking-wide text-glowup-rose">
          Privé · Sofian
        </p>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-3xl font-semibold text-glowup-licorice">
              Bureau Patron
            </h1>
            <p className="mt-1 text-sm text-gray-600">
              Stratégies multi-boîtes + planning du matin.{" "}
              {data?.dayYmd ? (
                <span className="font-medium text-glowup-licorice">
                  {data.dayYmd}
                </span>
              ) : null}
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void load()}
              disabled={loading}
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void generatePlan()}
              disabled={busy}
            >
              {busy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              Générer le jour
            </button>
          </div>
        </div>
      </header>

      <nav className="flex flex-wrap gap-1 border-b border-gray-200 pb-px">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-3 py-2 text-sm font-medium transition ${
              tab === t.id
                ? "border-b-2 border-glowup-rose text-glowup-licorice"
                : "text-gray-500 hover:text-glowup-licorice"
            }`}
          >
            {t.label}
          </button>
        ))}
      </nav>

      {tab === "today" && (
        <section className="space-y-4">
          {data?.plan ? (
            <>
              <div className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-xs uppercase tracking-wide text-gray-400">
                      Focus du jour
                    </p>
                    <p className="mt-2 whitespace-pre-wrap text-[15px] leading-relaxed text-glowup-licorice">
                      {data.plan.summary}
                    </p>
                  </div>
                  <span className="shrink-0 rounded-full bg-gray-100 px-2.5 py-1 text-xs text-gray-600">
                    {doneCount}/{data.plan.items.length}
                  </span>
                </div>
                <p className="mt-3 text-xs text-gray-400">
                  {data.plan.model || "—"} · {data.plan.source} ·{" "}
                  {new Date(data.plan.generatedAt).toLocaleString("fr-FR", {
                    timeZone: "Europe/Paris",
                  })}
                </p>
              </div>

              <ol className="space-y-2">
                {data.plan.items.map((it, idx) => {
                  const done = Boolean(it.doneAt);
                  return (
                    <li
                      key={it.id}
                      className={`flex gap-3 rounded-xl border p-4 transition ${
                        done
                          ? "border-gray-100 bg-gray-50 opacity-70"
                          : "border-gray-200 bg-white"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => void toggleItem(it.id, !done)}
                        className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${
                          done
                            ? "border-emerald-500 bg-emerald-500 text-white"
                            : "border-gray-300 hover:border-glowup-rose"
                        }`}
                        aria-label={done ? "Marquer non fait" : "Marquer fait"}
                      >
                        {done ? <Check className="h-3.5 w-3.5" /> : null}
                      </button>
                      <div className="min-w-0 flex-1">
                        <p
                          className={`font-medium text-glowup-licorice ${
                            done ? "line-through" : ""
                          }`}
                        >
                          <span className="mr-2 text-gray-400">{idx + 1}.</span>
                          {it.title}
                        </p>
                        {it.why ? (
                          <p className="mt-1 text-sm text-gray-500">{it.why}</p>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </>
          ) : (
            <div className="rounded-xl border border-dashed border-gray-300 bg-white p-8 text-center">
              <Target className="mx-auto h-8 w-8 text-glowup-rose" />
              <p className="mt-3 font-medium text-glowup-licorice">
                Pas encore de planning aujourd’hui
              </p>
              <p className="mt-1 text-sm text-gray-500">
                Ajoute des stratégies / actions, puis génère le brief du matin.
              </p>
              <button
                type="button"
                className="btn btn-primary mt-4"
                onClick={() => void generatePlan()}
                disabled={busy}
              >
                <Sparkles className="h-4 w-4" />
                Générer maintenant
              </button>
            </div>
          )}

          {(data?.overdueActions.length ?? 0) > 0 && (
            <div className="rounded-xl border border-red-100 bg-red-50/50 p-4">
              <p className="text-sm font-medium text-red-800">
                En retard ({data!.overdueActions.length})
              </p>
              <ul className="mt-2 space-y-1 text-sm text-red-700">
                {data!.overdueActions.slice(0, 8).map((a) => (
                  <li key={a.id}>
                    {a.title}
                    <span className="text-red-400"> · {fmtDate(a.dueAt)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {tab === "strategies" && (
        <section className="space-y-4">
          <form
            onSubmit={createStrategy}
            className="space-y-3 rounded-xl border border-gray-200 bg-white p-4"
          >
            <p className="text-sm font-medium text-glowup-licorice">
              Nouvelle stratégie
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <select
                className="input"
                value={strategyForm.ventureId}
                onChange={(e) =>
                  setStrategyForm((f) => ({ ...f, ventureId: e.target.value }))
                }
                required
              >
                <option value="">Boîte…</option>
                {data?.ventures.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
              <input
                className="input"
                placeholder="Titre (ex. Lancer la capsule été)"
                value={strategyForm.title}
                onChange={(e) =>
                  setStrategyForm((f) => ({ ...f, title: e.target.value }))
                }
                required
              />
              <input
                className="input"
                type="date"
                value={strategyForm.deadline}
                onChange={(e) =>
                  setStrategyForm((f) => ({ ...f, deadline: e.target.value }))
                }
              />
              <div className="flex gap-2">
                <select
                  className="input"
                  value={strategyForm.priority}
                  onChange={(e) =>
                    setStrategyForm((f) => ({
                      ...f,
                      priority: e.target.value,
                    }))
                  }
                >
                  {PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
                <select
                  className="input"
                  value={strategyForm.status}
                  onChange={(e) =>
                    setStrategyForm((f) => ({ ...f, status: e.target.value }))
                  }
                >
                  {STRATEGY_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <textarea
              className="input min-h-[80px]"
              placeholder="Intent / plan / notes stratégiques…"
              value={strategyForm.intent}
              onChange={(e) =>
                setStrategyForm((f) => ({ ...f, intent: e.target.value }))
              }
            />
            <button type="submit" className="btn btn-primary" disabled={busy}>
              <Plus className="h-4 w-4" />
              Ajouter
            </button>
          </form>

          <ul className="space-y-3">
            {(data?.strategies || []).map((s) => (
              <li
                key={s.id}
                className="rounded-xl border border-gray-200 bg-white p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="inline-block h-2.5 w-2.5 rounded-full"
                        style={{ background: s.venture.color }}
                      />
                      <span className="text-xs text-gray-500">
                        {s.venture.name}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${priorityClass(s.priority)}`}
                      >
                        {s.priority}
                      </span>
                      <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-600">
                        {s.status}
                      </span>
                    </div>
                    <p className="mt-1 font-medium text-glowup-licorice">
                      {s.title}
                    </p>
                    {s.intent ? (
                      <p className="mt-1 whitespace-pre-wrap text-sm text-gray-600">
                        {s.intent}
                      </p>
                    ) : null}
                    <p className="mt-2 text-xs text-gray-400">
                      Deadline {fmtDate(s.deadline)}
                    </p>
                  </div>
                  <div className="flex gap-1">
                    <select
                      className="input py-1 text-xs"
                      value={s.status}
                      onChange={(e) =>
                        void patchStrategy(s.id, { status: e.target.value })
                      }
                    >
                      {STRATEGY_STATUSES.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="btn btn-secondary px-2"
                      title="Archiver"
                      onClick={() =>
                        void patchStrategy(s.id, { status: "ARCHIVED" })
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </li>
            ))}
            {!data?.strategies.length && (
              <p className="text-sm text-gray-500">Aucune stratégie active.</p>
            )}
          </ul>
        </section>
      )}

      {tab === "actions" && (
        <section className="space-y-4">
          <form
            onSubmit={createAction}
            className="space-y-3 rounded-xl border border-gray-200 bg-white p-4"
          >
            <p className="text-sm font-medium text-glowup-licorice">
              Nouvelle action
            </p>
            <input
              className="input"
              placeholder="Action concrète…"
              value={actionForm.title}
              onChange={(e) =>
                setActionForm((f) => ({ ...f, title: e.target.value }))
              }
              required
            />
            <div className="grid gap-3 sm:grid-cols-2">
              <select
                className="input"
                value={actionForm.ventureId}
                onChange={(e) =>
                  setActionForm((f) => ({
                    ...f,
                    ventureId: e.target.value,
                    strategyId: "",
                  }))
                }
              >
                <option value="">Boîte (optionnel)</option>
                {data?.ventures.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
              <select
                className="input"
                value={actionForm.strategyId}
                onChange={(e) =>
                  setActionForm((f) => ({ ...f, strategyId: e.target.value }))
                }
              >
                <option value="">Stratégie (optionnel)</option>
                {(data?.strategies || [])
                  .filter(
                    (s) =>
                      !actionForm.ventureId ||
                      s.venture.id === actionForm.ventureId
                  )
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title}
                    </option>
                  ))}
              </select>
              <input
                className="input"
                type="date"
                value={actionForm.dueAt}
                onChange={(e) =>
                  setActionForm((f) => ({ ...f, dueAt: e.target.value }))
                }
              />
              <div className="flex gap-2">
                <select
                  className="input"
                  value={actionForm.priority}
                  onChange={(e) =>
                    setActionForm((f) => ({ ...f, priority: e.target.value }))
                  }
                >
                  {PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
                <input
                  className="input"
                  type="number"
                  min={5}
                  step={5}
                  placeholder="min"
                  value={actionForm.estimatedMinutes}
                  onChange={(e) =>
                    setActionForm((f) => ({
                      ...f,
                      estimatedMinutes: e.target.value,
                    }))
                  }
                />
              </div>
            </div>
            <textarea
              className="input min-h-[60px]"
              placeholder="Notes…"
              value={actionForm.notes}
              onChange={(e) =>
                setActionForm((f) => ({ ...f, notes: e.target.value }))
              }
            />
            <button type="submit" className="btn btn-primary" disabled={busy}>
              <Plus className="h-4 w-4" />
              Ajouter
            </button>
          </form>

          <ul className="space-y-2">
            {(data?.openActions || []).map((a) => (
              <li
                key={a.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-gray-200 bg-white px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="font-medium text-glowup-licorice">{a.title}</p>
                  <p className="text-xs text-gray-500">
                    {a.venture?.name || "Sans boîte"}
                    {a.strategy ? ` · ${a.strategy.title}` : ""}
                    {a.dueAt ? ` · ${fmtDate(a.dueAt)}` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${priorityClass(a.priority)}`}
                  >
                    {a.priority}
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary text-xs"
                    onClick={() => void patchAction(a.id, { status: "DONE" })}
                  >
                    Done
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary px-2"
                    onClick={() =>
                      void patchAction(a.id, { status: "ARCHIVED" })
                    }
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </li>
            ))}
            {!data?.openActions.length && (
              <p className="text-sm text-gray-500">Aucune action ouverte.</p>
            )}
          </ul>
        </section>
      )}

      {tab === "ventures" && (
        <section className="space-y-4">
          <form
            onSubmit={createVenture}
            className="flex flex-wrap items-end gap-3 rounded-xl border border-gray-200 bg-white p-4"
          >
            <div className="min-w-[180px] flex-1">
              <label className="text-xs text-gray-500">Nouvelle boîte</label>
              <input
                className="input mt-1"
                value={ventureForm.name}
                onChange={(e) =>
                  setVentureForm((f) => ({ ...f, name: e.target.value }))
                }
                placeholder="Nom"
                required
              />
            </div>
            <div className="w-28">
              <label className="text-xs text-gray-500">Couleur</label>
              <input
                className="input mt-1"
                type="color"
                value={ventureForm.color}
                onChange={(e) =>
                  setVentureForm((f) => ({ ...f, color: e.target.value }))
                }
              />
            </div>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              <Plus className="h-4 w-4" />
              Ajouter
            </button>
          </form>

          <ul className="grid gap-3 sm:grid-cols-2">
            {(data?.ventures || []).map((v) => (
              <li
                key={v.id}
                className="rounded-xl border border-gray-200 bg-white p-4"
              >
                <div className="flex items-center gap-2">
                  <span
                    className="h-3 w-3 rounded-full"
                    style={{ background: v.color }}
                  />
                  <p className="font-medium text-glowup-licorice">{v.name}</p>
                </div>
                {v.notes ? (
                  <p className="mt-2 text-sm text-gray-500">{v.notes}</p>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
