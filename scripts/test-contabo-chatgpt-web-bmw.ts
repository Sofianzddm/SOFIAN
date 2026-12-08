/**
 * Test isolé — rédaction BMW via Contabo ChatGPT Web (infra Outreach existante).
 *
 * Réutilise : cartoChatVpsAskAsync / readLast / endMarker / kind=outreach
 * Ne passe PAS par Tour 1 Gmail Leyna (aucun accès Gmail supplémentaire).
 * Contexte = BR + TR + CRM + extraits CI déjà en snapshot mission.
 *
 * Aucune modif V1. Aucun envoi. Pas une nouvelle architecture.
 *
 *   pnpm exec tsx scripts/test-contabo-chatgpt-web-bmw.ts
 */
import "dotenv/config";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "fs";
import { join } from "path";
import { PrismaClient } from "@prisma/client";
import {
  cartoChatVpsAskAsync,
  cartoChatVpsHealth,
  cartoChatVpsReadLast,
  isOutreachChatVpsConfigured,
} from "../src/lib/carto-chat-vps/vps-client";
import {
  appendEndMarkerInstruction,
  answerHasEndMarker,
  stripEndMarker,
} from "../src/lib/carto-chat-vps/end-marker";

const MISSION_ID = "cmx3gaqwf0044l308wjvg22uv"; // BMW × Arthur
const OUT_DIR = join(process.env.HOME || "/Users/sofian", "Desktop");
const TMP_DIR = join(process.cwd(), "tmp");
const AB_JSON = join(
  TMP_DIR,
  "astra-ci-unified-vs-current-2026-12-07T20-53-30-881Z.json"
);

const prisma = new PrismaClient();

function asArr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function brandBlock(snap: Record<string, unknown>): string {
  const br = (snap.brandResearch || {}) as Record<string, string>;
  return [
    br.brandPositioning && `Positionnement: ${br.brandPositioning}`,
    br.newProducts && `Nouveautés: ${br.newProducts}`,
    br.recentCampaigns && `Campagnes: ${br.recentCampaigns}`,
    br.availabilityFrEu && `Dispo: ${br.availabilityFrEu}`,
    br.influenceStrategy && `Influence: ${br.influenceStrategy}`,
  ]
    .filter(Boolean)
    .join("\n");
}

