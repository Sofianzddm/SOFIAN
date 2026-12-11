/**
 * Palette RH unique — chrome N&B + statuts pédagogiques distincts.
 * Une teinte = un sens. Pas de collision volontaire (sauf alias UI success/danger).
 */

export const RH_CHROME = {
  bg: "#F7F7F5",
  panel: "#FFFFFF",
  inset: "#F0F0EE",
  surface: "#FFFFFF",
  control: "#F0F0EE",
  hover: "#EBEBE8",
  selected: "#E4E4E1",
  chip: "#E6E6E3",
  border: "#D9D9D4",
  borderSubtle: "#E8E8E5",
  borderControl: "#CFCFCA",
  borderStrong: "#A3A39C",
  borderStronger: "#6B6B66",
  text: "#0A0A0A",
  body: "#1C1C1C",
  secondary: "#3F3F3A",
  muted: "#52524C",
  /** Lisible AA sur fond clair (≥ 4.5) */
  dim: "#5C5C56",
  faint: "#6B6B66",
  accent: "#0A0A0A",
  accentHover: "#2A2A2A",
  accentFg: "#FFFFFF",
} as const;

/**
 * Statuts — espacés sur la roue des teintes pour lecture rapide
 * (calendrier, gantt, légendes).
 */
export const RH_STATUS = {
  /** Congés payés — teal */
  cp: "#0F766E",
  /** RTT — ambre */
  rtt: "#B45309",
  /** Récupération — brun brûlé (≠ RTT, ≠ maladie) */
  recup: "#7C2D12",
  /** Maladie / SS — rouge */
  sick: "#DC2626",
  /** Sans solde — pierre foncée */
  unpaid: "#57534E",
  /** Bureau — pierre claire (texte sombre) */
  office: "#D6D3D1",
  officeFg: "#0A0A0A",
  /** École — violet */
  school: "#7C3AED",
  /** Autres absences — olive */
  authorized: "#3F6212",
  /** Télétravail — bleu */
  tt: "#1D4ED8",
  ttSoft: "#3B82F6",
  /** Déplacement — cyan */
  travel: "#0E7490",
  /** Site — ardoise */
  site: "#334155",
  /** Férié — magenta (≠ école) */
  holiday: "#DB2777",
  holidaySoft: "#FCE7F3",
  holidayFg: "#9D174D",
  /** En attente — noir + trait pointillé (signal système) */
  pending: "#0A0A0A",
  success: "#0F766E",
  warning: "#B45309",
  orange: "#C2410C",
  danger: "#DC2626",
  dangerSoft: "#EF4444",
} as const;

/** Alias historiques (imports existants). */
export const CP = RH_STATUS.cp;
export const RTT = RH_STATUS.rtt;
export const RECUP = RH_STATUS.recup;
export const TT = RH_STATUS.tt;
export const HOL = RH_STATUS.holiday;
export const SICK = RH_STATUS.sick;
export const SCHOOL = RH_STATUS.school;
export const AUTHORIZED = RH_STATUS.authorized;
export const UNPAID = RH_STATUS.unpaid;
export const LIME = RH_CHROME.accent;
export const OFF = RH_CHROME.chip;

export const KIND_COLOR: Record<string, string> = {
  CP,
  RTT,
  RECUP,
  SS: SICK,
  UNPAID,
  SCHOOL,
  AUTHORIZED,
  TT,
  OFFICE: RH_STATUS.office,
  TRAVEL: RH_STATUS.travel,
  SITE: RH_STATUS.site,
  HOLIDAY: HOL,
  PENDING: RH_STATUS.pending,
};

/** Texte sur pastille (bureau = sombre, le reste = blanc). */
export function kindFg(kind: string): string {
  return kind === "OFFICE" || kind === "office" ? RH_STATUS.officeFg : "#FFFFFF";
}

export const LEAVE_LEGEND = [
  { label: "CP", color: CP },
  { label: "RTT", color: RTT },
  { label: "Récup", color: RECUP },
  { label: "Télétravail", color: TT },
  { label: "Maladie", color: SICK },
  { label: "En attente", color: RH_STATUS.pending },
  { label: "École", color: SCHOOL },
  { label: "Autres", color: AUTHORIZED },
  { label: "Férié", color: HOL },
] as const;
