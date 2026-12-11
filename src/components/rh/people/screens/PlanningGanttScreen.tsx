"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  RhAvatar,
  RhBadge,
  RhButton,
  RhCard,
  RhCardHead,
  RhPageHero,
} from "@/components/rh/ui/primitives";
import { isFrenchHoliday } from "@/lib/rh/holidays";
import {
  ABSENCE_KINDS,
  CP,
  KIND_LABEL,
  KIND_SHORT,
  LIME,
  RTT,
  SICK,
  TT,
  isoDate,
  type PlanningData,
  type PlanningEmp,
} from "@/components/rh/people/people-utils";
import {
  HOL,
  RECUP,
  RH_STATUS,
  UNPAID,
  kindFg,
} from "@/components/rh/palette";

type Props = {
  onOpenFiche: (employeeId: string) => void;
};

type TeamScope = "all" | "tm" | "bd";

function matchesTeamScope(
  department: string | null | undefined,
  scope: TeamScope
): boolean {
  if (scope === "all") return true;
  const d = String(department || "").toLowerCase();
  if (scope === "tm") return d.includes("talent");
  if (scope === "bd") {
    return (
      d.includes("business") ||
      d.includes("casting") ||
      d.includes("sales") ||
      d.includes("partenariat")
    );
  }
  return true;
}

