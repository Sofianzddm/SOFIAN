/**
 * Bench isolé — Talent First actuel vs Talent First + Human Touch.
 * BMW × Arthur + Red Bull × Arthur. Astra Medium. Hors prod.
 * Pas de Grok/Gmail/Library/envoi. Aucune autre mécanique rédactionnelle.
 *
 *   pnpm exec tsx scripts/compare-astra-talent-first-human-touch.ts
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

type CaseDef = {
  id: string;
  label: string;
  forceRecipients?: Array<{ email: string; name: string }>;
  maxRecipients?: number;
};

const CASES: CaseDef[] = [
  {
    id: "cmx3gaqwf0044l308wjvg22uv",
    label: "BMW × Arthur → Clarisse",
    forceRecipients: [
      { email: "clarisse@ykone.com", name: "Clarisse Verger" },
    ],
  },
  {
    id: "cmx3gbufp003ljm08cif6hvsp",
    label: "Red Bull × Arthur → Emma",
    maxRecipients: 1,
  },
];

/** Talent First validé — inchangé. */
const TALENT_FIRST_CORE = `Tu es un excellent commercial chez Glow Up Agency, une agence de Talent Management.

Ton métier est de représenter les talents de l'agence, de susciter l'intérêt des marques et de créer des opportunités commerciales.

Analyse librement les informations disponibles. Comprends la relation avec le destinataire, son actualité et les opportunités commerciales.

Présente le talent en valorisant sa personnalité, ses contenus, ses projets et son actualité.

Le premier mail doit donner envie au destinataire de découvrir le talent et d'échanger avec nous.

Tu n'as pas besoin de proposer un concept publicitaire, une activation ou une démonstration produit pour justifier la pertinence d'un talent. En l'absence de brief précis, privilégie la présentation du profil.

Les recherches marque servent à comprendre le client. Leurs informations ne doivent être utilisées dans le mail que lorsqu'elles apportent une réelle valeur commerciale.

Rédige comme un commercial humain, chaleureux, spontané et professionnel.

Respecte les faits, la relation individuelle, les liens fournis et les contraintes commerciales. Environ 80 à 110 mots.`;

/** Dernier ajustement — Human Touch uniquement. */
const HUMAN_TOUCH = `Écris comme un excellent commercial qui connaît ses clients et aime sincèrement les talents qu'il représente.

Le destinataire doit ressentir une véritable envie de lui présenter le talent, et non une démonstration argumentée de sa compatibilité avec la marque.

Lorsque la relation le permet, adopte une introduction chaleureuse, des transitions naturelles et une conclusion conviviale.

Exploite les précédents échanges commerciaux lorsqu'ils constituent une raison naturelle de reprendre contact, notamment une discussion passée sur des projets similaires.

Privilégie des objets courts et commerciaux plutôt que des titres éditoriaux.

Évite les répétitions, les formulations excessivement travaillées et les conclusions abstraites.

Ne force ni la créativité, ni les statistiques, ni l'actualité produit, ni les références à l'historique.

Le mail doit donner envie de répondre, pas simplement démontrer la pertinence du profil.`;

const JSON_CONTRACT_SINGLE = `Réponds UNIQUEMENT en JSON valide (contrat application) :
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

angleUsed : décris simplement la raison commerciale de présenter ce talent à CE destinataire (personnalité, actualité, relation, opportunité). Aucun concept créatif, scénario pub, activation ou démo produit n'est requis. L'absence de concept publicitaire n'est PAS une absence d'angle commercial.`;

const JSON_CONTRACT_MULTI_SUFFIX = (n: number, list: string) => `
MODE MULTI-DESTINATAIRES : produis exactement ${n} brouillons distincts (un par destinataire).
DESTINATAIRES :
${list}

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
Un objet par email, même ordre.
angleUsed = raison commerciale de présenter le talent (pas un concept pub). Absence de concept ≠ absence d'angle.`;

function stripCreativeInvitesFromBrief(brief: string): string {
  return brief
    .split("\n")
    .filter((line) => {
      const t = line.trim();
      if (/rapprochement créatif/i.test(t)) return false;
      if (/idée créative peut renforcer/i.test(t)) return false;
      if (/exemples concrets et une seule idée principale/i.test(t)) return false;
      return true;
    })
    .join("\n");
}

