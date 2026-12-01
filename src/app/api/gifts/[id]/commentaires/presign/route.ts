import { NextRequest, NextResponse } from "next/server";
import { v2 as cloudinary } from "cloudinary";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isTmSurGift, talentAccessForGiftSelect } from "@/lib/delegations";
import {
  buildKey,
  createPresignedUpload,
  extFromContentType,
  isS3Configured,
} from "@/lib/s3";

type RouteContext = { params: Promise<{ id: string }> };

const FOLDER = "glowup-gift-commentaires";
const MAX_SIZE = 10 * 1024 * 1024;

const ALLOWED_CONTENT_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
]);

function sanitizeFileName(raw: string): string {
  return (
    raw
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/\.(pdf|png|jpe?g|webp)$/i, "")
      .replace(/[^a-zA-Z0-9-_]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      .toLowerCase() || "piece-jointe"
  );
}

function isCloudinaryConfigured(): boolean {
  return Boolean(
    process.env.CLOUDINARY_CLOUD_NAME &&
      process.env.CLOUDINARY_API_KEY &&
      process.env.CLOUDINARY_API_SECRET
  );
}

function normalizeContentType(raw: string): string {
  const ct = raw.trim().toLowerCase().split(";")[0].trim();
  if (ct === "image/jpg") return "image/jpeg";
  return ct;
}

/**
 * Prépare un upload PDF/image direct navigateur (S3 présigné, sinon Cloudinary).
 * Bypass la limite ~4.5 Mo du body Vercel.
 */
export async function POST(request: NextRequest, { params }: RouteContext) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
    }

    const user = session.user as { id: string; role: string };
    const s3Ok = isS3Configured();
    const cloudinaryOk = isCloudinaryConfigured();
    if (!s3Ok && !cloudinaryOk) {
      return NextResponse.json(
        {
          error:
            "Aucun stockage configuré (AWS S3 ou Cloudinary requis pour les pièces jointes).",
        },
        { status: 503 }
      );
    }

    const { id } = await params;
    const demande = await prisma.demandeGift.findUnique({
      where: { id },
      include: {
        talent: {
          select: {
            id: true,
            ...talentAccessForGiftSelect,
          },
        },
      },
    });

    if (!demande) {
      return NextResponse.json({ error: "Demande non trouvée" }, { status: 404 });
    }

    const hasAccess =
      user.role === "ADMIN" ||
      user.role === "HEAD_OF" ||
      user.role === "HEAD_OF_INFLUENCE" ||
      user.role === "CM" ||
      user.role === "ASSISTANTE_TM" ||
      demande.accountManagerId === user.id ||
      isTmSurGift(user.id, demande);

    if (!hasAccess) {
      return NextResponse.json({ error: "Accès refusé" }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    const fileName = String(body.fileName || body.name || "piece-jointe.pdf");
    const contentType = normalizeContentType(
      String(body.contentType || "application/octet-stream")
    );
    const size = Number(body.size);

    if (!ALLOWED_CONTENT_TYPES.has(contentType) && contentType !== "application/octet-stream") {
      return NextResponse.json(
        { error: "Seuls les PDF et images (png, jpg, webp) sont acceptés." },
        { status: 400 }
      );
    }

    // octet-stream : on déduit depuis l’extension
    let resolvedType = contentType;
    if (contentType === "application/octet-stream") {
      const lower = fileName.toLowerCase();
      if (lower.endsWith(".pdf")) resolvedType = "application/pdf";
      else if (lower.endsWith(".png")) resolvedType = "image/png";
      else if (lower.endsWith(".jpg") || lower.endsWith(".jpeg"))
        resolvedType = "image/jpeg";
      else if (lower.endsWith(".webp")) resolvedType = "image/webp";
      else {
        return NextResponse.json(
          { error: "Seuls les PDF et images (png, jpg, webp) sont acceptés." },
          { status: 400 }
        );
      }
    }

    if (Number.isFinite(size) && size > MAX_SIZE) {
      return NextResponse.json(
        { error: "Fichier trop volumineux (max 10 Mo)." },
        { status: 400 }
      );
    }

    const safeName = sanitizeFileName(fileName);
    const ext = extFromContentType(resolvedType);

    if (s3Ok) {
      const key = buildKey(FOLDER, `${id}/${Date.now()}-${safeName}.${ext}`);
      const signed = await createPresignedUpload({
        key,
        contentType: resolvedType,
        expiresIn: 600,
      });
      return NextResponse.json({
        provider: "s3",
        uploadUrl: signed.uploadUrl,
        publicUrl: signed.publicUrl,
        key: signed.key,
        contentType: signed.contentType,
      });
    }

    cloudinary.config({
      cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
      api_key: process.env.CLOUDINARY_API_KEY,
      api_secret: process.env.CLOUDINARY_API_SECRET,
    });
    const timestamp = Math.round(Date.now() / 1000);
    const publicId = `${id}-${timestamp}-${safeName}`;
    const signature = cloudinary.utils.api_sign_request(
      { timestamp, folder: FOLDER, public_id: publicId },
      process.env.CLOUDINARY_API_SECRET!
    );

    return NextResponse.json({
      provider: "cloudinary",
      cloudName: process.env.CLOUDINARY_CLOUD_NAME,
      apiKey: process.env.CLOUDINARY_API_KEY,
      signature,
      timestamp,
      folder: FOLDER,
      publicId,
    });
  } catch (error) {
    console.error("POST /api/gifts/[id]/commentaires/presign:", error);
    return NextResponse.json(
      { error: "Impossible de préparer l’upload." },
      { status: 500 }
    );
  }
}
