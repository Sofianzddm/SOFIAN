import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireRhSessionFromRequest } from "@/lib/rh/auth";
import { createCancelRequest } from "@/lib/rh/request-cancel";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Collaborateur : demande d’annulation (congé / récup / feuille déjà approuvée).
 * → file People + notif Maud / RH.
 */
export async function POST(request: NextRequest, ctx: Ctx) {
  const session = await requireRhSessionFromRequest(request);
  if (!session) {
    return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  }
  const { id } = await ctx.params;
  const body = await request.json().catch(() => ({}));
  const comment = typeof body.comment === "string" ? body.comment : "";

  const target = await prisma.rhRequest.findUnique({ where: { id } });
  if (!target) {
    return NextResponse.json({ error: "Introuvable" }, { status: 404 });
  }
  if (target.employeeId !== session.employee.id) {
    return NextResponse.json({ error: "Interdit" }, { status: 403 });
  }

  try {
    const created = await createCancelRequest({
      targetRequestId: id,
      employeeId: session.employee.id,
      comment,
    });
    return NextResponse.json({
      ok: true,
      request: {
        id: created.id,
        reference: created.reference,
        status: created.status,
      },
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Erreur" },
      { status: 400 }
    );
  }
}
