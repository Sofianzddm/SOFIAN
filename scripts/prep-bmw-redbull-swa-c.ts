/**
 * Prépare BMW × Arthur et Red Bull × Arthur pour test app variante C :
 * Brand Research + Talent Research dans castingResearchSnapshot (CI conservée),
 * destinataires CRM mission (pas les contacts CI seuls).
 * Aucun envoi.
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { researchOneBrand } from "../src/app/api/casting/brand-research/route";
import { loadCrmTalent } from "../src/lib/talent-research-core";
import { xaiResponse } from "../src/lib/xai";
import {
  TALENT_RESEARCH_TOOLS,
  loadIgBundle,
  formatCrmContentPerformanceBlock,
  formatTalentStatsBits,
  uniqueCollabLabels,
} from "../src/lib/talent-research-core";
import { normalizeInstagramHandle } from "../src/lib/social-links";
import { scrubIdentityLabels } from "../src/lib/identity-label-ban";

const BMW_MISSION = "cmx3gaqwf0044l308wjvg22uv";
const RB_MISSION = "cmx3gbufp003ljm08cif6hvsp";
const ARTHUR_ID = "cmwjcm0yi0049il0809se8770";

const prisma = new PrismaClient();

function asStr(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function parseTalentJson(raw: string) {
  const trimmed = raw.trim();
  const jsonSlice =
    trimmed.includes("{") && trimmed.includes("}")
      ? trimmed.slice(trimmed.indexOf("{"), trimmed.lastIndexOf("}") + 1)
      : trimmed;
  for (const c of [
    trimmed,
    jsonSlice,
    trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""),
  ]) {
    try {
      const o = JSON.parse(c) as Record<string, unknown>;
      if (o && typeof o === "object" && "whoTheyAre" in o && "whyRelevant" in o) {
        return {
          whoTheyAre: scrubIdentityLabels(asStr(o.whoTheyAre)),
          whatTheyDo: scrubIdentityLabels(asStr(o.whatTheyDo) || asStr(o.contentThemes)),
          profileAnalysis: scrubIdentityLabels(
            asStr(o.profileAnalysis) || asStr(o.contentThemes)
          ),
          contentThemes: scrubIdentityLabels(
            asStr(o.contentThemes) || asStr(o.whatTheyDo)
          ),
          whyRelevant: scrubIdentityLabels(asStr(o.whyRelevant)),
          proofPoints: scrubIdentityLabels(asStr(o.proofPoints)),
          sourcesUsed: asStr(o.sourcesUsed),
        };
      }
    } catch {
      /* next */
    }
  }
  throw new Error("talent JSON parse failed");
}

async function researchTalent(brandName: string, strategyReason?: string | null, angle?: string | null) {
  const talent = await loadCrmTalent(ARTHUR_ID);
  if (!talent) throw new Error("Arthur CRM introuvable");
  const name = `${talent.prenom} ${talent.nom}`.trim();
  const ig = await loadIgBundle(talent.instagram);
  const handle = normalizeInstagramHandle(talent.instagram || "");
  const igUrl = handle ? `https://www.instagram.com/${handle}/` : "";
  const uniqueCollabs = uniqueCollabLabels(talent);
  const prompt = `Tu es un expert casting / influence. Analyse CE créateur pour un mail de prospection individuelle.

MARQUE CIBLE : ${brandName}
${strategyReason?.trim() ? `Raison strategy : ${strategyReason.trim()}` : ""}
${angle?.trim() ? `Angle recommandé : ${angle.trim()}` : ""}

Nom : ${name}
Niches : ${(talent.niches || []).join(", ") || "—"}
Stats : ${formatTalentStatsBits(talent, ig)}
IG : ${handle ? `@${handle} — ${igUrl}` : "—"}
Présentation : ${talent.presentation?.trim() || "—"}
Collabs : ${uniqueCollabs.join(", ") || "—"}
Perf CRM :
${formatCrmContentPerformanceBlock(talent)}
IG scrapé (${ig.note}) : ${ig.fullName || "—"} / ${ig.biography || "—"}
Captions :
${ig.captions.slice(0, 8).map((c, i) => `${i + 1}. ${c}`).join("\n") || "(aucune)"}

Utilise web_search / x_search. Réponds UNIQUEMENT en JSON :
{"whoTheyAre":"...","whatTheyDo":"...","profileAnalysis":"...","contentThemes":"...","whyRelevant":"...","proofPoints":"...","sourcesUsed":"..."}
`;
  const text = await xaiResponse(prompt, {
    tools: [...TALENT_RESEARCH_TOOLS],
    timeoutMs: 120_000,
  });
  const parsed = parseTalentJson(text);
  return {
    talentId: talent.id,
    name,
    ...parsed,
    sourcesUsed: parsed.sourcesUsed || ig.note,
  };
}

