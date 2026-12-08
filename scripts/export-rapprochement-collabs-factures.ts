import { PrismaClient } from "@prisma/client";
import ExcelJS from "exceljs";
import path from "path";
import os from "os";

const prisma = new PrismaClient();

function n(v: unknown) {
  if (v == null) return 0;
  return Number(v);
}

async function main() {
  const collabs = await prisma.collaboration.findMany({
    where: { statut: { notIn: ["PERDU", "NEGO"] } },
    select: {
      id: true,
      reference: true,
      statut: true,
      montantBrut: true,
      commissionEuros: true,
      createdAt: true,
      talent: { select: { prenom: true, nom: true } },
      marque: { select: { nom: true } },
      documents: {
        where: { type: "FACTURE" },
        select: {
          id: true,
          reference: true,
          montantHT: true,
          montantTTC: true,
          statut: true,
          devise: true,
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  const factures = await prisma.document.findMany({
    where: { type: "FACTURE" },
    select: {
      id: true,
      reference: true,
      titre: true,
      statut: true,
      montantHT: true,
      montantTTC: true,
      devise: true,
      dateEmission: true,
      dateDocument: true,
      clientNom: true,
      collaborationId: true,
      collaboration: {
        select: {
          reference: true,
          montantBrut: true,
          statut: true,
          talent: { select: { prenom: true, nom: true } },
          marque: { select: { nom: true } },
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  const totalCA = collabs.reduce((a, c) => a + n(c.montantBrut), 0);
  const facturesLibres = factures.filter((f) => !f.collaborationId);
  const facturesLiees = factures.filter((f) => !!f.collaborationId);

  const isEur = (f: { devise?: string | null }) =>
    (f.devise || "EUR").toUpperCase() === "EUR";

  const facturesEUR = factures.filter(isEur);
  const totalFacturesEUR_HT = facturesEUR.reduce((a, f) => a + n(f.montantHT), 0);
  const totalLibresEUR = facturesLibres
    .filter(isEur)
    .reduce((a, f) => a + n(f.montantHT), 0);
  const totalLieesEUR = facturesLiees
    .filter(isEur)
    .reduce((a, f) => a + n(f.montantHT), 0);
  const totalLibresHT = facturesLibres.reduce((a, f) => a + n(f.montantHT), 0);

  const wb = new ExcelJS.Workbook();
  wb.creator = "GlowUp";
  wb.created = new Date();

  const moneyFmt = '#,##0.00';

  // --- Synthèse ---
  const s1 = wb.addWorksheet("Synthese");
  s1.columns = [
    { header: "Indicateur", key: "k", width: 55 },
    { header: "Montant", key: "v", width: 20 },
  ];
  const synth: Array<[string, number | null]> = [
    ["CA Collaborations (montantBrut, hors PERDU/NEGO)", totalCA],
    ["Total Factures HT EUR", totalFacturesEUR_HT],
    ["  dont Factures liées à une collab (HT EUR)", totalLieesEUR],
    ["  dont Factures libres sans collab (HT EUR)", totalLibresEUR],
    ["Écart Factures HT EUR - CA Collaborations", totalFacturesEUR_HT - totalCA],
    ["Écart Factures liées HT EUR - CA Collaborations", totalLieesEUR - totalCA],
    [null as unknown as string, null],
    ["Référence utilisateur — Collaborations", 2190822.9],
    ["Référence utilisateur — Factures Total HT EUR", 2985801.09],
    ["Référence utilisateur — Écart", 794978.19],
  ];
  for (const [k, v] of synth) {
    if (k == null) {
      s1.addRow({});
      continue;
    }
    s1.addRow({ k, v });
  }
  s1.getRow(1).font = { bold: true };
  s1.getColumn(2).numFmt = moneyFmt;

  // --- Collaborations ---
  const s2 = wb.addWorksheet("Collaborations");
  s2.columns = [
    { header: "Référence", key: "ref", width: 18 },
    { header: "Statut", key: "statut", width: 14 },
    { header: "Talent", key: "talent", width: 22 },
    { header: "Marque", key: "marque", width: 22 },
    { header: "Montant Brut", key: "brut", width: 16 },
    { header: "Commission", key: "com", width: 14 },
    { header: "Nb factures liées", key: "nbFac", width: 16 },
    { header: "Somme HT factures liées", key: "htFac", width: 22 },
    { header: "Écart (HT fac - Brut)", key: "ecart", width: 18 },
    { header: "Créée le", key: "date", width: 14 },
  ];
  for (const c of collabs) {
    const htFac = c.documents.reduce((a, d) => a + n(d.montantHT), 0);
    const brut = n(c.montantBrut);
    s2.addRow({
      ref: c.reference,
      statut: c.statut,
      talent: `${c.talent?.prenom ?? ""} ${c.talent?.nom ?? ""}`.trim(),
      marque: c.marque?.nom ?? "",
      brut,
      com: n(c.commissionEuros),
      nbFac: c.documents.length,
      htFac,
      ecart: htFac - brut,
      date: c.createdAt,
    });
  }
  const sumHtFac = collabs.reduce(
    (a, c) => a + c.documents.reduce((x, d) => x + n(d.montantHT), 0),
    0
  );
  const tot2 = s2.addRow({
    ref: "TOTAL",
    brut: totalCA,
    com: collabs.reduce((a, c) => a + n(c.commissionEuros), 0),
    nbFac: collabs.reduce((a, c) => a + c.documents.length, 0),
    htFac: sumHtFac,
    ecart: sumHtFac - totalCA,
  });
  tot2.font = { bold: true };
  s2.getRow(1).font = { bold: true };
  for (const key of ["brut", "com", "htFac", "ecart"] as const) {
    s2.getColumn(key).numFmt = moneyFmt;
  }

  // --- Toutes factures ---
  const s3 = wb.addWorksheet("Factures");
  s3.columns = [
    { header: "Référence", key: "ref", width: 18 },
    { header: "Type", key: "type", width: 14 },
    { header: "Statut", key: "statut", width: 12 },
    { header: "Client", key: "client", width: 24 },
    { header: "Montant HT", key: "ht", width: 14 },
    { header: "Montant TTC", key: "ttc", width: 14 },
    { header: "Devise", key: "devise", width: 8 },
    { header: "Collab liée", key: "collab", width: 16 },
    { header: "Montant Brut collab", key: "brut", width: 18 },
    { header: "Talent", key: "talent", width: 20 },
    { header: "Marque", key: "marque", width: 20 },
    { header: "Date émission", key: "date", width: 14 },
    { header: "Titre", key: "titre", width: 30 },
  ];
  for (const f of factures) {
    s3.addRow({
      ref: f.reference,
      type: f.collaborationId ? "Liée collab" : "Libre",
      statut: f.statut,
      client: f.clientNom ?? "",
      ht: n(f.montantHT),
      ttc: n(f.montantTTC),
      devise: f.devise || "EUR",
      collab: f.collaboration?.reference ?? "",
      brut: f.collaboration ? n(f.collaboration.montantBrut) : null,
      talent: f.collaboration
        ? `${f.collaboration.talent?.prenom ?? ""} ${f.collaboration.talent?.nom ?? ""}`.trim()
        : "",
      marque: f.collaboration?.marque?.nom ?? "",
      date: f.dateEmission || f.dateDocument,
      titre: f.titre ?? "",
    });
  }
  s3.getRow(1).font = { bold: true };
  for (const key of ["ht", "ttc", "brut"] as const) {
    s3.getColumn(key).numFmt = moneyFmt;
  }

  // --- Factures libres ---
  const s4 = wb.addWorksheet("Factures libres");
  s4.columns = [
    { header: "Référence", key: "ref", width: 18 },
    { header: "Statut", key: "statut", width: 12 },
    { header: "Client", key: "client", width: 28 },
    { header: "Montant HT", key: "ht", width: 14 },
    { header: "Montant TTC", key: "ttc", width: 14 },
    { header: "Devise", key: "devise", width: 8 },
    { header: "Date émission", key: "date", width: 14 },
    { header: "Titre", key: "titre", width: 40 },
  ];
  for (const f of facturesLibres) {
    s4.addRow({
      ref: f.reference,
      statut: f.statut,
      client: f.clientNom ?? "",
      ht: n(f.montantHT),
      ttc: n(f.montantTTC),
      devise: f.devise || "EUR",
      date: f.dateEmission || f.dateDocument,
      titre: f.titre ?? "",
    });
  }
  const tot4 = s4.addRow({
    ref: "TOTAL",
    ht: totalLibresHT,
    ttc: facturesLibres.reduce((a, f) => a + n(f.montantTTC), 0),
  });
  tot4.font = { bold: true };
  s4.getRow(1).font = { bold: true };
  for (const key of ["ht", "ttc"] as const) {
    s4.getColumn(key).numFmt = moneyFmt;
  }

  // --- Collabs sans facture ---
  const s5 = wb.addWorksheet("Collabs sans facture");
  s5.columns = [
    { header: "Référence", key: "ref", width: 18 },
    { header: "Statut", key: "statut", width: 14 },
    { header: "Talent", key: "talent", width: 22 },
    { header: "Marque", key: "marque", width: 22 },
    { header: "Montant Brut", key: "brut", width: 16 },
    { header: "Créée le", key: "date", width: 14 },
  ];
  const sansFac = collabs.filter((c) => c.documents.length === 0);
  for (const c of sansFac) {
    s5.addRow({
      ref: c.reference,
      statut: c.statut,
      talent: `${c.talent?.prenom ?? ""} ${c.talent?.nom ?? ""}`.trim(),
      marque: c.marque?.nom ?? "",
      brut: n(c.montantBrut),
      date: c.createdAt,
    });
  }
  const tot5 = s5.addRow({
    ref: "TOTAL",
    brut: sansFac.reduce((a, c) => a + n(c.montantBrut), 0),
  });
  tot5.font = { bold: true };
  s5.getRow(1).font = { bold: true };
  s5.getColumn("brut").numFmt = moneyFmt;

  const out = path.join(
    os.homedir(),
    "Desktop",
    "rapprochement-collabs-factures.xlsx"
  );
  await wb.xlsx.writeFile(out);

  console.log(
    JSON.stringify(
      {
        out,
        nbCollabs: collabs.length,
        totalCA: Math.round(totalCA * 100) / 100,
        nbFactures: factures.length,
        totalFacturesEUR_HT: Math.round(totalFacturesEUR_HT * 100) / 100,
        nbLibres: facturesLibres.length,
        totalLibresEUR: Math.round(totalLibresEUR * 100) / 100,
        totalLieesEUR: Math.round(totalLieesEUR * 100) / 100,
        ecart: Math.round((totalFacturesEUR_HT - totalCA) * 100) / 100,
        nbCollabsSansFacture: sansFac.length,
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
