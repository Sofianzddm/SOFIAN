import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const n = (v: unknown) => (v == null ? 0 : Number(v));
const r2 = (x: number) => Math.round(x * 100) / 100;
const isEur = (d?: string | null) => (d || "EUR").toUpperCase() === "EUR";
const fmt = (d?: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

const RETIRE = new Set([
  "COL-2026-0018",
  "COL-2026-0093",
  "COL-2026-0043",
  "COL-2026-0241",
  "COL-2026-0273",
  "COL-2026-0245",
]);

async function main() {
  const y2027 = new Date("2027-01-01T00:00:00.000Z");
  const re2027 = /2027|janvier\s*2027|f[eé]vrier\s*2027|q1\s*['’]?27|fy\s*27/i;

  const collabs = await prisma.collaboration.findMany({
    where: { statut: { notIn: ["PERDU", "NEGO"] } },
    select: {
      id: true,
      reference: true,
      statut: true,
      montantBrut: true,
      createdAt: true,
      datePublication: true,
      isLongTerme: true,
      description: true,
      talent: { select: { prenom: true, nom: true } },
      marque: { select: { nom: true } },
      documents: {
        where: { statut: { not: "ANNULE" } },
        select: {
          type: true,
          reference: true,
          titre: true,
          dateDocument: true,
          dateEcheance: true,
        },
      },
      quotes: {
        where: { status: { notIn: ["CANCELLED", "DECLINED"] } },
        select: {
          reference: true,
          object: true,
          validUntil: true,
          totalHT: true,
          invoiceId: true,
          invoice: { select: { type: true, statut: true } },
        },
      },
      cycles: {
        select: {
          id: true,
          description: true,
          dateDebut: true,
          dateFin: true,
          montantBrut: true,
          numero: true,
        },
      },
    },
  });

  const devis = await prisma.document.findMany({
    where: { type: "DEVIS", statut: { not: "ANNULE" } },
    select: {
      reference: true,
      montantHT: true,
      devise: true,
      collaborationId: true,
      titre: true,
      clientNom: true,
      dateDocument: true,
      dateEcheance: true,
      notes: true,
    },
  });

  const factures = await prisma.document.findMany({
    where: { type: "FACTURE", statut: { not: "ANNULE" } },
    select: { factureRef: true, collaborationId: true },
  });

  const converted = new Set(
    factures.map((f) => (f.factureRef || "").toUpperCase()).filter(Boolean)
  );
  const facCollab = new Set(
    factures.map((f) => f.collaborationId).filter(Boolean) as string[]
  );
  for (const c of collabs) {
    if (c.documents.some((d) => d.type === "FACTURE")) facCollab.add(c.id);
    if (
      c.quotes.some(
        (q) =>
          q.invoiceId &&
          q.invoice?.type === "FACTURE" &&
          q.invoice.statut !== "ANNULE"
      )
    ) {
      facCollab.add(c.id);
    }
  }

  const byId = new Map(collabs.map((c) => [c.id, c]));
  const hasDevis = (c: (typeof collabs)[0]) =>
    c.documents.some((d) => d.type === "DEVIS") || c.quotes.length > 0;

  const openMap = new Map<
    string,
    {
      reference: string;
      ht: number;
      collaborationId: string | null;
      titre: string | null;
      notes: string | null;
      dateEcheance: Date | null;
      collab?: string;
      talent?: string | null;
      marque?: string | null;
    }
  >();

  for (const d of devis) {
    if (!isEur(d.devise)) continue;
    if (converted.has(d.reference.toUpperCase())) continue;
    if (d.collaborationId && facCollab.has(d.collaborationId)) continue;
    const c = d.collaborationId ? byId.get(d.collaborationId) : null;
    if (c && RETIRE.has(c.reference)) continue;
    const key = d.collaborationId ? `c:${d.collaborationId}` : `d:${d.reference}`;
    const ht = n(d.montantHT);
    const prev = openMap.get(key);
    if (!prev || ht > prev.ht) {
      openMap.set(key, {
        reference: d.reference,
        ht,
        collaborationId: d.collaborationId,
        titre: d.titre,
        notes: d.notes,
        dateEcheance: d.dateEcheance,
        collab: c?.reference,
        talent: c ? `${c.talent?.prenom} ${c.talent?.nom}` : null,
        marque: c?.marque?.nom,
      });
    }
  }

  const open = [...openMap.values()];
  const sansFac = collabs.filter(
    (c) => !facCollab.has(c.id) && !RETIRE.has(c.reference)
  );
  const sansDevis = sansFac.filter((c) => !hasDevis(c));

  type Suspect = {
    type: string;
    ref: string;
    ht: number;
    collab?: string;
    talent?: string | null;
    marque?: string | null;
    titre?: string | null;
    longTerme?: boolean;
    reasons: string[];
  };
  const suspects: Suspect[] = [];

  for (const d of open) {
    const blob = `${d.titre || ""} ${d.notes || ""}`;
    const c = d.collaborationId ? byId.get(d.collaborationId) : null;
    const reasons: string[] = [];
    if (d.dateEcheance && d.dateEcheance >= y2027) {
      reasons.push(`échéance devis ${fmt(d.dateEcheance)}`);
    }
    if (re2027.test(blob)) reasons.push(`texte: ${(d.titre || "").slice(0, 90)}`);
    if (c?.datePublication && c.datePublication >= y2027) {
      reasons.push(`pub ${fmt(c.datePublication)}`);
    }
    for (const cy of c?.cycles || []) {
      if (
        (cy.dateDebut && cy.dateDebut >= y2027) ||
        (cy.dateFin && cy.dateFin >= y2027)
      ) {
        reasons.push(
          `cycle#${cy.numero} ${fmt(cy.dateDebut)}→${fmt(cy.dateFin)} ${n(cy.montantBrut)}€`
        );
      }
    }
    for (const q of c?.quotes || []) {
      if (q.validUntil && q.validUntil >= y2027) {
        reasons.push(`validUntil quote ${fmt(q.validUntil)}`);
      }
      if (re2027.test(q.object || "")) reasons.push(`quote: ${q.object}`);
    }
    if (c?.description && re2027.test(c.description)) {
      reasons.push("description 2027");
    }
    if (reasons.length) {
      suspects.push({
        type: "devis_ouvert",
        ref: d.reference,
        ht: d.ht,
        collab: d.collab,
        talent: d.talent,
        marque: d.marque,
        titre: d.titre,
        longTerme: !!c?.isLongTerme,
        reasons,
      });
    }
  }

  for (const c of sansDevis) {
    const reasons: string[] = [];
    if (c.datePublication && c.datePublication >= y2027) {
      reasons.push(`pub ${fmt(c.datePublication)}`);
    }
    if (c.description && re2027.test(c.description)) {
      reasons.push(`desc: ${(c.description || "").slice(0, 90)}`);
    }
    for (const cy of c.cycles || []) {
      if (
        (cy.dateDebut && cy.dateDebut >= y2027) ||
        (cy.dateFin && cy.dateFin >= y2027)
      ) {
        reasons.push(
          `cycle#${cy.numero} ${fmt(cy.dateDebut)}→${fmt(cy.dateFin)} ${n(cy.montantBrut)}€`
        );
      }
    }
    if (reasons.length) {
      suspects.push({
        type: "collab_sans_devis",
        ref: c.reference,
        ht: n(c.montantBrut),
        talent: `${c.talent?.prenom} ${c.talent?.nom}`,
        marque: c.marque?.nom,
        longTerme: c.isLongTerme,
        reasons,
      });
    }
  }

  const longTermePotentiel = sansFac
    .filter((c) => c.isLongTerme)
    .map((c) => ({
      ref: c.reference,
      brut: n(c.montantBrut),
      statut: c.statut,
      talent: `${c.talent?.prenom} ${c.talent?.nom}`,
      marque: c.marque?.nom,
      pub: fmt(c.datePublication),
      cycles: (c.cycles || []).map((cy) => ({
        n: cy.numero,
        debut: fmt(cy.dateDebut),
        fin: fmt(cy.dateFin),
        brut: n(cy.montantBrut),
      })),
    }))
    .sort((a, b) => b.brut - a.brut);

  const titres2027 = open
    .filter((d) => /2027/.test(`${d.titre || ""} ${d.notes || ""}`))
    .map((d) => ({
      ref: d.reference,
      ht: d.ht,
      titre: d.titre,
      collab: d.collab,
    }));

  console.log(
    JSON.stringify(
      {
        nbSuspects: suspects.length,
        htSuspects: r2(suspects.reduce((a, s) => a + n(s.ht), 0)),
        suspects: suspects.sort((a, b) => b.ht - a.ht),
        titresMention2027: titres2027,
        longTermeDansPotentiel: longTermePotentiel,
        htLongTerme: r2(longTermePotentiel.reduce((a, x) => a + x.brut, 0)),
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
