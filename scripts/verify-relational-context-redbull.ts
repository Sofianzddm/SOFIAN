import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import {
  buildCompactSalesWritingContext,
  resolveRecipientTutoiement,
} from "../src/lib/sales-writing-agent";

const prisma = new PrismaClient();

async function main() {
  const m = await prisma.contactMission.findUnique({
    where: { id: "cmx3gbufp003ljm08cif6hvsp" },
    select: {
      targetBrand: true,
      creatorName: true,
      clientContacts: true,
      castingResearchSnapshot: true,
    },
  });
  if (!m) throw new Error("missing");
  const snap = (m.castingResearchSnapshot || {}) as Record<string, unknown>;
  const ci = snap.commercialIntelligence as Record<string, unknown> | null;
  console.log("ci.canDraft", ci?.canDraft, "ci.canSend", ci?.canSend);
  console.log(
    "ctx",
    (ci?.context as { canDraft?: boolean; decision?: string } | undefined)
      ?.canDraft,
    (ci?.context as { decision?: string } | undefined)?.decision
  );
  console.log("sendGates", ci?.sendGates);

  const contacts = Array.isArray(m.clientContacts) ? m.clientContacts : [];
  const emma = contacts[0] as { email?: string; name?: string };
  const built = buildCompactSalesWritingContext({
    language: "fr",
    brandName: String(m.targetBrand),
    talentName: String(m.creatorName),
    senderVoice: "leyna",
    senderFirstName: "Leyna",
    recipients: [
      {
        email: String(emma?.email || "emma.kayser@redbull.com"),
        name: String(emma?.name || "Emma Kayser"),
        useTutoiement: resolveRecipientTutoiement({
          email: String(emma?.email || "emma.kayser@redbull.com"),
          name: String(emma?.name || "Emma Kayser"),
          joeyCold: false,
          ciSnap: ci,
        }),
      },
    ],
    commercialIntelSnap: ci as object,
    brandContextBlock: "Brand placeholder",
    talentBlock: "Arthur fitness Hyrox challenges",
    joeyCold: false,
    libraryExamples: [],
  });
  const brief = built.compactBrief.renderedBrief;
  const i = brief.indexOf("CONTEXTE RELATIONNEL");
  console.log("has section", i >= 0);
  console.log(
    "relationalNotes",
    JSON.stringify(built.compactBrief.relationalContextNotes, null, 2)
  );
  console.log(
    "draftConstraints",
    built.compactBrief.constraints.filter((c) =>
      /RÉDACTION|MANUAL_REVIEW|canDraft|BLOCKED/i.test(c)
    )
  );
  if (i >= 0) console.log(brief.slice(i, i + 1400));
  console.log(
    "other_talent header",
    brief.includes("OPÉRATIONS AUTRES TALENTS")
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
