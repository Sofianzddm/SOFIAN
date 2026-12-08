import { PrismaClient } from "@prisma/client";
import { createRequire } from "module";
import { execSync } from "child_process";

const prisma = new PrismaClient();
const require = createRequire("/tmp/xlsx-parse/package.json");
const XLSX = require("xlsx");

const n = (v: unknown) => (v == null ? 0 : Number(v));
const r2 = (x: number) => Math.round(x * 100) / 100;
const isEur = (d?: string | null) => (d || "EUR").toUpperCase() === "EUR";

async function main() {
  const factures = await prisma.document.findMany({
    where: { type: "FACTURE", statut: { not: "ANNULE" } },
    select: {
      reference: true,
      montantHT: true,
      montantTTC: true,
      devise: true,
      collaborationId: true,
    },
  });

  const eur = factures.filter((f) => isEur(f.devise));
  const ext = eur.filter((f) => f.reference.startsWith("EXT-"));
  const horsExt = eur.filter((f) => !f.reference.startsWith("EXT-"));
  const sumHT = (arr: typeof factures) =>
    r2(arr.reduce((a, f) => a + n(f.montantHT), 0));
  const sumTTC = (arr: typeof factures) =>
    r2(arr.reduce((a, f) => a + n(f.montantTTC), 0));

  const cibleComptable = 2134837.38;
  const cibleToi = 2295225.51;
  const ecart = r2(cibleToi - cibleComptable);

  const horsExtHt = sumHT(horsExt);
  const extHt = sumHT(ext);

  const wb = XLSX.readFile("/Users/sofian/Downloads/evoliz_Facture (3).xls");
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], {
    defval: "",
  });
  const evoliz = new Map<string, { ht: number; ttc: number; etat: string }>();
  for (const r of rows as any[]) {
    const key = String(r["Facture n°"] || "")
      .trim()
      .toUpperCase();
    if (!key || evoliz.has(key)) continue;
    if (String(r["Annulé"] || "").toLowerCase() === "oui") continue;
    evoliz.set(key, {
      ht: Number(r["Total HT"]) || 0,
      ttc: Number(r["Total TTC"]) || 0,
      etat: String(r["Etat"] || ""),
    });
  }
  const evolizList = [...evoliz.values()];
  const evolizHt = r2(evolizList.reduce((a, e) => a + e.ht, 0));
  const evolizRapproHt = r2(
    evolizList.filter((e) => e.etat === "Rapproché").reduce((a, e) => a + e.ht, 0)
  );
  const evolizPayeRapproHt = r2(
    evolizList
      .filter((e) => e.etat === "Payé" || e.etat === "Rapproché")
      .reduce((a, e) => a + e.ht, 0)
  );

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
print(json.dumps({"plat": round(plat,2), "corr": round(corr,2), "ecart": round(plat-corr,2)}))
PY`,
      { encoding: "utf8" }
    )
  );

  const scenarios: Record<string, number> = {
    "toutes HT EUR": sumHT(eur),
    "toutes TTC EUR": sumTTC(eur),
    "hors EXT HT": horsExtHt,
    "hors EXT TTC": sumTTC(horsExt),
    "EXT HT brut": extHt,
    "hors EXT + Evoliz HT": r2(horsExtHt + evolizHt),
    "hors EXT + Evoliz Rapproché+Payé": r2(horsExtHt + evolizPayeRapproHt),
    "hors EXT + Evoliz Rapproché": r2(horsExtHt + evolizRapproHt),
    "hors EXT + EXT brut": r2(horsExtHt + extHt),
    "hors EXT + EXT correct": r2(horsExtHt + extStats.corr),
  };

  const closest = (target: number) =>
    Object.entries(scenarios)
      .map(([k, v]) => ({ k, v, delta: r2(v - target) }))
      .sort((a, b) => Math.abs(a.delta) - Math.abs(b.delta))
      .slice(0, 6);

  console.log(
    JSON.stringify(
      {
        cibles: { comptable: cibleComptable, toi: cibleToi, ecart },
        briques: {
          horsExtHt,
          horsExtTtc: sumTTC(horsExt),
          extHt,
          extCorrect: extStats.corr,
          extInflation: extStats.ecart,
          evolizHt,
          evolizRapproHt,
          evolizPayeRapproHt,
          nbHorsExt: horsExt.length,
          nbExt: ext.length,
        },
        closestComptable: closest(cibleComptable),
        closestToi: closest(cibleToi),
        lecture: {
          "comptable ≈ hors EXT plateforme + Evoliz HT": {
            calcul: r2(horsExtHt + evolizHt),
            vsComptable: r2(horsExtHt + evolizHt - cibleComptable),
          },
          "toi ≈ hors EXT + EXT bruts (TTC souvent en HT)": {
            calcul: r2(horsExtHt + extHt),
            vsToi: r2(horsExtHt + extHt - cibleToi),
          },
          "écart ≈ EXT brut − Evoliz HT": r2(extHt - evolizHt),
          "dont inflation TTC-as-HT EXT": extStats.ecart,
          "dont Evoliz absentes / hors fichier / overlap": r2(
            extHt - evolizHt - extStats.ecart
          ),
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
