import { createRequire } from "module";
import { PrismaClient } from "@prisma/client";

const require = createRequire(import.meta.url);
const XLSX = require("/tmp/xlsx-parse/node_modules/xlsx");

const prisma = new PrismaClient();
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

type Evoliz = {
  key: string;
  client: string | null;
  ht: number;
  ttc: number;
  objet: string;
  matched?: boolean;
};

async function main() {
  const wb = XLSX.readFile(
    "/Users/sofian/Downloads/evoliz_Facture (3).xls"
  );
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], {
    defval: null,
  }) as Record<string, unknown>[];

  const evoliz = new Map<string, Evoliz>();
  for (const r of rows) {
    const key = parseKey(r["Facture n°"]);
    if (!key || evoliz.has(key)) continue;
    if (String(r["Annulé"] || "").toLowerCase() === "oui") continue;
    evoliz.set(key, {
      key,
      client: (r["Client"] as string) || null,
      ht: n(r["Total HT"]),
      ttc: n(r["Total TTC"]),
      objet: String(r["Objet"] || ""),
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
    },
  });

  const eurDocs = docs.filter(
    (d) => (d.devise || "EUR").toUpperCase() === "EUR"
  );
  const baseHt = r2(eurDocs.reduce((a, d) => a + n(d.montantHT), 0));
  const ext = eurDocs.filter((d) => d.reference.startsWith("EXT-"));

  const usedExt = new Set<string>();
  const pairs: Array<{
    keys: string[];
    extRef: string;
    platHt: number;
    evolizHt: number;
    evolizTtc: number;
    delta: number;
    mode: string;
    client: string | null;
  }> = [];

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
    const sumTtc = r2(keys.reduce((a, k) => a + (evoliz.get(k)?.ttc || 0), 0));
    const platHt = r2(n(d.montantHT));
    let mode = "citation_ecart";
    if (Math.abs(platHt - sumHt) < 0.05) mode = "citation_HT_ok";
    else if (Math.abs(platHt - sumTtc) < 0.05) mode = "citation_TTC_comme_HT";
    pairs.push({
      keys,
      extRef: d.reference,
      platHt,
      evolizHt: sumHt,
      evolizTtc: sumTtc,
      delta: r2(sumHt - platHt),
      mode,
      client: d.clientNom,
    });
    usedExt.add(d.reference);
    for (const k of keys) {
      const e = evoliz.get(k);
      if (e) e.matched = true;
    }
  }

  for (const e of evolizList) {
    if (e.matched) continue;
    let cands = ext.filter(
      (d) =>
        !usedExt.has(d.reference) && Math.abs(n(d.montantHT) - e.ht) < 0.05
    );
    let soft = cands.filter((d) => {
      const c1 = norm(d.clientNom);
      const c2 = norm(e.client);
      return (
        !c1 ||
        !c2 ||
        c1.includes(c2) ||
        c2.includes(c1) ||
        c1.split(" ")[0] === c2.split(" ")[0]
      );
    });
    if (cands.length === 1 || soft.length === 1) {
      const pick = soft[0] || cands[0];
      pairs.push({
        keys: [e.key],
        extRef: pick.reference,
        platHt: r2(n(pick.montantHT)),
        evolizHt: e.ht,
        evolizTtc: e.ttc,
        delta: r2(e.ht - n(pick.montantHT)),
        mode: "match_HT",
        client: pick.clientNom,
      });
      usedExt.add(pick.reference);
      e.matched = true;
      continue;
    }

    cands = ext.filter(
      (d) =>
        !usedExt.has(d.reference) && Math.abs(n(d.montantHT) - e.ttc) < 0.05
    );
    soft = cands.filter((d) => {
      const c1 = norm(d.clientNom);
      const c2 = norm(e.client);
      return (
        !c1 ||
        !c2 ||
        c1.includes(c2) ||
        c2.includes(c1) ||
        c1.split(" ")[0] === c2.split(" ")[0]
      );
    });
    if (soft.length >= 1 || cands.length === 1) {
      const pick = soft[0] || cands[0];
      pairs.push({
        keys: [e.key],
        extRef: pick.reference,
        platHt: r2(n(pick.montantHT)),
        evolizHt: e.ht,
        evolizTtc: e.ttc,
        delta: r2(e.ht - n(pick.montantHT)),
        mode: "match_TTC_comme_HT",
        client: pick.clientNom,
      });
      usedExt.add(pick.reference);
      e.matched = true;
    }
  }

  const correction = r2(pairs.reduce((a, p) => a + p.delta, 0));
  const caFusionPresent = r2(baseHt + correction);

  const absentes = evolizList.filter((e) => !e.matched);
  const htAbsentes = r2(absentes.reduce((a, e) => a + e.ht, 0));
  const caFusionTout = r2(caFusionPresent + htAbsentes);

  const collabs = await prisma.collaboration.findMany({
    where: { statut: { notIn: ["PERDU", "NEGO"] } },
    select: { montantBrut: true },
  });
  const caCollab = r2(collabs.reduce((a, c) => a + n(c.montantBrut), 0));

  const byMode: Record<
    string,
    { nb: number; platHt: number; evolizHt: number; delta: number }
  > = {};
  for (const p of pairs) {
    if (!byMode[p.mode])
      byMode[p.mode] = { nb: 0, platHt: 0, evolizHt: 0, delta: 0 };
    byMode[p.mode].nb++;
    byMode[p.mode].platHt = r2(byMode[p.mode].platHt + p.platHt);
    byMode[p.mode].evolizHt = r2(byMode[p.mode].evolizHt + p.evolizHt);
    byMode[p.mode].delta = r2(byMode[p.mode].delta + p.delta);
  }

  console.log(
    JSON.stringify(
      {
        caCollab,
        facturesHorsAnnuleEUR: baseHt,
        evolizFichierHt: r2(evolizList.reduce((a, e) => a + e.ht, 0)),
        evolizNb: evolizList.length,
        fusionDejaPresents: {
          nbEXTCorriges: pairs.length,
          htPlatAvant: r2(pairs.reduce((a, p) => a + p.platHt, 0)),
          htEvolizApres: r2(pairs.reduce((a, p) => a + p.evolizHt, 0)),
          correction,
          caFacturesApresFusion: caFusionPresent,
        },
        siAjouteAbsentes: {
          nb: absentes.length,
          ht: htAbsentes,
          caComplet: caFusionTout,
        },
        byMode,
        vsCollab: {
          fusionPresents: r2(caFusionPresent - caCollab),
          fusionComplet: r2(caFusionTout - caCollab),
        },
        topCorrections: pairs
          .filter((p) => p.delta !== 0)
          .sort((a, b) => a.delta - b.delta)
          .slice(0, 12)
          .map((p) => ({
            ext: p.extRef,
            keys: p.keys.join(","),
            mode: p.mode,
            avant: p.platHt,
            apres: p.evolizHt,
            delta: p.delta,
          })),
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
