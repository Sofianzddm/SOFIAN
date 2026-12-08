/**
 * Rebuild du ~798k reste-à-facturer et classification CERTAIN / PROBABLE / DOUTE / SORTIR
 */
import { PrismaClient } from "@prisma/client";
import { writeFileSync } from "fs";

const prisma = new PrismaClient();
const n = (v: unknown) => (v == null ? 0 : Number(v));
const r2 = (x: number) => Math.round(x * 100) / 100;

const RETIRE_COLLAB = new Set([
  "COL-2026-0241", // Alo
  "COL-2026-0025", // Yves Rocher libres 28k
  "COL-2026-0273", // Wero
  "COL-2026-0245", // Typology
  "COL-2026-0093", // Email Diamant
  "COL-2026-0018",
  "COL-2026-0043",
  "COL-2026-0154", // A-Qui-S (user)
]);

function norm(s: string) {
  return (s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/https?:\/\/|www\.|instagram\.com\/|@/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
function tokens(s: string) {
  const stop = new Set([
    "campagne", "influence", "prestation", "facture", "externe", "janvier", "fevrier",
    "mars", "avril", "mai", "juin", "juillet", "aout", "septembre", "octobre", "novembre",
    "decembre", "pour", "avec", "attention", "compte", "nom", "ltd", "limited", "gmbh",
    "inc", "sas", "sarl", "group", "agence", "paris", "france", "the", "and", "de", "du",
    "des", "la", "le", "les", "un", "une", "x",
  ]);
  return new Set(norm(s).split(" ").filter((t) => t.length >= 3 && !stop.has(t)));
}

type Row = {
  source: string;
  ref: string;
  montant: number;
  collabRef: string | null;
  statut: string;
  marque: string;
  talent: string;
  prenom: string;
  nom: string;
  ig: string;
  titre: string;
  client: string;
  created: string;
  verdict: string;
  reason: string;
  matchedFac: string;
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
      marque: { select: { nom: true } },
      talent: { select: { prenom: true, nom: true, instagram: true } },
      documents: {
        select: {
          reference: true,
          type: true,
          statut: true,
          montantHT: true,
          dateEmission: true,
          titre: true,
          clientNom: true,
        },
      },
      quotes: {
        select: {
          invoice: { select: { reference: true, type: true, statut: true, montantHT: true } },
        },
      },
    },
  });

  const allFacs = await prisma.document.findMany({
    where: { type: "FACTURE", statut: { not: "ANNULE" } },
    select: {
      reference: true,
      statut: true,
      montantHT: true,
      titre: true,
      clientNom: true,
      dateEmission: true,
      datePaiement: true,
      collaborationId: true,
      collaboration: {
        select: {
          reference: true,
          marque: { select: { nom: true } },
          talent: { select: { prenom: true, nom: true, instagram: true } },
        },
      },
      transactionMatches: { select: { montant: true } },
    },
  });

  const allDevis = await prisma.document.findMany({
    where: { type: "DEVIS", statut: { not: "ANNULE" } },
    select: {
      reference: true,
      statut: true,
      montantHT: true,
      titre: true,
      clientNom: true,
      dateEmission: true,
      collaborationId: true,
      collaboration: {
        select: {
          reference: true,
          statut: true,
          montantBrut: true,
          createdAt: true,
          marque: { select: { nom: true } },
          talent: { select: { prenom: true, nom: true, instagram: true } },
        },
      },
    },
  });

  // Quotes with invoice conversion
  const quotesInvoiced = await prisma.quote.findMany({
    where: { invoiceId: { not: null } },
    select: {
      reference: true,
      invoice: { select: { type: true, statut: true, reference: true } },
    },
  });
  const devisHasInvoice = new Set<string>();
  for (const q of quotesInvoiced) {
    if (q.invoice && q.invoice.type === "FACTURE" && q.invoice.statut !== "ANNULE") {
      devisHasInvoice.add(q.reference);
    }
  }

  const facByCollab = new Map<string, typeof allFacs>();
  for (const f of allFacs) {
    const cref = f.collaboration?.reference;
    if (!cref) continue;
    if (!facByCollab.has(cref)) facByCollab.set(cref, []);
    facByCollab.get(cref)!.push(f);
  }

  function hasActiveFac(c: (typeof collabs)[0]) {
    if (c.documents.some((d) => d.type === "FACTURE" && d.statut !== "ANNULE")) return true;
    if (c.quotes.some((q) => q.invoice && q.invoice.type === "FACTURE" && q.invoice.statut !== "ANNULE"))
      return true;
    return false;
  }

  function brandTalentMatch(
    marque: string,
    prenom: string,
    nom: string,
    ig: string,
    f: (typeof allFacs)[0]
  ) {
    const blob = norm(
      `${f.titre} ${f.clientNom} ${f.collaboration?.marque?.nom || ""} ${f.collaboration?.talent?.prenom || ""} ${f.collaboration?.talent?.nom || ""} ${f.collaboration?.talent?.instagram || ""}`
    );
    const mn = norm(marque);
    const mt = tokens(marque);
    const brandOk =
      (mn.length >= 3 && blob.includes(mn)) ||
      (mt.size > 0 && [...mt].filter((t) => blob.includes(t)).length >= Math.max(1, mt.size - 1));
    const igN = norm(ig);
    const talentOk =
      (igN.length >= 3 && blob.includes(igN)) ||
      (norm(prenom).length >= 3 &&
        norm(nom).length >= 3 &&
        blob.includes(norm(prenom)) &&
        blob.includes(norm(nom))) ||
      (!!f.collaboration?.talent &&
        norm(`${f.collaboration.talent.prenom} ${f.collaboration.talent.nom}`) ===
          norm(`${prenom} ${nom}`));
    return { brandOk: !!brandOk, talentOk: !!talentOk };
  }

  const rows: Row[] = [];
  const seenCollabForDevis = new Set<string>();

  // A) Devis liés
  const devisLies = allDevis
    .filter((d) => d.collaborationId && d.collaboration && d.statut !== "REFUSE")
    .sort((a, b) => n(b.montantHT) - n(a.montantHT));

  for (const d of devisLies) {
    const c = d.collaboration!;
    if (c.statut === "PERDU") continue;
    if (RETIRE_COLLAB.has(c.reference)) continue;
    if (devisHasInvoice.has(d.reference)) continue;

    const facs = (facByCollab.get(c.reference) || []).filter((f) => f.statut !== "ANNULE");
    const facHt = r2(facs.reduce((a, f) => a + n(f.montantHT), 0));
    const brut = n(c.montantBrut);
    if (facs.length && facHt >= brut - 0.5) continue;
    if (seenCollabForDevis.has(c.reference)) continue;
    seenCollabForDevis.add(c.reference);

    const talent = `${c.talent?.prenom || ""} ${c.talent?.nom || ""}`.trim();
    let montant = facs.length
      ? r2(Math.max(0, Math.min(n(d.montantHT), Math.max(0, brut - facHt))))
      : n(d.montantHT);
    if (montant <= 0) continue;

    // Facture même montant déjà sur collab → sortir
    if (facs.some((f) => Math.abs(n(f.montantHT) - n(d.montantHT)) < 0.05)) {
      rows.push({
        source: "DEVIS_LIE",
        ref: d.reference,
        montant: n(d.montantHT),
        collabRef: c.reference,
        statut: c.statut,
        marque: c.marque?.nom || "",
        talent,
        prenom: c.talent?.prenom || "",
        nom: c.talent?.nom || "",
        ig: (c.talent?.instagram || "").replace(/^@/, ""),
        titre: d.titre || "",
        client: d.clientNom || "",
        created: d.dateEmission ? d.dateEmission.toISOString().slice(0, 10) : "",
        verdict: "SORTIR",
        reason: `facture même montant déjà sur collab: ${facs.map((f) => f.reference).join(",")}`,
        matchedFac: facs.map((f) => f.reference).join(","),
      });
      continue;
    }

    rows.push({
      source: "DEVIS_LIE",
      ref: d.reference,
      montant,
      collabRef: c.reference,
      statut: c.statut,
      marque: c.marque?.nom || "",
      talent,
      prenom: c.talent?.prenom || "",
      nom: c.talent?.nom || "",
      ig: (c.talent?.instagram || "").replace(/^@/, ""),
      titre: d.titre || "",
      client: d.clientNom || "",
      created: d.dateEmission ? d.dateEmission.toISOString().slice(0, 10) : "",
      verdict: "GARDER",
      reason: facs.length ? `partiel: déjà fac ${facHt}` : "devis lié ouvert, 0 fac",
      matchedFac: facs.map((f) => f.reference).join(","),
    });
  }

  // B) Collabs sans devis ni fac
  for (const c of collabs) {
    if (RETIRE_COLLAB.has(c.reference)) continue;
    if (hasActiveFac(c)) continue;
    const devis = c.documents.filter(
      (d) => d.type === "DEVIS" && d.statut !== "ANNULE" && d.statut !== "REFUSE"
    );
    if (devis.length) continue;
    if (seenCollabForDevis.has(c.reference)) continue;
    const brut = n(c.montantBrut);
    if (brut <= 0) continue;

    rows.push({
      source: "COLLAB_SANS_DEVIS",
      ref: c.reference,
      montant: brut,
      collabRef: c.reference,
      statut: c.statut,
      marque: c.marque?.nom || "",
      talent: `${c.talent?.prenom || ""} ${c.talent?.nom || ""}`.trim(),
      prenom: c.talent?.prenom || "",
      nom: c.talent?.nom || "",
      ig: (c.talent?.instagram || "").replace(/^@/, ""),
      titre: "",
      client: "",
      created: c.createdAt.toISOString().slice(0, 10),
      verdict: "GARDER",
      reason: "collab sans devis ni fac",
      matchedFac: "",
    });
  }

  // C) Devis libres
  for (const d of allDevis.filter((x) => !x.collaborationId && x.statut !== "REFUSE")) {
    if (devisHasInvoice.has(d.reference)) continue;
    const ht = n(d.montantHT);
    if (ht <= 0) continue;
    rows.push({
      source: "DEVIS_LIBRE",
      ref: d.reference,
      montant: ht,
      collabRef: null,
      statut: d.statut,
      marque: "",
      talent: "",
      prenom: "",
      nom: "",
      ig: "",
      titre: d.titre || "",
      client: d.clientNom || "",
      created: d.dateEmission ? d.dateEmission.toISOString().slice(0, 10) : "",
      verdict: "GARDER",
      reason: "devis libre ouvert",
      matchedFac: "",
    });
  }

  // Enrich matching
  for (const row of rows) {
    if (row.verdict === "SORTIR") continue;

    if (row.collabRef === "COL-2026-0405") {
      row.verdict = "CERTAIN";
      row.reason = "user: Lounge renew, 0 fac";
      continue;
    }
    if (row.collabRef === "COL-2026-0154") {
      row.verdict = "SORTIR";
      row.reason = "user: A-Qui-S sortir";
      continue;
    }

    if (row.source === "DEVIS_LIBRE") {
      const tks = tokens(`${row.titre} ${row.client}`);
      let best: { ref: string; sc: number; ht: number } | null = null;
      for (const f of allFacs) {
        let sc = 0;
        if (Math.abs(n(f.montantHT) - row.montant) < 0.05) sc += 50;
        const fb = tokens(`${f.titre} ${f.clientNom}`);
        const inter = [...tks].filter((t) => fb.has(t)).length;
        if (tks.size && inter / tks.size >= 0.5) sc += 40;
        const cn = norm(row.client);
        if (cn.length >= 4 && norm(f.clientNom || "").includes(cn.slice(0, Math.min(12, cn.length))))
          sc += 20;
        if (sc >= 70 && (!best || sc > best.sc)) best = { ref: f.reference, sc, ht: n(f.montantHT) };
      }
      if (best && best.sc >= 90) {
        row.verdict = "SORTIR";
        row.reason = `devis libre déjà couvert par ${best.ref} (${best.ht}€)`;
        row.matchedFac = best.ref;
      } else if (best && best.sc >= 70) {
        row.verdict = "DOUTE";
        row.reason = `possible couverture ${best.ref} sc=${best.sc}`;
        row.matchedFac = best.ref;
      } else {
        row.verdict = "CERTAIN";
        row.reason = "devis libre sans fac équivalente";
      }
      continue;
    }

    const matches: {
      ref: string;
      collab: string;
      ht: number;
      amtExact: boolean;
      amtClose: boolean;
      paid: boolean;
      jac: number;
      titre: string;
    }[] = [];

    for (const f of allFacs) {
      if (row.collabRef && f.collaboration?.reference === row.collabRef) continue;
      const { brandOk, talentOk } = brandTalentMatch(row.marque, row.prenom, row.nom, row.ig, f);
      if (!brandOk || !talentOk) continue;
      const amtExact = Math.abs(n(f.montantHT) - row.montant) < 0.05;
      const ratio =
        Math.min(n(f.montantHT), row.montant) / Math.max(n(f.montantHT), row.montant || 1);
      const amtClose = ratio >= 0.85;
      const paid =
        f.statut === "PAYE" ||
        !!f.datePaiement ||
        (f.transactionMatches || []).reduce((a, m) => a + n(m.montant), 0) > 0;
      const titleTok = tokens(row.titre);
      const facTok = tokens(f.titre || "");
      const union = new Set([...titleTok, ...facTok]);
      const jac =
        titleTok.size && facTok.size
          ? [...titleTok].filter((t) => facTok.has(t)).length / union.size
          : 0;
      matches.push({
        ref: f.reference,
        collab: f.collaboration?.reference || "LIBRE",
        ht: n(f.montantHT),
        amtExact,
        amtClose,
        paid,
        jac,
        titre: f.titre || "",
      });
    }
    matches.sort(
      (a, b) => Number(b.amtExact) * 100 + b.jac * 50 + Number(b.paid) * 10 - (Number(a.amtExact) * 100 + a.jac * 50)
    );

    // même collab fac juste créée
    const sameFacs = row.collabRef ? facByCollab.get(row.collabRef) || [] : [];
    if (sameFacs.some((f) => Math.abs(n(f.montantHT) - row.montant) < 0.05)) {
      row.verdict = "SORTIR";
      row.reason = `fac émise sur même collab ${sameFacs.map((f) => f.reference).join(",")}`;
      row.matchedFac = sameFacs.map((f) => f.reference).join(",");
      continue;
    }

    if (!matches.length) {
      row.verdict = "CERTAIN";
      row.reason = `${row.reason} | aucun match marque+talent ailleurs`;
      continue;
    }

    const months = [
      "janvier", "fevrier", "mars", "avril", "mai", "juin", "juillet", "aout",
      "septembre", "octobre", "novembre", "decembre",
    ];
    const dm = months.filter((m) => norm(row.titre).includes(m));
    const best = matches[0];
    const fm = months.filter((m) => norm(best.titre).includes(m));

    if (best.amtExact && best.jac >= 0.5) {
      if (dm.length && fm.length && dm.join() !== fm.join()) {
        row.verdict = "CERTAIN";
        row.reason = `renew mois diff vs ${best.ref} (${fm.join("/")}→${dm.join("/")})`;
        row.matchedFac = best.ref;
      } else {
        row.verdict = "DOUTE";
        row.reason = `même marque+talent+montant+titre vs ${best.ref} [${best.collab}] — renew ou doublon?`;
        row.matchedFac = best.ref;
      }
    } else if (best.amtExact) {
      row.verdict = "PROBABLE";
      row.reason = `même marque+talent+montant vs ${best.ref} [${best.collab}] — renew probable (titre faible)`;
      row.matchedFac = best.ref;
    } else if (best.amtClose && best.jac >= 0.45) {
      row.verdict = "DOUTE";
      row.reason = `proche ${best.ref} ${best.ht}€ titre~ — vérifier`;
      row.matchedFac = best.ref;
    } else {
      row.verdict = "CERTAIN";
      row.reason = `autres facs marque+talent ≠ montant (${matches.length}) → deal distinct`;
      row.matchedFac = best.ref;
    }
  }

  // Échéances libres clean (pas dans le 798k d'origine — bonus pipeline)
  const echeances: Row[] = [
    {
      source: "ECHEANCE_LIBRE",
      ref: "SERIE-SAMSUNG-ROY-6/6",
      montant: 15666.67,
      collabRef: null,
      statut: "ECHEANCE",
      marque: "Samsung",
      talent: "Roy Zamora",
      prenom: "Roy",
      nom: "Zamora",
      ig: "",
      titre: "Samsung Roy échéance 6/6",
      client: "",
      created: "",
      verdict: "CERTAIN",
      reason: "échéance 6/6 non émise (1-5 déjà sorties)",
      matchedFac: "",
    },
    {
      source: "ECHEANCE_LIBRE",
      ref: "SERIE-OGX-MANON-2-3/3",
      montant: 17000,
      collabRef: null,
      statut: "ECHEANCE",
      marque: "OGX",
      talent: "Manon Delsol",
      prenom: "Manon",
      nom: "Delsol",
      ig: "",
      titre: "OGX Manon 2/3 et 3/3",
      client: "",
      created: "",
      verdict: "CERTAIN",
      reason: "échéances 2/3 et 3/3 non émises",
      matchedFac: "",
    },
    {
      source: "ECHEANCE_LIBRE",
      ref: "SERIE-SAMSUNG-EMMA-2-5/5",
      montant: 28800,
      collabRef: null,
      statut: "ECHEANCE",
      marque: "Samsung",
      talent: "Emma Hidalgo",
      prenom: "Emma",
      nom: "Hidalgo",
      ig: "",
      titre: "Samsung Emma échéances 2→5",
      client: "",
      created: "",
      verdict: "CERTAIN",
      reason: "échéances 2→5 non émises (1/5 existe)",
      matchedFac: "",
    },
  ];
  rows.push(...echeances);

  const sum = (arr: Row[]) => r2(arr.reduce((a, r) => a + r.montant, 0));
  const byV = (v: string) => rows.filter((r) => r.verdict === v);
  const base = rows.filter((r) => r.source !== "ECHEANCE_LIBRE");
  const ech = rows.filter((r) => r.source === "ECHEANCE_LIBRE");

  console.log("=== BASE type 798k (live) ===");
  for (const s of ["DEVIS_LIE", "COLLAB_SANS_DEVIS", "DEVIS_LIBRE"]) {
    const a = base.filter((r) => r.source === s);
    console.log(s, a.length, sum(a));
  }
  console.log("TOTAL BASE", base.length, sum(base));

  console.log("\n=== VERDICTS base ===");
  for (const v of ["SORTIR", "DOUTE", "PROBABLE", "CERTAIN", "GARDER"]) {
    const a = byV(v).filter((r) => r.source !== "ECHEANCE_LIBRE");
    console.log(v, a.length, sum(a));
  }
  console.log("Échéances", sum(ech));

  const sortir = sum(byV("SORTIR"));
  const certainBase = sum(
    byV("CERTAIN").filter((r) => r.source !== "ECHEANCE_LIBRE").concat(byV("GARDER"))
  );
  const probable = sum(byV("PROBABLE"));
  const doute = sum(byV("DOUTE"));
  const echSum = sum(ech);

  console.log("\n========== MONTANTS ==========");
  console.log("1. Brut live type 798k:", sum(base));
  console.log("2. Après SORTIR:", r2(sum(base) - sortir));
  console.log("3. CERTAIN seul (hors éch):", certainBase);
  console.log("4. CERTAIN + PROBABLE renew:", r2(certainBase + probable));
  console.log("5. + DOUTE:", r2(certainBase + probable + doute));
  console.log("6. BON = CERTAIN+PROBABLE+échéances:", r2(certainBase + probable + echSum));
  console.log("7. MAX = +DOUTE+échéances:", r2(certainBase + probable + doute + echSum));
  console.log("8. MIN strict CERTAIN+échéances:", r2(certainBase + echSum));

  console.log("\n=== SORTIR détail ===");
  for (const r of byV("SORTIR").sort((a, b) => b.montant - a.montant)) {
    console.log(
      `${r.source} ${r.ref} ${r.collabRef || ""} ${r.montant}€ ${r.marque} ${r.talent} | ${r.reason}`
    );
  }
  console.log("\n=== DOUTE détail ===");
  for (const r of byV("DOUTE").sort((a, b) => b.montant - a.montant)) {
    console.log(
      `${r.source} ${r.ref} ${r.collabRef || ""} ${r.montant}€ ${r.marque} ${r.talent} | ${r.reason}`
    );
  }
  console.log("\n=== PROBABLE détail ===");
  for (const r of byV("PROBABLE").sort((a, b) => b.montant - a.montant)) {
    console.log(
      `${r.source} ${r.ref} ${r.collabRef || ""} ${r.montant}€ ${r.marque} ${r.talent} | ${r.reason}`
    );
  }
  console.log("\n=== TOP CERTAIN (>=8k) ===");
  for (const r of byV("CERTAIN")
    .concat(byV("GARDER"))
    .filter((r) => r.source !== "ECHEANCE_LIBRE" && r.montant >= 8000)
    .sort((a, b) => b.montant - a.montant)) {
    console.log(
      `${r.source} ${r.ref} ${r.collabRef || ""} ${r.montant}€ ${r.marque} ${r.talent} | ${r.reason.slice(0, 90)}`
    );
  }

  writeFileSync(
    "/tmp/audit798.json",
    JSON.stringify(
      {
        rows,
        sums: {
          base: sum(base),
          sortir,
          certainBase,
          probable,
          doute,
          echSum,
          bon: r2(certainBase + probable + echSum),
          max: r2(certainBase + probable + doute + echSum),
          min: r2(certainBase + echSum),
        },
      },
      null,
      2
    )
  );
  console.log("\nJSON /tmp/audit798.json");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
