/**
 * Rédige le mail INDIV Kapten × Océane à partir de la synthèse benchmark.
 * Aucun envoi. Respecte les restrictions agent (pas mini-deck / pas excuse sur-sollicitation).
 */
import { writeFileSync, readFileSync } from "fs";
import { PrismaClient } from "@prisma/client";
import { buildIndivSalesWritingPrompt } from "../src/lib/indiv-sales-copy/prompt";
import {
  formatCommercialIntelForPrompt,
  INDIV_SALES_AGENT_PROMPT_VERSION,
} from "../src/lib/commercial-intelligence-agent";
import { emptyMetrics } from "../src/lib/commercial-intelligence-agent/metrics";
import { xaiResponse } from "../src/lib/xai";

const prisma = new PrismaClient();

async function main() {
  const reportPath =
    process.env.CI_REPORT || "/tmp/commercial-intel-kapten-oceane-v2.json";
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  const intelResult = {
    global: report.analysis.global,
    context: report.analysis.context,
    metrics: {
      ...emptyMetrics(report.model || "gpt-5.2"),
      ...(report.metricsFull || {}),
      verifiedThreadIds:
        report.metricsFull?.verifiedThreadIds ||
        (report.gmailLinks || [])
          .filter((l: { verified?: boolean }) => l.verified !== false)
          .map((l: { threadId: string }) => l.threadId),
    },
    suspendProspecting: false,
    suspendReason: null,
  };

  const talent = await prisma.talent.findUnique({
    where: { id: report.talentId },
    select: {
      prenom: true,
      nom: true,
      instagram: true,
      niches: true,
      stats: { select: { igFollowers: true, ttFollowers: true } },
    },
  });
  const brandName = report.brand;
  const talentName = report.talent;
  const commercialHistoryBlock = formatCommercialIntelForPrompt(
    intelResult as any,
    "fr"
  );

  const ig = talent?.instagram ? `@${String(talent.instagram).replace(/^@/, "")}` : "";
  const prompt = buildIndivSalesWritingPrompt({
    language: "fr",
    brandName,
    brandNameToken: brandName,
    firstNameToken: "Agathe",
    talentName,
    talentInstagramHtml: ig || null,
    mediaKitUrl: null,
    useTutoiement: false,
    selectedContextBrief: [
      "CONTEXTE CARTE",
      `Marque: ${brandName}`,
      `Talent: ${talentName}`,
      `Destinataire: Agathe Chaignaud`,
      `Angle commercial (indication, pas un brief créatif imposé): ${
        report.recommendedAngle || "—"
      }`,
      `Décision agent: ${report.decision}`,
    ].join("\n"),
    talentsBlock: `- ${talentName}${ig ? ` (${ig})` : ""} — ${
      Array.isArray(talent?.niches) ? talent!.niches.join(", ") : "lifestyle"
    } — IG ${talent?.stats?.igFollowers || "—"}`,
    hopeLine: "Au plaisir d'échanger",
    greeting: "Bonjour Agathe,",
    closing: "Belle journée,",
    senderFirstName: "Leyna",
    commercialHistoryBlock,
  });

  const draftStarted = Date.now();
  const text = await xaiResponse(prompt, {
    model: "grok-4.20-reasoning",
    timeoutMs: 120_000,
  });
  const jsonMatch = String(text || "").match(/\{[\s\S]*\}/);
  let subject = "";
  let body = "";
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      subject = String(parsed.subject || "").trim();
      body = String(parsed.body || "").trim();
    } catch {
      body = String(text || "").trim();
    }
  } else {
    body = String(text || "").trim();
  }

  const out = {
    promptVersion: INDIV_SALES_AGENT_PROMPT_VERSION,
    modelDraft: "grok-4.20-reasoning",
    modelIntel: report.model,
    draftDurationMs: Date.now() - draftStarted,
    decision: report.decision,
    subject,
    body,
    noSend: true,
  };
  writeFileSync("/tmp/commercial-intel-kapten-mail-v2.json", JSON.stringify(out, null, 2));
  console.log("SUBJECT:", subject);
  console.log("--- BODY ---");
  console.log(body);
  console.log("---");
  console.log("wrote /tmp/commercial-intel-kapten-mail-v2.json");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
