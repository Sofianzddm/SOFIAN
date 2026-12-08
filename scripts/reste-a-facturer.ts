import { PrismaClient } from "@prisma/client";
import ExcelJS from "exceljs";
import path from "path";
import os from "os";

const prisma = new PrismaClient();
const n = (v: unknown) => (v == null ? 0 : Number(v));
const r2 = (x: number) => Math.round(x * 100) / 100;
const isEur = (d?: string | null) => (d || "EUR").toUpperCase() === "EUR";

async function main() {
  const collabs = await prisma.collaboration.findMany({
    where: { statut: { notIn: ["PERDU", "NEGO"] } },
    select: {
      id: true,
      reference: true,
      statut: true,
      montantBrut: true,
      createdAt: true,
      talent: { select: { prenom: true, nom: true } },
      marque: { select: { nom: true } },
      accountManager: { select: { prenom: true, nom: true } },
      documents: {
        where: { statut: { not: "ANNULE" } },
        select: {
          id: true,
          type: true,
          reference: true,
          montantHT: true,
          devise: true,
          statut: true,
        },
      },
      quotes: {
        where: { status: { notIn: ["CANCELLED", "DECLINED"] } },
        select: {
          id: true,
          reference: true,
          status: true,
          totalHT: true,
          invoiceId: true,
          invoice: { select: { id: true, type: true, statut: true, reference: true } },
        },
      },
    },
  });

  const devisDocs = await prisma.document.findMany({
    where: { type: "DEVIS", statut: { not: "ANNULE" } },
    select: {
      id: true,
      reference: true,
      montantHT: true,
      montantTTC: true,
      devise: true,
      collaborationId: true,
      titre: true,
      clientNom: true,
      statut: true,
      dateDocument: true,
    },
  });

  const factures = await prisma.document.findMany({
    where: { type: "FACTURE", statut: { not: "ANNULE" } },
    select: {
      id: true,
      reference: true,
      factureRef: true,
      collaborationId: true,
      montantHT: true,
    },
  });

  // Also quotes converted to invoice
  const quotes = await prisma.quote.findMany({
    where: { status: { notIn: ["CANCELLED", "DECLINED"] } },
    select: {
      id: true,
      reference: true,
      collaborationId: true,
      totalHT: true,
      status: true,
      invoiceId: true,
      invoice: { select: { id: true, statut: true, type: true } },
      object: true,
    },
  });

  const convertedRefs = new Set(
    factures
      .map((f) => (f.factureRef || "").toUpperCase())
      .filter(Boolean)
  );
  const factureCollabIds = new Set(
    factures.map((f) => f.collaborationId).filter(Boolean) as string[]
  );
  // Collab facturée via quote.invoice non annulée
  for (const q of quotes) {
    if (
      q.collaborationId &&
      q.invoiceId &&
      q.invoice &&
      q.invoice.type === "FACTURE" &&
      q.invoice.statut !== "ANNULE"
    ) {
      factureCollabIds.add(q.collaborationId);
    }
  }
  for (const c of collabs) {
    if (c.documents.some((d) => d.type === "FACTURE")) {
      factureCollabIds.add(c.id);
    }
    if (
      c.quotes.some(
        (q) =>
          q.invoiceId &&
          q.invoice &&
          q.invoice.type === "FACTURE" &&
          q.invoice.statut !== "ANNULE"
      )
    ) {
      factureCollabIds.add(c.id);
    }
  }

  const collabHasDevis = (c: (typeof collabs)[0]) => {
    if (c.documents.some((d) => d.type === "DEVIS")) return true;
    if (c.quotes.length > 0) return true;
    return false;
  };

  const collabSansFacture = collabs.filter((c) => !factureCollabIds.has(c.id));
  const collabSansDevisSansFacture = collabSansFacture.filter((c) => !collabHasDevis(c));
  const collabAvecDevisSansFacture = collabSansFacture.filter((c) => collabHasDevis(c));

  // Devis documents ouverts
  const devisDocsOuverts = devisDocs.filter((d) => {
    if (convertedRefs.has(d.reference.toUpperCase())) return false;
    if (d.collaborationId && factureCollabIds.has(d.collaborationId)) return false;
    return true;
  });

  // Quotes ouvertes (pas converties / facture annulée)
  const quotesOuvertes = quotes.filter((q) => {
    if (q.invoiceId && q.invoice && q.invoice.statut !== "ANNULE") return false;
    if (q.collaborationId && factureCollabIds.has(q.collaborationId)) return false;
    return true;
  });

  // Union devis à facturer: prefer Document DEVIS; add Quote-only not already covered by same collab/ref
  type DevisOpen = {
    key: string;
    reference: string;
    ht: number;
    collaborationId: string | null;
    source: "document" | "quote";
    titre?: string | null;
    client?: string | null;
  };

  const devisOpenMap = new Map<string, DevisOpen>();
  for (const d of devisDocsOuverts) {
    if (!isEur(d.devise)) continue;
    const key = d.collaborationId
      ? `collab:${d.collaborationId}`
      : `doc:${d.reference.toUpperCase()}`;
    const existing = devisOpenMap.get(key);
    const ht = n(d.montantHT);
    if (!existing || ht > existing.ht) {
      devisOpenMap.set(key, {
        key,
        reference: d.reference,
        ht,
        collaborationId: d.collaborationId,
        source: "document",
        titre: d.titre,
        client: d.clientNom,
      });
    }
  }
  for (const q of quotesOuvertes) {
    // skip if already have a document devis for same collab
    if (q.collaborationId && devisOpenMap.has(`collab:${q.collaborationId}`)) continue;
    const key = q.collaborationId
      ? `collab:${q.collaborationId}`
      : `quote:${q.reference.toUpperCase()}`;
    const existing = devisOpenMap.get(key);
    const ht = n(q.totalHT);
    if (!existing || ht > existing.ht) {
      devisOpenMap.set(key, {
        key,
        reference: q.reference,
        ht,
        collaborationId: q.collaborationId,
        source: "quote",
        titre: q.object,
      });
    }
  }

  const devisOpen = [...devisOpenMap.values()];
  const devisLies = devisOpen.filter((d) => !!d.collaborationId);
  const devisLibres = devisOpen.filter((d) => !d.collaborationId);

  // Cross-dup: devis libre vs collab sans devis (talent+marque+montant)
  const cross: Array<{
    devis: string;
    devisHt: number;
    collab: string;
    brut: number;
    match: string;
  }> = [];
  for (const d of devisLibres) {
    if (d.ht <= 0) continue;
    const titre = `${d.titre || ""} ${d.client || ""}`.toLowerCase();
    for (const c of collabSansDevisSansFacture) {
      const brut = n(c.montantBrut);
      if (brut <= 0) continue;
      const rel = Math.abs(brut - d.ht) / Math.max(brut, d.ht);
      if (rel > 0.05 && Math.abs(brut - d.ht) > 0.05) continue;
      const prenom = (c.talent?.prenom || "").toLowerCase();
      const marque = (c.marque?.nom || "").toLowerCase();
      const hitTalent = prenom.length > 2 && titre.includes(prenom);
      const hitMarque = marque.length > 3 && titre.includes(marque.split(" ")[0]);
      if (hitTalent || hitMarque) {
        cross.push({
          devis: d.reference,
          devisHt: d.ht,
          collab: c.reference,
          brut,
          match:
            hitTalent && hitMarque
              ? "talent+marque+montant"
              : hitTalent
                ? "talent+montant"
                : "marque+montant",
        });
      }
    }
  }

  const strongCrossCollabs = new Set(
    cross.filter((p) => p.match === "talent+marque+montant").map((p) => p.collab)
  );
  // Keep devis, drop collab brut on strong cross
  const collabSansDevisClean = collabSansDevisSansFacture.filter(
    (c) => !strongCrossCollabs.has(c.reference)
  );

  const sumDevis = (arr: DevisOpen[]) => r2(arr.reduce((a, d) => a + d.ht, 0));
  const sumBrut = (arr: typeof collabs) =>
    r2(arr.reduce((a, c) => a + n(c.montantBrut), 0));

  const reste = {
    devisLiesHt: sumDevis(devisLies),
    devisLibresHt: sumDevis(devisLibres),
    collabsSansDevisBrut: sumBrut(collabSansDevisClean),
  };
  const totalSansDoublon = r2(
    reste.devisLiesHt + reste.devisLibresHt + reste.collabsSansDevisBrut
  );
  const totalHorsDevisLibres = r2(reste.devisLiesHt + reste.collabsSansDevisBrut);

  // --- Excel collabs sans facture (hors annulés déjà) ---
  const wb = new ExcelJS.Workbook();
  wb.creator = "GlowUp";
  const moneyFmt = "#,##0.00";

  const s0 = wb.addWorksheet("Reste a facturer");
  s0.columns = [
    { header: "Indicateur", key: "k", width: 55 },
    { header: "Nb", key: "nb", width: 10 },
    { header: "Montant", key: "m", width: 16 },
  ];
  const rows: Array<[string, number, number]> = [
    ["Devis ouverts liés collab (HT, max 1 / collab)", devisLies.length, reste.devisLiesHt],
    ["Devis ouverts libres sans collab (HT)", devisLibres.length, reste.devisLibresHt],
    [
      "Collabs sans devis ni facture (brut)",
      collabSansDevisClean.length,
      reste.collabsSansDevisBrut,
    ],
    ["TOTAL reste à facturer SANS DOUBLON", 0, totalSansDoublon],
    ["  dont hors devis libres", 0, totalHorsDevisLibres],
    ["Collabs avec devis sans facture (brut, info)", collabAvecDevisSansFacture.length, sumBrut(collabAvecDevisSansFacture)],
    ["Toutes collabs sans facture (brut, info)", collabSansFacture.length, sumBrut(collabSansFacture)],
    ["Cross-dédup fort (collabs exclues, devis gardés)", strongCrossCollabs.size, 0],
  ];
  for (const [k, nb, m] of rows) s0.addRow({ k, nb: nb || "", m });
  s0.getRow(1).font = { bold: true };
  s0.getColumn("m").numFmt = moneyFmt;
  s0.getRow(5).font = { bold: true };

  function sheetCollabs(name: string, list: typeof collabs) {
    const ws = wb.addWorksheet(name.slice(0, 31));
    ws.columns = [
      { header: "#", key: "n", width: 6 },
      { header: "Référence", key: "ref", width: 16 },
      { header: "Statut", key: "statut", width: 14 },
      { header: "Talent", key: "talent", width: 22 },
      { header: "Marque", key: "marque", width: 24 },
      { header: "Montant Brut", key: "brut", width: 14 },
      { header: "A devis?", key: "hasDevis", width: 10 },
      { header: "Créée le", key: "date", width: 14 },
    ];
    list
      .slice()
      .sort((a, b) => n(b.montantBrut) - n(a.montantBrut))
      .forEach((c, i) => {
        ws.addRow({
          n: i + 1,
          ref: c.reference,
          statut: c.statut,
          talent: `${c.talent?.prenom ?? ""} ${c.talent?.nom ?? ""}`.trim(),
          marque: c.marque?.nom ?? "",
          brut: n(c.montantBrut),
          hasDevis: collabHasDevis(c) ? "oui" : "non",
          date: c.createdAt,
        });
      });
    const tot = ws.addRow({
      ref: "TOTAL",
      brut: sumBrut(list),
      n: list.length,
    });
    tot.font = { bold: true };
    ws.getRow(1).font = { bold: true };
    ws.getColumn("brut").numFmt = moneyFmt;
  }

  sheetCollabs("Collabs sans facture", collabSansFacture);
  sheetCollabs("Sans devis ni facture", collabSansDevisClean);
  sheetCollabs("Avec devis sans facture", collabAvecDevisSansFacture);

  const sd = wb.addWorksheet("Devis ouverts");
  sd.columns = [
    { header: "#", key: "n", width: 6 },
    { header: "Référence", key: "ref", width: 16 },
    { header: "Source", key: "src", width: 12 },
    { header: "HT", key: "ht", width: 14 },
    { header: "Collab liée?", key: "lie", width: 12 },
    { header: "Titre / objet", key: "titre", width: 40 },
    { header: "Client", key: "client", width: 28 },
  ];
  devisOpen
    .slice()
    .sort((a, b) => b.ht - a.ht)
    .forEach((d, i) => {
      sd.addRow({
        n: i + 1,
        ref: d.reference,
        src: d.source,
        ht: d.ht,
        lie: d.collaborationId ? "oui" : "non",
        titre: d.titre || "",
        client: d.client || "",
      });
    });
  sd.addRow({
    ref: "TOTAL",
    ht: sumDevis(devisOpen),
    n: devisOpen.length,
  }).font = { bold: true };
  sd.getRow(1).font = { bold: true };
  sd.getColumn("ht").numFmt = moneyFmt;

  const out = path.join(os.homedir(), "Desktop", "reste-a-facturer.xlsx");
  await wb.xlsx.writeFile(out);

  // Also refresh collabs-sans-facture.xlsx
  const wb2 = new ExcelJS.Workbook();
  const copy = (name: string, list: typeof collabs) => {
    const ws = wb2.addWorksheet(name.slice(0, 31));
    ws.columns = [
      { header: "#", key: "n", width: 6 },
      { header: "Référence", key: "ref", width: 16 },
      { header: "Statut", key: "statut", width: 14 },
      { header: "Talent", key: "talent", width: 22 },
      { header: "Marque", key: "marque", width: 24 },
      { header: "Montant Brut", key: "brut", width: 14 },
      { header: "A devis?", key: "hasDevis", width: 10 },
      { header: "Créée le", key: "date", width: 14 },
    ];
    list
      .slice()
      .sort((a, b) => n(b.montantBrut) - n(a.montantBrut))
      .forEach((c, i) => {
        ws.addRow({
          n: i + 1,
          ref: c.reference,
          statut: c.statut,
          talent: `${c.talent?.prenom ?? ""} ${c.talent?.nom ?? ""}`.trim(),
          marque: c.marque?.nom ?? "",
          brut: n(c.montantBrut),
          hasDevis: collabHasDevis(c) ? "oui" : "non",
          date: c.createdAt,
        });
      });
    ws.addRow({ ref: "TOTAL", brut: sumBrut(list), n: list.length }).font = {
      bold: true,
    };
    ws.getRow(1).font = { bold: true };
    ws.getColumn("brut").numFmt = moneyFmt;
  };
  const sy = wb2.addWorksheet("Synthese");
  sy.columns = [
    { header: "Indicateur", key: "k", width: 50 },
    { header: "Valeur", key: "v", width: 18 },
  ];
  sy.addRow({ k: "Collabs sans facture (docs/quotes non annulés)", v: collabSansFacture.length });
  sy.addRow({ k: "Montant brut", v: sumBrut(collabSansFacture) });
  sy.addRow({ k: "Reste à facturer SANS DOUBLON", v: totalSansDoublon });
  sy.addRow({ k: "  hors devis libres", v: totalHorsDevisLibres });
  copy("Toutes", collabSansFacture);
  copy(
    "EN_COURS",
    collabSansFacture.filter((c) => c.statut === "EN_COURS")
  );
  copy(
    "GAGNE",
    collabSansFacture.filter((c) => c.statut === "GAGNE")
  );
  const out2 = path.join(os.homedir(), "Desktop", "collabs-sans-facture.xlsx");
  await wb2.xlsx.writeFile(out2);

  console.log(
    JSON.stringify(
      {
        out,
        out2,
        collabsSansFacture: {
          nb: collabSansFacture.length,
          brut: sumBrut(collabSansFacture),
          parStatut: Object.fromEntries(
            [...new Set(collabSansFacture.map((c) => c.statut))].map((st) => {
              const list = collabSansFacture.filter((c) => c.statut === st);
              return [st, { nb: list.length, brut: sumBrut(list) }];
            })
          ),
        },
        resteSansDoublon: {
          devisLies: { nb: devisLies.length, ht: reste.devisLiesHt },
          devisLibres: { nb: devisLibres.length, ht: reste.devisLibresHt },
          collabsSansDevis: {
            nb: collabSansDevisClean.length,
            brut: reste.collabsSansDevisBrut,
          },
          total: totalSansDoublon,
          horsDevisLibres: totalHorsDevisLibres,
          crossFortExclus: [...strongCrossCollabs],
          crossSuspects: cross,
        },
        info: {
          collabAvecDevisSansFacture: {
            nb: collabAvecDevisSansFacture.length,
            brut: sumBrut(collabAvecDevisSansFacture),
          },
          devisDocsOuvertsBruts: devisDocsOuverts.length,
          quotesOuvertes: quotesOuvertes.length,
          devisOpenDedup: devisOpen.length,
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
