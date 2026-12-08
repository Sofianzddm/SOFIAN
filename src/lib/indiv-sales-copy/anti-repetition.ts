import { prisma } from "@/lib/prisma";

function stripHtml(html: string): string {
  return String(html || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Extrait ouverture + question finale pour comparaison anti-template. */
export function extractMailFingerprints(bodyHtml: string): {
  opener: string;
  question: string;
  closingCue: string;
} {
  const plain = stripHtml(bodyHtml);
  const withoutHope = plain
    .replace(/^(hello|hi|bonjour|hey)\b[^,]*,?\s*/i, "")
    .replace(
      /\b(j['’]espère que (tu vas|vous allez) bien|hope you(?:'re| are) (?:doing )?well)\s*[?.!]?\s*/gi,
      ""
    )
    .trim();
  const opener = withoutHope.slice(0, 120);
  const questions = withoutHope.match(/[^.!?]*\?/g) || [];
  const question = (questions[questions.length - 1] || "").trim().slice(0, 140);
  const closingCue = withoutHope.slice(-80);
  return { opener, question, closingCue };
}

export async function loadRecentIndivSenderFingerprints(opts: {
  fromEmailHint?: string | null;
  excludeMissionId?: string | null;
  limit?: number;
}): Promise<string> {
  const limit = Math.min(Math.max(opts.limit || 8, 3), 15);
  // Dernières prospections indiv envoyées ou draftées récemment
  const rows = await prisma.contactMission.findMany({
    where: {
      ...(opts.excludeMissionId
        ? { id: { not: opts.excludeMissionId } }
        : {}),
      OR: [
        { sentAt: { not: null } },
        { stage: "DRAFTED_FOR_VALIDATION" },
      ],
      draftEmailBody: { not: null },
      // Heuristique indiv : pas de campagne projet (event CREATED) — approx via absence deliverables dans snapshot n/a
      // On filtre plutôt les missions sans title projet via campaign null OU campaign sans event — trop lourd.
      // Filtre soft : strategyReason présent + un talent.
      talentId: { not: null },
    },
    orderBy: [{ sentAt: "desc" }, { updatedAt: "desc" }],
    take: 40,
    select: {
      id: true,
      draftEmailBody: true,
      sentAt: true,
      castingResearchSnapshot: true,
      campaignId: true,
    },
  });

  const voiceHint = String(opts.fromEmailHint || "")
    .toLowerCase()
    .includes("joey")
    ? "joey"
    : "leyna";

  const fps: string[] = [];
  for (const r of rows) {
    const snap =
      r.castingResearchSnapshot && typeof r.castingResearchSnapshot === "object"
        ? (r.castingResearchSnapshot as Record<string, unknown>)
        : null;
    const snapVoice = String(snap?.senderVoice || "").toLowerCase();
    if (snapVoice && snapVoice !== voiceHint) continue;
    // Skip projets (snapshot promptVersion absent + campaign avec brief — soft)
    if (snap && snap.pipeline === "projet") continue;
    const body = String(r.draftEmailBody || "");
    if (!body.trim()) continue;
    const fp = extractMailFingerprints(body);
    if (!fp.opener) continue;
    fps.push(
      `- opener: « ${fp.opener} » | question: « ${fp.question || "—"} »`
    );
    if (fps.length >= limit) break;
  }

  if (fps.length === 0) {
    return "";
  }

  return `ANTI-RÉPÉTITION (mêmes patterns que tes derniers mails — INTERDIT de les cloner) :
${fps.join("\n")}
Varie ouverture, structure interne et question finale. Ne remplace pas un template IA par un autre.`;
}
