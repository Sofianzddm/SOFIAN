import { PrismaClient } from "@prisma/client";
import { resolveCommercialSendGatesFromSnapshot } from "../src/lib/commercial-intelligence-agent/send-gates";

const prisma = new PrismaClient();

async function main() {
  const m = await prisma.contactMission.findUnique({
    where: { id: "cmx3gaqwf0044l308wjvg22uv" },
    select: { castingResearchSnapshot: true },
  });
  const snap = {
    ...((m?.castingResearchSnapshot as Record<string, unknown>) || {}),
  };
  const ci = { ...(snap.commercialIntelligence as any) };
  for (const side of ["global", "context"] as const) {
    if (!ci[side]) continue;
    ci[side] = {
      ...ci[side],
      inboundOpportunities: (ci[side].inboundOpportunities || [])
        .filter((x: string) => !/1a240d3d52801ab8/.test(x))
        .map((x: string) =>
          x.includes("1a23bc039a4fb276") && !x.includes("· BMW")
            ? x.replace(
                "[vérifié 1a23bc039a4fb276]",
                "[vérifié 1a23bc039a4fb276 · BMW]"
              )
            : x
        ),
    };
  }
  ci.hasSendableRecipient = false;
  ci.canSend = false;
  if (ci.sendGates) {
    ci.sendGates = {
      ...ci.sendGates,
      hasSendableRecipient: false,
      canSend: false,
    };
  }
  snap.commercialIntelligence = ci;
  await prisma.contactMission.update({
    where: { id: "cmx3gaqwf0044l308wjvg22uv" },
    data: { castingResearchSnapshot: snap as any },
  });
  const gates = resolveCommercialSendGatesFromSnapshot(snap);
  console.log(
    JSON.stringify(
      {
        canSend: gates.canSend,
        hasSendable: gates.hasSendableRecipient,
        blocking: gates.blockingReasons,
        inboundPinned: (ci.global.inboundOpportunities || []).filter(
          (x: string) => /1a23bc|2027|visio/i.test(x)
        ),
        vol: {
          out365: ci.volumeMetrics?.outbound365d,
          note: ci.volumeMetrics?.scopeNote,
        },
      },
      null,
      2
    )
  );
}

main().finally(() => prisma.$disconnect());
