import { PrismaClient } from "@prisma/client";
import ExcelJS from "exceljs";
import path from "path";
import os from "os";

const prisma = new PrismaClient();
const n = (v: unknown) => (v == null ? 0 : Number(v));

async function main() {
  const factures = await prisma.document.findMany({
    where: { type: "FACTURE", statut: { not: "ANNULE" } },
    select: {
      reference: true,
      titre: true,
      statut: true,
      montantHT: true,
      montantTVA: true,
      montantTTC: true,
      devise: true,
      clientNom: true,
      dateEmission: true,
      dateDocument: true,
      dateEcheance: true,
      datePaiement: true,
      createdAt: true,
      collaborationId: true,
      collaboration: {
        select: {
          reference: true,
          montantBrut: true,
          talent: { select: { prenom: true, nom: true } },
          marque: { select: { nom: true } },
        },
      },
    },
    orderBy: [{ dateEmission: "desc" }, { reference: "desc" }],
  });

  const wb = new ExcelJS.Workbook();
  wb.creator = "GlowUp";
  wb.created = new Date();

  const ws = wb.addWorksheet("Factures");
  ws.columns = [
    { header: "#", key: "num", width: 6 },
    { header: "Référence", key: "ref", width: 16 },
    { header: "Date émission", key: "date", width: 14 },
    { header: "Statut", key: "statut", width: 12 },
    { header: "Type", key: "type", width: 12 },
    { header: "Client", key: "client", width: 36 },
    { header: "Titre", key: "titre", width: 55 },
    { header: "Montant HT", key: "ht", width: 14 },
    { header: "TVA", key: "tva", width: 12 },
    { header: "Montant TTC", key: "ttc", width: 14 },
    { header: "Devise", key: "devise", width: 8 },
    { header: "Collab liée", key: "collab", width: 16 },
    { header: "Talent", key: "talent", width: 22 },
    { header: "Marque", key: "marque", width: 22 },
    { header: "Date échéance", key: "echeance", width: 14 },
    { header: "Date paiement", key: "paiement", width: 14 },
  ];

  let i = 1;
  let totalHtEur = 0;
  let totalTtcEur = 0;

  for (const f of factures) {
    const ht = n(f.montantHT);
    const ttc = n(f.montantTTC);
    const devise = (f.devise || "EUR").toUpperCase();
    if (devise === "EUR") {
      totalHtEur += ht;
      totalTtcEur += ttc;
    }

    ws.addRow({
      num: i++,
      ref: f.reference,
      date: f.dateEmission || f.dateDocument,
      statut: f.statut,
      type: f.collaborationId ? "Liée" : "Libre",
      client: f.clientNom || f.collaboration?.marque?.nom || "",
      titre: f.titre || "",
      ht,
      tva: n(f.montantTVA),
      ttc,
      devise,
      collab: f.collaboration?.reference || "",
      talent: f.collaboration
        ? `${f.collaboration.talent?.prenom ?? ""} ${f.collaboration.talent?.nom ?? ""}`.trim()
        : "",
      marque: f.collaboration?.marque?.nom || "",
      echeance: f.dateEcheance,
      paiement: f.datePaiement,
    });
  }

  const tot = ws.addRow({
    num: "",
    ref: "TOTAL EUR",
    ht: totalHtEur,
    ttc: totalTtcEur,
  });
  tot.font = { bold: true };

  ws.getRow(1).font = { bold: true };
  for (const key of ["ht", "tva", "ttc"] as const) {
    ws.getColumn(key).numFmt = "#,##0.00";
  }
  for (const key of ["date", "echeance", "paiement"] as const) {
    ws.getColumn(key).numFmt = "dd/mm/yyyy";
  }

  // Totaux par devise
  const s2 = wb.addWorksheet("Totaux par devise");
  s2.columns = [
    { header: "Devise", key: "devise", width: 10 },
    { header: "Nb factures", key: "nb", width: 14 },
    { header: "Total HT", key: "ht", width: 16 },
    { header: "Total TTC", key: "ttc", width: 16 },
  ];
  const byCur: Record<string, { nb: number; ht: number; ttc: number }> = {};
  for (const f of factures) {
    const cur = (f.devise || "EUR").toUpperCase();
    if (!byCur[cur]) byCur[cur] = { nb: 0, ht: 0, ttc: 0 };
    byCur[cur].nb++;
    byCur[cur].ht += n(f.montantHT);
    byCur[cur].ttc += n(f.montantTTC);
  }
  for (const [devise, v] of Object.entries(byCur).sort((a, b) =>
    a[0].localeCompare(b[0])
  )) {
    s2.addRow({ devise, nb: v.nb, ht: v.ht, ttc: v.ttc });
  }
  s2.getRow(1).font = { bold: true };
  s2.getColumn("ht").numFmt = "#,##0.00";
  s2.getColumn("ttc").numFmt = "#,##0.00";

  const liees = factures.filter((f) => !!f.collaborationId);
  const libres = factures.filter((f) => !f.collaborationId);

  const synth = wb.addWorksheet("Synthese");
  synth.columns = [
    { header: "Indicateur", key: "k", width: 40 },
    { header: "Valeur", key: "v", width: 18 },
  ];
  synth.addRow({ k: "Factures hors ANNULE", v: factures.length });
  synth.addRow({ k: "Total HT EUR", v: Math.round(totalHtEur * 100) / 100 });
  synth.addRow({ k: "Total TTC EUR", v: Math.round(totalTtcEur * 100) / 100 });
  synth.addRow({ k: "Liées collab", v: liees.length });
  synth.addRow({
    k: "HT EUR liées",
    v:
      Math.round(
        liees
          .filter((f) => (f.devise || "EUR").toUpperCase() === "EUR")
          .reduce((a, f) => a + n(f.montantHT), 0) * 100
      ) / 100,
  });
  synth.addRow({ k: "Libres", v: libres.length });
  synth.addRow({
    k: "HT EUR libres",
    v:
      Math.round(
        libres
          .filter((f) => (f.devise || "EUR").toUpperCase() === "EUR")
          .reduce((a, f) => a + n(f.montantHT), 0) * 100
      ) / 100,
  });
  synth.getRow(1).font = { bold: true };
  synth.getColumn("v").numFmt = "#,##0.00";

  const out = path.join(os.homedir(), "Desktop", "factures-hors-annulees.xlsx");
  await wb.xlsx.writeFile(out);

  console.log(
    JSON.stringify(
      {
        out,
        nb: factures.length,
        totalHtEur: Math.round(totalHtEur * 100) / 100,
        totalTtcEur: Math.round(totalTtcEur * 100) / 100,
        liees: liees.length,
        libres: libres.length,
        byCur,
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
