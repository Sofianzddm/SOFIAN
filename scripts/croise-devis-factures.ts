/**
 * Analyse poussée : croise le reste à facturer (devis + collabs)
 * avec toutes les factures actives pour détecter faux potentiels / doublons.
 */
import { PrismaClient } from "@prisma/client";
import ExcelJS from "exceljs";
import path from "path";
import os from "os";

const prisma = new PrismaClient();
const n = (v: unknown) => (v == null ? 0 : Number(v));
const r2 = (x: number) => Math.round(x * 100) / 100;
const isEur = (d?: string | null) => (d || "EUR").toUpperCase() === "EUR";
const fmt = (d?: Date | null) => (d ? d.toISOString().slice(0, 10) : "");

const RETIRE_COLLABS = new Set([
  "COL-2026-0018",
  "COL-2026-0093",
  "COL-2026-0043",
  "COL-2026-0241",
  "COL-2026-0273",
  "COL-2026-0245",
]);
const RETIRE_DEVIS_LIBRES = new Set([
  "D-2026-0095",
  "D-2026-0158",
  "D-2026-0093",
  "D-2026-0132",
  "D-2026-0359",
  "D-2026-0157",
]);

const MONTHS =
  /\b(janvier|fevrier|février|mars|avril|mai|juin|juillet|aout|août|septembre|octobre|novembre|decembre|décembre|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|20\d{2})\b/gi;

