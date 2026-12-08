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
      accountManager: { select: { prenom: true, nom: true } },
      createdBy: { select: { prenom: true, nom: true } },
      documents: {
        where: { type: "FACTURE", statut: { not: "ANNULE" } },
        select: { id: true, reference: true, montantHT: true, statut: true },
      },
      quotes: {
        select: {
          id: true,
          reference: true,
          status: true,
          invoiceId: true,
          invoice: {
            select: {
              id: true,
              reference: true,
              statut: true,
              type: true,
            },
          },
        },
      },
    },
    orderBy: [{ montantBrut: "desc" }, { createdAt: "desc" }],
  });

  const sansFac = collabs.filter((c) => {
    const hasDocFacture = c.documents.length > 0;
    const hasQuoteInvoice = c.quotes.some(
      (q) =>
        q.invoiceId &&
        q.invoice &&
        q.invoice.type === "FACTURE" &&
        q.invoice.statut !== "ANNULE"
    );
    return !hasDocFacture && !hasQuoteInvoice;
  });

  const wb = new ExcelJS.Workbook();
  wb.creator = "GlowUp";
  wb.created = new Date();
  const moneyFmt = "#,##0.00";

  const byStatut = new Map<string, typeof sansFac>();
  for (const c of sansFac) {
    const k = String(c.statut);
    if (!byStatut.has(k)) byStatut.set(k, []);
    byStatut.get(k)!.push(c);
  }

  const synth = wb.addWorksheet("Synthese");
  synth.columns = [
    { header: "Indicateur", key: "k", width: 45 },
    { header: "Valeur", key: "v", width: 18 },
  ];
  synth.addRow({
    k: "Collabs hors PERDU/NEGO sans facture (non annulée)",
    v: sansFac.length,
  });
  synth.addRow({
    k: "Montant brut total",
    v: sansFac.reduce((a, c) => a + n(c.montantBrut), 0),
  });
  synth.addRow({ k: "", v: "" });
  synth.addRow({ k: "Par statut", v: "Nb / Brut" });
  for (const [st, list] of [...byStatut.entries()].sort(
    (a, b) => b[1].length - a[1].length
  )) {
    synth.addRow({
      k: st,
      v: `${list.length} / ${list.reduce((a, c) => a + n(c.montantBrut), 0).toFixed(2)}`,
    });
  }
  synth.getRow(1).font = { bold: true };
  synth.getColumn("v").numFmt = moneyFmt;

  const cols = [
    { header: "#", key: "n", width: 6 },
    { header: "Référence", key: "ref", width: 16 },
    { header: "Statut", key: "statut", width: 14 },
    { header: "Talent", key: "talent", width: 22 },
    { header: "Marque", key: "marque", width: 24 },
    { header: "AM / Créateur", key: "com", width: 22 },
    { header: "Montant Brut", key: "brut", width: 14 },
    { header: "Nb devis", key: "nbDevis", width: 10 },
    { header: "Devis", key: "devis", width: 28 },
    { header: "Créée le", key: "date", width: 14 },
  ];

  function fillSheet(name: string, list: typeof sansFac) {
    const ws = wb.addWorksheet(name.slice(0, 31));
    ws.columns = cols;
    list.forEach((c, i) => {
      const devisActifs = c.quotes.filter(
        (q) => !["DECLINED", "CANCELLED", "EXPIRED"].includes(String(q.status))
      );
      const am = `${c.accountManager?.prenom ?? ""} ${c.accountManager?.nom ?? ""}`.trim();
      const creator = `${c.createdBy?.prenom ?? ""} ${c.createdBy?.nom ?? ""}`.trim();
      ws.addRow({
        n: i + 1,
        ref: c.reference,
        statut: c.statut,
        talent: `${c.talent?.prenom ?? ""} ${c.talent?.nom ?? ""}`.trim(),
        marque: c.marque?.nom ?? "",
        com: am || creator,
        brut: n(c.montantBrut),
        nbDevis: devisActifs.length,
        devis: devisActifs.map((q) => q.reference).join(", "),
        date: c.createdAt,
      });
    });
    const tot = ws.addRow({
      ref: "TOTAL",
      brut: list.reduce((a, c) => a + n(c.montantBrut), 0),
      n: list.length,
    });
    tot.font = { bold: true };
    ws.getRow(1).font = { bold: true };
    ws.getColumn("brut").numFmt = moneyFmt;
  }

  fillSheet("Toutes", sansFac);
  fillSheet(
    "EN_COURS",
    sansFac.filter((c) => c.statut === "EN_COURS")
  );
  fillSheet(
    "GAGNE",
    sansFac.filter((c) => c.statut === "GAGNE")
  );
  fillSheet(
    "Autres statuts",
    sansFac.filter((c) => c.statut !== "EN_COURS" && c.statut !== "GAGNE")
  );

  const out = path.join(os.homedir(), "Desktop", "collabs-sans-facture.xlsx");
  await wb.xlsx.writeFile(out);

  const summary = {
    out,
    nb: sansFac.length,
    totalBrut: Math.round(sansFac.reduce((a, c) => a + n(c.montantBrut), 0) * 100) / 100,
    parStatut: Object.fromEntries(
      [...byStatut.entries()].map(([st, list]) => [
        st,
        {
          nb: list.length,
          brut: Math.round(list.reduce((a, c) => a + n(c.montantBrut), 0) * 100) / 100,
        },
      ])
    ),
    top20: sansFac.slice(0, 20).map((c) => ({
      ref: c.reference,
      statut: c.statut,
      brut: n(c.montantBrut),
      talent: `${c.talent?.prenom ?? ""} ${c.talent?.nom ?? ""}`.trim(),
      marque: c.marque?.nom ?? "",
      devis: c.quotes.length,
    })),
  };
  console.log(JSON.stringify(summary, null, 2));
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
