import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAppSession } from "@/lib/getAppSession";
import {
  canManagePresentation,
  canAccessProjetsOutreach,
} from "@/lib/projets-outreach";
import { canViewOutreachCampaign } from "@/lib/projets-outreach-access";
import {
  uploadBufferToS3,
  buildKey,
  isS3Configured,
  isS3Url,
  deleteFromS3,
} from "@/lib/s3";

type RouteContext = { params: Promise<{ id: string }> };

const MAX_SIZE = 20 * 1024 * 1024;
/** Au-delà, Vercel renvoie 413 — passer par /presign + PUT S3. */
const PROXY_UPLOAD_MAX = 4 * 1024 * 1024;

async function finalizePresentation(opts: {
  campaignId: string;
  actorId: string;
  previousUrl: string | null;
  url: string;
  fileName: string;
}) {
  if (opts.previousUrl && opts.previousUrl !== opts.url) {
    await deleteFromS3(opts.previousUrl);
  }

  const displayName = opts.fileName.replace(/\.pdf$/i, "") + ".pdf";
  const updated = await prisma.talentProspectingCampaign.update({
    where: { id: opts.campaignId },
    data: {
      presentationPdfUrl: opts.url,
      presentationFileName: displayName,
      presentationUploadedAt: new Date(),
    },
    select: {
      presentationPdfUrl: true,
      presentationFileName: true,
      presentationUploadedAt: true,
    },
  });

  await prisma.prospectingCampaignEvent.create({
    data: {
      campaignId: opts.campaignId,
      actorId: opts.actorId,
      type: "PRESENTATION_UPLOADED",
      message: `Présentation PDF ajoutée : ${updated.presentationFileName}`,
      payload: {
        fileName: updated.presentationFileName,
        url: updated.presentationPdfUrl,
      },
    },
  });

  return updated;
}

function isCloudinaryConfigured(): boolean {
  return Boolean(
    process.env.CLOUDINARY_CLOUD_NAME &&
      process.env.CLOUDINARY_API_KEY &&
      process.env.CLOUDINARY_API_SECRET
  );
}

function isCloudinaryUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (
      u.protocol === "https:" &&
      (u.hostname === "res.cloudinary.com" ||
        u.hostname.endsWith(".cloudinary.com"))
    );
  } catch {
    return false;
  }
}

function isAllowedPresentationUrl(url: string): boolean {
  return isS3Url(url) || isCloudinaryUrl(url);
}

async function uploadPresentationPdf(
  buffer: Buffer,
  campaignId: string,
  safeName: string
): Promise<string> {
  if (isS3Configured()) {
    const key = buildKey(
      "glowup-projets-outreach-presentations",
      `${campaignId}/${Date.now()}-${safeName}.pdf`
    );
    return uploadBufferToS3(buffer, { key, contentType: "application/pdf" });
  }

  const { v2: cloudinary } = await import("cloudinary");
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
  });
  const base64 = `data:application/pdf;base64,${buffer.toString("base64")}`;
  const uploaded = await cloudinary.uploader.upload(base64, {
    folder: "glowup-projets-outreach-presentations",
    public_id: `${campaignId}-${Date.now()}-${safeName}`,
    resource_type: "raw",
  });
  return uploaded.secure_url;
}

function sanitizeFileName(raw: string): string {
  return (
    raw
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/\.pdf$/i, "")
      .replace(/[^a-zA-Z0-9-_]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      .toLowerCase() || "presentation"
  );
}

export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const session = await getAppSession(request);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }
    if (!canManagePresentation(session.user.role)) {
      return NextResponse.json(
        { error: "Tu n’as pas accès aux projets outreach." },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    const campaignId = String(id || "").trim();
    const existing = await prisma.talentProspectingCampaign.findUnique({
      where: { id: campaignId },
      select: {
        id: true,
        title: true,
        talentId: true,
        createdById: true,
        ownerTmId: true,
        presentationPdfUrl: true,
        talent: { select: { managerId: true } },
        campaignTalents: { select: { talentId: true } },
        prestataires: { select: { responsableId: true } },
      },
    });
    if (!existing) {
      return NextResponse.json({ error: "Projet introuvable." }, { status: 404 });
    }
    if (
      !(await canViewOutreachCampaign(session.user.role || "", session.user.id, existing))
    ) {
      return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
    }

    const contentType = request.headers.get("content-type") || "";

    // Finalisation après upload direct (S3 ou Cloudinary)
    if (contentType.includes("application/json")) {
      const body = await request.json().catch(() => ({}));
      const url = String(body.url || "").trim();
      const fileName = String(body.fileName || body.name || "presentation.pdf");
      if (!url || !isAllowedPresentationUrl(url)) {
        return NextResponse.json(
          { error: "URL de présentation invalide." },
          { status: 400 }
        );
      }
      if (!fileName.toLowerCase().endsWith(".pdf")) {
        return NextResponse.json(
          { error: "Seuls les fichiers PDF sont acceptés." },
          { status: 400 }
        );
      }

      const updated = await finalizePresentation({
        campaignId,
        actorId: session.user.id,
        previousUrl: existing.presentationPdfUrl,
        url,
        fileName,
      });

      return NextResponse.json({
        success: true,
        presentationPdfUrl: updated.presentationPdfUrl,
        presentationFileName: updated.presentationFileName,
        presentationUploadedAt: updated.presentationUploadedAt,
      });
    }

    // Fallback FormData (petits PDF uniquement — limite Vercel 4.5 Mo)
    if (!isS3Configured() && !isCloudinaryConfigured()) {
      return NextResponse.json(
        { error: "Aucun stockage de fichiers configuré (S3 ou Cloudinary requis)." },
        { status: 503 }
      );
    }

    const formData = await request.formData();
    const file = formData.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "Fichier PDF requis." }, { status: 400 });
    }
    const isPdf =
      file.type === "application/pdf" ||
      file.name.toLowerCase().endsWith(".pdf");
    if (!isPdf) {
      return NextResponse.json(
        { error: "Seuls les fichiers PDF sont acceptés." },
        { status: 400 }
      );
    }
    if (file.size > MAX_SIZE) {
      return NextResponse.json(
        { error: "Fichier trop volumineux (max 20 Mo)." },
        { status: 400 }
      );
    }
    if (file.size > PROXY_UPLOAD_MAX) {
      return NextResponse.json(
        {
          error:
            "PDF trop volumineux pour l’upload direct serveur. Utilise l’upload S3 (presign).",
          code: "USE_PRESIGN",
        },
        { status: 413 }
      );
    }

    const originalName = file.name || "presentation.pdf";
    const safeName = sanitizeFileName(originalName);
    const buffer = Buffer.from(await file.arrayBuffer());
    const url = await uploadPresentationPdf(buffer, campaignId, safeName);

    const updated = await finalizePresentation({
      campaignId,
      actorId: session.user.id,
      previousUrl: existing.presentationPdfUrl,
      url,
      fileName: originalName,
    });

    return NextResponse.json({
      success: true,
      presentationPdfUrl: updated.presentationPdfUrl,
      presentationFileName: updated.presentationFileName,
      presentationUploadedAt: updated.presentationUploadedAt,
    });
  } catch (error) {
    console.error("POST /api/projets-outreach/[id]/presentation:", error);
    return NextResponse.json(
      { error: "Erreur lors de l'upload de la présentation." },
      { status: 500 }
    );
  }
}

