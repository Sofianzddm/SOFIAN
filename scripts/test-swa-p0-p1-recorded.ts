/**
 * Repro P0/P1 SWA sans appel LLM — raws BMW enregistrés.
 *
 *   pnpm exec tsx scripts/test-swa-p0-p1-recorded.ts
 */
import { readFileSync } from "fs";
import { PrismaClient } from "@prisma/client";
import {
  collectCustomKitTalents,
  ensureCustomKitLinksInHtml,
} from "../src/lib/custom-kit-media";
import {
  coerceSalesWritingBodyHtml,
  deriveBodyTextFromFinalHtml,
} from "../src/lib/sales-writing-agent/body-html";
import { findStatPlatformMismatches } from "../src/lib/sales-writing-agent/factual-guards";
import { runSalesWritingQc } from "../src/lib/sales-writing-agent/quality";
import { plainTextFromHtml } from "../src/lib/sales-writing-agent/schema";
import { upgradeTalentLinksInHtml } from "../src/lib/talent-email-links";
import { rewriteLocalhostKitUrlsInHtml } from "../src/lib/indiv-sales-copy/mission-sender";
import type { SalesWritingContextBundle } from "../src/lib/sales-writing-agent/types";

const MISSION_ID = "cmx3gaqwf0044l308wjvg22uv";
const AUDIT_PATH = "/Users/sofian/Desktop/bmw-app-generation-AUDIT.json";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  console.log(`OK  ${msg}`);
}

function polishLikeRoute(rawHtml: string, rawText: string): string {
  const talents = collectCustomKitTalents([{ name: "Arthur Garcia" }]);
  let asHtml = coerceSalesWritingBodyHtml(rawHtml, rawText);
  asHtml = upgradeTalentLinksInHtml(asHtml, [
    { prenom: "Arthur", nom: "Garcia", instagram: "juste_arthur" },
  ]);
  asHtml = rewriteLocalhostKitUrlsInHtml(asHtml);
  asHtml = ensureCustomKitLinksInHtml(asHtml, talents, "fr");
  return asHtml;
}

function kitMentionCount(html: string): number {
  return (String(html).match(/kit\s*m[eé]dia/gi) || []).length;
}

