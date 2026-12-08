/**
 * Audit hyper poussé : vérifier que le pipeline ~650k non facturé
 * n'est pas déjà couvert par des factures (liées, libres, EXT).
 */
import { PrismaClient } from "@prisma/client";
import ExcelJS from "exceljs";
import path from "path";
import os from "os";

const prisma = new PrismaClient();
const n = (v: unknown) => (v == null ? 0 : Number(v));
const r2 = (x: number) => Math.round(x * 100) / 100;
const fmt = (d?: Date | null) => (d ? d.toISOString().slice(0, 10) : "");

const RETIRE = new Set([
  "COL-2026-0018",
  "COL-2026-0093",
  "COL-2026-0043",
  "COL-2026-0241",
  "COL-2026-0273",
  "COL-2026-0245",
  "COL-2026-001",
  "COL-2026-0025",
]);

const MONTHS =
  /\b(janvier|fevrier|février|mars|avril|mai|juin|juillet|aout|août|septembre|octobre|novembre|decembre|décembre|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|20\d{2})\b/gi;

function norm(s: string | null | undefined) {
  return (s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9@\/]+/g, " ")
    .trim();
}

function tokens(s: string) {
  const stop = new Set([
    "glow", "agency", "campagne", "influence", "avec", "pour", "des", "les", "the", "and",
    "nom", "compte", "attention", "collaboration", "facture", "devis", "au", "de", "la",
    "le", "du", "une", "sur", "x", "po", "sas", "ltd", "llc", "inc", "group", "france",
    "paris", "beauty", "products", "gmbh", "bv", "srl", "int",
  ]);
  return [
    ...new Set(
      s
        .split(" ")
        .map((t) => t.replace(/^@/, ""))
        .filter((t) => t.length >= 3 && !stop.has(t) && !/^\d+$/.test(t))
    ),
  ];
}

function jaccard(a: string[], b: string[]) {
  if (!a.length || !b.length) return 0;
  const A = new Set(a);
  const B = new Set(b);
  let i = 0;
  for (const x of A) if (B.has(x)) i++;
  return i / (A.size + B.size - i);
}

function overlap(a: string, b: string) {
  return !!a && !!b && (a.includes(b) || b.includes(a));
}

function brandParts(marque: string) {
  const stop = new Set(["paris", "france", "beauty", "group", "llc", "ltd", "sa", "sas", "inc", "the", "de", "la", "le", "co", "company", "limited", "products", "gmbh", "international"]);
  return tokens(marque).filter((t) => t.length >= 3 && !stop.has(t));
}

function coreTitle(s: string) {
  return norm(s).replace(MONTHS, " ").replace(/\s+/g, " ").trim();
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
  libre: boolean;
  collabRef: string | null;
  blob: string;
  toks: string[];
  titreCore: string;
};

type Pot = {
  kind: "COLLAB_SANS_FAC" | "RESTE_PARTIEL" | "ECHEANCE_LIBRE";
  ref: string;
  brut: number;
  dejaFac: number;
  reste: number;
  statut: string;
  talent: string;
  prenom: string;
  nom: string;
  ig: string;
  marque: string;
  created: string;
  isLongTerme: boolean;
  devisTitres: string[];
  devisRefs: string[];
  devisClients: string[];
  note: string;
};

type Hit = {
  fac: Fac;
  score: number;
  reasons: string[];
  amountOk: boolean;
  brandOk: boolean;
  talentOk: boolean;
  titleOk: boolean;
};

