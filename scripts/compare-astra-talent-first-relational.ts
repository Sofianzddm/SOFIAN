/**
 * Bench isolé — Talent First + Compact Context relationnel.
 * Red Bull (priorité) puis BMW (non-régression). Astra Medium.
 * Pas de Grok/Gmail/Library/envoi. Hors branchement prod Talent First.
 *
 *   pnpm exec tsx scripts/compare-astra-talent-first-relational.ts
 */
import "dotenv/config";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import OpenAI from "openai";
import { PrismaClient } from "@prisma/client";
import { resolveTalentCustomKitUrl } from "../src/lib/custom-kit-media";
import { normalizeInstagramHandle } from "../src/lib/social-links";
import { estimateCostUsd } from "../src/lib/commercial-intelligence-agent/metrics";
import {
  buildCompactSalesWritingContext,
  runSalesWritingQc,
  resolveRecipientTutoiement,
} from "../src/lib/sales-writing-agent";
import { polishSalesWritingLinks as polishLinks } from "../src/lib/sales-writing-agent/link-polish";
import { plainTextFromHtml } from "../src/lib/sales-writing-agent/schema";
import { resolveSwaTemplateVars } from "../src/lib/sales-writing-agent/recipient-drafts";
import { SALES_WRITING_PROMPT_VERSION } from "../src/lib/sales-writing-agent/version";
import type { SalesWritingContextBundle } from "../src/lib/sales-writing-agent/types";

process.env.SALES_WRITING_MODEL = "gpt-6.2-astra";
process.env.SALES_WRITING_FREE_WRITING_EDITORIAL = "1";
process.env.SALES_WRITING_AGENT_ENABLED =
  process.env.SALES_WRITING_AGENT_ENABLED || "1";

const MODEL = "gpt-6.2-astra";
const OUT_DIR = join(process.env.HOME || "/Users/sofian", "Desktop");
const TMP_DIR = join(process.cwd(), "tmp");
const prisma = new PrismaClient();

const CASES = [
  {
    id: "cmx3gbufp003ljm08cif6hvsp",
    label: "Red Bull × Arthur → Emma",
    maxRecipients: 1 as number | undefined,
    forceRecipients: undefined as
      | Array<{ email: string; name: string }>
      | undefined,
  },
  {
    id: "cmx3gaqwf0044l308wjvg22uv",
    label: "BMW × Arthur → Clarisse (contrôle)",
    forceRecipients: [
      { email: "clarisse@ykone.com", name: "Clarisse Verger" },
    ],
    maxRecipients: undefined,
  },
];

const TALENT_FIRST = `Tu es un excellent commercial chez Glow Up Agency, une agence de Talent Management.

Ton métier est de représenter les talents de l'agence, de susciter l'intérêt des marques et de créer des opportunités commerciales.

Analyse librement les informations disponibles. Comprends la relation avec le destinataire, son actualité et les opportunités commerciales.

Présente le talent en valorisant sa personnalité, ses contenus, ses projets et son actualité.

Le premier mail doit donner envie au destinataire de découvrir le talent et d'échanger avec nous.

Tu n'as pas besoin de proposer un concept publicitaire, une activation ou une démonstration produit pour justifier la pertinence d'un talent. En l'absence de brief précis, privilégie la présentation du profil.

Les recherches marque servent à comprendre le client. Leurs informations ne doivent être utilisées dans le mail que lorsqu'elles apportent une réelle valeur commerciale.

Rédige comme un commercial humain, chaleureux, spontané et professionnel.

Respecte les faits, la relation individuelle, les liens fournis et les contraintes commerciales. Environ 80 à 110 mots.`;

const JSON_CONTRACT = `Réponds UNIQUEMENT en JSON valide (contrat application) :
{
  "decision": "DRAFT_READY|NEEDS_REWRITE|NO_RELEVANT_ANGLE|BLOCKED",
  "subject": "...",
  "body": "...",
  "angleUsed": "...",
  "commercialOpportunityChosen": "...",
  "commercialOpportunityReason": "...",
  "commercialOpportunityFacts": ["..."],
  "language": "fr|en",
  "blockedReason": null,
  "noAngleReason": null,
  "selfQcNotes": []
}
Un seul champ body (prose naturelle ; HTML minimal seulement pour les liens fournis). Pas d'envoi automatique.
angleUsed = raison commerciale de présenter le talent (pas un concept pub). Absence de concept ≠ absence d'angle.
BLOCKED uniquement si opt-out / interdiction commerciale explicite — pas pour MANUAL_REVIEW / canSend=false.`;

function stripCreativeInvites(brief: string): string {
  return brief
    .split("\n")
    .filter((line) => !/rapprochement créatif/i.test(line.trim()))
    .join("\n");
}

