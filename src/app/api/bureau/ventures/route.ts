import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  ensureDefaultVentures,
  requireBureauSessionApi,
} from "@/lib/bureau";

function slugify(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
}

export async function GET(request: NextRequest) {
  const auth = await requireBureauSessionApi(request);
  if (!auth.ok) return auth.response;

  await ensureDefaultVentures();
  const includeArchived =
    new URL(request.url).searchParams.get("archived") === "1";

  const ventures = await prisma.bureauVenture.findMany({
    where: includeArchived ? undefined : { archivedAt: null },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    include: {
      _count: {
        select: {
          strategies: true,
          actions: true,
        },
      },
    },
  });

  return NextResponse.json({ ventures });
}

export async function POST(request: NextRequest) {
  const auth = await requireBureauSessionApi(request);
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON invalide" }, { status: 400 });
  }

  const name = String(body.name || "").trim();
  if (!name) {
    return NextResponse.json({ error: "name requis" }, { status: 400 });
  }

  let slug = String(body.slug || "").trim() || slugify(name);
  if (!slug) slug = `venture-${Date.now()}`;

  const existing = await prisma.bureauVenture.findUnique({ where: { slug } });
  if (existing) {
    slug = `${slug}-${Date.now().toString(36)}`;
  }

  const venture = await prisma.bureauVenture.create({
    data: {
      name,
      slug,
      color: String(body.color || "#C45B7A").slice(0, 32),
      notes: body.notes == null ? null : String(body.notes),
      sortOrder: Number.isFinite(Number(body.sortOrder))
        ? Number(body.sortOrder)
        : 0,
    },
  });

  return NextResponse.json({ venture }, { status: 201 });
}
