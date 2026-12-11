import { NextRequest, NextResponse } from "next/server";
import { getAppSession } from "@/lib/getAppSession";
import { isInternalJobAuth } from "@/lib/internal-job-auth";
import { xaiResponse } from "@/lib/xai";
import { getInstagramProfileUrl } from "@/lib/social-links";
import { upgradeTalentLinksInHtml } from "@/lib/talent-email-links";
import { plainTextToEmailHtml } from "@/lib/email-body-html";
import { ensureBrandInSubject } from "@/lib/email-subject";
import prisma from "@/lib/prisma";
import {
  buildReachFromResearchText,
  buildTalentPerfReachHighlight,
  buildCrmFactualReferenceBlock,
  mergeReachHighlights,
} from "@/lib/talent-perf-reach";
import { getLeynaExchangeContext } from "@/lib/leyna-exchange-context";
import {
  buildDraftPrepBrief,
  isLeynaCacheFresh,
  leynaCacheNeedsRefresh,
  type DraftPrepBrief,
} from "@/lib/draft-prep-brief";
import { isTalentIndividualProspectingBrief } from "@/lib/project-research-brief";
import { sanitizePresentationExcerpt } from "@/lib/campaign-presentation-text";
import {
  buildGrokCastingOutreachGoldPrompt,
  isJoeySender,
} from "@/lib/outreach-mail-vps/prompt";
import {
  assertOutreachVpsMailQuality,
  ensureJoeyGoldIntroHtml,
  ensureJoeyProjectIntroHtml,
  JOEY_PROJECT_INTRO_EN,
  JOEY_PROJECT_INTRO_FR,
  ensureOutreachCtaBoldHtml,
  ensureOutreachMailClosingHtml,
  rewriteFactoryOutreachSubject,
} from "@/lib/outreach-mail-vps/parse";
import {
  IDENTITY_LABEL_BAN_EN,
  IDENTITY_LABEL_BAN_FR,
  scrubIdentityLabels,
  scrubIdentityLabelsDeep,
} from "@/lib/identity-label-ban";
import {
  collectCustomKitTalents,
  ensureCustomKitLinksInHtml,
  resolveTalentCustomKitUrl,
} from "@/lib/custom-kit-media";
import {
  GLOWUP_SALES_ANTI_IA_BANS_EN,
  GLOWUP_SALES_ANTI_IA_BANS_FR,
  GLOWUP_SALES_COPYWRITING_PROMPT_FR,
} from "@/lib/glowup-sales-copywriting-prompt";
import {
  INDIV_SALES_PROMPT_VERSION,
  assessIndivSalesEmailQuality,
  assessIndivSalesSecurity,
  buildIndivHistoryTierBlock,
  buildIndivSelectedContextBrief,
  buildIndivSalesWritingPrompt,
  buildIndivSenderVoiceBlock,
  formatIndivQualityFeedback,
  loadRecentIndivSenderFingerprints,
  resolveIndivHistoryTier,
  resolveIndivClosing,
  enforceIndivSenderIdentityInHtml,
  rewriteLocalhostKitUrlsInHtml,
  buildIndivAssignedSenderFromParts,
  leynaIndivAssignedSender,
  formatIndivCommercialHistoryForPrompt,
  hashDraftBody,
  type IndivAssignedSender,
  type IndivCommercialHistoryResult,
} from "@/lib/indiv-sales-copy";
import { resolveIndivAssignedSender } from "@/lib/indiv-sales-copy/mission-sender-server";
import { getOrRefreshIndivCommercialHistory } from "@/lib/indiv-sales-copy/commercial-history-server";
import {
  canRunCommercialIntelAgent,
  runCommercialIntelligenceAgent,
  commercialIntelToIndivHistory,
  formatCommercialIntelForPrompt,
  snapshotCommercialIntelligence,
  isFreshCommercialIntelOnMission,
  isValidCommercialIntelSnapshot,
  persistCommercialIntelOnMission,
  INDIV_SALES_AGENT_PROMPT_VERSION,
} from "@/lib/commercial-intelligence-agent";
import {
  resolveSalesWritingAccess,
  buildSalesWritingContext,
  buildCompactSalesWritingContext,
  runSalesWritingAgent,
  runSalesWritingMultiDraft,
  regenerateOneRecipientDraft,
  buildMultiSystemPrompt,
  buildSalesWritingDebugPayload,
  previewSingleSystemPrompt,
  assessWritingContextCompleteness,
  selectLibraryExamples,
  resolveRecipientTutoiement,
  resolveSwaTemplateVars,
  resolveWritingPromptProfile,
  shouldUseCompactSalesWritingContext,
  getSalesWritingReasoningEffort,
  describeSalesWritingReference,
  SALES_WRITING_PROMPT_VERSION,
  type RecipientDraftResult,
  type SalesWritingPromptProfile,
} from "@/lib/sales-writing-agent";
import {
  coerceSalesWritingBodyHtml,
  deriveBodyTextFromFinalHtml,
} from "@/lib/sales-writing-agent/body-html";
import {
  isJoeyPortfolioEmail,
  ownerFirstnameFromEmail,
} from "@/lib/marque-portfolio";

export const maxDuration = 300;

const ALLOWED_ROLES = ["CASTING_MANAGER", "HEAD_OF_SALES", "BUSINESS_DEVELOPER", "ADMIN"] as const;

function isAllowed(role: string | undefined): boolean {
  return role !== undefined && (ALLOWED_ROLES as readonly string[]).includes(role);
}

