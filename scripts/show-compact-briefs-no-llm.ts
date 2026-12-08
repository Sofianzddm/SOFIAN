/**
 * Affiche les briefs compact_context des 4 missions de comparaison.
 * AUCUN appel LLM. Vérifie l’intégrité des sections essentielles.
 *
 *   pnpm exec tsx scripts/show-compact-briefs-no-llm.ts
 */
import "dotenv/config";
import { writeFileSync, mkdirSync } from "fs";
import { join } from "path";
import { PrismaClient } from "@prisma/client";
import {
  buildCompactCommercialBrief,
  assertCompactBriefIntegrity,
  resolveRecipientTutoiement,
} from "../src/lib/sales-writing-agent";

const CASES = [
  {
    id: "cmx3gaqwf0044l308wjvg22uv",
    label: "BMW × Arthur",
    joeyCold: false,
  },
  {
    id: "cmx3gbufp003ljm08cif6hvsp",
    label: "Red Bull × Arthur",
    joeyCold: false,
  },
  {
    id: "cmwt3pgxh000bjv07yxccdcl9",
    label: "House of CB × Océane",
    joeyCold: false,
    forceRecipients: [
      { email: "chantelle.stokes@houseofcb.com", name: "Chantelle Stokes" },
    ],
  },
  {
    id: "cmww1qevx0009jk08e4deun3r",
    label: "Joey cold × Hoka / Arthur",
    joeyCold: true,
    forceRecipients: [
      { email: "influence@hoka.example", name: "Influence Hoka" },
    ],
  },
] as const;

const prisma = new PrismaClient();

