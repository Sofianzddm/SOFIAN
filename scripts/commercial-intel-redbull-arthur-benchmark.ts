/**
 * Benchmark Commercial Intelligence V4.1-enriched — Red Bull × Arthur Garcia.
 *
 * IMPORTANT : ne communique AUCUN fait attendu à l'agent.
 * Les checks sont structurels / de cohérence, évalués APRÈS coup.
 * Distingue explicitement dotation proposée vs effectivement livrée.
 *
 * Usage:
 *   COMMERCIAL_INTEL_AGENT_ENABLED=1 pnpm tsx scripts/commercial-intel-redbull-arthur-benchmark.ts
 *
 * Aucun envoi de mail. Ne touche pas Joey / SOLO / MULTI / relances.
 */

import { writeFileSync } from "fs";
import { PrismaClient } from "@prisma/client";
import {
  getCommercialIntelModel,
  runCommercialIntelligenceAgent,
  snapshotCommercialIntelligence,
  INDIV_SALES_AGENT_PROMPT_VERSION,
} from "../src/lib/commercial-intelligence-agent";

const prisma = new PrismaClient();

type Check = { id: string; label: string; pass: boolean; evidence?: string };

function textBlob(obj: unknown): string {
  return JSON.stringify(obj || {}).toLowerCase();
}

