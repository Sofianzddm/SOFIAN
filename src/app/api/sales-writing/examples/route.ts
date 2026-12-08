/**
 * Writing Library — enregistrement explicite (brouillon + corrigé + note + commentaire).
 * ADMIN / rôles casting autorisés. Jamais auto depuis un mail envoyé.
 */

import { NextRequest, NextResponse } from "next/server";
import { getAppSession } from "@/lib/getAppSession";
import {
  saveSalesWritingExample,
  selectLibraryExamples,
} from "@/lib/sales-writing-agent";

export const maxDuration = 30;

const ALLOWED = [
  "ADMIN",
  "HEAD_OF_SALES",
  "BUSINESS_DEVELOPER",
  "CASTING_MANAGER",
] as const;

export async function GET(req: NextRequest) {
  const session = await getAppSession(req);
  const role = session?.user?.role;
  if (!role || !(ALLOWED as readonly string[]).includes(role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const sp = req.nextUrl.searchParams;
  const language = sp.get("language") === "en" ? "en" : "fr";
  const voice = sp.get("voice") === "joey" ? "joey" : "leyna";
  const joeyCold = sp.get("joeyCold") === "1";
  const pending = sp.get("pending") === "1";
  if (pending) {
    const { prisma } = await import("@/lib/prisma");
    const rows = await prisma.salesWritingExample.findMany({
      where: {
        OR: [
          { approved: false },
          { source: "seed_pending_validation" },
        ],
      },
      orderBy: { createdAt: "asc" },
      take: 50,
    });
    return NextResponse.json({
      examples: rows,
      pendingValidation: true,
      hint: "Corrige puis POST approved:true pour injecter en rédaction.",
    });
  }
  const examples = await selectLibraryExamples({
    language,
    voice,
    joeyCold,
    limit: 5,
  });
  return NextResponse.json({ examples });
}

export async function POST(req: NextRequest) {
  const session = await getAppSession(req);
  const userId = session?.user?.id;
  const role = session?.user?.role;
  if (!userId || !role || !(ALLOWED as readonly string[]).includes(role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: {
    language?: string;
    voice?: string;
    brandName?: string;
    talentName?: string;
    missionId?: string;
    initialDraft?: string;
    correctedDraft?: string;
    note?: string;
    correctionComment?: string;
    styleLessons?: string[];
    approved?: boolean;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const initialDraft = String(body.initialDraft || "").trim();
  const correctedDraft = String(body.correctedDraft || "").trim();
  if (!initialDraft || !correctedDraft) {
    return NextResponse.json(
      {
        error:
          "initialDraft et correctedDraft requis (enregistrement explicite uniquement).",
      },
      { status: 400 }
    );
  }

  const saved = await saveSalesWritingExample({
    userId,
    language: body.language === "en" ? "en" : "fr",
    voice: body.voice === "joey" ? "joey" : "leyna",
    brandName: body.brandName || null,
    talentName: body.talentName || null,
    missionId: body.missionId || null,
    initialDraft,
    correctedDraft,
    note: body.note || null,
    correctionComment: body.correctionComment || null,
    styleLessons: Array.isArray(body.styleLessons) ? body.styleLessons : [],
    approved: body.approved !== false,
  });

  return NextResponse.json({ ok: true, id: saved.id });
}