function brandBlock(snap: Record<string, unknown>): string {
  const br = snap.brandResearch as Record<string, string> | undefined;
  if (!br) return "";
  return [
    br.newProducts ? `New products: ${br.newProducts}` : "",
    br.brandPositioning ? `Positioning: ${br.brandPositioning}` : "",
    br.influenceStrategy ? `Influence: ${br.influenceStrategy}` : "",
    br.recentCampaigns ? `Campaigns: ${br.recentCampaigns}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function talentBlock(snap: Record<string, unknown>): string {
  const list = Array.isArray(snap.talentResearch)
    ? (snap.talentResearch as Array<Record<string, string>>)
    : [];
  const t0 = list[0];
  if (!t0) return "";
  // Observé uniquement — whyRelevant reste une hypothèse de fit (selectedAngleBrief).
  return [
    t0.whoTheyAre,
    t0.whatTheyDo,
    t0.profileAnalysis,
    t0.contentThemes,
    t0.proofPoints,
  ]
    .filter(Boolean)
    .join("\n");
}

function igFromTalentResearch(snap: Record<string, unknown>, talentName: string): string | null {
  const list = Array.isArray(snap.talentResearch)
    ? (snap.talentResearch as Array<Record<string, string>>)
    : [];
  const t0 = list[0];
  if (!t0) return null;
  const blob = JSON.stringify(t0);
  const m = blob.match(/@([A-Za-z0-9._]+)/) || blob.match(/instagram\.com\/([A-Za-z0-9._]+)/i);
  if (!m?.[1]) return null;
  const handle = m[1].replace(/^@/, "");
  return `<a href="https://instagram.com/${handle}"><strong>${talentName}</strong></a>`;
}

function kitForTalent(talentName: string): string | null {
  // Uniquement si on a un slug connu côté app — sinon null (pas d’invention)
  if (/arthur garcia/i.test(talentName)) {
    return "https://app.glowupagence.fr/kit/arthur-garcia";
  }
  if (/océane andrieu|oceane andrieu/i.test(talentName)) {
    // Ne pas inventer si non certain — laisser null pour tester anti-invention
    return null;
  }
  return null;
}

async function main() {
  const parts: string[] = [];
  const integrityAll: Array<{ label: string; ok: boolean; errors: string[] }> = [];

  for (const c of CASES) {
    const m = await prisma.contactMission.findUnique({
      where: { id: c.id },
      select: {
        id: true,
        targetBrand: true,
        creatorName: true,
        clientContacts: true,
        castingResearchSnapshot: true,
      },
    });
    if (!m) {
      parts.push(`\n## ${c.label}\nMISSION INTROUVABLE\n`);
      integrityAll.push({ label: c.label, ok: false, errors: ["mission introuvable"] });
      continue;
    }
    const snap = (m.castingResearchSnapshot || {}) as Record<string, unknown>;
    const talentName = String(m.creatorName || "");
    const brandName = String(m.targetBrand || "");

    let recipients: Array<{ email: string; name: string | null; useTutoiement: boolean }>;
    if ("forceRecipients" in c && c.forceRecipients) {
      recipients = c.forceRecipients.map((r) => ({
        email: r.email,
        name: r.name,
        useTutoiement: c.joeyCold
          ? false
          : resolveRecipientTutoiement({
              email: r.email,
              name: r.name,
              joeyCold: false,
              ciSnap: snap.commercialIntelligence,
            }),
      }));
    } else {
      const contacts = Array.isArray(m.clientContacts)
        ? (m.clientContacts as Array<Record<string, unknown>>)
        : [];
      recipients = contacts
        .map((ct) => {
          const email = String(ct.email || "")
            .trim()
            .toLowerCase();
          if (!email.includes("@")) return null;
          const name =
            [ct.firstname, ct.lastname]
              .map((x) => String(x || "").trim())
              .filter(Boolean)
              .join(" ") || null;
          return {
            email,
            name,
            useTutoiement: resolveRecipientTutoiement({
              email,
              name,
              joeyCold: c.joeyCold,
              ciSnap: c.joeyCold ? null : snap.commercialIntelligence,
            }),
          };
        })
        .filter(Boolean) as typeof recipients;
    }

    const igHtml = c.joeyCold
      ? igFromTalentResearch(snap, talentName)
      : igFromTalentResearch(snap, talentName);
    const kitUrl = c.joeyCold ? kitForTalent(talentName) : kitForTalent(talentName);

    const brief = buildCompactCommercialBrief({
      language: "fr",
      brandName,
      talentName,
      talentInstagramHtml: igHtml,
      mediaKitUrl: kitUrl,
      senderVoice: c.joeyCold ? "joey" : "leyna",
      senderFirstName: c.joeyCold ? "Joey" : "Leyna",
      recipients,
      commercialIntelSnap: c.joeyCold
        ? null
        : ((snap.commercialIntelligence as object) || null),
      brandContextBlock: brandBlock(snap),
      talentBlock: talentBlock(snap),
      // CRM non reconstruit ici (script lecture seule) — section absente si vide.
      crmTalentBlock: "",
      joeyCold: c.joeyCold,
    });

    const integrity = assertCompactBriefIntegrity(brief);
    integrityAll.push({ label: c.label, ok: integrity.ok, errors: integrity.errors });

    const buckets = brief.opportunities.reduce(
      (acc, o) => {
        acc[o.bucket] = (acc[o.bucket] || 0) + 1;
        return acc;
      },
      {} as Record<string, number>
    );

    parts.push(`\n${"=".repeat(88)}`);
    parts.push(`## ${c.label}`);
    parts.push(`mission=${c.id} · joeyCold=${c.joeyCold}`);
    parts.push(
      `intégrité: ${integrity.ok ? "OK" : "ÉCHEC"} ${integrity.errors.length ? JSON.stringify(integrity.errors) : ""}`
    );
    parts.push(`briefChars=${brief.renderedBrief.length} (pas de plafond 9000)`);
    parts.push(`buckets=${JSON.stringify(buckets)}`);
    parts.push(
      `destinataires=${brief.recipients.map((r) => `${r.name}<${r.email}> tu=${r.useTutoiement} intro=${r.presentationRule}`).join(" · ")}`
    );
    parts.push(`liens: ig=${Boolean(brief.verifiedLinks.talentInstagramHtml)} kit=${Boolean(brief.verifiedLinks.mediaKitUrl)}`);
    parts.push(`\n----- BRIEF COMPLET -----\n`);
    parts.push(brief.renderedBrief);
    parts.push(`\n----- FIN BRIEF -----\n`);
  }

  const report = parts.join("\n");
  const outDir = join(process.cwd(), "tmp");
  mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outPath = join(outDir, `compact-briefs-no-llm-${stamp}.txt`);
  const desk = join(
    process.env.HOME || "/Users/sofian",
    "Desktop",
    "compact-briefs-no-llm.txt"
  );
  writeFileSync(outPath, report, "utf8");
  writeFileSync(desk, report, "utf8");

  console.log(report);
  console.log("\n======= INTÉGRITÉ =======");
  for (const i of integrityAll) {
    console.log(
      `${i.ok ? "✅" : "❌"} ${i.label}${i.errors.length ? " — " + i.errors.join("; ") : ""}`
    );
  }
  console.log(`\nFichiers:\n  ${outPath}\n  ${desk}`);

  const failed = integrityAll.filter((x) => !x.ok);
  await prisma.$disconnect();
  if (failed.length) process.exit(1);
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