function monthLabelFr(year: number, monthIndex: number) {
  const label = new Date(year, monthIndex, 1).toLocaleDateString("fr-FR", {
    month: "long",
    year: "numeric",
  });
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function shiftMonth(year: number, monthIndex: number, delta: number) {
  const d = new Date(year, monthIndex + delta, 1);
  return { y: d.getFullYear(), m: d.getMonth() };
}

function daysInMonth(year: number, monthIndex: number): string[] {
  const last = new Date(year, monthIndex + 1, 0).getDate();
  return Array.from({ length: last }, (_, i) =>
    isoDate(new Date(year, monthIndex, i + 1))
  );
}

export function PlanningGanttScreen({ onOpenFiche }: Props) {
  const today = useMemo(() => new Date(), []);
  const [cursor, setCursor] = useState(() => ({
    y: today.getFullYear(),
    m: today.getMonth(),
  }));
  const [planning, setPlanning] = useState<PlanningData | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [ganttQuery, setGanttQuery] = useState("");
  const [ganttDept, setGanttDept] = useState<string>("all");
  const [teamScope, setTeamScope] = useState<TeamScope>("all");
  const [ganttFocus, setGanttFocus] = useState<"all" | "absence" | "presence">(
    "all"
  );

  const isCurrentMonth =
    cursor.y === today.getFullYear() && cursor.m === today.getMonth();

  const range = useMemo(() => {
    const from = isoDate(new Date(cursor.y, cursor.m, 1));
    const to = isoDate(new Date(cursor.y, cursor.m + 1, 0));
    return { from, to };
  }, [cursor.y, cursor.m]);

  // Mois complet — on scrolle ensuite pour mettre aujourd’hui à gauche.
  const ganttDays = useMemo(
    () => daysInMonth(cursor.y, cursor.m),
    [cursor.y, cursor.m]
  );

  const scrollRefs = useRef<Array<HTMLDivElement | null>>([]);
  const todayIso = isoDate(today);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    void (async () => {
      try {
        const res = await fetch(
          `/api/rh/planning?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`
        );
        if (!res.ok) throw new Error("Planning indisponible");
        const data = (await res.json()) as PlanningData;
        if (!cancelled) setPlanning(data);
      } catch (e) {
        if (!cancelled) {
          setPlanning(null);
          setLoadError(
            e instanceof Error ? e.message : "Erreur chargement planning"
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [range.from, range.to]);

  const planningDepts = useMemo(() => {
    const set = new Set<string>();
    for (const e of planning?.employees || []) {
      if (e.department) set.add(e.department);
    }
    return [...set].sort((a, b) => a.localeCompare(b, "fr"));
  }, [planning]);

  const byDept = useMemo(() => {
    const q = ganttQuery.trim().toLowerCase();
    const map = new Map<string, PlanningEmp[]>();
    for (const e of planning?.employees || []) {
      if (!matchesTeamScope(e.department, teamScope)) continue;
      if (ganttDept !== "all" && e.department !== ganttDept) continue;
      if (
        q &&
        !e.name.toLowerCase().includes(q) &&
        !e.department.toLowerCase().includes(q) &&
        !e.matricule.toLowerCase().includes(q)
      ) {
        continue;
      }
      let events = e.events;
      if (ganttFocus === "absence") {
        events = e.events.filter((ev) => ABSENCE_KINDS.has(ev.kind));
      } else if (ganttFocus === "presence") {
        events = e.events.filter((ev) =>
          ["OFFICE", "TT", "TRAVEL", "SITE"].includes(ev.kind)
        );
      }
      const list = map.get(e.department) || [];
      list.push({ ...e, events });
      map.set(e.department, list);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0], "fr"));
  }, [planning, ganttDept, teamScope, ganttQuery, ganttFocus]);

  const ganttPeopleCount = useMemo(
    () => byDept.reduce((s, [, rows]) => s + rows.length, 0),
    [byDept]
  );

  // Mois en cours : scrolle pour coller aujourd’hui juste après la colonne
  // nom sticky (jours avant accessibles en slide à gauche).
  useEffect(() => {
    if (!isCurrentMonth || loading || !byDept.length) return;
    if (!ganttDays.includes(todayIso)) return;
    scrollRefs.current = scrollRefs.current.slice(0, byDept.length);

    function scrollToToday() {
      for (const scroller of scrollRefs.current) {
        if (!scroller) continue;
        const todayEl = scroller.querySelector(
          `[data-gantt-day="${todayIso}"]`
        ) as HTMLElement | null;
        if (!todayEl) continue;
        const styles = getComputedStyle(scroller);
        const nameWidth =
          parseFloat(styles.getPropertyValue("--rh-gantt-name")) || 148;
        const padLeft = parseFloat(styles.paddingLeft) || 0;
        const scrollerRect = scroller.getBoundingClientRect();
        const todayRect = todayEl.getBoundingClientRect();
        // Aligne le bord gauche du jour sur le bord droit de la colonne sticky
        const next =
          scroller.scrollLeft +
          (todayRect.left - scrollerRect.left - padLeft - nameWidth);
        scroller.scrollLeft = Math.max(0, Math.round(next));
      }
    }

    let id2 = 0;
    const id1 = window.requestAnimationFrame(() => {
      scrollToToday();
      id2 = window.requestAnimationFrame(scrollToToday);
    });
    // Layout tardif (fonts / cartes) : 3e passage
    const t = window.setTimeout(scrollToToday, 80);
    return () => {
      window.cancelAnimationFrame(id1);
      window.cancelAnimationFrame(id2);
      window.clearTimeout(t);
    };
  }, [
    isCurrentMonth,
    loading,
    byDept.length,
    todayIso,
    cursor.y,
    cursor.m,
    ganttDays,
  ]);

  return (
    <div className="rh-screen">
      <RhPageHero
        eyebrow="PLANNING"
        title="Gantt équipe"
        subtitle="Vue calendaire mois par mois — absences et présence, filtre par pôle ou personne."
      />

      <RhCard className="rh-gantt-filters">
        <div className="flex flex-col gap-3 p-3 sm:p-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <input
              className="rh-input flex-1"
              placeholder="Rechercher un nom, pôle, matricule…"
              value={ganttQuery}
              onChange={(e) => setGanttQuery(e.target.value)}
              aria-label="Filtrer le planning"
            />
            <div className="flex items-center gap-2 shrink-0">
              <RhButton
                variant="secondary"
                onClick={() =>
                  setCursor((c) => shiftMonth(c.y, c.m, -1))
                }
                aria-label="Mois précédent"
              >
                ‹
              </RhButton>
              <span
                className="rh-mono text-[12.5px] font-semibold whitespace-nowrap px-1 min-w-[140px] text-center"
                style={{ color: "var(--rh-text)" }}
              >
                {monthLabelFr(cursor.y, cursor.m)}
              </span>
              <RhButton
                variant="secondary"
                onClick={() =>
                  setCursor((c) => shiftMonth(c.y, c.m, 1))
                }
                aria-label="Mois suivant"
              >
                ›
              </RhButton>
              {!isCurrentMonth ? (
                <RhButton
                  variant="secondary"
                  onClick={() =>
                    setCursor({
                      y: today.getFullYear(),
                      m: today.getMonth(),
                    })
                  }
                >
                  Ce mois
                </RhButton>
              ) : null}
            </div>
          </div>

          <div
            className="text-[12px]"
            style={{ color: "var(--rh-text-muted)" }}
          >
            {ganttDays[0]
              ? `${ganttDays[0].slice(8)}/${ganttDays[0].slice(5, 7)}`
              : "—"}{" "}
            →{" "}
            {ganttDays[ganttDays.length - 1]
              ? `${ganttDays[ganttDays.length - 1]!.slice(8)}/${ganttDays[ganttDays.length - 1]!.slice(5, 7)}`
              : "—"}{" "}
            · {ganttDays.length} jour{ganttDays.length > 1 ? "s" : ""}
            {isCurrentMonth ? " · slide pour voir avant / après aujourd’hui" : ""}
            {loading ? " · chargement…" : ""}
            {loadError ? ` · ${loadError}` : ""}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ["all", "Tout"],
                ["absence", "Absences"],
                ["presence", "Présence"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className="rh-gantt-chip"
                data-active={ganttFocus === id ? "1" : "0"}
                onClick={() => setGanttFocus(id)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ["all", "Toute l'équipe"],
                ["tm", "TM"],
                ["bd", "BD"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className="rh-gantt-chip"
                data-active={teamScope === id ? "1" : "0"}
                onClick={() => {
                  setTeamScope(id);
                  setGanttDept("all");
                }}
              >
                {label}
              </button>
            ))}
            <span className="rh-gantt-chip-sep" />
            <button
              type="button"
              className="rh-gantt-chip"
              data-active={ganttDept === "all" ? "1" : "0"}
              onClick={() => setGanttDept("all")}
            >
              Tous les pôles
            </button>
            {planningDepts
              .filter((d) => matchesTeamScope(d, teamScope))
              .map((d) => (
                <button
                  key={d}
                  type="button"
                  className="rh-gantt-chip"
                  data-active={ganttDept === d ? "1" : "0"}
                  onClick={() => setGanttDept(d)}
                >
                  {d}
                </button>
              ))}
          </div>

          <div
            className="flex flex-wrap items-center justify-between gap-2 text-[12px]"
            style={{ color: "var(--rh-text-muted)" }}
          >
            <span>
              {ganttPeopleCount} collab.
              {ganttDept !== "all" || ganttQuery || ganttFocus !== "all"
                ? " (filtrés)"
                : ""}
            </span>
            {(ganttDept !== "all" ||
              ganttQuery ||
              ganttFocus !== "all" ||
              !isCurrentMonth) && (
              <button
                type="button"
                className="border-0 bg-transparent cursor-pointer text-[12px] underline"
                style={{ color: LIME }}
                onClick={() => {
                  setGanttDept("all");
                  setGanttQuery("");
                  setGanttFocus("all");
                  setTeamScope("all");
                  setCursor({
                    y: today.getFullYear(),
                    m: today.getMonth(),
                  });
                }}
              >
                Réinitialiser
              </button>
            )}
          </div>

          <div className="rh-gantt-legend">
            {(
              [
                ["CP", "Congés payés", CP],
                ["RTT", "RTT", RTT],
                ["Réc", "Récup", RECUP],
                ["CNP", "Sans solde", UNPAID],
                ["Mal", "Maladie", SICK],
                ["TT", "Télétravail", TT],
                ["Bur", "Bureau", RH_STATUS.office],
                ["Dép", "Déplacement", RH_STATUS.travel],
                ["Fér", "Férié", HOL],
              ] as const
            ).map(([code, label, color]) => (
              <span key={code} className="rh-gantt-legend-item">
                <b
                  className="rh-gantt-legend-code"
                  style={{
                    background: color,
                    color: kindFg(code === "Bur" ? "OFFICE" : code),
                    borderColor: color,
                  }}
                >
                  {code}
                </b>
                {label}
              </span>
            ))}
          </div>
        </div>
      </RhCard>

      {loading && !planning ? (
        <RhCard>
          <div className="p-6 text-[13px]" style={{ color: "var(--rh-text-muted)" }}>
            Chargement du mois…
          </div>
        </RhCard>
      ) : byDept.length === 0 ? (
        <RhCard>
          <div className="p-6 text-[13px]" style={{ color: "var(--rh-text-muted)" }}>
            {loadError
              ? loadError
              : "Aucun collaborateur pour ces filtres."}
          </div>
        </RhCard>
      ) : (
        byDept.map(([dept, rows], deptIdx) => (
          <RhCard key={dept} className="rh-gantt-card">
            <RhCardHead
              title={dept}
              badge={
                <RhBadge bg="var(--rh-chip)" fg="var(--rh-text-muted)">
                  {rows.length}
                </RhBadge>
              }
            />
            <div
              ref={(el) => {
                scrollRefs.current[deptIdx] = el;
              }}
              className="rh-gantt-scroll rh-gantt-scroll--zoomed"
              style={
                {
                  ["--rh-gantt-cell"]: "44px",
                  ["--rh-gantt-name"]: "148px",
                } as CSSProperties
              }
            >
              <div
                className="rh-gantt-grid"
                style={{
                  // Largeur fixe (pas de 1fr) : le mois déborde → scroll
                  // possible, et aujourd’hui peut être collé à gauche.
                  gridTemplateColumns: `var(--rh-gantt-name) repeat(${ganttDays.length}, var(--rh-gantt-cell))`,
                }}
              >
                <div className="rh-gantt-corner" />
                {ganttDays.map((d) => {
                  const dt = new Date(d + "T12:00:00");
                  const weekend = dt.getDay() % 6 === 0;
                  const mon = dt.getDay() === 1;
                  const isToday = d === todayIso;
                  return (
                    <div
                      key={d}
                      className="rh-gantt-dayhead"
                      data-gantt-day={d}
                      data-weekend={weekend ? "1" : "0"}
                      data-mon={mon ? "1" : "0"}
                      title={d}
                      style={
                        isToday
                          ? { boxShadow: `inset 0 -2px 0 ${LIME}` }
                          : undefined
                      }
                    >
                      <span className="rh-gantt-dow">
                        {dt
                          .toLocaleDateString("fr-FR", { weekday: "narrow" })
                          .toUpperCase()}
                      </span>
                      <span className="rh-mono">{d.slice(8)}</span>
                    </div>
                  );
                })}
                {rows.map((r) => (
                  <div key={r.id} className="contents">
                    <button
                      type="button"
                      className="rh-gantt-name"
                      onClick={() => onOpenFiche(r.id)}
                    >
                      <RhAvatar
                        initials={r.initials}
                        color={r.color}
                        size={22}
                      />
                      <span className="truncate">{r.name.split(" ")[0]}</span>
                    </button>
                    {ganttDays.map((d) => {
                      const ev = r.events.find((e) => e.date === d);
                      const weekend =
                        new Date(d + "T12:00:00").getDay() % 6 === 0;
                      const ferie = isFrenchHoliday(d);
                      const pending =
                        ev?.status === "PENDING" || ev?.status === "PAUSED";
                      const code = ev
                        ? pending
                          ? "…"
                          : KIND_SHORT[ev.kind] || ev.kind.slice(0, 3)
                        : ferie
                          ? "Fér"
                          : "";
                      return (
                        <div
                          key={d}
                          className="rh-gantt-cell"
                          data-kind={
                            ev?.kind || (ferie ? "HOLIDAY" : weekend ? "WE" : "")
                          }
                          data-status={
                            pending ? ev?.status || "PENDING" : undefined
                          }
                          data-empty={!code ? "1" : "0"}
                          title={
                            ev
                              ? `${r.name} · ${KIND_LABEL[ev.kind] || ev.kind}${
                                  pending ? " · en attente" : ""
                                } · ${d}`
                              : ferie
                                ? `Férié · ${d}`
                                : d
                          }
                          style={{
                            opacity: ev?.halfDay && !pending ? 0.65 : 1,
                          }}
                        >
                          {code}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          </RhCard>
        ))
      )}
    </div>
  );
}
