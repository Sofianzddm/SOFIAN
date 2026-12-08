import { createRequire } from "module";
import { PrismaClient } from "@prisma/client";
import { fileURLToPath } from "url";

const require = createRequire(fileURLToPath(import.meta.url));
const XLSX = require("/tmp/xlsx-parse/node_modules/xlsx");
const prisma = new PrismaClient();

const CUTOFF = new Date("2026-10-31T23:59:59.999Z");

const n = (v: unknown) => (v == null || v === "" ? 0 : Number(v));
const r2 = (x: number) => Math.round(x * 100) / 100;
const norm = (s: string | null | undefined) =>
  String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

function parseKey(raw: unknown) {
  const m = String(raw || "")
    .toUpperCase()
    .replace(/\s+/g, "")
    .match(/F-?(20\d{2})[-/]?(\d{1,4})/);
  return m ? `F-${m[1]}-${parseInt(m[2], 10)}` : null;
}

function extractKeys(text: string) {
  const s = String(text || "");
  const keys = new Set<string>();
  const groupRe =
    /F-(20\d{2})-(\d{1,4})((?:\s*\/\s*(?:F-(?:20\d{2})-)?(\d{1,4}))+)/gi;
  let m: RegExpExecArray | null;
  while ((m = groupRe.exec(s))) {
    const year = m[1];
    keys.add(`F-${year}-${parseInt(m[2], 10)}`);
    for (const num of [...m[3].matchAll(/(\d{1,4})/g)].map((x) =>
      parseInt(x[1], 10)
    )) {
      keys.add(`F-${year}-${num}`);
    }
  }
  const singleRe = /\bF-?(20\d{2})[-_/ ]?(\d{1,4})\b/gi;
  while ((m = singleRe.exec(s))) {
    keys.add(`F-${m[1]}-${parseInt(m[2], 10)}`);
  }
  return [...keys];
}

function tokens(s: string) {
  return new Set(
    norm(s)
      .split(" ")
      .filter(
        (t) =>
          t.length >= 4 &&
          ![
            "campagne",
            "influence",
            "facture",
            "externe",
            "janvier",
            "fevrier",
            "mars",
            "avril",
            "collab",
          ].includes(t)
      )
  );
}

