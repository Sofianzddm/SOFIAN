export {
  CP,
  RTT,
  RECUP,
  TT,
  HOL,
  LIME,
  SICK,
  SCHOOL,
  AUTHORIZED,
  UNPAID,
  OFF,
  RH_STATUS,
  RH_CHROME,
} from "@/components/rh/palette";

import {
  AUTHORIZED,
  CP,
  HOL,
  LIME,
  RECUP,
  RTT,
  SCHOOL,
  TT,
} from "@/components/rh/palette";

export type CalDay = {
  n: string;
  bg: string;
  fg: string;
  fw: string;
  ring: string;
};

export type MonthGrid = {
  title: string;
  dows: string[];
  days: CalDay[];
};

export function buildMonth(
  year: number,
  month: number,
  title: string,
  marks: Record<number, string>
): MonthGrid {
  const first = new Date(year, month, 1);
  const shift = (first.getDay() + 6) % 7;
  const total = new Date(year, month + 1, 0).getDate();
  const days: CalDay[] = [];
  for (let i = 0; i < shift; i++) {
    days.push({ n: "", bg: "transparent", fg: "transparent", fw: "400", ring: "none" });
  }
  for (let d = 1; d <= total; d++) {
    const dow = (shift + d - 1) % 7;
    let bg = "#FFFFFF";
    let fg = "#1C1C1C";
    let fw = "400";
    let ring = "inset 0 0 0 1px #E8E8E5";
    if (dow > 4) {
      bg = "#F0F0EE";
      fg = "#6B6B66";
      ring = "none";
    }
    const m = marks[d];
    if (m === "sel" || m === "rtt") {
      bg = RTT;
      fg = "#FFFFFF";
      fw = "700";
      ring = "none";
    } else if (m === "recup") {
      bg = RECUP;
      fg = "#FFFFFF";
      fw = "700";
      ring = "none";
    } else if (m === "school") {
      bg = SCHOOL;
      fg = "#FFFFFF";
      fw = "700";
      ring = "none";
    } else if (m === "authorized") {
      bg = AUTHORIZED;
      fg = "#FFFFFF";
      fw = "700";
      ring = "none";
    } else if (m === "tt") {
      bg = "rgba(29,78,216,.12)";
      fg = TT;
      fw = "500";
      ring = "none";
    } else if (m === "hol") {
      // SS / maladie soft
      bg = "rgba(220,38,38,.12)";
      fg = "#DC2626";
      fw = "700";
      ring = "none";
    } else if (m === "ferie") {
      bg = "rgba(219,39,119,.12)";
      fg = HOL;
      fw = "700";
      ring = "none";
    } else if (m === "soft") {
      bg = "rgba(15,118,110,.12)";
      fg = CP;
      fw = "500";
      ring = "none";
    } else if (m === "pending") {
      bg = "rgba(10,10,10,.06)";
      fg = LIME;
      fw = "700";
      ring = "inset 0 0 0 1.5px #0A0A0A";
    } else if (m === "blocked") {
      bg = "#F0F0EE";
      fg = "#6B6B66";
      fw = "400";
      ring = "inset 0 0 0 1px #D9D9D4";
    } else if (m === "todaytt") {
      bg = "rgba(29,78,216,.12)";
      fg = TT;
      fw = "700";
      ring = `inset 0 0 0 1.4px ${LIME}`;
    } else if (m === "today") {
      bg = "#FFFFFF";
      fg = LIME;
      fw = "700";
      ring = `inset 0 0 0 1.4px ${LIME}`;
    }
    days.push({ n: String(d), bg, fg, fw, ring });
  }
  while (days.length % 7 !== 0) {
    days.push({ n: "", bg: "transparent", fg: "transparent", fw: "400", ring: "none" });
  }
  return { title, dows: ["L", "M", "M", "J", "V", "S", "D"], days };
}

export const PEOPLE = [
  { n: "Sofian Ayad-Zeddam", i: "SA", c: "#52524C", r: "Fondateur", d: "Direction générale", ds: "DIRECTION", m: "EMP-0001", bal: "39,5", st: "OK", seen: "il y a 2 min" },
  { n: "Ambre Claude", i: "AC", c: "#C2410C", r: "Account Manager", d: "Business Development", ds: "BUSINESS DEV", m: "EMP-0018", bal: "12,0", st: "OK", seen: "il y a 1 h" },
  { n: "Manon Jullien", i: "MJ", c: "#0F766E", r: "Partnerships & Casting Manager", d: "Business Development", ds: "BUSINESS DEV", m: "EMP-0021", bal: "8,5", st: "OK", seen: "il y a 3 h" },
  { n: "Leyna Khaled", i: "LK", c: "#4338CA", r: "Account Manager", d: "Business Development", ds: "BUSINESS DEV", m: "EMP-0042", bal: "18,0", st: "TÉLÉ", seen: "il y a 12 min" },
  { n: "Inès Lettinger", i: "IL", c: "#A16207", r: "Account Manager", d: "Business Development", ds: "BUSINESS DEV", m: "EMP-0030", bal: "4,5", st: "ABSENT", seen: "il y a 3 j" },
  { n: "Janha Messaoudi", i: "JM", c: "#C2410C", r: "Social Media Manager", d: "Social Media", ds: "SOCIAL MEDIA", m: "EMP-0027", bal: "16,0", st: "ABSENT", seen: "il y a 3 j" },
  { n: "Daphnée Bessal", i: "DB", c: "#7C3AED", r: "Talent Manager / Cheffe de projet", d: "Talent Management", ds: "TALENT MGMT", m: "EMP-0009", bal: "21,5", st: "TÉLÉ", seen: "il y a 5 min" },
  { n: "Joey Farrugia", i: "JF", c: "#0F766E", r: "Business Developer", d: "Business Development", ds: "BIZ DEV", m: "EMP-0012", bal: "14,0", st: "OK", seen: "il y a 25 min" },
  { n: "Anna Jaume", i: "AJ", c: "#0284C7", r: "Talent Manager / Cheffe de projet", d: "Talent Management", ds: "TALENT MGMT", m: "EMP-0015", bal: "9,0", st: "OK", seen: "il y a 2 h" },
  { n: "Coralie Loutre", i: "CL", c: "#DB2777", r: "Talent Manager et Cheffe de projet", d: "Talent Management", ds: "TALENT MGMT", m: "EMP-0011", bal: "11,5", st: "OK", seen: "il y a 40 min" },
  { n: "Alice Marinaro", i: "AM", c: "#7C3AED", r: "Talent Manager", d: "Talent Management", ds: "TALENT MGMT", m: "EMP-0024", bal: "16,5", st: "OK", seen: "il y a 1 h" },
  { n: "Cinssia Soudani", i: "CS", c: "#A16207", r: "Talent Manager", d: "Talent Management", ds: "TALENT MGMT", m: "EMP-0019", bal: "3,0", st: "OK", seen: "il y a 4 h" },
  { n: "Manon Teboul", i: "MT", c: "#0F766E", r: "Talent Manager", d: "Talent Management", ds: "TALENT MGMT", m: "EMP-0007", bal: "7,5", st: "ABSENT", seen: "il y a 3 j" },
  { n: "Maud Arekonamand", i: "MA", c: "#15803D", r: "Assistante de direction", d: "Direction générale", ds: "DIRECTION", m: "EMP-0004", bal: "22,0", st: "OK", seen: "il y a 8 min" },
] as const;