export async function DELETE(_request: NextRequest, context: RouteContext) {
  try {
    const session = await getAppSession(_request);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }
    if (!canManagePresentation(session.user.role)) {
      return NextResponse.json(
        { error: "Tu n’as pas accès aux projets outreach." },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    const campaignId = String(id || "").trim();
    const existing = await prisma.talentProspectingCampaign.findUnique({
      where: { id: campaignId },
      select: {
        id: true,
        talentId: true,
        createdById: true,
        ownerTmId: true,
        presentationPdfUrl: true,
        presentationFileName: true,
        talent: { select: { managerId: true } },
        campaignTalents: { select: { talentId: true } },
        prestataires: { select: { responsableId: true } },
      },
    });
    if (!existing) {
      return NextResponse.json({ error: "Projet introuvable." }, { status: 404 });
    }
    if (
      !(await canViewOutreachCampaign(session.user.role || "", session.user.id, existing))
    ) {
      return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
    }
    if (!existing.presentationPdfUrl) {
      return NextResponse.json(
        { error: "Aucune présentation à supprimer." },
        { status: 400 }
      );
    }

    await deleteFromS3(existing.presentationPdfUrl);

    await prisma.talentProspectingCampaign.update({
      where: { id: campaignId },
      data: {
        presentationPdfUrl: null,
        presentationFileName: null,
        presentationUploadedAt: null,
      },
    });

    await prisma.prospectingCampaignEvent.create({
      data: {
        campaignId,
        actorId: session.user.id,
        type: "PRESENTATION_REMOVED",
        message: `Présentation PDF retirée${
          existing.presentationFileName ? ` : ${existing.presentationFileName}` : ""
        }`,
        payload: { fileName: existing.presentationFileName },
      },
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("DELETE /api/projets-outreach/[id]/presentation:", error);
    return NextResponse.json(
      { error: "Erreur lors de la suppression de la présentation." },
      { status: 500 }
    );
  }
}

/** Lecture publique (auth) de l’URL — utile si le bucket n’est pas ouvert. */
export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const session = await getAppSession(request);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }
    if (!canAccessProjetsOutreach(session.user.role)) {
      return NextResponse.json({ error: "Accès refusé." }, { status: 403 });
    }

    const { id } = await context.params;
    const campaign = await prisma.talentProspectingCampaign.findUnique({
      where: { id: String(id || "").trim() },
      select: {
        talentId: true,
        createdById: true,
        ownerTmId: true,
        presentationPdfUrl: true,
        presentationFileName: true,
        presentationUploadedAt: true,
        talent: { select: { managerId: true } },
        campaignTalents: { select: { talentId: true } },
        prestataires: { select: { responsableId: true } },
      },
    });
    if (!campaign) {
      return NextResponse.json({ error: "Projet introuvable." }, { status: 404 });
    }
    if (
      !(await canViewOutreachCampaign(session.user.role || "", session.user.id, campaign))
    ) {
      return NextResponse.json({ error: "Accès refusé." }, { status: 403 });
    }
    if (!campaign.presentationPdfUrl) {
      return NextResponse.json(
        { error: "Aucune présentation sur ce projet." },
        { status: 404 }
      );
    }

    const wantText =
      request.nextUrl.searchParams.get("text") === "1" ||
      request.nextUrl.searchParams.get("excerpt") === "1";
    let presentationExcerpt: string | null = null;
    if (wantText) {
      const { loadPresentationExcerptFromUrl } = await import(
        "@/lib/campaign-presentation-text"
      );
      presentationExcerpt =
        (await loadPresentationExcerptFromUrl(campaign.presentationPdfUrl)) ||
        null;
    }

    return NextResponse.json({
      presentationPdfUrl: campaign.presentationPdfUrl,
      presentationFileName: campaign.presentationFileName,
      presentationUploadedAt: campaign.presentationUploadedAt,
      ...(wantText ? { presentationExcerpt } : {}),
    });
  } catch (error) {
    console.error("GET /api/projets-outreach/[id]/presentation:", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
