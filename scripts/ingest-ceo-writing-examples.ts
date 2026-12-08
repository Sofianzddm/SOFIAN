/**
 * Ingère les 5 références CEO Writing Library — approved=false.
 * Source: ceo_pending_validation (hors production jusqu’à validation explicite).
 *
 *   pnpm exec tsx scripts/ingest-ceo-writing-examples.ts
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const SOURCE = "ceo_pending_validation";

type CeoEx = {
  key: string;
  voice: "leyna" | "joey";
  brandName: string;
  talentName: string;
  correctedDraft: string;
  note: string;
  correctionComment: string;
  styleLessons: string[];
};

const EXAMPLES: CeoEx[] = [
  {
    key: "leyna_warm_strategic_continuity",
    voice: "leyna",
    brandName: "BMW",
    talentName: "Arthur Garcia",
    correctedDraft: `Hello Clarisse,

J'espère que tu vas bien !

En attendant qu'on puisse échanger début janvier, j'avais justement envie de te présenter Arthur Garcia pour ta reco BMW 2027 !

Arthur partage beaucoup de contenus autour de ses voyages et de ses défis sportifs, toujours avec énormément d'humour. Il adore découvrir de nouvelles disciplines, comme récemment avec le curling.

Je le verrais vraiment bien découvrir l'univers BMW à travers une expérience de conduite !

Je te partage son kit média.

Qu'en penses-tu ?

Belle journée à toi ☀️

Leyna`,
    note: "Relation historique + opportunité stratégique : chaleur, continuité, exploitation naturelle.",
    correctionComment:
      "Chaleur et continuité de relation ; opportunité existante exploitée sans surargumenter ni scénario pub.",
    styleLessons: [
      "warm-relation",
      "continuity-relation",
      "natural-opportunity",
      "talent-first",
      "no-ad-scenario",
      "short-open-question",
    ],
  },
  {
    key: "leyna_new_contact_personal_news",
    voice: "leyna",
    brandName: "De’Longhi",
    talentName: "Arthur Garcia",
    correctedDraft: `Bonjour Angela,

J'espère que vous allez bien !

Je suis Leyna de l'agence Glow Up et j'avais envie de vous présenter Arthur Garcia, révélé dans Secret Story aux côtés de sa compagne Océane.

Ils viennent tout juste d'emménager dans leur nouvel appartement parisien et partagent énormément leur quotidien à deux, toujours avec beaucoup d'humour !

J'ai naturellement pensé à De’Longhi pour les accompagner dans cette nouvelle étape de leur vie, notamment autour de leurs routines matinales.

Je vous partage son kit média.

Est-ce un profil qui pourrait vous plaire pour vos prochaines campagnes ?

Belle journée à vous,

Leyna`,
    note: "Nouveau contact + actualité talent : pertinence personnelle sans scénario publicitaire.",
    correctionComment:
      "Actualité personnelle pertinente ; rapprochement simple ; pas de déroulé créatif imposé.",
    styleLessons: [
      "cold-intro",
      "unknown-contact",
      "personal-news",
      "no-ad-scenario",
      "simple-bridge",
      "soft-cta",
    ],
  },
  {
    key: "leyna_content_specific_bridge",
    voice: "leyna",
    brandName: "Kodak",
    talentName: "Florence Demortier",
    correctedDraft: `Bonjour Marine,

Je me permets de vous contacter pour vous présenter Florence Demortier, mannequin, entrepreneuse et créatrice de contenu que nous accompagnons chez Glow Up.

J'ai notamment pensé à Kodak en découvrant l'un de ses carrousels intitulé « Ce que ma pellicule ne veut pas que j'oublie », dans lequel elle partage ses plus beaux souvenirs.

Je trouve que son univers se prête particulièrement bien à vos produits, notamment la Charmera qu'elle pourrait emporter avec elle lors de ses voyages et événements.

Avez-vous des campagnes à venir sur lesquelles Florence pourrait vous intéresser ?

Au plaisir d'échanger avec vous,

Leyna`,
    note: "Personnalisation depuis un contenu précis : connaissance du talent + pont simple.",
    correctionComment:
      "Cite un contenu réel du talent ; explique le rapprochement simplement ; pas de template.",
    styleLessons: [
      "content-specific",
      "simple-bridge",
      "talent-first",
      "no-jargon",
      "soft-cta",
    ],
  },
  {
    key: "joey_cold_sport_lifestyle",
    voice: "joey",
    brandName: "Therabody",
    talentName: "Marius Escoubet",
    correctedDraft: `Bonjour,

Je suis Joey de l'agence Glow Up, où nous accompagnons notamment Marius Escoubet, que vous connaissez peut-être sous le nom de Lomegars.

Au-delà de ses contenus humoristiques, Marius partage de plus en plus son quotidien sportif, notamment ses parties de tennis et ses entraînements.

J'ai pensé à Therabody pour l'accompagner autour de ses routines de récupération, un sujet qui pourrait vraiment bien s'intégrer à ses vlogs.

Je serais ravi de vous présenter davantage son univers !

Est-ce un profil que vous pourriez envisager pour vos prochaines collaborations ?

Bonne journée,

Joey`,
    note: "Joey cold sport/lifestyle : direct, simple, professionnel, sans fausse familiarité.",
    correctionComment:
      "Intro claire ; talent d’abord ; pont produit léger ; zéro Gmail ; zéro tutoiement inventé.",
    styleLessons: [
      "joey-safe",
      "cold-intro",
      "talent-first",
      "simple-bridge",
      "no-pricing-vocab",
      "no-cross-familiarity",
    ],
  },
  {
    key: "joey_cold_beauty",
    voice: "joey",
    brandName: "FOREO",
    talentName: "Océane Andrieu",
    correctedDraft: `Bonjour,

J'espère que vous allez bien !

Je suis Joey de Glow Up Agency et j'aimerais vous faire découvrir Océane Andrieu, finaliste de Secret Story.

Océane partage son quotidien entre sport, beauté et lifestyle avec une vraie proximité avec sa communauté. Ses routines beauté et ses contenus autour de la musculation fonctionnent particulièrement bien.

Je pense que son univers pourrait vraiment correspondre à FOREO, notamment à travers ses routines de soins au quotidien.

Je vous laisse découvrir son kit média.

Seriez-vous ouverts à un échange ?

Belle journée,

Joey`,
    note: "Joey cold beauté : valoriser le profil avant le produit ; aucune exploitation Gmail.",
    correctionComment:
      "Talent avant produit ; cold propre ; joey-safe ; pas d’historique inventé.",
    styleLessons: [
      "joey-safe",
      "cold-intro",
      "talent-before-product",
      "talent-first",
      "simple-bridge",
      "soft-cta",
    ],
  },
];

function toHtml(text: string): string {
  return text
    .trim()
    .split(/\n\n+/)
    .map((p) => `<p>${p.replace(/\n/g, "<br/>")}</p>`)
    .join("");
}

async function main() {
  const admin = await prisma.user.findFirst({
    where: { role: "ADMIN" },
    select: { id: true, email: true },
  });
  if (!admin) throw new Error("Aucun user ADMIN");

  // Remplace uniquement le lot CEO pending (ne touche pas approved ni seeds).
  await prisma.salesWritingExample.deleteMany({ where: { source: SOURCE } });

  const created: Array<{ id: string; key: string; voice: string }> = [];
  for (const ex of EXAMPLES) {
    const row = await prisma.salesWritingExample.create({
      data: {
        userId: admin.id,
        language: "fr",
        voice: ex.voice,
        brandName: ex.brandName,
        talentName: ex.talentName,
        missionId: null,
        initialDraft: toHtml(ex.correctedDraft),
        correctedDraft: toHtml(ex.correctedDraft),
        note: `[${ex.key}] ${ex.note}`,
        correctionComment: ex.correctionComment,
        styleLessons: ex.styleLessons,
        approved: false,
        source: SOURCE,
      },
      select: { id: true },
    });
    created.push({ id: row.id, key: ex.key, voice: ex.voice });
  }

  const pending = await prisma.salesWritingExample.count({
    where: { source: SOURCE, approved: false },
  });
  const approved = await prisma.salesWritingExample.count({
    where: { approved: true },
  });

  console.log(
    JSON.stringify(
      {
        ok: true,
        source: SOURCE,
        ingested: created.length,
        pendingNotApproved: pending,
        approvedStill: approved,
        owner: admin.email,
        created,
        note: "APPROVED uniquement après validation explicite CEO. Production free_writing ignore ces exemples.",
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
