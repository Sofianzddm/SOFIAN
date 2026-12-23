import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkThreadForReply, checkThreadActivity } from "@/lib/gmail";
import { relanceDue, isBusinessDay, isWithinRelanceHours } from "@/lib/business-days";
import {
  executeOutreachRelance,
  outreachFromEmail,
  processOutreachScheduledSends,
  OUTREACH_RELANCE_BUSINESS_DAYS,
  OUTREACH_RELANCE2_BUSINESS_DAYS,
} from "@/lib/outreach-send";
import { outreachRelance2Eligible } from "@/lib/outreach-constants";
import {
  executeProjetRelance,
  parseProjetEmailThreads,
  PROJET_RELANCE_BUSINESS_DAYS,
  PROJET_TRACKING_WINDOW_DAYS,
} from "@/lib/projet-prospection";
import { processFwProspectionCron } from "@/lib/fw-prospection";
import { processScheduledOutboundMails } from "@/lib/scheduled-outbound-mail";
import { LEYNA_FROM_EMAIL } from "@/lib/casting-auto-send";

/**
 * Cron quotidien du module Outreach (8h, jours ouvrés) :
 *  1. Détecte les réponses sur le dernier mail de chaque client en attente
 *     (info seulement : le client RESTE dans le cycle 45 jours). Les bounces
 *     (adresse invalide, mail revenu en erreur) suppriment automatiquement
 *     le contact du cycle avec une notification au créateur.
 *  2. Relances auto : R1 J+3 ouvrés, puis R2 J+10 ouvrés après R1 (IA), si pas de réponse.
 *  3. Bascule en « À recontacter » les clients dont les 45 jours sont écoulés.
 *  4. Même chose pour la prospection des projets strategy (Ski Trip…) :
 *     détection de réponse + relance auto J+3 ouvrés sur les OpportuniteMarque.
 *  5. Idem Fashion Week (FwClient) : réponses + relance J+3.
 *
 * Les clients entrent dans le module uniquement à la main ou via l'import
 * d'une carto Excel — le stock HubSpot historique reste géré dans HubSpot.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Marge avant le hard kill Vercel (300 s) pour renvoyer un JSON partiel. */
const CRON_BUDGET_MS = 270_000;

