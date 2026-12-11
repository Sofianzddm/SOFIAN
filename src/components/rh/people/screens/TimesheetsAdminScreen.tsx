"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  RhAvatar,
  RhBadge,
  RhButton,
  RhCard,
  RhCardHead,
  RhPageHero,
} from "@/components/rh/ui/primitives";
import { LIME, type InboxItem, type SigItem } from "@/components/rh/people/people-utils";
import { TimesheetReviewDetail } from "@/components/rh/people/screens/TimesheetReviewDetail";
import {
  MANAGER_OT_REFUSE_NOTE,
  ManagerOtReviewGate,
  canApproveOtReview,
  timesheetDetailHasOt,
  type ManagerOption,
  type ManagerReviewChoice,
} from "@/components/rh/people/screens/ManagerOtReviewGate";

type TimeFilter = "pending" | "missing" | "awaiting" | "signed";

type MissingItem = {
  employeeId: string;
  name: string;
  initials: string;
  color: string;
  avatarUrl: string | null;
  department: string;
  matricule: string;
  email: string | null;
  timesheetId: string | null;
  status: string;
  totalMinutes: number;
  lastReminderAt: string | null;
  reminderCount: number;
};

type Props = {
  pendingItems: InboxItem[];
  sigItems: SigItem[];
  signedItems: SigItem[];
  sigLoading: boolean;
  busy: boolean;
  isHr: boolean;
  managers: ManagerOption[];
  employees: Array<Record<string, unknown>>;
  onApprove: (
    id: string,
    who: string,
    opts?: { managerReviewed?: boolean; managerReviewedWithId?: string }
  ) => Promise<void> | void;
  onRefuse: (
    id: string,
    who: string,
    opts?: { note?: string }
  ) => Promise<void> | void;
  onCancel?: (id: string, who: string) => Promise<void> | void;
  onApproveSelected: (ids: string[]) => Promise<void> | void;
  onRequestSignature: (
    timesheetId: string,
    who: string,
    opts?: { skipConfirm?: boolean }
  ) => Promise<void> | void;
  onCancelSignedTimesheet: (
    timesheetId: string,
    who: string,
    weekLabel: string
  ) => Promise<void> | void;
  onMonthlySignatures: () => Promise<void> | void;
  onRefreshSignatures: () => void;
  onOpenFiche: (employeeId: string) => void;
  onFlash: (text: string, tone?: "ok" | "err") => void;
};

function weekLabel(isoYear: number, isoWeek: number) {
  return `${isoYear}-W${String(isoWeek).padStart(2, "0")}`;
}

function shiftIsoWeek(isoYear: number, isoWeek: number, delta: number) {
  const thu = new Date(Date.UTC(isoYear, 0, 4, 12));
  const thuDow = thu.getUTCDay() || 7;
  const monday = new Date(thu);
  monday.setUTCDate(thu.getUTCDate() - (thuDow - 1) + (isoWeek - 1) * 7);
  monday.setUTCDate(monday.getUTCDate() + delta * 7);
  const day = monday.getUTCDay() || 7;
  const thursday = new Date(monday);
  thursday.setUTCDate(monday.getUTCDate() + 4 - day);
  const y = thursday.getUTCFullYear();
  const yearStart = new Date(Date.UTC(y, 0, 1, 12));
  const w = Math.ceil(
    ((thursday.getTime() - yearStart.getTime()) / 86400000 + 1) / 7
  );
  return { isoYear: y, isoWeek: w };
}

