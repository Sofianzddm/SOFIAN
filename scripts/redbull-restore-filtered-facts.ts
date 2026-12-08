import { PrismaClient } from "@prisma/client";
import {
  filterUnprovenConfirmedCollabs,
  filterUncorroboratedBudgets,
  partitionNegotiationsVsProposals,
  dedupeTexts,
} from "../src/lib/commercial-intelligence-agent/reasoning-v5";

const prisma = new PrismaClient();
const MISSION = "cmx3gbufp003ljm08cif6hvsp";

async function main() {
  const m = await prisma.contactMission.findUnique({
    where: { id: MISSION },
    select: { castingResearchSnapshot: true },
  });
  const snap = { ...((m?.castingResearchSnapshot as any) || {}) };
  const ci = { ...(snap.commercialIntelligence || {}) };

  const rawGiftings = [
    "Gifting / mise à disposition confirmée pour 'La Villa Glow Up' (Cannes, mai 2026) : livraison canettes + can cooler + frigo (confirmé dans preflight: thread 19d8c7753a53bb1f, messages 2026-04-14 à 2026-05-15 ; détails exacts à revalider quand lecture complète possible).",
    "Gifting produits demandé/accepté pour Lola (shipping details demandées par Emma) (thread 19f6b66b262e4332 ; nécessite relecture pour confirmer envoi effectif vs intention).",
    "Red Bull x La Villa Glow Up (Cannes, mai 2026) : mise à disposition confirmée de canettes + can cooler + frigo, coordonnée par Sophie Couffignal (logistique) après intro Emma Kayser (thread 19d8c7753a53bb1f).",
  ];
  const rawBudgets = [
    "Signal 'budget=true' côté preflight mais aucune contrainte budgétaire chiffrée corroborée dans les extraits fournis.",
  ];
  const rawNegos = [
    "Proposition/pitch 'calendrier de l’Avent' (outbound 2026-12-01 puis relance 2026-12-04) vers Emma Kayser — en attente de retour (thread 1a232326f9a77f0b).",
    "Winter Edition / Advent calendar BE : relances en attente vers Lotte/Jacob (threads 1a21d3939c568381, 1a21d3454472234a).",
    "Discussion potentielle 'Lola x Hyrox' : Emma demande shipping + évoque chat sur futurs projets ; follow-up envoyé 2026-07-27 (thread 19f6b66b262e4332).",
  ];
  const split = partitionNegotiationsVsProposals(rawNegos);
  const giftings = filterUnprovenConfirmedCollabs(rawGiftings);
  const budgets = filterUncorroboratedBudgets(rawBudgets);

  for (const side of ["global", "context"]) {
    if (!ci[side]) continue;
    ci[side] = {
      ...ci[side],
      confirmedGiftingCollaborations: giftings,
      historicalBudgetConstraints: budgets,
      activeNegotiations: split.open,
      unansweredClientRequests: dedupeTexts([
        ...(ci[side].unansweredClientRequests || []),
        ...split.unansweredProposals,
      ]),
    };
  }

  snap.commercialIntelligence = ci;
  await prisma.contactMission.update({
    where: { id: MISSION },
    data: { castingResearchSnapshot: snap },
  });
  console.log(
    JSON.stringify(
      {
        giftings,
        budgets,
        negociations: split.open,
        unansweredAdded: split.unansweredProposals,
        canSend: ci.canSend,
        cooldown: ci.cooldownUntil || ci.sendGates?.cooldownUntil,
      },
      null,
      2
    )
  );
}

main().finally(() => prisma.$disconnect());
