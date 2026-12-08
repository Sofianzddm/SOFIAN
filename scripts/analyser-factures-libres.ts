import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const n = (v: unknown) => (v == null ? 0 : Number(v));

function normalize(s: string | null | undefined) {
  return (s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

async function main() {
  const libres = await prisma.document.findMany({
    where: { type: "FACTURE", collaborationId: null },
    select: {
      id: true,
      reference: true,
      titre: true,
      statut: true,
      montantHT: true,
      montantTTC: true,
      devise: true,
      clientNom: true,
      clientEmail: true,
      dateEmission: true,
      dateDocument: true,
      createdAt: true,
      createdById: true,
      lignes: true,
      notes: true,
      factureRef: true,
      avoirRef: true,
      poClient: true,
      linkedQuote: {
        select: {
          id: true,
          reference: true,
          collaborationId: true,
          collaboration: {
            select: {
              reference: true,
              montantBrut: true,
              marque: { select: { nom: true } },
            },
          },
        },
      },
    },
    orderBy: { montantHT: "desc" },
  });

  const collabs = await prisma.collaboration.findMany({
    select: {
      id: true,
      reference: true,
      montantBrut: true,
      statut: true,
      marque: { select: { id: true, nom: true } },
      talent: { select: { prenom: true, nom: true } },
    },
  });

  const marques = await prisma.marque.findMany({
    select: { id: true, nom: true },
  });

  const byAmount = new Map<string, typeof collabs>();
  for (const c of collabs) {
    const key = n(c.montantBrut).toFixed(2);
    if (!byAmount.has(key)) byAmount.set(key, []);
    byAmount.get(key)!.push(c);
  }

  const collabRefList = collabs.map((c) => c.reference.toLowerCase());
  const marqueByNorm = new Map(
    marques.map((m) => [normalize(m.nom), m] as const)
  );

  let linkedViaQuote = 0;
  let titreContainsCollabRef = 0;
  let lignesContainCollabRef = 0;
  let clientMatchesMarqueExact = 0;
  let amountExactMatch = 0;
  let amountAndMarqueMatch = 0;

  const viaQuote: any[] = [];
  const viaRefInText: any[] = [];
  const viaAmountAndMarque: any[] = [];
  const clientMatchOnly: any[] = [];

  for (const f of libres) {
    const ht = n(f.montantHT);
    const devise = (f.devise || "EUR").toUpperCase();
    const clientNorm = normalize(f.clientNom);
    const titreNorm = normalize(f.titre);
    const notesNorm = normalize(f.notes);
    const lignesText = Array.isArray(f.lignes)
      ? normalize(
          (f.lignes as any[])
            .map((l) => l?.description || l?.libelle || l?.designation || "")
            .join(" ")
        )
      : "";
    const blob = `${titreNorm} ${notesNorm} ${lignesText} ${normalize(f.poClient)} ${normalize(f.factureRef)}`;

    // 1) Lien via devis lié
    if (f.linkedQuote?.collaborationId) {
      linkedViaQuote++;
      viaQuote.push({
        facture: f.reference,
        ht,
        devise,
        client: f.clientNom,
        quote: f.linkedQuote.reference,
        collab: f.linkedQuote.collaboration?.reference,
        marque: f.linkedQuote.collaboration?.marque?.nom,
        brut: n(f.linkedQuote.collaboration?.montantBrut),
      });
    }

    // 2) Référence collab dans texte
    const refHits = collabRefList.filter(
      (r) => r && (blob.includes(normalize(r)) || blob.includes(r))
    );
    if (refHits.length) {
      titreContainsCollabRef++;
      viaRefInText.push({
        facture: f.reference,
        ht,
        client: f.clientNom,
        titre: f.titre,
        refs: refHits.slice(0, 5),
      });
    }

    if (
      Array.isArray(f.lignes) &&
      collabRefList.some((r) => lignesText.includes(normalize(r)))
    ) {
      lignesContainCollabRef++;
    }

    // 3) Client = nom de marque connue
    let matchedMarque: { id: string; nom: string } | null = null;
    if (clientNorm) {
      for (const [mn, m] of marqueByNorm) {
        if (!mn) continue;
        if (clientNorm === mn || clientNorm.includes(mn) || mn.includes(clientNorm)) {
          matchedMarque = m;
          break;
        }
      }
    }
    if (matchedMarque) {
      clientMatchesMarqueExact++;
      clientMatchOnly.push({
        facture: f.reference,
        ht,
        devise,
        client: f.clientNom,
        marqueMatched: matchedMarque.nom,
        titre: f.titre,
      });
    }

    // 4) Même montant qu'une collab
    const matches = byAmount.get(ht.toFixed(2)) || [];
    if (matches.length > 0 && devise === "EUR") {
      amountExactMatch++;
      const soft = matches.filter((c) => {
        const m = normalize(c.marque?.nom);
        if (!m || !clientNorm) return false;
        return clientNorm.includes(m) || m.includes(clientNorm);
      });
      if (soft.length > 0) {
        amountAndMarqueMatch++;
        viaAmountAndMarque.push({
          facture: f.reference,
          ht,
          client: f.clientNom,
          titre: f.titre,
          candidates: soft.map((c) => ({
            ref: c.reference,
            statut: c.statut,
            marque: c.marque?.nom,
            talent: `${c.talent?.prenom ?? ""} ${c.talent?.nom ?? ""}`.trim(),
            brut: n(c.montantBrut),
          })),
        });
      }
    }
  }

  const totalLibresEUR = libres
    .filter((f) => (f.devise || "EUR").toUpperCase() === "EUR")
    .reduce((a, f) => a + n(f.montantHT), 0);

  // Montant des suspectes (amount+marque)
  const suspectHT = viaAmountAndMarque.reduce((a, x) => a + n(x.ht), 0);
  const viaQuoteHT = viaQuote.reduce((a, x) => a + n(x.ht), 0);
  const clientMatchHT = clientMatchOnly
    .filter((x) => x.devise === "EUR")
    .reduce((a, x) => a + n(x.ht), 0);

  // Top libres
  const top = libres.slice(0, 30).map((f) => ({
    ref: f.reference,
    ht: n(f.montantHT),
    devise: f.devise || "EUR",
    statut: f.statut,
    client: f.clientNom,
    titre: f.titre,
    quoteCollab: f.linkedQuote?.collaboration?.reference || null,
  }));

  // Sample lignes
  const sampleLignes = libres.slice(0, 20).map((f) => ({
    ref: f.reference,
    ht: n(f.montantHT),
    client: f.clientNom,
    titre: f.titre,
    lignes: Array.isArray(f.lignes)
      ? (f.lignes as any[]).slice(0, 4).map(
          (l) => l?.description || l?.libelle || l?.designation || "?"
        )
      : [],
  }));

  console.log(
    JSON.stringify(
      {
        totalLibres: libres.length,
        totalLibresEUR: Math.round(totalLibresEUR * 100) / 100,
        checks: {
          linkedViaQuote,
          viaQuoteHT: Math.round(viaQuoteHT * 100) / 100,
          titreOrNotesContainCollabRef: titreContainsCollabRef,
          lignesContainCollabRef,
          clientMatchesKnownMarque: clientMatchesMarqueExact,
          clientMatchHT_EUR: Math.round(clientMatchHT * 100) / 100,
          amountExactMatchWithSomeCollab: amountExactMatch,
          amountAndClientMatchMarque: amountAndMarqueMatch,
          amountAndMarqueSuspectHT: Math.round(suspectHT * 100) / 100,
        },
        viaQuote: viaQuote.slice(0, 30),
        viaRefInText: viaRefInText.slice(0, 30),
        viaAmountAndMarque: viaAmountAndMarque.slice(0, 40),
        clientMatchOnlyTop: clientMatchOnly.slice(0, 40),
        top30Libres: top,
        sampleLignes,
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
