/**
 * Seed 15 exemples Writing Library (approved=false) — validation humaine obligatoire.
 * Usage: pnpm exec tsx scripts/seed-sales-writing-library.ts
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

type SeedEx = {
  voice: "leyna" | "joey";
  scenario: string;
  initialDraft: string;
  correctedDraft: string;
  note: string;
  correctionComment: string;
  styleLessons: string[];
};

const SEEDS: SeedEx[] = [
  {
    voice: "leyna",
    scenario: "relation_historique_warm",
    initialDraft:
      "<p>Bonjour Camille,</p><p>Suite à nos échanges et dans le cadre de votre recommandation stratégique 2027, je souhaitais vous proposer une activation premium payante avec notre talent…</p>",
    correctedDraft:
      "<p>Bonjour Camille,</p><p>J’espère que tu vas bien.</p><p>Je me permets de revenir vers toi avec le profil d’Arthur — un créateur lifestyle/travel très propre à l’image, que je trouve pertinent pour vos prises de parole à venir.</p><p>Si tu as 2 minutes, je te partage son kit et on en discute quand tu veux.</p><p>Belle journée,<br/>Leyna</p>",
    note: "Warm Leyna — ancrage léger, présentation talent, ouverture.",
    correctionComment:
      "Retiré jargon paid/recommandation 2027 en copy ; ton naturel ; pas de négociation.",
    styleLessons: [
      "warm-relation",
      "no-pricing-vocab",
      "talent-first",
      "short-open-question",
    ],
  },
  {
    voice: "leyna",
    scenario: "nouvelle_opportunite_inbound",
    initialDraft:
      "<p>Bonjour,</p><p>Suite à votre demande inbound concernant des deliverables et un dispositif hero content…</p>",
    correctedDraft:
      "<p>Bonjour Emma,</p><p>Merci pour votre retour la semaine dernière.</p><p>Je voulais vous présenter Océane — elle a un ton très naturel sur le sport &amp; le quotidien, et je pense qu’elle peut bien coller à ce que vous cherchez en ce moment.</p><p>Je vous envoie son profil si vous voulez y jeter un œil ?</p><p>Bien à vous,<br/>Leyna</p>",
    note: "Suite inbound — merci court + talent + question douce.",
    correctionComment: "Pas de deliverables/hero content ; conversation avant deal.",
    styleLessons: ["inbound-followup", "interpret-ci", "no-jargon"],
  },
  {
    voice: "joey",
    scenario: "prospection_froide",
    initialDraft:
      "<p>Bonjour,</p><p>Je suis Joey, je viens de rejoindre le pôle BD. Nous proposons des collabs payantes avec KPI clairs…</p>",
    correctedDraft:
      "<p>Bonjour Sam,</p><p>Je suis Joey de l’agence Glow Up et j’aimerais beaucoup vous présenter Arthur — un créateur lifestyle dynamique, très à l’aise sur des contenus simples et incarnés.</p><p>Est-ce que vous avez des sujets influence en tête en ce moment sur lesquels je pourrais vous l’envoyer ?</p><p>Belle journée,<br/>Joey</p>",
    note: "Joey cold — intro obligatoire, zéro historique, zéro pricing.",
    correctionComment: "Intro naturelle ; retiré KPI/payant ; question ouverte.",
    styleLessons: ["joey-safe", "cold-intro", "no-pricing-vocab"],
  },
  {
    voice: "leyna",
    scenario: "interlocuteur_inconnu_marque_connue",
    initialDraft:
      "<p>Bonjour,</p><p>Comme discuté avec Clarisse sur le vehicle loan…</p>",
    correctedDraft:
      "<p>Bonjour Julien,</p><p>Je suis Leyna, Head of Sales chez Glow Up.</p><p>Je me permets de vous écrire au sujet de BMW : nous accompagnons Arthur, un profil lifestyle/travel que je trouve intéressant pour vos prises de parole.</p><p>Si vous n’êtes pas la bonne personne, n’hésitez pas à me rediriger — sinon je peux vous envoyer son kit.</p><p>Bien à vous,<br/>Leyna</p>",
    note: "Nouveau contact chez marque connue — pas d’emprunt de familiarité.",
    correctionComment: "Pas de vehicle loan ; présentation + routage poli.",
    styleLessons: ["unknown-contact", "no-cross-familiarity", "routing-question"],
  },
  {
    voice: "leyna",
    scenario: "nouveau_talent",
    initialDraft:
      "<p>Bonjour,</p><p>Nous avons un nouveau talent avec une communauté engagée et une synergie évidente…</p>",
    correctedDraft:
      "<p>Bonjour Agathe,</p><p>Je voulais vous faire découvrir Océane, qui vient de rejoindre Glow Up.</p><p>Elle a un univers sport/voyage très vivant, avec une vraie facilité à rendre les produits désirables sans forcer.</p><p>Si Kapten &amp; Son regarde des profils en ce moment, je serais ravie de vous l’envoyer.</p><p>Bien à vous,<br/>Leyna</p>",
    note: "Nouveau talent — curiosité, pas jargon marketing.",
    correctionComment: "Ban phrases IA ; présentation concrète.",
    styleLessons: ["new-talent", "banned-phrases-avoid", "soft-cta"],
  },
  {
    voice: "leyna",
    scenario: "relation_historique_client",
    initialDraft:
      "<p>Hello!</p><p>On pourrait caler un devis et une grille tarifaire pour Q1…</p>",
    correctedDraft:
      "<p>Bonjour Petra,</p><p>J’espère que tu vas bien.</p><p>Je pensais à vous pour Océane — son contenu beauté/quotidien est très “vrai”, et je trouve qu’il y a un beau match possible avec Foreo.</p><p>Tu veux que je t’envoie son kit et 2 idées simples ?</p><p>À très vite,<br/>Leyna</p>",
    note: "Relation installée — tutoiement justifié, zéro devis.",
    correctionComment: "Pas de négociation ; chaleur + kit.",
    styleLessons: ["client-tier", "no-pricing-vocab", "offer-ideas-soft"],
  },
  {
    voice: "joey",
    scenario: "cold_marque_lifestyle",
    initialDraft:
      "<p>Bonjour,</p><p>Activation premium + whitelisting + rights…</p>",
    correctedDraft:
      "<p>Bonjour Léa,</p><p>Je suis Joey de Glow Up. Je voulais vous présenter Arthur, un créateur lifestyle qui raconte très bien les moments du quotidien.</p><p>Est-ce que vous avez des campagnes à venir sur lesquelles un profil comme le sien pourrait avoir du sens ?</p><p>Bien à vous,<br/>Joey</p>",
    note: "Cold lifestyle — curiosité brand, pas rights.",
    correctionComment: "Retiré whitelisting/rights.",
    styleLessons: ["joey-safe", "cold-intro", "no-jargon"],
  },
  {
    voice: "leyna",
    scenario: "apres_visio_sans_negocier",
    initialDraft:
      "<p>Suite à notre visio, voici les livrables et le budget…</p>",
    correctedDraft:
      "<p>Bonjour Camille,</p><p>Merci encore pour la visio.</p><p>Comme évoqué, je vous partage le profil d’Arthur — je pense qu’il peut bien nourrir vos réflexions côté lifestyle.</p><p>Dites-moi si vous voulez qu’on en reparle avec un angle plus précis.</p><p>Bien à vous,<br/>Leyna</p>",
    note: "Post-visio — ancrage, pas chiffrage.",
    correctionComment: "Ancrage seul ; pas de livrables/budget.",
    styleLessons: ["post-meeting", "no-pricing-vocab", "interpret-ci"],
  },
  {
    voice: "leyna",
    scenario: "multi_contact_autre_salarie",
    initialDraft:
      "<p>Comme avec Camille sur la reco 2027…</p>",
    correctedDraft:
      "<p>Bonjour Marc,</p><p>Je me permets de vous écrire côté Glow Up au sujet d’Arthur, un créateur lifestyle que nous représentons.</p><p>Si vous suivez les sujets influence chez BMW, je serais ravie de vous envoyer son profil.</p><p>Bien à vous,<br/>Leyna</p>",
    note: "Autre salarié — zéro emprunt de relation Camille.",
    correctionComment: "Pas de cross-familiarity.",
    styleLessons: ["unknown-contact", "no-cross-familiarity"],
  },
  {
    voice: "joey",
    scenario: "cold_sport_energie",
    initialDraft:
      "<p>Collab payante fitness challenge KPI…</p>",
    correctedDraft:
      "<p>Bonjour Emma,</p><p>Je suis Joey de l’agence Glow Up et j’aimerais beaucoup vous présenter Arthur — un talent lifestyle/fitness avec une énergie très “terrain”.</p><p>Est-ce que vous êtes la bonne personne pour les profils créateurs côté France, ou dois-je plutôt m’adresser à quelqu’un d’autre ?</p><p>Belle journée,<br/>Joey</p>",
    note: "Cold Red Bull style — intro + routage, pas KPI.",
    correctionComment: "Routage poli ; pas de pricing.",
    styleLessons: ["joey-safe", "routing-question", "no-pricing-vocab"],
  },
  {
    voice: "leyna",
    scenario: "beaute_tech_soft",
    initialDraft:
      "<p>Synergie évidente avec votre ADN beauty-tech…</p>",
    correctedDraft:
      "<p>Bonjour Mateja,</p><p>Je voulais vous présenter Océane : elle intègre la beauté dans un quotidien sportif et voyageur, avec un ton simple et drôle.</p><p>Si vous regardez des profils pour Foreo en ce moment, je peux vous envoyer son kit.</p><p>Bien à vous,<br/>Leyna</p>",
    note: "Beauté — preuves concrètes, pas synergie.",
    correctionComment: "Banned phrases out.",
    styleLessons: ["beauty", "banned-phrases-avoid", "soft-cta"],
  },
  {
    voice: "leyna",
    scenario: "mode_accessoire_cold",
    initialDraft:
      "<p>Dispositif always-on + hero content…</p>",
    correctedDraft:
      "<p>Bonjour Agathe,</p><p>Je suis Leyna chez Glow Up. Je me permets de vous écrire pour vous faire découvrir Océane — un profil sport/voyage très esthétique, qui porte bien les accessoires sans surjouer.</p><p>Auriez-vous 2 minutes pour regarder son profil ?</p><p>Bien à vous,<br/>Leyna</p>",
    note: "Kapten-like cold — désirabilité produit sans jargon.",
    correctionComment: "Pas de hero/dispositif.",
    styleLessons: ["fashion-accessory", "no-jargon", "soft-cta"],
  },
  {
    voice: "leyna",
    scenario: "pression_haute_une_relance",
    initialDraft:
      "<p>Je me permets de relancer concernant le budget et les formats…</p>",
    correctedDraft:
      "<p>Bonjour Emma,</p><p>Je me permets un petit message — sans vous surcharger.</p><p>Si le sujet Arthur n’est pas d’actualité, aucun souci. Sinon je reste dispo pour vous envoyer son kit au bon moment.</p><p>Bien à vous,<br/>Leyna</p>",
    note: "Haute pression — une relance légère, valeur = respect.",
    correctionComment: "Pas de budget ; option de sortir proprement.",
    styleLessons: ["high-pressure", "one-touch", "no-pricing-vocab"],
  },
  {
    voice: "joey",
    scenario: "cold_benelux_framing",
    initialDraft:
      "<p>Agence française qui développe le Benelux avec paid…</p>",
    correctedDraft:
      "<p>Bonjour Noah,</p><p>Je suis Joey de Glow Up, une agence française qui travaille aussi avec des créateurs en Benelux.</p><p>Je voulais vous présenter Arthur — un profil lifestyle clair et énergique.</p><p>Est-ce que vous avez des sujets influence ouverts en ce moment ?</p><p>Bien à vous,<br/>Joey</p>",
    note: "Cold + framing marché léger.",
    correctionComment: "Framing court ; pas paid.",
    styleLessons: ["joey-safe", "market-framing", "cold-intro"],
  },
  {
    voice: "leyna",
    scenario: "ouverture_sans_gifting",
    initialDraft:
      "<p>On pourrait commencer par un gifting puis upsell paid…</p>",
    correctedDraft:
      "<p>Bonjour Sarah,</p><p>Je me permets de vous écrire pour vous présenter Arthur.</p><p>Son contenu lifestyle est très “quotidien premium”, et je pense qu’il peut intéresser BMW pour une prise de parole simple et incarnée.</p><p>Je vous envoie son kit si vous le souhaitez.</p><p>Bien à vous,<br/>Leyna</p>",
    note: "Jamais ouvrir sur gifting ; conversation d’abord.",
    correctionComment: "Ban gifting auto ; présentation nette.",
    styleLessons: ["no-gifting-open", "no-pricing-vocab", "talent-first"],
  },
];

async function main() {
  const admin = await prisma.user.findFirst({
    where: { role: "ADMIN" },
    select: { id: true, email: true },
  });
  if (!admin) throw new Error("Aucun user ADMIN pour rattacher les exemples");

  // Nettoyer anciens seeds pending
  await prisma.salesWritingExample.deleteMany({
    where: { source: "seed_pending_validation" },
  });

  for (const s of SEEDS) {
    await prisma.salesWritingExample.create({
      data: {
        userId: admin.id,
        language: "fr",
        voice: s.voice,
        brandName: null,
        talentName: null,
        missionId: null,
        initialDraft: s.initialDraft,
        correctedDraft: s.correctedDraft,
        note: `[${s.scenario}] ${s.note}`,
        correctionComment: s.correctionComment,
        styleLessons: s.styleLessons,
        approved: false,
        source: "seed_pending_validation",
      },
    });
  }

  const count = await prisma.salesWritingExample.count({
    where: { source: "seed_pending_validation" },
  });
  console.log(
    JSON.stringify(
      {
        ok: true,
        seeded: count,
        approved: false,
        owner: admin.email,
        hint: "Valide/corrige via POST /api/sales-writing/examples (approved:true) avant injection prod.",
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
