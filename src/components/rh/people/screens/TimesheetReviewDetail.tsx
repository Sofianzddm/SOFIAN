"use client";

import { useMemo, useState } from "react";
import { LIME } from "@/components/rh/people/people-utils";

function isWeekendDate(date: string): boolean {
  const dow = new Date(date + "T12:00:00").getDay();
  return dow === 0 || dow === 6;
}

function weekdayLongFr(date: string): string {
  return new Date(date + "T12:00:00").toLocaleDateString("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "short",
  });
}

function weekdayShortFr(date: string): string {
  return new Date(date + "T12:00:00").toLocaleDateString("fr-FR", {
    weekday: "short",
  });
}

function dayNum(date: string): string {
  return new Date(date + "T12:00:00").toLocaleDateString("fr-FR", {
    day: "2-digit",
  });
}

type DayRow = Record<string, unknown>;

function asSlots(d: DayRow): Array<{ from?: string; to?: string }> {
  return Array.isArray(d.slots)
    ? (d.slots as Array<{ from?: string; to?: string }>)
    : [];
}

function dayWorked(d: DayRow): boolean {
  return (
    Number(d.totalMinutes || 0) > 0 ||
    asSlots(d).some((s) => s.from && s.to)
  );
}

function absenceCaption(d: DayRow): string {
  if (d.absenceKind === "FULL") {
    return `${d.absenceLabel || "Absence"} · journée`;
  }
  if (d.absenceKind === "HALF_AM") {
    return `${d.absenceLabel || "Absence"} · matin`;
  }
  if (d.absenceKind === "HALF_PM") {
    return `${d.absenceLabel || "Absence"} · après-midi`;
  }
  if (d.absenceKind === "MINUTES") {
    return `${d.absenceLabel || "Absence"} · horaire`;
  }
  return "";
}

function Metric({
  label,
  value,
  accent,
  dim,
}: {
  label: string;
  value: string;
  accent?: boolean;
  dim?: boolean;
}) {
  return (
    <div
      className="flex flex-col gap-0.5 min-w-0"
      style={{ opacity: dim ? 0.45 : 1 }}
    >
      <span
        className="text-[10px] uppercase tracking-[0.06em] font-medium"
        style={{ color: "var(--rh-text-muted)" }}
      >
        {label}
      </span>
      <span
        className="rh-mono text-[15px] font-semibold tabular-nums truncate"
        style={{ color: accent ? LIME : "var(--rh-text)" }}
      >
        {value}
      </span>
    </div>
  );
}

