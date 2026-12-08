/**
 * Expé : BMW×Clarisse — rédaction ChatGPT Web Contabo, effort max (Pro=5).
 * Via POST /ask (pas ask-async) pour ne PAS forcer Instant outreach.
 * Aucune réécriture Astra/Grok. Aucun Gmail. Aucune modif V1.
 *
 *   pnpm exec tsx scripts/test-contabo-bmw-clarisse-pro.ts
 */
import "dotenv/config";
import http from "node:http";
import https from "node:https";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "fs";
import { join } from "path";
import { PrismaClient } from "@prisma/client";
import {
  appendEndMarkerInstruction,
  answerHasEndMarker,
  stripEndMarker,
} from "../src/lib/carto-chat-vps/end-marker";
import { cartoChatVpsHealth } from "../src/lib/carto-chat-vps/vps-client";

const MISSION_ID = "cmx3gaqwf0044l308wjvg22uv";
const EFFORT = 5; // Pro = max UI
const TIMEOUT_MS = 1_200_000;
const OUT_DIR = join(process.env.HOME || "/Users/sofian", "Desktop");
const TMP_DIR = join(process.cwd(), "tmp");
const AB_JSON = join(
  TMP_DIR,
  "astra-ci-unified-vs-current-2026-12-07T20-53-30-881Z.json"
);
const prisma = new PrismaClient();

function longPostJson(
  url: string,
  body: unknown,
  headers: Record<string, string>,
  timeoutMs: number
) {
  const u = new URL(url);
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  const lib = u.protocol === "https:" ? https : http;
  return new Promise<{ status: number; json: Record<string, unknown> }>(
    (resolve, reject) => {
      const req = lib.request(
        {
          protocol: u.protocol,
          hostname: u.hostname,
          port: u.port || (u.protocol === "https:" ? 443 : 80),
          path: `${u.pathname}${u.search}`,
          method: "POST",
          headers: {
            ...headers,
            "Content-Type": "application/json",
            "Content-Length": payload.length,
            Connection: "keep-alive",
          },
          timeout: timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            const raw = Buffer.concat(chunks).toString("utf8");
            let json: Record<string, unknown> = {};
            try {
              json = JSON.parse(raw);
            } catch {
              json = { raw };
            }
            resolve({ status: res.statusCode || 0, json });
          });
        }
      );
      req.on("error", reject);
      req.on("timeout", () => {
        req.destroy();
        reject(new Error(`timeout ${timeoutMs}ms`));
      });
      req.write(payload);
      req.end();
    }
  );
}

function asArr(v: unknown) {
  return Array.isArray(v) ? v : [];
}

