/**
 * Comparaison rédactionnelle :
 * A — Compact Context (réutilise résultats existants Desktop)
 * B — Free Writing, GPT-5.2 params identiques
 * C — Free Writing + reasoning.effort=medium
 *
 * Missions : BMW × Arthur, HOKA × Arthur (Joey cold).
 * Mêmes données compact ; aucun Gmail, aucun envoi.
 *
 *   pnpm exec tsx scripts/compare-compact-vs-free-writing.ts
 */
import "dotenv/config";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "fs";
import { join } from "path";
import { PrismaClient } from "@prisma/client";
import { resolveTalentCustomKitUrl } from "../src/lib/custom-kit-media";
import { normalizeInstagramHandle } from "../src/lib/social-links";
import {
  buildCompactSalesWritingContext,
  runSalesWritingMultiDraft,
  resolveRecipientTutoiement,
} from "../src/lib/sales-writing-agent";

const BMW = "cmx3gaqwf0044l308wjvg22uv";
const HOKA = "cmww1qevx0009jk08e4deun3r";
const EXISTING_A = join(
  process.env.HOME || "/Users/sofian",
  "Desktop",
  "compact-four-missions.json"
);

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
  return [t0.whoTheyAre, t0.whatTheyDo, t0.contentThemes, t0.whyRelevant, t0.proofPoints]
    .filter(Boolean)
    .join("\n");
}

async function resolveLinks(talentId: string | null | undefined, talentName: string) {
  let prenom = "";
  let nom = "";
  let instagram: string | null = null;
  if (talentId) {
    const t = await prisma.talent.findUnique({
      where: { id: talentId },
      select: { prenom: true, nom: true, instagram: true },
    });
    if (t) {
      prenom = t.prenom || "";
      nom = t.nom || "";
      instagram = t.instagram;
    }
  }
  if (!prenom) {
    const parts = talentName.trim().split(/\s+/);
    prenom = parts[0] || "";
    nom = parts.slice(1).join(" ") || "";
  }
  const kitUrl = resolveTalentCustomKitUrl({ prenom, nom, fullName: talentName });
  const handle = normalizeInstagramHandle(instagram);
  const igHtml = handle
    ? `<a href="https://instagram.com/${handle}"><strong>${prenom} ${nom}</strong></a>`
    : null;
  return { igHtml, kitUrl };
}

async function buildContextForMission(id: string, joeyCold: boolean) {
  const m = await prisma.contactMission.findUnique({
    where: { id },
    select: {
      id: true,
      targetBrand: true,
      creatorName: true,
      talentId: true,
      clientContacts: true,
      castingResearchSnapshot: true,
    },
  });
  if (!m) throw new Error(`mission ${id} introuvable`);
  const snap = (m.castingResearchSnapshot || {}) as Record<string, unknown>;
  const talentName = String(m.creatorName || "");
  const brandName = String(m.targetBrand || "");
  const links = await resolveLinks(m.talentId, talentName);

  let recipients: Array<{ email: string; name: string | null; useTutoiement: boolean }>;
  if (joeyCold) {
    recipients = [
      {
        email: "influence@hoka.example",
        name: "Influence Hoka",
        useTutoiement: false,
      },
    ];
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
            joeyCold: false,
            ciSnap: snap.commercialIntelligence,
          }),
        };
      })
      .filter(Boolean) as typeof recipients;
  }

  const built = buildCompactSalesWritingContext({
    language: "fr",
    brandName,
    talentName,
    talentInstagramHtml: links.igHtml,
    mediaKitUrl: links.kitUrl,
    senderVoice: joeyCold ? "joey" : "leyna",
    senderFirstName: joeyCold ? "Joey" : "Leyna",
    recipients,
    commercialIntelSnap: joeyCold
      ? null
      : ((snap.commercialIntelligence as object) || null),
    brandContextBlock: brandBlock(snap),
    talentBlock: talentBlock(snap),
    joeyCold,
  });

  return {
    missionId: id,
    brandName,
    talentName,
    links,
    recipients: built.compactBrief.recipients,
    context: built.context,
    brief: built.compactBrief.renderedBrief,
  };
}

function loadVariantA(missionId: string): unknown | null {
  if (!existsSync(EXISTING_A)) return null;
  const all = JSON.parse(readFileSync(EXISTING_A, "utf8")) as Array<
    Record<string, unknown>
  >;
  return all.find((r) => r.missionId === missionId) || null;
}

async function runFree(args: {
  label: string;
  context: ReturnType<typeof buildCompactSalesWritingContext>["context"] | Awaited<ReturnType<typeof buildContextForMission>>["context"];
  reasoningEffort?: "medium" | null;
}) {
  try {
    const result = await runSalesWritingMultiDraft({
      context: args.context,
      adminTest: true,
      comparisonOnly: true,
      promptProfile: "free_writing",
      captureRawLlmIo: true,
      reasoningEffort: args.reasoningEffort || null,
    });
    return {
      label: args.label,
      ok: true as const,
      promptVersion: result.promptVersion,
      model: result.model,
      reasoningEffort: args.reasoningEffort || null,
      metrics: result.metrics,
      drafts: result.drafts,
      rawLlmIo: result.rawLlmIo,
    };
  } catch (e) {
    return {
      label: args.label,
      ok: false as const,
      error: e instanceof Error ? e.message : String(e),
      reasoningEffort: args.reasoningEffort || null,
    };
  }
}

