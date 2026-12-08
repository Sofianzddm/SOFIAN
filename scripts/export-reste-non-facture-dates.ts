import { PrismaClient } from "@prisma/client";
import ExcelJS from "exceljs";
import path from "path";
import os from "os";

const prisma = new PrismaClient();
const n = (v: unknown) => (v == null ? 0 : Number(v));
const r2 = (x: number) => Math.round(x * 100) / 100;
const isEur = (d?: string | null) => (d || "EUR").toUpperCase() === "EUR";
const fmt = (d?: Date | null) => (d ? d.toISOString().slice(0, 10) : "");

/** Collabs déjà couvertes par une facture libre (match fort). */
const RETIRE_COLLABS = new Set([
  "COL-2026-0018",
  "COL-2026-0093",
  "COL-2026-0043",
  "COL-2026-0241",
  "COL-2026-0273",
  "COL-2026-0245", // doublon devis libre D-2026-0255
]);

/** Devis libres déjà couverts par une facture libre (match client+titre+HT). */
const RETIRE_DEVIS_LIBRES = new Set([
  "D-2026-0095",
  "D-2026-0158",
  "D-2026-0093",
  "D-2026-0132",
  "D-2026-0359",
  "D-2026-0157",
]);

type PotentielRow = {
  source: "DEVIS_LIE" | "DEVIS_LIBRE" | "COLLAB_SANS_DEVIS";
  ref: string;
  montant: number;
  dateEntree: string;
  collabRef: string;
  collabCreatedAt: string;
  collabUpdatedAt: string;
  collabPub: string;
  collabStatut: string;
  talent: string;
  marque: string;
  client: string;
  titre: string;
  nbFacturesActives: number;
  facturesAnnulees: string;
};

