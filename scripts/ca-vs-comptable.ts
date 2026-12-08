import { createRequire } from "module";
import { PrismaClient } from "@prisma/client";
import { fileURLToPath } from "url";

const require = createRequire(fileURLToPath(import.meta.url));
const XLSX = require("/tmp/xlsx-parse/node_modules/xlsx");
const prisma = new PrismaClient();

const CUTOFF = new Date("2026-10-31T23:59:59.999Z");
const TARGET = 2_134_000;
const n = (v: unknown) => (v == null || v === "" ? 0 : Number(v));
const r2 = (x: number) => Math.round(x * 100) / 100;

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

function parseKey(raw: unknown) {
  const m = String(raw || "")
    .toUpperCase()
    .replace(/\s+/g, "")
    .match(/F-?(20\d{2})[-/]?(\d{1,4})/);
  return m ? `F-${m[1]}-${parseInt(m[2], 10)}` : null;
}

async function main() {
  const docs = await prisma.document.findMany({
    where: { type: "FACTURE" },
    select: {
      reference: true,
      statut: true,
      montantHT: true,
      montantTTC: true,
      devise: true,
      dateEmission: true,
      dateDocument: true,
      createdAt: true,
      collaborationId: true,
    },
  });

  const eur = docs.filter((d) => (d.devise || "EUR").toUpperCase() === "EUR");
  const before = (d: (typeof docs)[0]) => {
    const dt = d.dateEmission || d.dateDocument || d.createdAt;
    return !!(dt && dt <= CUTOFF);
  };
  const b = eur.filter(before);
  const sum = (
    arr: typeof b,
    field: "montantHT" | "montantTTC" = "montantHT"
  ) => r2(arr.reduce((a, d) => a + n(d[field]), 0));

  const scenarios: Array<{ name: string; ht: number; nb: number }> = [];
  const add = (name: string, arr: typeof b) => {
    scenarios.push({ name, ht: sum(arr), nb: arr.length });
  };

  add("Tout EUR <=31/10 (avec ANNULE)", b);
  add("Hors ANNULE", b.filter((d) => d.statut !== "ANNULE"));
  add(
    "Hors ANNULE hors BROUILLON",
    b.filter((d) => !["ANNULE", "BROUILLON"].includes(d.statut))
  );
  add(
    "PAYE seulement",
    b.filter((d) => d.statut === "PAYE")
  );
  add(
    "PAYE + VALIDE",
    b.filter((d) => ["PAYE", "VALIDE"].includes(d.statut))
  );
  add(
    "PAYE + VALIDE + ENVOYE",
    b.filter((d) => ["PAYE", "VALIDE", "ENVOYE"].includes(d.statut))
  );
  add(
    "Hors ANNULE hors EXT",
    b.filter((d) => d.statut !== "ANNULE" && !d.reference.startsWith("EXT-"))
  );
  add(
    "Hors ANNULE/BROUILLON hors EXT",
    b.filter(
      (d) =>
        !["ANNULE", "BROUILLON"].includes(d.statut) &&
        !d.reference.startsWith("EXT-")
    )
  );
  add(
    "PAYE hors EXT",
    b.filter((d) => d.statut === "PAYE" && !d.reference.startsWith("EXT-"))
  );
  add(
    "Liées collab hors ANNULE",
    b.filter((d) => d.statut !== "ANNULE" && !!d.collaborationId)
  );
  add(
    "Libres non-EXT hors ANNULE",
    b.filter(
      (d) =>
        d.statut !== "ANNULE" &&
        !d.collaborationId &&
        !d.reference.startsWith("EXT-")
    )
  );
  add(
    "EXT hors ANNULE",
    b.filter((d) => d.statut !== "ANNULE" && d.reference.startsWith("EXT-"))
  );

  const collabs = await prisma.collaboration.findMany({
    where: {
      statut: { notIn: ["PERDU", "NEGO"] },
      createdAt: { lte: CUTOFF },
    },
    select: { montantBrut: true },
  });
  const caCollab = r2(collabs.reduce((a, c) => a + n(c.montantBrut), 0));
  scenarios.push({
    name: "CA Collab createdAt<=31/10",
    ht: caCollab,
    nb: collabs.length,
  });

  const wb = XLSX.readFile(
    "/Users/sofian/Downloads/evoliz_Facture (3).xls"
  );
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], {
    defval: null,
  }) as Record<string, unknown>[];
  const evoliz = new Map<string, { ht: number; ttc: number }>();
  for (const r of rows) {
    const key = parseKey(r["Facture n°"]);
    if (!key || evoliz.has(key)) continue;
    if (String(r["Annulé"] || "").toLowerCase() === "oui") continue;
    const date = excelDate(r["Date facture"]);
    if (date && date > CUTOFF) continue;
    evoliz.set(key, { ht: n(r["Total HT"]), ttc: n(r["Total TTC"]) });
  }
  const evolizHt = r2([...evoliz.values()].reduce((a, e) => a + e.ht, 0));
  const evolizTtc = r2([...evoliz.values()].reduce((a, e) => a + e.ttc, 0));

  const horsAnnule = b.filter((d) => d.statut !== "ANNULE");
  const horsExt = horsAnnule.filter((d) => !d.reference.startsWith("EXT-"));
  const liees = horsAnnule.filter((d) => !!d.collaborationId);
  const libresNonExt = horsAnnule.filter(
    (d) => !d.collaborationId && !d.reference.startsWith("EXT-")
  );

  scenarios.push({
    name: "Hors ANNULE hors EXT + Evoliz HT",
    ht: r2(sum(horsExt) + evolizHt),
    nb: horsExt.length + evoliz.size,
  });
  scenarios.push({
    name: "Hors ANNULE hors EXT + Evoliz TTC",
    ht: r2(sum(horsExt) + evolizTtc),
    nb: horsExt.length + evoliz.size,
  });
  scenarios.push({
    name: "Liées collab + Evoliz HT",
    ht: r2(sum(liees) + evolizHt),
    nb: liees.length + evoliz.size,
  });
  scenarios.push({
    name: "CA Collab + Evoliz HT",
    ht: r2(caCollab + evolizHt),
    nb: collabs.length + evoliz.size,
  });
  scenarios.push({
    name: "Libres non-EXT + Evoliz HT + liées",
    ht: r2(sum(libresNonExt) + evolizHt + sum(liees)),
    nb: 0,
  });
  scenarios.push({
    name: "Fusion approx (base -17579 -33600)",
    ht: r2(sum(horsAnnule) - 17579 - 33600),
    nb: horsAnnule.length,
  });
  scenarios.push({
    name: "Hors ANNULE - EXT (sans remettre Evoliz)",
    ht: sum(horsExt),
    nb: horsExt.length,
  });
  scenarios.push({
    name: "PAYE+VALIDE+ENVOYE hors EXT + Evoliz HT",
    ht: r2(
      sum(
        b.filter(
          (d) =>
            ["PAYE", "VALIDE", "ENVOYE"].includes(d.statut) &&
            !d.reference.startsWith("EXT-")
        )
      ) + evolizHt
    ),
    nb: 0,
  });
  scenarios.push({
    name: "Hors ANNULE/BROUILLON hors EXT + Evoliz HT",
    ht: r2(
      sum(
        b.filter(
          (d) =>
            !["ANNULE", "BROUILLON"].includes(d.statut) &&
            !d.reference.startsWith("EXT-")
        )
      ) + evolizHt
    ),
    nb: 0,
  });

  // Try: hors EXT plateforme + only Evoliz payé/rapproché
  const evolizPaye = r2(
    [...evoliz.entries()]
      .map(([, v]) => v)
      .reduce((a, e) => a + e.ht, 0)
  );
  // re-read etat
  const evolizPayeHt = (() => {
    let s = 0;
    const seen = new Set<string>();
    for (const r of rows) {
      const key = parseKey(r["Facture n°"]);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      if (String(r["Annulé"] || "").toLowerCase() === "oui") continue;
      const date = excelDate(r["Date facture"]);
      if (date && date > CUTOFF) continue;
      const etat = String(r["Etat"] || "").toLowerCase();
      if (etat.includes("pay") || etat.includes("rapproch")) s += n(r["Total HT"]);
    }
    return r2(s);
  })();

  scenarios.push({
    name: "Hors ANNULE hors EXT + Evoliz payé/rapproché HT",
    ht: r2(sum(horsExt) + evolizPayeHt),
    nb: 0,
  });
  scenarios.push({
    name: "Liées + libres non-EXT (ignore EXT & Evoliz)",
    ht: r2(sum(liees) + sum(libresNonExt)),
    nb: liees.length + libresNonExt.length,
  });

  const byStatut: Record<string, { nb: number; ht: number }> = {};
  for (const d of horsAnnule) {
    if (!byStatut[d.statut]) byStatut[d.statut] = { nb: 0, ht: 0 };
    byStatut[d.statut].nb++;
    byStatut[d.statut].ht += n(d.montantHT);
  }
  for (const k of Object.keys(byStatut)) byStatut[k].ht = r2(byStatut[k].ht);

  const ranked = scenarios
    .map((s) => ({
      ...s,
      ecart: r2(s.ht - TARGET),
      abs: Math.abs(s.ht - TARGET),
    }))
    .sort((a, b) => a.abs - b.abs);

  console.log(
    JSON.stringify(
      {
        target: TARGET,
        topClosest: ranked.slice(0, 15),
        pieces: {
          horsAnnule: sum(horsAnnule),
          horsExt: sum(horsExt),
          ext: sum(
            horsAnnule.filter((d) => d.reference.startsWith("EXT-"))
          ),
          liees: sum(liees),
          libresNonExt: sum(libresNonExt),
          evolizHt,
          evolizTtc,
          evolizPayeHt,
          caCollab,
          fusionRef: 2236382.18,
        },
        byStatutHorsAnnule3110: byStatut,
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