function overlap(a: string, b: string) {
  const A = tokens(a);
  const B = tokens(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return inter / Math.min(A.size, B.size);
}

function clientClose(a?: string | null, b?: string | null) {
  const c1 = norm(a);
  const c2 = norm(b);
  if (!c1 || !c2) return false;
  return (
    c1.includes(c2) ||
    c2.includes(c1) ||
    c1.split(" ")[0] === c2.split(" ")[0]
  );
}

function excelDate(v: unknown): Date | null {
  if (v == null || v === "") return null;
  if (typeof v === "number") {
    const d = XLSX.SSF.parse_date_code(v);
    if (!d) return null;
    return new Date(Date.UTC(d.y, d.m - 1, d.d));
  }
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
}

function docDate(d: {
  dateEmission?: Date | null;
  dateDocument?: Date | null;
  createdAt?: Date | null;
}) {
  return d.dateEmission || d.dateDocument || d.createdAt || null;
}

async function main() {
  const wb = XLSX.readFile(
    "/Users/sofian/Downloads/evoliz_Facture (3).xls"
  );
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], {
    defval: null,
  }) as Record<string, unknown>[];

  const evoliz = new Map<
    string,
    {
      key: string;
      client: string | null;
      ht: number;
      ttc: number;
      objet: string;
      date: Date | null;
    }
  >();
  for (const r of rows) {
    const key = parseKey(r["Facture n°"]);
    if (!key || evoliz.has(key)) continue;
    if (String(r["Annulé"] || "").toLowerCase() === "oui") continue;
    const date = excelDate(r["Date facture"]);
    if (date && date > CUTOFF) continue;
    evoliz.set(key, {
      key,
      client: (r["Client"] as string) || null,
      ht: n(r["Total HT"]),
      ttc: n(r["Total TTC"]),
      objet: String(r["Objet"] || ""),
      date,
    });
  }
  const evolizList = [...evoliz.values()];

  const docs = await prisma.document.findMany({
    where: { type: "FACTURE", statut: { not: "ANNULE" } },
    select: {
      id: true,
      reference: true,
      titre: true,
      notes: true,
      montantHT: true,
      devise: true,
      clientNom: true,
      lignes: true,
      dateEmission: true,
      dateDocument: true,
      createdAt: true,
    },
  });

  const eurAll = docs.filter((d) => (d.devise || "EUR").toUpperCase() === "EUR");
  const eur = eurAll.filter((d) => {
    const dt = docDate(d);
    return dt && dt <= CUTOFF;
  });

  const base = r2(eur.reduce((a, d) => a + n(d.montantHT), 0));
  const baseAll = r2(eurAll.reduce((a, d) => a + n(d.montantHT), 0));
  const ext = eur.filter((d) => d.reference.startsWith("EXT-"));
  const nonExt = eur.filter((d) => !d.reference.startsWith("EXT-"));

  type Pair = {
    keys: string[];
    extId: string;
    extRef: string;
    platHt: number;
    evolizHt: number;
    delta: number;
    mode: string;
  };
  const pairs: Pair[] = [];
  const usedExt = new Set<string>();
  const matchedEvoliz = new Set<string>();

  for (const d of ext) {
    const blob = [
      d.titre,
      d.notes,
      Array.isArray(d.lignes)
        ? (d.lignes as any[]).map((l) => l?.description || "").join(" ")
        : "",
    ].join(" ");
    const keys = extractKeys(blob).filter((k) => evoliz.has(k));
    if (!keys.length) continue;
    const sumHt = r2(keys.reduce((a, k) => a + (evoliz.get(k)?.ht || 0), 0));
    const platHt = r2(n(d.montantHT));
    pairs.push({
      keys,
      extId: d.id,
      extRef: d.reference,
      platHt,
      evolizHt: sumHt,
      delta: r2(sumHt - platHt),
      mode: "citation",
    });
    usedExt.add(d.id);
    keys.forEach((k) => matchedEvoliz.add(k));
  }

  for (const e of evolizList) {
    if (matchedEvoliz.has(e.key)) continue;
    const candsHt = ext.filter(
      (d) =>
        !usedExt.has(d.id) &&
        Math.abs(n(d.montantHT) - e.ht) < 0.05 &&
        clientClose(d.clientNom, e.client)
    );
    const candsTtc = ext.filter(
      (d) =>
        !usedExt.has(d.id) &&
        Math.abs(n(d.montantHT) - e.ttc) < 0.05 &&
        clientClose(d.clientNom, e.client)
    );
    const pick = candsHt[0] || candsTtc[0];
    if (!pick) continue;
    pairs.push({
      keys: [e.key],
      extId: pick.id,
      extRef: pick.reference,
      platHt: r2(n(pick.montantHT)),
      evolizHt: e.ht,
      delta: r2(e.ht - n(pick.montantHT)),
      mode: candsHt[0] ? "ht+client" : "ttc_as_ht",
    });
    usedExt.add(pick.id);
    matchedEvoliz.add(e.key);
  }

  const vraiDoublons: Array<{
    evoliz: string;
    evolizHt: number;
    ext: string;
    f: string;
    fHt: number;
  }> = [];
  const fToRemove = new Set<string>();

  for (const e of evolizList) {
    if (!matchedEvoliz.has(e.key)) continue;
    const scored = nonExt
      .map((d) => {
        const ht = n(d.montantHT);
        const amountOk =
          Math.abs(ht - e.ht) < 0.05 || Math.abs(ht - e.ttc) < 0.05;
        if (!amountOk) return null;
        const ov = overlap(
          `${d.titre} ${d.clientNom}`,
          `${e.objet} ${e.client}`
        );
        if (ov < 0.34) return null;
        return { d, ov };
      })
      .filter(Boolean) as Array<{ d: (typeof nonExt)[0]; ov: number }>;
    scored.sort((a, b) => b.ov - a.ov);
    if (scored.length) {
      const best = scored[0].d;
      if (!fToRemove.has(best.id)) {
        fToRemove.add(best.id);
        vraiDoublons.push({
          evoliz: e.key,
          evolizHt: e.ht,
          ext: pairs.find((p) => p.keys.includes(e.key))?.extRef || "?",
          f: best.reference,
          fHt: r2(n(best.montantHT)),
        });
      }
    }
  }

  const correction = r2(pairs.reduce((a, p) => a + p.delta, 0));
  const removedF = r2(
    [...fToRemove].reduce((a, id) => {
      const d = eur.find((x) => x.id === id)!;
      return a + n(d.montantHT);
    }, 0)
  );

  const caFusionSansDoublon = r2(base + correction - removedF);

  const absentes = evolizList.filter((e) => !matchedEvoliz.has(e.key));
  const absentesNettes = absentes.filter((e) => {
    return !nonExt.some((d) => {
      if (fToRemove.has(d.id)) return false;
      const ht = n(d.montantHT);
      const amountOk =
        Math.abs(ht - e.ht) < 0.05 || Math.abs(ht - e.ttc) < 0.05;
      if (!amountOk) return false;
      return (
        overlap(`${d.titre} ${d.clientNom}`, `${e.objet} ${e.client}`) >= 0.34
      );
    });
  });
  const htAbsentes = r2(absentesNettes.reduce((a, e) => a + e.ht, 0));
  const caComplet = r2(caFusionSansDoublon + htAbsentes);

  const collabs = await prisma.collaboration.findMany({
    where: {
      statut: { notIn: ["PERDU", "NEGO"] },
      createdAt: { lte: CUTOFF },
    },
    select: { montantBrut: true },
  });
  const caCollab = r2(collabs.reduce((a, c) => a + n(c.montantBrut), 0));

  const apresOct = eurAll.filter((d) => {
    const dt = docDate(d);
    return dt && dt > CUTOFF;
  });

  console.log(
    JSON.stringify(
      {
        cutoff: "2026-10-31",
        caCollabAu3110: caCollab,
        factures: {
          horsAnnuleEUR_au3110: base,
          horsAnnuleEUR_totalAujourdhui: baseAll,
          apres3110: {
            nb: apresOct.length,
            ht: r2(apresOct.reduce((a, d) => a + n(d.montantHT), 0)),
          },
        },
        evolizAu3110: {
          nb: evolizList.length,
          ht: r2(evolizList.reduce((a, e) => a + e.ht, 0)),
        },
        fusion: {
          correctionEXT: correction,
          nbEXTCorriges: pairs.length,
          doublonsRetires: { nb: vraiDoublons.length, ht: removedF },
          caFusionSansDoublon,
          evolizAbsentesNettes: {
            nb: absentesNettes.length,
            ht: htAbsentes,
          },
          caCompletSansDoublon: caComplet,
        },
        vsCollab: {
          fusion: r2(caFusionSansDoublon - caCollab),
          complet: r2(caComplet - caCollab),
        },
      },
      null,
      2
    )
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