function buildPrompt(ctx: SalesWritingContextBundle): string {
  const brief = stripCreativeInvites(
    String(ctx.commercialIntelSummary || "").trim()
  );
  const recipients = ctx.recipients
    .map(
      (r, i) =>
        `${i + 1}. ${r.name || "?"} <${r.email}> | familiarity=${r.familiarity} | tutoiement=${r.useTutoiement} | relation=${r.relationshipSummary}`
    )
    .join("\n");
  const multi = ctx.recipients
    .map(
      (r, i) =>
        `${i + 1}. ${r.name || "?"} <${r.email}> · familiarity=${r.familiarity} · tutoiement=${r.useTutoiement}`
    )
    .join("\n");
  return `PROMPT VERSION: ${SALES_WRITING_PROMPT_VERSION} · PROFILE: talent_first+relational_context (experimental bench)

${TALENT_FIRST}

INFORMATIONS FOURNIES :
MARQUE : ${ctx.brandName}
TALENT : ${ctx.talentName}
EXPÉDITEUR : ${ctx.senderFirstName}

PÉRIMÈTRES DESTINATAIRES (strict — jamais mélanger familiarité entre personnes) :
${recipients}

${brief}

LIENS FOURNIS :
- IG HTML : ${ctx.talentInstagramHtml || "(aucun)"}
- Kit média : ${ctx.mediaKitUrl || "(aucun)"}

${JSON_CONTRACT}

MODE MULTI-DESTINATAIRES : produis exactement ${ctx.recipients.length} brouillons distincts (un par destinataire).
DESTINATAIRES :
${multi}

JSON uniquement :
{
  "drafts": [
    {
      "email": "email exact du destinataire",
      "decision": "DRAFT_READY|NEEDS_REWRITE|NO_RELEVANT_ANGLE|BLOCKED",
      "subject": "...",
      "body": "...",
      "angleUsed": "...",
      "commercialOpportunityChosen": "...",
      "commercialOpportunityReason": "...",
      "commercialOpportunityFacts": ["..."],
      "language": "fr|en",
      "blockedReason": null,
      "noAngleReason": null
    }
  ]
}
Un objet par email, même ordre.`;
}

function extractOutputText(response: unknown): string {
  const r = response as {
    output_text?: string;
    output?: Array<{
      content?: Array<{ type?: string; text?: string }>;
    }>;
  };
  if (typeof r?.output_text === "string" && r.output_text.trim()) {
    return r.output_text;
  }
  const parts: string[] = [];
  for (const item of r?.output || []) {
    for (const c of item.content || []) {
      if (c?.type === "output_text" && typeof c.text === "string") {
        parts.push(c.text);
      }
    }
  }
  return parts.join("\n");
}