/** Retire liens / phrases talentbook d'un body HTML (filet projets-outreach). */
function stripTalentbookFromHtml(html: string): string {
  let out = html;
  // Liens <a href="...talentbook...">...</a>
  out = out.replace(
    /<a\b[^>]*href=["'][^"']*talentbook[^"']*["'][^>]*>[\s\S]*?<\/a>/gi,
    ""
  );
  // URL nue
  out = out.replace(/https?:\/\/[^\s<"']*talentbook[^\s<"']*/gi, "");
  // Phrases courantes autour du book / roster
  out = out.replace(
    /[^.<\n]*(?:talent\s*book|talentbook|book\s+de\s+talents|roster\s+complet|catalogue\s+(?:de\s+)?talents|découvrir\s+nos\s+autres\s+talents|voir\s+nos\s+autres\s+profils)[^.>\n]*[.!]?\s*/gi,
    ""
  );
  // Nettoyage espaces / br orphelins
  out = out.replace(/(?:<br\s*\/?>\s*){3,}/gi, "<br><br>");
  out = out.replace(/\n{3,}/g, "\n\n");
  return out.trim();
}

/**
 * Filet anti double salut (« Bonjour… / J'espère… » répété deux fois en tête).
 * Garde la première occurrence, retire les doublons immédiats.
 */
function stripDuplicateGreeting(htmlOrText: string): string {
  let out = htmlOrText;
  // Texte / markdown : bloc salut répété à la suite
  out = out.replace(
    /((?:Bonjour|Hi|Hello)[^\n<]*[\s\S]*?(?:J'espère que (?:vous allez|tu vas) bien\s*\?|I hope you are doing well\s*\?))\s*\1/gi,
    "$1"
  );
  // HTML : <p>Bonjour…</p><p>J'espère…</p> répété
  out = out.replace(
    /((?:<p[^>]*>\s*)?(?:Bonjour|Hi|Hello)[\s\S]*?(?:J'espère que (?:vous allez|tu vas) bien\s*\?|I hope you are doing well\s*\?)(?:\s*<\/p>)?)\s*\1/gi,
    "$1"
  );
  return out;
}

/** Retire le jeton / ligne {{ owner.firstname }} souvent collé après Cordialement. */
function stripOwnerFirstnameToken(htmlOrText: string): string {
  let out = htmlOrText;
  out = out.replace(/\{\{\s*owner\.firstname\s*\}\}/gi, "");
  // Ligne HTML dédiée au token (éventuellement déjà vidé)
  out = out.replace(/<p[^>]*>\s*<\/p>\s*(?=(?:<\/?(?:div|body|html)|$))/gi, "");
  // Nettoyage espaces / sauts superflus après Cordialement / Best regards
  out = out.replace(
    /((?:Cordialement|Best regards)\s*,?)\s*(?:<br\s*\/?>|\n)+\s*(?:<p[^>]*>\s*<\/p>\s*)*/gi,
    "$1\n"
  );
  return out;
}

export interface TalentPayload {
  name: string;
  niche: string;
  followers: number;
  igFollowers?: number;
  ttFollowers?: number;
  engagementRate?: number;
  instagram: string | null;
  /** Id CRM — permet d'enrichir avec les perfs mensuelles côté serveur */
  talentId?: string;
  igMoyenneVuesReels?: number | null;
  igMeilleurReelVues?: number | null;
  ttMoyenneVues?: number | null;
  ttMeilleurTiktokVues?: number | null;
  /** Peak vues stories (TalentStats.storyViews30d / 7d) */
  storyViewsMax?: number | null;
  /** Notes TM du dernier mois de perfs (observations profil / momentum) */
  perfNotes?: string | null;
  /** Notes internes fiche profil talent */
  notesInternes?: string | null;
  /** Évolution abonnés / engagement CRM (%) */
  igFollowersEvol?: number | null;
  ttFollowersEvol?: number | null;
  igEngagementEvol?: number | null;
  ttEngagementEvol?: number | null;
  igMoyenneLikes?: number | null;
  ttMoyenneLikes?: number | null;
  storyViews30d?: number | null;
  storyViews7d?: number | null;
  storyLinkClicks30d?: number | null;
  moyenneVuesStory?: number | null;
  moyenneVuesSnap?: number | null;
}

export interface GenerateEmailBody {
  language?: "fr" | "en";
  /**
   * Marché ciblé. Sur "BENELUX", l'IA doit préciser que Glow Up Agence est une
   * agence française qui développe le Benelux avec des créateurs benelux.
   * "BOTH" = contact FR+BE (talents des deux marchés) → framing France, pas BE-only.
   */
  market?: "FR" | "BENELUX" | "BOTH";
  /** Pays de référence pour la dispo des nouveautés ("BE" = marque Unique BE). */
  availabilityFocus?: "FR" | "BE";
  brandName: string;
  brandResearch: {
    recentCampaigns: string;
    newProducts: string;
    availabilityFrEu?: string;
    brandPositioning: string;
    influenceStrategy: string;
  };
  talents: TalentPayload[];
  /**
   * Analyse créateur (pipeline indiv) : qui est le talent + pourquoi le fit.
   * Absent hors pipeline → comportement casting inchangé.
   */
  talentResearch?: Array<{
    talentId?: string;
    name: string;
    whoTheyAre: string;
    whatTheyDo?: string;
    profileAnalysis?: string;
    contentThemes: string;
    whyRelevant: string;
    proofPoints: string;
    sourcesUsed?: string;
    /** Angle casting IA (roster-fit) — fil conducteur du pitch si fourni. */
    suggestedAngle?: string;
    /** WhyFit casting IA (roster-fit). */
    castingWhyFit?: string;
  }> | null;
  /**
   * Quand fourni, l'IA utilise directement ces valeurs à la place des jetons
   * HubSpot {{ contact.firstname }} / {{ contact.company }}. Utile pour les
   * envois Gmail directs (inbound, demandes-entrantes) où les jetons HubSpot
   * ne sont pas remplacés.
   */
  recipient?: {
    firstName?: string;
    brandName?: string;
  };
  /**
   * Brief projet outreach (parcours /projets-outreach). Absent sur Outreach Clients
   * → le prompt casting générique reste inchangé.
   */
  projectBrief?: {
    projectTitle?: string | null;
    projectDescription?: string | null;
    creatorName?: string | null;
    targetBrand?: string | null;
    strategyReason?: string | null;
    recommendedAngle?: string | null;
    objective?: string | null;
    deliverables?: string | null;
    angles?: string | null;
    timeline?: string | null;
    budgetRange?: string | null;
    dos?: string | null;
    donts?: string | null;
    draftContext?: string | null;
    presentationExcerpt?: string | null;
  } | null;
  /**
   * Emails destinataires cochés — pour chercher un vrai échange Leyna (réponse client).
   */
  recipientEmails?: string[];
  /** Expéditeur Gmail (joey@… → cold gold ; leyna@… → histo + gold). */
  fromEmail?: string | null;
  /**
   * Pipeline indiv : IDs pour résoudre le commercial portefeuille côté serveur
   * (source de vérité — pas l’IA, pas un fromEmail client seul).
   */
  contactMissionId?: string | null;
  marqueId?: string | null;
  /** Statut cycle outreach (TO_CONTACT, etc.). */
  outreachStatus?: string | null;
  /** Joey : ne pas scanner la boîte Leyna. */
  skipLeynaScan?: boolean;
  /** Agence destinataire si distincte de la marque pitchée (ex. Nice Work vs Kiko). */
  agencyName?: string | null;
  /** Brief pré-rédaction partagé (composer + batch). */
  draftPrepBrief?: DraftPrepBrief | null;
  /** Cache Leyna client — réutilisé s’il est frais ; sinon re-scan. */
  leynaExchangeCache?: {
    hasExchange?: boolean;
    hasSentNoReplyOnly?: boolean;
    tone?: "tu" | "vous" | null;
    bannerLabel?: string | null;
    alerts?: string[];
    promptBlockFr?: string;
    promptBlockEn?: string;
    fetchedAt?: string | null;
    scanStatus?: "ok" | "empty" | "failed";
    contacts?: Array<{
      email: string;
      subject?: string | null;
      tone?: "tu" | "vous" | null;
      notes?: string;
      alerts?: string[];
      lastExchangeAt?: string | null;
      clientSnippet?: string | null;
      status?: "exchange" | "sent_no_reply";
      messageCount?: number;
    }>;
  } | null;
  forceLeynaRefresh?: boolean;
  /**
   * Si true : un scan Leyna en échec (sans historique) bloque la rédaction (503).
   * Par défaut false — on rédige sans contexte Leyna plutôt que d’inventer
   * (Demandes entrantes / Inbound). Les flux casting & outreach passent true.
   */
  requireLeynaScan?: boolean;
  /** Stage pipeline (IN_NEGOTIATION → revue, pas de prospection auto). */
  missionStage?: string | null;
  missionReplied?: boolean;
  /**
   * Composer : l’humain a lu la synthèse « revue négo » et autorise quand même
   * la rédaction (pas de prospection auto batch — uniquement parcours manuel).
   */
  negotiationReviewAcknowledged?: boolean;
  /** Admin : force Sales Writing Agent même si flag global off. */
  adminTest?: boolean;
  /**
   * Admin : compare Grok vs Sales Writing Agent sur le même contexte factuel.
   * N’écrase pas le brouillon actif / ne change pas le statut mission.
   */
  compareWritingProviders?: boolean;
  /** Régénération individuelle d’un destinataire (moteur single, inchangé). */
  regenerateRecipientEmail?: string | null;
  /** Brouillons existants à fusionner lors d’une regen individuelle. */
  existingRecipientDrafts?: Array<{
    email: string;
    name?: string | null;
    subject?: string;
    bodyHtml?: string;
    bodyText?: string;
    decision?: string;
    angleUsed?: string;
    language?: string;
    commercialOpportunityChosen?: string;
    commercialOpportunityReason?: string;
    commercialOpportunityFacts?: string[];
    blockedReason?: string | null;
    noAngleReason?: string | null;
    needsManualReview?: boolean;
    canSendCandidate?: boolean;
    qc?: { passed?: boolean; blocking?: string[]; warnings?: string[] };
  }> | null;
  /** Contacts destinataires (noms) pour personnalisation multi-draft. */
  recipientContacts?: Array<{
    email: string;
    firstname?: string | null;
    lastname?: string | null;
    name?: string | null;
  }> | null;
  /**
   * Profil prompt pour comparaison mesurable :
   * baseline | no_contradiction | no_contradiction_with_examples
   */
  writingPromptProfile?: SalesWritingPromptProfile | null;
  /** Simulation : n’écrase pas brouillon / statut mission (ex. FOREO SENT). */
  simulationOnly?: boolean;
  /**
   * Condensation multi-projets : N briefs (Alice + Bob…) pour UN mail à UNE marque.
   * Prioritaire sur projectBrief si length >= 2.
   */
  projectBriefs?: Array<{
    projectTitle?: string | null;
    projectDescription?: string | null;
    creatorName?: string | null;
    targetBrand?: string | null;
    strategyReason?: string | null;
    recommendedAngle?: string | null;
    objective?: string | null;
    deliverables?: string | null;
    angles?: string | null;
    timeline?: string | null;
    budgetRange?: string | null;
    dos?: string | null;
    donts?: string | null;
    draftContext?: string | null;
    presentationExcerpt?: string | null;
  }> | null;
  /**
   * true = un seul projet commun (MULTI) avec N talents.
   * false/absent = condensation cross-projets (N projets distincts).
   */
  sharedProject?: boolean;
  /**
   * true = le PDF de présentation projet partira en pièce jointe à l’envoi.
   * Le mail DOIT le mentionner (« Vous trouverez en PJ la présentation… »).
   */
  presentationPdfAttached?: boolean;
}

function normalizeForIncludes(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function tryParseEmailJson(raw: string): { subject: string; body: string } {
  const trimmed = raw.trim();
  const jsonSlice =
    trimmed.includes("{") && trimmed.includes("}")
      ? trimmed.slice(trimmed.indexOf("{"), trimmed.lastIndexOf("}") + 1)
      : trimmed;
  const candidates = [
    trimmed,
    jsonSlice,
    trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""),
  ];
  for (const c of candidates) {
    try {
      const parsed = JSON.parse(c) as unknown;
      if (
        parsed &&
        typeof parsed === "object" &&
        "subject" in parsed &&
        "body" in parsed
      ) {
        const o = parsed as Record<string, unknown>;
        return {
          subject: String(o.subject ?? ""),
          body: String(o.body ?? ""),
        };
      }
    } catch {
      /* try next */
    }
  }
  throw new Error("parse");
}

export async function POST(request: NextRequest) {
  try {
    const internal = isInternalJobAuth(request);
    let requestUserRole: string | null = null;
    if (!internal) {
      const session = await getAppSession(request);
      if (!session?.user) {
        return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
      }
      if (!isAllowed(session.user.role)) {
        return NextResponse.json(
          { error: "Accès réservé aux rôles Casting ou Administrateur." },
          { status: 403 }
        );
      }
      requestUserRole = String(session.user.role || "") || null;
    } else {
      requestUserRole = "ADMIN";
    }

    if (!process.env.XAI_API_KEY?.trim()) {
      return NextResponse.json(
        { error: "Clé XAI_API_KEY non configurée sur le serveur." },
        { status: 500 }
      );
    }

    const body = (await request.json().catch(() => null)) as
      | Partial<GenerateEmailBody>
      | null;
    if (!body?.brandName?.trim() || !body.brandResearch || !Array.isArray(body.talents)) {
      return NextResponse.json(
        { error: "Requête invalide : brandName, brandResearch et talents requis." },
        { status: 400 }
      );
    }

    const brandName = body.brandName.trim();
    const language: "fr" | "en" = body.language === "en" ? "en" : "fr";
    const isBenelux = body.market === "BENELUX";
    const talentbookUrl = isBenelux
      ? "https://app.glowupagence.fr/talentbook/be"
      : "https://app.glowupagence.fr/talentbook";

    // Enrichir avec perfs mensuelles (Reels/TikTok) + peak stories (TalentStats).
    const talentIds = Array.from(
      new Set(
        body.talents
          .map((t) => (typeof t.talentId === "string" ? t.talentId.trim() : ""))
          .filter((id) => id.length > 0)
      )
    );
    type CrmSnap = {
      igMoyenneVuesReels: number | null;
      igMoyenneLikes: number | null;
      igMeilleurReelVues: number | null;
      ttMoyenneVues: number | null;
      ttMoyenneLikes: number | null;
      ttMeilleurTiktokVues: number | null;
      notes: string | null;
      notesInternes: string | null;
      storyViews30d: number | null;
      storyViews7d: number | null;
      storyViewsMax: number | null;
      storyLinkClicks30d: number | null;
      moyenneVuesStory: number | null;
      moyenneVuesSnap: number | null;
      igFollowersEvol: number | null;
      ttFollowersEvol: number | null;
      igEngagementEvol: number | null;
      ttEngagementEvol: number | null;
    };
    const crmSnapByTalentId = new Map<string, CrmSnap>();
    if (talentIds.length > 0) {
      try {
        const [rows, talentRows] = await Promise.all([
          prisma.talentPerformanceMensuelle.findMany({
            where: { talentId: { in: talentIds } },
            orderBy: [{ annee: "desc" }, { mois: "desc" }],
            select: {
              talentId: true,
              igMoyenneVuesReels: true,
              igMoyenneLikes: true,
              igMeilleurReelVues: true,
              ttMoyenneVues: true,
              ttMoyenneLikes: true,
              ttMeilleurTiktokVues: true,
              notes: true,
            },
          }),
          prisma.talent.findMany({
            where: { id: { in: talentIds } },
            select: {
              id: true,
              moyenneVuesStory: true,
              moyenneVuesSnap: true,
              notesInternes: true,
              stats: {
                select: {
                  storyViews30d: true,
                  storyViews7d: true,
                  storyLinkClicks30d: true,
                  igFollowersEvol: true,
                  ttFollowersEvol: true,
                  igEngagementEvol: true,
                  ttEngagementEvol: true,
                },
              },
            },
          }),
        ]);
        const latestPerf = new Map<string, (typeof rows)[number]>();
        for (const row of rows) {
          if (!latestPerf.has(row.talentId)) latestPerf.set(row.talentId, row);
        }
        for (const talent of talentRows) {
          const perf = latestPerf.get(talent.id);
          const s = talent.stats;
          const peak = Math.max(s?.storyViews30d ?? 0, s?.storyViews7d ?? 0);
          crmSnapByTalentId.set(talent.id, {
            igMoyenneVuesReels: perf?.igMoyenneVuesReels ?? null,
            igMoyenneLikes: perf?.igMoyenneLikes ?? null,
            igMeilleurReelVues: perf?.igMeilleurReelVues ?? null,
            ttMoyenneVues: perf?.ttMoyenneVues ?? null,
            ttMoyenneLikes: perf?.ttMoyenneLikes ?? null,
            ttMeilleurTiktokVues: perf?.ttMeilleurTiktokVues ?? null,
            notes: perf?.notes ?? null,
            notesInternes: talent.notesInternes?.trim() || null,
            storyViews30d: s?.storyViews30d ?? null,
            storyViews7d: s?.storyViews7d ?? null,
            storyViewsMax: peak > 0 ? peak : null,
            storyLinkClicks30d: s?.storyLinkClicks30d ?? null,
            moyenneVuesStory: talent.moyenneVuesStory ?? null,
            moyenneVuesSnap: talent.moyenneVuesSnap ?? null,
            igFollowersEvol:
              s?.igFollowersEvol != null ? Number(s.igFollowersEvol) : null,
            ttFollowersEvol:
              s?.ttFollowersEvol != null ? Number(s.ttFollowersEvol) : null,
            igEngagementEvol:
              s?.igEngagementEvol != null ? Number(s.igEngagementEvol) : null,
            ttEngagementEvol:
              s?.ttEngagementEvol != null ? Number(s.ttEngagementEvol) : null,
          });
        }
      } catch (err) {
        console.error("Enrichissement perfs / stories (generate-email):", err);
      }
    }

    const enrichedTalents: TalentPayload[] = body.talents.map((t) => {
      const snap =
        typeof t.talentId === "string" ? crmSnapByTalentId.get(t.talentId) : undefined;
      return {
        ...t,
        igMoyenneVuesReels: snap?.igMoyenneVuesReels ?? t.igMoyenneVuesReels ?? null,
        igMoyenneLikes: snap?.igMoyenneLikes ?? t.igMoyenneLikes ?? null,
        igMeilleurReelVues: snap?.igMeilleurReelVues ?? t.igMeilleurReelVues ?? null,
        ttMoyenneVues: snap?.ttMoyenneVues ?? t.ttMoyenneVues ?? null,
        ttMoyenneLikes: snap?.ttMoyenneLikes ?? t.ttMoyenneLikes ?? null,
        ttMeilleurTiktokVues: snap?.ttMeilleurTiktokVues ?? t.ttMeilleurTiktokVues ?? null,
        storyViewsMax: snap?.storyViewsMax ?? t.storyViewsMax ?? null,
        storyViews30d: snap?.storyViews30d ?? t.storyViews30d ?? null,
        storyViews7d: snap?.storyViews7d ?? t.storyViews7d ?? null,
        storyLinkClicks30d: snap?.storyLinkClicks30d ?? t.storyLinkClicks30d ?? null,
        moyenneVuesStory: snap?.moyenneVuesStory ?? t.moyenneVuesStory ?? null,
        moyenneVuesSnap: snap?.moyenneVuesSnap ?? t.moyenneVuesSnap ?? null,
        perfNotes: snap?.notes?.trim() || t.perfNotes || null,
        notesInternes: snap?.notesInternes || t.notesInternes || null,
        igFollowersEvol: snap?.igFollowersEvol ?? t.igFollowersEvol ?? null,
        ttFollowersEvol: snap?.ttFollowersEvol ?? t.ttFollowersEvol ?? null,
        igEngagementEvol: snap?.igEngagementEvol ?? t.igEngagementEvol ?? null,
        ttEngagementEvol: snap?.ttEngagementEvol ?? t.ttEngagementEvol ?? null,
      };
    });
    // Remplacer la liste pour le reste du handler (prompt + filets).
    body.talents = enrichedTalents;

    const { newProducts, brandPositioning, influenceStrategy } = body.brandResearch;
    const availabilityFrEu =
      typeof body.brandResearch.availabilityFrEu === "string"
        ? body.brandResearch.availabilityFrEu.trim()
        : "";
    const availabilityBe = body.availabilityFocus === "BE";
    const availabilityLabelEn = availabilityBe
      ? "Belgium first, then Europe"
      : "France first, then Europe";
    const availabilityLabelFr = availabilityBe
      ? "Belgique d'abord, sinon Europe"
      : "France d'abord, sinon Europe";
    const availabilityRuleEn = availabilityBe
      ? "MARKET AVAILABILITY (mandatory): This brand is prospected for the Belgian market only. Prefer a launch available in Belgium; if not Belgium, prefer Europe. NEVER write as if a US-only (or outside Europe) launch is already out locally, and never imply a France-only (or other European country) launch is available in Belgium. If the product is not confirmed in Belgium, either skip it for the hook or acknowledge it carefully (e.g. launched in France / not yet in Belgium) — never imply Belgian shoppers can already buy it."
      : "MARKET AVAILABILITY (mandatory): Prefer a launch available in France; if not France, prefer Europe. NEVER write as if a US-only (or outside Europe) launch is already out locally. If the product is US-only / not yet in Europe, either skip it for the hook or acknowledge it carefully (e.g. US launch / not yet in Europe) — never imply French/European shoppers can already buy it.";
    const availabilityRuleFr = availabilityBe
      ? "DISPONIBILITÉ MARCHÉ (obligatoire) : Cette marque est prospectée uniquement sur le marché belge. Priorise une nouveauté disponible en Belgique ; sinon en Europe. N'écris JAMAIS comme si un lancement US-only (ou hors Europe) était déjà sorti localement, ni comme si un lancement France-only (ou d'un autre pays européen) était disponible en Belgique. Si le produit n'est pas confirmé en Belgique, soit tu ne l'utilises pas en accroche, soit tu le formules prudemment (ex. sorti en France / pas encore en Belgique) — jamais laisser croire qu'on peut déjà l'acheter en Belgique."
      : "DISPONIBILITÉ MARCHÉ (obligatoire) : Priorise une nouveauté disponible en France ; sinon en Europe. N'écris JAMAIS comme si un lancement US-only (ou hors Europe) était déjà sorti localement. Si le produit est US-only / pas encore en Europe, soit tu ne l'utilises pas en accroche, soit tu le formules prudemment (ex. sortie US / pas encore en Europe) — jamais laisser croire qu'on peut déjà l'acheter en France/Europe.";

    const rawProject = body.projectBrief;
    const rawProjects = Array.isArray(body.projectBriefs) ? body.projectBriefs : [];
    const condensationBriefs = rawProjects.filter(
      (p) =>
        p &&
        (String(p.strategyReason || "").trim() ||
          String(p.objective || "").trim() ||
          String(p.projectTitle || "").trim() ||
          String(p.deliverables || "").trim() ||
          String(p.creatorName || "").trim() ||
          String(p.draftContext || "").trim() ||
          String(p.presentationExcerpt || "").trim())
    );
    const hasProjectBrief = Boolean(
      rawProject &&
        (String(rawProject.strategyReason || "").trim() ||
          String(rawProject.recommendedAngle || "").trim() ||
          String(rawProject.objective || "").trim() ||
          String(rawProject.projectTitle || "").trim() ||
          String(rawProject.deliverables || "").trim() ||
          String(rawProject.creatorName || "").trim() ||
          String(rawProject.projectDescription || "").trim() ||
          String(rawProject.draftContext || "").trim() ||
          String(rawProject.presentationExcerpt || "").trim())
    );
    const projectBrief = hasProjectBrief && rawProject ? rawProject : null;
    const isCondensation = condensationBriefs.length >= 2;
    const isSharedMulti =
      isCondensation && Boolean((body as GenerateEmailBody).sharedProject);
    /** Mail projets-outreach (solo ou condensation) : jamais talentbook / roster casting. */
    const isProjectMail = Boolean(projectBrief) || isCondensation;
    /** Pipeline prospection individuelle : pitcher UN talent (angle strategy), pas un brief campagne. */
    const presentationPdfAttached =
      body.presentationPdfAttached === true ||
      Boolean(String(projectBrief?.presentationExcerpt || "").trim()) ||
      condensationBriefs.some((p) =>
        Boolean(String(p.presentationExcerpt || "").trim())
      );
    const isTalentProspecting =
      Boolean(projectBrief) &&
      !isCondensation &&
      isTalentIndividualProspectingBrief(projectBrief);
    const sharedTitle =
      String(condensationBriefs[0]?.projectTitle || "").trim() || "ce projet";
    const projectCountLabelFr =
      condensationBriefs.length === 2
        ? "deux projets"
        : condensationBriefs.length === 3
          ? "trois projets"
          : `${condensationBriefs.length} projets`;
    const talentCountLabelFr =
      condensationBriefs.length === 2
        ? "deux talents"
        : condensationBriefs.length === 3
          ? "trois talents"
          : `${condensationBriefs.length} talents`;

    function briefLine(label: string, value: unknown): string {
      let v = String(value || "").trim();
      if (!v) return "";
      // PDF / decks : neutralise les escapes qui cassent le JSON xAI.
      if (/pdf|présentation|presentation/i.test(label)) {
        v = sanitizePresentationExcerpt(v);
      }
      return v ? `- ${label} : ${v}` : "";
    }

    /** Objectif CRM type « Paid » ne doit jamais être recopié tel quel dans le mail. */
    function sanitizeObjectiveForPrompt(value: unknown): string {
      const raw = String(value || "").trim();
      if (!raw) return "";
      const lower = raw.toLowerCase();
      if (
        /^(paid|pay[ée]|rémun[ée]r[ée]|remunere|cash|sponsoris[ée])$/i.test(lower) ||
        lower === "collab paid" ||
        lower === "collaboration paid"
      ) {
        return "collaboration (ne pas écrire « paid » / « payé » dans le mail — parle d’une collaboration / d’un projet)";
      }
      return raw
        .replace(/\bpaid\b/gi, "collaboration")
        .replace(/\bpayée?\b/gi, "collaboration")
        .replace(/\brémunérée?\b/gi, "collaboration");
    }

    function formatOneBriefFr(p: (typeof condensationBriefs)[number], index: number): string {
      return [
        `PROJET ${index + 1} — ${String(p.creatorName || "").trim() || "Talent"}`,
        briefLine("Titre du projet", p.projectTitle),
        briefLine("Description", p.projectDescription),
        briefLine("Talent", p.creatorName),
        briefLine("Marque ciblée", p.targetBrand),
        briefLine("Raison strategy", p.strategyReason),
        briefLine("Angle recommandé", p.recommendedAngle),
        briefLine("Objectif", sanitizeObjectiveForPrompt(p.objective)),
        briefLine("Livrables", p.deliverables),
        briefLine("Angles", p.angles),
        briefLine("Timeline", p.timeline),
        briefLine("Budget", p.budgetRange),
        briefLine("Do's", p.dos),
        briefLine("Don'ts", p.donts),
        briefLine("Contexte ops (prioritaire)", p.draftContext),
        briefLine(
          `Extrait PDF (UNIQUEMENT ${String(p.creatorName || "").trim() || "ce talent"}${p.projectTitle ? ` / « ${String(p.projectTitle).trim()} »` : ""} — ne pas mélanger)`,
          p.presentationExcerpt
        ),
      ]
        .filter(Boolean)
        .join("\n");
    }

    function formatOneBriefEn(p: (typeof condensationBriefs)[number], index: number): string {
      return [
        `PROJECT ${index + 1} — ${String(p.creatorName || "").trim() || "Talent"}`,
        briefLine("Project title", p.projectTitle),
        briefLine("Description", p.projectDescription),
        briefLine("Talent", p.creatorName),
        briefLine("Target brand", p.targetBrand),
        briefLine("Strategy reason", p.strategyReason),
        briefLine("Recommended angle", p.recommendedAngle),
        briefLine("Objective", sanitizeObjectiveForPrompt(p.objective)),
        briefLine("Deliverables", p.deliverables),
        briefLine("Angles", p.angles),
        briefLine("Timeline", p.timeline),
        briefLine("Budget", p.budgetRange),
        briefLine("Do's", p.dos),
        briefLine("Don'ts", p.donts),
        briefLine("Ops context (priority)", p.draftContext),
        briefLine(
          `PDF excerpt (ONLY ${String(p.creatorName || "").trim() || "this talent"}${p.projectTitle ? ` / "${String(p.projectTitle).trim()}"` : ""} — do not mix)`,
          p.presentationExcerpt
        ),
      ]
        .filter(Boolean)
        .join("\n");
    }

    const condensationBlockFr = isCondensation
      ? isSharedMulti
        ? `
BRIEF PROJET COMMUN MULTI-TALENTS (OBLIGATOIRE) :
Tu rédiges UN SEUL mail à UNE marque pour UN projet partagé : « ${sharedTitle} ».
Ce n'est PAS un roster casting, ni ${projectCountLabelFr} distincts : c'est UNE opportunité avec ${talentCountLabelFr}.

${condensationBriefs.map((p, i) => formatOneBriefFr(p, i)).join("\n\n")}

Règles projet commun :
- Après l'accroche marque, enchaîne avec une transition du type : « Nous avons actuellement un projet (${sharedTitle}) pour lequel ${talentCountLabelFr} pourraient coller » (reformule naturellement).
- Puis présente CHAQUE talent séparément (section nette) : qui, pourquoi le fit avec ce projet / la marque — 3 à 5 phrases max par talent.
- Reste concret et sobre : explique bien, SANS en faire trop.
- Termine OBLIGATOIREMENT par une CTA question (1 phrase), juste avant Cordialement — ex. « Le projet serait-il intéressant pour vous ? » / « Seriez-vous partants pour en échanger ? » (varie, ne recopie pas toujours la même).
- Cite TOUS les talents fournis.
- Une seule marque destinataire.

INTERDITS :
- Ne pas présenter ça comme des projets séparés / indépendants.
- Pas de transition roster casting générique.
- Destinataire = ${brandName} uniquement — jamais une autre marque / concurrent comme partenaire du projet.
- Salut (Bonjour + J'espère…) une seule fois ; clôture Cordialement, (sans prénom / sans variable owner).
- INTERDIT absolu : talentbook, roster, catalogue, book de talents, lien app.glowupagence.fr/talentbook.
- INTERDIT absolu : « paid », « payé », « rémunéré », « collaboration paid ». Parle d’une collaboration / d’un projet.
- ${IDENTITY_LABEL_BAN_FR}
- INTERDIT ABSOLU : prix / tarifs / budgets.
- INTERDIT ABSOLU : citer une autre marque / concurrent / collab passée du talent. Seule marque = ${brandName}.
`
        : `
BRIEF CONDENSATION MULTI-PROJETS (OBLIGATOIRE) :
Tu rédiges UN SEUL mail à UNE marque, qui présente CLAIREMENT ${projectCountLabelFr} distincts (chacun avec son talent).
Ce n'est PAS un roster casting générique : chaque projet a son brief ci-dessous — tu dois les utiliser TOUS.
ANTI-MÉLANGE PDF : chaque extrait PDF appartient STRICTEMENT à son PROJET N / talent. N'emprunte jamais le deck d'un projet pour en pitcher un autre.

${condensationBriefs.map((p, i) => formatOneBriefFr(p, i)).join("\n\n")}

Règles condensation (structure attendue) :
- Après l'accroche marque, enchaîne avec une transition claire du type : « Nous avons actuellement ${projectCountLabelFr} pour lesquels nos talents pourraient coller » (reformule naturellement, même idée).
- Puis explique CHAQUE projet séparément (section nette par talent/projet) : qui est le talent (lien Instagram), en quoi le projet colle à la marque, livrables / angle utiles — 3 à 5 phrases max par projet.
- Reste concret et sobre : explique bien, SANS en faire trop (pas de catalogue, pas d'empilement d'arguments, pas de média kits d'agence).
- Termine OBLIGATOIREMENT par une CTA question (1 phrase), juste avant Cordialement — ex. « Un de ces projets serait-il intéressant pour vous ? » / « Seriez-vous partants pour en discuter ? » (varie).
- Les talents listés dans "Talents disponibles" correspondent à ces projets — cite-les tous.
- Une seule marque destinataire : ne propose pas d'autres marques.

INTERDITS :
- Ne pas écrire un mail mono-talent qui ignore les autres projets.
- Ne pas fusionner les briefs en un pitch flou sans distinguer qui est qui.
- Pas de transition « plusieurs créateurs du roster » / sélection casting hors des projets listés.
- Destinataire = ${brandName} uniquement — jamais une autre marque / concurrent comme partenaire du projet.
- Salut (Bonjour + J'espère…) une seule fois ; clôture Cordialement, (sans prénom / sans variable owner).
- INTERDIT absolu : talentbook, roster, catalogue, book de talents, lien app.glowupagence.fr/talentbook, « découvrir nos autres talents ».
- INTERDIT absolu : les mots « paid », « payé », « rémunéré », « collaboration paid », « collab paid ». Parle d’une collaboration / d’un projet, sans qualifier le modèle économique.
- ${IDENTITY_LABEL_BAN_FR}
- INTERDIT ABSOLU : prix / tarifs / budgets.
- INTERDIT ABSOLU : citer une autre marque / concurrent / collab passée du talent. Seule marque = ${brandName}.
`
      : "";

    const condensationBlockEn = isCondensation
      ? isSharedMulti
        ? `
SHARED MULTI-TALENT PROJECT BRIEF (MANDATORY) :
You write ONE email to ONE brand for ONE shared project: "${sharedTitle}".
This is NOT a casting roster, and NOT ${condensationBriefs.length} separate projects: it is ONE opportunity with ${condensationBriefs.length} talents.

${condensationBriefs.map((p, i) => formatOneBriefEn(p, i)).join("\n\n")}

Shared project rules:
- After the brand hook, transition like: "We currently have a project (${sharedTitle}) where ${condensationBriefs.length} of our talents could be a strong fit" (rephrase naturally).
- Then present EACH talent separately (clear section): who, why they fit this project / brand — 3 to 5 sentences max per talent.
- Be concrete and measured — no overdoing it.
- End MANDATORILY with a one-sentence question CTA right before Best regards — e.g. "Would this project be of interest to you?" / "Would you be open to a quick chat?" (vary wording).
- Mention ALL provided talents.
- One recipient brand only.

PROHIBITIONS:
- Do not frame this as separate independent projects.
- No generic casting roster transition.
- Recipient = ${brandName} only — never another brand / competitor as the project partner.
- Greeting (Hi + I hope…) once only; close with Best regards, (no first name / no owner variable).
- Absolute ban: talentbook / roster / catalog links.
- Absolute ban: "paid", "paid collab". Speak of a collaboration / project.
- ${IDENTITY_LABEL_BAN_EN}
`
        : `
MULTI-PROJECT CONDENSATION BRIEF (MANDATORY) :
You write ONE email to ONE brand that CLEARLY presents ${condensationBriefs.length} distinct projects (each with its talent).
This is NOT a generic casting roster: each project has its brief below — you MUST use ALL of them.
PDF ANTI-MIX: each PDF excerpt belongs STRICTLY to its PROJECT N / talent. Never borrow one project's deck to pitch another.

${condensationBriefs.map((p, i) => formatOneBriefEn(p, i)).join("\n\n")}

Condensation rules (expected structure):
- After the brand hook, transition with something like: "We currently have ${condensationBriefs.length} projects where our talents could be a strong fit" (rephrase naturally, same idea).
- Then explain EACH project separately (clear section per talent/project): who the talent is (Instagram link), why the project fits the brand, useful deliverables/angle — 3 to 5 sentences max per project.
- Be concrete and measured: explain well WITHOUT overdoing it (no catalog, no stacked arguments, no agency media-kit dump).
- End MANDATORILY with a one-sentence question CTA right before Best regards — e.g. "Would one of these projects be of interest?" / "Would you be open to discussing?" (vary wording).
- Talents in "Available talents" map to these projects — mention them all.
- One recipient brand only.

PROHIBITIONS:
- Do not write a single-talent email that ignores the other projects.
- Do not blur briefs into one vague pitch without saying who is who.
- No generic "several creators from our roster" / casting selection outside the listed projects.
- Recipient = ${brandName} only — never another brand / competitor as the project partner.
- Greeting (Hi + I hope…) once only; close with Best regards, (no first name / no owner variable).
- Absolute ban: talentbook, roster, catalog, talent book link, app.glowupagence.fr/talentbook, "discover our other talents".
- Absolute ban: the words "paid", "paid collab", "paid collaboration". Speak of a collaboration / project without naming the commercial model.
- ${IDENTITY_LABEL_BAN_EN}
`
      : "";

    const hasStrategyAngle = Boolean(
      projectBrief &&
        (String(projectBrief.recommendedAngle || "").trim() ||
          String(projectBrief.strategyReason || "").trim())
    );
    const projectBriefBlockFr = !isCondensation && projectBrief
      ? isTalentProspecting
        ? `
PROSPECTION TALENT INDIVIDUELLE (OBLIGATOIRE — priorité absolue sur le pitch générique casting) :
Ce mail n'est PAS un outreach casting multi-talents, ni un brief campagne (livrables / timeline). Tu pitches UN talent précis à la marque destinataire.
${[
  briefLine("Talent", projectBrief.creatorName),
  briefLine("Marque ciblée", projectBrief.targetBrand),
  briefLine("Raison strategy", projectBrief.strategyReason),
  briefLine("Angle recommandé", projectBrief.recommendedAngle),
  briefLine("Objectif", sanitizeObjectiveForPrompt(projectBrief.objective)),
  briefLine("Do's", projectBrief.dos),
  briefLine("Don'ts", projectBrief.donts),
  briefLine("Contexte ops (prioritaire)", projectBrief.draftContext),
]
  .filter(Boolean)
  .join("\n")}

Règles prospection talent :
- Le mail doit vendre CE talent (fit / collab / opportunité) à « ${brandName} » UNIQUEMENT, pas un roster.
- MARQUE UNIQUE : tu écris à ${brandName}. N'écris JAMAIS qu'on pitch ce talent à une autre marque / concurrent.
- CONTEXTE OPS : s'il est fourni, le mail DOIT s'y adapter (sujet + corps). Ex. « demander le calendrier de l'avent » → le pitch / CTA porte explicitement sur ce sujet. Ce contexte prime sur un pitch générique.
- Si un Angle recommandé ou une Raison strategy est fourni : construis le pitch AUTOUR de cet angle (c'est le fil conducteur), en intégrant le contexte ops s'il est présent. S'il est absent, déduis un angle concret depuis la recherche créateur × recherche marque.
- Respecte strictement les Don'ts ; mets en avant les Do's si utiles.
- Si une RECHERCHE CRÉATEUR est fournie, le fit DOIT en venir (qui c'est / ce qu'il fait / whyRelevant) croisé avec l'angle / la marque / le contexte ops.
- Tu peux citer 1 élément concret issu de la recherche marque si ça renforce le fit talent × marque.
- LONGUEUR : mail scannable, aéré. Accroche courte ; pitch talent avec preuves utiles ; CTA 1 phrase.
- AUCUNE mention du talentbook / roster / catalogue / book de talents.

INTERDITS PROSPECTION TALENT (absolus) :
- Ne JAMAIS écrire « plusieurs créateurs / plusieurs talents à vous proposer / une sélection de profils ».
- Parle au SINGULIER de cette créatrice / ce créateur et de SON fit avec ${brandName}.
- INTERDIT : talentbook, book de talents, roster, catalogue talents, lien https://app.glowupagence.fr/talentbook.
- INTERDIT : « paid », « collaboration paid », « collab paid », « payé », « rémunéré » — écris « collaboration » / « opportunité ».
- INTERDIT : répéter le salut — une seule fois en tête.
- INTERDIT : clôturer par « Belle journée, » — utiliser exactement la clôture indiquée plus bas (Cordialement, sans prénom).
- ${IDENTITY_LABEL_BAN_FR}
- INTERDIT ABSOLU : prix / tarifs / budgets / « X € ».
- INTERDIT ABSOLU : citer une autre marque / concurrent / collab passée du talent (ex. Biotherm, Sephora). Seule marque = ${brandName}.
`
        : `
BRIEF PROJET (OBLIGATOIRE — priorité absolue sur le pitch générique casting) :
Ce mail n'est PAS un outreach casting générique multi-talents. Tu pitches UN projet précis autour du/des talent(s) fourni(s).
${[
  briefLine("Titre du projet", projectBrief.projectTitle),
  briefLine("Description", projectBrief.projectDescription),
  briefLine("Talent", projectBrief.creatorName),
  briefLine("Marque ciblée", projectBrief.targetBrand),
  briefLine("Raison strategy", projectBrief.strategyReason),
  briefLine("Angle recommandé", projectBrief.recommendedAngle),
  briefLine("Objectif", sanitizeObjectiveForPrompt(projectBrief.objective)),
  briefLine("Livrables", projectBrief.deliverables),
  briefLine("Angles", projectBrief.angles),
  briefLine("Timeline", projectBrief.timeline),
  briefLine("Budget", projectBrief.budgetRange),
  briefLine("Do's", projectBrief.dos),
  briefLine("Don'ts", projectBrief.donts),
  briefLine("Contexte ops (prioritaire)", projectBrief.draftContext),
  briefLine("Extrait PDF présentation", projectBrief.presentationExcerpt),
]
  .filter(Boolean)
  .join("\n")}

Règles projet :
- Le mail doit vendre CE projet (opportunité / placement / collab) à la marque destinataire UNIQUEMENT (« ${brandName} »), pas un roster générique.
- MARQUE UNIQUE : tu écris à ${brandName}. N'écris JAMAIS qu'on développe / pitch le projet avec une autre marque, compagnie ou concurrent (ex. une autre compagnie aérienne). Même si la recherche ou le brief cite d'autres acteurs, le destinataire = ${brandName} seulement.
- CONTEXTE OPS : s'il est fourni, le mail DOIT s'y adapter (sujet + corps) — ce contexte prime sur un pitch générique.
- Appuie-toi sur la raison strategy, l'objectif, les livrables, l'angle et le contexte ops pour construire le pitch.
- Respecte strictement les Don'ts ; mets en avant les Do's si utiles.
- Les talents listés dans "Talents disponibles" sont le cœur du projet : présente-les dans ce cadre.
- Tu peux citer 1 élément concret issu de la recherche marque si ça renforce le fit avec le projet (produit / collection / angle — PAS logistique, PAS site e-shop, PAS « fabriqué en… », PAS livraison / prix).
- Si une RECHERCHE CRÉATEUR est fournie, le fit projet de chaque talent DOIT en venir (qui c'est / ce qu'il fait / whyRelevant) croisé avec le brief projet.
- LONGUEUR : mail scannable, aéré. Accroche courte ; chaque talent/projet a le room qu'il faut (preuves utiles OK). Pas de plafond artificiel ~220/300 mots — surtout avec 2+ talents : développe chaque section sans couper. CTA 1 phrase.
- Ne dilue pas le message avec une proposition de roster / talentbook hors projet : AUCUNE mention du book, du catalogue, du roster complet, ni de lien talentbook.

INTERDITS PROJET (absolus) :
- Ne JAMAIS écrire « Dans notre agence nous avons plusieurs créateurs qui peuvent correspondre » ni aucune variante du type « plusieurs créateurs / plusieurs talents à vous proposer / une sélection de profils ».
- Si un seul talent est fourni, parle au SINGULIER de cette créatrice et de SON projet (pas d'une liste casting).
- Si le brief mentionne des créatrices qui l'accompagnent (ex. Pauline, Lorine, Karla), présente-les comme ACCOMPAGNATRICES du projet, pas comme un casting alternatif.
- Pour chaque accompagnatrice : prénom + lien Instagram CLIQUABLE propre au format <a href="https://www.instagram.com/HANDLE">@HANDLE</a> (ou le handle fourni dans le brief).
- INTERDIT de coller une URL Instagram longue avec tokens (?sttn=, ?stkn=, igsh, etc.) : nettoie toujours vers https://www.instagram.com/handle/
- Formule naturelle du type : « Elle sera accompagnée de Pauline (@…), Lorine (@…) et Karla (@…). »
- N'invente pas de handles Instagram : utilise uniquement ceux présents dans le brief / objectif.
- INTERDIT : talentbook, book de talents, roster, catalogue talents, lien https://app.glowupagence.fr/talentbook, « voir nos autres profils ».
- INTERDIT : « paid », « collaboration paid », « collab paid », « payé », « rémunéré ». Même si l'objectif du brief dit Paid, écris seulement « collaboration » / « projet » / « opportunité » — jamais le modèle économique.
- INTERDIT : répéter le salut (« Bonjour… » / « J'espère que vous allez bien ? ») — une seule fois en tête.
- INTERDIT : clôturer par « Belle journée, » — utiliser exactement la clôture indiquée plus bas (Cordialement, sans prénom).
- ${IDENTITY_LABEL_BAN_FR}
- INTERDIT ABSOLU : prix / tarifs / budgets / « X € ».
- INTERDIT ABSOLU — fiche e-commerce / brochure IA : fabriqué en France (ou pays), « disponible sur …com », livraison gratuite / délais / seuils (€), stock, codes promo, URL boutique. DROP ces détails même s'ils sont dans la recherche marque.
- INTERDIT ABSOLU : citer une autre marque / concurrent / collab passée du talent. Seule marque = ${brandName}.
`
      : "";
    const projectBriefBlockEn = !isCondensation && projectBrief
      ? isTalentProspecting
        ? `
INDIVIDUAL TALENT PROSPECTING (MANDATORY — overrides the generic casting pitch) :
This email is NOT multi-talent casting outreach, nor a campaign brief (deliverables / timeline). You are pitching ONE specific talent to the recipient brand.
${[
  briefLine("Talent", projectBrief.creatorName),
  briefLine("Target brand", projectBrief.targetBrand),
  briefLine("Strategy reason", projectBrief.strategyReason),
  briefLine("Recommended angle", projectBrief.recommendedAngle),
  briefLine("Objective", sanitizeObjectiveForPrompt(projectBrief.objective)),
  briefLine("Do's", projectBrief.dos),
  briefLine("Don'ts", projectBrief.donts),
  briefLine("Ops context (priority)", projectBrief.draftContext),
]
  .filter(Boolean)
  .join("\n")}

Talent prospecting rules:
- Sell THIS talent (fit / collab / opportunity) to "${brandName}" ONLY — not a roster.
- SINGLE BRAND: you are writing to ${brandName}. NEVER pitch this talent to another brand / competitor.
- OPS CONTEXT: if provided, the email MUST adapt to it (subject + body). E.g. "ask about the advent calendar" → pitch / CTA must explicitly cover that ask. This context overrides a generic pitch.
- If a Recommended angle or Strategy reason is provided: build the pitch AROUND that angle (it is the through-line), integrating ops context when present. If missing, infer a concrete angle from creator research × brand research.
- Strictly respect Don'ts; use Do's when helpful.
- When CREATOR RESEARCH is provided, the fit MUST come from it (who they are / what they do / whyRelevant) crossed with the angle / brand / ops context.
- You may cite 1 concrete brand-research detail if it strengthens the talent × brand fit.
- LENGTH: scannable and airy. Short hook; talent pitch with useful proof; CTA 1 sentence.
- NEVER mention talentbook / roster / catalog / talent book.

TALENT PROSPECTING PROHIBITIONS (absolute):
- NEVER write "several creators / a selection of profiles".
- Write in the SINGULAR about this creator and THEIR fit with ${brandName}.
- FORBIDDEN: talentbook, talent book, roster, catalog, https://app.glowupagence.fr/talentbook.
- FORBIDDEN: "paid" / "paid collaboration" — write "collaboration" / "opportunity".
- FORBIDDEN: repeating the greeting — once at the top only.
- FORBIDDEN: closing with "Have a nice day," — use the exact closing below (Best regards, no first name).
- ${IDENTITY_LABEL_BAN_EN}
- ABSOLUTE BAN: prices / rates / budgets / "€X".
- ABSOLUTE BAN: naming another brand / competitor / past collab of the talent. Only brand = ${brandName}.
`
        : `
PROJECT BRIEF (MANDATORY — overrides the generic casting pitch) :
This email is NOT a generic multi-talent casting outreach. You are pitching ONE specific project around the provided talent(s).
${[
  briefLine("Project title", projectBrief.projectTitle),
  briefLine("Description", projectBrief.projectDescription),
  briefLine("Talent", projectBrief.creatorName),
  briefLine("Target brand", projectBrief.targetBrand),
  briefLine("Strategy reason", projectBrief.strategyReason),
  briefLine("Recommended angle", projectBrief.recommendedAngle),
  briefLine("Objective", sanitizeObjectiveForPrompt(projectBrief.objective)),
  briefLine("Deliverables", projectBrief.deliverables),
  briefLine("Angles", projectBrief.angles),
  briefLine("Timeline", projectBrief.timeline),
  briefLine("Budget", projectBrief.budgetRange),
  briefLine("Do's", projectBrief.dos),
  briefLine("Don'ts", projectBrief.donts),
  briefLine("Ops context (priority)", projectBrief.draftContext),
  briefLine("Presentation PDF excerpt", projectBrief.presentationExcerpt),
]
  .filter(Boolean)
  .join("\n")}

Project rules:
- Sell THIS project (opportunity / placement / collab) to the recipient brand ONLY ("${brandName}"), not a generic roster.
- SINGLE BRAND: you are writing to ${brandName}. NEVER write that we are developing / pitching the project with another brand, company or competitor (e.g. another airline). Even if research or the brief mentions other players, the recipient is ${brandName} only.
- OPS CONTEXT: if provided, the email MUST adapt to it (subject + body) — this overrides a generic pitch.
- Build the pitch from the strategy reason, objective, deliverables, angle and ops context.
- Strictly respect Don'ts; use Do's when helpful.
- Talents in "Available talents" are the core of the project — present them in that frame.
- You may cite 1 concrete brand-research detail if it strengthens the project fit.
- When CREATOR RESEARCH is provided, the project fit for each talent MUST come from it (who they are / what they do / whyRelevant) crossed with the project brief.
- LENGTH: scannable and airy. Short hook; give each talent/project enough room (useful proof OK). No artificial ~220/300-word ceiling — especially with 2+ talents: develop each section fully. CTA 1 sentence.
- Don't dilute with an off-project roster / talentbook pitch: NEVER mention the talent book, catalog, full roster, or any talentbook link.

PROJECT PROHIBITIONS (absolute):
- NEVER write "Looking at the market… we have several creators who could be a fit" nor any "several creators / a selection of profiles" casting transition.
- If only one talent is provided, write in the SINGULAR about that creator and HER project.
- If the brief mentions accompanying creators (e.g. Pauline, Lorine, Karla), present them as PROJECT COMPANIONS, not as an alternate casting list.
- For each companion: first name + clean clickable Instagram link as <a href="https://www.instagram.com/HANDLE">@HANDLE</a>.
- FORBIDDEN to paste long Instagram URLs with tokens (?sttn=, ?stkn=, igsh, etc.): always clean to https://www.instagram.com/handle/
- Natural phrasing e.g. "She will be accompanied by Pauline (@…), Lorine (@…) and Karla (@…)."
- Do not invent Instagram handles: only use those present in the brief / objective.
- FORBIDDEN: talentbook, talent book, roster catalog, https://app.glowupagence.fr/talentbook, "see our other profiles".
- FORBIDDEN: "paid", "paid collab", "paid collaboration". Even if the brief objective says Paid, write only "collaboration" / "project" / "opportunity" — never the commercial model.
- FORBIDDEN: repeating the greeting ("Hi…" / "I hope you are doing well?") — exactly once at the top.
- FORBIDDEN: closing with a casual "Have a nice day," — use exactly the closing specified below (Best regards, no first name).
- ${IDENTITY_LABEL_BAN_EN}
- ABSOLUTE BAN: prices / rates / budgets / "€X".
- ABSOLUTE BAN: naming another brand / competitor / past collab of the talent. Only brand = ${brandName}.
`
      : "";

    const projectOrCondensationFr = condensationBlockFr || projectBriefBlockFr;
    const projectOrCondensationEn = condensationBlockEn || projectBriefBlockEn;

    const pdfAttachRuleFr =
      presentationPdfAttached && isProjectMail
        ? `
PIÈCE JOINTE PDF (obligatoire) : la présentation du projet partira en PJ avec ce mail.
- Tu DOIS le dire clairement en 1 phrase naturelle, juste avant le CTA (avant « Cordialement, »).
- Formulations types (varie) : « Vous trouverez en PJ la présentation du projet. » / « Je vous joins en PJ la présentation du projet. » / « La présentation du projet est en pièce jointe. »
- INTERDIT d’oublier cette mention quand la PJ est active. Une seule phrase, pas un paragraphe.
`
        : "";
    const pdfAttachRuleEn =
      presentationPdfAttached && isProjectMail
        ? `
PDF ATTACHMENT (mandatory): the project presentation PDF will be attached to this email.
- You MUST mention it clearly in 1 natural sentence, right before the CTA (before "Best regards,").
- Example phrasings (vary): "You'll find the project presentation attached." / "I've attached the project presentation." / "The project presentation is attached."
- FORBIDDEN to omit this when the attachment flag is on. One sentence only, not a paragraph.
`
        : "";

    // Outreach Clients (historique) : brandName peut être « Dove, Axe » joint.
    // Si agencyName est fourni (pipeline/future extension), priorité à la note
    // agence vs marque pitchée — sans changer le parcours Outreach actuel.
    const brandCount = brandName
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean).length;
    const firstBrand = brandName.split(",")[0]?.trim() || "";
    const agencyNameEarly =
      typeof body.agencyName === "string" ? body.agencyName.trim() : "";

    const recipientFirstName =
      typeof body.recipient?.firstName === "string"
        ? body.recipient.firstName.trim()
        : "";
    const recipientBrandName =
      typeof body.recipient?.brandName === "string"
        ? body.recipient.brandName.trim()
        : "";
    const useDirectRecipient = Boolean(recipientFirstName || recipientBrandName);
    const firstNameToken = recipientFirstName || "{{ contact.firstname }}";
    const brandNameToken =
      recipientBrandName ||
      (agencyNameEarly && agencyNameEarly.toLowerCase() !== brandName.toLowerCase()
        ? brandName
        : "{{ contact.company }}");

    const multiBrandNoteFr =
      agencyNameEarly &&
      agencyNameEarly.toLowerCase() !== brandName.toLowerCase()
        ? `\nIMPORTANT — AGENCE vs MARQUE : tu pitches « ${brandName} » ; le destinataire peut être chez « ${agencyNameEarly} ». Ne confonds pas l'agence et la marque. Angle = ${brandName} uniquement.`
        : brandCount > 1
          ? `\nIMPORTANT — PLUSIEURS MARQUES : « ${brandName} » sont PLUSIEURS marques (marques filles d'un même groupe) gérées par ce contact.
- NE MARTÈLE PAS une seule marque (ne répète pas ${firstBrand || "la première"} partout). C'est l'erreur à éviter absolument.
- Reconnais d'entrée que la personne gère un portefeuille de marques (tu peux les nommer brièvement, ex. « ${brandName} »).
- Cite AU MAXIMUM 2 nouveautés concrètes, issues de 2 marques DIFFÉRENTES (pas deux nouveautés de la même marque).
- Le reste du mail parle du portefeuille en général et des créateurs, sans re-citer une marque en boucle.
- N'utilise ${brandNameToken} (la maison mère) que si c'est naturel ; sinon parle des marques filles.`
          : "";
    const multiBrandNoteEn =
      agencyNameEarly &&
      agencyNameEarly.toLowerCase() !== brandName.toLowerCase()
        ? `\nIMPORTANT — AGENCY vs BRAND: pitch "${brandName}"; recipient may sit at "${agencyNameEarly}". Do not confuse agency and brand. Angle = ${brandName} only.`
        : brandCount > 1
          ? `\nIMPORTANT — MULTIPLE BRANDS: "${brandName}" are SEVERAL brands (sister brands of the same group) managed by this contact.
- DO NOT hammer a single brand (do not repeat ${firstBrand || "the first one"} everywhere). This is the key mistake to avoid.
- Acknowledge upfront that this person manages a portfolio of brands (you may briefly name them, e.g. "${brandName}").
- Mention AT MOST 2 concrete launches, from 2 DIFFERENT brands (not two launches from the same brand).
- The rest of the email talks about the portfolio in general and the creators, without repeating one brand over and over.
- Only use ${brandNameToken} (the parent company) if natural; otherwise talk about the sister brands.`
          : "";

    function formatFollowersCompact(n: number): string {
      if (!Number.isFinite(n) || n <= 0) return "0";
      if (n >= 1_000_000) {
        const v = (n / 1_000_000).toFixed(1).replace(/\.0$/, "").replace(".", ",");
        return `${v}M`;
      }
      if (n >= 100_000) {
        return `${Math.round(n / 1_000)}k`;
      }
      if (n >= 1_000) {
        const v = (n / 1_000).toFixed(1).replace(/\.0$/, "").replace(".", ",");
        return `${v}k`;
      }
      return String(Math.round(n));
    }

    const researchListForReach = Array.isArray(body.talentResearch)
      ? body.talentResearch
      : [];

    function resolveReachForTalent(t: TalentPayload) {
      // CRM structuré d’abord — plateforme / métrique / période conservées
      const crmReach = buildTalentPerfReachHighlight(t);
      const name = String(t.name || "").trim().toLowerCase();
      const research = researchListForReach.find((r) => {
        const rn = String(r.name || "").trim().toLowerCase();
        if (!rn || !name) return false;
        return rn === name || rn.includes(name) || name.includes(rn);
      });
      const researchBlob = research
        ? [
            research.proofPoints,
            research.profileAnalysis,
            research.whatTheyDo,
            research.whyRelevant,
          ]
            .map((x) => String(x || ""))
            .join("\n")
        : "";
      // platformHint auto : jamais forcer TikTok sur un pic stories du texte
      const researchReach = buildReachFromResearchText(researchBlob, {
        ttFollowers: t.ttFollowers,
        igFollowers: t.igFollowers,
        platformHint: "auto",
      });
      // CRM prime ; recherche ne peut pas ré-étiqueter une valeur CRM
      return mergeReachHighlights(crmReach, researchReach);
    }

    const talentsString = body.talents
      .map((t) => {
        const instagramUrl = getInstagramProfileUrl(t.instagram);
        const ig = typeof t.igFollowers === "number" ? t.igFollowers : 0;
        const tt = typeof t.ttFollowers === "number" ? t.ttFollowers : 0;
        const statsParts: string[] = [];
        if (tt > 0) statsParts.push(`${formatFollowersCompact(tt)} TikTok`);
        if (ig > 0) statsParts.push(`${formatFollowersCompact(ig)} Insta`);
        if (statsParts.length === 0 && typeof t.followers === "number" && t.followers > 0) {
          statsParts.push(`${t.followers.toLocaleString("fr-FR")} abonnés`);
        }
        const stats = statsParts.join(", ");
        const eng =
          typeof t.engagementRate === "number" && !Number.isNaN(t.engagementRate)
            ? `, ${t.engagementRate}% engagement`
            : "";
        // Niches CRM ≠ spécialités éditoriales démontrées par les contenus
        const nicheRaw = String(t.niche || "").trim();
        const nicheLabel = nicheRaw
          ? language === "en"
            ? `CRM niches (declared, not proven specialties): ${nicheRaw}`
            : `niches CRM (déclarées, ≠ spécialités prouvées): ${nicheRaw}`
          : "";
        const reach = resolveReachForTalent(t);
        // Info disponible — pas un argument imposé (Astra choisit librement)
        const reachLabel = reach
          ? language === "en"
            ? ` | REACH (available${reach.priority === "must" ? ", strong signal" : ""}): ${reach.en}`
            : ` | PORTÉE (disponible${reach.priority === "must" ? ", signal fort" : ""}): ${reach.fr}`
          : "";
        const notesRaw = typeof t.perfNotes === "string" ? t.perfNotes.trim() : "";
        const notesInternesRaw =
          typeof t.notesInternes === "string" ? t.notesInternes.trim() : "";
        const notesLabel = [
          notesRaw
            ? language === "en"
              ? `TM NOTES: ${notesRaw}`
              : `NOTES TM: ${notesRaw}`
            : "",
          notesInternesRaw
            ? language === "en"
              ? `INTERNAL NOTES: ${notesInternesRaw}`
              : `NOTES INTERNES: ${notesInternesRaw}`
            : "",
        ]
          .filter(Boolean)
          .map((s) => ` | ${s}`)
          .join("");
        const ttEvol =
          typeof t.ttFollowersEvol === "number" ? t.ttFollowersEvol : null;
        const igEvol =
          typeof t.igFollowersEvol === "number" ? t.igFollowersEvol : null;
        const momentumParts: string[] = [];
        if (ttEvol != null && ttEvol >= 5) {
          momentumParts.push(
            language === "en"
              ? `TT ${ttEvol >= 15 ? "strong growth" : "growing"} +${ttEvol.toFixed(1).replace(/\.0$/, "")}%`
              : `TT ${ttEvol >= 15 ? "forte croissance" : "en croissance"} +${ttEvol.toFixed(1).replace(/\.0$/, "")}%`
          );
        }
        if (igEvol != null && igEvol >= 5) {
          momentumParts.push(
            language === "en"
              ? `IG ${igEvol >= 15 ? "strong growth" : "growing"} +${igEvol.toFixed(1).replace(/\.0$/, "")}%`
              : `IG ${igEvol >= 15 ? "forte croissance" : "en croissance"} +${igEvol.toFixed(1).replace(/\.0$/, "")}%`
          );
        }
        const momentumLabel = momentumParts.length
          ? ` | MOMENTUM: ${momentumParts.join(" · ")}`
          : "";
        const crmContentBits: string[] = [];
        if (t.ttMeilleurTiktokVues)
          crmContentBits.push(
            language === "en"
              ? `best TT ${formatFollowersCompact(t.ttMeilleurTiktokVues)} views`
              : `best TT ${formatFollowersCompact(t.ttMeilleurTiktokVues)} vues`
          );
        if (t.ttMoyenneVues)
          crmContentBits.push(
            language === "en"
              ? `avg TT ${formatFollowersCompact(t.ttMoyenneVues)}`
              : `moy. TT ${formatFollowersCompact(t.ttMoyenneVues)}`
          );
        if (t.igMeilleurReelVues)
          crmContentBits.push(
            language === "en"
              ? `best Reel ${formatFollowersCompact(t.igMeilleurReelVues)}`
              : `best Reel ${formatFollowersCompact(t.igMeilleurReelVues)}`
          );
        if (t.igMoyenneVuesReels)
          crmContentBits.push(
            language === "en"
              ? `avg Reels ${formatFollowersCompact(t.igMoyenneVuesReels)}`
              : `moy. Reels ${formatFollowersCompact(t.igMoyenneVuesReels)}`
          );
        if (t.storyViewsMax)
          crmContentBits.push(
            language === "en"
              ? `stories peak ${formatFollowersCompact(t.storyViewsMax)}`
              : `peak stories ${formatFollowersCompact(t.storyViewsMax)}`
          );
        if (t.storyViews30d)
          crmContentBits.push(
            language === "en"
              ? `peak stories 30d ${formatFollowersCompact(t.storyViews30d)}`
              : `peak stories 30j ${formatFollowersCompact(t.storyViews30d)}`
          );
        if (t.storyViews7d)
          crmContentBits.push(
            language === "en"
              ? `peak stories 7d ${formatFollowersCompact(t.storyViews7d)}`
              : `peak stories 7j ${formatFollowersCompact(t.storyViews7d)}`
          );
        if (t.moyenneVuesStory)
          crmContentBits.push(
            language === "en"
              ? `avg story ${formatFollowersCompact(t.moyenneVuesStory)}`
              : `moy. story ${formatFollowersCompact(t.moyenneVuesStory)}`
          );
        if (t.moyenneVuesSnap)
          crmContentBits.push(
            language === "en"
              ? `avg Snap ${formatFollowersCompact(t.moyenneVuesSnap)}`
              : `moy. Snap ${formatFollowersCompact(t.moyenneVuesSnap)}`
          );
        const crmContentLabel = crmContentBits.length
          ? language === "en"
            ? ` | CRM CONTENT: ${crmContentBits.join(" · ")}`
            : ` | CONTENU CRM: ${crmContentBits.join(" · ")}`
          : "";
        const kitTalent = collectCustomKitTalents([t])[0];
        const kitLabel = kitTalent
          ? language === "en"
            ? ` | VERIFIED MEDIA KIT (URL provided): <a href='${kitTalent.kitUrl}'>${kitTalent.kitUrl}</a>`
            : ` | KIT MÉDIA VÉRIFIÉ (URL fournie): <a href='${kitTalent.kitUrl}'>${kitTalent.kitUrl}</a>`
          : "";
        const head =
          nicheLabel || eng
            ? `(${stats}${nicheLabel ? ` – ${nicheLabel}` : ""}${eng})`
            : `(${stats})`;
        if (instagramUrl) {
          return `- <a href='${instagramUrl}'><strong>${t.name}</strong></a> ${head}${reachLabel}${crmContentLabel}${momentumLabel}${notesLabel}${kitLabel}`;
        }
        return `- <strong>${t.name}</strong> ${head}${reachLabel}${crmContentLabel}${momentumLabel}${notesLabel}${kitLabel}`;
      })
      .join("\n\n");

    const customKitTalents = collectCustomKitTalents(body.talents);
    const customKitRuleFr =
      customKitTalents.length > 0 && isProjectMail
        ? `
KIT MÉDIA VÉRIFIÉ (URL fournie — uniquement pour ces talents) :
${customKitTalents
  .map(
    (t) =>
      `- ${t.name} : kit média vérifié disponible → <a href="${t.kitUrl}">kit média</a> (URL exacte : ${t.kitUrl}).`
  )
  .join("\n")}
- Si tu partages le kit, utilise cette URL exacte (pas de promesse « je peux envoyer le kit » sans lien).
- N'invente PAS de kit pour les autres talents : seulement ceux listés ici (kits importés CRM).
`
        : "";
    const customKitRuleEn =
      customKitTalents.length > 0 && isProjectMail
        ? `
VERIFIED MEDIA KIT (URL provided — only for these talents):
${customKitTalents
  .map(
    (t) =>
      `- ${t.name}: verified media kit available → <a href="${t.kitUrl}">media kit</a> (exact URL: ${t.kitUrl}).`
  )
  .join("\n")}
- If you share the kit, use this exact URL (never promise "I can send the kit" without the link).
- Do NOT invent kits for other talents: only those listed here (CRM-imported kits).
`
        : "";

    const hasMustReach = body.talents.some(
      (t) => resolveReachForTalent(t)?.priority === "must"
    );
    const hasPerfNotes = body.talents.some(
      (t) =>
        (typeof t.perfNotes === "string" && t.perfNotes.trim().length > 0) ||
        (typeof t.notesInternes === "string" && t.notesInternes.trim().length > 0)
    );
    const reachRuleEn = hasMustReach
      ? `\nREACH / VIEWS (available data — optional pitch argument): if you choose to use a reach proof, keep platform + metric + exact peak with "up to …". Do NOT invent counts. Do NOT move a story/Reel peak onto TikTok (or vice versa) without proof. A "strong signal" reach is information, not a mandatory argument.\n`
      : `\nREACH / VIEWS (available data): optional. If you cite a number, keep platform + "up to …". Never invent counts. Never sell a view count ≤ follower count as exceptional.\n`;
    const reachRuleFr = hasMustReach
      ? `\nPORTÉE / VUES (données disponibles — argument optionnel) : si tu choisis d'utiliser une preuve de portée, conserve plateforme + métrique + pic exact avec « jusqu'à … ». N'invente aucun chiffre. Ne transfère jamais une perf stories/Reels vers TikTok (ou l'inverse) sans preuve. Un « signal fort » est une information, pas un argument imposé.\n`
      : `\nPORTÉE / VUES (données disponibles) : optionnel. Si tu cites un chiffre, conserve la plateforme et « jusqu'à … ». N'invente aucun chiffre. Ne vends jamais un volume ≤ abonnés comme exceptionnel.\n`;
    const hasMomentum = body.talents.some((t) => {
      const tt = typeof t.ttFollowersEvol === "number" ? t.ttFollowersEvol : 0;
      const ig = typeof t.igFollowersEvol === "number" ? t.igFollowersEvol : 0;
      return tt >= 5 || ig >= 5;
    });
    const notesRuleEn = hasPerfNotes
      ? `\nTM / INTERNAL NOTES (IMPORTANT): when a talent has "TM NOTES: …" or "INTERNAL NOTES: …", these are talent-manager observations (perf month or profile fiche) about current momentum / angle. Use them to sharpen the pitch naturally — do NOT quote them verbatim as "notes", do NOT invent facts beyond them, and keep it sales-ready (1 short clause max).\n`
      : "";
    const notesRuleFr = hasPerfNotes
      ? `\nNOTES TM / INTERNES (IMPORTANT) : quand un talent a « NOTES TM: … » ou « NOTES INTERNES: … », ce sont des observations du talent manager (perfs mensuelles ou fiche profil) sur le momentum / angle actuel. Utilise-les pour renforcer naturellement le pitch — ne les cite PAS mot pour mot comme « notes », n'invente rien au-delà, et reste vendeur (1 courte proposition max).\n`
      : "";
    const momentumRuleEn = hasMustReach || hasMomentum || hasPerfNotes
      ? `\nCONTENT HEAT / MOMENTUM (available signals — choose freely):
- Available: REACH (available), CRM CONTENT (best/avg TikTok, Reels, stories, Snap), CREATOR RESEARCH peaks, TM NOTES / INTERNAL NOTES, follower MOMENTUM.
- You may use none, one, or several — pick what is most convincing for THIS brand × talent × relationship.
- If you cite a peak, keep its platform + "up to …". Never invent; never sell mediocre views as heat.\n`
      : `\nCONTENT HEAT / MOMENTUM: optional. If CRM CONTENT / CREATOR RESEARCH shows strong content vs account size, you may add one short natural clause. Never invent.\n`;
    const momentumRuleFr = hasMustReach || hasMomentum || hasPerfNotes
      ? `\nPERF CONTENU / MOMENTUM (signaux disponibles — choix libre) :
- Disponible : PORTÉE (disponible), CONTENU CRM (best/moy. TikTok, Reels, stories, Snap), RECHERCHE CRÉATEUR, NOTES TM / INTERNES, MOMENTUM abonnés.
- Tu peux n'en utiliser aucun, un seul, ou plusieurs — choisis ce qui est le plus convaincant pour CETTE marque × talent × relation.
- Si tu cites un pic, conserve sa plateforme + « jusqu'à … ». N'invente rien ; ne vends pas des vues médiocres.\n`
      : `\nPERF CONTENU / MOMENTUM : optionnel. Si CONTENU CRM / RECHERCHE CRÉATEUR montre du contenu fort vs la taille du compte, tu peux ajouter une courte proposition naturelle. N'invente rien.\n`;

    const talentResearchList = scrubIdentityLabelsDeep(
      Array.isArray(body.talentResearch)
        ? body.talentResearch.filter(
            (r) =>
              r &&
              (String(r.whoTheyAre || "").trim() ||
                String(r.whatTheyDo || "").trim() ||
                String(r.profileAnalysis || "").trim() ||
                String(r.whyRelevant || "").trim() ||
                String(r.contentThemes || "").trim())
          )
        : []
    );
    const hasTalentResearch = talentResearchList.length > 0;
    const hasCastingAngles = talentResearchList.some(
      (r) =>
        String(r.suggestedAngle || "").trim() ||
        String(r.castingWhyFit || "").trim()
    );
    const talentResearchBlockEn = hasTalentResearch
      ? `
CREATOR RESEARCH (available facts — do not invent beyond this):
${talentResearchList
  .map(
    (r, i) => {
      const angle = String(r.suggestedAngle || "").trim();
      const castingWhy = String(r.castingWhyFit || "").trim();
      return `Talent ${i + 1} — ${String(r.name || "").trim() || "Creator"}
- Who they are: ${String(r.whoTheyAre || "").trim() || "—"}
- What they do / content: ${String(r.whatTheyDo || r.contentThemes || "").trim() || "—"}
- Profile analysis: ${String(r.profileAnalysis || "").trim() || "—"}
- Content themes: ${String(r.contentThemes || "").trim() || "—"}
- Why relevant for this ${isProjectMail ? "project × brand" : "brand"}: ${String(r.whyRelevant || "").trim() || "—"}
- Proof points: ${String(r.proofPoints || "").trim() || "—"}
${angle ? `- CASTING ANGLE (optional creative hint): ${angle}` : ""}
${castingWhy ? `- CASTING WHY-FIT (optional): ${castingWhy}` : ""}`;
    }
  )
  .join("\n\n")}
FACT RULE: do not invent what a creator does. Prefer reasons grounded in this research when pitching. Generic niches alone ("lifestyle", "beauty") without substance are weak unless the research supports more.
${hasCastingAngles ? `CASTING ANGLES: "CASTING ANGLE" is an available creative hint — optional. Use it only if it strengthens the commercial pitch for THIS brand; you may ignore it or rephrase freely.\n` : ""}VIRAL REACH: reach peaks in proof points / REACH (available) are optional arguments. If you cite one, keep platform + "up to …". Never invent counts; never move a peak across platforms without proof.
CONTENT HEAT: if TikToks / Reels / posts are clearly crushing it right now, you may add a short clause like "her TikToks are performing especially well right now" (vary). Prioritize content heat over follower growth.
`
      : "";
    const talentResearchBlockFr = hasTalentResearch
      ? `
RECHERCHE CRÉATEUR (faits disponibles — ne pas inventer au-delà) :
${talentResearchList
  .map(
    (r, i) => {
      const angle = String(r.suggestedAngle || "").trim();
      const castingWhy = String(r.castingWhyFit || "").trim();
      return `Talent ${i + 1} — ${String(r.name || "").trim() || "Créateur"}
- Qui c'est : ${String(r.whoTheyAre || "").trim() || "—"}
- Ce qu'il/elle fait / contenu : ${String(r.whatTheyDo || r.contentThemes || "").trim() || "—"}
- Analyse de profil : ${String(r.profileAnalysis || "").trim() || "—"}
- Thèmes de contenu : ${String(r.contentThemes || "").trim() || "—"}
- Pourquoi pertinent pour ${isProjectMail ? "ce projet × cette marque" : "cette marque"} : ${String(r.whyRelevant || "").trim() || "—"}
- Preuves : ${String(r.proofPoints || "").trim() || "—"}
${angle ? `- ANGLE CASTING (piste créative optionnelle) : ${angle}` : ""}
${castingWhy ? `- WHY-FIT CASTING (optionnel) : ${castingWhy}` : ""}`;
    }
  )
  .join("\n\n")}
RÈGLE FAITS : n'invente pas ce que fait un créateur. Préfère des raisons ancrées dans cette recherche. Une niche générique seule (« lifestyle », « beauté ») est faible sauf si la recherche permet d'aller plus loin.
${hasCastingAngles ? `ANGLES CASTING : « ANGLE CASTING » est une piste créative disponible — optionnelle. Utilise-la seulement si elle renforce le pitch commercial pour CETTE marque ; tu peux l'ignorer ou la reformuler librement.\n` : ""}PORTÉE : les pics dans les preuves / PORTÉE (disponible) sont des arguments optionnels. Si tu en cites un, conserve plateforme + « jusqu'à … ». N'invente aucun chiffre ; ne transfère jamais un pic d'une plateforme à une autre sans preuve.
DYNAMIQUE CONTENU : si TikToks / Reels / posts performent clairement en ce moment, tu peux glisser une courte formule du type « ses TikToks performent particulièrement bien en ce moment » (varie). Priorité au contenu qui cartonne, pas à la croissance d'abonnés.
`
      : "";

    const rosterTalentListEn = hasTalentResearch
      ? `- Transition BEFORE the talent list — MANDATORY: always include an observation showing you analyzed the market and their current collaborations, based on the "Current influence strategy of the brand". Something like: "Looking at the market, I noticed you currently work mostly with [profile types from the analysis, e.g. mom / lifestyle / beauty] creators" then continue with "at our agency we have several creators who could be a fit:". Use the REAL profile types inferred from the provided strategy (do not invent them). If the strategy is "—" or empty, use instead: "Looking at the market and your positioning, at our agency we have several creators who could be a fit:". Keep it measured and natural, 1-2 sentences max.
- List the talents in a clear, airy bullet format — ONE full sentence per talent:
  <a href="..."><strong>Firstname Lastname</strong></a> — [what they actually do from CREATOR RESEARCH] + [why that fits how ${brandName} already works with creators, from brand research${hasCastingAngles ? " — and if CASTING ANGLE is provided, anchor the sentence on it" : ""}].
  Example shape (do NOT copy verbatim): "Julie — she creates hiking and ski content outdoors; that outdoor / lived-in angle could fit the types of creator partnerships you already run."
  Rules for each sentence:
  - Real sentence (subject + verb), natural, scannable.
  - Fit MUST cross CREATOR RESEARCH × brand research (influenceStrategy / recentCampaigns / brandPositioning) — what the brand ACTUALLY does with creators.
  ${hasCastingAngles
    ? `- If "CASTING ANGLE" is provided: optional creative hint. Use only if it strengthens THIS pitch; you may ignore or rephrase. Formats in the angle are allowed when used.`
    : `- FORBIDDEN: inventing a campaign format the brand may not run (e.g. "costume teaser for a series drop", "unboxing", "haul", "GRWM for your launch") unless clearly supported by brand research.
  - Prefer sober fit ("could fit the lifestyle / entertainment creators you already work with") over invented creative briefs.`}
  - FORBIDDEN: naming another brand / competitor / past collab of the talent. No follower counts; no TikTok/Instagram/Category stats block. No prices.
  - Reach peaks labeled REACH (available) are optional; if cited, keep platform + exact peak — never invent numbers.
  - 1 sentence per talent (max 2), no marketing fluff.
- A short sentence after the list that simply states what these profiles can bring — without stacking qualities. Keep it factual and vary the wording every time.`
      : `- Transition BEFORE the talent list — MANDATORY: always include an observation showing you analyzed the market and their current collaborations, based on the "Current influence strategy of the brand". Something like: "Looking at the market, I noticed you currently work mostly with [profile types from the analysis, e.g. mom / lifestyle / beauty] creators" then continue with "at our agency we have several creators who could be a fit:". Use the REAL profile types inferred from the provided strategy (do not invent them). If the strategy is "—" or empty, use instead: "Looking at the market and your positioning, at our agency we have several creators who could be a fit:". Keep it measured and natural, 1-2 sentences max.
- List the talents in a clear, airy bullet format:
  Firstname Lastname (TikTok followers count - Instagram followers count - Category) -> short reason (10-15 words max), concrete and relevant, not a marketing line
  Include TikTok + Instagram follower counts when provided in "Available talents".
  Reach peaks (REACH available) are optional; if cited, keep platform + peak.
- A short sentence after the list that simply states what these profiles can bring — without stacking qualities. Keep it factual and vary the wording every time (avoid a canned "awareness + credibility + lived-in content" line).`;

    const rosterTalentListFr = hasTalentResearch
      ? `- Transition AVANT la liste — OBLIGATOIRE : inclure systématiquement une observation qui montre que vous avez analysé le marché et leurs collaborations actuelles, en vous appuyant sur la "Stratégie d'influence actuelle de la marque". Formule du type : "En regardant le marché, j'ai vu qu'en ce moment vous travaillez surtout avec des profils [type de profils issus de l'analyse, ex. mamans / lifestyle / beauté]" puis enchaîne sur "dans notre agence nous avons plusieurs créateurs qui peuvent correspondre :". Reprends le type de profils RÉEL déduit de la stratégie fournie (ne l'invente pas). Si la stratégie est "—" ou vide, formule plutôt : "En regardant le marché et votre positionnement, dans notre agence nous avons plusieurs créateurs qui peuvent correspondre :". Reste sobre et naturel, 1 à 2 phrases max.
- Lister les talents en format clair et aéré avec des tirets — UNE vraie phrase par talent :
  <a href="..."><strong>Prénom Nom</strong></a> — [ce qu'il/elle fait vraiment issu de la RECHERCHE CRÉATEUR] + [pourquoi ça colle à la façon dont ${brandName} travaille DÉJÀ avec les créateurs, d'après la recherche marque${hasCastingAngles ? " — et si ANGLE CASTING fourni, ancre la phrase dessus" : ""}].
  Forme type (à NE PAS recopier) : « Julie — elle crée du contenu randonnée / ski outdoor vécu ; cet angle outdoor peut coller aux partenariats créateurs que vous menez déjà. »
  Règles pour chaque phrase :
  - Vraie phrase (sujet + verbe), naturelle, scannable.
  - Le FIT doit croiser RECHERCHE CRÉATEUR × recherche marque (influenceStrategy / recentCampaigns / brandPositioning) — ce que la marque FAIT vraiment en influence.
  ${hasCastingAngles
    ? `- Si « ANGLE CASTING » est fourni : piste créative optionnelle. Utilise-la seulement si elle renforce CE pitch ; tu peux l'ignorer ou la reformuler. Les formats de l'angle sont autorisés s'ils sont utilisés.`
    : `- INTERDIT d'inventer un format de campagne que la marque ne fait pas forcément (ex. « teaser costume pour une sortie de série », « unboxing », « haul », « GRWM pour votre lancement ») sauf si ce format est clairement supporté par la recherche marque.
  - Préférer un fit sobre (« pourrait coller aux profils lifestyle / entertainment avec lesquels vous travaillez déjà ») plutôt qu'un brief créatif inventé.`}
  - INTERDIT de nommer une autre marque / concurrent / collab passée du talent. Pas d'abonnés ; pas de bloc TikTok / Instagram / Catégorie. Pas de prix.
  - Les pics de PORTÉE (disponible) sont optionnels ; si cités, conserve plateforme + pic exact — n'invente aucun chiffre.
  - 1 phrase par talent (2 max), sans bla-bla marketing.
- Une courte phrase après la liste qui dit, simplement, ce que ces profils peuvent apporter — sans empiler les qualités. Reste factuel et varie la formulation à chaque mail.`
      : `- Transition AVANT la liste — OBLIGATOIRE : inclure systématiquement une observation qui montre que vous avez analysé le marché et leurs collaborations actuelles, en vous appuyant sur la "Stratégie d'influence actuelle de la marque". Formule du type : "En regardant le marché, j'ai vu qu'en ce moment vous travaillez surtout avec des profils [type de profils issus de l'analyse, ex. mamans / lifestyle / beauté]" puis enchaîne sur "dans notre agence nous avons plusieurs créateurs qui peuvent correspondre :". Reprends le type de profils RÉEL déduit de la stratégie fournie (ne l'invente pas). Si la stratégie est "—" ou vide, formule plutôt : "En regardant le marché et votre positionnement, dans notre agence nous avons plusieurs créateurs qui peuvent correspondre :". Reste sobre et naturel, 1 à 2 phrases max.
- Lister les talents en format clair et aéré avec des tirets :
  Prénom Nom (nombre d’abonnés TikTok – nombre d’abonnés Instagram – Catégorie) → raison courte (10-15 mots max), concrète et pertinente, pas une formule marketing
  Reprends les abonnés TikTok + Instagram quand fournis dans « Talents disponibles ».
  Les pics de PORTÉE (disponible) sont optionnels ; si cités, conserve plateforme + pic.
- Une courte phrase après la liste qui dit, simplement, ce que ces profils peuvent apporter — sans empiler les qualités. Reste factuel et varie la formulation à chaque mail (évite la phrase toute faite type "notoriété + crédibilité + contenu vécu").`;

    const beneluxContextEn = isBenelux
      ? `\nBENELUX MARKET CONTEXT (MANDATORY): You are writing to a brand based in the Benelux. You MUST state naturally, early in the email (right after the opening hook), that Glow Up Agence is a French agency now expanding into the Benelux, working with Benelux creators. Phrase it simply and vary it every time (e.g. "We are a French agency expanding across the Benelux, with Benelux creators."). Keep it to one sentence, do not turn it into a heavy sales argument.\n`
      : "";
    const beneluxContextFr = isBenelux
      ? `\nCONTEXTE MARCHÉ BENELUX (OBLIGATOIRE) : Tu écris à une marque basée au Benelux. Tu DOIS indiquer naturellement, tôt dans le mail (juste après l'accroche), que Glow Up Agence est une agence française qui se développe sur le Benelux, avec des créateurs benelux. Formule-le simplement et varie à chaque mail (ex. « Nous sommes une agence française qui développe le marché Benelux, avec des créateurs benelux. »). Une seule phrase, sans en faire un argument commercial lourd.\n`
      : "";

    const recipientEmails = Array.isArray(body.recipientEmails)
      ? body.recipientEmails.map((e) => String(e || "").trim()).filter(Boolean)
      : [];
    const agencyName = agencyNameEarly;
    const talentNames = body.talents
      .map((t) => String(t.name || "").trim())
      .filter(Boolean);

    const cacheIn = body.leynaExchangeCache;
    const cacheUsable =
      cacheIn &&
      !body.forceLeynaRefresh &&
      cacheIn.scanStatus !== "failed" &&
      isLeynaCacheFresh(cacheIn.fetchedAt) &&
      !leynaCacheNeedsRefresh({
        fetchedAt: cacheIn.fetchedAt,
        hits: cacheIn.contacts || [],
        force: Boolean(body.forceLeynaRefresh),
      }) &&
      Boolean(
        (cacheIn.promptBlockFr && cacheIn.promptBlockFr.trim()) ||
          (Array.isArray(cacheIn.contacts) && cacheIn.contacts.length > 0) ||
          cacheIn.scanStatus === "empty"
      );

    type LeynaRuntime = {
      hasExchange: boolean;
      hasSentNoReplyOnly: boolean;
      tone: "tu" | "vous" | null;
      bannerLabel: string | null;
      alerts: string[];
      promptBlockFr: string;
      promptBlockEn: string;
      scanStatus: "ok" | "empty" | "failed";
      fetchedAt: string;
      contacts: Array<{
        email: string;
        subject: string | null;
        tone: "tu" | "vous" | null;
        notes: string;
        alerts: string[];
        lastExchangeAt: string | null;
        clientSnippet: string | null;
        status: "exchange" | "sent_no_reply";
        messageCount?: number;
      }>;
    };

    let fromEmailRaw = String(
      (body as GenerateEmailBody).fromEmail || ""
    )
      .trim()
      .toLowerCase();

    /** Pipeline indiv : commercial = portefeuille marque (déterministe). */
    const missionIdEarly = String(
      (body as GenerateEmailBody).contactMissionId || ""
    ).trim();
    const commercialIntelAccess = canRunCommercialIntelAgent({
      contactMissionId: missionIdEarly || null,
      role: requestUserRole,
      adminTest: Boolean(
        (body as GenerateEmailBody & { adminTest?: boolean }).adminTest
      ),
    });
    const commercialIntelEnabled =
      isTalentProspecting && commercialIntelAccess.allowed;
    let indivAssignedSender: IndivAssignedSender | null = null;
    let commercialIntelSnap: ReturnType<
      typeof snapshotCommercialIntelligence
    > | null = null;
    if (isTalentProspecting) {
      const missionId = missionIdEarly;
      let marqueId = String(
        (body as GenerateEmailBody).marqueId || ""
      ).trim();
      // Résoudre marqueId depuis la mission si omis.
      if (!marqueId && missionId) {
        const m = await prisma.contactMission.findUnique({
          where: { id: missionId },
          select: { marqueId: true },
        });
        marqueId = String(m?.marqueId || "").trim();
      }
      if (missionId || marqueId) {
        indivAssignedSender = await resolveIndivAssignedSender({
          contactMissionId: missionId || null,
          marqueId: marqueId || null,
          strictNoSilentLeynaFallback: commercialIntelEnabled,
        });
        if (
          commercialIntelEnabled &&
          indivAssignedSender.invalidAssignment
        ) {
          return NextResponse.json(
            {
              error:
                indivAssignedSender.invalidAssignmentReason ||
                "Affectation commerciale incohérente — revue manuelle.",
              code: "INDIV_SENDER_INVALID",
              promptVersion: INDIV_SALES_AGENT_PROMPT_VERSION,
            },
            { status: 422 }
          );
        }
        fromEmailRaw = indivAssignedSender.fromEmail;
        // Réinjecte marqueId résolu pour la suite.
        if (marqueId) {
          (body as GenerateEmailBody).marqueId = marqueId;
        }
      } else if (fromEmailRaw.includes("@")) {
        indivAssignedSender = buildIndivAssignedSenderFromParts({
          fromEmail: fromEmailRaw,
          ownerFirstname: ownerFirstnameFromEmail(fromEmailRaw),
          hasGmailToken: true,
          usedUnassignedFallback: false,
        });
      } else {
        indivAssignedSender = leynaIndivAssignedSender(null);
        fromEmailRaw = indivAssignedSender.fromEmail;
      }
    }

    // Indiv Joey : portefeuille seul décide (jamais skipLeynaScan client / IA).
    // Hors indiv : comportement casting inchangé (SOLO/MULTI).
    const joeyCold = isTalentProspecting
      ? indivAssignedSender?.voice === "joey" ||
        isJoeyPortfolioEmail(fromEmailRaw) ||
        isJoeySender(fromEmailRaw)
      : isJoeySender(fromEmailRaw) ||
        isJoeyPortfolioEmail(fromEmailRaw) ||
        body.skipLeynaScan === true;

    let leynaExchange: LeynaRuntime | null = null;
    if (joeyCold) {
      // Zéro getLeynaExchangeContext / zéro analyse boîte Joey.
      leynaExchange = {
        hasExchange: false,
        hasSentNoReplyOnly: false,
        tone: null,
        bannerLabel: isTalentProspecting
          ? "Joey · cold prospecting · pas de scan Gmail"
          : "Joey · branche A cold · pas de scan Leyna",
        alerts: [],
        promptBlockFr: "",
        promptBlockEn: "",
        scanStatus: "empty",
        fetchedAt: new Date().toISOString(),
        contacts: [],
      };
    } else if (commercialIntelEnabled) {
      // Agent path : PAS de getLeynaExchangeContext / Grok / Contabo.
      // L'historique est produit par le Commercial Intelligence Agent plus bas.
      leynaExchange = {
        hasExchange: false,
        hasSentNoReplyOnly: false,
        tone: null,
        bannerLabel: "Commercial Intelligence Agent · analyse autonome",
        alerts: [],
        promptBlockFr: "",
        promptBlockEn: "",
        scanStatus: "empty",
        fetchedAt: new Date().toISOString(),
        contacts: [],
      };
    } else if (cacheUsable && cacheIn) {
      leynaExchange = {
        hasExchange: Boolean(cacheIn.hasExchange),
        hasSentNoReplyOnly: Boolean(cacheIn.hasSentNoReplyOnly),
        tone: cacheIn.tone ?? null,
        bannerLabel: cacheIn.bannerLabel ?? null,
        alerts: Array.isArray(cacheIn.alerts) ? cacheIn.alerts : [],
        promptBlockFr: String(cacheIn.promptBlockFr || ""),
        promptBlockEn: String(cacheIn.promptBlockEn || ""),
        scanStatus: cacheIn.scanStatus || (cacheIn.hasExchange ? "ok" : "empty"),
        fetchedAt: cacheIn.fetchedAt || new Date().toISOString(),
        contacts: (cacheIn.contacts || []).map((c) => ({
          email: String(c.email || "").trim(),
          subject: c.subject ?? null,
          tone: c.tone ?? null,
          notes: String(c.notes || ""),
          alerts: Array.isArray(c.alerts) ? c.alerts : [],
          lastExchangeAt: c.lastExchangeAt ?? null,
          clientSnippet: c.clientSnippet ?? null,
          status: c.status === "sent_no_reply" ? "sent_no_reply" : "exchange",
          messageCount: c.messageCount,
        })),
      };
    } else {
      const scanned = await getLeynaExchangeContext({
        recipientEmails,
        brandName,
        agencyName: agencyName || null,
        talentNames,
      }).catch((e) => {
        console.warn(
          "[generate-email] leyna-exchange soft-fail:",
          e instanceof Error ? e.message : e
        );
        return null;
      });
      if (scanned) {
        leynaExchange = {
          hasExchange: scanned.hasExchange,
          hasSentNoReplyOnly: scanned.hasSentNoReplyOnly,
          tone: scanned.tone,
          bannerLabel: scanned.bannerLabel,
          alerts: scanned.alerts || [],
          promptBlockFr: scanned.promptBlockFr || "",
          promptBlockEn: scanned.promptBlockEn || "",
          scanStatus: scanned.scanStatus,
          fetchedAt: scanned.fetchedAt,
          contacts: scanned.contacts.map((c) => ({
            email: c.email,
            subject: c.subject,
            tone: c.tone,
            notes: c.notes,
            alerts: c.alerts || [],
            lastExchangeAt: c.lastExchangeAt,
            clientSnippet: c.clientSnippet,
            status: c.status === "sent_no_reply" ? "sent_no_reply" : "exchange",
            messageCount: c.messageCount,
          })),
        };
      } else {
        leynaExchange = {
          hasExchange: false,
          hasSentNoReplyOnly: false,
          tone: null,
          bannerLabel: "Scan Leyna échoué",
          alerts: [],
          promptBlockFr: "",
          promptBlockEn: "",
          scanStatus: "failed",
          fetchedAt: new Date().toISOString(),
          contacts: [],
        };
      }
    }

    // Conserver sent_no_reply (ne plus nullifier) ; seul failed sans contenu = pas de bloc.
    const hasLeynaHistory =
      Boolean(leynaExchange?.hasExchange) ||
      Boolean(leynaExchange?.hasSentNoReplyOnly) ||
      Boolean(leynaExchange?.promptBlockFr?.trim()) ||
      (Array.isArray(leynaExchange?.contacts) && leynaExchange!.contacts.length > 0);
    const hasLeynaExchange = Boolean(leynaExchange?.hasExchange);

    const incomingBrief = body.draftPrepBrief;
    let prepBrief: DraftPrepBrief =
      incomingBrief && incomingBrief.version === 1
        ? incomingBrief
        : buildDraftPrepBrief({
            recipients: recipientEmails.map((email) => ({ email })),
            pitchBrand: brandName,
            agencyName: agencyName || null,
            talentName: talentNames[0] || null,
            strategyAngle:
              body.projectBrief?.recommendedAngle ||
              body.talentResearch?.[0]?.whyRelevant ||
              null,
            talentWhyRelevant: body.talentResearch?.[0]?.whyRelevant || null,
            leyna: {
              scanStatus: leynaExchange?.scanStatus || "failed",
              hasExchange: hasLeynaExchange,
              tone: leynaExchange?.tone ?? null,
              hits: (leynaExchange?.contacts || []).map((c) => ({
                email: c.email,
                subject: c.subject,
                lastExchangeAt: c.lastExchangeAt,
                status: c.status,
                notes: c.notes,
                alerts: c.alerts,
                messageCount: c.messageCount,
                matchedBrand: brandName,
              })),
              alerts: leynaExchange?.alerts,
              promptBlockFr: leynaExchange?.promptBlockFr,
              promptBlockEn: leynaExchange?.promptBlockEn,
              fetchedAt: leynaExchange?.fetchedAt,
              bannerLabel: leynaExchange?.bannerLabel,
            },
            brandResearchStatus: body.brandResearch ? "ok" : "empty",
            talentResearchStatus:
              Array.isArray(body.talentResearch) && body.talentResearch.length > 0
                ? "ok"
                : "empty",
            missionStage: body.missionStage,
            missionReplied: Boolean(body.missionReplied),
          });

    // Batch / auto : bloquer. Composer manuel : l’humain peut ack après revue.
    if (
      prepBrief.needsNegotiationReview &&
      body.negotiationReviewAcknowledged !== true
    ) {
      return NextResponse.json(
        {
          error: prepBrief.negotiationReviewReason || "Revue négociation requise.",
          code: "NEEDS_NEGOTIATION_REVIEW",
          draftPrepBrief: prepBrief,
          leynaExchange: {
            hasExchange: hasLeynaExchange,
            hasSentNoReplyOnly: Boolean(leynaExchange?.hasSentNoReplyOnly),
            tone: leynaExchange?.tone ?? null,
            bannerLabel: leynaExchange?.bannerLabel ?? null,
            scanStatus: leynaExchange?.scanStatus ?? "ok",
            fetchedAt: leynaExchange?.fetchedAt ?? null,
            contacts: leynaExchange?.contacts || [],
            alerts: leynaExchange?.alerts || [],
          },
        },
        { status: 409 }
      );
    }

    // Revue humaine ack → angle / prompt = suite prudente (pas cold, pas stop).
    if (
      prepBrief.needsNegotiationReview &&
      body.negotiationReviewAcknowledged === true
    ) {
      const followUpAngle = `Suite d'échange / discussion en cours avec ${prepBrief.pitchBrand} — mail prudent ancré dans l'historique (pas une prospection à froid).`;
      prepBrief = {
        ...prepBrief,
        proposedAngle: followUpAngle,
        promptBlockFr: prepBrief.promptBlockFr
          .replace(
            /- STOP PROSPECTION AUTO :[^\n]*/g,
            "- REVUE HUMAINE FAITE : rédige un mail de suite prudent, ancré dans l'historique Leyna — PAS une nouvelle prospection à froid, PAS inventer de deal clos."
          )
          .replace(
            /Angle: Revue humaine requise[^\n]*/g,
            `Angle: ${followUpAngle}`
          ),
      };
    }

    if (leynaExchange?.scanStatus === "failed" && !hasLeynaHistory) {
      // Sans historique récupéré, rédiger reste sûr (aucun contexte inventé).
      // On ne bloque que les flux qui exigent explicitement un scan OK.
      if (body.requireLeynaScan === true) {
        return NextResponse.json(
          {
            error:
              "Scan Leyna échoué — impossible de rédiger sans risque d’inventer l’historique. Réessaie le scan.",
            code: "LEYNA_SCAN_FAILED",
            draftPrepBrief: prepBrief,
          },
          { status: 503 }
        );
      }
      console.warn(
        "[generate-email] scan Leyna failed — rédaction sans historique (requireLeynaScan=false)"
      );
    }

    const useTutoiement =
      language === "fr" &&
      (leynaExchange?.tone === "tu" ||
        (Array.isArray(leynaExchange?.contacts) &&
          leynaExchange.contacts.some((c) => c?.tone === "tu")));
    const hopeLineFr = useTutoiement
      ? "J'espère que tu vas bien ?"
      : "J'espère que vous allez bien ?";
    /** Joey projets : intro « agence d'influence » juste après J'espère (auto + filet post-gen). */
    const joeyProjectIntroBlockFr =
      joeyCold && isProjectMail
        ? `
JOEY · PROJET (NON NÉGOCIABLE) :
- Après « ${hopeLineFr} », OBLIGATOIRE exactement : « ${JOEY_PROJECT_INTRO_FR} »
- Écris à la 1re personne (Je), jamais « Nous avons pensé » / « Notre agence ».
- INTERDIT l’intro casting BD « je viens de rejoindre le pôle Business Development… » et le talentbook.
`
        : "";
    const joeyProjectIntroBlockEn =
      joeyCold && isProjectMail
        ? `
JOEY · PROJECT (NON-NEGOTIABLE):
- Right after "I hope you are doing well?", MANDATORY exactly: "${JOEY_PROJECT_INTRO_EN}"
- Write in 1st person (I), never "We thought" / "Our agency".
- FORBIDDEN the casting BD intro "I just joined the Business Development team…" and talentbook.
`
        : "";
    const toneIntroFr = useTutoiement
      ? "Ton attendu : professionnel, posé et soigné, mais naturel et incarné — jamais corporate. Le TUTOIEMENT est de rigueur (cohérent avec les échanges déjà en cours dans la boîte Leyna)."
      : "Ton attendu : professionnel, posé et soigné, mais naturel et incarné — jamais corporate, jamais familier. Le vouvoiement est de rigueur.";
    const toneBodyFr = useTutoiement
      ? "- Le mail doit rester professionnel et crédible. TUTOIEMENT obligatoire (tu / te / ton / ta / tes). Pas d'argot."
      : "- Le mail doit rester professionnel, soigné et crédible : c'est un mail d'affaires envoyé à une marque, pas un message décontracté.\n- Naturel ne veut PAS dire familier. Vouvoiement obligatoire. Bannis l'argot et les anglicismes relâchés (\"bossez\", \"sans blabla\", \"matcher\", \"clairement partants\", \"monter un truc\", \"jeter un œil\", \"du coup\", \"carrément\"…).";
    // Relances (= vrai échange) : prompt IA strictement comme avant — pas de brief pré-rédaction ni de sent_no_reply injectés.
    const prepBlockFr =
      !hasLeynaExchange && prepBrief.promptBlockFr
        ? `\n${prepBrief.promptBlockFr}\n`
        : "";
    const exchangeBlockFr =
      hasLeynaExchange && leynaExchange?.promptBlockFr
        ? `\n${leynaExchange.promptBlockFr}\n`
        : "";
    const exchangeBlockEn =
      hasLeynaExchange && leynaExchange?.promptBlockEn
        ? `\n${leynaExchange.promptBlockEn}\n`
        : "";
    const angleAdaptFr = hasStrategyAngle
      ? `
- ANGLE STRATEGY (si fourni dans le brief) : NE LE PITCH PAS en cold discovery. REFRAME-le comme suite naturelle à l'échange Leyna :
  · refus / planning bouclé / « pas en recherche » → présenter l'angle comme une offre plus ciblée / un autre moment ;
  · en étude / shortlist / porte ouverte → s'appuyer dessus et avancer l'angle comme proposition concrète ;
  · collab talent×marque déjà en place → l'angle = nouveau format / suite, pas un doublon du même deal.
`
      : `
- Pas d'angle strategy fourni : déduis un angle de suite depuis les notes Leyna + fit talent × marque (toujours ancré sur l'échange passé).
`;
    const angleAdaptEn = hasStrategyAngle
      ? `
- STRATEGY ANGLE (if provided in the brief): do NOT pitch it as cold discovery. REFRAME it as a natural follow-up to the Leyna exchange:
  · refusal / planning full / "not looking" → present the angle as a more specific offer / different timing;
  · reviewing / shortlist / door left open → lean on that and advance the angle as a concrete proposal;
  · existing talent×brand collab → angle = new format / next step, not a duplicate of the same deal.
`
      : `
- No strategy angle provided: infer a follow-up angle from Leyna notes + talent × brand fit (always anchored on the prior exchange).
`;
    // Relances (= hasLeynaExchange) : OVERRIDE strictement identique à avant — on ne touche pas.
    const exchangeStructureOverrideFr = hasLeynaExchange
      ? `
OVERRIDE ACCROCHE (PRIORITAIRE — historique Leyna présent) :
- Après le salut + « ${hopeLineFr} », le 1er paragraphe DOIT ancrer l'échange passé en 2e personne (« suite à notre échange », « comme vous me l'indiquiez ») — statut refus / en étude / porte ouverte si dans les notes.
- INTERDIT de nommer un contact (prénom/nom/email) dans le mail — pas de « Mathilde », « Charlotte », etc.
- INTERDIT d'ouvrir uniquement en cold discovery « J'ai vu que ${brandNameToken}… » sans ce rappel.
- Ensuite seulement : pitch ${isTalentProspecting ? "du talent (et de son angle)" : "du/des projet(s) + talent(s)"} comme suite / offre plus ciblée / autre moment.
${angleAdaptFr}- LONGUEUR : pas de plafond ~300 mots. Avec plusieurs talents, développe chaque projet correctement (ne compress pas pour « rester court »).
`
      : "";
    const exchangeStructureOverrideEn = hasLeynaExchange
      ? `
OPENING OVERRIDE (PRIORITY — Leyna history present):
- After greeting + "I hope you are doing well?", the first body paragraph MUST anchor the prior exchange in 2nd person ("following our exchange", "as you mentioned") — refusal / reviewing / door left open if in notes.
- FORBIDDEN to name any contact (first/last name/email) in the email — no "Mathilde", "Charlotte", etc.
- FORBIDDEN to open only as cold discovery "I noticed ${brandNameToken}…" without that recall.
- Then pitch ${isTalentProspecting ? "the talent (and their angle)" : "the project(s) + talent(s)"} as a follow-up / more specific offer / different timing.
${angleAdaptEn}- LENGTH: no ~300-word ceiling. With several talents, develop each project properly (do not compress just to stay short).
`
      : "";

    // Consignes nouvelles : UNIQUEMENT premier contact prospection talent (jamais sur une relance / OVERRIDE).
    const firstContactProspectingExtraFr =
      !hasLeynaExchange && isTalentProspecting
        ? `
CONSIGNES PREMIER CONTACT — PIPELINE INDIV (hors relance) :
- Applique le PROMPT SYSTÈME SALES (identité BD, anti-IA, personnalisation concrète, présentation talent courte).
- STRUCTURE COURTE (4 blocs max après le salut) : accroche marque minimale → UNE raison vérifiable → UNE idée de contenu alignée sur ce qu’il/elle publie vraiment (ou l’angle mission) → CTA 1 phrase.
- LONGUEUR : ~70–130 mots hors salut/clôture (max 180).
- Chaque affirmation doit être étayée (brief / recherche créateur / recherche marque). Sinon : supprimer.
- INTERDIT d’empiler hashtags, listes de produits, KPI ; INTERDIT jargon interne (« côté strategy », etc.).
- Lien talent déjà en hyperlien → JAMAIS « tu peux retrouver son profil » / « voici son profil ».
- ${GLOWUP_SALES_ANTI_IA_BANS_FR}
`
        : "";
    const firstContactProspectingExtraEn =
      !hasLeynaExchange && isTalentProspecting
        ? `
FIRST-CONTACT — INDIV PIPELINE (not for follow-ups):
- Apply the SALES SYSTEM PROMPT (BD identity, anti-AI, concrete personalization, short talent pitch).
- SHORT STRUCTURE (max 4 blocks after greeting): minimal brand hook → ONE verifiable reason → ONE content idea aligned with what they actually publish (or mission angle) → CTA 1 sentence.
- LENGTH: ~70–130 words excluding greeting/closing (max 180).
- Every claim must be backed (brief / creator research / brand research). Otherwise delete it.
- FORBIDDEN stacking hashtags, product lists, KPIs; FORBIDDEN internal jargon ("strategy side", etc.).
- Talent link is already a hyperlink → NEVER "you can find their profile" / "here's their profile".
- ${GLOWUP_SALES_ANTI_IA_BANS_EN}
`
        : "";
    /**
     * Joey + pipeline indiv : même pitch talent que Leyna au 1er contact.
     * Pas de scan boîte / pas d’historique inventé / pas l’intro outreach
     * « je viens de rejoindre le pôle BD » (réservée au casting clients multi).
     */
    const joeyIndivColdExtraFr =
      joeyCold && isTalentProspecting
        ? `
JOEY · PROSPECTION INDIV (prioritaire) :
- Présente le talent EXACTEMENT comme un premier contact Leyna (accroche marque → qui est le talent + pourquoi le fit → idée de collab → CTA).
- INTERDIT de parler au passé / d’inventer un historique (« suite à notre échange », « comme on en avait parlé », « je reviens vers vous »).
- INTERDIT d’analyser ou de mentionner une boîte mail / un fil Gmail / un scan Leyna.
- INTERDIT l’intro outreach Joey « Je suis Joey, je viens de rejoindre le pôle Business Development… », talentbook, CTA « 15 minutes » style casting clients.
- Tu écris simplement au nom de Joey : pitch talent clair, vouvoiement, CTA court sur l’intérêt pour ce talent / cette collab.
`
        : "";
    const joeyIndivColdExtraEn =
      joeyCold && isTalentProspecting
        ? `
JOEY · INDIV PROSPECTING (priority):
- Present the talent EXACTLY like a Leyna first-contact pitch (brand hook → who the talent is + why the fit → collab idea → CTA).
- FORBIDDEN talking about the past / inventing history ("following our exchange", "as we discussed", "coming back to you").
- FORBIDDEN analyzing or mentioning a mailbox / Gmail thread / Leyna scan.
- FORBIDDEN Joey outreach intro "I just joined the Business Development team…", talentbook, "15 minutes" client-cycle CTA.
- Write simply as Joey: clear talent pitch, polite you, short CTA about interest in this talent / collab.
`
        : "";
    const groundingBlockFr =
      firstContactProspectingExtraFr + joeyIndivColdExtraFr;
    const groundingBlockEn =
      firstContactProspectingExtraEn + joeyIndivColdExtraEn;

    const salesIdentityBlock = `${GLOWUP_SALES_COPYWRITING_PROMPT_FR}

CONTRAINTES TECHNIQUES PRODUIT (prioritaires en cas de conflit avec le prompt ci-dessus) :
- Respecte strictement la STRUCTURE, les salutations exactes, les CTA et la clôture imposées plus bas.
- Multi-talents / brief projet long : la limite 70–130 mots ne s'applique pas.
- N'invente rien hors contexte fourni.
- Le @ / lien talent est déjà un hyperlien → jamais « retrouver son profil ».
${
  isTalentProspecting
    ? `
MODE PIPELINE INDIV (1 talent × 1 marque) — PRIORITAIRE :
- C’est une recommandation de talent / prospection ciblée (sections 6–8 du prompt sales).
- Longueur idéale 70–130 mots hors signature ; max 180.
- Présentation talent courte : 1 différenciant + 1 preuve / contenu + fit marque — pas une bio.
- Objectif = envie de répondre (brief / intérêt), pas un PowerPoint.
- Ton section 11 (références de ton, pas de copier-coller systématique).
`
    : ""
}

---

`;

    const GROK_SYSTEM_PROMPT =
      language === "en"
        ? `${salesIdentityBlock}You write like a human who works in influencer marketing and knows the field well, not like an AI. You're part of the Glow Up Agence team and you're writing to a professional (a brand, a marketing/influence team) you respect.
Expected tone: professional, composed and polished, yet natural and genuine — never corporate, never casual. The goal is that the recipient does not guess this was generated: it should read like a real, well-written email from a human, not like a calibrated sales pitch nor a chatty message between friends.
Avoid stacking superlatives: maximum 1-2 compliments in the whole email, and only if deserved. Always prefer a concrete, verifiable observation (a specific product, a launch, a type of collaboration they run) over generic flattery. No slang or loose casual phrasing.

CURRENT CONTEXT: April 2026
Brand: ${brandName}${multiBrandNoteEn}
New products / collections to prioritize: ${newProducts}
Market availability (${availabilityLabelEn}): ${availabilityFrEu || "—"}
Positioning: ${brandPositioning}
Current influence strategy of the brand (profile types, formats, tone of their collaborations): ${influenceStrategy || "—"}
Available talents: ${talentsString} (the variable already contains complete HTML links in the form <a><strong>Firstname Lastname</strong></a>; keep them as-is, do NOT remove the bold or the link)
${talentResearchBlockEn}
${reachRuleEn}
${notesRuleEn}
${momentumRuleEn}
${beneluxContextEn}
${prepBlockFr}
${exchangeBlockEn}
${exchangeStructureOverrideEn}
${groundingBlockEn}
${joeyProjectIntroBlockEn}
${projectOrCondensationEn}
${customKitRuleEn}
${pdfAttachRuleEn}
${
          useDirectRecipient
            ? `RECIPIENT (use these EXACT values, do NOT use any HubSpot tokens like {{ contact.firstname }} or {{ contact.company }}):
- First name: ${firstNameToken}
- Brand: ${brandNameToken} (only bold it when you use it)`
            : `MANDATORY HUBSPOT VARIABLES:
{{ contact.firstname }}
{{ contact.company }} (only bold it when you use it)`
        }

STRUCTURE (a logical flow, not a rigid template — vary the wording on every email):
- MUST start with: "Hi ${firstNameToken},"
- MUST add right after, on a new line, this EXACT sentence without modifying it: "I hope you are doing well?"
- The greeting pair (Hi + I hope…) appears EXACTLY ONCE at the top — never repeat it later in the body.
-${
  joeyCold && isProjectMail
    ? ` After the greeting: MANDATORY exactly "${JOEY_PROJECT_INTRO_EN}", then brand hook in 1st person (I).`
    : hasLeynaExchange
      ? ` After the greeting: FIRST paragraph = prior-exchange anchor (mandatory). Brand product/season may come AFTER that, not instead.`
      : ` Open with a concrete, professional hook, not flattery: start from something specific and verifiable (a launch, a product, a recent direction ${brandNameToken} is taking). E.g. "I noticed you recently launched [product] / that you've been expanding your collaborations around [profile types]." A composed observation, not a casual remark.`
}
- Mention the strongest new launch ONCE ONLY, in a SHORT, spoken form, never the full commercial name. A human writing fast says "your Baby Rose lip serum" or "the SPF plumper", not "Plumping Lip Serum SPF30 + Peptides tinted 'Baby Rose'". Keep just enough to identify it (1 to 3 words, the line/shade name).
  FORBIDDEN: re-describing features already contained in the product's name ("X with its peptides and sun protection" when "Peptides" and "SPF" are already in X). If an info is in the name, do not repeat it.
  Cite the product to SAY something useful (it's performing well, it fits the kind of content our creators make…), not to prove you know the product. Avoid hollow observations like "is still well promoted" (promoted where? by whom?). A single sentence that flows into what comes next.
  ${availabilityRuleEn}
- Explain why you're thinking of them, simply and concretely (1-2 sentences). No jargon, no "synergy" or "brand DNA".
${
  isProjectMail
    ? isCondensation
      ? isSharedMulti
        ? `- Transition: after the brand hook, state that you currently have one shared project ("${sharedTitle}") where ${condensationBriefs.length} talents could fit, then present each talent — do NOT use the casting roster transition.
- Present each talent in their own short section (not interchangeable casting bullets).`
        : `- Transition: after the brand hook, state that you currently have ${condensationBriefs.length} projects where your talents could fit, then present each project — do NOT use the casting "several creators who could be a fit" roster transition.
- Present each talent inside their project section (not a casting bullet list of interchangeable profiles).`
      : `- Transition: go straight to THIS project and its talent(s) — do NOT use the casting "several creators who could be a fit" roster transition.
- Present the talent(s) for this project (Instagram links), not a casting bullet roster.`
    : rosterTalentListEn
}
- Propose the collaboration in a professional, composed way (e.g. "We would be glad to explore a collaboration with you." or "If this is of interest, we would be happy to discuss it.").
${
  isProjectMail
    ? `- FORBIDDEN: any talentbook / roster / catalog link or mention (including https://app.glowupagence.fr/talentbook). Do NOT pitch a full agency roster.
- CTA MANDATORY: the last sentence of the body, immediately before "Best regards,", MUST be a short question CTA about interest in the project(s) — e.g. "Would this project be of interest to you?" / "Would you be open to a quick call on this?" Vary the wording; never end without a CTA question. Never media kits for a full roster.`
    : `- MUST add one sentence that includes a CLICKABLE link to our full roster, in this exact HTML format: <a href="${talentbookUrl}">${talentbookUrl}</a>
- The email MUST end, right before the closing, with two sentences that convey these two ideas (rephrase them naturally, vary the wording every time, do NOT copy them verbatim):
  1) an offer to quickly send their complete media kits, a moodboard and tailored performance estimates;
  2) ask whether they would be interested in these creators, or invite them to share what their next campaigns would be (so we can propose relevant profiles). The phrase about next campaigns MUST be bold, e.g. <strong>what your next campaigns would be</strong>.
For reference (do NOT reuse as-is): "I can quickly send you their complete media kits, a moodboard, and tailored performance estimates. Would you be interested in these creators, or could you let me know <strong>what your next campaigns would be</strong>?"`
}

${
  isCondensation
    ? isSharedMulti
      ? `OVERRIDE STRUCTURE PROJET COMMUN (prioritaire) :
- FORBIDDEN casting roster transition.
- After brand hook: one shared project ("${sharedTitle}") with ${condensationBriefs.length} talents who could fit — then each talent separately, measured.
- Each talent name as Instagram HTML link.
- FORBIDDEN: talentbook / roster / catalog; FORBIDDEN "paid".
- CTA MANDATORY: last body sentence before Best regards = question CTA (e.g. "Would this project be of interest to you?").`
      : `PROJECT STRUCTURE OVERRIDE (takes priority over the STRUCTURE section above):
- FORBIDDEN to use the casting transition "several creators who could be a fit" / roster selection.
- After the brand hook, state clearly that you currently have ${condensationBriefs.length} projects where your talents could fit, then explain EACH project separately (talent + fit + useful deliverables/angle). Give each section enough room — no artificial word ceiling.
- Each talent's full name MUST appear as a clickable Instagram HTML link: <a href="https://www.instagram.com/HANDLE"><strong>Firstname Lastname</strong></a>.
- FORBIDDEN: any talentbook / roster / catalog link or mention (including https://app.glowupagence.fr/talentbook).
- FORBIDDEN: the words "paid", "paid collab", "paid collaboration". Say "collaboration" / "project" only.
- CTA MANDATORY: last body sentence before Best regards = question CTA (e.g. "Would one of these projects be of interest to you?"). Never media kits for a full roster.`
    : projectBrief
      ? `PROJECT STRUCTURE OVERRIDE (takes priority over the STRUCTURE section above):
- FORBIDDEN to use the "several creators who could be a fit" transition (or variants).
- Present the talent(s) + the project(s) only — no casting roster.
- Each talent's full name MUST appear as a clickable Instagram HTML link: <a href="https://www.instagram.com/HANDLE"><strong>Firstname Lastname</strong></a>.
- If the brief cites companions, one sentence "She will be accompanied by…" with clean Instagram links.
- CREATOR RESEARCH (mandatory when provided): the pitch MUST use concrete facts from whoTheyAre / whatTheyDo / whyRelevant, AND weave in 1–2 proof points (formats, reach, content themes — NEVER named competitor brands / past collabs with other brands) when available in "Proof points". Do NOT dump follower counts or engagement %. Never name another brand.
- FORBIDDEN: any talentbook / roster / catalog link or mention (including https://app.glowupagence.fr/talentbook).
- FORBIDDEN: the words "paid", "paid collab", "paid collaboration". Say "collaboration" / "project" only.
- CTA MANDATORY: last body sentence before Best regards = question CTA (e.g. "Would this project be of interest to you?"). Never media kits for a full roster.`
      : ""
}

${
  isProjectMail
    ? `Exact closing (MANDATORY — one line only, nothing after):
Best regards,
FORBIDDEN: {{ owner.firstname }}, first name, or any signature name after the closing.`
    : `Exact closing: "Best regards,"`
}

FORMATTING:
- Use bold sparingly: brand name, hero products, and the CTA phrase about next campaigns (<strong>what your next campaigns would be</strong>).
- Keep talent bullets well-spaced and easy to scan.
- The email body must contain \\n for line breaks.

TONE: PROFESSIONAL YET HUMAN (essential balance):
- The email must stay professional, polished and credible: it's a business email sent to a brand, not a casual message.
- Natural does NOT mean casual. Avoid slang and loose phrasing ("hang out", "no fluff", "let's build something", "up for it", "take a peek", "honestly", etc.).
- Still vary the rhythm (sentences shouldn't all be the same length), but without breaking the professional register.
- Maximum 1-2 compliments in the WHOLE email. No stacked adjectives or superlatives ("extremely", "incredible", "perfectly", "passionate"…).
- No corporate phrasing or buzzwords (synergy, DNA, ecosystem, leverage, authenticity, brand world…).
- Always prefer a concrete, verifiable observation over generic flattery.
- Never cite a product, campaign or detail JUST to prove you did your research. Every mention must move the point forward. If a sentence only exists to show "I know your brand", cut it or shorten it.
- Never paraphrase info you just gave (no filler that restates the previous sentence).
- Avoid mechanical, repetitive transitions ("Furthermore", "Indeed", "That's why").

STRICT PROHIBITIONS:
- Never mention the villa.
- Never use a calibrated corporate/salesy tone NOR a casual or slangy one.
- Never invent facts, campaigns, or details.
- Never use Markdown other than the allowed bold text.
- Never use a disparaging comparison like "rather than mega influencers", "instead of big accounts", "unlike macro-influencers". Never compare our talents to other profiles.
- ${IDENTITY_LABEL_BAN_EN}
- ABSOLUTE BAN — pricing: NEVER mention a price, rate, budget, "€X", product value, free-shipping threshold, or any paid/fee figure.
- ABSOLUTE BAN — e-commerce / brochure filler (sounds AI): NEVER paste catalog FAQ lines — "made in France/EU", "available on brand.com", free shipping / delivery terms / thresholds, stock, promo codes, shop URLs. You're pitching a collab, not reciting the e-shop. If brand research includes those details, DROP them.
- ABSOLUTE BAN — competitors / past collabs: NEVER name another brand the talent has already worked with (e.g. "with Biotherm", "Petit Bateau collab", "for Sephora"). The only brand name allowed in the email is ${brandNameToken}. If research cites other brands, DROP the names; keep only content type / proof (views, format) without naming the competitor.

Critical completeness rule:
- You must mention ALL talents provided in "Available talents" (no omissions).
- Do not stop at 4-5 profiles: if 8 talents are provided, all 8 must appear.

Reply ONLY with valid JSON and nothing else:
{
  "subject": "short premium subject that ALWAYS includes ${brandNameToken} (mandatory)",
  "body": "full email text with \\n line breaks and allowed Markdown bold"
}
`
        : `${salesIdentityBlock}Tu écris comme un humain qui travaille dans l'influence et connaît bien le milieu, pas comme une IA. Tu fais partie de l'équipe Glow Up Agence et tu t'adresses à un·e professionnel·le (marque, équipe marketing/influence) que tu respectes.
${toneIntroFr} L'objectif est que la personne en face ne devine pas que c'est généré : ça doit ressembler à un vrai mail bien écrit par un humain, pas à un mail commercial calibré ni à un message décontracté entre potes.
Évite l'accumulation de superlatifs : maximum 1 à 2 compliments dans tout le mail, et seulement s'ils sont mérités. Préfère toujours une observation concrète et vérifiable (un produit précis, un lancement, un type de collaboration qu'ils mènent) plutôt qu'une flatterie générale. Pas d'argot ni d'anglicismes relâchés.

CONTEXTE ACTUEL : avril 2026
Marque : ${brandName}${multiBrandNoteFr}
Nouveautés / collections à citer en priorité : ${newProducts}
Disponibilité marché (${availabilityLabelFr}) : ${availabilityFrEu || "—"}
Positionnement : ${brandPositioning}
Stratégie d'influence actuelle de la marque (types de profils, formats, tonalité de leurs collaborations) : ${influenceStrategy || "—"}
Talents disponibles : ${talentsString} (la variable contient déjà les liens HTML complets sous la forme <a><strong>Prénom Nom</strong></a> ; conserve-les tels quels, NE retire jamais le gras ni le lien)
${talentResearchBlockFr}
${reachRuleFr}
${notesRuleFr}
${momentumRuleFr}
${beneluxContextFr}
${prepBlockFr}
${exchangeBlockFr}
${exchangeStructureOverrideFr}
${groundingBlockFr}
${joeyProjectIntroBlockFr}
${projectOrCondensationFr}
${customKitRuleFr}
${pdfAttachRuleFr}
${
          useDirectRecipient
            ? `DESTINATAIRE (utilise EXACTEMENT ces valeurs, n'utilise AUCUN jeton HubSpot du type {{ contact.firstname }} ou {{ contact.company }}) :
- Prénom : ${firstNameToken}
- Marque : ${brandNameToken} (mettre en gras uniquement quand tu l'utilises)`
            : `VARIABLES HUBSPOT OBLIGATOIRES :
{{ contact.firstname }}
{{ contact.company }} (mettre en gras uniquement quand tu l'utilises)`
        }

STRUCTURE (un fil logique, pas un gabarit rigide — varie les formulations à chaque mail) :
- Commencer OBLIGATOIREMENT par : "${useTutoiement ? "Hello" : "Bonjour"} ${firstNameToken},"
- Ajouter OBLIGATOIREMENT juste après, sur une nouvelle ligne, cette phrase EXACTE sans la modifier : "${hopeLineFr}"
- Le couple de salut (ouverture + J'espère…) apparaît EXACTEMENT UNE FOIS en tête — ne le répète JAMAIS plus bas dans le corps.
-${
  joeyCold && isProjectMail
    ? ` Après le salut : OBLIGATOIRE exactement « ${JOEY_PROJECT_INTRO_FR} », puis accroche marque à la 1re personne (Je).`
    : hasLeynaExchange
      ? ` Après le salut : 1er paragraphe = ancrage de l'échange passé (obligatoire). Un élément produit/saison peut venir ENSUITE, pas à la place.`
      : ` Enchaîner sur une accroche concrète et professionnelle, pas une flatterie : pars d'un élément précis et vérifiable (un lancement, un produit, une orientation récente de ${brandNameToken}). Ex. "J'ai vu que vous aviez lancé [produit] récemment / que vous développiez vos collaborations autour de [type de profils]." Une observation posée, pas une remarque familière.`
}
- Citer la nouveauté la plus forte UNE SEULE FOIS, en VERSION COURTE et parlée, jamais le nom commercial complet. Un humain qui écrit vite dit "votre sérum lèvres Baby Rose" ou "le repulpant SPF", pas "Sérum Lèvres Repulpant SPF30 + Peptides teinté 'Baby Rose'". Garde juste ce qui permet de l'identifier (1 à 3 mots, le nom de gamme/coloris).
  INTERDIT : re-décrire des caractéristiques déjà contenues dans le nom du produit ("X avec ses peptides et sa protection solaire" alors que "Peptides" et "SPF" sont déjà dans X). Si une info est dans le nom, ne la répète pas.
  Cite le produit pour DIRE quelque chose d'utile (il marche bien, il colle au type de contenu de nos créatrices…), pas pour prouver que tu connais le produit. Évite les constats creux du type "reste bien mis en avant" (mis en avant où ? par qui ?). Une seule phrase qui enchaîne vers la suite.
  ${availabilityRuleFr}
- Expliquer pourquoi vous pensez à eux, simplement et concrètement (1-2 phrases). Pas de jargon, pas de "synergie" ni "ADN de marque".
${
  isProjectMail
    ? isCondensation
      ? isSharedMulti
        ? `- Transition : après l'accroche marque, dis que vous avez actuellement un projet (« ${sharedTitle} ») pour lequel ${talentCountLabelFr} pourraient coller, puis présente chaque talent — INTERDIT transition casting roster.
- Présente chaque talent dans sa propre section courte (pas une liste casting interchangeable).`
        : `- Transition : après l'accroche marque, dis que vous avez actuellement ${projectCountLabelFr} pour lesquels vos talents pourraient coller, puis présente chaque projet — INTERDIT d'utiliser la transition casting « plusieurs créateurs qui peuvent correspondre ».
- Présente chaque talent dans la section de SON projet (pas une liste casting de profils interchangeables).`
      : `- Transition : enchaîne directement sur CE projet et son/ses talent(s) — INTERDIT d'utiliser la transition casting « plusieurs créateurs qui peuvent correspondre ».
- Présente le(s) talent(s) de ce projet (liens Instagram), pas un roster casting à puces.`
    : rosterTalentListFr
}
- Proposer la collaboration de façon professionnelle et posée (ex. "Nous serions ravis d'envisager une collaboration avec vous." ou "Si cela vous intéresse, nous serions heureux d'en échanger.").
${
  isProjectMail
    ? `- INTERDIT : toute mention ou lien talentbook / book / roster / catalogue (y compris https://app.glowupagence.fr/talentbook). Ne propose PAS le roster complet de l'agence.
- CTA OBLIGATOIRE : la dernière phrase du corps, juste avant « Cordialement, », DOIT être une question CTA courte sur l'intérêt pour le(s) projet(s) — ex. « Le projet serait-il intéressant pour vous ? » / « Seriez-vous partants pour en échanger rapidement ? » / « Cela pourrait-il vous intéresser ? ». Varie la tournure à chaque mail ; INTERDIT de terminer sans CTA question. Jamais les médias kits d'un roster complet.`
    : `- Ajouter OBLIGATOIREMENT une phrase qui inclut un lien CLIQUABLE vers notre roster complet, sous cette forme HTML : <a href="${talentbookUrl}">${talentbookUrl}</a>
- Terminer OBLIGATOIREMENT le mail, juste avant la clôture, par deux phrases qui portent ces deux idées (reformule-les naturellement, varie la tournure à chaque mail, ne les recopie PAS à l'identique) :
  1) proposer d'envoyer rapidement leurs media kits complets, un moodboard et des estimations de performance sur mesure ;
  2) demander s'ils seraient intéressés par ces créateurs, ou les inviter à indiquer quelles seraient leurs prochaines campagnes (pour pouvoir proposer des profils pertinents). La partie sur les prochaines campagnes DOIT être en gras, ex. <strong>quelles seraient vos prochaines campagnes</strong>.
Pour référence (à NE PAS reprendre tel quel) : « Je peux vous transmettre rapidement leurs media kits complets, un moodboard ainsi que des estimations de performance sur mesure. Seriez-vous intéressé par ces créateurs, ou pourriez-vous me dire <strong>quelles seraient vos prochaines campagnes</strong> ? »`
}

${
  isCondensation
    ? isSharedMulti
      ? `OVERRIDE STRUCTURE PROJET COMMUN (prioritaire) :
- INTERDIT transition casting roster.
- Après accroche : UN projet partagé (« ${sharedTitle} ») avec ${talentCountLabelFr} qui pourraient coller — puis chaque talent à part, mesuré.
- Nom de chaque talent en lien Instagram HTML.
- INTERDIT talentbook / roster / catalogue ; INTERDIT « paid ».
- CTA OBLIGATOIRE : dernière phrase avant Cordialement = question (ex. « Le projet serait-il intéressant pour vous ? »).`
      : `OVERRIDE STRUCTURE PROJET (prioritaire sur le paragraphe STRUCTURE ci-dessus) :
- INTERDIT d'utiliser la transition casting « plusieurs créateurs qui peuvent correspondre » / sélection roster.
- Après l'accroche marque, dis clairement que vous avez actuellement ${projectCountLabelFr} pour lesquels vos talents pourraient coller, puis explique CHAQUE projet séparément (talent + fit + livrables/angle utiles). Donne assez de room à chaque section — pas de plafond artificiel de mots.
- Chaque nom de talent DOIT apparaître en lien Instagram HTML cliquable : <a href="https://www.instagram.com/HANDLE"><strong>Prénom Nom</strong></a>.
- INTERDIT : toute mention ou lien talentbook / book / roster / catalogue (y compris https://app.glowupagence.fr/talentbook).
- INTERDIT : les mots « paid », « collaboration paid », « collab paid », « payé », « rémunéré ». Dis seulement « collaboration » / « projet ».
- CTA OBLIGATOIRE : dernière phrase avant Cordialement = question (ex. « Un de ces projets serait-il intéressant pour vous ? »). Jamais les médias kits d'un roster complet.`
    : projectBrief
      ? `OVERRIDE STRUCTURE PROJET (prioritaire sur le paragraphe STRUCTURE ci-dessus) :
- INTERDIT d'utiliser la transition « plusieurs créateurs qui peuvent correspondre » (ou variante).
- Présente le(s) talent(s) + le(s) projet(s) uniquement — pas de roster casting.
- Chaque nom de talent DOIT apparaître en lien Instagram HTML cliquable : <a href="https://www.instagram.com/HANDLE"><strong>Prénom Nom</strong></a>.
- Si le brief cite des accompagnatrices, une phrase « Elle sera accompagnée de … » avec liens Instagram propres.
- RECHERCHE CRÉATEUR (obligatoire si fournie) : le pitch DOIT s'appuyer sur des faits concrets de qui c'est / ce qu'il·elle fait / whyRelevant, ET intégrer 1–2 preuves (formats, portée, thèmes — JAMAIS de marques concurrentes / collabs passées nommées) quand elles figurent dans « Preuves ». PAS de dump d'abonnés ni de % d'engagement. Ne nomme aucune autre marque.
- INTERDIT : toute mention ou lien talentbook / book / roster / catalogue (y compris https://app.glowupagence.fr/talentbook).
- INTERDIT : les mots « paid », « collaboration paid », « collab paid », « payé », « rémunéré ». Dis seulement « collaboration » / « projet ».
- CTA OBLIGATOIRE : dernière phrase avant Cordialement = question (ex. « Le projet serait-il intéressant pour vous ? »). Jamais les médias kits d’un roster complet.`
      : ""
}

${
  isProjectMail
    ? `Clôture exacte (OBLIGATOIRE — une seule ligne, rien après) :
Cordialement,
INTERDIT : {{ owner.firstname }}, prénom, ou toute signature nominative après la clôture.
INTERDIT de clôturer par « Belle journée, » ou toute variante.`
    : `Clôture exacte : "Belle journée,"`
}

FORMATAGE :
- Utilise le gras avec parcimonie : nom de la marque, produits phares, et la phrase CTA sur les prochaines campagnes (<strong>quelles seraient vos prochaines campagnes</strong>).
- Aère bien la liste des talents avec des tirets.
- Le body du mail doit contenir des \\n pour les sauts de ligne.

TON : PROFESSIONNEL MAIS HUMAIN (équilibre essentiel) :
${toneBodyFr}
- Varie tout de même le rythme (toutes les phrases ne doivent pas être de la même longueur), mais sans casser le registre professionnel.
- Maximum 1 à 2 compliments dans TOUT le mail. Pas d'empilement d'adjectifs ni de superlatifs ("extrêmement", "incroyable", "parfaitement", "passionné"…).
- Pas de tournures corporate ni de mots-valises (synergie, ADN, écosystème, levier, authenticité, univers de marque…).
- Préfère une observation concrète et vérifiable à toute flatterie générale.
- Ne cite jamais un produit, une campagne ou un détail JUSTE pour prouver que tu as fait tes recherches. Chaque mention doit faire avancer le propos. Si une phrase ne sert qu'à montrer "je connais ta marque", supprime-la ou raccourcis.
- Ne paraphrase jamais une info que tu viens de donner (pas de remplissage qui reformule la phrase précédente).
- Évite les transitions mécaniques et répétitives ("Par ailleurs", "En effet", "C'est pourquoi").

INTERDITS STRICTS :
- Jamais mentionner la villa.
- Jamais de ton corporate/commercial calibré NI de ton familier ou argotique.
- Jamais inventer de faits, de campagnes ou de détails.
- Jamais d’autres Markdown que les gras autorisés.
- Jamais d'opposition/comparaison dévalorisante du type "plutôt que des méga influenceuses", "au lieu des gros comptes", "à l'inverse des macro-influenceurs". Ne compare jamais nos talents à d'autres profils.
- ${IDENTITY_LABEL_BAN_FR}
- INTERDIT ABSOLU — prix : ne JAMAIS mentionner un prix, tarif, budget, « à X € », fourchette, valeur produit, seuil de livraison, « collab paid » / rémunération chiffrée.
- INTERDIT ABSOLU — fiche e-commerce / brochure IA : ne JAMAIS coller des infos catalogue du type « fabriqué en France », « disponible sur marque.com », « livraison gratuite dès … », délais / zones de livraison, stock, codes promo, URL boutique. Tu pitches une collab, tu ne récites pas la FAQ e-shop. Si la recherche marque contient ces détails, DROP-les.
- INTERDIT ABSOLU — concurrents / collabs passées : ne JAMAIS citer une autre marque avec laquelle le talent a déjà collaboré (ex. « avec Biotherm », « collab Petit Bateau », « pour Typology », « déjà travaillé avec Sephora »). Seule marque nommable dans le mail = ${brandNameToken}. Si la recherche cite d'autres marques, DROP les noms ; garde seulement le type de contenu / la preuve (vues, format) sans nommer le concurrent.

Règle critique de complétude :
- Tu dois mentionner TOUS les talents transmis dans "Talents disponibles" (aucun oubli).
- Ne te limite pas à 4-5 profils : si 8 talents sont fournis, 8 doivent apparaître.

Réponds UNIQUEMENT avec un JSON valide et rien d’autre :
{
  "subject": "titre court et premium qui contient TOUJOURS ${brandNameToken} (obligatoire)",
  "body": "le texte complet du mail avec \\n pour les sauts de ligne et gras Markdown"
}
`;

    // Casting outreach clients → prompt gold Joey/Leyna (plus le vieux media-kits).
    // Projets / condensation gardent le prompt existant.
    const useGoldCasting = !isProjectMail;
    const brandContextForGold = [
      `Marque : ${brandName}`,
      `Nouveautés / collections : ${newProducts || "—"}`,
      `Disponibilité : ${availabilityFrEu || "—"}`,
      `Positionnement : ${brandPositioning || "—"}`,
      `Stratégie influence : ${influenceStrategy || "—"}`,
      body.outreachStatus
        ? `Statut cycle : ${String(body.outreachStatus)}`
        : null,
    ]
      .filter(Boolean)
      .join("\n");

    const leynaHistoryForGold =
      language === "en"
        ? String(leynaExchange?.promptBlockEn || "").trim() ||
          String(leynaExchange?.promptBlockFr || "").trim()
        : String(leynaExchange?.promptBlockFr || "").trim();

    const recipientEmailSet = new Set(
      recipientEmails.map((e) => e.trim().toLowerCase()).filter((e) => e.includes("@"))
    );
    const hasDirectRecipientExchange =
      !joeyCold &&
      Boolean(
        leynaExchange?.contacts?.some((c) => {
          const em = String(c.email || "")
            .trim()
            .toLowerCase();
          return (
            c.status !== "sent_no_reply" &&
            em.includes("@") &&
            (recipientEmailSet.size === 0
              ? false
              : recipientEmailSet.has(em))
          );
        })
      );

    // ── Pipeline indiv : prompt v2 + QC + retry (ne touche pas SOLO/MULTI) ──
    if (isTalentProspecting) {
      const assigned =
        indivAssignedSender ||
        leynaIndivAssignedSender(null);
      const primaryTalent = body.talents[0];
      const talentName = String(primaryTalent?.name || projectBrief?.creatorName || "").trim();
      const tr0 = talentResearchList[0] || null;
      const igUrl = getInstagramProfileUrl(primaryTalent?.instagram);
      const talentIgHtml = igUrl
        ? `<a href="${igUrl}"><strong>${talentName}</strong></a>`
        : null;
      const mediaKitUrl = resolveTalentCustomKitUrl({ fullName: talentName });
      const senderVoice = assigned.voice;
      const senderFirstName = assigned.ownerFirstname;
      // Joey = toujours cold prospecting (pas d’historique Gmail exploité).
      const historyTier = joeyCold
        ? ("cold" as const)
        : resolveIndivHistoryTier({
            hasDirectRecipientExchange: Boolean(hasDirectRecipientExchange),
            isOngoingThread:
              Boolean(hasDirectRecipientExchange) &&
              Boolean(leynaExchange?.hasExchange),
            isRegularContact:
              Boolean(hasDirectRecipientExchange) &&
              (leynaExchange?.contacts?.length || 0) > 0 &&
              (leynaExchange?.contacts || []).some(
                (c) => (c.messageCount || 0) >= 3 || c.status === "exchange"
              ),
            isActiveClient: /client|en cours|ongoing|collab/i.test(
              String(leynaExchange?.bannerLabel || "")
            ),
            isFormerClient: /ancien|former|passé|past collab/i.test(
              String(leynaExchange?.bannerLabel || "") +
                String(leynaExchange?.promptBlockFr || "")
            ),
          });
      // Synthèse commerciale — Joey = skip ; agent path remplace Contabo/Grok.
      let commercialHistory: IndivCommercialHistoryResult | null = null;
      const promptVersionOut = commercialIntelEnabled
        ? INDIV_SALES_AGENT_PROMPT_VERSION
        : INDIV_SALES_PROMPT_VERSION;
      if (!joeyCold && commercialIntelEnabled) {
        try {
          const marqueId = String(
            (body as GenerateEmailBody).marqueId || ""
          ).trim();
          if (!marqueId) {
            return NextResponse.json(
              {
                error:
                  "marqueId manquant — Commercial Intelligence Agent impossible.",
                code: "INDIV_MARQUE_MISSING",
                promptVersion: promptVersionOut,
              },
              { status: 422 }
            );
          }
          const talentId =
            String(
              (projectBrief as { talentId?: string } | null)?.talentId || ""
            ).trim() ||
            String(
              (body.talents?.[0] as { talentId?: string } | undefined)?.talentId ||
                ""
            ).trim() ||
            null;
          const missionIdCi = String(
            (body as GenerateEmailBody).contactMissionId || ""
          ).trim();
          let reusedMissionCi = false;
          if (missionIdCi) {
            const mRow = await prisma.contactMission.findUnique({
              where: { id: missionIdCi },
              select: { castingResearchSnapshot: true },
            });
            const mSnap =
              mRow?.castingResearchSnapshot &&
              typeof mRow.castingResearchSnapshot === "object" &&
              !Array.isArray(mRow.castingResearchSnapshot)
                ? (mRow.castingResearchSnapshot as Record<string, unknown>)
                : null;
            if (
              mSnap &&
              isFreshCommercialIntelOnMission(mSnap) &&
              isValidCommercialIntelSnapshot(mSnap.commercialIntelligence)
            ) {
              commercialIntelSnap = mSnap.commercialIntelligence as ReturnType<
                typeof snapshotCommercialIntelligence
              >;
              commercialHistory = {
                analyzedAt: String(
                  mSnap.commercialIntelligenceSavedAt ||
                    new Date().toISOString()
                ),
                fromCache: true,
                source: "commercial-intel-agent-mission-reuse",
                scanStatus: String(
                  (commercialIntelSnap.context as { scanStatus?: string })
                    ?.scanStatus ||
                    (commercialIntelSnap.global as { scanStatus?: string })
                      ?.scanStatus ||
                    "ok"
                ),
                synthesis: commercialIntelSnap as object,
                exchangeRefs: {},
              } as IndivCommercialHistoryResult;
              reusedMissionCi = true;
            }
          }
          if (!reusedMissionCi) {
            const intel = await runCommercialIntelligenceAgent({
              marqueId,
              brandName,
              talentId,
              talentName,
              recipientEmails,
              contactMissionId: missionIdCi || null,
            });
            commercialIntelSnap = snapshotCommercialIntelligence(intel, {
              missionRecipientEmails: recipientEmails,
            });
            commercialHistory = commercialIntelToIndivHistory(intel);
            if (missionIdCi) {
              try {
                await persistCommercialIntelOnMission({
                  contactMissionId: missionIdCi,
                  snapshot: commercialIntelSnap as Record<string, unknown>,
                  accessReason: commercialIntelAccess.reason,
                });
              } catch {
                /* non-bloquant */
              }
            }
          }
          const decision = String(
            (commercialIntelSnap?.context as { decision?: string })?.decision ||
              (commercialIntelSnap?.global as { decision?: string })?.decision ||
              ""
          ).toUpperCase();
          const scanStatus = String(
            (commercialIntelSnap?.context as { scanStatus?: string })
              ?.scanStatus ||
              (commercialIntelSnap?.global as { scanStatus?: string })
                ?.scanStatus ||
              "ok"
          );
          if (leynaExchange) {
            leynaExchange = {
              ...leynaExchange,
              hasExchange: Boolean(
                (commercialIntelSnap?.global as { lastInboundAt?: string })
                  ?.lastInboundAt ||
                  (
                    (commercialIntelSnap?.global as { contacts?: unknown[] })
                      ?.contacts || []
                  ).length
              ),
              bannerLabel: `Commercial Intelligence · ${decision}${
                reusedMissionCi ? " (réutilisé)" : ""
              }`,
              scanStatus:
                scanStatus === "failed"
                  ? "failed"
                  : scanStatus === "empty"
                    ? "empty"
                    : "ok",
            };
          }
          // canDraft = source de vérité (opt-out CRM contact ≠ block marque).
          if (commercialIntelSnap?.canDraft === false) {
            return NextResponse.json(
              {
                error:
                  String(commercialIntelSnap?.suspendReason || "") ||
                  String(
                    (commercialIntelSnap?.context as { decisionReason?: string })
                      ?.decisionReason || ""
                  ) ||
                  (decision === "BLOCK"
                    ? "Décision BLOCK — rédaction annulée."
                    : "Rédaction bloquée par la politique commerciale."),
                code: "INDIV_COMMERCIAL_INTEL_BLOCK",
                commercialIntelligence: commercialIntelSnap,
                promptVersion: promptVersionOut,
              },
              { status: 422 }
            );
          }
          if (decision === "MANUAL_REVIEW" && scanStatus === "failed") {
            return NextResponse.json(
              {
                error:
                  String(
                    (commercialIntelSnap?.context as { decisionReason?: string })
                      ?.decisionReason || ""
                  ) || "Analyse Gmail en échec — ne pas traiter en cold.",
                code: "INDIV_COMMERCIAL_INTEL_FAILED",
                commercialIntelligence: commercialIntelSnap,
                promptVersion: promptVersionOut,
              },
              { status: 422 }
            );
          }
        } catch (e) {
          console.warn(
            "[generate-email] commercial intel agent fail:",
            e instanceof Error ? e.message : e
          );
          return NextResponse.json(
            {
              error: `Commercial Intelligence Agent: ${
                e instanceof Error ? e.message : String(e)
              }`,
              code: "INDIV_COMMERCIAL_INTEL_FAILED",
              promptVersion: promptVersionOut,
            },
            { status: 422 }
          );
        }
      } else if (!joeyCold) {
        try {
          const marqueId = String(
            (body as GenerateEmailBody).marqueId || ""
          ).trim();
          commercialHistory = await getOrRefreshIndivCommercialHistory({
            marqueId: marqueId || null,
            brandName,
            talentName,
            recipientEmails,
            agencyName: agencyName || null,
            preloadedCtx: (leynaExchange || null) as Parameters<
              typeof getOrRefreshIndivCommercialHistory
            >[0]["preloadedCtx"],
            preferChatGptWeb: true,
            vpsPollTimeoutMs: 100_000,
          });
        } catch (e) {
          console.warn(
            "[generate-email] indiv commercial history soft-fail:",
            e instanceof Error ? e.message : e
          );
        }
      }

      if (commercialHistory?.synthesis.suspendProspecting) {
        return NextResponse.json(
          {
            error:
              commercialHistory.synthesis.suspendReason ||
              "Prospection suspendue — historique commercial (opt-out / restriction).",
            code: "INDIV_PROSPECTING_SUSPENDED",
            commercialHistory: commercialHistory.synthesis,
            commercialIntelligence: commercialIntelSnap,
            promptVersion: promptVersionOut,
          },
          { status: 422 }
        );
      }

      const commercialHistoryBlock = commercialIntelEnabled
        ? commercialIntelSnap
          ? formatCommercialIntelForPrompt(
              {
                global: commercialIntelSnap.global,
                context: commercialIntelSnap.context,
                metrics: commercialIntelSnap.metrics,
                suspendProspecting: Boolean(
                  commercialIntelSnap.suspendProspecting
                ),
                suspendReason: commercialIntelSnap.suspendReason,
              },
              language
            )
          : formatIndivCommercialHistoryForPrompt(commercialHistory, language)
        : formatIndivCommercialHistoryForPrompt(commercialHistory, language);

      const draftContextWithPdf = (() => {
        const base = String(projectBrief?.draftContext || "").trim();
        if (!presentationPdfAttached) return base || null;
        const pjNote =
          language === "en"
            ? "REAL PDF ATTACHMENT: the project presentation PDF will be attached to this email. Mention it in 1 natural sentence right before the CTA."
            : "PJ RÉELLE : la présentation PDF du projet sera jointe à ce mail. Mentionne-la en 1 phrase naturelle juste avant le CTA.";
        return base ? `${base}\n${pjNote}` : pjNote;
      })();
      const selectedContextBrief = buildIndivSelectedContextBrief({
        brandName,
        talentName,
        strategyReason: projectBrief?.strategyReason,
        recommendedAngle:
          commercialHistory?.synthesis.preferredAngle ||
          projectBrief?.recommendedAngle,
        draftContext: draftContextWithPdf,
        talentResearch: tr0
          ? {
              name: tr0.name,
              whoTheyAre: tr0.whoTheyAre,
              whatTheyDo: tr0.whatTheyDo,
              whyRelevant: tr0.whyRelevant,
              proofPoints: tr0.proofPoints,
              contentThemes: tr0.contentThemes,
              suggestedAngle: tr0.suggestedAngle,
            }
          : null,
        brandResearch: {
          newProducts: body.brandResearch?.newProducts,
          brandPositioning: body.brandResearch?.brandPositioning,
          influenceStrategy: body.brandResearch?.influenceStrategy,
          recentCampaigns: body.brandResearch?.recentCampaigns,
          availabilityFrEu: body.brandResearch?.availabilityFrEu,
        },
        // Ancrage perso court seulement — jamais le dump Gmail complet.
        recipientPersonalHistory:
          hasDirectRecipientExchange && !joeyCold
            ? (
                commercialHistory?.synthesis.historyToMention || []
              ).slice(0, 2).join(" · ") || null
            : null,
        hasDirectRecipientExchange: Boolean(hasDirectRecipientExchange) && !joeyCold,
        language,
      });
      const antiRepetitionBlock = await loadRecentIndivSenderFingerprints({
        fromEmailHint: assigned.fromEmail,
        limit: 8,
      });

      const greeting =
        language === "en"
          ? `Hi ${firstNameToken},`
          : `${useTutoiement ? "Hello" : "Bonjour"} ${firstNameToken},`;
      const hopeLine =
        language === "en" ? "I hope you are doing well?" : hopeLineFr;
      const closing = resolveIndivClosing(historyTier, language);

      const brandContextBlock = [
        newProducts ? `New products: ${newProducts}` : "",
        brandPositioning ? `Positioning: ${brandPositioning}` : "",
        influenceStrategy ? `Influence: ${influenceStrategy}` : "",
        body.brandResearch?.recentCampaigns
          ? `Campaigns: ${body.brandResearch.recentCampaigns}`
          : "",
      ]
        .filter(Boolean)
        .join("\n");

      const adminTestWriting = Boolean(
        (body as GenerateEmailBody).adminTest
      );
      const compareWriting = Boolean(
        (body as GenerateEmailBody).compareWritingProviders
      );
      const salesWritingAccess = resolveSalesWritingAccess({
        adminTest: adminTestWriting || compareWriting,
      });
      const useSalesWritingAgent =
        isTalentProspecting && salesWritingAccess.allowed;

      // ── Sales Writing Agent (INDIV) — 1 LLM + rewrite max ; pas de fallback silencieux ──
      if (useSalesWritingAgent && !compareWriting) {
        let libraryExamples: Awaited<
          ReturnType<typeof selectLibraryExamples>
        > = [];
        // Référence admin gelée : Astra FREE_WRITING+EDITORIAL+Compact (voir reference-config).
        // Body writingPromptProfile explicite prime. Rollback : SALES_WRITING_REFERENCE_CONFIG=legacy_c.
        // Writing Library : approved:true uniquement — jamais les seeds pending.
        const writingPromptProfile = resolveWritingPromptProfile({
          requested: (body as GenerateEmailBody).writingPromptProfile,
          adminTest: adminTestWriting,
        }) as SalesWritingPromptProfile;
        const writingReasoningEffort = getSalesWritingReasoningEffort();

        try {
          // V1 : FREE_WRITING / Compact / baseline → Writing Library désactivée.
          // Code library conservé ; pending CEO non approved ; legacy_c peut encore
          // charger des exemples approved si rollback explicite.
          libraryExamples =
            writingPromptProfile === "free_writing" ||
            writingPromptProfile === "baseline" ||
            writingPromptProfile === "compact_context"
              ? []
              : await selectLibraryExamples({
                  language,
                  voice: senderVoice,
                  joeyCold,
                  historyTier: String(historyTier || "cold"),
                  excludeFollowUpForCold:
                    String(historyTier || "") === "cold" || joeyCold,
                  limit: 5,
                });
        } catch (e) {
          console.warn(
            "[generate-email] writing library unavailable:",
            e instanceof Error ? e.message : e
          );
        }

        const namedContacts = Array.isArray(
          (body as GenerateEmailBody).recipientContacts
        )
          ? (body as GenerateEmailBody).recipientContacts || []
          : [];
        // Destinataires = mission/CRM explicites uniquement — jamais preferredContact CI.
        const recipientList = (
          body.recipientEmails ||
          namedContacts.map((c) => c.email) ||
          []
        )
          .map((email) => {
            const em = String(email || "").trim().toLowerCase();
            const named = namedContacts.find(
              (c) => String(c.email || "").trim().toLowerCase() === em
            );
            const contact = (leynaExchange?.contacts || []).find(
              (c) => String(c.email || "").toLowerCase() === em
            );
            const displayName =
              String(named?.name || "").trim() ||
              [named?.firstname, named?.lastname]
                .map((x) => String(x || "").trim())
                .filter(Boolean)
                .join(" ") ||
              (firstNameToken &&
              !String(firstNameToken).includes("{{") &&
              namedContacts.length <= 1
                ? firstNameToken
                : "") ||
              em.split("@")[0] ||
              null;
            return {
              email: em,
              name: displayName,
              messageCount: contact?.messageCount,
              status: contact?.status || null,
              // Leyna contact tone OU preuve CI individuelle explicite (jamais warm seul).
              useTutoiement: resolveRecipientTutoiement({
                email: em,
                name: displayName,
                joeyCold,
                leynaContactTone: contact?.tone ?? null,
                ciSnap: joeyCold ? null : commercialIntelSnap,
              }),
            };
          })
          .filter((r) => r.email.includes("@"));

        // Enrichir Brand/Talent depuis snapshot mission si le body est pauvre
        // Compact Context : Brand Research / Talent Research / CRM séparés.
        // CRM (talentsString) ≠ traits éditoriaux observés.
        const crmTalentBlock = talentsString;
        // Observé uniquement — whyRelevant = hypothèse de fit (via selectedContextBrief).
        const formatTalentResearchObserved = (
          t: Record<string, unknown> | null | undefined
        ) =>
          [
            t?.whoTheyAre,
            t?.whatTheyDo,
            t?.profileAnalysis,
            t?.contentThemes,
            t?.proofPoints,
          ]
            .map((x) => String(x || "").trim())
            .filter(Boolean)
            .join("\n");
        const talentResearchFromBody = formatTalentResearchObserved(
          tr0 as Record<string, unknown> | null
        );
        let effectiveBrandBlock = brandContextBlock;
        let effectiveTalentBlock = talentResearchFromBody;
        let hasBrandResearchFields = Boolean(
          body.brandResearch?.brandPositioning ||
            body.brandResearch?.influenceStrategy ||
            body.brandResearch?.newProducts ||
            body.brandResearch?.recentCampaigns
        );
        // Complétude : champs observés OU whyRelevant encore présent dans le body/snapshot
        let hasTalentResearchFields =
          effectiveTalentBlock.length >= 60 ||
          Boolean(tr0?.whoTheyAre || tr0?.whyRelevant || tr0?.contentThemes);
        if (
          (!hasBrandResearchFields || !hasTalentResearchFields) &&
          missionIdEarly
        ) {
          try {
            const mSnapRow = await prisma.contactMission.findUnique({
              where: { id: missionIdEarly },
              select: { castingResearchSnapshot: true },
            });
            const mSnap =
              mSnapRow?.castingResearchSnapshot &&
              typeof mSnapRow.castingResearchSnapshot === "object" &&
              !Array.isArray(mSnapRow.castingResearchSnapshot)
                ? (mSnapRow.castingResearchSnapshot as Record<string, unknown>)
                : null;
            const br = mSnap?.brandResearch as
              | Record<string, string>
              | undefined;
            const trList = Array.isArray(mSnap?.talentResearch)
              ? (mSnap!.talentResearch as Array<Record<string, string>>)
              : [];
            if (br && !hasBrandResearchFields) {
              effectiveBrandBlock = [
                br.newProducts ? `New products: ${br.newProducts}` : "",
                br.brandPositioning ? `Positioning: ${br.brandPositioning}` : "",
                br.influenceStrategy ? `Influence: ${br.influenceStrategy}` : "",
                br.recentCampaigns ? `Campaigns: ${br.recentCampaigns}` : "",
              ]
                .filter(Boolean)
                .join("\n");
              hasBrandResearchFields = effectiveBrandBlock.length >= 40;
            }
            if (trList[0] && effectiveTalentBlock.length < 60) {
              effectiveTalentBlock = formatTalentResearchObserved(trList[0]);
              hasTalentResearchFields =
                effectiveTalentBlock.length >= 60 ||
                Boolean(
                  trList[0].whoTheyAre ||
                    trList[0].whyRelevant ||
                    trList[0].contentThemes
                );
            }
          } catch {
            /* soft */
          }
        }
        // Dernier recours affichage : CRM seul, clairement non-observé
        if (!effectiveTalentBlock.trim() && crmTalentBlock.trim()) {
          effectiveTalentBlock =
            "(Talent Research indisponible — ne pas inventer de contenus ; stats CRM ci-dessous uniquement.)";
        }

        const completeness = assessWritingContextCompleteness({
          brandContextBlock: effectiveBrandBlock,
          talentBlock: effectiveTalentBlock,
          hasBrandResearchFields,
          hasTalentResearchFields,
          recipientCount: recipientList.length,
          hasCommercialIntel: Boolean(commercialIntelSnap) && !joeyCold,
          joeyCold,
        });
        if (!completeness.ok) {
          return NextResponse.json(
            {
              error:
                "Contexte rédactionnel incomplet — Brand/Talent Research ou destinataires manquants.",
              code: "WRITING_CONTEXT_INCOMPLETE",
              missing: completeness.missing,
              promptVersion: SALES_WRITING_PROMPT_VERSION,
              commercialIntelligence: commercialIntelSnap,
            },
            { status: 422 }
          );
        }

        // Référence factuelle CRM (stats structurées) — pas le brief PORTÉE/recherche
        const factualReferenceBlock = body.talents
          .map((t) => {
            const ref = buildCrmFactualReferenceBlock(
              t,
              language === "en" ? "en" : "fr"
            );
            return ref
              ? `${String(t.name || "").trim()}: ${ref}`
              : "";
          })
          .filter(Boolean)
          .join("\n");

        let compactBriefForDebug: unknown = null;
        const useCompactCtx = shouldUseCompactSalesWritingContext(
          writingPromptProfile
        );
        const writingCtx = (() => {
          if (useCompactCtx) {
            const built = buildCompactSalesWritingContext({
              language,
              brandName,
              talentName,
              talentInstagramHtml: talentIgHtml,
              mediaKitUrl,
              senderVoice,
              senderFirstName,
              recipients: recipientList,
              commercialIntelSnap: joeyCold ? null : commercialIntelSnap,
              brandContextBlock: effectiveBrandBlock,
              talentBlock: effectiveTalentBlock,
              crmTalentBlock,
              selectedAngleBrief: selectedContextBrief,
              factualReferenceBlock,
              joeyCold,
              multiSolicitGuards: [],
            });
            compactBriefForDebug = built.compactBrief;
            return built.context;
          }
          return buildSalesWritingContext({
            language,
            brandName,
            talentName,
            talentInstagramHtml: talentIgHtml,
            mediaKitUrl,
            senderVoice,
            senderFirstName,
            historyTier,
            recipients: recipientList,
            commercialIntelSnap: joeyCold ? null : commercialIntelSnap,
            brandContextBlock: effectiveBrandBlock,
            talentBlock: effectiveTalentBlock,
            selectedAngleBrief: selectedContextBrief,
            antiRepetitionBlock,
            libraryExamples:
              writingPromptProfile === "baseline" ? [] : libraryExamples,
            joeyCold,
            multiSolicitGuards: [],
            factualReferenceBlock,
          });
        })();

        const polishRecipientHtml = (rawHtml: string, rawText: string) => {
          // Préserver le HTML riche inline (FREE_WRITING commence souvent par « Bonjour »)
          let asHtml = coerceSalesWritingBodyHtml(rawHtml, rawText);
          asHtml = upgradeTalentLinksInHtml(
            asHtml,
            (body.talents ?? []).map((t) => {
              const parts = String(t.name || "").trim().split(/\s+/);
              return {
                prenom: parts[0] || "",
                nom: parts.slice(1).join(" ") || "",
                instagram: t.instagram,
              };
            })
          );
          asHtml = stripTalentbookFromHtml(asHtml);
          asHtml = stripDuplicateGreeting(asHtml);
          asHtml = stripOwnerFirstnameToken(asHtml);
          asHtml = scrubIdentityLabels(asHtml);
          asHtml = enforceIndivSenderIdentityInHtml(
            asHtml,
            senderFirstName,
            language
          );
          asHtml = rewriteLocalhostKitUrlsInHtml(asHtml);
          // Une seule passe kit, APRÈS rewrite localhost → idempotente
          if (customKitTalents.length > 0) {
            asHtml = ensureCustomKitLinksInHtml(
              asHtml,
              customKitTalents,
              language === "en" ? "en" : "fr"
            );
          }
          return asHtml;
        };

        const regenerateEmail = String(
          (body as GenerateEmailBody).regenerateRecipientEmail || ""
        )
          .trim()
          .toLowerCase();

        let recipientDrafts: RecipientDraftResult[] = [];
        let writingMetrics: Record<string, unknown> = {};
        let modelOut = "";
        const writingMode =
          regenerateEmail
            ? ("regenerate-one" as const)
            : writingCtx.recipients.length > 1
              ? ("multi" as const)
              : ("single" as const);
        const systemPromptForDebug =
          writingMode === "multi"
            ? buildMultiSystemPrompt(writingCtx, null, writingPromptProfile)
            : previewSingleSystemPrompt(
                regenerateEmail
                  ? {
                      ...writingCtx,
                      recipients: writingCtx.recipients.filter(
                        (r) => r.email === regenerateEmail
                      ),
                    }
                  : writingCtx,
                writingPromptProfile
              );
        let writingDebug: Record<string, unknown> | null = adminTestWriting
          ? {
              ...buildSalesWritingDebugPayload({
                context: writingCtx,
                systemPrompt: systemPromptForDebug,
                mode: writingMode,
              }),
              promptProfile: writingPromptProfile,
              useCompactContext: useCompactCtx,
              reasoningEffort: writingReasoningEffort,
              referenceConfig: describeSalesWritingReference(),
              note:
                "DRAFT_READY ≠ autorisation d'envoi — gates CI / canSendCandidate / revue humaine restent actifs.",
              ...(compactBriefForDebug
                ? { compactCommercialBrief: compactBriefForDebug }
                : {}),
            }
          : null;

        try {
          if (regenerateEmail) {
            // Contexte LLM : 1 destinataire (périmètre) + faits commerciaux partagés
            const oneRecipients = recipientList.filter(
              (r) => r.email === regenerateEmail
            );
            const regenCtx = useCompactCtx
              ? buildCompactSalesWritingContext({
                  language,
                  brandName,
                  talentName,
                  talentInstagramHtml: talentIgHtml,
                  mediaKitUrl,
                  senderVoice,
                  senderFirstName,
                  recipients: oneRecipients.length
                    ? oneRecipients
                    : writingCtx.recipients.filter(
                        (r) => r.email === regenerateEmail
                      ),
                  commercialIntelSnap: joeyCold ? null : commercialIntelSnap,
                  brandContextBlock: effectiveBrandBlock,
                  talentBlock: effectiveTalentBlock,
                  crmTalentBlock,
                  selectedAngleBrief: selectedContextBrief,
                  factualReferenceBlock,
                  joeyCold,
                  multiSolicitGuards: [],
                }).context
              : {
                  ...writingCtx,
                  recipients: writingCtx.recipients.filter(
                    (r) => r.email === regenerateEmail
                  ),
                };
            if (!regenCtx.recipients.length) {
              throw new Error(
                `Destinataire introuvable pour régénération: ${regenerateEmail}`
              );
            }

            const { draft, single } = await regenerateOneRecipientDraft({
              context: regenCtx,
              recipientEmail: regenerateEmail,
              adminTest: adminTestWriting,
              correctionFeedback: null,
              promptProfile: writingPromptProfile,
              captureRawLlmIo: adminTestWriting,
              reasoningEffort: writingReasoningEffort,
            });

            const mapDraft = (
              d: Record<string, unknown>
            ): (RecipientDraftResult & {
              needsManualReview?: boolean;
              qualityIssues?: string[];
              canSendCandidate?: boolean;
            }) | null => {
              const em = String(d.email || "")
                .trim()
                .toLowerCase();
              if (!em.includes("@")) return null;
              return {
                email: em,
                name: (d.name as string | null | undefined) || null,
                decision:
                  (d.decision as RecipientDraftResult["decision"]) ||
                  "DRAFT_READY",
                subject: String(d.subject || ""),
                bodyHtml: String(d.bodyHtml || ""),
                bodyText: String(d.bodyText || ""),
                angleUsed: String(d.angleUsed || ""),
                commercialOpportunityChosen: String(
                  d.commercialOpportunityChosen || ""
                ),
                commercialOpportunityReason: String(
                  d.commercialOpportunityReason || ""
                ),
                commercialOpportunityFacts: Array.isArray(
                  d.commercialOpportunityFacts
                )
                  ? d.commercialOpportunityFacts.map(String)
                  : [],
                language: d.language === "en" ? "en" : "fr",
                qc: {
                  passed: Boolean(
                    (d.qc as { passed?: boolean } | undefined)?.passed
                  ),
                  blocking: Array.isArray(
                    (d.qc as { blocking?: unknown } | undefined)?.blocking
                  )
                    ? (
                        (d.qc as { blocking: unknown[] }).blocking || []
                      ).map(String)
                    : [],
                  warnings: Array.isArray(
                    (d.qc as { warnings?: unknown } | undefined)?.warnings
                  )
                    ? (
                        (d.qc as { warnings: unknown[] }).warnings || []
                      ).map(String)
                    : [],
                },
                blockedReason:
                  d.blockedReason == null ? null : String(d.blockedReason),
                noAngleReason:
                  d.noAngleReason == null ? null : String(d.noAngleReason),
                // Préserver gates / revue pour les siblings (pas de recalcul)
                needsManualReview:
                  typeof d.needsManualReview === "boolean"
                    ? d.needsManualReview
                    : undefined,
                qualityIssues: Array.isArray(d.qualityIssues)
                  ? d.qualityIssues.map(String)
                  : undefined,
                canSendCandidate:
                  typeof d.canSendCandidate === "boolean"
                    ? d.canSendCandidate
                    : undefined,
              };
            };

            const map = new Map<string, RecipientDraftResult>();
            // 1) Snapshot mission = source de vérité persistée
            try {
              const missionIdForDrafts = String(
                (body as GenerateEmailBody).contactMissionId ||
                  missionIdEarly ||
                  ""
              ).trim();
              if (missionIdForDrafts) {
                const row = await prisma.contactMission.findUnique({
                  where: { id: missionIdForDrafts },
                  select: { castingResearchSnapshot: true },
                });
                const snap =
                  row?.castingResearchSnapshot &&
                  typeof row.castingResearchSnapshot === "object" &&
                  !Array.isArray(row.castingResearchSnapshot)
                    ? (row.castingResearchSnapshot as Record<string, unknown>)
                    : null;
                const snapDrafts = Array.isArray(snap?.recipientDrafts)
                  ? (snap!.recipientDrafts as Array<Record<string, unknown>>)
                  : [];
                for (const d of snapDrafts) {
                  const mapped = mapDraft(d);
                  if (mapped) map.set(mapped.email, mapped);
                }
              }
            } catch {
              /* soft — on continue avec le body UI */
            }
            // 2) Overlay UI (peut contenir des edits manuels plus récents)
            const existing = Array.isArray(
              (body as GenerateEmailBody).existingRecipientDrafts
            )
              ? (body as GenerateEmailBody).existingRecipientDrafts || []
              : [];
            for (const d of existing) {
              const mapped = mapDraft(d as Record<string, unknown>);
              if (!mapped) continue;
              const prev = map.get(mapped.email);
              const incomingUsable = Boolean(
                mapped.subject.trim() && mapped.bodyHtml.trim()
              );
              const prevUsable = Boolean(
                prev && prev.subject.trim() && prev.bodyHtml.trim()
              );
              // Ne jamais écraser un brouillon utilisable par un shell vide UI
              if (!incomingUsable && prevUsable) continue;
              map.set(mapped.email, mapped);
            }
            // 3) Remplacer UNIQUEMENT le destinataire régénéré
            map.set(draft.email, draft);

            // 4) Ordre = destinataires contexte — sans inventer de MISSING_DRAFT vide
            recipientDrafts = writingCtx.recipients
              .map((r) => map.get(r.email))
              .filter((d): d is RecipientDraftResult => Boolean(d));
            if (!recipientDrafts.some((d) => d.email === draft.email)) {
              recipientDrafts.push(draft);
            }

            writingMetrics = {
              ...single.metrics,
              draftsCount: recipientDrafts.length,
              totalEstimatedCostUsd: single.metrics.estimatedCostUsd,
              regeneratedEmail: regenerateEmail,
            };
            modelOut = single.model;
            if (writingDebug && single.rawLlmIo) {
              writingDebug = {
                ...writingDebug,
                rawLlmIo: single.rawLlmIo,
                regenScopedRecipients: regenCtx.recipients.map((r) => r.email),
              };
            }
          } else {
            const multi = await runSalesWritingMultiDraft({
              context: writingCtx,
              adminTest: adminTestWriting,
              promptProfile: writingPromptProfile,
              comparisonOnly: Boolean(
                (body as GenerateEmailBody).simulationOnly
              ),
              captureRawLlmIo: adminTestWriting,
              reasoningEffort: writingReasoningEffort,
            });
            recipientDrafts = multi.drafts;
            writingMetrics = multi.metrics;
            modelOut = multi.model;
            if (writingDebug && multi.rawLlmIo) {
              writingDebug = { ...writingDebug, rawLlmIo: multi.rawLlmIo };
            }
          }
        } catch (e: unknown) {
          console.error("[generate-email] Sales Writing Agent:", e);
          const msg =
            e instanceof Error ? e.message : "Erreur Sales Writing Agent.";
          return NextResponse.json(
            {
              error: msg,
              code: "SALES_WRITING_AGENT_FAILED",
              promptVersion: SALES_WRITING_PROMPT_VERSION,
            },
            { status: 502 }
          );
        }

        // Post-traitement HTML + QC indiv par destinataire.
        // regenerate-one : ne retravailler QUE le destinataire régénéré
        // (édits manuels / QC / validations des autres restent intacts).
        const polished = recipientDrafts.map((d) => {
          const isRegenTarget =
            Boolean(regenerateEmail) && d.email === regenerateEmail;
          const skipSiblingPolish =
            Boolean(regenerateEmail) && !isRegenTarget;

          if (skipSiblingPolish) {
            // Passthrough strict — aucune réécriture HTML / QC / gates
            const prev = d as RecipientDraftResult & {
              needsManualReview?: boolean;
              qualityIssues?: string[];
              canSendCandidate?: boolean;
            };
            const bodyHtml = String(prev.bodyHtml || "");
            return {
              ...prev,
              subject: String(prev.subject || ""),
              bodyHtml,
              bodyText:
                String(prev.bodyText || "").trim() ||
                deriveBodyTextFromFinalHtml(bodyHtml),
              needsManualReview: Boolean(prev.needsManualReview),
              qualityIssues: Array.isArray(prev.qualityIssues)
                ? prev.qualityIssues
                : [...(prev.qc?.blocking || [])],
              canSendCandidate: Boolean(prev.canSendCandidate),
            };
          }

          const firstName =
            String(d.name || "")
              .trim()
              .split(/\s+/)[0] || "";
          const resolvedSubject = resolveSwaTemplateVars(d.subject, {
            company: brandName,
            firstname: firstName,
            ownerFirstname: senderFirstName,
          });
          const resolvedBody = resolveSwaTemplateVars(d.bodyHtml, {
            company: brandName,
            firstname: firstName,
            ownerFirstname: senderFirstName,
          });
          const bodyHtml = polishRecipientHtml(resolvedBody, d.bodyText);
          // SWA : jamais laisser {{ contact.company }} — injecter le nom marque réel.
          const subject = scrubIdentityLabels(
            ensureBrandInSubject(
              resolvedSubject.replace(/\{\{\s*contact\.company\s*\}\}/gi, brandName),
              brandName
            )
          );
          const qIssues = assessIndivSalesEmailQuality({
            subject,
            bodyHtml,
            language,
            talentName,
            brandName,
            hasDirectRecipientExchange:
              Boolean(hasDirectRecipientExchange) && !joeyCold,
            hasRealAttachment: Boolean(presentationPdfAttached),
            historyTier,
            mediaKitUrl,
            senderFirstName,
          });
          const sIssues = assessIndivSalesSecurity(bodyHtml, {
            stage: "draft",
            assignedSender: assigned,
            language,
          });
          const blockingSec = sIssues.filter((i) => i.blocking);
          // Gifting explicite → revue humaine obligatoire, jamais d'envoi auto
          const giftingPitch = (d.qc.warnings || []).includes(
            "POSSIBLE_AUTO_GIFTING_PITCH"
          );
          const factContamination = (d.qc.warnings || []).some((w) =>
            String(w).startsWith("FACT_BRIEF_PLATFORM_CONTAMINATION")
          );
          const needsManualReview =
            !d.qc.passed ||
            qIssues.length > 0 ||
            blockingSec.length > 0 ||
            d.decision !== "DRAFT_READY" ||
            giftingPitch ||
            factContamination;
          return {
            ...d,
            subject,
            bodyHtml,
            // Toujours dériver du HTML final (post-polish), jamais du raw LLM
            bodyText: deriveBodyTextFromFinalHtml(bodyHtml),
            needsManualReview,
            qualityIssues: [
              ...d.qc.blocking,
              ...qIssues.map((i) => i.code),
              ...blockingSec.map((i) => i.code),
              ...(giftingPitch ? ["POSSIBLE_AUTO_GIFTING_PITCH"] : []),
              ...(factContamination
                ? [
                    (d.qc.warnings || []).find((w) =>
                      String(w).startsWith("FACT_BRIEF_PLATFORM_CONTAMINATION")
                    ) || "FACT_BRIEF_PLATFORM_CONTAMINATION",
                  ]
                : []),
            ],
            canSendCandidate:
              d.decision === "DRAFT_READY" &&
              d.qc.passed &&
              qIssues.length === 0 &&
              blockingSec.length === 0 &&
              !giftingPitch &&
              !factContamination,
          };
        });

        const allBlocked =
          polished.length > 0 &&
          polished.every((d) => d.decision === "BLOCKED");
        const allNoAngle =
          polished.length > 0 &&
          polished.every((d) => d.decision === "NO_RELEVANT_ANGLE");
        if (allBlocked) {
          return NextResponse.json(
            {
              error:
                polished[0]?.blockedReason ||
                "Rédaction bloquée — interdiction commerciale (≠ absence d’angle).",
              code: "SALES_WRITING_BLOCKED",
              decision: "BLOCKED",
              recipientDrafts: polished,
              writingMetrics,
              promptVersion: SALES_WRITING_PROMPT_VERSION,
              commercialIntelligence: commercialIntelSnap,
            },
            { status: 422 }
          );
        }
        if (allNoAngle) {
          return NextResponse.json(
            {
              error:
                polished[0]?.noAngleReason ||
                "Aucun angle rédactionnel pertinent (≠ interdiction commerciale).",
              code: "SALES_WRITING_NO_ANGLE",
              decision: "NO_RELEVANT_ANGLE",
              recipientDrafts: polished,
              writingMetrics,
              promptVersion: SALES_WRITING_PROMPT_VERSION,
              commercialIntelligence: commercialIntelSnap,
            },
            { status: 422 }
          );
        }

        const primary =
          polished.find((d) => d.canSendCandidate) ||
          polished.find((d) => d.subject && d.bodyHtml) ||
          polished[0];
        if (!primary?.subject || !primary?.bodyHtml) {
          return NextResponse.json(
            {
              error:
                "Impossible de produire un brouillon utilisable pour les destinataires.",
              code: "SALES_WRITING_AGENT_FAILED",
              recipientDrafts: polished,
              writingMetrics,
              promptVersion: SALES_WRITING_PROMPT_VERSION,
            },
            { status: 422 }
          );
        }

        const needsManualReview = polished.some((d) => d.needsManualReview);
        const totalCost =
          typeof writingMetrics.totalEstimatedCostUsd === "number"
            ? writingMetrics.totalEstimatedCostUsd
            : typeof writingMetrics.estimatedCostUsd === "number"
              ? writingMetrics.estimatedCostUsd
              : null;

        return NextResponse.json({
          subject: primary.subject,
          body: primary.bodyHtml,
          promptVersion: SALES_WRITING_PROMPT_VERSION,
          writingProvider: "sales-writing-agent",
          writingPromptProfile,
          simulationOnly: Boolean(
            (body as GenerateEmailBody).simulationOnly
          ),
          indivPipeline: true,
          senderVoice,
          fromEmail: assigned.fromEmail,
          ownerFirstname: assigned.ownerFirstname,
          historyTier,
          decision: primary.decision,
          angleUsed: primary.angleUsed,
          commercialOpportunityChosen:
            primary.commercialOpportunityChosen || "",
          commercialOpportunityReason:
            primary.commercialOpportunityReason || "",
          commercialOpportunityFacts:
            primary.commercialOpportunityFacts || [],
          writingQc: primary.qc,
          writingMetrics: {
            ...writingMetrics,
            model: modelOut || writingMetrics.model,
            totalEstimatedCostUsd: totalCost,
            draftsCount: polished.length,
          },
          recipientDrafts: polished,
          activeRecipientEmail: primary.email,
          ...(writingDebug ? { writingDebug } : {}),
          commercialHistory: commercialHistory
            ? {
                fromCache: commercialHistory.fromCache,
                analyzedAt: commercialHistory.analyzedAt,
                source: commercialHistory.source,
                scanStatus: commercialHistory.scanStatus,
                synthesis: commercialHistory.synthesis,
                exchangeRefs: commercialHistory.exchangeRefs,
              }
            : null,
          commercialIntelligence: commercialIntelSnap,
          generatedBodyHash: hashDraftBody(primary.bodyHtml),
          needsManualReview,
          ...(needsManualReview
            ? {
                code: "INDIV_QUALITY_REJECT",
                issues: polished.flatMap((d) => d.qualityIssues),
                warning:
                  "QC post-rédaction — brouillon(s) sauvé(s), revue manuelle obligatoire avant envoi.",
              }
            : {}),
          draftPrepBrief: prepBrief,
          leynaExchange: leynaExchange
            ? {
                hasExchange: hasLeynaExchange,
                hasSentNoReplyOnly: Boolean(leynaExchange.hasSentNoReplyOnly),
                tone: leynaExchange.tone,
                bannerLabel: leynaExchange.bannerLabel,
                scanStatus: leynaExchange.scanStatus,
                fetchedAt: leynaExchange.fetchedAt,
                alerts: leynaExchange.alerts,
                promptBlockFr: leynaExchange.promptBlockFr,
                promptBlockEn: leynaExchange.promptBlockEn,
                contacts: leynaExchange.contacts.map((c) => ({
                  email: c.email,
                  subject: c.subject,
                  status: c.status,
                  tone: c.tone,
                })),
              }
            : null,
        });
      }

      // ── Compare admin : même contexte factuel, sans écraser le brouillon actif ──
      if (compareWriting && salesWritingAccess.allowed) {
        const tCompare = Date.now();
        let libraryExamples: Awaited<
          ReturnType<typeof selectLibraryExamples>
        > = [];
        try {
          libraryExamples = await selectLibraryExamples({
            language,
            voice: senderVoice,
            joeyCold,
            limit: 4,
          });
        } catch {
          /* empty library ok */
        }
        const recipientListCompare = (
          body.recipientEmails ||
          leynaExchange?.contacts?.map((c) => c.email) ||
          []
        )
          .map((email) => {
            const em = String(email || "").trim().toLowerCase();
            const contact = (leynaExchange?.contacts || []).find(
              (c) => String(c.email || "").toLowerCase() === em
            );
            return {
              email: em,
              name: firstNameToken || null,
              messageCount: contact?.messageCount,
              status: contact?.status || null,
              useTutoiement:
                Boolean(useTutoiement) &&
                contact?.tone === "tu" &&
                !joeyCold,
            };
          })
          .filter((r) => r.email.includes("@"));

        const writingCtx = buildSalesWritingContext({
          language,
          brandName,
          talentName,
          talentInstagramHtml: talentIgHtml,
          mediaKitUrl,
          senderVoice,
          senderFirstName,
          historyTier,
          recipients: recipientListCompare.length
            ? recipientListCompare
            : [
                {
                  email: "unknown@recipient.local",
                  name: firstNameToken,
                  useTutoiement: Boolean(useTutoiement) && !joeyCold,
                },
              ],
          commercialIntelSnap: joeyCold ? null : commercialIntelSnap,
          brandContextBlock,
          talentBlock: talentsString,
          selectedAngleBrief: selectedContextBrief,
          antiRepetitionBlock,
          libraryExamples,
          joeyCold,
        });

        const grokPrompt = buildIndivSalesWritingPrompt({
          language,
          brandName,
          brandNameToken,
          firstNameToken,
          talentName,
          talentInstagramHtml: talentIgHtml,
          mediaKitUrl,
          useTutoiement: Boolean(useTutoiement) && !joeyCold,
          selectedContextBrief,
          senderVoiceBlock: buildIndivSenderVoiceBlock(senderVoice, language),
          historyTierBlock: buildIndivHistoryTierBlock(
            historyTier,
            language,
            senderFirstName
          ),
          commercialHistoryBlock,
          antiRepetitionBlock,
          talentsBlock: talentsString,
          brandContextBlock,
          exchangeBlock: "",
          correctionFeedback: null,
          hopeLine,
          greeting,
          closing,
          senderFirstName,
        });

        const tGrok = Date.now();
        let grokText = "";
        let grokError: string | null = null;
        try {
          grokText = await xaiResponse(grokPrompt, {
            model: "grok-4.20-reasoning",
            timeoutMs: 150_000,
          });
        } catch (e: unknown) {
          grokError = e instanceof Error ? e.message : "grok_failed";
        }
        const grokDurationMs = Date.now() - tGrok;
        const grokParsed = grokText
          ? tryParseEmailJson(grokText)
          : { subject: "", body: "" };

        const tSwa = Date.now();
        let swaCompare = null as Awaited<
          ReturnType<typeof runSalesWritingAgent>
        > | null;
        let swaError: string | null = null;
        try {
          swaCompare = await runSalesWritingAgent({
            context: writingCtx,
            adminTest: true,
            comparisonOnly: true,
          });
        } catch (e: unknown) {
          swaError = e instanceof Error ? e.message : "swa_failed";
        }
        const swaDurationMs = Date.now() - tSwa;

        return NextResponse.json({
          comparisonOnly: true,
          // Ne pas fournir subject/body racine pour éviter d’écraser le brouillon actif
          promptVersion: SALES_WRITING_PROMPT_VERSION,
          writingProvider: "compare",
          indivPipeline: true,
          totalDurationMs: Date.now() - tCompare,
          commercialIntelligence: commercialIntelSnap,
          compare: {
            sharedContext: {
              brandName,
              talentName,
              historyTier,
              joeyCold,
              strategicFactsCount: writingCtx.strategicFacts.length,
              promptVersionCi: promptVersionOut,
            },
            grok: {
              subject: grokParsed.subject,
              body: grokParsed.body,
              durationMs: grokDurationMs,
              error: grokError,
              model: "grok-4.20-reasoning",
              promptVersion: promptVersionOut,
            },
            salesWritingAgent: swaCompare
              ? {
                  subject: swaCompare.subject,
                  body: swaCompare.bodyHtml || swaCompare.bodyText,
                  decision: swaCompare.decision,
                  angleUsed: swaCompare.angleUsed,
                  qc: swaCompare.qc,
                  metrics: swaCompare.metrics,
                  durationMs: swaDurationMs,
                  model: swaCompare.model,
                  promptVersion: swaCompare.promptVersion,
                  error: null,
                }
              : {
                  subject: "",
                  body: "",
                  durationMs: swaDurationMs,
                  error: swaError,
                },
          },
        });
      }

      const MAX_INDIV_ATTEMPTS = 3;
      let lastIssues: string[] = [];
      let correctionFeedback: string | null = null;
      let bestParsed: { subject: string; body: string } | null = null;

      for (let attempt = 1; attempt <= MAX_INDIV_ATTEMPTS; attempt++) {
        const indivPrompt = buildIndivSalesWritingPrompt({
          language,
          brandName,
          brandNameToken,
          firstNameToken,
          talentName,
          talentInstagramHtml: talentIgHtml,
          mediaKitUrl,
          useTutoiement: Boolean(useTutoiement) && !joeyCold,
          selectedContextBrief,
          senderVoiceBlock: buildIndivSenderVoiceBlock(senderVoice, language),
          historyTierBlock: buildIndivHistoryTierBlock(
            historyTier,
            language,
            senderFirstName
          ),
          commercialHistoryBlock,
          antiRepetitionBlock,
          talentsBlock: talentsString,
          brandContextBlock,
          // Indiv : brief structuré déjà injecté — pas de dump exchangeBlock brut.
          exchangeBlock: "",
          correctionFeedback,
          hopeLine,
          greeting,
          closing,
          senderFirstName,
        });

        let text: string;
        try {
          text = await xaiResponse(indivPrompt, {
            model: "grok-4.20-reasoning",
            timeoutMs: 150_000,
          });
        } catch (e: unknown) {
          console.error("x.ai generate-email indiv:", e);
          const msg = e instanceof Error ? e.message : "Erreur API x.ai.";
          return NextResponse.json({ error: msg }, { status: 502 });
        }

        const parsed = tryParseEmailJson(text);
        if (!parsed.subject.trim() || !parsed.body.trim()) {
          correctionFeedback =
            language === "en"
              ? "Invalid JSON / empty subject or body."
              : "JSON invalide / sujet ou corps vide.";
          lastIssues = ["PARSE"];
          continue;
        }

        let asHtml = parsed.body.trim().startsWith("<")
          ? parsed.body
          : plainTextToEmailHtml(parsed.body) || parsed.body;
        asHtml = upgradeTalentLinksInHtml(
          asHtml,
          body.talents.map((t) => {
            const parts = String(t.name || "").trim().split(/\s+/);
            return {
              prenom: parts[0] || "",
              nom: parts.slice(1).join(" ") || "",
              instagram: t.instagram,
            };
          })
        );
        if (customKitTalents.length > 0) {
          asHtml = ensureCustomKitLinksInHtml(
            asHtml,
            customKitTalents,
            language === "en" ? "en" : "fr"
          );
        }
        // Indiv : pas d’intro Joey « projet / pôle BD » forcée — voix Joey gérée dans le prompt.
        asHtml = stripTalentbookFromHtml(asHtml);
        asHtml = stripDuplicateGreeting(asHtml);
        asHtml = stripOwnerFirstnameToken(asHtml);
        asHtml = scrubIdentityLabels(asHtml);
        // Identité commerciale + kits : déterministe (jamais l’IA)
        asHtml = enforceIndivSenderIdentityInHtml(
          asHtml,
          senderFirstName,
          language
        );
        asHtml = rewriteLocalhostKitUrlsInHtml(asHtml);
        parsed.subject = scrubIdentityLabels(
          ensureBrandInSubject(parsed.subject, brandNameToken)
        );
        parsed.body = asHtml;

        const qIssues = assessIndivSalesEmailQuality({
          subject: parsed.subject,
          bodyHtml: parsed.body,
          language,
          talentName,
          brandName,
          hasDirectRecipientExchange:
            Boolean(hasDirectRecipientExchange) && !joeyCold,
          hasRealAttachment: Boolean(presentationPdfAttached),
          historyTier,
          mediaKitUrl,
          senderFirstName,
        });
        const sIssues = assessIndivSalesSecurity(parsed.body, {
          stage: "draft",
          assignedSender: assigned,
          language,
        });
        const blockingSec = sIssues.filter((i) => i.blocking);
        bestParsed = { subject: parsed.subject, body: parsed.body };

        if (qIssues.length === 0 && blockingSec.length === 0) {
          return NextResponse.json({
            subject: parsed.subject,
            body: parsed.body,
            promptVersion: promptVersionOut,
            writingProvider: "grok",
            indivPipeline: true,
            senderVoice,
            fromEmail: assigned.fromEmail,
            ownerFirstname: assigned.ownerFirstname,
            historyTier,
            commercialHistory: commercialHistory
              ? {
                  fromCache: commercialHistory.fromCache,
                  analyzedAt: commercialHistory.analyzedAt,
                  source: commercialHistory.source,
                  scanStatus: commercialHistory.scanStatus,
                  synthesis: commercialHistory.synthesis,
                  exchangeRefs: commercialHistory.exchangeRefs,
                }
              : null,
            commercialIntelligence: commercialIntelSnap,
            generatedBodyHash: hashDraftBody(parsed.body),
            needsManualReview: false,
            draftPrepBrief: prepBrief,
            leynaExchange: leynaExchange
              ? {
                  hasExchange: hasLeynaExchange,
                  hasSentNoReplyOnly: Boolean(leynaExchange.hasSentNoReplyOnly),
                  tone: leynaExchange.tone,
                  bannerLabel: leynaExchange.bannerLabel,
                  scanStatus: leynaExchange.scanStatus,
                  fetchedAt: leynaExchange.fetchedAt,
                  alerts: leynaExchange.alerts,
                  promptBlockFr: leynaExchange.promptBlockFr,
                  promptBlockEn: leynaExchange.promptBlockEn,
                  contacts: leynaExchange.contacts.map((c) => ({
                    email: c.email,
                    subject: c.subject,
                    status: c.status,
                    tone: c.tone,
                  })),
                }
              : null,
          });
        }

        lastIssues = [
          ...qIssues.map((i) => i.code),
          ...blockingSec.map((i) => i.code),
        ];
        correctionFeedback = [
          formatIndivQualityFeedback(qIssues),
          ...blockingSec.map((i) => `- [SEC:${i.code}] ${i.message}`),
        ]
          .filter(Boolean)
          .join("\n");
        console.warn(
          `[generate-email] indiv QC reject attempt=${attempt}/${MAX_INDIV_ATTEMPTS} issues=${lastIssues.join(",")}`
        );
      }

      // Si on a un brouillon utilisable → 200 + needsManualReview (sauvé, envoi bloqué).
      // 422 uniquement s’il n’y a rien à sauver (sinon le wizard / batch jette l’erreur).
      if (bestParsed?.subject && bestParsed?.body) {
        return NextResponse.json({
          subject: bestParsed.subject,
          body: bestParsed.body,
          promptVersion: promptVersionOut,
          writingProvider: "grok",
          indivPipeline: true,
          senderVoice,
          fromEmail: assigned.fromEmail,
          ownerFirstname: assigned.ownerFirstname,
          historyTier,
          commercialHistory: commercialHistory
            ? {
                fromCache: commercialHistory.fromCache,
                analyzedAt: commercialHistory.analyzedAt,
                source: commercialHistory.source,
                scanStatus: commercialHistory.scanStatus,
                synthesis: commercialHistory.synthesis,
                exchangeRefs: commercialHistory.exchangeRefs,
              }
            : null,
          commercialIntelligence: commercialIntelSnap,
          generatedBodyHash: hashDraftBody(bestParsed.body),
          needsManualReview: true,
          code: "INDIV_QUALITY_REJECT",
          issues: lastIssues,
          warning:
            "QC indiv échoué après retries — brouillon sauvé, revue manuelle obligatoire avant envoi.",
          draftPrepBrief: prepBrief,
        });
      }
      return NextResponse.json(
        {
          error:
            "INDIV_QUALITY_REJECT — impossible de produire un brouillon utilisable après retries.",
          code: "INDIV_QUALITY_REJECT",
          issues: lastIssues,
          promptVersion: promptVersionOut,
          senderVoice,
          historyTier,
          commercialIntelligence: commercialIntelSnap,
        },
        { status: 422 }
      );
    }

    const goldPrompt = useGoldCasting
      ? buildGrokCastingOutreachGoldPrompt({
          brandName,
          language,
          fromEmail: fromEmailRaw || (joeyCold ? "joey@glowupagence.fr" : "leyna@glowupagence.fr"),
          talentbookUrl,
          firstNameToken,
          brandNameToken,
          talentsBlock: talentsString,
          brandContext: brandContextForGold,
          leynaHistoryBlock: joeyCold ? "" : leynaHistoryForGold,
          useTutoiement: Boolean(useTutoiement) && !joeyCold && hasDirectRecipientExchange,
          hasDirectRecipientExchange: joeyCold
            ? false
            : hasDirectRecipientExchange,
        })
      : null;

    let text: string;
    try {
      text = await xaiResponse(goldPrompt || GROK_SYSTEM_PROMPT, {
        model: "grok-4.20-reasoning",
        tools: useGoldCasting ? [{ type: "web_search" }] : undefined,
        timeoutMs: 150_000,
      });
    } catch (e: unknown) {
      console.error("x.ai generate-email:", e);
      const msg = e instanceof Error ? e.message : "Erreur API x.ai.";
      return NextResponse.json({ error: msg }, { status: 502 });
    }

    try {
      const parsed = tryParseEmailJson(text);
      if (!parsed.subject.trim() || !parsed.body.trim()) {
        return NextResponse.json(
          { error: "Erreur de parsing Grok" },
          { status: 500 }
        );
      }
      const normalizedBody = normalizeForIncludes(parsed.body);
      const missingTalents = body.talents.filter((t) => {
        const name = normalizeForIncludes(t.name || "");
        return name.length > 0 && !normalizedBody.includes(name);
      });

      if (missingTalents.length > 0) {
        const missingBlock = missingTalents
          .map((t) => {
            const ig = typeof t.igFollowers === "number" ? t.igFollowers : 0;
            const tt = typeof t.ttFollowers === "number" ? t.ttFollowers : 0;
            const statsParts: string[] = [];
            if (tt > 0) statsParts.push(`${formatFollowersCompact(tt)} TikTok`);
            if (ig > 0) statsParts.push(`${formatFollowersCompact(ig)} Insta`);
            if (statsParts.length === 0 && typeof t.followers === "number" && t.followers > 0) {
              statsParts.push(`${formatFollowersCompact(t.followers)} audience`);
            }
            const reach = buildTalentPerfReachHighlight(t);
            if (reach) {
              statsParts.push(language === "en" ? reach.en : reach.fr);
            }
            const stats = statsParts.join(", ");
            const niche = t.niche || "créateur";
            const tail = [stats, niche].filter(Boolean).join(" - ");
            const igUrl = getInstagramProfileUrl(t.instagram);
            const nameHtml = igUrl
              ? `<a href="${igUrl}"><strong>${t.name}</strong></a>`
              : `<strong>${t.name}</strong>`;
            return `- ${nameHtml}${tail ? ` (${tail})` : ""}`;
          })
          .join("\n");

        parsed.body = `${parsed.body.trim()}\n\nAutres profils à considérer :\n${missingBlock}`;
      }

      // Garantit lien Instagram sur chaque nom de talent (solo inclus).
      let asHtml = parsed.body.trim().startsWith("<")
        ? parsed.body
        : plainTextToEmailHtml(parsed.body) || parsed.body;
      asHtml = upgradeTalentLinksInHtml(
        asHtml,
        body.talents.map((t) => {
          const parts = String(t.name || "").trim().split(/\s+/);
          const prenom = parts[0] || "";
          const nom = parts.slice(1).join(" ") || "";
          return { prenom, nom, instagram: t.instagram };
        })
      );
      // Kits custom importés (Roy, Mae, …) : force le lien /kit/[slug] si manquant.
      if (isProjectMail && customKitTalents.length > 0) {
        asHtml = ensureCustomKitLinksInHtml(
          asHtml,
          customKitTalents,
          language === "en" ? "en" : "fr"
        );
      }

      if (useGoldCasting) {
        if (joeyCold) {
          asHtml = ensureJoeyGoldIntroHtml(asHtml);
        }
        asHtml = ensureOutreachCtaBoldHtml(asHtml);
        asHtml = ensureOutreachMailClosingHtml(asHtml, {
          language,
        });
        // Filet : inventer un fil perso alors qu’il n’y a pas d’échange direct CRM.
        if (
          !joeyCold &&
          !hasDirectRecipientExchange &&
          /on avait [ée]chang|suite [àa] nos [ée]changes|suite [àa] notre [ée]change|je reviens vers (toi|vous)|certains profils t['’]avaient plu|comme on en avait parl/i.test(
            asHtml
          )
        ) {
          return NextResponse.json(
            {
              error:
                "FALSE_PERSONAL_HISTORY — refus (ancrage « on avait échangé » sans fil direct avec ces destinataires).",
              code: "GOLD_QUALITY_REJECT",
            },
            { status: 422 }
          );
        }
        try {
          assertOutreachVpsMailQuality(asHtml, {
            joey: joeyCold,
            requiredTalentNames: body.talents.map((t) => t.name),
          });
        } catch (qe) {
          const msg = qe instanceof Error ? qe.message : "Qualité mail refusée";
          return NextResponse.json(
            { error: msg, code: "GOLD_QUALITY_REJECT" },
            { status: 422 }
          );
        }
        parsed.subject = rewriteFactoryOutreachSubject(
          parsed.subject,
          brandName
        );
      } else if (isProjectMail) {
        // Joey projets : intro agence toujours injectée (même si le modèle l’oublie).
        if (joeyCold) {
          asHtml = ensureJoeyProjectIntroHtml(asHtml, language);
        }
        asHtml = stripTalentbookFromHtml(asHtml);
        parsed.subject = ensureBrandInSubject(parsed.subject, brandNameToken);
      } else {
        parsed.subject = ensureBrandInSubject(parsed.subject, brandNameToken);
      }

      parsed.body = stripDuplicateGreeting(asHtml);
      parsed.body = stripOwnerFirstnameToken(parsed.body);
      parsed.body = scrubIdentityLabels(parsed.body);
      parsed.subject = scrubIdentityLabels(parsed.subject);

      if (!useGoldCasting) {
        parsed.subject = ensureBrandInSubject(parsed.subject, brandNameToken);
      }

      return NextResponse.json({
        ...parsed,
        draftPrepBrief: prepBrief,
        leynaExchange: leynaExchange
          ? {
              hasExchange: hasLeynaExchange,
              hasSentNoReplyOnly: Boolean(leynaExchange.hasSentNoReplyOnly),
              tone: leynaExchange.tone,
              bannerLabel: leynaExchange.bannerLabel,
              scanStatus: leynaExchange.scanStatus,
              fetchedAt: leynaExchange.fetchedAt,
              alerts: leynaExchange.alerts,
              promptBlockFr: leynaExchange.promptBlockFr,
              promptBlockEn: leynaExchange.promptBlockEn,
              contacts: leynaExchange.contacts.map((c) => ({
                email: c.email,
                subject: c.subject,
                tone: c.tone,
                notes: c.notes,
                alerts: c.alerts,
                lastExchangeAt: c.lastExchangeAt,
                status: c.status,
                messageCount: c.messageCount,
              })),
            }
          : {
              hasExchange: false,
              hasSentNoReplyOnly: false,
              scanStatus: "empty",
              contacts: [],
            },
      });
    } catch {
      return NextResponse.json(
        { error: "Erreur de parsing Grok" },
        { status: 500 }
      );
    }
  } catch (e) {
    console.error("POST /api/casting/generate-email:", e);
    return NextResponse.json(
      { error: "Erreur serveur lors de la génération d’email." },
      { status: 500 }
    );
  }
}
