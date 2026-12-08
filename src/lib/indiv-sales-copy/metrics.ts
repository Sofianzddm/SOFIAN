import { prisma } from "@/lib/prisma";

export type UpsertIndivMetricInput = {
  missionId: string;
  promptVersion: string;
  senderEmail?: string | null;
  senderVoice?: string | null;
  talentId?: string | null;
  talentName?: string | null;
  marqueId?: string | null;
  brandName: string;
  draftedAt?: Date | null;
  sentAt?: Date | null;
  repliedAt?: Date | null;
  positiveReply?: boolean;
  briefReceived?: boolean;
  meetingBooked?: boolean;
  collabSigned?: boolean;
  revenueEur?: number | null;
};

export async function upsertIndivProspectingMetric(
  input: UpsertIndivMetricInput
): Promise<void> {
  try {
    const model = (prisma as unknown as { indivProspectingMetric?: any })
      .indivProspectingMetric;
    if (!model?.upsert) {
      console.warn("[indiv-metrics] model indisponible — prisma generate ?");
      return;
    }
    await model.upsert({
      where: { missionId: input.missionId },
      create: {
        missionId: input.missionId,
        promptVersion: input.promptVersion,
        senderEmail: input.senderEmail || null,
        senderVoice: input.senderVoice || null,
        talentId: input.talentId || null,
        talentName: input.talentName || null,
        marqueId: input.marqueId || null,
        brandName: input.brandName,
        draftedAt: input.draftedAt || new Date(),
        sentAt: input.sentAt || null,
        repliedAt: input.repliedAt || null,
        positiveReply: input.positiveReply ?? false,
        briefReceived: input.briefReceived ?? false,
        meetingBooked: input.meetingBooked ?? false,
        collabSigned: input.collabSigned ?? false,
        revenueEur: input.revenueEur ?? null,
      },
      update: {
        promptVersion: input.promptVersion,
        ...(input.senderEmail !== undefined
          ? { senderEmail: input.senderEmail }
          : {}),
        ...(input.senderVoice !== undefined
          ? { senderVoice: input.senderVoice }
          : {}),
        ...(input.draftedAt ? { draftedAt: input.draftedAt } : {}),
        ...(input.sentAt ? { sentAt: input.sentAt } : {}),
        ...(input.repliedAt ? { repliedAt: input.repliedAt } : {}),
        ...(input.positiveReply !== undefined
          ? { positiveReply: input.positiveReply }
          : {}),
        ...(input.briefReceived !== undefined
          ? { briefReceived: input.briefReceived }
          : {}),
        ...(input.meetingBooked !== undefined
          ? { meetingBooked: input.meetingBooked }
          : {}),
        ...(input.collabSigned !== undefined
          ? { collabSigned: input.collabSigned }
          : {}),
        ...(input.revenueEur !== undefined
          ? { revenueEur: input.revenueEur }
          : {}),
      },
    });
  } catch (e) {
    console.warn(
      "[indiv-metrics] upsert KO:",
      e instanceof Error ? e.message : e
    );
  }
}
