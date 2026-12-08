import { PrismaClient } from "@prisma/client";
import { createRequire } from "module";
import { execSync } from "child_process";

const prisma = new PrismaClient();
const require = createRequire("/tmp/xlsx-parse/package.json");
const XLSX = require("xlsx");

const n = (v: unknown) => (v == null ? 0 : Number(v));
const r2 = (x: number) => Math.round(x * 100) / 100;
const isEur = (d?: string | null) => (d || "EUR").toUpperCase() === "EUR";

const CIBLE_C = 2134837.38;
const CIBLE_T = 2295225.51;

type Fac = {
  reference: string;
  montantHT: number;
  montantTTC: number;
  devise: string;
  statut: string;
  collaborationId: string | null;
  dateEmission: Date;
  dateDocument: Date;
  createdAt: Date;
};

async function main() {
  const raw = await prisma.document.findMany({
    where: { type: "FACTURE" },
    select: {
      reference: true,
      montantHT: true,
      montantTTC: true,
      devise: true,
      statut: true,
      collaborationId: true,
      dateEmission: true,
      dateDocument: true,
      createdAt: true,
    },
  });

  const all: Fac[] = raw.map((f) => ({
    reference: f.reference,
    montantHT: n(f.montantHT),
    montantTTC: n(f.montantTTC),
    devise: (f.devise || "EUR").toUpperCase(),
    statut: f.statut,
    collaborationId: f.collaborationId,
    dateEmission: f.dateEmission,
    dateDocument: f.dateDocument,
    createdAt: f.createdAt,
  }));

  // Evoliz
  const wb = XLSX.readFile("/Users/sofian/Downloads/evoliz_Facture (3).xls");
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], {
    defval: "",
  });
  type Ev = { key: string; ht: number; ttc: number; etat: string; annule: boolean; date: number | string };
  const evolizMap = new Map<string, Ev>();
  for (const r of rows as any[]) {
    const key = String(r["Facture n°"] || "").trim().toUpperCase();
    if (!key || evolizMap.has(key)) continue;
    evolizMap.set(key, {
      key,
      ht: Number(r["Total HT"]) || 0,
      ttc: Number(r["Total TTC"]) || 0,
      etat: String(r["Etat"] || ""),
      annule: String(r["Annulé"] || "").toLowerCase() === "oui",
      date: r["Date facture"],
    });
  }
  const evolizAll = [...evolizMap.values()].filter((e) => !e.annule);

  const evolizVariants: Record<string, number> = {
    evoliz_all_ht: r2(evolizAll.reduce((a, e) => a + e.ht, 0)),
    evoliz_no_brouillon_ht: r2(
      evolizAll.filter((e) => e.etat !== "Brouillon").reduce((a, e) => a + e.ht, 0)
    ),
    evoliz_rapproche_ht: r2(
      evolizAll.filter((e) => e.etat === "Rapproché").reduce((a, e) => a + e.ht, 0)
    ),
    evoliz_paye_ht: r2(
      evolizAll.filter((e) => e.etat === "Payé").reduce((a, e) => a + e.ht, 0)
    ),
    evoliz_rapproche_paye_ht: r2(
      evolizAll
        .filter((e) => e.etat === "Rapproché" || e.etat === "Payé")
        .reduce((a, e) => a + e.ht, 0)
    ),
    evoliz_rapproche_paye_paiement_ht: r2(
      evolizAll
        .filter((e) =>
          ["Rapproché", "Payé", "En paiement"].includes(e.etat)
        )
        .reduce((a, e) => a + e.ht, 0)
    ),
    evoliz_all_ttc: r2(evolizAll.reduce((a, e) => a + e.ttc, 0)),
    evoliz_no_brouillon_ttc: r2(
      evolizAll.filter((e) => e.etat !== "Brouillon").reduce((a, e) => a + e.ttc, 0)
    ),
  };

  // EXT correct from excel
  const extStats = JSON.parse(
    execSync(
      `python3 - <<'PY'
import openpyxl, json
wb=openpyxl.load_workbook("/Users/sofian/Desktop/factures-externes.xlsx", data_only=True)
rows=list(wb.active.iter_rows(values_only=True)); hdr=list(rows[0])
data=[dict(zip(hdr,r)) for r in rows[1:] if r[1] and str(r[1]).startswith("EXT-")]
def f(x):
    try: return float(x) if x not in (None,"") else None
    except: return None
plat=sum(f(d["HT plateforme"]) or 0 for d in data)
corr=sum((f(d["HT correct"]) if f(d["HT correct"]) is not None else (f(d["HT plateforme"]) or 0)) for d in data)
print(json.dumps({"plat": round(plat,2), "corr": round(corr,2)}))
PY`,
      { encoding: "utf8" }
    )
  );

  const cuts = [
    null,
    "2026-11-01",
    "2026-11-01T00:00:00+01:00",
    "2026-12-01",
    "2026-12-02",
    "2026-12-03",
    "2027-01-01",
    "2026-10-31T23:59:59.999Z",
    "2026-10-31T22:59:59.999Z", // Paris midnight Nov 1 as UTC
  ];

  const dateFields: Array<"dateEmission" | "dateDocument" | "createdAt"> = [
    "dateEmission",
    "dateDocument",
    "createdAt",
  ];

  const statutSets: Array<[string, (s: string) => boolean]> = [
    ["not_ANNULE", (s) => s !== "ANNULE"],
    ["PAYE_VALIDE", (s) => s === "PAYE" || s === "VALIDE"],
    ["PAYE", (s) => s === "PAYE"],
    ["VALIDE", (s) => s === "VALIDE"],
    ["PAYE_VALIDE_ENVOYE", (s) => ["PAYE", "VALIDE", "ENVOYE"].includes(s)],
    ["all", () => true],
  ];

  const scopes: Array<[string, (f: Fac) => boolean]> = [
    ["all", () => true],
    ["hors_EXT", (f) => !f.reference.startsWith("EXT-")],
    ["EXT_only", (f) => f.reference.startsWith("EXT-")],
    ["liees", (f) => !!f.collaborationId && !f.reference.startsWith("EXT-")],
    ["libres_non_EXT", (f) => !f.collaborationId && !f.reference.startsWith("EXT-")],
    ["libres_all", (f) => !f.collaborationId],
  ];

  type Hit = {
    target: "C" | "T";
    total: number;
    delta: number;
    desc: string;
    nb?: number;
  };
  const hitsC: Hit[] = [];
  const hitsT: Hit[] = [];

  function consider(desc: string, total: number, nb?: number) {
    const t = r2(total);
    const dC = r2(t - CIBLE_C);
    const dT = r2(t - CIBLE_T);
    if (Math.abs(dC) < 50) hitsC.push({ target: "C", total: t, delta: dC, desc, nb });
    if (Math.abs(dT) < 50) hitsT.push({ target: "T", total: t, delta: dT, desc, nb });
    // also keep near misses under 1 euro for exact hunt later logged separately
    if (Math.abs(dC) < 1)
      hitsC.push({ target: "C", total: t, delta: dC, desc: "EXACTISH " + desc, nb });
    if (Math.abs(dT) < 1)
      hitsT.push({ target: "T", total: t, delta: dT, desc: "EXACTISH " + desc, nb });
  }

  for (const [statName, statFn] of statutSets) {
    for (const [scopeName, scopeFn] of scopes) {
      for (const field of dateFields) {
        for (const cut of cuts) {
          let list = all.filter(
            (f) => f.devise === "EUR" && statFn(f.statut) && scopeFn(f)
          );
          if (cut) {
            const cutDate = new Date(cut);
            list = list.filter((f) => f[field] < cutDate);
          }
          const ht = list.reduce((a, f) => a + f.montantHT, 0);
          const ttc = list.reduce((a, f) => a + f.montantTTC, 0);
          const baseDesc = `EUR ${statName} ${scopeName} by ${field} cut=${cut || "none"}`;
          consider(`${baseDesc} HT`, ht, list.length);
          consider(`${baseDesc} TTC`, ttc, list.length);

          // + evoliz variants only if hors_EXT or liees-ish
          if (scopeName === "hors_EXT" || scopeName === "liees") {
            for (const [evName, evHt] of Object.entries(evolizVariants)) {
              consider(`${baseDesc} HT + ${evName}`, ht + evHt, list.length);
              if (evName.includes("ttc")) {
                consider(`${baseDesc} HT + ${evName}`, ht + evHt, list.length);
              }
            }
            // hors EXT + EXT correct / plat
            consider(
              `${baseDesc} HT + EXT_plat`,
              ht + extStats.plat,
              list.length
            );
            consider(
              `${baseDesc} HT + EXT_corr`,
              ht + extStats.corr,
              list.length
            );
          }
        }
      }
    }
  }

  // Also: all currencies HT
  for (const [statName, statFn] of statutSets) {
    const list = all.filter((f) => statFn(f.statut));
    consider(`ALLCUR ${statName} HT`, list.reduce((a, f) => a + f.montantHT, 0), list.length);
    consider(
      `ALLCUR ${statName} hors_EXT HT`,
      list
        .filter((f) => !f.reference.startsWith("EXT-"))
        .reduce((a, f) => a + f.montantHT, 0),
      list.filter((f) => !f.reference.startsWith("EXT-")).length
    );
  }

  // Dedup hits by desc
  const uniq = (arr: Hit[]) => {
    const m = new Map<string, Hit>();
    for (const h of arr) {
      const prev = m.get(h.desc);
      if (!prev || Math.abs(h.delta) < Math.abs(prev.delta)) m.set(h.desc, h);
    }
    return [...m.values()].sort((a, b) => Math.abs(a.delta) - Math.abs(b.delta));
  };

  // Broader near misses top 20 for each
  const nearC: Hit[] = [];
  const nearT: Hit[] = [];
  // Re-scan a focused set for reporting closest regardless
  // We'll compute a compact closest list manually from key candidates

  const keyCandidates: Array<{ desc: string; total: number; nb?: number }> = [];
  function addCand(desc: string, total: number, nb?: number) {
    keyCandidates.push({ desc, total: r2(total), nb });
  }

  // Focused recomputation for nearest reporting
  for (const cut of [null, "2026-11-01", "2026-12-01", "2026-12-03", "2027-01-01"]) {
    for (const field of dateFields) {
      for (const [statName, statFn] of statutSets) {
        let list = all.filter((f) => f.devise === "EUR" && statFn(f.statut));
        if (cut) list = list.filter((f) => f[field] < new Date(cut));
        const hors = list.filter((f) => !f.reference.startsWith("EXT-"));
        const ext = list.filter((f) => f.reference.startsWith("EXT-"));
        addCand(`EUR ${statName} ALL by ${field} <${cut||"∞"} HT`, list.reduce((a,f)=>a+f.montantHT,0), list.length);
        addCand(`EUR ${statName} horsEXT by ${field} <${cut||"∞"} HT`, hors.reduce((a,f)=>a+f.montantHT,0), hors.length);
        addCand(`EUR ${statName} horsEXT by ${field} <${cut||"∞"} HT + evoliz_no_brouillon`, hors.reduce((a,f)=>a+f.montantHT,0)+evolizVariants.evoliz_no_brouillon_ht, hors.length);
        addCand(`EUR ${statName} horsEXT by ${field} <${cut||"∞"} HT + evoliz_all`, hors.reduce((a,f)=>a+f.montantHT,0)+evolizVariants.evoliz_all_ht, hors.length);
        addCand(`EUR ${statName} horsEXT by ${field} <${cut||"∞"} HT + evoliz_rapproche_paye`, hors.reduce((a,f)=>a+f.montantHT,0)+evolizVariants.evoliz_rapproche_paye_ht, hors.length);
        addCand(`EUR ${statName} horsEXT by ${field} <${cut||"∞"} HT + EXT_plat`, hors.reduce((a,f)=>a+f.montantHT,0)+extStats.plat, hors.length);
        addCand(`EUR ${statName} horsEXT by ${field} <${cut||"∞"} HT + EXT_corr`, hors.reduce((a,f)=>a+f.montantHT,0)+extStats.corr, hors.length);
        addCand(`EUR ${statName} ALL by ${field} <${cut||"∞"} TTC`, list.reduce((a,f)=>a+f.montantTTC,0), list.length);
      }
    }
  }

  const closestC = keyCandidates
    .map((c) => ({ ...c, delta: r2(c.total - CIBLE_C) }))
    .sort((a, b) => Math.abs(a.delta) - Math.abs(b.delta))
    .slice(0, 15);
  const closestT = keyCandidates
    .map((c) => ({ ...c, delta: r2(c.total - CIBLE_T) }))
    .sort((a, b) => Math.abs(a.delta) - Math.abs(b.delta))
    .slice(0, 15);

  // If exact miss by small amount, try removing single invoices from best candidate
  async function refine(target: number, best: { desc: string; total: number }) {
    // parse best horsEXT PAYE_VALIDE emission <2026-11-01 + evoliz
    // Brute: take hors EXT paye/valide emission < nov1, try exclude one facture or one evoliz
    const cut = new Date("2026-11-01");
    const hors = all.filter(
      (f) =>
        f.devise === "EUR" &&
        (f.statut === "PAYE" || f.statut === "VALIDE") &&
        !f.reference.startsWith("EXT-") &&
        f.dateEmission < cut
    );
    const base = hors.reduce((a, f) => a + f.montantHT, 0);
    const refinements: any[] = [];

    for (const [evName, evHt] of Object.entries(evolizVariants)) {
      const total0 = r2(base + evHt);
      const delta0 = r2(total0 - target);
      if (Math.abs(delta0) < 20000) {
        // try remove one platform invoice
        for (const f of hors) {
          const t = r2(total0 - f.montantHT);
          if (Math.abs(t - target) < 0.02) {
            refinements.push({
              how: `remove platform ${f.reference} (${f.montantHT}) from ${evName}`,
              total: t,
            });
          }
        }
        // try remove one evoliz invoice (only for matching variant rebuild)
        if (evName.includes("no_brouillon") || evName === "evoliz_all_ht") {
          const pool = evolizAll.filter((e) =>
            evName.includes("no_brouillon") ? e.etat !== "Brouillon" : true
          );
          for (const e of pool) {
            const t = r2(total0 - e.ht);
            if (Math.abs(t - target) < 0.02) {
              refinements.push({
                how: `remove evoliz ${e.key} ht=${e.ht} etat=${e.etat} from ${evName}`,
                total: t,
              });
            }
          }
          // try add one missing?
        }
        // try add one from after cut
        const after = all.filter(
          (f) =>
            f.devise === "EUR" &&
            (f.statut === "PAYE" || f.statut === "VALIDE") &&
            !f.reference.startsWith("EXT-") &&
            f.dateEmission >= cut
        );
        for (const f of after) {
          const t = r2(total0 + f.montantHT);
          if (Math.abs(t - target) < 0.02) {
            refinements.push({
              how: `ADD platform ${f.reference} (${f.montantHT}) to base+${evName}`,
              total: t,
            });
          }
        }
      }
    }

    // Also refine for target T: all not annule to 31/10
    const allTo31 = all.filter(
      (f) => f.devise === "EUR" && f.statut !== "ANNULE" && f.dateEmission < cut
    );
    const t0 = r2(allTo31.reduce((a, f) => a + f.montantHT, 0));
    if (Math.abs(t0 - target) < 50000) {
      const after = all.filter(
        (f) =>
          f.devise === "EUR" &&
          f.statut !== "ANNULE" &&
          f.dateEmission >= cut
      );
      for (const f of after) {
        const t = r2(t0 + f.montantHT);
        if (Math.abs(t - target) < 0.02) {
          refinements.push({
            how: `all<=31/10 + ADD ${f.reference} ${f.montantHT} ${f.statut} ${f.dateEmission.toISOString().slice(0,10)}`,
            total: t,
          });
        }
      }
      // remove one
      for (const f of allTo31) {
        const t = r2(t0 - f.montantHT);
        if (Math.abs(t - target) < 0.02) {
          refinements.push({
            how: `all<=31/10 - REMOVE ${f.reference} ${f.montantHT}`,
            total: t,
          });
        }
      }
      // add two?
      // difference
      const need = r2(target - t0);
      refinements.push({ how: `all<=31/10 base=${t0}, need +${need}`, total: t0 });
      const matchesNeed = after.filter((f) => Math.abs(f.montantHT - need) < 0.02);
      for (const f of matchesNeed) {
        refinements.push({
          how: `NEED MATCH ADD ${f.reference} ${f.montantHT}`,
          total: r2(t0 + f.montantHT),
        });
      }
      // any invoice anywhere with that HT
      const any = all.filter(
        (f) => f.devise === "EUR" && Math.abs(f.montantHT - need) < 0.02
      );
      refinements.push({
        how: `invoices with HT≈need ${need}`,
        total: need,
        list: any.map((f) => `${f.reference} ${f.statut} ${f.dateEmission.toISOString().slice(0,10)} ${f.montantHT}`),
      });
    }

    return refinements.slice(0, 30);
  }

  const refineC = await refine(CIBLE_C, closestC[0]);
  const refineT = await refine(CIBLE_T, closestT[0]);

  // Exact difference hunt for T: 2295225.51 - 2287561.51 = 7664
  const needT = r2(CIBLE_T - 2287561.51);
  const needC = r2(CIBLE_C - 2134380.66);

  console.log(
    JSON.stringify(
      {
        evolizVariants,
        extStats,
        exactHitsC: uniq(hitsC).slice(0, 20),
        exactHitsT: uniq(hitsT).slice(0, 20),
        closestC,
        closestT,
        needToHitT_from_all_31_10: needT,
        needToHitC_from_horsExtPV_31_10_plus_evolizNoBrouillon: needC,
        refineC,
        refineT,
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