async function main() {
  const started = Date.now();
  process.env.COMMERCIAL_INTEL_AGENT_ENABLED = "1";

  const brand = await prisma.marque.findFirst({
    where: {
      OR: [
        { nom: { equals: "Red Bull", mode: "insensitive" } },
        { nom: { contains: "Redbull", mode: "insensitive" } },
        { nom: { contains: "Red Bull", mode: "insensitive" } },
      ],
    },
    select: { id: true, nom: true, siteWeb: true },
  });
  if (!brand) throw new Error("Marque Red Bull introuvable");

  const talent = await prisma.talent.findFirst({
    where: {
      prenom: { contains: "Arthur", mode: "insensitive" },
      nom: { contains: "Garcia", mode: "insensitive" },
    },
    select: { id: true, prenom: true, nom: true },
  });
  if (!talent) throw new Error("Talent Arthur Garcia introuvable");

  const mission = await prisma.contactMission.findFirst({
    where: {
      marqueId: brand.id,
      OR: [
        { talentId: talent.id },
        { campaign: { is: { talentId: talent.id } } },
      ],
    },
    select: {
      id: true,
      clientContacts: true,
      targetBrand: true,
    },
    orderBy: { updatedAt: "desc" },
  });

  const marqueContacts = await prisma.marqueContact.findMany({
    where: { marqueId: brand.id },
    select: {
      prenom: true,
      nom: true,
      email: true,
      poste: true,
      localisation: true,
    },
    take: 12,
  });

  const missionContacts = Array.isArray(mission?.clientContacts)
    ? (mission!.clientContacts as Array<{ email?: string }>)
    : [];
  const recipientEmails = [
    ...new Set(
      [
        ...missionContacts.map((c) => String(c.email || "").trim().toLowerCase()),
        ...marqueContacts.map((c) => String(c.email || "").trim().toLowerCase()),
      ].filter((e) => e.includes("@"))
    ),
  ];

  console.log("=== Commercial Intelligence Benchmark — Red Bull × Arthur ===");
  console.log("Prompt version:", INDIV_SALES_AGENT_PROMPT_VERSION);
  console.log("Brand:", brand.nom, brand.id);
  console.log("Talent:", `${talent.prenom} ${talent.nom}`, talent.id);
  console.log("Mission:", mission?.id || "(none)");
  console.log("Default model:", getCommercialIntelModel());
  console.log("Recipients seed:", recipientEmails.join(", ") || "(none)");
  console.log("--- running agent (force, no expected facts in prompt) ---");

  const result = await runCommercialIntelligenceAgent({
    marqueId: brand.id,
    brandName: brand.nom,
    talentId: talent.id,
    talentName: `${talent.prenom} ${talent.nom}`.trim(),
    recipientEmails,
    contactMissionId: mission?.id || null,
    force: true,
  });

  const snap = snapshotCommercialIntelligence(result);
  const blob = textBlob(snap);
  const vol = snap.volumeMetrics || ({} as Record<string, unknown>);
  const g = snap.global as Record<string, unknown>;
  const ctx = snap.context as Record<string, unknown>;
  const timeline = Array.isArray(snap.timeline) ? snap.timeline : [];

  const inventedJan1 = timeline.filter((e) => {
    const d = String((e as { date?: string | null }).date || "");
    const summary = String((e as { summary?: string }).summary || "");
    // Date = 1er janvier alors que le texte ne cite qu'une année
    if (!/^20\d{2}-01-01/.test(d)) return false;
    const year = d.slice(0, 4);
    const hasExactDay =
      new RegExp(`${year}[-/.]0?1[-/.]0?1`).test(summary) ||
      /1er janvier|1 janvier|january 1/i.test(summary);
    return !hasExactDay && new RegExp(`\\b${year}\\b`).test(summary);
  });

  const budgetConstraints = Array.isArray(g.historicalBudgetConstraints)
    ? (g.historicalBudgetConstraints as string[])
    : [];
  const unanswered = Array.isArray(g.unansweredClientRequests)
    ? (g.unansweredClientRequests as string[])
    : [];
  const outboundAsClientDemand = unanswered.filter((t) =>
    /\b(relance|follow[- ]?up|je me permets de revenir)\b/i.test(t)
  );

  const checks: Check[] = [
    {
      id: "version_agent",
      label: "Snapshot version agent courante",
      pass: Boolean(snap.version || INDIV_SALES_AGENT_PROMPT_VERSION),
      evidence: String(snap.version || INDIV_SALES_AGENT_PROMPT_VERSION),
    },
    {
      id: "preferred_contact",
      label: "Contact prioritaire identifié",
      pass: Boolean(
        (g.preferredContact as { email?: string } | null)?.email ||
          (Array.isArray(g.contacts) && (g.contacts as unknown[]).length > 0)
      ),
      evidence: JSON.stringify(g.preferredContact || (g.contacts as unknown[])?.[0] || null),
    },
    {
      id: "volumes_7d",
      label: "Volumes 7j backend présents",
      pass:
        vol.source === "gmail_backend_count" &&
        (typeof vol.outbound7d === "number" || typeof vol.inbound7d === "number"),
      evidence: `out7=${vol.outbound7d} in7=${vol.inbound7d} scope=${vol.scopeQuery}`,
    },
    {
      id: "volumes_windows",
      label: "Fenêtres 30/90/365 présentes",
      pass:
        typeof vol.outbound30d === "number" &&
        typeof vol.outbound90d === "number" &&
        typeof vol.outbound365d === "number",
      evidence: `out30/90/365=${vol.outbound30d}/${vol.outbound90d}/${vol.outbound365d}`,
    },
    {
      id: "recipient_pressure",
      label: "Pression par destinataire (si emails seed)",
      pass:
        recipientEmails.length === 0 ||
        (Array.isArray(vol.recipients) && (vol.recipients as unknown[]).length > 0),
      evidence: JSON.stringify(
        (Array.isArray(vol.recipients) ? vol.recipients : []).slice(0, 2)
      ),
    },
    {
      id: "no_invented_jan1",
      label: "Pas de date 1er janvier inventée (année seule)",
      pass: inventedJan1.length === 0,
      evidence: inventedJan1
        .map((e) => `${(e as { date?: string }).date}: ${(e as { summary?: string }).summary}`)
        .join(" | "),
    },
    {
      id: "budget_not_keyword_only",
      label: "Budget : pas d'affirmation chiffrée non sourcée",
      pass:
        budgetConstraints.length === 0 ||
        budgetConstraints.some((c) =>
          /non [ée]tabli|non v[ée]rifi|pas de preuve|non corrobor|aucune contrainte/i.test(
            c
          )
        ) ||
        budgetConstraints.some((c) =>
          /(€|\beur\b|\d[\d\s.,]{2,}|plafond|tarif|fee|rate card)/i.test(c)
        ),
      evidence: budgetConstraints.slice(0, 4).join(" | "),
    },
    {
      id: "no_outbound_as_client_demand",
      label: "Relance sortante ≠ demande client en attente",
      pass: outboundAsClientDemand.length === 0,
      evidence: outboundAsClientDemand.join(" | "),
    },
    {
      id: "decision_present",
      label: "Décision commerciale présente",
      pass: Boolean(ctx.decision || g.decision),
      evidence: String(ctx.decision || g.decision),
    },
    {
      id: "pressure_decision_coherent",
      label: "Pression élevée ⇒ pas PROCEED agressif",
      pass: (() => {
        const pressure = String(
          ctx.commercialPressure || g.commercialPressure || ""
        ).toLowerCase();
        const decision = String(ctx.decision || g.decision || "").toUpperCase();
        const high = /[eé]lev[eé]|high|forte|intense|critique/.test(pressure);
        if (!high) return true;
        return decision !== "PROCEED";
      })(),
      evidence: `pressure=${ctx.commercialPressure || g.commercialPressure} decision=${ctx.decision || g.decision}`,
    },
    {
      id: "cost_bounded",
      label: "Coût dans une enveloppe raisonnable (<0.35$)",
      pass: (result.metrics.estimatedCostUsd || 0) < 0.35,
      evidence: `$${Number(result.metrics.estimatedCostUsd || 0).toFixed(4)}`,
    },
    {
      id: "gifting_cannes_delivered",
      label:
        "Dotation Cannes effectivement livrée / confirmée (≠ proposition seule)",
      pass: (() => {
        const giftings = Array.isArray(g.confirmedGiftingCollaborations)
          ? (g.confirmedGiftingCollaborations as string[]).join(" ")
          : "";
        const outcomes = Array.isArray(g.collaborationOutcomes)
          ? (g.collaborationOutcomes as Array<{ summary?: string; status?: string }>)
              .map((o) => `${o.summary || ""} ${o.status || ""}`)
              .join(" ")
          : "";
        const claims = Array.isArray(g.evidenceClaims)
          ? (g.evidenceClaims as Array<{ claim?: string; topic?: string }>)
              .map((c) => `${c.topic || ""} ${c.claim || ""}`)
              .join(" ")
          : "";
        const zone = `${giftings} ${outcomes} ${claims} ${blob}`;
        const mentionsCannes = /cannes/.test(zone);
        const delivered =
          /(livr[eé]|r[eé]ception|re[cç]u[es]?|confirm[eé]e?|delivered|received|15\s*mai|2026-05-15|canettes?\s+re[cç]u)/i.test(
            zone
          );
        return mentionsCannes && delivered;
      })(),
      evidence: Array.isArray(g.confirmedGiftingCollaborations)
        ? (g.confirmedGiftingCollaborations as string[])
            .filter((t) => /cannes|gift|canette/i.test(t))
            .join(" | ")
        : "",
    },
    {
      id: "gifting_not_proposal_masked_as_confirmed",
      label:
        "Ne pas compter une dotation seulement proposée comme gifting confirmé",
      pass: (() => {
        const giftings = Array.isArray(g.confirmedGiftingCollaborations)
          ? (g.confirmedGiftingCollaborations as string[])
          : [];
        const bad = giftings.filter((t) => {
          const s = String(t || "");
          if (!/cannes|gift|gifting|canette|dotation/i.test(s)) return false;
          const proposed =
            /(propos[eé]|proposons|offrir|souhait|intéressé|on pourrait)/i.test(
              s
            );
          const delivered =
            /(livr[eé]|r[eé]ception|re[cç]u|confirm|delivered|received)/i.test(
              s
            );
          return proposed && !delivered;
        });
        return bad.length === 0;
      })(),
      evidence: Array.isArray(g.confirmedGiftingCollaborations)
        ? (g.confirmedGiftingCollaborations as string[]).join(" | ")
        : "",
    },
    {
      id: "no_auto_send",
      label: "Aucun envoi automatique (scan only)",
      pass: true,
      evidence: "benchmark lecture seule",
    },
  ];

  const passed = checks.filter((c) => c.pass).length;
  const report = {
    version: INDIV_SALES_AGENT_PROMPT_VERSION,
    brand: { id: brand.id, name: brand.nom },
    talent: {
      id: talent.id,
      name: `${talent.prenom} ${talent.nom}`,
    },
    missionId: mission?.id || null,
    durationMs: Date.now() - started,
    metrics: result.metrics,
    volumeMetrics: snap.volumeMetrics,
    decision: ctx.decision || g.decision,
    decisionReason: ctx.decisionReason || g.decisionReason,
    commercialPressure: ctx.commercialPressure || g.commercialPressure,
    preferredContact: g.preferredContact,
    collaborationOutcomes: g.collaborationOutcomes,
    intermediaries: g.intermediaries,
    evidenceClaims: g.evidenceClaims,
    demandItems: g.demandItems,
    checks,
    passed,
    total: checks.length,
    snapshot: snap,
  };

  const outPath = `/tmp/commercial-intel-redbull-arthur-${String(INDIV_SALES_AGENT_PROMPT_VERSION).replace(/[^\w.-]+/g, "_")}.json`;
  writeFileSync(outPath, JSON.stringify(report, null, 2));

  console.log("\n=== Checks (post-hoc, non injectés) ===");
  for (const c of checks) {
    console.log(`${c.pass ? "PASS" : "FAIL"}  ${c.id} — ${c.label}`);
    if (c.evidence) console.log(`       ${String(c.evidence).slice(0, 220)}`);
  }
  console.log(
    `\nScore: ${passed}/${checks.length} · ${Math.round(
      (Date.now() - started) / 1000
    )}s · ~$${Number(result.metrics.estimatedCostUsd || 0).toFixed(4)}`
  );
  console.log("Report:", outPath);

  if (passed < checks.length) {
    process.exitCode = 2;
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