function formatReminderAt(iso: string | null) {
  if (!iso) return null;
  return new Date(iso).toLocaleString("fr-FR", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function monthKeyFromWeekStart(weekStart: string) {
  return weekStart.slice(0, 7); // YYYY-MM
}

function monthLabelFr(ym: string) {
  const [y, m] = ym.split("-").map(Number);
  const label = new Date(y, m - 1, 1).toLocaleDateString("fr-FR", {
    month: "long",
    year: "numeric",
  });
  return label.charAt(0).toUpperCase() + label.slice(1);
}

type SignedEmployeeGroup = {
  employeeId: string;
  name: string;
  email: string;
  months: Array<{ key: string; label: string; items: SigItem[] }>;
  totalCount: number;
};

function groupSignedByEmployeeAndMonth(items: SigItem[]): SignedEmployeeGroup[] {
  const byEmp = new Map<
    string,
    { employeeId: string; name: string; email: string; byMonth: Map<string, SigItem[]> }
  >();

  for (const t of items) {
    const empId = t.employeeId || t.email || t.id;
    let emp = byEmp.get(empId);
    if (!emp) {
      emp = {
        employeeId: empId,
        name: t.name,
        email: t.email,
        byMonth: new Map(),
      };
      byEmp.set(empId, emp);
    }
    const mk = monthKeyFromWeekStart(t.weekStart);
    const list = emp.byMonth.get(mk) || [];
    list.push(t);
    emp.byMonth.set(mk, list);
  }

  return [...byEmp.values()]
    .map((emp) => {
      const months = [...emp.byMonth.entries()]
        .sort((a, b) => b[0].localeCompare(a[0]))
        .map(([key, monthItems]) => ({
          key,
          label: monthLabelFr(key),
          items: [...monthItems].sort((a, b) => {
            if (a.isoYear !== b.isoYear) return b.isoYear - a.isoYear;
            return b.isoWeek - a.isoWeek;
          }),
        }));
      return {
        employeeId: emp.employeeId,
        name: emp.name,
        email: emp.email,
        months,
        totalCount: months.reduce((s, m) => s + m.items.length, 0),
      };
    })
    .sort((a, b) =>
      a.name.localeCompare(b.name, "fr", { sensitivity: "base" })
    );
}

const STATUS_LABEL: Record<string, string> = {
  MISSING: "Non créée",
  DRAFT: "Brouillon",
  PAUSED: "En pause",
};

export function TimesheetsAdminScreen({
  pendingItems,
  sigItems,
  signedItems,
  sigLoading,
  busy,
  isHr,
  managers,
  employees,
  onApprove,
  onRefuse,
  onCancel,
  onApproveSelected,
  onRequestSignature,
  onCancelSignedTimesheet,
  onMonthlySignatures,
  onRefreshSignatures,
  onOpenFiche,
  onFlash,
}: Props) {
  const [filter, setFilter] = useState<TimeFilter>("pending");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sigSelected, setSigSelected] = useState<Set<string>>(new Set());
  const [focusId, setFocusId] = useState<string | null>(null);
  const [managerReview, setManagerReview] =
    useState<ManagerReviewChoice>(null);
  const [reviewedManagerId, setReviewedManagerId] = useState<string | null>(
    null
  );
  const now = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() - 7);
    const day = (d.getDay() + 6) % 7;
    const monday = new Date(d);
    monday.setDate(d.getDate() - day);
    // ISO via jeudi
    const thu = new Date(monday);
    thu.setDate(monday.getDate() + 3);
    const y = thu.getFullYear();
    const yearStart = new Date(y, 0, 1);
    const w = Math.ceil(
      ((thu.getTime() - yearStart.getTime()) / 86400000 + 1) / 7
    );
    return { isoYear: y, isoWeek: w };
  }, []);
  const [isoYear, setIsoYear] = useState(now.isoYear);
  const [isoWeek, setIsoWeek] = useState(now.isoWeek);
  const [missing, setMissing] = useState<MissingItem[]>([]);
  const [missingLoading, setMissingLoading] = useState(false);
  const [remindingId, setRemindingId] = useState<string | null>(null);
  const [signedMonthFilter, setSignedMonthFilter] = useState<string>("all");
  const [signedEmpFilter, setSignedEmpFilter] = useState<string>("all");

  const signedMonthOptions = useMemo(() => {
    const keys = new Set<string>();
    for (const t of signedItems) keys.add(monthKeyFromWeekStart(t.weekStart));
    return [...keys].sort((a, b) => b.localeCompare(a));
  }, [signedItems]);

  const signedEmployeeOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of signedItems) {
      const id = t.employeeId || t.email || t.id;
      if (!map.has(id)) map.set(id, t.name);
    }
    return [...map.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) =>
        a.name.localeCompare(b.name, "fr", { sensitivity: "base" })
      );
  }, [signedItems]);

  const signedGrouped = useMemo(() => {
    let items = signedItems;
    if (signedMonthFilter !== "all") {
      items = items.filter(
        (t) => monthKeyFromWeekStart(t.weekStart) === signedMonthFilter
      );
    }
    if (signedEmpFilter !== "all") {
      items = items.filter(
        (t) => (t.employeeId || t.email || t.id) === signedEmpFilter
      );
    }
    return groupSignedByEmployeeAndMonth(items);
  }, [signedItems, signedMonthFilter, signedEmpFilter]);

  const loadMissing = useCallback(async () => {
    setMissingLoading(true);
    try {
      const res = await fetch(
        `/api/rh/timesheets/missing?isoYear=${isoYear}&isoWeek=${isoWeek}`
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Erreur");
      setMissing(data.items || []);
    } catch (e) {
      onFlash(e instanceof Error ? e.message : "Erreur chargement", "err");
      setMissing([]);
    } finally {
      setMissingLoading(false);
    }
  }, [isoYear, isoWeek, onFlash]);

  useEffect(() => {
    if (filter === "missing") void loadMissing();
  }, [filter, loadMissing]);

  useEffect(() => {
    setSelected(new Set());
  }, [pendingItems]);

  useEffect(() => {
    setSigSelected(new Set());
  }, [sigItems]);

  useEffect(() => {
    if (pendingItems.length === 0) {
      setFocusId(null);
      return;
    }
    if (!focusId || !pendingItems.some((i) => i.id === focusId)) {
      setFocusId(pendingItems[0].id);
    }
  }, [pendingItems, focusId]);

  useEffect(() => {
    setManagerReview(null);
    setReviewedManagerId(null);
  }, [focusId]);

  const focused = useMemo(
    () => pendingItems.find((i) => i.id === focusId) ?? pendingItems[0] ?? null,
    [pendingItems, focusId]
  );

  const focusIndex = useMemo(
    () => (focused ? pendingItems.findIndex((i) => i.id === focused.id) : -1),
    [pendingItems, focused]
  );

  useEffect(() => {
    if (filter !== "pending" || pendingItems.length === 0) return;
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "ArrowDown" || e.key === "j") {
        e.preventDefault();
        const next = pendingItems[Math.min(pendingItems.length - 1, Math.max(0, focusIndex) + 1)];
        if (next) setFocusId(next.id);
      } else if (e.key === "ArrowUp" || e.key === "k") {
        e.preventDefault();
        const prev = pendingItems[Math.max(0, focusIndex - 1)];
        if (prev) setFocusId(prev.id);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filter, pendingItems, focusIndex]);

  const allSelected =
    pendingItems.length > 0 && pendingItems.every((i) => selected.has(i.id));

  const sigSendable = useMemo(
    () => sigItems.filter((t) => !t.signatureRequestedAt),
    [sigItems]
  );

  const allSigSelected =
    sigSendable.length > 0 &&
    sigSendable.every((t) => sigSelected.has(t.id));

  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    if (allSelected) setSelected(new Set());
    else setSelected(new Set(pendingItems.map((i) => i.id)));
  }

  function toggleSigOne(id: string) {
    setSigSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSigAll() {
    if (allSigSelected) setSigSelected(new Set());
    else setSigSelected(new Set(sigSendable.map((t) => t.id)));
  }

  function handleApproveSelected() {
    const ids = [...selected];
    const withOt = pendingItems.filter(
      (i) => ids.includes(i.id) && timesheetDetailHasOt(i.detailRaw)
    );
    if (withOt.length > 0) {
      onFlash(
        `HS : valide une par une (${withOt.length} feuille${withOt.length > 1 ? "s" : ""} avec heures sup — vue manager requise)`,
        "err"
      );
      return;
    }
    void onApproveSelected(ids);
  }

  async function handleSendSelectedSignatures() {
    const targets = sigSendable.filter((t) => sigSelected.has(t.id));
    if (targets.length === 0) return;
    if (
      !window.confirm(
        `Envoyer ${targets.length} feuille${targets.length > 1 ? "s" : ""} via DocuSeal ?`
      )
    )
      return;
    for (const t of targets) {
      await onRequestSignature(t.id, t.name, { skipConfirm: true });
    }
    setSigSelected(new Set());
  }

  async function handleRemind(item: MissingItem) {
    if (
      !window.confirm(
        `Envoyer un rappel à ${item.name} pour la feuille S${isoWeek} ?`
      )
    )
      return;
    setRemindingId(item.employeeId);
    try {
      const res = await fetch("/api/rh/timesheets/missing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          employeeId: item.employeeId,
          isoYear,
          isoWeek,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Erreur");
      onFlash(`Rappel envoyé à ${item.name}`);
      await loadMissing();
    } catch (e) {
      onFlash(e instanceof Error ? e.message : "Erreur rappel", "err");
    } finally {
      setRemindingId(null);
    }
  }

  async function handleRemindAll() {
    if (!missing.length) return;
    if (
      !window.confirm(
        `Envoyer un rappel à ${missing.length} collaborateur${missing.length > 1 ? "s" : ""} (S${isoWeek}) ?`
      )
    )
      return;
    setRemindingId("__all__");
    try {
      const res = await fetch("/api/rh/timesheets/missing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "bulk",
          employeeIds: missing.map((m) => m.employeeId),
          isoYear,
          isoWeek,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Erreur");
      onFlash(
        `${data.reminded || 0} rappel${(data.reminded || 0) > 1 ? "s" : ""} envoyé${(data.reminded || 0) > 1 ? "s" : ""}`
      );
      await loadMissing();
    } catch (e) {
      onFlash(e instanceof Error ? e.message : "Erreur rappels", "err");
    } finally {
      setRemindingId(null);
    }
  }

  const filters: Array<{ id: TimeFilter; label: string; count?: number }> = [
    { id: "pending", label: "À valider", count: pendingItems.length || undefined },
    {
      id: "missing",
      label: "Non envoyées",
      count: filter === "missing" ? missing.length || undefined : undefined,
    },
    {
      id: "awaiting",
      label: "Signature",
      count: sigItems.length || undefined,
    },
    {
      id: "signed",
      label: "Signées",
      count: signedItems.length || undefined,
    },
  ];

  return (
    <div className="rh-screen">
      <RhPageHero
        eyebrow="TEMPS"
        title="Feuilles de temps"
        subtitle="Valider, relancer les non envoyées, puis signature électronique."
        actions={
          isHr ? (
            <RhButton
              variant="secondary"
              disabled={busy}
              onClick={() => void onMonthlySignatures()}
            >
              Envoyer le mois (≈4 feuilles / collab)
            </RhButton>
          ) : undefined
        }
      />

      <div className="flex flex-wrap gap-2">
        {filters.map((f) => {
          const on = filter === f.id;
          return (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className="border-0 cursor-pointer rounded-full px-3.5 py-2 text-[12.5px] font-semibold"
              style={{
                background: on ? "var(--rh-accent)" : "var(--rh-surface)",
                color: on ? "var(--rh-accent-fg)" : "var(--rh-text-muted)",
                outline: on
                  ? "1px solid var(--rh-accent)"
                  : "1px solid var(--rh-border-subtle)",
              }}
            >
              {f.label}
              {f.count != null ? ` · ${f.count}` : ""}
            </button>
          );
        })}
      </div>

      {filter === "pending" ? (
        pendingItems.length === 0 ? (
          <RhCard>
            <div className="p-6 text-[12.5px]" style={{ color: "var(--rh-text-muted)" }}>
              Aucune feuille en attente
            </div>
          </RhCard>
        ) : (
          <div className="rh-layout-master-detail">
            <RhCard>
              <RhCardHead
                title={`File · ${pendingItems.length}`}
                right={
                  <div className="flex flex-wrap items-center gap-1.5">
                    <RhButton
                      variant="secondary"
                      disabled={busy}
                      onClick={toggleAll}
                    >
                      {allSelected ? "Tout désélectionner" : "Tout sélectionner"}
                    </RhButton>
                    <RhButton
                      disabled={busy || selected.size === 0}
                      onClick={handleApproveSelected}
                    >
                      OK ({selected.size})
                    </RhButton>
                  </div>
                }
              />
              <div
                className="px-3 py-1.5 text-[10px]"
                style={{
                  color: "var(--rh-text-dim)",
                  borderBottom: "1px solid var(--rh-divider-row)",
                }}
              >
                ↑↓ pour naviguer
              </div>
              <div className="max-h-[min(72vh,780px)] overflow-y-auto">
                {pendingItems.map((i) => {
                  const checked = selected.has(i.id);
                  const on = focused?.id === i.id;
                  const week = String(i.detailRaw.week || "").replace(
                    /^\d{4}-W/,
                    "S"
                  );
                  const total = String(i.detailRaw.totalLabel || "—");
                  const ot25 = String(i.detailRaw.ot25Label || "");
                  const ot50 = String(i.detailRaw.ot50Label || "");
                  const otMin =
                    (ot25 && ot25 !== "0 h" && ot25 !== "0 h 00"
                      ? ot25
                      : null) ||
                    (ot50 && ot50 !== "0 h" && ot50 !== "0 h 00"
                      ? ot50
                      : null);
                  const hasWeekend = Array.isArray(i.detailRaw.days)
                    ? (i.detailRaw.days as Array<Record<string, unknown>>).some(
                        (d) => d.exception
                      )
                    : false;
                  return (
                    <div
                      key={i.id}
                      className="flex items-stretch gap-0"
                      style={{
                        borderBottom: "1px solid var(--rh-divider-row)",
                        background: on
                          ? "var(--rh-surface-selected)"
                          : "transparent",
                        borderLeft: `2px solid ${on ? "var(--rh-accent)" : "transparent"}`,
                      }}
                    >
                      <label
                        className="flex items-center px-3 cursor-pointer"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleOne(i.id)}
                          aria-label={`Sélectionner ${i.who}`}
                          className="cursor-pointer"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => setFocusId(i.id)}
                        className="flex-1 min-w-0 text-left flex items-center gap-2.5 py-2.5 pr-3 border-0 cursor-pointer bg-transparent"
                        style={{ color: "var(--rh-text)" }}
                      >
                        <RhAvatar
                          initials={i.initials}
                          color={i.color}
                          size={28}
                          src={i.avatarUrl}
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className="text-[12.5px] font-medium truncate"
                              style={{ color: "var(--rh-text)" }}
                            >
                              {i.who}
                            </span>
                            {hasWeekend ? (
                              <span
                                className="shrink-0 w-1.5 h-1.5 rounded-full"
                                style={{ background: "#C2410C" }}
                                title="Week-end / férié"
                              />
                            ) : null}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 min-w-0">
                            <span
                              className="rh-mono shrink-0 rounded-[5px] px-1.5 py-0.5 text-[9.5px] font-semibold"
                              style={{
                                background: on
                                  ? "var(--rh-chip)"
                                  : "var(--rh-surface-inset)",
                                color: "var(--rh-text)",
                                border: "1px solid var(--rh-border-subtle)",
                              }}
                            >
                              {week || "—"}
                            </span>
                            <span
                              className="rh-mono text-[10px] truncate"
                              style={{ color: "var(--rh-text-muted)" }}
                            >
                              {total}
                              {otMin ? ` · HS ${otMin}` : ""}
                            </span>
                          </div>
                        </div>
                      </button>
                    </div>
                  );
                })}
              </div>
            </RhCard>

            {focused ? (
              <RhCard strong>
                {(() => {
                  const hasOt = timesheetDetailHasOt(focused.detailRaw);
                  const canApprove =
                    !hasOt ||
                    canApproveOtReview(managerReview, reviewedManagerId);
                  const mustRefuse = hasOt && managerReview === "no";
                  const defaultManagerId = (() => {
                    const emp = employees.find(
                      (e) => String(e.id) === String(focused.employeeId)
                    );
                    return emp?.managerId
                      ? String(emp.managerId)
                      : null;
                  })();
                  const managersForGate = (() => {
                    const list = [...managers];
                    if (
                      defaultManagerId &&
                      !list.some((m) => m.id === defaultManagerId)
                    ) {
                      const mgr = employees.find(
                        (e) => String(e.id) === defaultManagerId
                      );
                      if (mgr) {
                        list.unshift({
                          id: defaultManagerId,
                          name: String(mgr.name || "Manager N+1"),
                          role: String(mgr.rhRole || "MANAGER"),
                        });
                      }
                    }
                    return list;
                  })();
                  return (
                    <>
                      <div
                        className="sticky top-0 z-[2] flex flex-wrap items-center gap-3 px-4 py-3"
                        style={{
                          background: "var(--rh-surface)",
                          borderBottom: "1px solid var(--rh-border-subtle)",
                        }}
                      >
                        <RhAvatar
                          initials={focused.initials}
                          color={focused.color}
                          size={36}
                          src={focused.avatarUrl}
                        />
                        <div className="flex-1 min-w-0">
                          <div className="text-[15px] font-semibold truncate">
                            {focused.who}
                          </div>
                          <div
                            className="rh-mono text-[10px] truncate"
                            style={{ color: "var(--rh-text-muted)" }}
                          >
                            {focused.meta}
                            {focusIndex >= 0
                              ? ` · ${focusIndex + 1}/${pendingItems.length}`
                              : ""}
                            {hasOt ? " · HS" : ""}
                          </div>
                        </div>
                        {onCancel ? (
                          <RhButton
                            variant="secondary"
                            disabled={busy}
                            onClick={() =>
                              void onCancel(focused.id, focused.who)
                            }
                          >
                            Annuler
                          </RhButton>
                        ) : null}
                        <RhButton
                          variant="danger"
                          disabled={busy}
                          onClick={() =>
                            void onRefuse(
                              focused.id,
                              focused.who,
                              mustRefuse
                                ? { note: MANAGER_OT_REFUSE_NOTE }
                                : undefined
                            )
                          }
                        >
                          {mustRefuse ? "Refuser (HS non vues)" : "Refuser"}
                        </RhButton>
                        <RhButton
                          disabled={busy || !canApprove || mustRefuse}
                          title={
                            mustRefuse
                              ? "HS non vues → refuse la feuille"
                              : hasOt && !canApprove
                                ? "Atteste « Oui » et choisis le manager"
                                : undefined
                          }
                          onClick={() =>
                            void onApprove(focused.id, focused.who, {
                              managerReviewed: hasOt ? true : undefined,
                              managerReviewedWithId: hasOt
                                ? reviewedManagerId || undefined
                                : undefined,
                            })
                          }
                        >
                          Approuver
                        </RhButton>
                      </div>
                      <div className="p-4 max-h-[min(72vh,780px)] overflow-y-auto flex flex-col gap-4">
                        <TimesheetReviewDetail
                          key={focused.id}
                          detail={focused.detailRaw}
                          comment={focused.comment}
                        />
                        {hasOt ? (
                          <ManagerOtReviewGate
                            value={managerReview}
                            onChange={setManagerReview}
                            managers={managersForGate}
                            reviewedManagerId={reviewedManagerId}
                            onReviewedManagerIdChange={setReviewedManagerId}
                            defaultManagerId={defaultManagerId}
                            ot25Label={
                              typeof focused.detailRaw.ot25Label === "string"
                                ? focused.detailRaw.ot25Label
                                : null
                            }
                            ot50Label={
                              typeof focused.detailRaw.ot50Label === "string"
                                ? focused.detailRaw.ot50Label
                                : null
                            }
                            onRefuseSuggested={() =>
                              void onRefuse(focused.id, focused.who, {
                                note: MANAGER_OT_REFUSE_NOTE,
                              })
                            }
                          />
                        ) : null}
                        {focused.employeeId ? (
                          <button
                            type="button"
                            className="border-0 bg-transparent cursor-pointer text-left text-[12.5px] font-medium p-0"
                            style={{ color: LIME }}
                            onClick={() => onOpenFiche(focused.employeeId)}
                          >
                            Voir la fiche collaborateur →
                          </button>
                        ) : null}
                      </div>
                    </>
                  );
                })()}
              </RhCard>
            ) : null}
          </div>
        )
      ) : null}

      {filter === "missing" ? (
        <RhCard>
          <RhCardHead
            title={`Non envoyées · ${weekLabel(isoYear, isoWeek)}`}
            right={
              <div className="flex flex-wrap items-center gap-2">
                <RhButton
                  variant="secondary"
                  disabled={missingLoading}
                  onClick={() => {
                    const prev = shiftIsoWeek(isoYear, isoWeek, -1);
                    setIsoYear(prev.isoYear);
                    setIsoWeek(prev.isoWeek);
                  }}
                >
                  ← S{String(shiftIsoWeek(isoYear, isoWeek, -1).isoWeek).padStart(2, "0")}
                </RhButton>
                <RhButton
                  variant="secondary"
                  disabled={missingLoading}
                  onClick={() => {
                    const next = shiftIsoWeek(isoYear, isoWeek, 1);
                    setIsoYear(next.isoYear);
                    setIsoWeek(next.isoWeek);
                  }}
                >
                  S{String(shiftIsoWeek(isoYear, isoWeek, 1).isoWeek).padStart(2, "0")} →
                </RhButton>
                <RhButton
                  variant="secondary"
                  disabled={missingLoading}
                  onClick={() => void loadMissing()}
                >
                  Actualiser
                </RhButton>
                <RhButton
                  disabled={busy || missingLoading || !missing.length || remindingId != null}
                  onClick={() => void handleRemindAll()}
                >
                  Rappeler tous
                </RhButton>
              </div>
            }
          />
          {missingLoading ? (
            <div className="p-4 text-[12px]" style={{ color: "var(--rh-text-muted)" }}>
              Chargement…
            </div>
          ) : missing.length === 0 ? (
            <div className="p-4 text-[12px]" style={{ color: "var(--rh-text-muted)" }}>
              Tout le monde a envoyé sa feuille pour S{isoWeek}.
            </div>
          ) : (
            missing.map((m) => {
              const reminderLabel = formatReminderAt(m.lastReminderAt);
              return (
                <div
                  key={m.employeeId}
                  className="flex flex-wrap items-center gap-3 px-4 py-3"
                  style={{ borderBottom: "1px solid var(--rh-divider-row)" }}
                >
                  <RhAvatar
                    initials={m.initials}
                    color={m.color}
                    size={26}
                    src={m.avatarUrl}
                  />
                  <button
                    type="button"
                    className="flex-1 min-w-[160px] border-0 bg-transparent cursor-pointer text-left p-0"
                    onClick={() => onOpenFiche(m.employeeId)}
                  >
                    <div className="text-[12.5px] font-medium">{m.name}</div>
                    <div
                      className="rh-mono text-[10px]"
                      style={{ color: "var(--rh-text-muted)" }}
                    >
                      {m.department} · {m.matricule}
                      {reminderLabel
                        ? ` · rappel le ${reminderLabel}`
                        : " · aucun rappel"}
                      {m.reminderCount > 0 ? ` (${m.reminderCount})` : ""}
                    </div>
                  </button>
                  <RhBadge
                    bg={
                      m.status === "PAUSED"
                        ? "rgba(161,98,7,.15)"
                        : "rgba(220,38,38,.12)"
                    }
                    fg={m.status === "PAUSED" ? "#A16207" : "#DC2626"}
                  >
                    {STATUS_LABEL[m.status] || m.status}
                  </RhBadge>
                  <RhButton
                    disabled={busy || remindingId != null}
                    onClick={() => void handleRemind(m)}
                  >
                    {remindingId === m.employeeId ? "…" : "Rappel"}
                  </RhButton>
                </div>
              );
            })
          )}
        </RhCard>
      ) : null}

      {filter === "awaiting" ? (
        <RhCard>
          <RhCardHead
            title={`Signature électronique${sigItems.length ? ` · ${sigItems.length}` : ""}`}
            right={
              <div className="flex flex-wrap items-center gap-1.5">
                {sigSendable.length > 0 ? (
                  <>
                    <RhButton
                      variant="secondary"
                      disabled={busy || sigLoading}
                      onClick={toggleSigAll}
                    >
                      {allSigSelected
                        ? "Tout désélectionner"
                        : "Tout sélectionner"}
                    </RhButton>
                    <RhButton
                      disabled={busy || sigSelected.size === 0}
                      onClick={() => void handleSendSelectedSignatures()}
                    >
                      Envoyer ({sigSelected.size})
                    </RhButton>
                  </>
                ) : null}
                <RhButton
                  variant="secondary"
                  disabled={sigLoading}
                  onClick={onRefreshSignatures}
                >
                  Actualiser
                </RhButton>
              </div>
            }
          />
          {sigLoading && !sigItems.length ? (
            <div className="p-4 text-[12px]" style={{ color: "var(--rh-text-muted)" }}>
              Chargement…
            </div>
          ) : sigItems.length === 0 ? (
            <div className="p-4 text-[12px]" style={{ color: "var(--rh-text-muted)" }}>
              Aucune feuille validée en attente de signature
            </div>
          ) : (
            sigItems.map((t) => {
              const canSend = !t.signatureRequestedAt;
              const checked = sigSelected.has(t.id);
              return (
                <div
                  key={t.id}
                  className="flex flex-wrap items-center gap-3 px-4 py-3"
                  style={{
                    borderBottom: "1px solid var(--rh-divider-row)",
                    background: checked
                      ? "var(--rh-surface-selected)"
                      : "transparent",
                  }}
                >
                  {canSend ? (
                    <label className="flex items-center cursor-pointer shrink-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSigOne(t.id)}
                        aria-label={`Sélectionner ${t.name}`}
                        className="cursor-pointer"
                      />
                    </label>
                  ) : (
                    <span className="w-4 shrink-0" aria-hidden />
                  )}
                  <div className="flex-1 min-w-[160px]">
                    <div className="text-[12.5px] font-medium">{t.name}</div>
                    <div
                      className="rh-mono text-[10px]"
                      style={{ color: "var(--rh-text-muted)" }}
                    >
                      S{t.isoWeek} {t.isoYear} ·{" "}
                      {Math.round(t.totalMinutes / 60)} h
                      {t.signatureRequestedAt ? " · envoyée" : ""}
                    </div>
                  </div>
                  {(t.pdfUrl || t.signedPdfUrl || t.employeeId) && (
                    <RhButton
                      variant="secondary"
                      onClick={() => {
                        const wLabel = weekLabel(t.isoYear, t.isoWeek);
                        const href = t.employeeId
                          ? `/api/rh/timesheets/${wLabel}/pdf?employeeId=${encodeURIComponent(t.employeeId)}`
                          : t.signedPdfUrl || t.pdfUrl || "";
                        if (href) window.open(href, "_blank", "noopener");
                      }}
                    >
                      PDF
                    </RhButton>
                  )}
                  {t.signatureRequestedAt ? (
                    <RhBadge bg="rgba(15,118,110,.13)" fg="#0F766E">
                      DocuSeal · en attente
                    </RhBadge>
                  ) : (
                    <RhButton
                      disabled={busy}
                      onClick={() => void onRequestSignature(t.id, t.name)}
                    >
                      Envoyer via DocuSeal
                    </RhButton>
                  )}
                  <RhButton
                    variant="danger"
                    disabled={busy}
                    onClick={() =>
                      void onCancelSignedTimesheet(
                        t.id,
                        t.name,
                        `S${t.isoWeek} · ${t.isoYear}`
                      )
                    }
                  >
                    Annuler → à refaire
                  </RhButton>
                </div>
              );
            })
          )}
        </RhCard>
      ) : null}

      {filter === "signed" ? (
        <RhCard>
          <RhCardHead
            title={`Feuilles signées${signedItems.length ? ` · ${signedItems.length}` : ""}`}
            right={
              <RhButton
                variant="secondary"
                disabled={sigLoading}
                onClick={onRefreshSignatures}
              >
                Actualiser
              </RhButton>
            }
          />
          {sigLoading && !signedItems.length ? (
            <div className="p-4 text-[12px]" style={{ color: "var(--rh-text-muted)" }}>
              Chargement…
            </div>
          ) : signedItems.length === 0 ? (
            <div className="p-4 text-[12px]" style={{ color: "var(--rh-text-muted)" }}>
              Aucune feuille signée pour le moment
            </div>
          ) : (
            <>
              <div
                className="flex flex-wrap items-end gap-3 px-4 py-3"
                style={{ borderBottom: "1px solid var(--rh-divider-row)" }}
              >
                <label className="flex flex-col gap-1">
                  <span className="text-[11px]" style={{ color: "var(--rh-text-muted)" }}>
                    Salarié
                  </span>
                  <select
                    className="rh-input text-[12.5px]"
                    value={signedEmpFilter}
                    onChange={(e) => setSignedEmpFilter(e.target.value)}
                    style={{ minWidth: 180 }}
                  >
                    <option value="all">Tous</option>
                    {signedEmployeeOptions.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px]" style={{ color: "var(--rh-text-muted)" }}>
                    Mois
                  </span>
                  <select
                    className="rh-input text-[12.5px]"
                    value={signedMonthFilter}
                    onChange={(e) => setSignedMonthFilter(e.target.value)}
                    style={{ minWidth: 160 }}
                  >
                    <option value="all">Tous</option>
                    {signedMonthOptions.map((ym) => (
                      <option key={ym} value={ym}>
                        {monthLabelFr(ym)}
                      </option>
                    ))}
                  </select>
                </label>
                <span className="text-[12px]" style={{ color: "var(--rh-text-muted)" }}>
                  {signedGrouped.reduce((s, g) => s + g.totalCount, 0)} feuille
                  {signedGrouped.reduce((s, g) => s + g.totalCount, 0) > 1
                    ? "s"
                    : ""}{" "}
                  · {signedGrouped.length} salarié
                  {signedGrouped.length > 1 ? "s" : ""}
                </span>
              </div>

              {signedGrouped.length === 0 ? (
                <div className="p-4 text-[12px]" style={{ color: "var(--rh-text-muted)" }}>
                  Aucune feuille pour ce filtre
                </div>
              ) : (
                signedGrouped.map((emp) => (
                  <div
                    key={emp.employeeId}
                    style={{ borderBottom: "1px solid var(--rh-divider-row)" }}
                  >
                    <div
                      className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5"
                      style={{ background: "var(--rh-surface-inset)" }}
                    >
                      <button
                        type="button"
                        className="border-0 bg-transparent cursor-pointer p-0 text-left"
                        onClick={() =>
                          emp.employeeId && onOpenFiche(emp.employeeId)
                        }
                      >
                        <div
                          className="text-[13px] font-semibold"
                          style={{ color: "var(--rh-text)" }}
                        >
                          {emp.name}
                        </div>
                        <div
                          className="text-[11px]"
                          style={{ color: "var(--rh-text-muted)" }}
                        >
                          {emp.totalCount} feuille
                          {emp.totalCount > 1 ? "s" : ""}
                          {emp.email ? ` · ${emp.email}` : ""}
                        </div>
                      </button>
                    </div>

                    {emp.months.map((month) => (
                      <div key={`${emp.employeeId}-${month.key}`}>
                        <div
                          className="px-4 py-1.5 text-[11px] font-semibold uppercase tracking-[0.04em]"
                          style={{
                            color: LIME,
                            background: "rgba(10,10,10,0.053)",
                            borderTop: "1px solid var(--rh-divider-row)",
                          }}
                        >
                          {month.label}
                          <span
                            className="ml-2 font-normal normal-case tracking-normal"
                            style={{ color: "var(--rh-text-muted)" }}
                          >
                            · {month.items.length} semaine
                            {month.items.length > 1 ? "s" : ""}
                          </span>
                        </div>
                        {month.items.map((t) => {
                          const wLabel = weekLabel(t.isoYear, t.isoWeek);
                          const pdfHref = t.employeeId
                            ? `/api/rh/timesheets/${wLabel}/pdf?employeeId=${encodeURIComponent(t.employeeId)}`
                            : null;
                          const signedLabel = t.signedAt
                            ? new Date(t.signedAt).toLocaleDateString("fr-FR", {
                                day: "2-digit",
                                month: "short",
                                year: "numeric",
                              })
                            : null;
                          return (
                            <div
                              key={t.id}
                              className="flex flex-wrap items-center gap-3 px-4 py-2.5"
                              style={{ borderTop: "1px solid var(--rh-surface-control)" }}
                            >
                              <div className="flex-1 min-w-[140px]">
                                <div
                                  className="rh-mono text-[12.5px] font-medium"
                                  style={{ color: "var(--rh-text)" }}
                                >
                                  S{t.isoWeek} · {t.isoYear}
                                </div>
                                <div
                                  className="rh-mono text-[10px]"
                                  style={{ color: "var(--rh-text-muted)" }}
                                >
                                  {Math.round(t.totalMinutes / 60)} h
                                  {signedLabel
                                    ? ` · signée le ${signedLabel}`
                                    : ""}
                                </div>
                              </div>
                              <RhBadge bg="rgba(15,118,110,.13)" fg="#0F766E">
                                Signée
                              </RhBadge>
                              {pdfHref ? (
                                <RhButton
                                  variant="secondary"
                                  onClick={() =>
                                    window.open(pdfHref, "_blank", "noopener")
                                  }
                                >
                                  PDF signé
                                </RhButton>
                              ) : null}
                              <RhButton
                                variant="danger"
                                disabled={busy}
                                onClick={() =>
                                  void onCancelSignedTimesheet(
                                    t.id,
                                    emp.name,
                                    `S${t.isoWeek} · ${t.isoYear}`
                                  )
                                }
                              >
                                Annuler → à refaire
                              </RhButton>
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                ))
              )}
            </>
          )}
        </RhCard>
      ) : null}
    </div>
  );
}