/** Détail lisible d’une feuille (totaux + semaine) pour validation RH / manager. */
export function TimesheetReviewDetail({
  detail,
  comment,
}: {
  detail: Record<string, unknown>;
  comment?: string | null;
}) {
  const days = useMemo(() => {
    const raw = Array.isArray(detail.days) ? (detail.days as DayRow[]) : [];
    return [...raw].sort((a, b) =>
      String(a.date || "").localeCompare(String(b.date || ""))
    );
  }, [detail.days]);

  const hasWeekendException = days.some((d) => d.exception);
  const maxDayMin = Math.max(
    1,
    ...days.map((d) => Number(d.totalMinutes || 0))
  );

  const ot25 = String(detail.ot25Label || "0 h");
  const ot50 = String(detail.ot50Label || "0 h");
  const hasOt25 = ot25 !== "0 h" && ot25 !== "0 h 00";
  const hasOt50 = ot50 !== "0 h" && ot50 !== "0 h 00";

  const [openDate, setOpenDate] = useState<string | null>(() => {
    const first = days.find(
      (d) =>
        dayWorked(d) ||
        d.exception ||
        d.note ||
        d.absenceKind ||
        isWeekendDate(String(d.date || ""))
    );
    return first ? String(first.date) : days[0] ? String(days[0].date) : null;
  });

  const openDay = days.find((d) => String(d.date) === openDate) || null;

  return (
    <div
      className="flex flex-col gap-4 text-[13px]"
      style={{ color: "var(--rh-text-body)" }}
    >
      {comment ? (
        <p
          className="m-0 rounded-[10px] px-3 py-2.5 text-[12.5px] leading-[1.45]"
          style={{
            background: "rgba(242,194,78,.08)",
            border: "1px solid rgba(242,194,78,.22)",
            color: "var(--rh-text-body)",
          }}
        >
          <span style={{ color: "#A16207" }}>Commentaire · </span>
          {comment}
        </p>
      ) : null}

      {/* KPIs */}
      <div
        className="grid gap-4 rounded-[14px] px-4 py-3.5"
        style={{
          gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))",
          background: "var(--rh-surface-inset)",
          border: "1px solid var(--rh-border-subtle)",
        }}
      >
        <Metric
          label="Semaine"
          value={String(detail.week || "—")}
        />
        <Metric
          label="Travaillé"
          value={String(detail.totalLabel || "—")}
          accent
        />
        <Metric label="HS 25 %" value={ot25} dim={!hasOt25} />
        <Metric label="HS 50 %" value={ot50} dim={!hasOt50} />
      </div>

      {hasWeekendException ? (
        <div
          className="rounded-[10px] px-3 py-2 text-[12px]"
          style={{
            color: "#C2410C",
            background: "rgba(194,65,12,.1)",
            border: "1px solid rgba(194,65,12,.25)",
          }}
        >
          Week-end / férié en exception → crédit récup à la validation.
        </div>
      ) : null}

      {typeof detail.overtimeNote === "string" &&
      detail.overtimeNote.trim() ? (
        <p className="m-0 text-[12.5px] leading-[1.4]">
          <span style={{ color: "#A16207" }}>Note HS · </span>
          {detail.overtimeNote.trim()}
        </p>
      ) : null}

      {/* Semaine visuelle */}
      {days.length > 0 ? (
        <div className="flex flex-col gap-3">
          <div
            className="text-[10px] uppercase tracking-[0.06em] font-medium"
            style={{ color: "var(--rh-text-muted)" }}
          >
            Semaine · clic pour le détail
          </div>
          <div
            className="grid gap-2"
            style={{
              gridTemplateColumns: `repeat(${Math.min(days.length, 7)}, minmax(0, 1fr))`,
            }}
          >
            {days.map((d) => {
              const date = String(d.date || "");
              const weekend = isWeekendDate(date);
              const mins = Number(d.totalMinutes || 0);
              const worked = dayWorked(d);
              const selected = openDate === date;
              const barH = Math.max(
                worked ? 8 : 2,
                Math.round((mins / maxDayMin) * 44)
              );
              const alert = Boolean(d.exception && worked) || Boolean(d.note);
              return (
                <button
                  key={date}
                  type="button"
                  onClick={() => setOpenDate(date)}
                  className="flex flex-col items-stretch gap-1.5 rounded-[12px] px-2 py-2.5 border-0 cursor-pointer text-left transition-[background,outline] duration-150"
                  style={{
                    background: selected
                      ? "var(--rh-surface-selected)"
                      : weekend
                        ? "var(--rh-surface-control)"
                        : "var(--rh-surface-inset)",
                    outline: selected
                      ? "2px solid var(--rh-accent)"
                      : "1px solid var(--rh-border-subtle)",
                  }}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span
                      className="text-[10px] font-semibold uppercase"
                      style={{
                        color: weekend
                          ? worked
                            ? "#C2410C"
                            : "var(--rh-text-dim)"
                          : "var(--rh-text-muted)",
                      }}
                    >
                      {weekdayShortFr(date)}
                    </span>
                    {alert ? (
                      <span
                        className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                        style={{ background: "#C2410C" }}
                        title="Exception / justif."
                      />
                    ) : null}
                  </div>
                  <span
                    className="rh-mono text-[13px] font-semibold"
                    style={{ color: "var(--rh-text)" }}
                  >
                    {dayNum(date)}
                  </span>
                  <div
                    className="mt-auto flex flex-col justify-end"
                    style={{ height: 48 }}
                  >
                    <div
                      className="w-full rounded-[4px]"
                      style={{
                        height: barH,
                        background: !worked
                          ? "transparent"
                          : weekend
                            ? "rgba(194,65,12,.55)"
                            : LIME,
                        opacity: worked ? 1 : 0,
                      }}
                    />
                  </div>
                  <span
                    className="rh-mono text-[10px] tabular-nums"
                    style={{
                      color: worked ? LIME : "var(--rh-text-dim)",
                    }}
                  >
                    {String(d.totalLabel || "—")}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Détail du jour sélectionné */}
      {openDay ? (
        <DayDetailPanel day={openDay} />
      ) : null}
    </div>
  );
}

function DayDetailPanel({ day }: { day: DayRow }) {
  const date = String(day.date || "");
  const weekend = isWeekendDate(date);
  const worked = dayWorked(day);
  const slots = asSlots(day);
  const slotsLabel =
    day.absenceKind === "FULL"
      ? ""
      : slots
          .filter((s) => s.from && s.to)
          .map((s) => `${s.from} → ${s.to}`)
          .join("  ·  ");
  const absence = absenceCaption(day);

  return (
    <div
      className="rounded-[14px] px-4 py-3.5"
      style={{
        background: weekend && worked
          ? "rgba(194,65,12,.07)"
          : "var(--rh-surface-inset)",
        border:
          weekend && worked
            ? "1px solid rgba(194,65,12,.3)"
            : "1px solid var(--rh-border-subtle)",
      }}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <div
            className="text-[14px] font-semibold capitalize"
            style={{ color: "var(--rh-text)" }}
          >
            {weekdayLongFr(date)}
            {day.exception ? (
              <span
                className="ml-2 text-[11px] font-medium normal-case"
                style={{ color: "#C2410C" }}
              >
                exception
              </span>
            ) : null}
          </div>
          {weekend ? (
            <div
              className="mt-0.5 text-[11.5px] font-medium"
              style={{
                color: worked ? "#C2410C" : "var(--rh-text-muted)",
              }}
            >
              {worked
                ? "Week-end travaillé · récup à la validation"
                : "Week-end · non travaillé"}
            </div>
          ) : null}
        </div>
        <span
          className="rh-mono text-[16px] font-semibold tabular-nums"
          style={{ color: LIME }}
        >
          {String(day.totalLabel || "0 h 00")}
        </span>
      </div>

      <div className="mt-3 flex flex-col gap-2 text-[12.5px]">
        {absence ? (
          <div style={{ color: "#DC2626" }}>{absence}</div>
        ) : null}
        {slotsLabel ? (
          <div className="rh-mono" style={{ color: "var(--rh-text)" }}>
            {slotsLabel}
          </div>
        ) : !worked && !absence ? (
          <div style={{ color: "var(--rh-text-muted)" }}>Aucun créneau</div>
        ) : null}
        {day.breakFrom && day.breakTo ? (
          <div className="rh-mono" style={{ color: "#C2410C" }}>
            Pause {String(day.breakFrom)} → {String(day.breakTo)}
            {day.breakMinutes ? ` · ${Number(day.breakMinutes)} min` : ""}
          </div>
        ) : day.breakMinutes ? (
          <div className="rh-mono" style={{ color: "#C2410C" }}>
            Pause {Number(day.breakMinutes)} min
          </div>
        ) : null}
        {day.note ? (
          <p
            className="m-0 mt-1 text-[12.5px] leading-[1.45]"
            style={{ color: "var(--rh-text-body)" }}
          >
            <span style={{ color: "#A16207" }}>Justificatif · </span>
            {String(day.note)}
          </p>
        ) : null}
      </div>
    </div>
  );
}
