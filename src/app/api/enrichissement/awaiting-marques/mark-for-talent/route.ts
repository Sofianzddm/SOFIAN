import { NextRequest, NextResponse } from "next/server";
import { getAppSession } from "@/lib/getAppSession";
import { markAwaitingEnrichissementForTalent } from "@/lib/resolve-awaiting-enrichissement";

/**
 * POST — note en file enrichissement tout ce qui manque d’emails pour un talent.
 * Body: { talentId: string }
 */
const ALLOWED = [
  "ADMIN",
  "CASTING_MANAGER",
  "HEAD_OF",
  "HEAD_OF_SALES",
  "BUSINESS_DEVELOPER",
] as const;

export async function POST(request: NextRequest) {
  try {
    const session = await getAppSession(request);
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }
    if (
      !ALLOWED.includes((session.user.role || "") as (typeof ALLOWED)[number])
    ) {
      return NextResponse.json(
        { error: "Permissions insuffisantes" },
        { status: 403 }
      );
    }

    const body = (await request.json().catch(() => ({}))) as {
      talentId?: string;
    };
    const talentId = String(body.talentId || "").trim();
    if (!talentId) {
      return NextResponse.json({ error: "talentId requis." }, { status: 400 });
    }

    const result = await markAwaitingEnrichissementForTalent(talentId);

    return NextResponse.json({
      ok: true,
      ...result,
      message:
        result.marked > 0
          ? `${result.marked} mission(s) notée(s) pour enrichissement${
              result.talentName ? ` · ${result.talentName}` : ""
            }.`
          : result.scanned > 0
            ? "Rien à noter — les missions ouvertes ont déjà assez d’emails ou sont déjà en file."
            : "Aucune mission ouverte pour ce talent.",
    });
  } catch (error) {
    console.error(
      "POST /api/enrichissement/awaiting-marques/mark-for-talent:",
      error
    );
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Erreur serveur" },
      { status: 500 }
    );
  }
}