async function main() {
  const cases = [
    { id: BMW, label: "BMW × Arthur", joeyCold: false },
    { id: HOKA, label: "Joey cold × Hoka / Arthur", joeyCold: true },
  ];

  const report: unknown[] = [];
  const txt: string[] = [
    `A Compact (réutilisé) vs B Free Writing vs C Free Writing+reasoning medium`,
    `Mêmes données Compact Context · gpt-5.2 · ${new Date().toISOString()}`,
    "",
  ];

  for (const c of cases) {
    console.log(`\n▶ ${c.label}`);
    const built = await buildContextForMission(c.id, c.joeyCold);
    const variantA = loadVariantA(c.id);
    if (!variantA) {
      console.warn("  ⚠ Variant A introuvable dans compact-four-missions.json");
    } else {
      console.log("  A: réutilisé depuis Desktop");
    }

    console.log("  B: free_writing…");
    const variantB = await runFree({
      label: "B_free_writing",
      context: built.context,
      reasoningEffort: null,
    });
    if (variantB.ok) {
      console.log(
        `     $${variantB.metrics.estimatedCostUsd.toFixed(4)} · ${variantB.metrics.durationMs}ms · llm=${variantB.metrics.llmCalls}`
      );
    } else {
      console.log("     ERROR", variantB.error);
    }

    console.log("  C: free_writing + reasoning medium…");
    const variantC = await runFree({
      label: "C_free_writing_reasoning_medium",
      context: built.context,
      reasoningEffort: "medium",
    });
    if (variantC.ok) {
      console.log(
        `     $${variantC.metrics.estimatedCostUsd.toFixed(4)} · ${variantC.metrics.durationMs}ms · llm=${variantC.metrics.llmCalls}`
      );
    } else {
      console.log("     ERROR (reasoning medium peut être non supporté):", variantC.error);
    }

    const row = {
      case: c.label,
      missionId: c.id,
      joeyCold: c.joeyCold,
      verifiedLinks: built.links,
      recipients: built.recipients,
      briefChars: built.brief.length,
      A_compact_reused: variantA,
      B_free_writing: variantB,
      C_free_writing_reasoning_medium: variantC,
    };
    report.push(row);

    txt.push(`\n${"=".repeat(88)}\n## ${c.label}\n${"=".repeat(88)}`);
    // A
    txt.push(`\n### A — Compact Context (réutilisé)`);
    if (variantA && typeof variantA === "object") {
      const a = variantA as any;
      txt.push(
        `coût=$${a.metrics?.estimatedCostUsd} · durée=${a.metrics?.durationMs}ms · llm=${a.metrics?.llmCalls} · rw=${a.metrics?.rewriteCount}`
      );
      for (const d of a.drafts || []) {
        txt.push(
          `\n--- A · ${d.email} · ${d.decision} · QC=${d.qc?.passed} ---`
        );
        txt.push(`Objet: ${d.subject}`);
        txt.push(`Opp: ${d.commercialOpportunityChosen}`);
        txt.push(`\n${d.bodyText}\n`);
      }
    } else {
      txt.push("(absent)");
    }

    for (const [key, v] of [
      ["B — Free Writing", variantB],
      ["C — Free Writing + reasoning medium", variantC],
    ] as const) {
      txt.push(`\n### ${key}`);
      if (!v.ok) {
        txt.push(`ERROR: ${v.error}`);
        continue;
      }
      txt.push(
        `coût=$${v.metrics.estimatedCostUsd} · durée=${v.metrics.durationMs}ms · llm=${v.metrics.llmCalls} · rw=${v.metrics.rewriteCount} · reasoning=${v.reasoningEffort}`
      );
      for (const d of v.drafts) {
        txt.push(
          `\n--- ${key.slice(0, 1)} · ${d.email} · ${d.decision} · QC=${d.qc.passed} blocking=${(d.qc.blocking || []).join(",") || "—"} ---`
        );
        txt.push(`Objet: ${d.subject}`);
        txt.push(`Opp: ${d.commercialOpportunityChosen}`);
        txt.push(`Raison: ${d.commercialOpportunityReason}`);
        txt.push(`\n${d.bodyText}\n`);
        txt.push(`--- HTML ---\n${d.bodyHtml}\n`);
      }
      if (v.rawLlmIo?.passes?.length) {
        txt.push(`--- RAW (${v.rawLlmIo.passes.length} pass) ---`);
        for (const p of v.rawLlmIo.passes) {
          txt.push(`pass=${p.pass} model=${p.model}`);
          txt.push(`rawResponseText:\n${p.rawResponseText}\n`);
        }
      }
    }
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = join(process.cwd(), "tmp");
  mkdirSync(outDir, { recursive: true });
  const jsonPath = join(outDir, `compact-vs-free-${stamp}.json`);
  const txtPath = join(outDir, `compact-vs-free-${stamp}.txt`);
  const deskJson = join(
    process.env.HOME || "/Users/sofian",
    "Desktop",
    "compact-vs-free-writing.json"
  );
  const deskTxt = join(
    process.env.HOME || "/Users/sofian",
    "Desktop",
    "compact-vs-free-writing.txt"
  );
  writeFileSync(jsonPath, JSON.stringify(report, null, 2), "utf8");
  writeFileSync(txtPath, txt.join("\n"), "utf8");
  writeFileSync(deskJson, JSON.stringify(report, null, 2), "utf8");
  writeFileSync(deskTxt, txt.join("\n"), "utf8");
  console.log(`\n✅ ${deskTxt}\n   ${deskJson}`);
  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
