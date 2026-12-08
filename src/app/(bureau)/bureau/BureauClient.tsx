"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Briefcase,
  Check,
  CircleDot,
  Command,
  Layers3,
  Loader2,
  MonitorPlay,
  Plus,
  RefreshCw,
  Sparkles,
  Target,
  Trash2,
  Zap,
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
  mode?: string | null;
  assigneeHint?: string | null;
  ventureHint?: string | null;
  sortOrder: number;
  doneAt: string | null;
  actionId: string | null;
};

type Delegation = { task: string; to: string; why: string };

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
    strategyOutlook?: string | null;
    delegations?: Delegation[];
    items: PlanItem[];
  } | null;
};

type Tab = "today" | "strategies" | "actions" | "ventures";

const PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;
const STRATEGY_STATUSES = ["IDEA", "ACTIVE", "PAUSED", "DONE"] as const;

const TABS: { id: Tab; label: string; icon: typeof Target }[] = [
  { id: "today", label: "Aujourd’hui", icon: Zap },
  { id: "strategies", label: "Stratégies", icon: Target },
  { id: "actions", label: "Actions", icon: CircleDot },
  { id: "ventures", label: "Boîtes", icon: Layers3 },
];

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("fr-FR", {
    timeZone: "Europe/Paris",
    day: "2-digit",
    month: "short",
  });
}

function greetingParis(): string {
  const h = Number(
    new Date().toLocaleString("en-GB", {
      timeZone: "Europe/Paris",
      hour: "numeric",
      hour12: false,
    })
  );
  if (h < 12) return "Bonjour Sofian";
  if (h < 18) return "Bon après-midi";
  return "Bonsoir Sofian";
}

function weekDays(centerYmd: string) {
  const base = new Date(`${centerYmd}T12:00:00+01:00`);
  const day = base.getDay(); // 0 sun
  const mondayOffset = day === 0 ? -6 : 1 - day;
  const monday = new Date(base);
  monday.setDate(base.getDate() + mondayOffset);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    const ymd = d.toLocaleDateString("en-CA", { timeZone: "Europe/Paris" });
    return {
      ymd,
      label: d
        .toLocaleDateString("fr-FR", {
          timeZone: "Europe/Paris",
          weekday: "short",
        })
        .replace(".", ""),
      num: d.toLocaleDateString("fr-FR", {
        timeZone: "Europe/Paris",
        day: "numeric",
      }),
      isToday: ymd === centerYmd,
    };
  });
}

function chipClass(p: string): string {
  if (p === "URGENT") return "bureau-chip bureau-chip-urgent";
  if (p === "HIGH") return "bureau-chip bureau-chip-high";
  return "bureau-chip";
}

function modeLabel(mode: string | null | undefined): string {
  if (mode === "DELEGATE") return "Déléguer";
  if (mode === "DECIDE") return "Décider";
  if (mode === "STRATEGY") return "Stratégie";
  return "Faire";
}

function ProgressRing({ value, max }: { value: number; max: number }) {
  const pct = max <= 0 ? 0 : Math.round((value / max) * 100);
  const r = 22;
  const c = 2 * Math.PI * r;
  const offset = c - (pct / 100) * c;
  return (
    <div className="bureau-ring">
      <svg width="56" height="56" viewBox="0 0 56 56">
        <circle
          cx="28"
          cy="28"
          r={r}
          fill="none"
          stroke="rgba(255,255,255,0.12)"
          strokeWidth="3"
        />
        <circle
          cx="28"
          cy="28"
          r={r}
          fill="none"
          stroke="#ffffff"
          strokeWidth="3"
          strokeDasharray={c}
          strokeDashoffset={offset}
          strokeLinecap="square"
          transform="rotate(-90 28 28)"
          style={{
            transition: "stroke-dashoffset 0.55s cubic-bezier(0.22,1,0.36,1)",
          }}
        />
      </svg>
      <span className="bureau-ring-label">{pct}%</span>
    </div>
  );
}