export async function GET(request: NextRequest) {
  const auth = request.headers.get("authorization") || "";
  if (auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  const startedAt = Date.now();
  const timeLeft = () => CRON_BUDGET_MS - (Date.now() - startedAt);
  const budgetExceeded = () => timeLeft() < 5_000;

  const now = new Date();

  // Envois programmés (« à une heure précise » / étalement anti-spam) : traités
  // à chaque passage du cron (toutes les 5 min), y compris le week-end si
  // l'utilisateur a choisi une échéance qui y tombe — avant le garde-fou
  // week-end des relances auto.
  // Anti-double relance = claim atomique dans executeOutreachRelance (pas de
  // advisory lock session ici : incompatible pool Prisma).
  const scheduled = await processOutreachScheduledSends(now);
  const outbound = await processScheduledOutboundMails(now);

  if (!isBusinessDay(now)) {
    return NextResponse.json({
      processed: 0,
      scheduled,
      outbound,
      skipped: "weekend",
    });
  }

  // Les relances auto ne partent que dans les heures de bureau (8h30–18h30
  // Paris) : hors fenêtre, on ne fait pas d'envoi (l'échéance du soir est
  // reprise au prochain passage dans la fenêtre, le lendemain matin). La
  // détection de réponse et la bascule J+45 continuent de tourner.
  const withinRelanceHours = isWithinRelanceHours(now);

  const targets = await prisma.outreachTarget.findMany({
    where: { status: "WAITING" },
    include: {
      touches: {
        where: { sentAt: { not: null } },
        orderBy: { cycleNumber: "desc" },
        take: 1,
      },
    },
  });

  let replies = 0;
  let relances = 0;
  let relances2 = 0;
  let recontacts = 0;
  let bounces = 0;
  let truncated = false;
  const recontactByCreator = new Map<string, number>();

  for (const target of targets) {
    if (budgetExceeded()) {
      truncated = true;
      console.warn(
        `[cron/outreach] budget temps atteint après ${Date.now() - startedAt}ms — suite au prochain passage`
      );
      break;
    }
    // Un target peut être en WAITING sans aucun touch : mis en attente via le
    // pont inbound→outreach ou une replanification (déjà contacté hors app).
    // Les étapes 1-2 (réponse/bounce/relance) ne concernent que les targets
    // avec un vrai mail de cycle ; la bascule J+45 (étape 3) vaut pour tous.
    const touch = target.touches[0];

    if (touch?.sentAt && touch.threadId) {
      // 1. Détection de réponse (info seulement, le cycle continue) et de
      //    bounce (adresse invalide → contact retiré automatiquement du cycle)
      let hasReplied = Boolean(touch.repliedAt);
      let hasBounced = false;
      if (!hasReplied) {
        try {
          // Le thread vit dans la boîte qui a envoyé ce touch (pas forcément
          // la boîte actuelle du target).
          const activity = await checkThreadActivity(
            outreachFromEmail({ fromEmail: touch.fromEmail }),
            touch.threadId
          );
          hasReplied = activity.replied;
          hasBounced = activity.bounced && !activity.replied;
        } catch (error) {
          console.warn(`[cron/outreach] checkThreadActivity ${target.email}:`, error);
        }

        if (hasBounced) {
          bounces += 1;
          await prisma.notification
            .create({
              data: {
                userId: target.createdById,
                type: "GENERAL",
                titre: "Email invalide (Outreach)",
                message: `${target.firstname} ${target.lastname || ""} (${target.company}) : l'adresse ${target.email} n'existe pas — le mail est revenu en erreur, contact retiré du cycle.`,
                lien: "/outreach",
                marqueId: target.marqueId,
              },
            })
            .catch((e) => console.warn("[cron/outreach] notification bounce:", e));
          await prisma.outreachTarget
            .delete({ where: { id: target.id } })
            .catch((e) => console.warn(`[cron/outreach] suppression bounce ${target.email}:`, e));
          continue;
        }

        if (hasReplied) {
          replies += 1;
          await prisma.$transaction([
            prisma.outreachTouch.update({
              where: { id: touch.id },
              data: { repliedAt: now },
            }),
            prisma.outreachTarget.update({
              where: { id: target.id },
              data: { lastRepliedAt: now },
            }),
          ]);
          await prisma.notification
            .create({
              data: {
                userId: target.createdById,
                type: "GENERAL",
                titre: "Réponse client (Outreach)",
                message: `${target.firstname} ${target.lastname || ""} (${target.company}) a répondu au mail du cycle ${touch.cycleNumber}.`,
                lien: "/outreach",
                marqueId: target.marqueId,
              },
            })
            .catch((e) => console.warn("[cron/outreach] notification réponse:", e));
        }
      }

      // 2a. Relance 1 auto J+3 ouvrés
      if (
        withinRelanceHours &&
        !hasReplied &&
        !touch.relanceSentAt &&
        !touch.relanceCancelledAt &&
        relanceDue(touch.sentAt, OUTREACH_RELANCE_BUSINESS_DAYS, touch.id, now)
      ) {
        const result = await executeOutreachRelance(touch.id, { round: 1 });
        if (result.ok) relances += 1;
        else console.warn(`[cron/outreach] relance R1 ${target.email}: ${result.error}`);
      }

      // 2b. Relance 2 auto J+10 après R1 — rattrapage seulement si R1 ≥ 25/09/2026
      if (
        withinRelanceHours &&
        !hasReplied &&
        touch.relanceSentAt &&
        !touch.relance2SentAt &&
        !touch.relanceCancelledAt &&
        outreachRelance2Eligible(touch.relanceSentAt) &&
        relanceDue(
          touch.relanceSentAt,
          OUTREACH_RELANCE2_BUSINESS_DAYS,
          `${touch.id}:r2`,
          now
        )
      ) {
        const result = await executeOutreachRelance(touch.id, { round: 2 });
        if (result.ok) relances2 += 1;
        else console.warn(`[cron/outreach] relance R2 ${target.email}: ${result.error}`);
      }
    }

    // 3. Bascule J+45 → À recontacter (même si le client a répondu)
    if (target.nextRecontactAt && target.nextRecontactAt.getTime() <= now.getTime()) {
      await prisma.outreachTarget.update({
        where: { id: target.id },
        data: { status: "TO_RECONTACT" },
      });
      recontacts += 1;
      recontactByCreator.set(
        target.createdById,
        (recontactByCreator.get(target.createdById) || 0) + 1
      );
    }
  }

  // Notification groupée « X clients à recontacter » par créateur
  for (const [userId, count] of recontactByCreator) {
    await prisma.notification
      .create({
        data: {
          userId,
          type: "GENERAL",
          titre: "Clients à recontacter (Outreach)",
          message:
            count === 1
              ? "1 client a atteint les 45 jours et attend un nouveau mail."
              : `${count} clients ont atteint les 45 jours et attendent un nouveau mail.`,
          lien: "/outreach",
        },
      })
      .catch((e) => console.warn("[cron/outreach] notification recontact:", e));
  }

  // 4. Prospection des projets strategy (Ski Trip…) : réponses + relance J+3
  let projetReplies = 0;
  let projetRelances = 0;
  let projetProcessed = 0;

  const windowStart = new Date(
    now.getTime() - PROJET_TRACKING_WINDOW_DAYS * 24 * 60 * 60 * 1000
  );
  const opportunites = budgetExceeded()
    ? []
    : await prisma.opportuniteMarque.findMany({
        where: {
          lastEmailSentAt: { not: null, gte: windowStart },
          lastEmailThreadId: { not: null },
        },
        include: { projet: { select: { nom: true, slug: true } } },
      });

  for (const opp of opportunites) {
    if (budgetExceeded()) {
      truncated = true;
      break;
    }
    if (!opp.lastEmailSentAt || !opp.lastEmailThreadId) continue;
    projetProcessed += 1;
    const fromEmail =
      (opp.lastEmailFrom || "").trim().toLowerCase() || LEYNA_FROM_EMAIL;

    // Détection de réponse, thread par thread (1 thread Gmail par contact ;
    // fallback : l'ancien thread groupé unique).
    let hasReplied = Boolean(opp.emailRepliedAt);
    const threads = parseProjetEmailThreads(opp.emailThreads);
    let threadsChanged = false;
    let newReply = false;
    if (threads.length > 0) {
      for (const thread of threads) {
        if (thread.repliedAt) continue;
        try {
          const replied = await checkThreadForReply(fromEmail, thread.threadId);
          if (replied) {
            thread.repliedAt = now.toISOString();
            threadsChanged = true;
            newReply = true;
          }
        } catch (error) {
          console.warn(
            `[cron/outreach] checkThreadForReply projet ${opp.nomMarque} (${thread.email}):`,
            error
          );
        }
      }
      if (threadsChanged) {
        await prisma.opportuniteMarque.update({
          where: { id: opp.id },
          data: {
            emailThreads: threads,
            ...(opp.emailRepliedAt ? {} : { emailRepliedAt: now }),
          },
        });
        hasReplied = true;
      }
    } else if (!hasReplied) {
      try {
        newReply = await checkThreadForReply(fromEmail, opp.lastEmailThreadId);
      } catch (error) {
        console.warn(`[cron/outreach] checkThreadForReply projet ${opp.nomMarque}:`, error);
      }
      if (newReply) {
        hasReplied = true;
        await prisma.opportuniteMarque.update({
          where: { id: opp.id },
          data: { emailRepliedAt: now },
        });
      }
    }

    if (newReply) {
      projetReplies += 1;

      // Notifie la personne qui pilote la prospection : l'utilisateur lié à
      // la boîte expéditrice (ex : Ines pour Ski Trip) + le créateur.
      const senderToken = await prisma.gmailToken
        .findUnique({ where: { email: fromEmail }, select: { userId: true } })
        .catch(() => null);
      const notifyIds = Array.from(
        new Set([senderToken?.userId, opp.createdById].filter(Boolean) as string[])
      );
      const projetPath = `/strategy/projets/${opp.projet?.slug || "villa-cannes"}`;
      for (const userId of notifyIds) {
        await prisma.notification
          .create({
            data: {
              userId,
              type: "GENERAL",
              titre: `Réponse marque (${opp.projet?.nom || "Projet"})`,
              message: `${opp.nomMarque} a répondu au mail de prospection.`,
              lien: projetPath,
              marqueId: opp.marqueId,
            },
          })
          .catch((e) => console.warn("[cron/outreach] notification projet réponse:", e));
      }
    }

    // Relance auto J+3 ouvrés (1 max, sautée si réponse)
    if (
      withinRelanceHours &&
      !hasReplied &&
      !opp.relanceSentAt &&
      relanceDue(opp.lastEmailSentAt, PROJET_RELANCE_BUSINESS_DAYS, opp.id, now)
    ) {
      const result = await executeProjetRelance(opp.id);
      if (result.ok) projetRelances += 1;
      else console.warn(`[cron/outreach] relance projet ${opp.nomMarque}: ${result.error}`);
    }
  }

  // 5. Fashion Week : réponses + relance J+3 sur FwClient
  const fw = budgetExceeded()
    ? { processed: 0, replies: 0, relances: 0, skipped: "budget" as const }
    : await processFwProspectionCron(now, withinRelanceHours);

  return NextResponse.json({
    processed: targets.length,
    scheduled,
    outbound,
    replies,
    relances,
    relances2,
    recontacts,
    bounces,
    projetProcessed,
    projetReplies,
    projetRelances,
    fwProcessed: fw.processed,
    fwReplies: fw.replies,
    fwRelances: fw.relances,
    truncated: truncated || undefined,
    durationMs: Date.now() - startedAt,
  });
}
