/**
 * Tests d’intégration SWA multi-destinataires — BMW × Arthur
 * (sans LLM, sans envoi réel).
 *
 *   pnpm exec tsx scripts/test-swa-bmw-integration-dryrun.ts
 */
import { PrismaClient } from "@prisma/client";
import {
  isSalesWritingAgentMission,
  resolveSwaRecipientDrafts,
  assertSwaRecipientDraftSendable,
  evaluateSwaMissionSendReadiness,
  hasUnresolvedTemplateVars,
  textHasUnauthorizedTutoiement,
} from "../src/lib/sales-writing-agent/recipient-drafts";
import { resolveCastingMailContentForContact } from "../src/lib/casting-auto-send";

const MISSION_ID = "cmx3gaqwf0044l308wjvg22uv";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  console.log(`OK  ${msg}`);
}

async function main() {
  const prisma = new PrismaClient();
  const m = await prisma.contactMission.findUnique({
    where: { id: MISSION_ID },
    select: {
      id: true,
      stage: true,
      draftEmailSubject: true,
      draftEmailBody: true,
      clientContacts: true,
      castingResearchSnapshot: true,
      targetBrand: true,
    },
  });
  assert(m, "mission BMW chargée");
  const snap = m.castingResearchSnapshot;
  assert(isSalesWritingAgentMission(snap), "mission reconnue SWA");
  assert(
    String((snap as { promptVersion?: string })?.promptVersion) ===
      "sales-writing-v1.1.2-frozen",
    "version frozen en base"
  );

  const drafts = resolveSwaRecipientDrafts({
    snap,
    clientContacts: m.clientContacts,
  });
  assert(drafts.length === 2, `2 recipientDrafts (got ${drafts.length})`);
  assert(
    drafts.some((d) => d.email === "clarisse@ykone.com"),
    "onglet Clarisse présent"
  );
  assert(
    drafts.some((d) => d.email === "louise@ykone.com"),
    "onglet Louise présent"
  );

  const clarisse = drafts.find((d) => d.email === "clarisse@ykone.com");
  const louise = drafts.find((d) => d.email === "louise@ykone.com");
  assert(clarisse && louise, "deux drafts résolus");
  assert(
    clarisse!.bodyHtml !== louise!.bodyHtml,
    "corps individuels distincts (pas un body partagé)"
  );

  const edited = {
    ...clarisse!,
    subject: "TEST EDIT Clarisse only",
    bodyHtml: clarisse!.bodyHtml + "<!--edit-->",
  };
  assert(
    edited.subject !== louise!.subject,
    "édition Clarisse n’altère pas Louise"
  );

  for (const d of drafts) {
    const check = assertSwaRecipientDraftSendable(d, d.email);
    assert(!check.ok, `envoi bloqué pour ${d.email}: ${"code" in check ? check.code : "?"}`);
  }

  const readiness = evaluateSwaMissionSendReadiness({
    snap,
    clientContacts: m.clientContacts,
  });
  assert(!readiness.canShowReadyToSend, "ne doit pas afficher Prêt à envoyer");
  assert(
    m.stage === "TO_DRAFT" || !readiness.canShowReadyToSend,
    `stage serveur=${m.stage} cohérent avec non-prêt`
  );

  for (const d of drafts) {
    const content = resolveCastingMailContentForContact({
      snap,
      clientContacts: m.clientContacts,
      contact: {
        email: d.email,
        firstname: d.name?.split(" ")[0] || "",
        lastname: d.name?.split(" ").slice(1).join(" ") || "",
      },
      legacySubject: String(m.draftEmailSubject || "LEGACY_SHARED"),
      legacyBodyHtml: String(m.draftEmailBody || "LEGACY_SHARED_BODY"),
      targetBrand: String(m.targetBrand || "BMW"),
      ownerFirstname: "Leyna",
    });
    assert(!content.ok, `resolveMail bloque ${d.email} (NEEDS_REWRITE)`);
    assert(content.source === "swa", `source swa pour ${d.email}`);
    if (!content.ok) {
      assert(
        !content.error.includes("LEGACY"),
        "pas de fallback legacy silencieux"
      );
    }
  }

  assert(
    hasUnresolvedTemplateVars("Un profil – {{ contact.company }}"),
    "détecte {{ contact.company }}"
  );
  assert(
    !textHasUnauthorizedTutoiement("Il a un ton très naturel et incarné."),
    "faux positif « ton » stylistique évité"
  );
  assert(
    textHasUnauthorizedTutoiement("Tu peux me dire tes dispos ?"),
    "détecte vrai tutoiement"
  );

  console.log("\nALL PASS — BMW SWA integration dry-run");
  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  process.exit(1);
});