async function main() {
  const collabs = await prisma.collaboration.findMany({
    where: { statut: { not: "PERDU" } },
    select: {
      id: true,
      reference: true,
      statut: true,
      montantBrut: true,
      createdAt: true,
      isLongTerme: true,
      talent: { select: { prenom: true, nom: true, instagram: true } },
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
          dateEmission: true,
          devise: true,
          factureRef: true,
          notes: true,
          lignes: true,
        },
      },
      quotes: {
        select: {
          invoiceId: true,
          status: true,
          invoice: {
            select: {
              type: true,
              statut: true,
              reference: true,
              montantHT: true,
              titre: true,
            },
          },
        },
      },
    },
  });

  const allFacDocs = await prisma.document.findMany({
    where: { type: "FACTURE", statut: { not: "ANNULE" } },
    select: {
      reference: true,
      statut: true,
      montantHT: true,
      montantTTC: true,
      devise: true,
      titre: true,
      clientNom: true,
      dateEmission: true,
      collaborationId: true,
      notes: true,
      lignes: true,
      factureRef: true,
      collaboration: {
        select: {
          reference: true,
          marque: { select: { nom: true } },
          talent: { select: { prenom: true, nom: true, instagram: true } },
        },
      },
    },
  });

  const facs: Fac[] = allFacDocs.map((f) => {
    const lignesText = Array.isArray(f.lignes)
      ? (f.lignes as any[])
          .map((l) => [l?.description, l?.titre, l?.label, l?.nom].filter(Boolean).join(" "))
          .join(" ")
      : typeof f.lignes === "string"
        ? f.lignes
        : "";
    const blob = norm(
      `${f.titre || ""} ${f.clientNom || ""} ${f.notes || ""} ${lignesText} ${f.collaboration?.marque?.nom || ""} ${f.collaboration?.talent?.prenom || ""} ${f.collaboration?.talent?.nom || ""} ${f.collaboration?.talent?.instagram || ""}`
    );
    return {
      reference: f.reference,
      statut: f.statut,
      ht: n(f.montantHT),
      ttc: n(f.montantTTC),
      devise: (f.devise || "EUR").toUpperCase(),
      titre: f.titre || "",
      client: f.clientNom || f.collaboration?.marque?.nom || "",
      date: fmt(f.dateEmission),
      libre: !f.collaborationId,
      collabRef: f.collaboration?.reference || null,
      blob,
      toks: tokens(blob),
      titreCore: coreTitle(f.titre || ""),
    };
  });

  // Index by amount
  const byHt = new Map<string, Fac[]>();
  const byTtc = new Map<string, Fac[]>();
  for (const f of facs) {
    const hk = f.ht.toFixed(2);
    const tk = f.ttc.toFixed(2);
    if (!byHt.has(hk)) byHt.set(hk, []);
    byHt.get(hk)!.push(f);
    if (!byTtc.has(tk)) byTtc.set(tk, []);
    byTtc.get(tk)!.push(f);
  }

  const pots: Pot[] = [];

  // A) Collabs sans facture active
  for (const c of collabs) {
    if (RETIRE.has(c.reference)) continue;
    const facDoc = c.documents.some((d) => d.type === "FACTURE" && d.statut !== "ANNULE");
    const facQuote = c.quotes.some(
      (q) => q.invoiceId && q.invoice?.type === "FACTURE" && q.invoice.statut !== "ANNULE"
    );
    if (facDoc || facQuote) continue;

    const devis = c.documents.filter((d) => d.type === "DEVIS" && d.statut !== "ANNULE");
    pots.push({
      kind: "COLLAB_SANS_FAC",
      ref: c.reference,
      brut: n(c.montantBrut),
      dejaFac: 0,
      reste: n(c.montantBrut),
      statut: c.statut,
      talent: `${c.talent?.prenom ?? ""} ${c.talent?.nom ?? ""}`.trim(),
      prenom: c.talent?.prenom || "",
      nom: c.talent?.nom || "",
      ig: (c.talent?.instagram || "").replace(/^@/, ""),
      marque: c.marque?.nom || "",
      created: fmt(c.createdAt),
      isLongTerme: c.isLongTerme,
      devisTitres: devis.map((d) => d.titre || "").filter(Boolean),
      devisRefs: devis.map((d) => d.reference),
      devisClients: devis.map((d) => d.clientNom || "").filter(Boolean),
      note: "",
    });
  }

  // B) Partiels LT connus
  for (const ref of ["COL-2026-0253", "COL-2026-0062", "COL-2026-0184"]) {
    const c = collabs.find((x) => x.reference === ref);
    if (!c) continue;
    const facHt = r2(
      c.documents
        .filter((d) => d.type === "FACTURE" && d.statut !== "ANNULE")
        .reduce((a, d) => a + n(d.montantHT), 0)
    );
    const brut = n(c.montantBrut);
    const reste = r2(Math.max(0, brut - facHt));
    if (reste <= 0) continue;
    const devis = c.documents.filter((d) => d.type === "DEVIS" && d.statut !== "ANNULE");
    pots.push({
      kind: "RESTE_PARTIEL",
      ref: c.reference,
      brut,
      dejaFac: facHt,
      reste,
      statut: c.statut,
      talent: `${c.talent?.prenom ?? ""} ${c.talent?.nom ?? ""}`.trim(),
      prenom: c.talent?.prenom || "",
      nom: c.talent?.nom || "",
      ig: (c.talent?.instagram || "").replace(/^@/, ""),
      marque: c.marque?.nom || "",
      created: fmt(c.createdAt),
      isLongTerme: c.isLongTerme,
      devisTitres: devis.map((d) => d.titre || "").filter(Boolean),
      devisRefs: devis.map((d) => d.reference),
      devisClients: devis.map((d) => d.clientNom || "").filter(Boolean),
      note: `déjà facturé lié ${facHt}`,
    });
  }

  // C) Échéanciers libres incomplets (orphelins)
  const echeances: Pot[] = [
    {
      kind: "ECHEANCE_LIBRE",
      ref: "SERIE-SAMSUNG-ROY-6/6",
      brut: 94000.02,
      dejaFac: 78333.35,
      reste: 15666.67,
      statut: "ECHEANCE",
      talent: "Roy Zamora",
      prenom: "Roy",
      nom: "Zamora",
      ig: "royzafr",
      marque: "Samsung",
      created: "",
      isLongTerme: true,
      devisTitres: ["Samsung X @royzafr Echéance"],
      devisRefs: [],
      devisClients: ["WE ARE SOCIAL"],
      note: "manque 6/6 — 5 échéances libres déjà émises",
    },
    {
      kind: "ECHEANCE_LIBRE",
      ref: "SERIE-SAMSUNG-EMMA-2-5/5",
      brut: 36000,
      dejaFac: 7200,
      reste: 28800,
      statut: "ECHEANCE",
      talent: "Emma Hidalgo",
      prenom: "Emma",
      nom: "Hidalgo",
      ig: "",
      marque: "Samsung",
      created: "",
      isLongTerme: true,
      devisTitres: ["Emma x Samsung - Année 2026"],
      devisRefs: [],
      devisClients: ["VISEO"],
      note: "seul 1/5 libre F-0352",
    },
    {
      kind: "ECHEANCE_LIBRE",
      ref: "SERIE-OGX-MANON-2-3/3",
      brut: 25500,
      dejaFac: 8500,
      reste: 17000,
      statut: "ECHEANCE",
      talent: "Manon Delsol",
      prenom: "Manon",
      nom: "Delsol",
      ig: "manondelsolll",
      marque: "OGX",
      created: "",
      isLongTerme: true,
      devisTitres: ["OGX X @manondelsolll"],
      devisRefs: [],
      devisClients: ["BURSON GROUP"],
      note: "seul 1/3 libre F-0287",
    },
  ];
  pots.push(...echeances);

  function scoreAgainst(p: Pot, f: Fac): Hit | null {
    // skip invoice already on same collab for partials (we're looking for EXTRA coverage)
    if (p.kind !== "ECHEANCE_LIBRE" && f.collabRef === p.ref) return null;

    const reasons: string[] = [];
    let score = 0;
    let amountOk = false;
    let brandOk = false;
    let talentOk = false;
    let titleOk = false;

    const reste = p.reste;
    const brut = p.brut;

    // Amount
    if (reste > 0 && Math.abs(f.ht - reste) < 0.05) {
      score += 35;
      amountOk = true;
      reasons.push("HT=reste");
    } else if (brut > 0 && Math.abs(f.ht - brut) < 0.05) {
      score += 30;
      amountOk = true;
      reasons.push("HT=brut");
    } else if (reste > 0 && Math.abs(f.ttc - reste) < 0.05) {
      score += 22;
      amountOk = true;
      reasons.push("TTC=reste");
    } else if (brut > 0 && Math.abs(f.ttc - brut) < 0.05) {
      score += 18;
      amountOk = true;
      reasons.push("TTC=brut");
    } else if (p.dejaFac > 0 && Math.abs(f.ht - (brut - p.dejaFac)) < 0.05) {
      score += 25;
      amountOk = true;
      reasons.push("HT=reste calculé");
    }

    // Brand
    const bParts = brandParts(norm(p.marque));
    const clientN = norm(f.client);
    if (bParts.length) {
      if (bParts.some((t) => clientN.includes(t)) || overlap(norm(p.marque), clientN)) {
        score += 40;
        brandOk = true;
        reasons.push("marque↔client");
      } else if (bParts.some((t) => t.length >= 4 && f.blob.includes(t))) {
        score += 32;
        brandOk = true;
        reasons.push("marque dans facture");
      }
    }
    for (const dc of p.devisClients) {
      if (dc && overlap(norm(dc), clientN)) {
        score += 25;
        brandOk = true;
        reasons.push("client devis↔fac");
        break;
      }
    }

    // Talent
    const ig = norm(p.ig).replace(/^@/, "");
    const prenom = norm(p.prenom);
    const nom = norm(p.nom);
    if (ig && ig.length >= 3 && f.blob.includes(ig)) {
      score += 35;
      talentOk = true;
      reasons.push("instagram");
    } else if (prenom.length >= 4 && nom.length >= 3 && f.blob.includes(prenom) && f.blob.includes(nom)) {
      score += 30;
      talentOk = true;
      reasons.push("prénom+nom");
    } else if (prenom.length >= 5 && f.blob.includes(prenom)) {
      score += 12;
      reasons.push("prénom seul");
    }

    // Title devis ↔ facture
    for (const dt of p.devisTitres) {
      const core = coreTitle(dt);
      if (core.length < 8) continue;
      const sim = jaccard(tokens(core), tokens(f.titreCore));
      if (core === f.titreCore || overlap(core, f.titreCore) || sim >= 0.55) {
        score += 40;
        titleOk = true;
        reasons.push(`titre devis≈fac (${Math.round(sim * 100)}%)`);
      } else if (sim >= 0.35) {
        score += 15;
        reasons.push(`titre~${Math.round(sim * 100)}%`);
      }
    }

    // Synthetic title talent x marque
    const synthetic = coreTitle(`${p.prenom} x ${p.marque}`);
    if (synthetic.length >= 8) {
      const sim = jaccard(tokens(synthetic), tokens(f.titreCore));
      if (sim >= 0.5 || overlap(synthetic, f.titreCore)) {
        score += 25;
        titleOk = true;
        reasons.push("titre synthétique≈fac");
      }
    }

    // Gate
    const keep =
      (amountOk && brandOk && talentOk) ||
      (amountOk && brandOk && titleOk) ||
      (amountOk && talentOk && titleOk) ||
      (brandOk && talentOk && titleOk) ||
      (amountOk && brandOk) ||
      (brandOk && talentOk && score >= 70) ||
      (titleOk && amountOk) ||
      (titleOk && brandOk && talentOk);

    if (!keep || score < 55) return null;
    return { fac: f, score, reasons, amountOk, brandOk, talentOk, titleOk };
  }

  type Row = Pot & {
    verdict: "DEJA_FACTURE_PROBABLE" | "SUSPECT_FORT" | "SUSPECT_MOYEN" | "CLEAN";
    bestScore: number;
    bestFac: string;
    bestFacHt: number | "";
    bestFacTitre: string;
    bestFacClient: string;
    bestFacLibre: string;
    bestFacCollab: string;
    bestReasons: string;
    nbHits: number;
    allHits: string;
  };

  const rows: Row[] = [];

  for (const p of pots) {
    const candidates = new Map<string, Fac>();

    // by amount
    for (const amt of [p.reste, p.brut]) {
      if (amt <= 0) continue;
      for (const f of byHt.get(amt.toFixed(2)) || []) candidates.set(f.reference, f);
      for (const f of byTtc.get(amt.toFixed(2)) || []) candidates.set(f.reference, f);
    }

    // by talent ig / prenom scan on libres + all (limited)
    const ig = norm(p.ig).replace(/^@/, "");
    const prenom = norm(p.prenom);
    const bParts = brandParts(norm(p.marque));
    for (const f of facs) {
      if (candidates.has(f.reference)) continue;
      const talentHit =
        (ig && ig.length >= 3 && f.blob.includes(ig)) ||
        (prenom.length >= 5 && f.blob.includes(prenom));
      const brandHit = bParts.some((t) => t.length >= 4 && f.blob.includes(t));
      if (talentHit && brandHit) candidates.set(f.reference, f);
      // also devis title overlap
      for (const dt of p.devisTitres) {
        const core = coreTitle(dt);
        if (core.length >= 10 && (overlap(core, f.titreCore) || jaccard(tokens(core), tokens(f.titreCore)) >= 0.5)) {
          candidates.set(f.reference, f);
        }
      }
    }

    const hits: Hit[] = [];
    for (const f of candidates.values()) {
      const h = scoreAgainst(p, f);
      if (h) hits.push(h);
    }
    hits.sort((a, b) => b.score - a.score);
    const best = hits[0];

    let verdict: Row["verdict"] = "CLEAN";
    if (best) {
      if (best.amountOk && best.brandOk && best.talentOk) verdict = "DEJA_FACTURE_PROBABLE";
      else if (best.amountOk && best.brandOk && best.titleOk) verdict = "DEJA_FACTURE_PROBABLE";
      else if (best.score >= 90 && best.brandOk && best.talentOk) verdict = "DEJA_FACTURE_PROBABLE";
      else if (best.score >= 75) verdict = "SUSPECT_FORT";
      else verdict = "SUSPECT_MOYEN";
    }

    rows.push({
      ...p,
      verdict,
      bestScore: best?.score || 0,
      bestFac: best?.fac.reference || "",
      bestFacHt: best ? best.fac.ht : "",
      bestFacTitre: best?.fac.titre || "",
      bestFacClient: best?.fac.client || "",
      bestFacLibre: best ? (best.fac.libre ? "oui" : "non") : "",
      bestFacCollab: best?.fac.collabRef || "",
      bestReasons: best ? best.reasons.join(" | ") : "",
      nbHits: hits.length,
      allHits: hits
        .slice(0, 5)
        .map(
          (h) =>
            `${h.fac.reference}(${h.score}) ${h.fac.ht}€ ${h.reasons.join(",")}`
        )
        .join(" || "),
    });
  }

  // Manual overrides / second pass for known false friends will be in excel review
  // Enrich: for DEJA_FACTURE_PROBABLE, verify not matching a DIFFERENT collab's invoice only

  const deja = rows.filter((r) => r.verdict === "DEJA_FACTURE_PROBABLE");
  const fort = rows.filter((r) => r.verdict === "SUSPECT_FORT");
  const moyen = rows.filter((r) => r.verdict === "SUSPECT_MOYEN");
  const clean = rows.filter((r) => r.verdict === "CLEAN");

  const sumReste = (arr: Row[]) => r2(arr.reduce((a, r) => a + r.reste, 0));

  // Deep dump top 40 clean by amount for manual - also check if ANY same brand+talent invoice exists regardless of amount
  const softBrandTalent: Array<{
    ref: string;
    reste: number;
    marque: string;
    talent: string;
    facs: string;
    sumFacSameBrandTalent: number;
  }> = [];

  for (const r of rows.filter((x) => x.kind === "COLLAB_SANS_FAC" || x.kind === "RESTE_PARTIEL")) {
    const ig = norm(r.ig).replace(/^@/, "");
    const prenom = norm(r.prenom);
    const bParts = brandParts(norm(r.marque));
    const same = facs.filter((f) => {
      const brand = bParts.some((t) => f.blob.includes(t)) || overlap(norm(r.marque), norm(f.client));
      const talent =
        (ig && ig.length >= 3 && f.blob.includes(ig)) ||
        (prenom.length >= 4 && f.blob.includes(prenom));
      return brand && talent;
    });
    if (same.length) {
      softBrandTalent.push({
        ref: r.ref,
        reste: r.reste,
        marque: r.marque,
        talent: r.talent,
        facs: same.map((f) => `${f.reference} ${f.ht}€ [${f.libre ? "L" : f.collabRef}] ${f.titre}`).join(" || "),
        sumFacSameBrandTalent: r2(same.reduce((a, f) => a + f.ht, 0)),
      });
    }
  }

  // Excel
  const wb = new ExcelJS.Workbook();
  const money = "#,##0.00";

  const s0 = wb.addWorksheet("Synthese");
  s0.columns = [
    { header: "Indicateur", key: "k", width: 75 },
    { header: "Nb", key: "nb", width: 8 },
    { header: "Reste €", key: "m", width: 14 },
  ];
  const totalPipeline = sumReste(rows);
  [
    ["Pipeline audité (collabs sans fac + partiels + échéances)", rows.length, totalPipeline],
    ["DEJA_FACTURE_PROBABLE → à RETIRER du 650k", deja.length, sumReste(deja)],
    ["SUSPECT_FORT → vérifier avant de compter", fort.length, sumReste(fort)],
    ["SUSPECT_MOYEN", moyen.length, sumReste(moyen)],
    ["CLEAN → aucun match solide trouvé", clean.length, sumReste(clean)],
    ["", 0, ""],
    ["Pipeline net si on retire DEJA_FACTURE_PROBABLE", deja.length, r2(totalPipeline - sumReste(deja))],
    ["Pipeline net si on retire DEJA + SUSPECT_FORT", deja.length + fort.length, r2(totalPipeline - sumReste(deja) - sumReste(fort))],
    ["Collabs avec AU MOINS 1 facture même marque+talent (tout montant)", softBrandTalent.length, r2(softBrandTalent.reduce((a, x) => a + x.reste, 0))],
  ].forEach((r) => s0.addRow({ k: r[0], nb: r[1], m: r[2] }));
  s0.getRow(1).font = { bold: true };
  s0.getColumn("m").numFmt = money;

  function addSheet(name: string, list: Row[]) {
    const ws = wb.addWorksheet(name.slice(0, 31));
    ws.columns = [
      { header: "#", key: "n", width: 5 },
      { header: "Verdict", key: "verdict", width: 22 },
      { header: "Score", key: "bestScore", width: 8 },
      { header: "Kind", key: "kind", width: 16 },
      { header: "Réf", key: "ref", width: 22 },
      { header: "Reste", key: "reste", width: 12 },
      { header: "Brut", key: "brut", width: 12 },
      { header: "Déjà fac", key: "dejaFac", width: 12 },
      { header: "Statut", key: "statut", width: 14 },
      { header: "LT?", key: "isLongTerme", width: 6 },
      { header: "Talent", key: "talent", width: 20 },
      { header: "IG", key: "ig", width: 16 },
      { header: "Marque", key: "marque", width: 22 },
      { header: "Créée", key: "created", width: 12 },
      { header: "Devis", key: "devisRefs", width: 20 },
      { header: "Titres devis", key: "devisTitres", width: 40 },
      { header: "→ Facture", key: "bestFac", width: 14 },
      { header: "Fac HT", key: "bestFacHt", width: 12 },
      { header: "Fac libre?", key: "bestFacLibre", width: 10 },
      { header: "Fac collab", key: "bestFacCollab", width: 14 },
      { header: "Fac client", key: "bestFacClient", width: 26 },
      { header: "Fac titre", key: "bestFacTitre", width: 45 },
      { header: "Raisons", key: "bestReasons", width: 50 },
      { header: "Nb hits", key: "nbHits", width: 8 },
      { header: "Top hits", key: "allHits", width: 60 },
      { header: "Note", key: "note", width: 30 },
    ];
    list
      .sort((a, b) => b.bestScore - a.bestScore || b.reste - a.reste)
      .forEach((r, i) =>
        ws.addRow({
          n: i + 1,
          ...r,
          devisRefs: r.devisRefs.join(", "),
          devisTitres: r.devisTitres.join(" | "),
          isLongTerme: r.isLongTerme ? "oui" : "non",
        })
      );
    ws.addRow({
      ref: "TOTAL",
      reste: sumReste(list),
      brut: r2(list.reduce((a, r) => a + r.brut, 0)),
      n: list.length,
    }).font = { bold: true };
    ws.getRow(1).font = { bold: true };
    ["reste", "brut", "dejaFac", "bestFacHt"].forEach((c) => (ws.getColumn(c).numFmt = money));
  }

  addSheet("DEJA FACTURE probable", deja);
  addSheet("SUSPECT FORT", fort);
  addSheet("SUSPECT MOYEN", moyen);
  addSheet("CLEAN", clean);
  addSheet("TOUT pipeline", rows);

  const sS = wb.addWorksheet("Meme marque+talent (soft)");
  sS.columns = [
    { header: "#", key: "n", width: 5 },
    { header: "Collab", key: "ref", width: 16 },
    { header: "Reste pipeline", key: "reste", width: 14 },
    { header: "Marque", key: "marque", width: 20 },
    { header: "Talent", key: "talent", width: 20 },
    { header: "Sum fac même marque+talent", key: "sumFacSameBrandTalent", width: 18 },
    { header: "Factures", key: "facs", width: 80 },
  ];
  softBrandTalent
    .sort((a, b) => b.reste - a.reste)
    .forEach((r, i) => sS.addRow({ n: i + 1, ...r }));
  sS.getRow(1).font = { bold: true };
  sS.getColumn("reste").numFmt = money;
  sS.getColumn("sumFacSameBrandTalent").numFmt = money;

  const out = path.join(os.homedir(), "Desktop", "audit-650k-non-facture.xlsx");
  await wb.xlsx.writeFile(out);

  console.log(
    JSON.stringify(
      {
        out,
        totalPipeline,
        breakdown: {
          deja: { nb: deja.length, reste: sumReste(deja), items: deja.map((r) => ({ ref: r.ref, reste: r.reste, fac: r.bestFac, ht: r.bestFacHt, titre: r.bestFacTitre, score: r.bestScore, reasons: r.bestReasons, kind: r.kind })) },
          fort: { nb: fort.length, reste: sumReste(fort), items: fort.map((r) => ({ ref: r.ref, reste: r.reste, marque: r.marque, talent: r.talent, fac: r.bestFac, titre: r.bestFacTitre, score: r.bestScore, reasons: r.bestReasons })) },
          moyen: { nb: moyen.length, reste: sumReste(moyen) },
          clean: { nb: clean.length, reste: sumReste(clean) },
        },
        netSiRetireDeja: r2(totalPipeline - sumReste(deja)),
        netSiRetireDejaEtFort: r2(totalPipeline - sumReste(deja) - sumReste(fort)),
        softBrandTalentTop: softBrandTalent
          .filter((x) => x.sumFacSameBrandTalent > 0)
          .sort((a, b) => b.reste - a.reste)
          .slice(0, 30),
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
