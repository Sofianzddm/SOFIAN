import { parisWallClockToUtc } from "@/lib/email-send-pacing";

/**
 * Valeur pour un input `datetime-local` correspondant à l'heure MURALE de Paris
 * de `date` (indépendamment du fuseau du navigateur). Format « YYYY-MM-DDTHH:mm ».
 */
export function toParisDatetimeLocal(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Paris",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const m: Record<string, string> = {};
  for (const p of parts) if (p.type !== "literal") m[p.type] = p.value;
  const hour = m.hour === "24" ? "00" : m.hour;
  return `${m.year}-${m.month}-${m.day}T${hour}:${m.minute}`;
}

/** Affiche un datetime-local Paris (« 2026-10-27T17:00 ») en libellé FR lisible. */
export function formatParisDatetimeLocalLabel(value: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec((value || "").trim());
  if (!m) return null;
  const months = [
    "janvier",
    "février",
    "mars",
    "avril",
    "mai",
    "juin",
    "juillet",
    "août",
    "septembre",
    "octobre",
    "novembre",
    "décembre",
  ];
  const day = Number(m[3]);
  const monthLabel = months[Number(m[2]) - 1] || m[2];
  return `${day} ${monthLabel} à ${m[4]}:${m[5]}`;
}

/** Affiche un instant UTC en heure de Paris. */
export function formatParisInstantLabel(date: Date): string {
  return date.toLocaleString("fr-FR", {
    timeZone: "Europe/Paris",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Parse une valeur de champ `datetime-local` (« 2026-07-02T14:30 »), interprétée
 * comme une heure MURALE de Paris, et renvoie l'instant UTC correspondant.
 */
export function parseParisDateTimeLocalToUtc(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec((value || "").trim());
  if (!m) return null;
  const date = parisWallClockToUtc(
    Number(m[1]),
    Number(m[2]),
    Number(m[3]),
    Number(m[4]),
    Number(m[5])
  );
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Défaut du picker : prochaine heure pile, au moins ~15 min dans le futur
 * (heure FR). Évite qu'à 14:59 le défaut « 15:00 » soit traité comme un envoi
 * immédiat (seuil 45 s).
 */
export function defaultParisScheduleLocal(from = new Date()): string {
  const minAheadMs = 15 * 60 * 1000;
  const candidate = new Date(from.getTime() + 60 * 60 * 1000);
  candidate.setMinutes(0, 0, 0);
  if (candidate.getTime() < from.getTime() + minAheadMs) {
    candidate.setHours(candidate.getHours() + 1);
  }
  return toParisDatetimeLocal(candidate);
}

/**
 * Lit `scheduledAt` depuis un body JSON : datetime-local Paris ou ISO.
 * `null` = envoi immédiat.
 */
export function parseScheduledAtInput(raw: unknown): Date | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s) &&
    !/[zZ]|[+-]\d{2}:\d{2}$/.test(s)
  ) {
    return parseParisDateTimeLocalToUtc(s);
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function scheduledAtInPastError(at: Date, now = new Date()): string | null {
  if (at.getTime() < now.getTime() - 60_000) {
    return "L'heure d'envoi doit être dans le futur (heure française).";
  }
  return null;
}

/** True si l'échéance est assez loin pour ne PAS envoyer tout de suite. */
export function isDeferredSchedule(at: Date | null, now = new Date()): boolean {
  return Boolean(at && at.getTime() > now.getTime() + 45_000);
}

export function formatSendCountdownLabel(
  remainingSec: number,
  scheduledAtMs: number
): string {
  if (remainingSec <= 90) return `Envoi auto dans ${remainingSec}s`;
  return `Programmé le ${formatParisInstantLabel(new Date(scheduledAtMs))} (heure FR)`;
}