async function prepMission(args: {
  missionId: string;
  brandName: string;
  contacts: Array<{
    firstname: string;
    lastname: string;
    email: string;
    role?: string;
    market?: string;
  }>;
}) {
  const mission = await prisma.contactMission.findUnique({
    where: { id: args.missionId },
  });
  if (!mission) throw new Error(`Mission ${args.missionId} introuvable`);

  console.log(`\n=== ${args.brandName} brand research ===`);
  const brandResearch = await researchOneBrand(
    args.brandName,
    "FR",
    undefined,
    undefined,
    { talentProspecting: true, forceRefresh: false }
  );
  console.log("brand ok", Object.keys(brandResearch));

  console.log(`=== ${args.brandName} talent research (Arthur) ===`);
  const talentResearchItem = await researchTalent(
    args.brandName,
    mission.strategyReason,
    mission.recommendedAngle
  );
  console.log("talent ok", talentResearchItem.name, talentResearchItem.whyRelevant.slice(0, 120));

  const prev =
    mission.castingResearchSnapshot &&
    typeof mission.castingResearchSnapshot === "object"
      ? (mission.castingResearchSnapshot as Record<string, unknown>)
      : {};

  const nextSnap = {
    ...prev,
    brandName: args.brandName,
    brandResearch: {
      recentCampaigns: brandResearch.recentCampaigns,
      newProducts: brandResearch.newProducts,
      availabilityFrEu: brandResearch.availabilityFrEu,
      brandPositioning: brandResearch.brandPositioning,
      influenceStrategy: brandResearch.influenceStrategy,
    },
    talentResearch: [talentResearchItem],
    savedAt: new Date().toISOString(),
    writingPrepNote: "swa-c-prep-bmw-rb",
  };

  await prisma.contactMission.update({
    where: { id: args.missionId },
    data: {
      clientContacts: args.contacts,
      clientLanguage: "fr",
      awaitingContactsCompletion: false,
      enrichissementWaivedAt: mission.enrichissementWaivedAt || new Date(),
      castingResearchSnapshot: nextSnap,
    },
  });

  console.log(`saved ${args.brandName}: contacts=${args.contacts.length}, CI preserved=${Boolean(prev.commercialIntelligence)}`);
}

async function enrichBmwCrmEmails() {
  // Contacts CRM déjà présents sans email — on complète avec les emails connus (CI/historique),
  // sans créer de destinataires hors CRM.
  const updates: Array<{ id: string; email: string }> = [
    { id: "cmwf289kq009nc8ajl5ybqnq9", email: "clarisse@ykone.com" }, // Clarisse Verger
    { id: "cmwf289jw009lc8ajn3bnznph", email: "louise@ykone.com" }, // Louise Lesur
  ];
  for (const u of updates) {
    await prisma.marqueContact.update({
      where: { id: u.id },
      data: { email: u.email, emailLookupStatus: "FOUND" },
    });
  }
  console.log("BMW CRM emails enriched:", updates.map((u) => u.email).join(", "));
}

async function main() {
  await enrichBmwCrmEmails();

  await prepMission({
    missionId: BMW_MISSION,
    brandName: "BMW",
    contacts: [
      {
        firstname: "Clarisse",
        lastname: "Verger",
        email: "clarisse@ykone.com",
        role: "Account Director",
        market: "FR",
      },
      {
        firstname: "Louise",
        lastname: "Lesur",
        email: "louise@ykone.com",
        role: "Influence Campaign Lead",
        market: "FR",
      },
    ],
  });

  await prepMission({
    missionId: RB_MISSION,
    brandName: "Redbull",
    contacts: [
      {
        firstname: "Emma",
        lastname: "Kayser",
        email: "emma.kayser@redbull.com",
        role: "Fitness creators France",
        market: "FR",
      },
    ],
  });

  console.log("\nDONE — prêt pour test app variante C (pas d’envoi).");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