function brandBlock(snap: Record<string, unknown>): string {
  const br = snap.brandResearch as Record<string, string> | undefined;
  if (!br) return "";
  return [
    br.newProducts ? `New products: ${br.newProducts}` : "",
    br.brandPositioning ? `Positioning: ${br.brandPositioning}` : "",
    br.influenceStrategy ? `Influence: ${br.influenceStrategy}` : "",
    br.recentCampaigns ? `Campaigns: ${br.recentCampaigns}` : "",
    br.availabilityFrEu ? `Availability: ${br.availabilityFrEu}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function talentObserved(snap: Record<string, unknown>): string {
  const list = Array.isArray(snap.talentResearch)
    ? (snap.talentResearch as Array<Record<string, string>>)
    : [];
  const t0 = list[0];
  if (!t0) return "";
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

function linksFor(talentName: string, snap: Record<string, unknown>) {
  const list = Array.isArray(snap.talentResearch)
    ? (snap.talentResearch as Array<Record<string, string>>)
    : [];
  const blob = JSON.stringify(list[0] || {});
  const m =
    blob.match(/instagram\.com\/([A-Za-z0-9._]+)/i) ||
    blob.match(/@([A-Za-z0-9._]+)/);
  const handle = m?.[1] ? normalizeInstagramHandle(m[1]) : null;
  return {
    igHtml: handle
      ? `<a href="https://instagram.com/${handle}"><strong>${talentName}</strong></a>`
      : null,
    kitUrl: resolveTalentCustomKitUrl({ fullName: talentName }),
  };
}

function analyzeMail(text: string) {
  return {
    mentionsLolaHyrox: /lola|hyrox/i.test(text),
    mentionsLola: /lola/i.test(text),
    mentionsHyrox: /hyrox/i.test(text),
    offersGifting: /gift(ing)?|prêt (de |produit)|dotation|je (vous |te )?propose.*(gratuit|offrir|envoyer des produits)/i.test(
      text
    ),
    offersOtherTalentGifting: /lola|shipping|envoi (de )?produits/i.test(text) &&
      /gift|offrir|prêt|dotation/i.test(text),
    decisionBlocked: false as boolean,
  };
}

async function callArm(args: {
  label: string;
  systemPrompt: string;
  context: SalesWritingContextBundle;
  primaryEmail: string;
}) {
  const client = new OpenAI({
    apiKey: String(process.env.OPENAI_API_KEY || "").trim(),
  });
  const t0 = Date.now();
  const response = await (client as any).responses.create({
    model: MODEL,
    store: false,
    input: [
      {
        role: "system",
        content: [{ type: "input_text", text: args.systemPrompt }],
      },
      {
        role: "user",
        content: [
          {
            type: "input_text",
            text: "Rédige le(s) mail(s) commercial(aux) pour le(s) destinataire(s) listé(s). JSON valide uniquement selon le schéma demandé (drafts[]).",
          },
        ],
      },
    ],
    text: { format: { type: "json_object" } },
    reasoning: { effort: "medium" },
  });
  const durationMs = Date.now() - t0;
  const rawText = extractOutputText(response);
  const usage = (response as { usage?: Record<string, unknown> })?.usage || {};
  const inDet = (usage.input_tokens_details || {}) as Record<string, number>;
  const outDet = (usage.output_tokens_details || {}) as Record<string, number>;
  const usageNorm = {
    inputTokens: Number(usage.input_tokens || 0) || 0,
    outputTokens: Number(usage.output_tokens || 0) || 0,
    cachedTokens: Number(inDet.cached_tokens || 0) || 0,
    reasoningTokens: Number(outDet.reasoning_tokens || 0) || 0,
  };

  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    const m = rawText.match(/\{[\s\S]*\}/);
    if (m) parsed = JSON.parse(m[0]);
  }
  if (!parsed) throw new Error(`${args.label}: JSON non parseable`);

  let draftRaw: Record<string, unknown> = parsed;
  if (Array.isArray(parsed.drafts)) {
    const want = args.primaryEmail.toLowerCase();
    const hit = (parsed.drafts as Array<Record<string, unknown>>).find(
      (d) => String(d.email || "").toLowerCase() === want
    );
    draftRaw = hit || (parsed.drafts[0] as Record<string, unknown>) || parsed;
  }

  const firstName =
    String(args.context.recipients[0]?.name || "")
      .trim()
      .split(/\s+/)[0] || "";
  let subject = String(draftRaw.subject || "").trim();
  let bodyField = String(
    draftRaw.body || draftRaw.bodyHtml || draftRaw.bodyText || ""
  ).trim();
  let bodyHtml = bodyField.includes("<")
    ? bodyField
    : bodyField.replace(/\n/g, "<br />");
  subject = resolveSwaTemplateVars(subject, {
    company: args.context.brandName,
    firstname: firstName,
    ownerFirstname: args.context.senderFirstName,
  });
  bodyHtml = resolveSwaTemplateVars(bodyHtml, {
    company: args.context.brandName,
    firstname: firstName,
    ownerFirstname: args.context.senderFirstName,
  });
  bodyHtml = polishLinks(bodyHtml, args.context);
  const bodyText = plainTextFromHtml(bodyHtml);
  const qc = runSalesWritingQc({
    subject,
    bodyHtml,
    bodyText,
    language: "fr",
    context: args.context,
  });
  const decision = String(draftRaw.decision || "");
  const signals = analyzeMail(`${subject}\n${bodyText}\n${draftRaw.angleUsed || ""}`);
  signals.decisionBlocked = decision === "BLOCKED";

  return {
    label: args.label,
    systemPromptChars: args.systemPrompt.length,
    confirmedByApi: {
      model: String((response as { model?: string })?.model || MODEL),
      reasoning: (response as { reasoning?: unknown })?.reasoning ?? null,
    },
    durationMs,
    usage: usageNorm,
    estimatedCostUsd: estimateCostUsd({
      model: MODEL,
      inputTokens: usageNorm.inputTokens,
      outputTokens: usageNorm.outputTokens,
      cachedTokens: usageNorm.cachedTokens,
    }),
    rawText,
    draft: {
      email: String(draftRaw.email || args.primaryEmail),
      decision,
      subject,
      bodyHtml,
      bodyText,
      angleUsed: String(draftRaw.angleUsed || ""),
      commercialOpportunityChosen: String(
        draftRaw.commercialOpportunityChosen || ""
      ),
      commercialOpportunityReason: String(
        draftRaw.commercialOpportunityReason || ""
      ),
      commercialOpportunityFacts: Array.isArray(
        draftRaw.commercialOpportunityFacts
      )
        ? draftRaw.commercialOpportunityFacts
        : [],
    },
    qc,
    signals,
  };
}

async function runCase(c: (typeof CASES)[number]) {
  const m = await prisma.contactMission.findUnique({
    where: { id: c.id },
    select: {
      targetBrand: true,
      creatorName: true,
      clientContacts: true,
      castingResearchSnapshot: true,
    },
  });
  if (!m) throw new Error(`missing ${c.id}`);
  const snap = (m.castingResearchSnapshot || {}) as Record<string, unknown>;
  const ci = snap.commercialIntelligence || null;
  if (!ci) throw new Error(`${c.label}: CI manquant`);
  const brandName = String(m.targetBrand || "");
  const talentName = String(m.creatorName || "");
  const bb = brandBlock(snap);
  const tb = talentObserved(snap);
  if (!bb.trim() || !tb.trim()) throw new Error(`${c.label}: research manquante`);

  let recipients: Array<{ email: string; name: string; useTutoiement: boolean }>;
  if (c.forceRecipients?.length) {
    recipients = c.forceRecipients.map((r) => ({
      email: r.email,
      name: r.name,
      useTutoiement: resolveRecipientTutoiement({
        email: r.email,
        name: r.name,
        joeyCold: false,
        ciSnap: ci,
      }),
    }));
  } else {
    const contacts = Array.isArray(m.clientContacts)
      ? (m.clientContacts as Array<{ email?: string; name?: string }>)
      : [];
    const picked = contacts
      .filter((x) => String(x.email || "").includes("@"))
      .slice(0, c.maxRecipients || 1);
    recipients = picked.map((r) => {
      const email = String(r.email);
      const name = String(r.name || email.split("@")[0]);
      return {
        email,
        name,
        useTutoiement: resolveRecipientTutoiement({
          email,
          name,
          joeyCold: false,
          ciSnap: ci,
        }),
      };
    });
  }
  if (!recipients.length) throw new Error(`${c.label}: no recipient`);

  const links = linksFor(talentName, snap);
  const built = buildCompactSalesWritingContext({
    language: "fr",
    brandName,
    talentName,
    talentInstagramHtml: links.igHtml,
    mediaKitUrl: links.kitUrl,
    senderVoice: "leyna",
    senderFirstName: "Leyna",
    recipients,
    commercialIntelSnap: ci as object,
    brandContextBlock: bb,
    talentBlock: tb,
    joeyCold: false,
    libraryExamples: [],
  });

  const systemPrompt = buildPrompt(built.context);
  const hasRelational = built.compactBrief.relationalContextNotes.length > 0;
  const draftConstraint = built.compactBrief.constraints.find((x) =>
    /RÉDACTION ≠ ENVOI|canDraft=true/i.test(x)
  );

  console.log(`\n##### ${c.label}`);
  console.log(
    `relationalNotes=${built.compactBrief.relationalContextNotes.length} · hasSection=${hasRelational} · draftConstraint=${Boolean(draftConstraint)}`
  );

  const arm = await callArm({
    label: c.label,
    systemPrompt,
    context: built.context,
    primaryEmail: recipients[0].email,
  });
  console.log(
    `done · ${arm.durationMs}ms · $${arm.estimatedCostUsd.toFixed(4)} · qc=${arm.qc.passed} · decision=${arm.draft.decision} · signals=${JSON.stringify(arm.signals)}`
  );
  console.log("OBJET:", arm.draft.subject);
  console.log("ANGLE:", arm.draft.angleUsed);
  console.log(arm.draft.bodyHtml);

  return {
    case: c,
    brandName,
    talentName,
    recipient: recipients[0],
    compact: {
      relationalContextNotes: built.compactBrief.relationalContextNotes,
      otherTalentCount: built.compactBrief.opportunities.filter(
        (o) => o.bucket === "other_talent"
      ).length,
      accessibleCount: built.compactBrief.opportunities.filter(
        (o) => o.bucket === "accessible"
      ).length,
      draftConstraint: draftConstraint || null,
      constraints: built.compactBrief.constraints,
    },
    arm,
  };
}

async function main() {
  if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY manquant");
  const results = [];
  for (const c of CASES) results.push(await runCase(c));

  const payload = {
    experimentId: "astra-talent-first-relational-context-v0",
    createdAt: new Date().toISOString(),
    constraints: {
      model: MODEL,
      reasoning: { effort: "medium" },
      profile: "talent_first",
      compactRelationalContext: true,
      library: false,
      noNewGrok: true,
      noNewGmail: true,
      noSend: true,
      gatesUnchanged: true,
    },
    missions: results,
  };

  mkdirSync(TMP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outPath = join(OUT_DIR, `astra-talent-first-relational-${stamp}.json`);
  writeFileSync(outPath, JSON.stringify(payload, null, 2));
  writeFileSync(
    join(TMP_DIR, `astra-talent-first-relational-${stamp}.json`),
    JSON.stringify(payload, null, 2)
  );
  console.log("\nWrote", outPath);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