async function main() {
  const collabs = await prisma.collaboration.findMany({
    where: { statut: { notIn: ["PERDU", "NEGO"] } },
    select: {
      id: true,
      reference: true,
      statut: true,
      montantBrut: true,
      createdAt: true,
      updatedAt: true,
      datePublication: true,
      talent: { select: { prenom: true, nom: true } },
      marque: { select: { nom: true } },
      documents: {
        select: {
          type: true,
          reference: true,
          statut: true,
          montantHT: true,
          dateDocument: true,
          dateEmission: true,
        },
      },
      quotes: {
        select: {
          invoiceId: true,
          status: true,
          invoice: { select: { type: true, statut: true } },
        },
      },
    },
  });

  const devisDocs = await prisma.document.findMany({
    where: { type: "DEVIS", statut: { not: "ANNULE" } },
    select: {
      reference: true,
      montantHT: true,
      devise: true,
      collaborationId: true,
      titre: true,
      clientNom: true,
      dateDocument: true,
      createdAt: true,
      statut: true,
    },
  });

  const factures = await prisma.document.findMany({
    where: { type: "FACTURE", statut: { not: "ANNULE" } },
    select: {
      reference: true,
      factureRef: true,
      collaborationId: true,
    },
  });

  const convertedRefs = new Set(
    factures.map((f) => (f.factureRef || "").toUpperCase()).filter(Boolean)
  );
  const facCollabIds = new Set(
    factures.map((f) => f.collaborationId).filter(Boolean) as string[]
  );

  for (const c of collabs) {
    if (c.documents.some((d) => d.type === "FACTURE" && d.statut !== "ANNULE")) {
      facCollabIds.add(c.id);
    }
    if (
      c.quotes.some(
        (q) =>
          q.invoiceId &&
          q.invoice?.type === "FACTURE" &&
          q.invoice.statut !== "ANNULE"
      )
    ) {
      facCollabIds.add(c.id);
    }
  }

  const byId = new Map(collabs.map((c) => [c.id, c]));
  const hasDevisActif = (c: (typeof collabs)[0]) =>
    c.documents.some((d) => d.type === "DEVIS" && d.statut !== "ANNULE") ||
    c.quotes.some((q) => !["CANCELLED", "DECLINED"].includes(String(q.status)));

  const sansFacture = collabs.filter(
    (c) => !facCollabIds.has(c.id) && !RETIRE_COLLABS.has(c.reference)
  );

  // --- A) Devis ouverts : MAX 1 par collab (HT max). Libres = 1 ligne / devis. ---
  type OpenDevis = {
    d: (typeof devisDocs)[0];
    ht: number;
    collab: (typeof collabs)[0] | null;
  };
  const openByKey = new Map<string, OpenDevis>();

  for (const d of devisDocs) {
    if (!isEur(d.devise)) continue;
    if (convertedRefs.has(d.reference.toUpperCase())) continue;
    if (RETIRE_DEVIS_LIBRES.has(d.reference)) continue;
    if (d.collaborationId && facCollabIds.has(d.collaborationId)) continue;

    const collab = d.collaborationId ? byId.get(d.collaborationId) ?? null : null;
    if (collab && RETIRE_COLLABS.has(collab.reference)) continue;
    // Devis lié à une collab PERDU/NEGO déjà exclus via byId (on n'a chargé que hors PERDU/NEGO)
    // Si collabId pointe hors set → ignorer pour éviter double compte orphelin
    if (d.collaborationId && !collab) continue;

    const key = d.collaborationId ? `COLLAB:${d.collaborationId}` : `LIBRE:${d.reference}`;
    const ht = n(d.montantHT);
    const prev = openByKey.get(key);
    if (!prev || ht > prev.ht) openByKey.set(key, { d, ht, collab });
  }

  const rows: PotentielRow[] = [];
  const seenKeys = new Set<string>();
  const seenCollabIds = new Set<string>();

  for (const [key, { d, ht, collab }] of openByKey) {
    if (seenKeys.has(key)) throw new Error(`Doublon key devis: ${key}`);
    seenKeys.add(key);

    if (collab) {
      if (seenCollabIds.has(collab.id)) {
        throw new Error(`Collab déjà comptée via devis: ${collab.reference}`);
      }
      seenCollabIds.add(collab.id);
    }

    const annulees = collab
      ? collab.documents
          .filter((x) => x.type === "FACTURE" && x.statut === "ANNULE")
          .map((x) => x.reference)
          .join(", ")
      : "";

    rows.push({
      source: collab ? "DEVIS_LIE" : "DEVIS_LIBRE",
      ref: d.reference,
      montant: ht,
      dateEntree: fmt(d.dateDocument || d.createdAt),
      collabRef: collab?.reference || "",
      collabCreatedAt: collab ? fmt(collab.createdAt) : "",
      collabUpdatedAt: collab ? fmt(collab.updatedAt) : "",
      collabPub: collab ? fmt(collab.datePublication) : "",
      collabStatut: collab?.statut || "",
      talent: collab
        ? `${collab.talent?.prenom ?? ""} ${collab.talent?.nom ?? ""}`.trim()
        : "",
      marque: collab?.marque?.nom || "",
      client: d.clientNom || "",
      titre: d.titre || "",
      nbFacturesActives: 0,
      facturesAnnulees: annulees,
    });
  }

  // --- B) Collabs SANS devis ET SANS facture (disjoint de A) ---
  for (const c of sansFacture) {
    if (hasDevisActif(c)) continue;
    if (seenCollabIds.has(c.id)) {
      throw new Error(`Collision collab sans devis déjà via devis: ${c.reference}`);
    }
    seenCollabIds.add(c.id);

    const key = `SANSDEVIS:${c.id}`;
    if (seenKeys.has(key)) throw new Error(`Doublon key collab: ${key}`);
    seenKeys.add(key);

    const annulees = c.documents
      .filter((d) => d.type === "FACTURE" && d.statut === "ANNULE")
      .map((d) => d.reference)
      .join(", ");

    rows.push({
      source: "COLLAB_SANS_DEVIS",
      ref: c.reference,
      montant: n(c.montantBrut),
      dateEntree: fmt(c.createdAt),
      collabRef: c.reference,
      collabCreatedAt: fmt(c.createdAt),
      collabUpdatedAt: fmt(c.updatedAt),
      collabPub: fmt(c.datePublication),
      collabStatut: c.statut,
      talent: `${c.talent?.prenom ?? ""} ${c.talent?.nom ?? ""}`.trim(),
      marque: c.marque?.nom || "",
      client: "",
      titre: "",
      nbFacturesActives: 0,
      facturesAnnulees: annulees,
    });
  }

  rows.sort((a, b) => b.montant - a.montant);

  // --- Contrôles anti-doublon ---
  const refCounts = new Map<string, number>();
  for (const r of rows) {
    const k = `${r.source}:${r.ref}`;
    refCounts.set(k, (refCounts.get(k) || 0) + 1);
  }
  const dupRefs = [...refCounts.entries()].filter(([, c]) => c > 1);

  const collabRefCounts = new Map<string, number>();
  for (const r of rows) {
    if (!r.collabRef) continue;
    collabRefCounts.set(r.collabRef, (collabRefCounts.get(r.collabRef) || 0) + 1);
  }
  const dupCollabs = [...collabRefCounts.entries()].filter(([, c]) => c > 1);

  const facLeak = rows.filter((r) => r.nbFacturesActives !== 0);

  // Ski trip LRP: 2 devis libres 30k — signaler mais ne pas auto-retirer (user n'a pas demandé)
  const skiTrip = rows.filter(
    (r) =>
      r.source === "DEVIS_LIBRE" &&
      /ski\s*trip|la\s*roche\s*posay/i.test(`${r.titre} ${r.client}`)
  );

  const devisLies = rows.filter((r) => r.source === "DEVIS_LIE");
  const devisLibres = rows.filter((r) => r.source === "DEVIS_LIBRE");
  const sansDevis = rows.filter((r) => r.source === "COLLAB_SANS_DEVIS");
  const total = r2(rows.reduce((a, r) => a + r.montant, 0));

  // Excel
  const wb = new ExcelJS.Workbook();
  const money = "#,##0.00";

  const s0 = wb.addWorksheet("Synthese");
  s0.columns = [
    { header: "Indicateur", key: "k", width: 60 },
    { header: "Nb", key: "nb", width: 8 },
    { header: "Montant", key: "m", width: 14 },
  ];
  const synthRows: Array<[string, number | string, number | string]> = [
    ["DEVIS liés collab (max 1 / collab, hors facturés)", devisLies.length, r2(devisLies.reduce((a, r) => a + r.montant, 0))],
    ["DEVIS libres (hors 6 déjà facturés)", devisLibres.length, r2(devisLibres.reduce((a, r) => a + r.montant, 0))],
    ["COLLABS sans devis ni facture", sansDevis.length, r2(sansDevis.reduce((a, r) => a + r.montant, 0))],
    ["TOTAL POTENTIEL SANS DOUBLON", rows.length, total],
    ["", "", ""],
    ["Contrôle: doublons ref ligne", dupRefs.length, ""],
    ["Contrôle: même collab comptée 2x", dupCollabs.length, ""],
    ["Contrôle: facture active sur une ligne", facLeak.length, ""],
    ["Signal: devis Ski Trip LRP (doublon possible entre eux)", skiTrip.length, r2(skiTrip.reduce((a, r) => a + r.montant, 0))],
    ["Retirés collabs (facture libre)", RETIRE_COLLABS.size, ""],
    ["Retirés devis libres (facture libre)", RETIRE_DEVIS_LIBRES.size, 23400],
  ];
  for (const [k, nb, m] of synthRows) s0.addRow({ k, nb, m });
  s0.getRow(1).font = { bold: true };
  s0.getRow(5).font = { bold: true };
  s0.getColumn("m").numFmt = money;

  function addSheet(name: string, list: PotentielRow[]) {
    const ws = wb.addWorksheet(name.slice(0, 31));
    ws.columns = [
      { header: "#", key: "n", width: 5 },
      { header: "Source", key: "source", width: 18 },
      { header: "Réf (devis ou collab)", key: "ref", width: 16 },
      { header: "Montant HT/Brut", key: "montant", width: 14 },
      { header: "Date entrée (devis ou création)", key: "dateEntree", width: 22 },
      { header: "Collab", key: "collabRef", width: 16 },
      { header: "Date création collab", key: "collabCreatedAt", width: 18 },
      { header: "Date maj collab", key: "collabUpdatedAt", width: 14 },
      { header: "Date publication", key: "collabPub", width: 14 },
      { header: "Statut collab", key: "collabStatut", width: 14 },
      { header: "Talent", key: "talent", width: 22 },
      { header: "Marque", key: "marque", width: 22 },
      { header: "Client devis", key: "client", width: 28 },
      { header: "Titre", key: "titre", width: 42 },
      { header: "Nb factures actives", key: "nbFacturesActives", width: 16 },
      { header: "Factures annulées", key: "facturesAnnulees", width: 22 },
    ];
    list.forEach((r, i) => ws.addRow({ n: i + 1, ...r }));
    ws.addRow({
      ref: "TOTAL",
      montant: r2(list.reduce((a, r) => a + r.montant, 0)),
      n: list.length,
    }).font = { bold: true };
    ws.getRow(1).font = { bold: true };
    ws.getColumn("montant").numFmt = money;
  }

  addSheet("POTENTIEL unique", rows);
  addSheet("Devis lies", devisLies);
  addSheet("Devis libres", devisLibres);
  addSheet("Collabs sans devis", sansDevis);

  // Vue collabs: uniquement collabs (liées via devis OU sans devis) — 1 ligne / collab
  const collabView = rows
    .filter((r) => r.collabRef)
    .map((r) => ({
      collabRef: r.collabRef,
      collabStatut: r.collabStatut,
      collabCreatedAt: r.collabCreatedAt,
      collabUpdatedAt: r.collabUpdatedAt,
      collabPub: r.collabPub,
      talent: r.talent,
      marque: r.marque,
      sourcePotentiel: r.source,
      refDevisOuCollab: r.ref,
      montantAFacturer: r.montant,
      dateEntree: r.dateEntree,
      nbFacturesActives: r.nbFacturesActives,
      facturesAnnulees: r.facturesAnnulees,
    }));
  // verify 1 per collab
  const cvDup = new Map<string, number>();
  for (const r of collabView) cvDup.set(r.collabRef, (cvDup.get(r.collabRef) || 0) + 1);
  const cvDups = [...cvDup.entries()].filter(([, c]) => c > 1);

  const sC = wb.addWorksheet("Collabs (1 ligne)");
  sC.columns = [
    { header: "#", key: "n", width: 5 },
    { header: "Collab", key: "collabRef", width: 16 },
    { header: "Statut", key: "collabStatut", width: 14 },
    { header: "Date création collab", key: "collabCreatedAt", width: 18 },
    { header: "Date maj collab", key: "collabUpdatedAt", width: 14 },
    { header: "Date publication", key: "collabPub", width: 14 },
    { header: "Talent", key: "talent", width: 22 },
    { header: "Marque", key: "marque", width: 22 },
    { header: "Source", key: "sourcePotentiel", width: 18 },
    { header: "Réf devis si lié", key: "refDevisOuCollab", width: 16 },
    { header: "Montant à facturer", key: "montantAFacturer", width: 16 },
    { header: "Date entrée", key: "dateEntree", width: 12 },
    { header: "Nb factures actives", key: "nbFacturesActives", width: 16 },
    { header: "Factures annulées", key: "facturesAnnulees", width: 22 },
  ];
  collabView
    .sort((a, b) => b.montantAFacturer - a.montantAFacturer)
    .forEach((r, i) => sC.addRow({ n: i + 1, ...r }));
  sC.addRow({
    collabRef: "TOTAL",
    montantAFacturer: r2(collabView.reduce((a, r) => a + r.montantAFacturer, 0)),
    n: collabView.length,
  }).font = { bold: true };
  sC.getRow(1).font = { bold: true };
  sC.getColumn("montantAFacturer").numFmt = money;

  const out = path.join(os.homedir(), "Desktop", "reste-non-facture.xlsx");
  await wb.xlsx.writeFile(out);

  console.log(
    JSON.stringify(
      {
        out,
        total,
        detail: {
          devisLies: { nb: devisLies.length, ht: r2(devisLies.reduce((a, r) => a + r.montant, 0)) },
          devisLibres: { nb: devisLibres.length, ht: r2(devisLibres.reduce((a, r) => a + r.montant, 0)) },
          collabsSansDevis: { nb: sansDevis.length, brut: r2(sansDevis.reduce((a, r) => a + r.montant, 0)) },
        },
        antiDoublon: {
          dupRefs,
          dupCollabs,
          cvDups,
          facLeak: facLeak.length,
          sommePartsOk:
            r2(
              devisLies.reduce((a, r) => a + r.montant, 0) +
                devisLibres.reduce((a, r) => a + r.montant, 0) +
                sansDevis.reduce((a, r) => a + r.montant, 0)
            ) === total,
        },
        skiTripLRP: skiTrip.map((r) => ({ ref: r.ref, ht: r.montant, titre: r.titre })),
        top10: rows.slice(0, 10).map((r) => ({
          source: r.source,
          ref: r.ref,
          collab: r.collabRef,
          created: r.collabCreatedAt || r.dateEntree,
          montant: r.montant,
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
