import { NextRequest, NextResponse } from "next/server";
import { runProspectionRappelsCron } from "@/lib/prospection-rappels";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const maxDuration = 60;

/**
 * GET /api/cron/prospection-rappels
 *
 * Envoie le jour J (matin) les mails / notifs de rappel prospection aux TM
 * propriétaires des fichiers qui ont des prochaines actions échues.
 * Ne dépend plus de l'ouverture du tableau.
 *
 * Protégé par `Authorization: Bearer ${CRON_SECRET}`.
 */
export async function GET(request: NextRequest) {
  const auth = request.headers.get("authorization") || "";
  const secret = process.env.CRON_SECRET;
  if (secret && auth !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const result = await runProspectionRappelsCron();
    return NextResponse.json({
      ok: true,
      fichiersWithDue: result.fichiersWithDue,
      emailed: result.emailed,
    });
  } catch (error) {
    console.error("Erreur cron prospection-rappels:", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
