/**
 * Tests unitaires QC SWA — corps exact BMW (Clarisse / Louise), sans GPT.
 *
 *   pnpm exec tsx scripts/test-swa-qc-bmw-bodies.ts
 */
import { PrismaClient } from "@prisma/client";
import {
  textHasUnauthorizedTutoiement,
  hasUnresolvedTemplateVars,
  resolveSwaTemplateVars,
} from "../src/lib/sales-writing-agent/recipient-drafts";
import { runSalesWritingQc } from "../src/lib/sales-writing-agent/quality";
import type { SalesWritingContextBundle } from "../src/lib/sales-writing-agent/types";
import { SALES_WRITING_PROMPT_VERSION } from "../src/lib/sales-writing-agent/version";

const MISSION_ID = "cmx3gaqwf0044l308wjvg22uv";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  console.log(`OK  ${msg}`);
}

function scopedCtx(
  email: string,
  name: string,
  useTutoiement: boolean,
  opts?: { withVerifiedLinks?: boolean }
): SalesWritingContextBundle {
  return {
    language: "fr",
    brandName: "BMW",
    talentName: "Arthur Garcia",
    senderVoice: "leyna",
    senderFirstName: "Leyna",
    historyTier: "warm",
    recipients: [
      {
        email,
        name,
        familiarity: "warm",
        useTutoiement,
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
    brandContextBlock: "",
    talentBlock: "",
    selectedAngleBrief: "",
    antiRepetitionBlock: "",
    commercialIntelSummary: "",
    libraryExamples: [],
    joeyCold: false,
    gmailForbidden: false,
    ...(opts?.withVerifiedLinks
      ? {
          mediaKitUrl: "https://app.glowupagence.fr/kit/arthur-garcia",
          talentInstagramHtml:
            '<a href="https://instagram.com/juste_arthur"><strong>Arthur Garcia</strong></a>',
        }
      : {}),
  };
}

async function main() {
  assert(
    SALES_WRITING_PROMPT_VERSION === "sales-writing-v1.1.2-frozen",
    `version chargée = ${SALES_WRITING_PROMPT_VERSION}`
  );

  // Phrases style qui déclenchaient le faux positif + rewrite LLM
  assert(
    !textHasUnauthorizedTutoiement("ton très spontané"),
    "« ton très spontané » n’est pas du tutoiement"
  );
  assert(
    !textHasUnauthorizedTutoiement("Un ton très spontané"),
    "« Un ton très spontané » n’est pas du tutoiement"
  );
  assert(
    !textHasUnauthorizedTutoiement(
      "lifestyle / travel / fitness, ton très naturel et incarné"
    ),
    "« ton très naturel et incarné » n’est pas du tutoiement"
  );
  assert(
    textHasUnauthorizedTutoiement("Tu peux me dire tes dispos ?"),
    "vrai tutoiement détecté"
  );
  assert(
    textHasUnauthorizedTutoiement("Voici ton kit média"),
    "possessif « ton kit » détecté"
  );
  assert(
    textHasUnauthorizedTutoiement("Je te partage son kit"),
    "pronom « te » détecté (Je te partage)"
  );
  assert(
    !textHasUnauthorizedTutoiement(
      "approche “tout le monde est un athlète” — profil running"
    ),
    "« athlète » n’est pas du tutoiement (faux positif te)"
  );

  assert(
    hasUnresolvedTemplateVars("Un profil – {{ contact.company }}"),
    "détecte variable non résolue"
  );
  assert(
    !hasUnresolvedTemplateVars(
      resolveSwaTemplateVars("Un profil – {{ contact.company }}", {
        company: "BMW",
      })
    ),
    "résolution {{ contact.company }} → BMW"
  );

  const prisma = new PrismaClient();
  const m = await prisma.contactMission.findUnique({
    where: { id: MISSION_ID },
    select: { castingResearchSnapshot: true },
  });
  assert(m, "mission BMW");
  const drafts = (m!.castingResearchSnapshot as { recipientDrafts?: unknown[] })
    ?.recipientDrafts;
  assert(Array.isArray(drafts) && drafts.length === 2, "2 drafts en base");

  for (const raw of drafts as Array<Record<string, unknown>>) {
    const email = String(raw.email || "");
    const name = String(raw.name || "");
    const subject = String(raw.subject || "");
    const bodyHtml = String(raw.bodyHtml || "");
    const bodyText =
      String(raw.bodyText || "").trim() ||
      bodyHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

    // Corps exact persisté — tutoiement selon destinataire (Clarisse=tu, Louise=vous)
    const useTu = /clarisse/i.test(email);
    const qc = runSalesWritingQc({
      subject,
      bodyHtml,
      bodyText,
      language: "fr",
      context: scopedCtx(email, name, useTu, { withVerifiedLinks: true }),
    });

    assert(
      !qc.blocking.includes("TU_WITHOUT_JUSTIFICATION"),
      `${email}: pas de faux positif TU (blocking=${qc.blocking.join(",")})`
    );
    assert(
      !hasUnresolvedTemplateVars(subject),
      `${email}: objet sans variable non résolue (${subject})`
    );
  }

  // Cas historique exact Clarisse (objet token + ton stylistique) qui a causé rewrite
  const historicalClarisseSubject =
    "Un profil à vous partager – {{ contact.company }}";
  const historicalClarisseBody =
    "Bonjour Clarisse, J’espère que vous allez bien. Je suis Leyna de l'agence Glow Up. Je vous partage le profil de Arthur Garcia (lifestyle / travel / fitness, ton très naturel et incarné). Il a une communauté solide sur Instagram (57,7k) et de très bons pics d’audience sur ses formats courts.";
  assert(
    textHasUnauthorizedTutoiement(historicalClarisseBody) === false,
    "corps historique Clarisse : pas de TU"
  );
  const resolvedSubject = resolveSwaTemplateVars(historicalClarisseSubject, {
    company: "BMW",
  });
  const qcHist = runSalesWritingQc({
    subject: resolvedSubject,
    bodyHtml: `<p>${historicalClarisseBody}</p>`,
    bodyText: historicalClarisseBody,
    language: "fr",
    context: scopedCtx("clarisse@ykone.com", "Clarisse Verger", false),
  });
  assert(
    !qcHist.blocking.includes("TU_WITHOUT_JUSTIFICATION"),
    "QC historique Clarisse : pas TU_WITHOUT_JUSTIFICATION"
  );
  assert(
    !qcHist.blocking.includes("PLACEHOLDER_LEAK"),
    "QC historique Clarisse après résolution : pas PLACEHOLDER_LEAK"
  );
  assert(
    hasUnresolvedTemplateVars(historicalClarisseSubject),
    "sans résolution, PLACEHOLDER aurait déclenché rewrite"
  );

  console.log("\nALL PASS — QC unitaires BMW (sans GPT)");
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
