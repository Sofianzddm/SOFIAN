import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBureauSessionApi } from "@/lib/bureau";

type Ctx = { params: Promise<{ id: string }> };

/** PATCH — marquer un item du planning done/undone (+ sync action liée). */
export async function PATCH(request: NextRequest, ctx: Ctx) {
  const auth = await requireBureauSessionApi(request);
  if (!auth.ok) return auth.response;

  const { id } = await ctx.params;
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON invalide" }, { status: 400 });
  }

  const item = await prisma.bureauDailyPlanItem.findUnique({
    where: { id },
  });
  if (!item) {
    return NextResponse.json({ error: "Introuvable" }, { status: 404 });
  }

  const done = body.done === true;
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.bureauDailyPlanItem.update({
      where: { id },
      data: { doneAt: done ? new Date() : null },
    });
    if (item.actionId && done) {
      await tx.bureauAction.update({
        where: { id: item.actionId },
        data: { status: "DONE", completedAt: new Date() },
      });
    }
    if (item.actionId && !done) {
      await tx.bureauAction.update({
        where: { id: item.actionId },
        data: { status: "TODO", completedAt: null },
      });
    }
    return row;
  });

  return NextResponse.json({
    item: {
      id: updated.id,
      doneAt: updated.doneAt?.toISOString() ?? null,
    },
  });
}