function talentBlock(snap: Record<string, unknown>): string {
  const t0 = (asArr(snap.talentResearch)[0] || {}) as Record<string, string>;
  return [
    t0.whoTheyAre && `Qui: ${t0.whoTheyAre}`,
    t0.whatTheyDo && `Quoi: ${t0.whatTheyDo}`,
    t0.contentThemes && `Thèmes: ${t0.contentThemes}`,
    t0.proofPoints && `Preuves: ${t0.proofPoints}`,
    t0.profileAnalysis && `Profil: ${t0.profileAnalysis}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Extraire citations — sans decision / angle / writingInstructions CI. */
function excerpts(ci: Record<string, unknown> | null, max = 5): string[] {
  if (!ci) return [];
  const ctx = (ci.context || {}) as Record<string, unknown>;
  const g = (ci.global || {}) as Record<string, unknown>;
  const claims = [
    ...asArr(ctx.evidenceClaims),
    ...asArr(g.evidenceClaims),
  ] as Array<Record<string, unknown>>;
  const out: string[] = [];
  for (const c of claims) {
    const note = String(c.note || "").trim();
    if (!note) continue;
    out.push(note.slice(0, 420));
    if (out.length >= max) break;
  }
  return out;
}

function buildPrompt(args: {
  brandName: string;
  talentName: string;
  recipientName: string;
  recipientEmail: string;
  brand: string;
  talent: string;
  crm: string;
  excerpts: string[];
  relationshipStatus?: string | null;
  commercialPressure?: string | null;
}): string {
  // Ancrages « business developer » + SUBJECT: → classé kind=outreach côté worker.
  return `Tu es business developer chez Glow Up Agency (Leyna).
Rédiges UN mail de prospection pour présenter un talent à un contact existant.

Expéditeur: Leyna
Destinataire: ${args.recipientName} <${args.recipientEmail}>
Marque: ${args.brandName}
Talent: ${args.talentName}

## FAITS TALENT (Glow Up)
${args.talent}

## FAITS MARQUE (research existante — ne pas relancer le web sauf si indispensable)
${args.brand}

## STATS CRM
${args.crm}

## CONTEXTE RELATION (déjà analysé côté app — ne rouvre PAS Gmail)
Relation: ${args.relationshipStatus || "—"}
Pression commerciale (info): ${args.commercialPressure || "—"}

## EXTRAITS D’ÉCHANGES DÉJÀ ENREGISTRÉS
${
  args.excerpts.length
    ? args.excerpts.map((e) => `• ${e}`).join("\n")
    : "(aucun)"
}

## DEMANDE
À partir de ces informations, rédige le mail que tu enverrais personnellement à ce contact pour lui présenter ce talent. Écris naturellement, chaleureusement et simplement, comme dans une véritable conversation professionnelle. N'invente aucune information. N’ouvre pas Gmail. N’utilise pas d’outils.

## FORMAT DE RÉPONSE (STRICT)
SUBJECT: <objet>
BODY:
<corps HTML simple ou texte avec sauts de ligne>
`;
}

async function sleep(ms: number) {
  await new Promise((r) => setTimeout(r, ms));
}

async function main() {
  if (!isOutreachChatVpsConfigured()) {
    throw new Error("OUTREACH_CHAT_VPS_URL / SECRET manquants");
  }

  mkdirSync(TMP_DIR, { recursive: true });

  const health0 = await cartoChatVpsHealth({ kind: "outreach" });
  console.log("VPS health", {
    ok: health0.ok,
    loggedIn: health0.loggedIn,
    slots: health0.slots,
    outreachRunning: health0.outreachRunning,
    effortLabel: (health0 as { effortLabel?: string }).effortLabel,
    effortAttr: (health0 as { effortAttr?: string }).effortAttr,
    cartoMaxSlots: (health0 as { cartoMaxSlots?: number }).cartoMaxSlots,
  });

  if (!health0.loggedIn) {
    throw new Error("ChatGPT VPS non connecté (loggedIn=false)");
  }

  const m = await prisma.contactMission.findUnique({
    where: { id: MISSION_ID },
    select: {
      targetBrand: true,
      creatorName: true,
      clientContacts: true,
      castingResearchSnapshot: true,
    },
  });
  if (!m) throw new Error("Mission BMW introuvable");
  const snap = (m.castingResearchSnapshot || {}) as Record<string, unknown>;
  const ci = (snap.commercialIntelligence || null) as Record<
    string,
    unknown
  > | null;
  const ctx = (ci?.context || {}) as Record<string, unknown>;
  const g = (ci?.global || {}) as Record<string, unknown>;

  const contacts = Array.isArray(m.clientContacts)
    ? (m.clientContacts as Array<Record<string, unknown>>)
    : [];
  const clarisse =
    contacts.find((c) =>
      String(c.email || "")
        .toLowerCase()
        .includes("clarisse@ykone.com")
    ) || contacts[0];
  const recipientEmail = String(
    clarisse?.email || "clarisse@ykone.com"
  ).toLowerCase();
  const recipientName =
    [clarisse?.firstname, clarisse?.lastname]
      .map((x) => String(x || "").trim())
      .filter(Boolean)
      .join(" ") || "Clarisse Verger";

  const talent = await prisma.talent.findUnique({
    where: { id: "cmwjcm0yi0049il0809se8770" },
    select: { instagram: true, stats: true },
  });
  const st = (talent?.stats || {}) as Record<string, unknown>;
  const crm = [
    talent?.instagram ? `IG @${talent.instagram}` : null,
    st.igFollowers != null ? `IG followers: ${st.igFollowers}` : null,
    st.igEngagement != null ? `IG eng: ${st.igEngagement}%` : null,
    st.storyViews30d != null ? `Stories 30j: ${st.storyViews30d}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const promptBase = buildPrompt({
    brandName: String(m.targetBrand || "BMW"),
    talentName: String(m.creatorName || "Arthur Garcia"),
    recipientName,
    recipientEmail,
    brand: brandBlock(snap),
    talent: talentBlock(snap),
    crm,
    excerpts: excerpts(ci, 5),
    relationshipStatus: String(
      ctx.relationshipStatus || g.relationshipStatus || ""
    ),
    commercialPressure: String(
      ctx.commercialPressure || g.commercialPressure || ""
    ),
  });

  const marked = appendEndMarkerInstruction(promptBase);
  console.log(
    `\nStart Contabo ask (1 step, no Gmail) · marker=${marked.endMarker} · chars=${marked.prompt.length}`
  );

  const t0 = Date.now();
  const started = await cartoChatVpsAskAsync({
    prompt: marked.prompt,
    steps: [{ prompt: marked.prompt, endMarker: marked.endMarker }],
    endMarker: marked.endMarker,
    timeoutMs: 600_000,
    kind: "outreach",
    // Worker outreach force OUTREACH_CHAT_EFFORT_LEVEL (défaut Instant=1)
    effortLevel: 1,
    companyHint: "BMW",
  });
  console.log("queued", {
    startedAt: started.startedAt,
    endMarker: started.endMarker,
    promptPreview: started.promptPreview?.slice(0, 120),
  });

  const endMarker = String(started.endMarker || marked.endMarker);
  let rawAnswer = "";
  let lastState = "";
  let effortDuring: Record<string, unknown> | null = null;

  for (let i = 0; i < 120; i++) {
    await sleep(5000);
    const h = await cartoChatVpsHealth({ kind: "outreach" });
    const job = (h.jobs || []).find(
      (j) => String(j.endMarker || "") === endMarker
    );
    lastState = String(job?.state || h.job?.state || "");
    effortDuring = {
      effortLabel: (h as { effortLabel?: string }).effortLabel,
      effortAttr: (h as { effortAttr?: string }).effortAttr,
      effortTarget: (h as { effortTarget?: number }).effortTarget,
      url: h.url,
    };
    process.stdout.write(
      `\r  poll ${i + 1} state=${lastState} chars=${job?.answerChars || 0} effort=${effortDuring.effortLabel}   `
    );

    if (lastState === "done" || lastState === "error") {
      try {
        const read = await cartoChatVpsReadLast({
          endMarker,
          kind: "outreach",
        });
        rawAnswer = String(read.answer || "");
      } catch (e) {
        console.warn("\nread-last fail", e);
      }
      break;
    }
  }
  console.log("");

  const durationMs = Date.now() - t0;
  const hasMarker = answerHasEndMarker(rawAnswer, endMarker);
  const body = hasMarker
    ? stripEndMarker(rawAnswer, endMarker)
    : rawAnswer;

  // Parse SUBJECT/BODY soft
  let subject = "";
  let mailBody = body;
  const sm = body.match(/SUBJECT\s*:\s*(.+)/i);
  if (sm) subject = sm[1].trim();
  const bm = body.match(/BODY\s*:\s*([\s\S]*)/i);
  if (bm) mailBody = bm[1].trim();

  // Compare A/B
  let aRef: string | null = null;
  let bRef: string | null = null;
  if (existsSync(AB_JSON)) {
    const ab = JSON.parse(readFileSync(AB_JSON, "utf8"));
    const mission = (ab.missions || []).find(
      (x: { missionId?: string }) => x.missionId === MISSION_ID
    );
    const pick = (arm: { drafts?: Array<Record<string, string>> }) => {
      const d = (arm?.drafts || []).find(
        (x) =>
          String(x.email || "").toLowerCase() === recipientEmail.toLowerCase()
      );
      if (!d) return null;
      return `Sujet: ${d.subject}\n${String(d.bodyText || "").slice(0, 1200)}`;
    };
    aRef = pick(mission?.A);
    bRef = pick(mission?.B);
  }

  const payload = {
    experimentId: "contabo-chatgpt-web-bmw-v0-2026-12-07",
    createdAt: new Date().toISOString(),
    missionId: MISSION_ID,
    brand: m.targetBrand,
    recipient: { email: recipientEmail, name: recipientName },
    vps: {
      kind: "outreach",
      effortForcedByWorker: "OUTREACH_CHAT_EFFORT_LEVEL (défaut Instant=1)",
      effortDuring,
      healthAtStart: {
        slots: health0.slots,
        outreachRunning: health0.outreachRunning,
        cartoMaxSlots: (health0 as { cartoMaxSlots?: number }).cartoMaxSlots,
      },
      modelIdentification: {
        note: "ChatGPT Web n’expose pas l’id modèle OpenAI API. Le worker Outreach force l’effort UI Instantané (data-selected-reasoning-effort=none). Le sélecteur modèle du compte Contabo reste celui de la session chatgpt.com (non lu par /health).",
        effortLabel: effortDuring?.effortLabel || null,
        effortAttr: effortDuring?.effortAttr || null,
        chatgptUrl: effortDuring?.url || null,
      },
    },
    run: {
      durationMs,
      lastState,
      endMarker,
      hasEndMarker: hasMarker,
      answerChars: body.length,
      gmailSteps: 0,
      newGrok: false,
    },
    draft: {
      subject,
      body: mailBody,
      rawPreview: body.slice(0, 4000),
    },
    compareAstraApi: { A: aRef, B: bRef },
    capacityNotes: {
      outreachMaxSlotsDefault: 1,
      slotsHardware: health0.slots?.total ?? null,
      estimate1000PerMonth: {
        assumption:
          "1 slot outreach, ~3–5 min / mission Instant (mail-only, sans tour Gmail)",
        minutesPerMonthAt4min: 1000 * 4,
        hoursPerMonthAt4min: ((1000 * 4) / 60).toFixed(1),
        feasible: true,
        risk: "File sérialisée outreach (OUTREACH_MAX_SLOTS≈1) + annulations/session ; carto prioritaire sur les slots",
      },
    },
  };

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outPath = join(OUT_DIR, `contabo-chatgpt-web-bmw-${stamp}.json`);
  const tmpPath = join(TMP_DIR, `contabo-chatgpt-web-bmw-${stamp}.json`);
  writeFileSync(outPath, JSON.stringify(payload, null, 2));
  writeFileSync(tmpPath, JSON.stringify(payload, null, 2));

  console.log("\n===== CONTABO DRAFT =====");
  console.log("SUBJECT:", subject || "(parse fail)");
  console.log(mailBody.slice(0, 2000));
  console.log("\n===== ASTRA A =====\n", aRef?.slice(0, 900));
  console.log("\n===== ASTRA B =====\n", bRef?.slice(0, 900));
  console.log(`\nlatency=${durationMs}ms state=${lastState}`);
  console.log("Wrote", outPath);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