function formatRecipients(ctx: SalesWritingContextBundle): string {
  return (
    "PÉRIMÈTRES DESTINATAIRES (strict — jamais mélanger familiarité entre personnes) :\n" +
    ctx.recipients
      .map((r, i) => {
        const guards = r.multiSolicitGuard.length
          ? r.multiSolicitGuard.join("; ")
          : "none";
        return `${i + 1}. ${r.name || "?"} <${r.email}> | familiarity=${r.familiarity} | tutoiement=${r.useTutoiement} | relation=${r.relationshipSummary} | multi-solicit=${guards}`;
      })
      .join("\n")
  );
}

function buildSystemPrompt(
  ctx: SalesWritingContextBundle,
  profile: "talent_first" | "talent_first_human_touch"
): string {
  const instructions =
    profile === "talent_first_human_touch"
      ? `${TALENT_FIRST_CORE}\n\n${HUMAN_TOUCH}`
      : TALENT_FIRST_CORE;

  const brief = stripCreativeInvitesFromBrief(
    String(ctx.commercialIntelSummary || "").trim()
  );
  const dataBlock = [
    `MARQUE : ${ctx.brandName}`,
    `TALENT : ${ctx.talentName}`,
    `EXPÉDITEUR : ${ctx.senderFirstName}`,
    "",
    formatRecipients(ctx),
    "",
    brief,
    "",
    `LIENS FOURNIS :`,
    `- IG HTML : ${ctx.talentInstagramHtml || "(aucun)"}`,
    `- Kit média : ${ctx.mediaKitUrl || "(aucun)"}`,
  ].join("\n");

  const n = ctx.recipients.length;
  const list = ctx.recipients
    .map(
      (r, i) =>
        `${i + 1}. ${r.name || "?"} <${r.email}> · familiarity=${r.familiarity} · tutoiement=${r.useTutoiement}`
    )
    .join("\n");

  return `PROMPT VERSION: ${SALES_WRITING_PROMPT_VERSION} · PROFILE: ${profile} (experimental, offline bench only)

${instructions}

INFORMATIONS FOURNIES :
${dataBlock}

${JSON_CONTRACT_SINGLE}
${JSON_CONTRACT_MULTI_SUFFIX(n, list)}`;
}

function extractOutputText(response: unknown): string {
  const r = response as {
    output_text?: string;
    output?: Array<{
      type?: string;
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

function extractUsage(response: unknown) {
  const u = (response as { usage?: Record<string, unknown> })?.usage || {};
  const inDet = (u.input_tokens_details || {}) as Record<string, number>;
  const outDet = (u.output_tokens_details || {}) as Record<string, number>;
  return {
    inputTokens: Number(u.input_tokens || 0) || 0,
    outputTokens: Number(u.output_tokens || 0) || 0,
    cachedTokens: Number(inDet.cached_tokens || u.cached_tokens || 0) || 0,
    reasoningTokens: Number(outDet.reasoning_tokens || 0) || 0,
  };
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
  const igHtml = handle
    ? `<a href="https://instagram.com/${handle}"><strong>${talentName}</strong></a>`
    : null;
  const kitUrl = resolveTalentCustomKitUrl({ fullName: talentName });
  return { igHtml, kitUrl };
}

async function callArm(args: {
  label: string;
  systemPrompt: string;
  userPrompt: string;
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
        content: [{ type: "input_text", text: args.userPrompt }],
      },
    ],
    text: { format: { type: "json_object" } },
    reasoning: { effort: "medium" },
  });
  const durationMs = Date.now() - t0;
  const rawText = extractOutputText(response);
  const usage = extractUsage(response);

  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    const m = rawText.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        parsed = JSON.parse(m[0]);
      } catch {
        parsed = null;
      }
    }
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

  return {
    label: args.label,
    systemPromptChars: args.systemPrompt.length,
    confirmedByApi: {
      model: String((response as { model?: string })?.model || MODEL),
      reasoning: (response as { reasoning?: unknown })?.reasoning ?? null,
    },
    durationMs,
    usage,
    estimatedCostUsd: estimateCostUsd({
      model: MODEL,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cachedTokens: usage.cachedTokens,
    }),
    rawText,
    draft: {
      email: String(draftRaw.email || args.primaryEmail),
      decision: String(draftRaw.decision || ""),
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
  };
}

