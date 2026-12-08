/**
 * Résolution serveur du commercial affecté (portefeuille marque) — pipeline indiv.
 * Ne jamais laisser le client / l’IA choisir Joey vs Leyna.
 */

import prisma from "@/lib/prisma";
import {
  isMarquePortfolioRole,
  portfolioDisplayName,
} from "@/lib/marque-portfolio";
import {
  buildIndivAssignedSenderFromParts,
  leynaIndivAssignedSender,
  type IndivAssignedSender,
} from "@/lib/indiv-sales-copy/mission-sender";

async function resolveFromMarqueId(
  marqueId: string,
  opts?: { strictNoSilentLeynaFallback?: boolean }
): Promise<IndivAssignedSender> {
  const strict = Boolean(opts?.strictNoSilentLeynaFallback);
  const marque = await prisma.marque.findUnique({
    where: { id: marqueId },
    select: {
      assignedToId: true,
      assignedTo: {
        select: {
          id: true,
          prenom: true,
          nom: true,
          email: true,
          role: true,
          gmailToken: { select: { email: true } },
        },
      },
    },
  });

  const assignee = marque?.assignedTo;
  if (!assignee || !isMarquePortfolioRole(assignee.role)) {
    if (strict && assignee) {
      return buildIndivAssignedSenderFromParts({
        fromEmail: "",
        ownerFirstname: portfolioDisplayName(assignee) || "?",
        assignedToId: assignee.id,
        hasGmailToken: false,
        usedUnassignedFallback: false,
        invalidAssignment: true,
        invalidAssignmentReason:
          "Commercial affecté hors rôle portefeuille — revue manuelle (pas de bascule silencieuse Leyna).",
      });
    }
    if (strict && !assignee) {
      // Marque sans assignee : fallback Leyna reste acceptable (portefeuille non attribué).
      return leynaIndivAssignedSender(marque?.assignedToId ?? null);
    }
    return leynaIndivAssignedSender(marque?.assignedToId ?? null);
  }

  const candidate = (
    assignee.gmailToken?.email ||
    assignee.email ||
    ""
  )
    .trim()
    .toLowerCase();

  if (!candidate.includes("@")) {
    if (strict) {
      return buildIndivAssignedSenderFromParts({
        fromEmail: "",
        ownerFirstname: portfolioDisplayName(assignee),
        assignedToId: assignee.id,
        hasGmailToken: false,
        usedUnassignedFallback: false,
        invalidAssignment: true,
        invalidAssignmentReason:
          "Commercial affecté sans email exploitable — revue manuelle (pas de bascule silencieuse Leyna).",
      });
    }
    return leynaIndivAssignedSender(assignee.id);
  }

  const token = await prisma.gmailToken.findUnique({
    where: { email: candidate },
    select: { id: true },
  });

  return buildIndivAssignedSenderFromParts({
    fromEmail: candidate,
    ownerFirstname: portfolioDisplayName(assignee),
    assignedToId: assignee.id,
    hasGmailToken: Boolean(token),
    usedUnassignedFallback: false,
  });
}

/**
 * Source de vérité : Marque.assignedTo via contactMissionId ou marqueId.
 * Contrairement à resolvePortfolioSender, on NE bascule PAS sur Leyna
 * si l’assignee n’a pas encore de GmailToken — l’identité reste celle du portefeuille.
 */
export async function resolveIndivAssignedSender(opts: {
  contactMissionId?: string | null;
  marqueId?: string | null;
  /**
   * Chemin Commercial Intelligence Agent : pas de bascule silencieuse Leyna
   * si l’affectation est incohérente.
   */
  strictNoSilentLeynaFallback?: boolean;
}): Promise<IndivAssignedSender> {
  const missionId = String(opts.contactMissionId || "").trim();
  let marqueId = String(opts.marqueId || "").trim();

  if (missionId) {
    const mission = await prisma.contactMission.findUnique({
      where: { id: missionId },
      select: { marqueId: true },
    });
    if (mission?.marqueId) {
      marqueId = mission.marqueId;
    }
  }

  if (!marqueId) {
    if (opts.strictNoSilentLeynaFallback) {
      return buildIndivAssignedSenderFromParts({
        fromEmail: "",
        ownerFirstname: "?",
        assignedToId: null,
        hasGmailToken: false,
        usedUnassignedFallback: false,
        invalidAssignment: true,
        invalidAssignmentReason:
          "marqueId introuvable sur la mission — revue manuelle.",
      });
    }
    return leynaIndivAssignedSender(null);
  }

  return resolveFromMarqueId(marqueId, {
    strictNoSilentLeynaFallback: opts.strictNoSilentLeynaFallback,
  });
}