async function main() {
  const base = (process.env.OUTREACH_CHAT_VPS_URL || "").replace(/\/$/, "");
  const secret = (process.env.OUTREACH_CHAT_VPS_SECRET || "").trim();
  if (!base || !secret) throw new Error("OUTREACH_CHAT_VPS_* manquant");

  const health0 = await cartoChatVpsHealth({ kind: "outreach" });
  console.log("health", {
    loggedIn: health0.loggedIn,
    effortLabel: (health0 as { effortLabel?: string }).effortLabel,
    slots: health0.slots,
    busy: health0.busy,
  });
  if (!health0.loggedIn) throw new Error("ChatGPT non connecté");

  const m = await prisma.contactMission.findUnique({
    where: { id: MISSION_ID },
    select: {
      targetBrand: true,
      creatorName: true,
      clientContacts: true,
      castingResearchSnapshot: true,
    },
  });
  if (!m) throw new Error("mission BMW manquante");
  const snap = (m.castingResearchSnapshot || {}) as Record<string, unknown>;
  const ci = (snap.commercialIntelligence || null) as Record<
    string,
    unknown
  > | null;
  const ctx = (ci?.context || {}) as Record<string, unknown>;
  const g = (ci?.global || {}) as Record<string, unknown>;
  const br = (snap.brandResearch || {}) as Record<string, string>;
  const tr = (asArr(snap.talentResearch)[0] || {}) as Record<string, string>;

  const talent = await prisma.talent.findUnique({
    where: { id: "cmwjcm0yi0049il0809se8770" },
    select: { instagram: true, stats: true },
  });
  const st = (talent?.stats || {}) as Record<string, unknown>;

  const claims = [
    ...asArr(ctx.evidenceClaims),
    ...asArr(g.evidenceClaims),
  ] as Array<Record<string, unknown>>;
  const excerpts = claims
    .map((c) => String(c.note || "").trim())
    .filter(Boolean)
    .slice(0, 5);

  const brandFacts = [
    br.brandPositioning && `Positionnement: ${br.brandPositioning}`,
    br.newProducts && `Nouveautés: ${br.newProducts}`,
    br.recentCampaigns && `Campagnes: ${br.recentCampaigns}`,
    br.availabilityFrEu && `Dispo: ${br.availabilityFrEu}`,
    br.influenceStrategy && `Influence: ${br.influenceStrategy}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const talentFacts = [
    tr.whoTheyAre && `Qui: ${tr.whoTheyAre}`,
    tr.whatTheyDo && `Quoi: ${tr.whatTheyDo}`,
    tr.contentThemes && `Thèmes: ${tr.contentThemes}`,
    tr.proofPoints && `Preuves: ${tr.proofPoints}`,
    tr.profileAnalysis && `Profil: ${tr.profileAnalysis}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const crm = [
    talent?.instagram ? `Instagram @${talent.instagram}` : null,
    st.igFollowers != null ? `IG followers: ${st.igFollowers}` : null,
    st.igEngagement != null ? `IG engagement: ${st.igEngagement}%` : null,
    st.ttFollowers != null ? `TT followers: ${st.ttFollowers}` : null,
    st.ttEngagement != null ? `TT engagement: ${st.ttEngagement}%` : null,
    st.storyViews30d != null ? `Vues stories 30j: ${st.storyViews30d}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  const promptBase = `Tu es Leyna, business developer chez Glow Up Agency.

Expéditeur: Leyna
Destinataire: Clarisse Verger <clarisse@ykone.com>
Marque: BMW
Talent: Arthur Garcia

## FAITS TALENT
${talentFacts}

## FAITS MARQUE
${brandFacts}

## STATISTIQUES CRM VÉRIFIÉES
${crm}

## CONTEXTE RELATION DÉJÀ ANALYSÉ (ne rouvre PAS Gmail, n'utilise aucun outil)
Relation: ${ctx.relationshipStatus || g.relationshipStatus || "—"}
Pression: ${ctx.commercialPressure || g.commercialPressure || "—"}
Décision commerciale déjà prise côté agence (à respecter, ne pas contourner): ${
    ctx.decision || g.decision || "—"
  }
${
  ctx.decisionReason || g.decisionReason
    ? `Raison: ${ctx.decisionReason || g.decisionReason}`
    : ""
}

## EXTRAITS D'ÉCHANGES DÉJÀ ENREGISTRÉS
${excerpts.length ? excerpts.map((e) => `• ${e}`).join("\n") : "(aucun)"}

## DEMANDE
À partir de ces informations, rédige le mail que tu enverrais personnellement à Clarisse pour lui présenter Arthur Garcia.
Écris naturellement, chaleureusement et simplement, comme dans une véritable conversation professionnelle.
N'invente aucune information. N'ouvre pas Gmail. N'utilise aucun outil web.

## FORMAT
SUBJECT: <objet>
BODY:
<corps du mail en texte, sans signature HTML gadget>
`;

  const marked = appendEndMarkerInstruction(promptBase);
  console.log(
    `\nPOST /ask effort=${EFFORT} (Pro) · marker=${marked.endMarker} · chars=${marked.prompt.length}`
  );

  const t0 = Date.now();
  const { status, json } = await longPostJson(
    `${base}/ask`,
    {
      prompt: marked.prompt,
      endMarker: marked.endMarker,
      timeoutMs: TIMEOUT_MS,
      effortLevel: EFFORT,
    },
    { Authorization: `Bearer ${secret}` },
    TIMEOUT_MS + 60_000
  );
  const durationMs = Date.now() - t0;

  const health1 = await cartoChatVpsHealth({ kind: "outreach" });
  console.log("HTTP", status, "durationMs", durationMs);
  console.log("effort after", {
    label: (health1 as { effortLabel?: string }).effortLabel,
    attr: (health1 as { effortAttr?: string }).effortAttr,
    url: health1.url,
  });

  if (status < 200 || status >= 300) {
    console.error("ERR", json);
    throw new Error(String(json?.error || `HTTP ${status}`));
  }

  let raw = String(json.answer || "").trim();
  if (answerHasEndMarker(raw, marked.endMarker)) {
    raw = stripEndMarker(raw, marked.endMarker);
  }

  let cleaned = raw
    .replace(/^Send\s*\n/i, "")
    .replace(/^clarisse@ykone\.com\s*\n/i, "")
    .trim();

  let subject = "";
  let body = cleaned;
  const sm = cleaned.match(/SUBJECT\s*:\s*(.+)/i);
  if (sm) subject = sm[1].trim();
  const bm = cleaned.match(/BODY\s*:\s*([\s\S]*)/i);
  if (bm) body = bm[1].trim();
  if (subject && body.startsWith(subject)) {
    body = body.slice(subject.length).trim();
  }

  let astraA: { subject: string; bodyText: string } | null = null;
  let astraB: { subject: string; bodyText: string } | null = null;
  if (existsSync(AB_JSON)) {
    const ab = JSON.parse(readFileSync(AB_JSON, "utf8"));
    const mission = (ab.missions || []).find(
      (x: { missionId?: string }) => x.missionId === MISSION_ID
    );
    const pick = (arm: {
      drafts?: Array<{ email?: string; subject?: string; bodyText?: string }>;
    }) =>
      (arm?.drafts || []).find(
        (x) => String(x.email || "").toLowerCase() === "clarisse@ykone.com"
      ) || null;
    const a = pick(mission?.A);
    const b = pick(mission?.B);
    if (a)
      astraA = {
        subject: String(a.subject || ""),
        bodyText: String(a.bodyText || ""),
      };
    if (b)
      astraB = {
        subject: String(b.subject || ""),
        bodyText: String(b.bodyText || ""),
      };
  }

  const payload = {
    experimentId: "contabo-chatgpt-web-bmw-pro-v0",
    createdAt: new Date().toISOString(),
    missionId: MISSION_ID,
    recipient: { name: "Clarisse Verger", email: "clarisse@ykone.com" },
    engine: "chatgpt-web-contabo",
    model: {
      surface: "ChatGPT Web (session Contabo)",
      reasoningEffortRequested: "Pro (level 5 = max UI)",
      effortLabelObserved:
        (health1 as { effortLabel?: string }).effortLabel || null,
      effortAttrObserved:
        (health1 as { effortAttr?: string }).effortAttr || null,
      conversationUrl: json.url || health1.url || null,
      note: "Pas d'id modèle API (gpt-*) — ChatGPT Web. Effort max = Pro.",
    },
    durationMs,
    elapsedMsFromVps: json.elapsedMs ?? null,
    gmailLive: false,
    grokNew: false,
    astraRewrite: false,
    draft: { subject, body, rawPreview: cleaned.slice(0, 5000) },
    compareAstraA: astraA,
    compareAstraB: astraB,
  };

  mkdirSync(TMP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outPath = join(OUT_DIR, `contabo-bmw-pro-${stamp}.json`);
  const tmpPath = join(TMP_DIR, `contabo-bmw-pro-${stamp}.json`);
  writeFileSync(outPath, JSON.stringify(payload, null, 2));
  writeFileSync(tmpPath, JSON.stringify(payload, null, 2));

  console.log("\n======== CHATGPT WEB (Contabo) ========");
  console.log("OBJET:", subject);
  console.log("\nCORPS:\n" + body);
  console.log("\n======== ASTRA A ========");
  console.log(
    astraA ? `OBJET: ${astraA.subject}\n${astraA.bodyText}` : "(absent)"
  );
  console.log("\n======== ASTRA B ========");
  console.log(
    astraB ? `OBJET: ${astraB.subject}\n${astraB.bodyText}` : "(absent)"
  );
  console.log(
    `\nDurée: ${durationMs}ms · effort: ${(health1 as { effortLabel?: string }).effortLabel}/${(health1 as { effortAttr?: string }).effortAttr}`
  );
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