function pickRecipients(c: CaseDef, m: { clientContacts: unknown }, ci: unknown) {
  if (c.forceRecipients?.length) {
    return c.forceRecipients.map((r) => ({
      email: r.email,
      name: r.name,
      useTutoiement: resolveRecipientTutoiement({
        email: r.email,
        name: r.name,
        joeyCold: false,
        ciSnap: ci,
      }),
    }));
  }
  const contacts = Array.isArray(m.clientContacts)
    ? (m.clientContacts as Array<{ email?: string; name?: string }>)
    : [];
  const picked = contacts
    .filter((x) => String(x.email || "").includes("@"))
    .slice(0, c.maxRecipients || 1);
  if (!picked.length) throw new Error(`${c.label}: aucun destinataire`);
  return picked.map((r) => {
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

async function runCase(c: CaseDef) {
  const m = await prisma.contactMission.findUnique({
    where: { id: c.id },
    select: {
      targetBrand: true,
      creatorName: true,
      clientContacts: true,
      castingResearchSnapshot: true,
    },
  });
  if (!m) throw new Error(`Mission introuvable: ${c.id}`);
  const snap = (m.castingResearchSnapshot || {}) as Record<string, unknown>;
  const ci = snap.commercialIntelligence || null;
  if (!ci) throw new Error(`${c.label}: CI manquant — pas de nouveau scan`);
  const brandName = String(m.targetBrand || "");
  const talentName = String(m.creatorName || "");
  const bb = brandBlock(snap);
  const tb = talentObserved(snap);
  if (!bb.trim() || !tb.trim()) {
    throw new Error(`${c.label}: research manquante — pas de nouveau Grok`);
  }
  const recipients = pickRecipients(c, m, ci);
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

  const userPrompt =
    "Rédige le(s) mail(s) commercial(aux) pour le(s) destinataire(s) listé(s). JSON valide uniquement selon le schéma demandé (drafts[]).";

  const systemTF = buildSystemPrompt(built.context, "talent_first");
  const systemHT = buildSystemPrompt(
    built.context,
    "talent_first_human_touch"
  );

  console.log(`\n##### ${c.label}`);
  console.log(`systemChars TF=${systemTF.length} HT=${systemHT.length}`);

  console.log("  TF actuel…");
  const tf = await callArm({
    label: `TF_${c.id.slice(0, 8)}`,
    systemPrompt: systemTF,
    userPrompt,
    context: built.context,
    primaryEmail: recipients[0].email,
  });
  console.log(
    `  TF done · ${tf.durationMs}ms · $${tf.estimatedCostUsd.toFixed(4)} · qc=${tf.qc.passed}`
  );

  console.log("  HT Human Touch…");
  const ht = await callArm({
    label: `HT_${c.id.slice(0, 8)}`,
    systemPrompt: systemHT,
    userPrompt,
    context: built.context,
    primaryEmail: recipients[0].email,
  });
  console.log(
    `  HT done · ${ht.durationMs}ms · $${ht.estimatedCostUsd.toFixed(4)} · qc=${ht.qc.passed}`
  );

  return {
    case: c,
    brandName,
    talentName,
    recipient: recipients[0],
    systemChars: { tf: systemTF.length, ht: systemHT.length },
    TF: tf,
    HT: ht,
  };
}

async function main() {
  if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY manquant");

  const results = [];
  for (const c of CASES) results.push(await runCase(c));

  for (const r of results) {
    console.log(`\n======== ${r.case.label} · TALENT FIRST ACTUEL ========`);
    console.log("OBJET:", r.TF.draft.subject);
    console.log("ANGLE:", r.TF.draft.angleUsed);
    console.log(r.TF.draft.bodyHtml);
    console.log(`\n======== ${r.case.label} · HUMAN TOUCH ========`);
    console.log("OBJET:", r.HT.draft.subject);
    console.log("ANGLE:", r.HT.draft.angleUsed);
    console.log(r.HT.draft.bodyHtml);
  }

  const payload = {
    experimentId: "astra-talent-first-vs-human-touch-bmw-rb-v0",
    createdAt: new Date().toISOString(),
    constraints: {
      model: MODEL,
      reasoning: { effort: "medium" },
      library: false,
      noNewGrok: true,
      noNewGmail: true,
      noProdChange: true,
      noOtherWritingMechanics: true,
    },
    talentFirstCore: TALENT_FIRST_CORE,
    humanTouchAddendum: HUMAN_TOUCH,
    missions: results,
  };

  mkdirSync(TMP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outPath = join(
    OUT_DIR,
    `astra-talent-first-human-touch-${stamp}.json`
  );
  writeFileSync(outPath, JSON.stringify(payload, null, 2));
  writeFileSync(
    join(TMP_DIR, `astra-talent-first-human-touch-${stamp}.json`),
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
