/**
 * BMW × Arthur — Contabo casting outreach, effort HIGH (= 3).
 * POST /ask (pas ask-async Instant). Aucun envoi. Pas de réécriture Astra.
 *
 *   pnpm exec tsx scripts/test-contabo-bmw-arthur-high.ts
 */
import "dotenv/config";
import http from "node:http";
import https from "node:https";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { PrismaClient } from "@prisma/client";
import {
  appendEndMarkerInstruction,
  answerHasEndMarker,
  stripEndMarker,
} from "../src/lib/carto-chat-vps/end-marker";
import { cartoChatVpsHealth } from "../src/lib/carto-chat-vps/vps-client";
import { resolveTalentCustomKitUrl } from "../src/lib/custom-kit-media";

const MISSION_ID = "cmx3gaqwf0044l308wjvg22uv";
const TALENT_ID = "cmwjcm0yi0049il0809se8770";
const EFFORT = 3; // HIGH
const TIMEOUT_MS = 1_200_000;
const OUT_DIR = join(process.env.HOME || "/Users/sofian", "Desktop");
const TMP_DIR = join(process.cwd(), "tmp");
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
    effortAttr: (health0 as { effortAttr?: string }).effortAttr,
    effortTarget: (health0 as { effortTarget?: number }).effortTarget,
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
    where: { id: TALENT_ID },
    select: { prenom: true, nom: true, instagram: true, stats: true },
  });
  const st = (talent?.stats || {}) as Record<string, unknown>;
  const igHandle = String(talent?.instagram || "juste_arthur").replace(
    /^@/,
    ""
  );
  const igUrl = `https://instagram.com/${igHandle}`;
  const kitUrl =
    resolveTalentCustomKitUrl({
      prenom: talent?.prenom,
      nom: talent?.nom,
      fullName: "Arthur Garcia",
    }) || "https://app.glowupagence.fr/kit/arthur-garcia";

  const claims = [
    ...asArr(ctx.evidenceClaims),
    ...asArr(g.evidenceClaims),
  ] as Array<Record<string, unknown>>;
  const excerpts = claims
    .map((c) => {
      const claim = String(c.claim || "").trim();
      const note = String(c.note || "").trim();
      return [claim, note].filter(Boolean).join("\n");
    })
    .filter(Boolean)
    .slice(0, 6);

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
    `Instagram: ${igUrl}`,
    `Kit média vérifié: ${kitUrl}`,
    st.igFollowers != null ? `IG followers: ${st.igFollowers}` : null,
    st.igEngagement != null ? `IG engagement: ${st.igEngagement}%` : null,
    st.ttFollowers != null ? `TT followers: ${st.ttFollowers}` : null,
    st.ttEngagement != null ? `TT engagement: ${st.ttEngagement}%` : null,
    st.storyViews30d != null ? `Vues stories 30j: ${st.storyViews30d}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  const promptBase = `Tu es Leyna, commerciale chez Glow Up Agency, une agence de Talent Management.

Je souhaite présenter notre talent Arthur Garcia à Clarisse Verger (Ykone / BMW).

Prends connaissance de son profil, de sa personnalité, de ses contenus, de ses performances et de son actualité.
Les extraits d'échanges Gmail ci-dessous sont déjà issus de la boîte de Leyna : NE rouvre PAS Gmail, n'utilise aucun outil web.

Comprends notre relation avec cette personne, ses attentes, ses projets et les éventuelles opportunités commerciales.

Rédige ensuite le mail que tu enverrais naturellement si tu étais à la place de Leyna.

Ton objectif est de donner sincèrement envie au client de découvrir notre talent et de travailler avec lui. Sélectionne librement les arguments les plus convaincants pour ce destinataire.

Ne cherche pas à démontrer artificiellement la pertinence du talent ni à inventer un concept publicitaire. Sauf demande précise du client, privilégie une proposition de collaboration naturelle plutôt qu'un scénario de contenu.

Sois chaleureux, spontané, enthousiaste et commercial, sans en faire trop. Écris comme une personne qui connaît ses clients, aime son métier et croit sincèrement aux talents qu'elle représente.

Adapte naturellement la langue, le tutoiement ou le vouvoiement et le degré de proximité à la relation existante.

Privilégie un objet simple et commercial, une introduction chaleureuse et une conclusion qui donne envie de répondre.

Intègre naturellement les liens Instagram et kit média lorsqu'ils sont disponibles et vérifiés (fournis ci-dessous).

Le mail doit idéalement contenir entre 110 et 150 mots, sans sacrifier sa fluidité.

N'invente aucune information, aucun chiffre, aucun échange passé ni aucun engagement du client.

Expéditeur: Leyna
Destinataire: Clarisse Verger <clarisse@ykone.com>
Marque: BMW
Talent: Arthur Garcia

## FAITS TALENT
${talentFacts}

## FAITS MARQUE
${brandFacts}

## STATISTIQUES / LIENS CRM VÉRIFIÉS
${crm}

## CONTEXTE RELATION DÉJÀ ANALYSÉ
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

## EXTRAITS D'ÉCHANGES DÉJÀ ENREGISTRÉS (Gmail Leyna — déjà consultés)
${excerpts.length ? excerpts.map((e) => `• ${e}`).join("\n\n") : "(aucun)"}

## FORMAT STRICT
SUBJECT: <objet>
BODY:
<corps du mail en texte, signé Leyna, sans HTML gadget>
`;

  const marked = appendEndMarkerInstruction(promptBase);
  console.log(
    `\nPOST /ask effort=${EFFORT} (HIGH) · marker=${marked.endMarker} · chars=${marked.prompt.length}`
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
    target: (health1 as { effortTarget?: number }).effortTarget,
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

  const wordCount = body
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean).length;

  const payload = {
    experimentId: "contabo-casting-outreach-bmw-arthur-high-v0",
    createdAt: new Date().toISOString(),
    missionId: MISSION_ID,
    recipient: { name: "Clarisse Verger", email: "clarisse@ykone.com" },
    engine: "chatgpt-web-contabo",
    model: {
      surface: "ChatGPT Web (session Contabo casting outreach)",
      reasoningEffortRequested: "HIGH (level 3)",
      effortLabelObserved:
        (health1 as { effortLabel?: string }).effortLabel || null,
      effortAttrObserved:
        (health1 as { effortAttr?: string }).effortAttr || null,
      effortTargetObserved:
        (health1 as { effortTarget?: number }).effortTarget || null,
      conversationUrl: json.url || health1.url || null,
    },
    durationMs,
    elapsedMsFromVps: json.elapsedMs ?? null,
    gmailLive: false,
    verifiedLinks: { instagram: igUrl, mediaKit: kitUrl },
    draft: { subject, body, wordCount, rawPreview: cleaned.slice(0, 5000) },
  };

  mkdirSync(TMP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outPath = join(OUT_DIR, `contabo-bmw-arthur-high-${stamp}.json`);
  const tmpPath = join(TMP_DIR, `contabo-bmw-arthur-high-${stamp}.json`);
  writeFileSync(outPath, JSON.stringify(payload, null, 2));
  writeFileSync(tmpPath, JSON.stringify(payload, null, 2));

  console.log("\n======== CHATGPT WEB CONTABO HIGH ========");
  console.log("OBJET:", subject);
  console.log("\nCORPS:\n" + body);
  console.log(`\nMots: ${wordCount}`);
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
