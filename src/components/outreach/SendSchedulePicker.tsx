"use client";

import {
  defaultParisScheduleLocal,
  formatParisDatetimeLocalLabel,
} from "@/lib/paris-datetime";

const LICORICE = "#1A1110";
const OLD_ROSE = "#C08B8B";
const TEA_GREEN = "#C8F285";

export type SendScheduleMode = "now" | "at";

export function SendSchedulePicker({
  mode,
  scheduledAt,
  onModeChange,
  onScheduledAtChange,
  disabled,
  compact,
}: {
  mode: SendScheduleMode;
  scheduledAt: string;
  onModeChange: (mode: SendScheduleMode) => void;
  onScheduledAtChange: (value: string) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  return (
    <div className={compact ? "space-y-2" : "space-y-2"}>
      <p
        className={compact ? "text-[11px] font-semibold" : "text-xs font-medium"}
        style={{ color: LICORICE }}
      >
        Quand envoyer ?
      </p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <button
          type="button"
          disabled={disabled}
          onClick={() => onModeChange("now")}
          className="rounded-xl border-2 px-3 py-2 text-left disabled:opacity-50"
          style={{
            borderColor:
              mode === "now"
                ? TEA_GREEN
                : `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)`,
            backgroundColor:
              mode === "now"
                ? `color-mix(in srgb, ${TEA_GREEN} 25%, white)`
                : "transparent",
          }}
        >
          <span className="block text-sm font-semibold" style={{ color: LICORICE }}>
            Maintenant
          </span>
          <span className="block text-[11px] opacity-70" style={{ color: LICORICE }}>
            Les mails partent tout de suite.
          </span>
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            onModeChange("at");
            if (!scheduledAt) onScheduledAtChange(defaultParisScheduleLocal());
          }}
          className="rounded-xl border-2 px-3 py-2 text-left disabled:opacity-50"
          style={{
            borderColor:
              mode === "at"
                ? TEA_GREEN
                : `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)`,
            backgroundColor:
              mode === "at"
                ? `color-mix(in srgb, ${TEA_GREEN} 25%, white)`
                : "transparent",
          }}
        >
          <span className="block text-sm font-semibold" style={{ color: LICORICE }}>
            Programmer
          </span>
          <span className="block text-[11px] opacity-70" style={{ color: LICORICE }}>
            Tu choisis la date et l&apos;heure (heure FR).
          </span>
        </button>
      </div>
      {mode === "at" ? (
        <div>
          <label
            className="mb-1 block text-[11px] font-medium"
            style={{ color: LICORICE }}
          >
            Date et heure d&apos;envoi (heure française)
          </label>
          <input
            type="datetime-local"
            disabled={disabled}
            value={scheduledAt}
            onChange={(e) => onScheduledAtChange(e.target.value)}
            className="w-full rounded-xl border px-3 py-2 text-sm disabled:opacity-50"
            style={{
              borderColor: `color-mix(in srgb, ${OLD_ROSE} 45%, transparent)`,
              color: LICORICE,
            }}
          />
          {formatParisDatetimeLocalLabel(scheduledAt) ? (
            <p
              className="mt-2 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold"
              style={{ backgroundColor: "#EAF7D6", color: "#3F6212" }}
            >
              Part le {formatParisDatetimeLocalLabel(scheduledAt)} (heure FR)
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function scheduledAtFromPicker(
  mode: SendScheduleMode,
  scheduledAt: string
): string | null {
  if (mode !== "at") return null;
  const v = scheduledAt.trim();
  return v || null;
}