async function main() {
  const audit = JSON.parse(readFileSync(AUDIT_PATH, "utf8")) as {
    recipientDrafts?: Array<Record<string, unknown>>;
    writingDebug?: {
      rawLlmIo?: { passes?: Array<{ rawResponseText?: string }> };
    };
    talentResearchPreview?: { proofPoints?: string };
  };

  const rawText =
    audit.writingDebug?.rawLlmIo?.passes?.[0]?.rawResponseText || "";
  const parsed = JSON.parse(rawText) as {
    drafts: Array<{ email: string; body?: string }>;
  };

  // --- P1 polish : préserver lien kit Astra, pas de double mention ---
  for (const d of parsed.drafts) {
    const body = String(d.body || "");
    assert(/\/kit\/arthur-garcia/i.test(body), `raw ${d.email} a le lien kit`);
    const polished = polishLikeRoute(body, plainTextFromHtml(body));
    assert(
      /href=["'][^"']*\/kit\/arthur-garcia/i.test(polished),
      `polish ${d.email} conserve href kit`
    );
    assert(
      kitMentionCount(polished) === 1,
      `polish ${d.email} une seule mention kit (got ${kitMentionCount(polished)})`
    );
    assert(
      !/Voici le\s*<a/i.test(polished),
      `polish ${d.email} n’ajoute pas de 2e phrase kit`
    );
    const once = polishLikeRoute(polished, deriveBodyTextFromFinalHtml(polished));
    assert(
      kitMentionCount(once) === 1,
      `idempotent ${d.email} reste à 1 mention`
    );
  }

  // --- P1 regenerate-one path : modèle sans kit + localhost double passe ---
  {
    const bare =
      "Bonjour Louise,\n\nJe vous présente Arthur Garcia pour un test.\n\nÀ bientôt,\nLeyna";
    const local = [
      {
        name: "Arthur Garcia",
        kitUrl: "http://localhost:3000/kit/arthur-garcia",
      },
    ];
    let html = ensureCustomKitLinksInHtml(bare, local, "fr");
    html = rewriteLocalhostKitUrlsInHtml(html);
    html = ensureCustomKitLinksInHtml(html, local, "fr");
    html = ensureCustomKitLinksInHtml(
      html,
      collectCustomKitTalents([{ name: "Arthur Garcia" }]),
      "fr"
    );
    assert(kitMentionCount(html) === 1, "regen sans kit → 1 seule mention");
    assert(!html.includes("localhost"), "regen sans kit → pas de localhost");
  }

  // --- P1 audit corrompu (plain + Voici) → 1 lien ---
  {
    const corrupted = String(
      (audit.recipientDrafts || []).find((d) =>
        String(d.email).includes("clarisse")
      )?.bodyHtml || ""
    );
    assert(kitMentionCount(corrupted) === 2, "fixture audit a 2 mentions");
    const fixed = polishLikeRoute(corrupted, "");
    assert(kitMentionCount(fixed) === 1, "audit corrompu → 1 mention après polish");
  }

  // --- P1 factual : 765k stories ≠ TikTok ---
  {
    const proof =
      audit.talentResearchPreview?.proofPoints ||
      "jusqu’à 765k vues en story; peak stories 30j à 765 000 vues";
    const mail =
      "Ses vidéos TikTok ont atteint jusqu’à 765 000 vues, et ses stories aussi.";
    const mm = findStatPlatformMismatches({
      contextText: proof,
      emailText: mail,
    });
    assert(
      mm.some(
        (m) =>
          m.value === 765000 &&
          m.emailPlatform === "tiktok" &&
          m.contextPlatforms.includes("story")
      ),
      "FACT_STAT_PLATFORM_MISMATCH 765k story→tiktok"
    );

    const ctx: SalesWritingContextBundle = {
      language: "fr",
      brandName: "BMW",
      talentName: "Arthur Garcia",
      senderVoice: "leyna",
      senderFirstName: "Leyna",
      historyTier: "warm",
      recipients: [
        {
          email: "clarisse@ykone.com",
          name: "Clarisse",
          familiarity: "warm",
          useTutoiement: true,
          relationshipSummary: "test",
          multiSolicitGuard: [],
        },
      ],
      strategicFacts: [],
      economy: {
        preferPaid: false,
        avoidUnsolicitedGifting: true,
        budgetConstraintScopeNote: "",
        ambreDelegationNote: "",
      },
      brandContextBlock: "navigation embarquée, assistant vocal",
      talentBlock: proof,
      selectedAngleBrief: "",
      antiRepetitionBlock: "",
      commercialIntelSummary: proof,
      libraryExamples: [],
      joeyCold: false,
      gmailForbidden: false,
      mediaKitUrl: "https://app.glowupagence.fr/kit/arthur-garcia",
      talentInstagramHtml:
        '<a href="https://instagram.com/juste_arthur"><strong>Arthur Garcia</strong></a>',
    };
    const body = String(parsed.drafts[0]?.body || "");
    const qc = runSalesWritingQc({
      subject: "test",
      bodyHtml: polishLikeRoute(body, ""),
      bodyText: deriveBodyTextFromFinalHtml(polishLikeRoute(body, "")),
      language: "fr",
      context: ctx,
    });
    assert(
      qc.blocking.some((b) => b.startsWith("FACT_STAT_PLATFORM_MISMATCH")),
      "QC bloque mismatch plateforme"
    );
  }

  // --- P0 : merge regenerate-one ne doit pas inventer de shell vide ---
  {
    type Draft = {
      email: string;
      name: string | null;
      decision: string;
      subject: string;
      bodyHtml: string;
      bodyText: string;
      qc: { passed: boolean; blocking: string[]; warnings: string[] };
    };
    const mapDraft = (d: Record<string, unknown>): Draft | null => {
      const em = String(d.email || "")
        .trim()
        .toLowerCase();
      if (!em.includes("@")) return null;
      return {
        email: em,
        name: (d.name as string | null) || null,
        decision: String(d.decision || "DRAFT_READY"),
        subject: String(d.subject || ""),
        bodyHtml: String(d.bodyHtml || ""),
        bodyText: String(d.bodyText || ""),
        qc: {
          passed: Boolean((d.qc as { passed?: boolean } | undefined)?.passed),
          blocking: [],
          warnings: [],
        },
      };
    };

    const prisma = new PrismaClient();
    try {
      const row = await prisma.contactMission.findUnique({
        where: { id: MISSION_ID },
        select: { castingResearchSnapshot: true },
      });
      const snap =
        row?.castingResearchSnapshot &&
        typeof row.castingResearchSnapshot === "object" &&
        !Array.isArray(row.castingResearchSnapshot)
          ? (row.castingResearchSnapshot as Record<string, unknown>)
          : null;
      const snapDrafts = Array.isArray(snap?.recipientDrafts)
        ? (snap!.recipientDrafts as Array<Record<string, unknown>>)
        : [];

      const map = new Map<string, Draft>();
      for (const d of snapDrafts) {
        const m = mapDraft(d);
        if (m) map.set(m.email, m);
      }

      // UI envoie Clarisse vide (bug observé) + Louise à régénérer
      const existingUi: Array<Record<string, unknown>> = [
        {
          email: "clarisse@ykone.com",
          name: "Clarisse Verger",
          decision: "NEEDS_REWRITE",
          subject: "",
          bodyHtml: "",
          bodyText: "",
          qc: { passed: false, blocking: ["MISSING_DRAFT"], warnings: [] },
        },
        {
          email: "louise@ykone.com",
          name: "Louise Lesur",
          decision: "DRAFT_READY",
          subject: "Louise old",
          bodyHtml: "<p>old louise</p>",
          bodyText: "old louise",
          qc: { passed: true, blocking: [], warnings: [] },
        },
      ];
      for (const d of existingUi) {
        const mapped = mapDraft(d);
        if (!mapped) continue;
        const prev = map.get(mapped.email);
        const incomingUsable = Boolean(
          mapped.subject.trim() && mapped.bodyHtml.trim()
        );
        const prevUsable = Boolean(
          prev && prev.subject.trim() && prev.bodyHtml.trim()
        );
        if (!incomingUsable && prevUsable) continue;
        map.set(mapped.email, mapped);
      }

      const newLouise: Draft = {
        email: "louise@ykone.com",
        name: "Louise Lesur",
        decision: "DRAFT_READY",
        subject: "Louise new",
        bodyHtml: "<p>new louise with Arthur Garcia</p>",
        bodyText: "new louise",
        qc: { passed: true, blocking: [], warnings: [] },
      };
      map.set(newLouise.email, newLouise);

      const recipients = [
        { email: "clarisse@ykone.com" },
        { email: "louise@ykone.com" },
      ];
      const merged = recipients
        .map((r) => map.get(r.email))
        .filter((d): d is Draft => Boolean(d));

      const clarisse = merged.find((d) => d.email.startsWith("clarisse"));
      const louise = merged.find((d) => d.email.startsWith("louise"));
      assert(Boolean(clarisse), "Clarisse présente après merge");
      assert(
        Boolean(clarisse?.bodyHtml.trim()),
        `Clarisse bodyHtml non vide (len=${clarisse?.bodyHtml.length || 0}) — snap doit protéger`
      );
      assert(
        !String(clarisse?.qc.blocking || []).includes("MISSING_DRAFT"),
        "Clarisse ne doit pas porter MISSING_DRAFT"
      );
      assert(louise?.subject === "Louise new", "Louise remplacée seule");
      console.log(
        `   snap Clarisse htmlLen=${String(
          snapDrafts.find((d) => String(d.email).includes("clarisse"))
            ?.bodyHtml || ""
        ).length}`
      );
    } finally {
      await prisma.$disconnect();
    }
  }

  console.log("\nAll P0/P1 recorded tests passed.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