function norm(s: string | null | undefined) {
  return (s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function coreTitle(s: string | null | undefined) {
  return norm(s).replace(MONTHS, " ").replace(/\s+/g, " ").trim();
}

function tokens(s: string) {
  return new Set(
    s
      .split(" ")
      .map((t) => t.trim())
      .filter((t) => t.length >= 3 && !["glow", "agency", "avec", "pour", "des", "les", "une"].includes(t))
  );
}

function jaccard(a: Set<string>, b: Set<string>) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

function overlap(a: string, b: string) {
  if (!a || !b) return false;
  return a.includes(b) || b.includes(a);
}

type Fac = {
  reference: string;
  statut: string;
  ht: number;
  ttc: number;
  devise: string;
  titre: string;
  client: string;
  date: string;
  collabRef: string;
  collabId: string | null;
  marque: string;
  talent: string;
  factureRef: string;
  libre: boolean;
};

type Pot = {
  source: "DEVIS_LIE" | "DEVIS_LIBRE" | "COLLAB_SANS_DEVIS";
  ref: string;
  ht: number;
  ttc: number;
  titre: string;
  client: string;
  date: string;
  collabRef: string;
  collabId: string | null;
  collabStatut: string;
  marque: string;
  talent: string;
  signature: string;
  devisStatut: string;
};

type Match = {
  score: number;
  niveau: "FORT" | "MOYEN" | "FAIBLE";
  raisons: string[];
  fac: Fac;
};

function scoreMatch(p: Pot, f: Fac): Match | null {
  const raisons: string[] = [];
  let score = 0;

  // Même collab déjà facturée (ne devrait pas arriver dans le potentiel)
  if (p.collabId && f.collabId && p.collabId === f.collabId) {
    score += 100;
    raisons.push("même collabId");
  }
  if (p.collabRef && f.collabRef && p.collabRef === f.collabRef) {
    score += 100;
    raisons.push("même collab ref");
  }

  // Conversion explicite
  if (f.factureRef && norm(f.factureRef) === norm(p.ref)) {
    score += 100;
    raisons.push("factureRef = devis");
  }

  const sameHt = Math.abs(p.ht - f.ht) < 0.02;
  const sameTtc = Math.abs(p.ttc - f.ttc) < 0.02 && p.ttc > 0;
  const htAsTtc = Math.abs(p.ht - f.ttc) < 0.02 && p.ht > 0; // TTC saisi en HT côté devis?
  const ttcAsHt = Math.abs(p.ttc - f.ht) < 0.02 && f.ht > 0;

  if (sameHt) {
    score += 25;
    raisons.push("HT exact");
  }
  if (sameTtc) {
    score += 15;
    raisons.push("TTC exact");
  }
  if (htAsTtc) {
    score += 20;
    raisons.push("HT devis = TTC facture");
  }
  if (ttcAsHt) {
    score += 10;
    raisons.push("TTC devis = HT facture");
  }

  const pClient = norm(p.client);
  const pMarque = norm(p.marque);
  const fClient = norm(f.client);
  const fMarque = norm(f.marque);

  if (pClient && fClient && (pClient === fClient || overlap(pClient, fClient))) {
    score += 30;
    raisons.push("client identique/proche");
  }
  if (pMarque && fMarque && (pMarque === fMarque || overlap(pMarque, fMarque))) {
    score += 25;
    raisons.push("marque identique/proche");
  }
  if (pMarque && fClient && (overlap(pMarque, fClient) || overlap(fClient, pMarque))) {
    score += 20;
    raisons.push("marque ↔ client facture");
  }
  if (pClient && fMarque && (overlap(pClient, fMarque) || overlap(fMarque, pClient))) {
    score += 20;
    raisons.push("client devis ↔ marque facture");
  }

  const pTalent = norm(p.talent);
  const fTalent = norm(f.talent);
  if (pTalent && fTalent && pTalent === fTalent) {
    score += 25;
    raisons.push("même talent");
  }

  const pCore = coreTitle(p.titre);
  const fCore = coreTitle(f.titre);
  const sim = jaccard(tokens(pCore), tokens(fCore));
  if (pCore && fCore && (pCore === fCore || overlap(pCore, fCore))) {
    score += 35;
    raisons.push("titre cœur identique (hors mois)");
  } else if (sim >= 0.5) {
    score += 25;
    raisons.push(`titre similaire (${Math.round(sim * 100)}%)`);
  } else if (sim >= 0.3) {
    score += 12;
    raisons.push(`titre partiel (${Math.round(sim * 100)}%)`);
  }

  // Prénom talent dans titre facture libre
  if (pTalent && !fTalent) {
    const prenom = pTalent.split(" ")[0];
    if (prenom && prenom.length >= 3 && norm(f.titre).includes(prenom)) {
      score += 15;
      raisons.push("prénom talent dans titre facture");
    }
  }

  if (score < 40) return null;
  // Exiger au moins un ancrage montant OU collab pour éviter bruit
  const hasAmount =
    sameHt || sameTtc || htAsTtc || ttcAsHt || raisons.some((r) => r.startsWith("même collab"));
  if (!hasAmount && score < 70) return null;

  const niveau: Match["niveau"] =
    score >= 80 ? "FORT" : score >= 55 ? "MOYEN" : "FAIBLE";

  return { score, niveau, raisons, fac: f };
}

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
      documents: {
        select: {
          type: true,
          reference: true,
          statut: true,
          montantHT: true,
          montantTTC: true,
          titre: true,
          clientNom: true,
          dateDocument: true,
          dateEmission: true,
          factureRef: true,
          devise: true,
          signatureStatus: true,
          collaborationId: true,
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
      montantTTC: true,
      devise: true,
      collaborationId: true,
      titre: true,
      clientNom: true,
      dateDocument: true,
      createdAt: true,
      statut: true,
      signatureStatus: true,
    },
  });

  const factures = await prisma.document.findMany({
    where: { type: "FACTURE", statut: { not: "ANNULE" } },
    select: {
      reference: true,
      factureRef: true,
      collaborationId: true,
      montantHT: true,
      montantTTC: true,
      devise: true,
      titre: true,
      clientNom: true,
      dateEmission: true,
      dateDocument: true,
      statut: true,
      collaboration: {
        select: {
          reference: true,
          marque: { select: { nom: true } },
          talent: { select: { prenom: true, nom: true } },
        },
      },
    },
  });

  const byId = new Map(collabs.map((c) => [c.id, c]));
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

  const hasDevisActif = (c: (typeof collabs)[0]) =>
    c.documents.some((d) => d.type === "DEVIS" && d.statut !== "ANNULE") ||
    c.quotes.some((q) => !["CANCELLED", "DECLINED"].includes(String(q.status)));

  // --- Potentiel (même logique que export-reste-non-facture-dates) ---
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
    if (d.collaborationId && !collab) continue;
    const key = d.collaborationId ? `COLLAB:${d.collaborationId}` : `LIBRE:${d.reference}`;
    const ht = n(d.montantHT);
    const prev = openByKey.get(key);
    if (!prev || ht > prev.ht) openByKey.set(key, { d, ht, collab });
  }

  const pots: Pot[] = [];
  const seenCollabIds = new Set<string>();

  for (const { d, ht, collab } of openByKey.values()) {
    if (collab) seenCollabIds.add(collab.id);
    pots.push({
      source: collab ? "DEVIS_LIE" : "DEVIS_LIBRE",
      ref: d.reference,
      ht,
      ttc: n(d.montantTTC),
      titre: d.titre || "",
      client: d.clientNom || collab?.marque?.nom || "",
      date: fmt(d.dateDocument || d.createdAt),
      collabRef: collab?.reference || "",
      collabId: collab?.id || null,
      collabStatut: collab?.statut || "",
      marque: collab?.marque?.nom || "",
      talent: collab
        ? `${collab.talent?.prenom ?? ""} ${collab.talent?.nom ?? ""}`.trim()
        : "",
      signature: d.signatureStatus || "",
      devisStatut: d.statut,
    });
  }

  for (const c of collabs) {
    if (facCollabIds.has(c.id) || RETIRE_COLLABS.has(c.reference)) continue;
    if (hasDevisActif(c)) continue;
    if (seenCollabIds.has(c.id)) continue;
    seenCollabIds.add(c.id);
    pots.push({
      source: "COLLAB_SANS_DEVIS",
      ref: c.reference,
      ht: n(c.montantBrut),
      ttc: 0,
      titre: "",
      client: c.marque?.nom || "",
      date: fmt(c.createdAt),
      collabRef: c.reference,
      collabId: c.id,
      collabStatut: c.statut,
      marque: c.marque?.nom || "",
      talent: `${c.talent?.prenom ?? ""} ${c.talent?.nom ?? ""}`.trim(),
      signature: "",
      devisStatut: "",
    });
  }

  // --- Factures index ---
  const facs: Fac[] = factures
    .filter((f) => isEur(f.devise))
    .map((f) => ({
      reference: f.reference,
      statut: f.statut,
      ht: n(f.montantHT),
      ttc: n(f.montantTTC),
      devise: f.devise || "EUR",
      titre: f.titre || "",
      client: f.clientNom || f.collaboration?.marque?.nom || "",
      date: fmt(f.dateEmission || f.dateDocument),
      collabRef: f.collaboration?.reference || "",
      collabId: f.collaborationId,
      marque: f.collaboration?.marque?.nom || "",
      talent: f.collaboration
        ? `${f.collaboration.talent?.prenom ?? ""} ${f.collaboration.talent?.nom ?? ""}`.trim()
        : "",
      factureRef: f.factureRef || "",
      libre: !f.collaborationId,
    }));

  // Index rapide par HT
  const facByHt = new Map<string, Fac[]>();
  for (const f of facs) {
    const k = f.ht.toFixed(2);
    if (!facByHt.has(k)) facByHt.set(k, []);
    facByHt.get(k)!.push(f);
  }
  const facByTtc = new Map<string, Fac[]>();
  for (const f of facs) {
    const k = f.ttc.toFixed(2);
    if (!facByTtc.has(k)) facByTtc.set(k, []);
    facByTtc.get(k)!.push(f);
  }

  type Row = Pot & {
    niveau: string;
    score: number;
    raisons: string;
    facRef: string;
    facStatut: string;
    facHt: number | "";
    facTtc: number | "";
    facClient: string;
    facTitre: string;
    facDate: string;
    facCollab: string;
    facTalent: string;
    facLibre: string;
    nbCandidats: number;
  };

  const rows: Row[] = [];
  for (const p of pots) {
    const candidates = new Map<string, Fac>();
    for (const f of facByHt.get(p.ht.toFixed(2)) || []) candidates.set(f.reference, f);
    if (p.ttc > 0) {
      for (const f of facByTtc.get(p.ttc.toFixed(2)) || []) candidates.set(f.reference, f);
      for (const f of facByHt.get(p.ttc.toFixed(2)) || []) candidates.set(f.reference, f);
    }
    for (const f of facByTtc.get(p.ht.toFixed(2)) || []) candidates.set(f.reference, f);
    // Aussi scanner factures même talent (même si montant différent) — limité
    if (p.talent) {
      for (const f of facs) {
        if (norm(f.talent) === norm(p.talent) && Math.abs(f.ht - p.ht) < 0.02) {
          candidates.set(f.reference, f);
        }
      }
    }
    // Client/marque overlap + même montant déjà couvert; pour titres proches sans montant on skip

    const matches: Match[] = [];
    for (const f of candidates.values()) {
      // Ne pas matcher une facture sur la même collab déjà exclue… on veut justement voir
      const m = scoreMatch(p, f);
      if (m) matches.push(m);
    }
    // Aussi: scan large si score élevé possible via titre+client sans être dans index montant
    // (cas rare montant différent) — skip pour perf/bruit

    matches.sort((a, b) => b.score - a.score);
    const best = matches[0];

    rows.push({
      ...p,
      niveau: best?.niveau || "AUCUN",
      score: best?.score || 0,
      raisons: best ? best.raisons.join(" | ") : "",
      facRef: best?.fac.reference || "",
      facStatut: best?.fac.statut || "",
      facHt: best ? best.fac.ht : "",
      facTtc: best ? best.fac.ttc : "",
      facClient: best?.fac.client || "",
      facTitre: best?.fac.titre || "",
      facDate: best?.fac.date || "",
      facCollab: best?.fac.collabRef || "",
      facTalent: best?.fac.talent || "",
      facLibre: best ? (best.fac.libre ? "oui" : "non") : "",
      nbCandidats: matches.length,
    });
  }

  // --- Doublons devis↔devis dans le potentiel ---
  type Pair = {
    a: string;
    b: string;
    htA: number;
    htB: number;
    titreA: string;
    titreB: string;
    clientA: string;
    clientB: string;
    raison: string;
  };
  const pairs: Pair[] = [];
  for (let i = 0; i < pots.length; i++) {
    for (let j = i + 1; j < pots.length; j++) {
      const a = pots[i];
      const b = pots[j];
      const raisons: string[] = [];
      if (Math.abs(a.ht - b.ht) < 0.02 && a.ht > 0) raisons.push("même HT");
      const sim = jaccard(tokens(coreTitle(a.titre)), tokens(coreTitle(b.titre)));
      if (sim >= 0.5 && a.titre && b.titre) raisons.push(`titre ~${Math.round(sim * 100)}%`);
      if (norm(a.client) && norm(a.client) === norm(b.client)) raisons.push("même client");
      if (norm(a.marque) && norm(a.marque) === norm(b.marque) && norm(a.talent) === norm(b.talent) && a.talent)
        raisons.push("même marque+talent");
      if (raisons.length >= 2 || (raisons.includes("même HT") && sim >= 0.4)) {
        pairs.push({
          a: a.ref,
          b: b.ref,
          htA: a.ht,
          htB: b.ht,
          titreA: a.titre || a.marque,
          titreB: b.titre || b.marque,
          clientA: a.client || a.marque,
          clientB: b.client || b.marque,
          raison: raisons.join(" | "),
        });
      }
    }
  }

  const forts = rows.filter((r) => r.niveau === "FORT").sort((a, b) => b.score - a.score || b.ht - a.ht);
  const moyens = rows.filter((r) => r.niveau === "MOYEN").sort((a, b) => b.score - a.score || b.ht - a.ht);
  const faibles = rows.filter((r) => r.niveau === "FAIBLE").sort((a, b) => b.score - a.score || b.ht - a.ht);
  const clean = rows.filter((r) => r.niveau === "AUCUN").sort((a, b) => b.ht - a.ht);

  const sum = (arr: Row[]) => r2(arr.reduce((a, r) => a + r.ht, 0));
  const totalPot = sum(rows);

  // Excel
  const wb = new ExcelJS.Workbook();
  const money = "#,##0.00";

  const s0 = wb.addWorksheet("Synthese");
  s0.columns = [
    { header: "Indicateur", key: "k", width: 70 },
    { header: "Nb", key: "nb", width: 8 },
    { header: "Montant HT", key: "m", width: 14 },
  ];
  const synth: Array<[string, number, number | string]> = [
    ["Potentiel total (reste à facturer net)", rows.length, totalPot],
    ["", 0, ""],
    ["SUSPECT FORT — très probable déjà facturé / doublon", forts.length, sum(forts)],
    ["SUSPECT MOYEN — à vérifier manuellement", moyens.length, sum(moyens)],
    ["SUSPECT FAIBLE — signal faible", faibles.length, sum(faibles)],
    ["CLEAN — aucun match facture pertinent", clean.length, sum(clean)],
    ["", 0, ""],
    ["Si on retire les FORT du potentiel →", forts.length, r2(totalPot - sum(forts))],
    ["Si on retire FORT + MOYEN →", forts.length + moyens.length, r2(totalPot - sum(forts) - sum(moyens))],
    ["", 0, ""],
    ["Doublons devis↔devis dans le potentiel", pairs.length, ""],
    ["Dont signés (signatureStatus=SIGNED)", rows.filter((r) => r.signature === "SIGNED").length, sum(rows.filter((r) => r.signature === "SIGNED"))],
  ];
  for (const [k, nb, m] of synth) {
    if (!k) {
      s0.addRow({});
      continue;
    }
    s0.addRow({ k, nb, m });
  }
  s0.getRow(1).font = { bold: true };
  s0.getColumn("m").numFmt = money;

  function addPotSheet(name: string, list: Row[]) {
    const ws = wb.addWorksheet(name.slice(0, 31));
    ws.columns = [
      { header: "#", key: "n", width: 5 },
      { header: "Niveau", key: "niveau", width: 10 },
      { header: "Score", key: "score", width: 8 },
      { header: "Raisons match", key: "raisons", width: 55 },
      { header: "Source", key: "source", width: 16 },
      { header: "Réf devis/collab", key: "ref", width: 16 },
      { header: "HT potentiel", key: "ht", width: 12 },
      { header: "TTC devis", key: "ttc", width: 12 },
      { header: "Titre devis", key: "titre", width: 40 },
      { header: "Client devis", key: "client", width: 24 },
      { header: "Marque", key: "marque", width: 20 },
      { header: "Talent", key: "talent", width: 20 },
      { header: "Collab", key: "collabRef", width: 14 },
      { header: "Statut collab", key: "collabStatut", width: 12 },
      { header: "Date devis", key: "date", width: 12 },
      { header: "Signature", key: "signature", width: 12 },
      { header: "→ Facture", key: "facRef", width: 14 },
      { header: "Fac statut", key: "facStatut", width: 10 },
      { header: "Fac HT", key: "facHt", width: 12 },
      { header: "Fac TTC", key: "facTtc", width: 12 },
      { header: "Fac client", key: "facClient", width: 24 },
      { header: "Fac titre", key: "facTitre", width: 40 },
      { header: "Fac date", key: "facDate", width: 12 },
      { header: "Fac collab", key: "facCollab", width: 14 },
      { header: "Fac talent", key: "facTalent", width: 20 },
      { header: "Fac libre?", key: "facLibre", width: 10 },
      { header: "Nb candidats", key: "nbCandidats", width: 12 },
    ];
    list.forEach((r, i) => ws.addRow({ n: i + 1, ...r }));
    ws.addRow({
      ref: "TOTAL",
      ht: sum(list),
      n: list.length,
    }).font = { bold: true };
    ws.getRow(1).font = { bold: true };
    ws.getColumn("ht").numFmt = money;
    ws.getColumn("ttc").numFmt = money;
    ws.getColumn("facHt").numFmt = money;
    ws.getColumn("facTtc").numFmt = money;
  }

  addPotSheet("SUSPECTS FORT", forts);
  addPotSheet("SUSPECTS MOYEN", moyens);
  addPotSheet("SUSPECTS FAIBLE", faibles);
  addPotSheet("CLEAN", clean);
  addPotSheet("TOUT potentiel+", rows.sort((a, b) => b.score - a.score || b.ht - a.ht));

  const sP = wb.addWorksheet("Doublons devis-devis");
  sP.columns = [
    { header: "#", key: "n", width: 5 },
    { header: "Devis/collab A", key: "a", width: 16 },
    { header: "Devis/collab B", key: "b", width: 16 },
    { header: "HT A", key: "htA", width: 12 },
    { header: "HT B", key: "htB", width: 12 },
    { header: "Titre A", key: "titreA", width: 40 },
    { header: "Titre B", key: "titreB", width: 40 },
    { header: "Client A", key: "clientA", width: 24 },
    { header: "Client B", key: "clientB", width: 24 },
    { header: "Raison", key: "raison", width: 40 },
  ];
  pairs.forEach((p, i) => sP.addRow({ n: i + 1, ...p }));
  sP.getRow(1).font = { bold: true };
  sP.getColumn("htA").numFmt = money;
  sP.getColumn("htB").numFmt = money;

  const out = path.join(os.homedir(), "Desktop", "croisement-devis-factures.xlsx");
  await wb.xlsx.writeFile(out);

  console.log(
    JSON.stringify(
      {
        out,
        totalPot,
        breakdown: {
          fort: { nb: forts.length, ht: sum(forts) },
          moyen: { nb: moyens.length, ht: sum(moyens) },
          faible: { nb: faibles.length, ht: sum(faibles) },
          clean: { nb: clean.length, ht: sum(clean) },
          apresRetraitFort: r2(totalPot - sum(forts)),
          apresRetraitFortMoyen: r2(totalPot - sum(forts) - sum(moyens)),
        },
        doublonsDevis: pairs.length,
        topFort: forts.slice(0, 25).map((r) => ({
          ref: r.ref,
          ht: r.ht,
          titre: r.titre || r.marque,
          fac: r.facRef,
          facHt: r.facHt,
          score: r.score,
          raisons: r.raisons,
        })),
        topMoyen: moyens.slice(0, 15).map((r) => ({
          ref: r.ref,
          ht: r.ht,
          titre: r.titre || r.marque,
          fac: r.facRef,
          score: r.score,
          raisons: r.raisons,
        })),
        pairs: pairs.slice(0, 20),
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
