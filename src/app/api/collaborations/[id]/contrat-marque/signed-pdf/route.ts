import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { v2 as cloudinary, type UploadApiResponse } from "cloudinary";
import { authOptions } from "@/lib/auth";
import prisma from "@/lib/prisma";
import {
  canReadContratMarqueReview,
  canUploadContratMarque,
  contratMarqueTalentAccessSelect,
} from "@/lib/contratMarqueAccess";
import { fetchDocusealSignedPdf } from "@/lib/docuseal-signed-pdf";

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

function uploadPdfBufferToCloudinary(
  buffer: Buffer,
  options: { folder: string; public_id: string }
): Promise<UploadApiResponse> {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: options.folder,
        public_id: options.public_id,
        resource_type: "auto",
      },
      (error, result) => {
        if (error || !result) {
          reject(error ?? new Error("Upload Cloudinary échoué"));
          return;
        }
        resolve(result);
      }
    );
    stream.end(buffer);
  });
}

async function loadCollab(id: string) {
  return prisma.collaboration.findUnique({
    where: { id },
    select: {
      id: true,
      reference: true,
      contratMarqueStatut: true,
      contratMarqueMode: true,
      contratMarquePdfUrl: true,
      contratMarqueVersionActuelle: true,
      contratMarqueSubmissionId: true,
      contratSubmissionId: true,
      isPrivate: true,
      accountManagerId: true,
      accountManager: { select: { role: true } },
      talent: { select: contratMarqueTalentAccessSelect },
      marque: { select: { nom: true } },
    },
  });
}

function resolveSubmissionId(collab: {
  contratMarqueSubmissionId: string | null;
  contratSubmissionId: string | null;
}): string | null {
  return collab.contratMarqueSubmissionId?.trim() || collab.contratSubmissionId?.trim() || null;
}

/** GET — télécharge le PDF signé via la clé API DocuSeal (pas la console). */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }

    const { id } = await params;
    const collab = await loadCollab(id);
    if (!collab) {
      return NextResponse.json({ error: "Collaboration non trouvée" }, { status: 404 });
    }
    if (!canReadContratMarqueReview(session.user.id, session.user.role, collab)) {
      return NextResponse.json({ error: "Accès interdit" }, { status: 403 });
    }

    const submissionId = resolveSubmissionId(collab);
    if (!submissionId) {
      return NextResponse.json(
        { error: "Aucune soumission DocuSeal liée à ce contrat marque." },
        { status: 404 }
      );
    }

    const result = await fetchDocusealSignedPdf(submissionId);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    const safeMarque = (collab.marque.nom || "contrat").replace(/[^\w.-]+/g, "-");
    return new NextResponse(new Uint8Array(result.buffer), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="contrat-signe-${safeMarque}.pdf"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    console.error("GET contrat-marque/signed-pdf:", error);
    return NextResponse.json({ error: "Erreur lors du téléchargement" }, { status: 500 });
  }
}

/**
 * POST — récupère le PDF signé DocuSeal et le dépose comme PDF officiel
 * (même effet qu’un upload signedFinal manuel).
 */
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }

    const { id } = await params;
    const collab = await loadCollab(id);
    if (!collab) {
      return NextResponse.json({ error: "Collaboration non trouvée" }, { status: 404 });
    }
    if (!canUploadContratMarque(session.user.id, session.user.role, collab)) {
      return NextResponse.json({ error: "Accès interdit" }, { status: 403 });
    }

    const canDeposit =
      collab.contratMarqueStatut === "SIGNE" || collab.contratMarqueStatut === "APPROUVE";
    if (!canDeposit) {
      return NextResponse.json(
        {
          error:
            "Le PDF signé ne peut être déposé que sur un contrat approuvé ou déjà signé.",
        },
        { status: 400 }
      );
    }

    const submissionId = resolveSubmissionId(collab);
    if (!submissionId) {
      return NextResponse.json(
        { error: "Aucune soumission DocuSeal liée à ce contrat marque." },
        { status: 404 }
      );
    }

    const result = await fetchDocusealSignedPdf(submissionId);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    const uploaded = await uploadPdfBufferToCloudinary(result.buffer, {
      folder: "glowup-contrats-marques",
      public_id: `${collab.reference}-signe-${Date.now()}`,
    });
    const url = uploaded.secure_url;

    const lastVersion = await prisma.contratMarqueVersion.findFirst({
      where: { collaborationId: id },
      orderBy: { numero: "desc" },
    });
    const oldPdfUrl = collab.contratMarquePdfUrl?.trim() ?? "";

    const newVersionSigned = await prisma.$transaction(async (tx) => {
      if (lastVersion) {
        return tx.contratMarqueVersion.create({
          data: {
            collaborationId: id,
            numero: lastVersion.numero + 1,
            pdfUrl: url,
            statut: "SIGNE",
          },
        });
      }
      if (oldPdfUrl) {
        const v1 = await tx.contratMarqueVersion.create({
          data: {
            collaborationId: id,
            numero: 1,
            pdfUrl: oldPdfUrl,
            statut: "SIGNE",
          },
        });
        await tx.contratMarqueAnnotation.updateMany({
          where: { collaborationId: id, versionId: null },
          data: { versionId: v1.id },
        });
        return tx.contratMarqueVersion.create({
          data: {
            collaborationId: id,
            numero: 2,
            pdfUrl: url,
            statut: "SIGNE",
          },
        });
      }
      return tx.contratMarqueVersion.create({
        data: {
          collaborationId: id,
          numero: 1,
          pdfUrl: url,
          statut: "SIGNE",
        },
      });
    });

    const nextSignedStatus = collab.contratMarqueStatut === "SIGNE" ? "SIGNE" : "APPROUVE";
    await prisma.collaboration.update({
      where: { id },
      data: {
        contratMarquePdfUrl: url,
        contratMarqueStatut: nextSignedStatus,
        contratMarqueSigneAt: nextSignedStatus === "SIGNE" ? new Date() : null,
        contratMarqueMode: collab.contratMarqueMode ?? "DOCUSEAL",
        contratMarqueVersionActuelle: newVersionSigned.numero,
        contratMarquePdfOfficielSigneDeposeAt: new Date(),
      },
    });

    return NextResponse.json({
      success: true,
      url,
      versionId: newVersionSigned.id,
      numero: newVersionSigned.numero,
      signedFinal: true,
    });
  } catch (error) {
    console.error("POST contrat-marque/signed-pdf:", error);
    return NextResponse.json({ error: "Erreur lors du dépôt du PDF signé" }, { status: 500 });
  }
}