export function BureauClient() {
  const [tab, setTab] = useState<Tab>("today");
  const [data, setData] = useState<TodayPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [vpsBusy, setVpsBusy] = useState(false);
  const [vpsMarker, setVpsMarker] = useState<string | null>(null);
  const [vpsPolling, setVpsPolling] = useState(false);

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
    color: "#111111",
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

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/bureau/chatgpt-vps/complete", {
          credentials: "include",
        });
        if (!res.ok) return;
        const json = (await res.json()) as {
          pending?: { endMarker?: string } | null;
        };
        if (json.pending?.endMarker) {
          setVpsMarker(json.pending.endMarker);
          setVpsPolling(true);
        }
      } catch {
        /* ignore */
      }
    })();
  }, []);

  async function completeVps(opts?: { force?: boolean; silent?: boolean }) {
    const force = opts?.force === true;
    const silent = opts?.silent === true;
    if (!silent) setVpsBusy(true);
    try {
      const res = await fetch("/api/bureau/chatgpt-vps/complete", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          endMarker: vpsMarker || undefined,
          force,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Récupération impossible");
      if (json.pending) {
        if (!silent) {
          toast.message(json.message || "ChatGPT web encore en cours…");
        }
        return false;
      }
      toast.success("Planning récupéré depuis ChatGPT web");
      setVpsMarker(null);
      setVpsPolling(false);
      setTab("today");
      await load();
      return true;
    } catch (e) {
      if (!silent) {
        toast.error(e instanceof Error ? e.message : "Erreur VPS");
      }
      return false;
    } finally {
      if (!silent) setVpsBusy(false);
    }
  }

  async function startVps() {
    setVpsBusy(true);
    try {
      const res = await fetch("/api/bureau/chatgpt-vps/start", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Envoi VPS impossible");
      setVpsMarker(json.endMarker || null);
      setVpsPolling(true);
      toast.success("Envoyé dans ChatGPT web (comme la carto)");
      setTab("today");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erreur VPS");
    } finally {
      setVpsBusy(false);
    }
  }

  useEffect(() => {
    if (!vpsPolling || !vpsMarker) return;
    let cancelled = false;
    const tick = async () => {
      if (cancelled) return;
      const ok = await completeVps({ silent: true });
      if (ok) cancelled = true;
    };
    const id = window.setInterval(() => {
      void tick();
    }, 12_000);
    const first = window.setTimeout(() => {
      void tick();
    }, 8_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      window.clearTimeout(first);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vpsPolling, vpsMarker]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "g") {
        e.preventDefault();
        void generatePlan();
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setComposerOpen((v) => !v);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const doneCount = useMemo(
    () => data?.plan?.items.filter((i) => i.doneAt).length ?? 0,
    [data]
  );
  const totalItems = data?.plan?.items.length ?? 0;
  const activeStrategies =
    data?.strategies.filter((s) => s.status === "ACTIVE").length ?? 0;
  const days = useMemo(
    () => (data?.dayYmd ? weekDays(data.dayYmd) : []),
    [data?.dayYmd]
  );

  const ventureHeat = useMemo(() => {
    const map = new Map<string, { venture: Venture; score: number }>();
    for (const v of data?.ventures || []) {
      map.set(v.id, { venture: v, score: 0 });
    }
    for (const s of data?.strategies || []) {
      const row = map.get(s.venture.id);
      if (row) row.score += s.status === "ACTIVE" ? 3 : 1;
    }
    for (const a of data?.openActions || []) {
      if (!a.venture) continue;
      const row = map.get(a.venture.id);
      if (row) row.score += 2;
    }
    return [...map.values()].sort((a, b) => b.score - a.score);
  }, [data]);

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
      toast.success(json.usedAi ? "Planning généré" : "Planning généré (règles)");
      setTab("today");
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
      setStrategyForm((f) => ({ ...f, title: "", intent: "", deadline: "" }));
      setComposerOpen(false);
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
      setComposerOpen(false);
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
      setVentureForm({ name: "", notes: "", color: "#111111" });
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Erreur");
    } finally {
      setBusy(false);
    }
  }

  if (loading && !data) {
    return (
      <div className="bureau-root">
        <div className="bureau-atmosphere" />
        <div className="grid min-h-screen place-items-center text-sm text-[var(--b-mute)]">
          <div className="flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" />
            Boot du command center…
          </div>
        </div>
      </div>
    );
  }

  const titleMap: Record<Tab, string> = {
    today: greetingParis(),
    strategies: "Stratégies",
    actions: "Execution",
    ventures: "Portfolio",
  };

  return (
    <div className="bureau-root">
      <div className="bureau-atmosphere" />
      <div className="bureau-shell">
        <aside className="bureau-rail">
          <div className="bureau-mark">
            <div>
              Bureau
              <span className="bureau-mark-sub">Patron OS</span>
            </div>
          </div>
          {TABS.map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                className="bureau-rail-btn"
                data-active={tab === t.id}
                onClick={() => setTab(t.id)}
              >
                <Icon className="h-[17px] w-[17px]" strokeWidth={2} />
                <span>{t.label}</span>
              </button>
            );
          })}
          <div className="bureau-rail-foot">
            <button
              type="button"
              className="bureau-rail-btn"
              onClick={() => setComposerOpen((v) => !v)}
            >
              <Command className="h-4 w-4" strokeWidth={2} />
              <span>Composer</span>
            </button>
            <button
              type="button"
              className="bureau-rail-btn"
              onClick={() => void load()}
              disabled={loading}
            >
              <RefreshCw
                className={`h-4 w-4 ${loading ? "animate-spin" : ""}`}
                strokeWidth={2}
              />
              <span>Actualiser</span>
            </button>
          </div>
        </aside>

        <div className="bureau-main">
          <header className="bureau-topbar">
            <div>
              <p className="bureau-kicker">
                <span className="bureau-live" />
                Privé
              </p>
              <h1 className="bureau-title">{titleMap[tab]}</h1>
            </div>
            <div className="bureau-actions">
              <button
                type="button"
                className="bureau-btn"
                onClick={() => setComposerOpen((v) => !v)}
              >
                <Command className="h-3.5 w-3.5" />
                Composer
              </button>
              <button
                type="button"
                className="bureau-btn bureau-btn-dark"
                onClick={() => void startVps()}
                disabled={vpsBusy || busy}
                title="Envoie le brief dans ton ChatGPT web (VPS carto)"
              >
                {vpsBusy && !vpsPolling ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <MonitorPlay className="h-3.5 w-3.5" />
                )}
                ChatGPT web
              </button>
              {(vpsPolling || vpsMarker) && (
                <button
                  type="button"
                  className="bureau-btn"
                  onClick={() => void completeVps({ force: false })}
                  disabled={vpsBusy}
                >
                  {vpsBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  Récupérer
                </button>
              )}
              <button
                type="button"
                className="bureau-btn bureau-btn-accent"
                onClick={() => void generatePlan()}
                disabled={busy}
              >
                {busy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                Générer
              </button>
            </div>
          </header>

          <div className="bureau-content">
          {(vpsPolling || vpsMarker) && (
            <div className="bureau-vps-banner">
              <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
              <span>
                ChatGPT web en cours
                {vpsMarker ? ` · ${vpsMarker.slice(-10)}` : ""} — récupération
                auto…
              </span>
            </div>
          )}

          {tab === "today" && (
            <section>
              <div className="bureau-meta-row bureau-rise bureau-d1">
                <span>
                  Done <strong>{doneCount}/{totalItems || 0}</strong>
                </span>
                <span>
                  Retards <strong>{data?.overdueActions.length ?? 0}</strong>
                </span>
                <span>
                  Stratégies <strong>{activeStrategies}</strong>
                </span>
                <span>
                  {data?.dayYmd
                    ? new Date(`${data.dayYmd}T12:00:00`).toLocaleDateString(
                        "fr-FR",
                        {
                          weekday: "long",
                          day: "numeric",
                          month: "long",
                          timeZone: "Europe/Paris",
                        }
                      )
                    : "—"}
                </span>
              </div>

              <div className="bureau-hero">
                <div className="bureau-panel bureau-panel-ink">
                  <p className="bureau-kicker">À faire aujourd’hui</p>
                  {data?.plan?.summary ? (
                    <p className="bureau-brief-text">{data.plan.summary}</p>
                  ) : (
                    <p className="bureau-brief-text" style={{ opacity: 0.75 }}>
                      Aucun brief. Lance ChatGPT web pour générer les actions
                      du jour depuis tes stratégies.
                    </p>
                  )}
                  <p className="bureau-brief-meta">
                    {data?.plan
                      ? `${data.plan.model || "model"} · ${data.plan.source} · ${new Date(
                          data.plan.generatedAt
                        ).toLocaleTimeString("fr-FR", {
                          timeZone: "Europe/Paris",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}`
                      : "en attente"}
                  </p>
                  {data?.plan?.strategyOutlook ? (
                    <p className="bureau-brief-outlook">
                      {data.plan.strategyOutlook}
                    </p>
                  ) : null}
                  <div className="bureau-hero-foot">
                    <div className="bureau-progress-block">
                      <ProgressRing value={doneCount} max={totalItems || 1} />
                      <div>
                        <p>Complété</p>
                        <strong>
                          {doneCount}/{totalItems || 0}
                        </strong>
                      </div>
                    </div>
                    <div className="bureau-ventures-inline">
                      {ventureHeat.slice(0, 3).map((row) => (
                        <span key={row.venture.id} className="bureau-venture-pill">
                          <i style={{ background: row.venture.color }} />
                          {row.venture.name}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
                <div className="bureau-panel bureau-side-card">
                  <h3>Vue rapide</h3>
                  <p>Comme un pipeline : ce qui compte aujourd’hui.</p>
                  <div className="bureau-side-stats">
                    <div className="bureau-side-stat">
                      <em>{totalItems}</em>
                      <span>actions</span>
                    </div>
                    <div className="bureau-side-stat">
                      <em>{activeStrategies}</em>
                      <span>stratégies</span>
                    </div>
                    <div className="bureau-side-stat">
                      <em>{data?.overdueActions.length ?? 0}</em>
                      <span>en retard</span>
                    </div>
                    <div className="bureau-side-stat">
                      <em>{data?.plan?.delegations?.length ?? 0}</em>
                      <span>à déléguer</span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="bureau-week">
                {days.map((d) => (
                  <div
                    key={d.ymd}
                    className="bureau-day"
                    data-today={d.isToday}
                  >
                    <small>{d.label}</small>
                    <strong>{d.num}</strong>
                  </div>
                ))}
              </div>

              {data?.plan?.items?.length ? (
                <div className="bureau-panel">
                  <div className="bureau-section-head">
                    <h2>Actions du jour</h2>
                    <span className="text-[12px] font-bold text-[var(--b-mute)]">
                      {doneCount}/{totalItems} done
                    </span>
                  </div>
                  <div className="bureau-timeline">
                    {data.plan.items.map((it, idx) => {
                      const done = Boolean(it.doneAt);
                      return (
                        <div
                          key={it.id}
                          className="bureau-plan-item"
                          data-done={done}
                          style={{ animationDelay: `${0.04 * idx}s` }}
                        >
                          <button
                            type="button"
                            className="bureau-check"
                            data-on={done}
                            onClick={() => void toggleItem(it.id, !done)}
                            aria-label={done ? "Undo" : "Done"}
                          >
                            <Check className="h-3.5 w-3.5" strokeWidth={2.6} />
                          </button>
                          <div>
                            <div className="flex flex-wrap items-baseline gap-2">
                              <span className="bureau-rank">
                                {String(idx + 1).padStart(2, "0")}
                              </span>
                              <p
                                className={`bureau-item-title ${
                                  done ? "line-through" : ""
                                }`}
                              >
                                {it.title}
                              </p>
                              <span className="bureau-chip">
                                {modeLabel(it.mode)}
                              </span>
                              {it.assigneeHint ? (
                                <span className="bureau-chip">
                                  → {it.assigneeHint}
                                </span>
                              ) : null}
                              {it.ventureHint ? (
                                <span className="bureau-chip">
                                  {it.ventureHint}
                                </span>
                              ) : null}
                            </div>
                            {it.why ? (
                              <p className="bureau-item-why pl-0 sm:pl-7">
                                {it.why}
                              </p>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="bureau-empty bureau-rise bureau-d4">
                  <Briefcase
                    className="mx-auto h-8 w-8 text-[var(--b-accent)]"
                    strokeWidth={1.35}
                  />
                  <h3>Jour non écrit</h3>
                  <p className="mx-auto max-w-md text-sm text-[var(--b-mute)]">
                    Stratégies + deadlines d’abord, puis ChatGPT web — les
                    actions du jour se découpent toutes seules.
                  </p>
                  <button
                    type="button"
                    className="bureau-btn bureau-btn-dark mt-6"
                    onClick={() => void startVps()}
                    disabled={vpsBusy || busy}
                  >
                    <MonitorPlay className="h-3.5 w-3.5" />
                    Envoyer à ChatGPT web
                  </button>
                </div>
              )}

              {(data?.plan?.delegations?.length ?? 0) > 0 && (
                <div className="bureau-panel mt-4 bureau-rise bureau-d5">
                  <p className="bureau-kicker">À déléguer</p>
                  <ul className="mt-3 space-y-3">
                    {data!.plan!.delegations!.map((d, i) => (
                      <li key={`${d.to}-${i}`} className="text-sm">
                        <p className="font-semibold tracking-[-0.01em]">
                          {d.task}
                        </p>
                        <p className="mt-0.5 text-[12px] text-[var(--b-mute)]">
                          → <span className="font-semibold text-[var(--b-ink)]">{d.to}</span>
                          {d.why ? ` · ${d.why}` : ""}
                        </p>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {(data?.overdueActions.length ?? 0) > 0 && (
                <div
                  className="bureau-panel mt-4 bureau-rise bureau-d5"
                  style={{
                    borderColor: "rgba(180,35,24,0.18)",
                    background: "rgba(180,35,24,0.045)",
                  }}
                >
                  <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-[var(--b-danger)]">
                    Burn pile · {data!.overdueActions.length}
                  </p>
                  <ul className="mt-3 space-y-2.5">
                    {data!.overdueActions.slice(0, 6).map((a) => (
                      <li
                        key={a.id}
                        className="flex items-center justify-between gap-3 text-sm"
                      >
                        <span className="font-semibold tracking-[-0.01em]">
                          {a.title}
                        </span>
                        <span className="text-[12px] text-[var(--b-mute)]">
                          {fmtDate(a.dueAt)}
                        </span>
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
                  className="bureau-panel space-y-3 bureau-rise"
                >
                  <div className="flex items-center justify-between">
                    <p className="text-[13px] font-semibold tracking-[-0.01em]">
                      Nouvelle stratégie
                    </p>
                    <span className="text-[11px] text-[var(--b-mute)]">
                      intent + deadline
                    </span>
                  </div>
                  <div className="bureau-form-grid">
                    <select
                      className="bureau-select"
                      value={strategyForm.ventureId}
                      onChange={(e) =>
                        setStrategyForm((f) => ({
                          ...f,
                          ventureId: e.target.value,
                        }))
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
                      className="bureau-input"
                      placeholder="Titre — ex. Soft launch capsule"
                      value={strategyForm.title}
                      onChange={(e) =>
                        setStrategyForm((f) => ({
                          ...f,
                          title: e.target.value,
                        }))
                      }
                      required
                    />
                    <input
                      className="bureau-input"
                      type="date"
                      value={strategyForm.deadline}
                      onChange={(e) =>
                        setStrategyForm((f) => ({
                          ...f,
                          deadline: e.target.value,
                        }))
                      }
                    />
                    <div className="flex gap-2">
                      <select
                        className="bureau-select"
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
                        className="bureau-select"
                        value={strategyForm.status}
                        onChange={(e) =>
                          setStrategyForm((f) => ({
                            ...f,
                            status: e.target.value,
                          }))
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
                    className="bureau-textarea"
                    placeholder="Intent, contraintes, definition of done…"
                    value={strategyForm.intent}
                    onChange={(e) =>
                      setStrategyForm((f) => ({ ...f, intent: e.target.value }))
                    }
                  />
                  <button
                    type="submit"
                    className="bureau-btn bureau-btn-dark"
                    disabled={busy}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Ajouter la stratégie
                  </button>
                </form>

              <ul className="space-y-3">
                {(data?.strategies || []).map((s, i) => (
                  <li
                    key={s.id}
                    className="bureau-row bureau-rise"
                    style={{ animationDelay: `${0.04 * i}s` }}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="mb-2 flex flex-wrap items-center gap-2">
                          <span
                            className="inline-block h-2.5 w-2.5 rounded-[4px]"
                            style={{ background: s.venture.color }}
                          />
                          <span className="text-[12px] text-[var(--b-mute)]">
                            {s.venture.name}
                          </span>
                          <span className={chipClass(s.priority)}>
                            {s.priority}
                          </span>
                          <span className="bureau-chip">{s.status}</span>
                        </div>
                        <p className="bureau-card-title" style={{ fontSize: "1.2rem" }}>
                          {s.title}
                        </p>
                        {s.intent ? (
                          <p className="mt-2 whitespace-pre-wrap text-[13px] leading-relaxed text-[var(--b-mute)]">
                            {s.intent}
                          </p>
                        ) : null}
                        <p className="mt-3 text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--b-mute-2)]">
                          Deadline {fmtDate(s.deadline)}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <select
                          className="bureau-select py-1.5 text-xs"
                          value={s.status}
                          onChange={(e) =>
                            void patchStrategy(s.id, {
                              status: e.target.value,
                            })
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
                          className="bureau-btn bureau-btn-ghost px-2"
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
                  <p className="text-sm text-[var(--b-mute)]">
                    Aucune stratégie active.
                  </p>
                )}
              </ul>
            </section>
          )}

          {tab === "actions" && (
            <section className="space-y-4">
              <form
                onSubmit={createAction}
                className="bureau-panel space-y-3 bureau-rise"
              >
                <p className="text-[13px] font-semibold tracking-[-0.01em]">
                  Nouvelle action
                </p>
                <input
                  className="bureau-input"
                  placeholder="Verbe + résultat concret…"
                  value={actionForm.title}
                  onChange={(e) =>
                    setActionForm((f) => ({ ...f, title: e.target.value }))
                  }
                  required
                />
                <div className="bureau-form-grid">
                  <select
                    className="bureau-select"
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
                    className="bureau-select"
                    value={actionForm.strategyId}
                    onChange={(e) =>
                      setActionForm((f) => ({
                        ...f,
                        strategyId: e.target.value,
                      }))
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
                    className="bureau-input"
                    type="date"
                    value={actionForm.dueAt}
                    onChange={(e) =>
                      setActionForm((f) => ({ ...f, dueAt: e.target.value }))
                    }
                  />
                  <div className="flex gap-2">
                    <select
                      className="bureau-select"
                      value={actionForm.priority}
                      onChange={(e) =>
                        setActionForm((f) => ({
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
                    <input
                      className="bureau-input"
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
                  className="bureau-textarea"
                  placeholder="Notes…"
                  value={actionForm.notes}
                  onChange={(e) =>
                    setActionForm((f) => ({ ...f, notes: e.target.value }))
                  }
                />
                <button
                  type="submit"
                  className="bureau-btn bureau-btn-dark"
                  disabled={busy}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Ajouter
                </button>
              </form>

              <ul className="space-y-2">
                {(data?.openActions || []).map((a, i) => (
                  <li
                    key={a.id}
                    className="bureau-row bureau-rise"
                    style={{ animationDelay: `${0.03 * i}s` }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-semibold tracking-[-0.015em]">
                          {a.title}
                        </p>
                        <p className="mt-0.5 text-[12px] text-[var(--b-mute)]">
                          {a.venture?.name || "Sans boîte"}
                          {a.strategy ? ` · ${a.strategy.title}` : ""}
                          {a.dueAt ? ` · ${fmtDate(a.dueAt)}` : ""}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={chipClass(a.priority)}>
                          {a.priority}
                        </span>
                        <button
                          type="button"
                          className="bureau-btn text-xs"
                          onClick={() =>
                            void patchAction(a.id, { status: "DONE" })
                          }
                        >
                          Done
                        </button>
                        <button
                          type="button"
                          className="bureau-btn bureau-btn-ghost px-2"
                          onClick={() =>
                            void patchAction(a.id, { status: "ARCHIVED" })
                          }
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </li>
                ))}
                {!data?.openActions.length && (
                  <p className="text-sm text-[var(--b-mute)]">
                    Aucune action ouverte.
                  </p>
                )}
              </ul>
            </section>
          )}

          {tab === "ventures" && (
            <section className="space-y-4">
              <form
                onSubmit={createVenture}
                className="bureau-panel flex flex-wrap items-end gap-3 bureau-rise"
              >
                <div className="min-w-[200px] flex-1">
                  <label className="mb-1 block text-[11px] font-bold uppercase tracking-[0.1em] text-[var(--b-mute)]">
                    Nouvelle boîte
                  </label>
                  <input
                    className="bureau-input"
                    value={ventureForm.name}
                    onChange={(e) =>
                      setVentureForm((f) => ({ ...f, name: e.target.value }))
                    }
                    placeholder="Nom"
                    required
                  />
                </div>
                <div className="w-24">
                  <label className="mb-1 block text-[11px] font-bold uppercase tracking-[0.1em] text-[var(--b-mute)]">
                    Couleur
                  </label>
                  <input
                    className="bureau-input h-[42px] p-1"
                    type="color"
                    value={ventureForm.color}
                    onChange={(e) =>
                      setVentureForm((f) => ({ ...f, color: e.target.value }))
                    }
                  />
                </div>
                <button
                  type="submit"
                  className="bureau-btn bureau-btn-dark"
                  disabled={busy}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Ajouter
                </button>
              </form>

              <ul className="grid gap-3 sm:grid-cols-2">
                {(data?.ventures || []).map((v, i) => {
                  const heat =
                    ventureHeat.find((h) => h.venture.id === v.id)?.score ?? 0;
                  return (
                    <li
                      key={v.id}
                      className="bureau-row bureau-rise"
                      style={{ animationDelay: `${0.04 * i}s` }}
                    >
                      <div className="flex items-start gap-3">
                        <span
                          className="mt-0.5 h-10 w-10 shrink-0"
                          style={{ background: v.color }}
                        />
                        <div className="min-w-0 flex-1">
                          <p className="bureau-card-title">{v.name}</p>
                          {v.notes ? (
                            <p className="bureau-card-body" style={{ marginTop: 6 }}>
                              {v.notes}
                            </p>
                          ) : null}
                          <div
                            className="mt-3 h-px overflow-hidden"
                            style={{ background: "var(--b-line)" }}
                          >
                            <div
                              className="h-full"
                              style={{
                                width: `${Math.min(100, Math.max(8, heat * 12))}%`,
                                background: v.color,
                              }}
                            />
                          </div>
                          <p className="bureau-card-meta" style={{ marginTop: 8 }}>
                            heat {heat}
                          </p>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          </div>

          {composerOpen && tab === "today" && (
            <div className="bureau-panel bureau-composer">
              <p className="mb-3 text-[13px] font-bold">
                Nouvelle action
              </p>
              <form onSubmit={createAction} className="space-y-2">
                <input
                  className="bureau-input"
                  placeholder="Nouvelle action pour aujourd’hui…"
                  value={actionForm.title}
                  onChange={(e) =>
                    setActionForm((f) => ({ ...f, title: e.target.value }))
                  }
                  autoFocus
                  required
                />
                <div className="flex flex-wrap gap-2">
                  <select
                    className="bureau-select max-w-[200px]"
                    value={actionForm.ventureId}
                    onChange={(e) =>
                      setActionForm((f) => ({
                        ...f,
                        ventureId: e.target.value,
                      }))
                    }
                  >
                    <option value="">Boîte</option>
                    {data?.ventures.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="submit"
                    className="bureau-btn bureau-btn-dark"
                    disabled={busy}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Capturer
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
