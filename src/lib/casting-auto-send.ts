/**
 * Envoi automatique des mails de prospection talent (casting / pipeline).
 *
 * Utilise par :
 *  - POST /api/strategy/contact-missions/[id]/send-now (declenchement client a J+30s)
 *  - GET  /api/cron/send-scheduled-casting (filet de securite serveur)
 *  - GET  /api/cron/casting-relances (relance J+3)
 *
 * Regle metier :
 *  - 1 mail par contact client
 *  - From: boîte du portefeuille marque (Leyna / Joey), fallback Leyna
 *  - Relances: même boîte que le mail initial (thread Gmail)
 *  - Variables {{contact.firstname}}, {{contact.lastname}}, {{contact.company}},
 *    {{owner.firstname}} sont remplacees au moment de l'envoi
 *  - Tracking ouvertures/clics : désactivé (anti-spam)
 *  - Si un contact echoue, on log dans sendError mais on passe quand meme
 *    en SENT pour ne pas bloquer toute la mission
 */

import { prisma } from "@/lib/prisma";
import {
  sendGmail,
  getMessageRfcId,
  getGmailFromName,
  checkThreadActivity,
  type GmailAttachment,
} from "@/lib/gmail";
import { injectCastingTracking } from "@/lib/casting-tracking";
import {
  type TalentLinkInput,
  upgradeTalentLinksInHtml,
} from "@/lib/talent-email-links";
import {
  normalizeEditorHtmlForEmail,
  buildQuotedOriginal,
} from "@/lib/email-body-html";
import { translateEmail, TranslateEmailError } from "@/lib/translate-email";
import { ensureBrandInSubject } from "@/lib/email-subject";
import {
  isForbiddenCastingRecipient,
  isHardBlockedCastingBrand,
  isInternalGlowUpEmail,
  loadCastingRecipientBlocklist,
} from "@/lib/casting-recipient-guard";
import { isBelgianPays } from "@/lib/pays";
import { enrollIfMissingAfterPipelineSend } from "@/lib/outreach-bridge";
import { scrubIdentityLabels } from "@/lib/identity-label-ban";
import {
  isSalesWritingAgentMission,
  resolveSwaRecipientDrafts,
  assertSwaRecipientDraftSendable,
  resolveSwaTemplateVars,
  evaluateSwaMissionSendReadiness,
} from "@/lib/sales-writing-agent/recipient-drafts";
import {
  filterEmailsBySendGuard,
  resolveMissionSendLine,
  evaluateIndivBrandSendGuard,
  type SendLine,
} from "@/lib/contact-cooldown";
import {
  computeStaggeredSendTimesFrom,
  shouldStaggerBulk,
} from "@/lib/email-send-pacing";
import {
  PORTFOLIO_FALLBACK_FROM_EMAIL,
  PORTFOLIO_FALLBACK_OWNER_FIRSTNAME,
  ownerFirstnameFromEmail,
} from "@/lib/marque-portfolio";
import { resolvePortfolioSender } from "@/lib/marque-portfolio-server";

export { isInternalGlowUpEmail } from "@/lib/casting-recipient-guard";

export const LEYNA_FROM_EMAIL = PORTFOLIO_FALLBACK_FROM_EMAIL;
export const LEYNA_OWNER_FIRSTNAME = PORTFOLIO_FALLBACK_OWNER_FIRSTNAME;
/** Alias historique — fenêtre du plafond 1 mail / mois / ligne. */
export const CASTING_COOLDOWN_DAYS = 30;
/**
 * Délai avant la relance automatique J+3 (jours ouvrés Lun-Ven en Europe/Paris).
 * On utilise des jours ouvrés pour éviter de relancer le week-end ou
 * d'envoyer une relance « pile » alors que le destinataire n'a pas eu
 * de vrai jour de travail entre les deux mails.
 */
export const CASTING_RELANCE_BUSINESS_DAYS = 3;
/**
 * Délai de la relance 2 (jours ouvrés) après le DERNIER mail envoyé, c.-à-d.
 * la relance J+3. Style « valeur ajoutée » (comme le module Outreach) :
 * rappel de la proposition initiale + media kit du talent + proposition de call.
 */
export const CASTING_RELANCE2_BUSINESS_DAYS = 10;
export const CASTING_SEND_DELAY_MS = 30 * 1000;

export type CastingContact = {
  firstname?: string;
  lastname?: string;
  email?: string;
  role?: string;
  /** Marché CRM — FR et BE ne doivent pas se mélanger à l’envoi. */
  market?: "FR" | "BENELUX";
  /** Miroir SWA multi-draft (INDIV). */
  draftSubject?: string | null;
  draftBodyHtml?: string | null;
  draftDecision?: string | null;
  canSendCandidate?: boolean;
  needsManualReview?: boolean;
};

type SentMessageRecord = {
  messageId?: string;
  threadId?: string;
  error?: string;
  /** Boîte utilisée pour l’envoi initial (relances restent dessus). */
  fromEmail?: string;
  /**
   * Créneau d'envoi anti-rafale (ISO). Présent tant que le mail n'est pas
   * parti ; effacé dès qu'un messageId est posé.
   */
  pendingSendAt?: string;
  /** Exclut ce destinataire des relances auto/manuel (ex. contact AO envoyé par erreur). */
  skipRelance?: boolean;
  openCount?: number;
  openedAt?: string;
  lastOpenAt?: string;
  clickCount?: number;
  clickedAt?: string;
  lastClickAt?: string;
  lastClickUrl?: string;
};

/** Boîte du premier envoi réussi d’une mission (sinon fallback Leyna). */
export function castingThreadFromEmail(
  sentByEmail: Record<string, SentMessageRecord> | null | undefined
): string {
  if (sentByEmail && typeof sentByEmail === "object") {
    for (const record of Object.values(sentByEmail)) {
      if (record?.messageId && !record.error && record.fromEmail) {
        return record.fromEmail.trim().toLowerCase() || LEYNA_FROM_EMAIL;
      }
    }
  }
  return LEYNA_FROM_EMAIL;
}

type SendOutcome = {
  attempted: number;
  succeeded: number;
  failed: number;
  errors: string[];
  byEmail: Record<string, SentMessageRecord>;
};

/**
 * Remplace les jetons type HubSpot dans le sujet et le corps.
 * Garde le meme set de variables que le composer cote client.
 */
export function applyCastingTemplateVars(
  text: string,
  contact: {
    firstname: string;
    lastname: string;
    company: string;
    marques?: string;
    ownerFirstname?: string;
  }
): string {
  if (!text) return text;
  const prenom = (contact.firstname || "").trim();
  const nom = (contact.lastname || "").trim();
  const marque = (contact.company || "").trim() || "—";
  // Marques couvertes (sous-marques) : « Dove, Axe ». Si le contact ne couvre
  // pas d'autres marques, on retombe sur la marque principale (jamais vide).
  const marquesCouvertes = (contact.marques || "").trim() || marque;
  const owner =
    (contact.ownerFirstname || "").trim() || LEYNA_OWNER_FIRSTNAME;
  let s = text;
  s = s.replace(/\{\{\s*contact\.firstname\s*\}\}/gi, prenom || "—");
  s = s.replace(/\{\{\s*contact\.lastname\s*\}\}/gi, nom);
  s = s.replace(/\{\{\s*contact\.company\s*\}\}/gi, marque);
  s = s.replace(/\{\{\s*contact\.marques\s*\}\}/gi, marquesCouvertes);
  s = s.replace(/\{\{\s*owner\.firstname\s*\}\}/gi, owner);
  return s;
}

const FR_HINT_WORDS =
  /\b(le|la|les|des|une|un|et|est|avec|pour|vous|nous|je|votre|notre|bonjour|merci|chez|très|cette|dans|qui|que|pas|plaisir|journée|n'hésitez|d'une|c'est)\b/gi;
const EN_HINT_WORDS =
  /\b(the|and|with|for|you|your|our|we|is|are|would|could|hello|hi|thanks|this|that|who|not|from|about|collaboration's|it's|don't|looking|forward)\b/gi;

/**
 * Détecte la langue RÉELLE d'un mail (sujet + corps HTML) par comptage de
 * mots-outils. Nécessaire car `draftLanguage` / `clientLanguage` sont souvent
 * absents ou faux en base (brouillons rédigés en anglais mais stockés « FR ») :
 * se fier au texte évite de relancer en français un thread anglais.
 */
export function detectMailLanguage(subject: string, bodyHtml: string): "fr" | "en" {
  const text = `${subject || ""} ${bodyHtml || ""}`
    .replace(/<[^>]+>/g, " ")
    .toLowerCase();
  const fr = (text.match(FR_HINT_WORDS) || []).length;
  const en = (text.match(EN_HINT_WORDS) || []).length;
  return en > fr ? "en" : "fr";
}

function isValidEmail(value: string | undefined | null): boolean {
  if (!value) return false;
  const trimmed = value.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

export function parseCastingContacts(raw: unknown): CastingContact[] {
  if (!Array.isArray(raw)) return [];
  return (raw as Array<CastingContact & { market?: string }>)
    .map((c) => {
      const marketRaw = String(c?.market || "")
        .trim()
        .toUpperCase();
      const market: "FR" | "BENELUX" | undefined =
        marketRaw === "BENELUX" || marketRaw === "BE"
          ? "BENELUX"
          : marketRaw === "FR"
            ? "FR"
            : undefined;
      return {
        firstname: String(c?.firstname || "").trim(),
        lastname: String(c?.lastname || "").trim(),
        email: String(c?.email || "").trim().toLowerCase(),
        role: String(c?.role || "").trim(),
        draftSubject:
          typeof c?.draftSubject === "string" ? c.draftSubject : null,
        draftBodyHtml:
          typeof c?.draftBodyHtml === "string" ? c.draftBodyHtml : null,
        draftDecision:
          typeof c?.draftDecision === "string" ? c.draftDecision : null,
        canSendCandidate: c?.canSendCandidate === true,
        needsManualReview: Boolean(c?.needsManualReview),
        ...(market ? { market } : {}),
      };
    })
    .filter(
      (c) =>
        c.firstname &&
        c.email &&
        isValidEmail(c.email) &&
        !isInternalGlowUpEmail(c.email)
    );
}

/**
 * Contenu à envoyer pour un contact.
 * SWA INDIV → recipientDraft individuel uniquement (jamais le body mission partagé).
 * Legacy → subject/body mission + variables.
 */
export function resolveCastingMailContentForContact(args: {
  snap: unknown;
  clientContacts?: unknown;
  contact: CastingContact;
  legacySubject: string;
  legacyBodyHtml: string;
  targetBrand: string;
  ownerFirstname: string;
  /** Clic « Envoyer » = revue humaine (saute needsManualReview soft). */
  humanSendAck?: boolean;
}): {
  ok: true;
  subject: string;
  bodyHtml: string;
  source: "swa" | "legacy";
} | {
  ok: false;
  code: string;
  error: string;
  source: "swa" | "legacy";
} {
  const email = String(args.contact.email || "").trim().toLowerCase();

  // Brouillon figé à la planification (envoi séparé Rédiger) — prime sur SWA/legacy.
  const snapObj =
    args.snap && typeof args.snap === "object" && !Array.isArray(args.snap)
      ? (args.snap as Record<string, unknown>)
      : null;
  const pendingDrafts =
    snapObj?.pendingSendDrafts &&
    typeof snapObj.pendingSendDrafts === "object" &&
    !Array.isArray(snapObj.pendingSendDrafts)
      ? (snapObj.pendingSendDrafts as Record<string, unknown>)
      : null;
  const pendingHit =
    pendingDrafts && email
      ? (pendingDrafts[email] as
          | { subject?: string; bodyHtml?: string }
          | undefined)
      : null;
  const pendingSubject = String(pendingHit?.subject || "").trim();
  const pendingBody = String(pendingHit?.bodyHtml || "").trim();
  if (pendingSubject && pendingBody) {
    return {
      ok: true,
      source: "legacy",
      subject: pendingSubject,
      bodyHtml: pendingBody,
    };
  }

  if (isSalesWritingAgentMission(args.snap)) {
    const drafts = resolveSwaRecipientDrafts({
      snap: args.snap,
      clientContacts: args.clientContacts,
    });
    const draft = drafts.find((d) => d.email === email) || null;
    const draftForCheck =
      args.humanSendAck === true && draft
        ? { ...draft, needsManualReview: false }
        : draft;
    const check = assertSwaRecipientDraftSendable(draftForCheck, email);
    if (!check.ok) {
      return {
        ok: false,
        code: check.code,
        error: check.error,
        source: "swa",
      };
    }
    const subject = resolveSwaTemplateVars(check.subject, {
      company: args.targetBrand,
      firstname: args.contact.firstname || "",
      lastname: args.contact.lastname || "",
      ownerFirstname: args.ownerFirstname,
    });
    const bodyHtml = resolveSwaTemplateVars(check.bodyHtml, {
      company: args.targetBrand,
      firstname: args.contact.firstname || "",
      lastname: args.contact.lastname || "",
      ownerFirstname: args.ownerFirstname,
    });
    return { ok: true, subject, bodyHtml, source: "swa" };
  }

  return {
    ok: true,
    source: "legacy",
    subject: args.legacySubject,
    bodyHtml: args.legacyBodyHtml,
  };
}

/** Talent belge → marché BENELUX (L’Oréal/Nyx autorisés) ; sinon FR. */
async function castingGuardMarketForMission(opts: {
  missionId?: string | null;
  talentId?: string | null;
}): Promise<"FR" | "BENELUX"> {
  let talentId = opts.talentId || null;
  if (!talentId && opts.missionId) {
    const row = await (
      prisma as unknown as {
        contactMission: {
          findUnique: (args: unknown) => Promise<{ talentId: string | null } | null>;
        };
      }
    ).contactMission.findUnique({
      where: { id: opts.missionId },
      select: { talentId: true },
    });
    talentId = row?.talentId || null;
  }
  if (!talentId) return "FR";
  const talent = await prisma.talent.findUnique({
    where: { id: talentId },
    select: { pays: true },
  });
  return isBelgianPays(talent?.pays) ? "BENELUX" : "FR";
}

async function filterAllowedCastingContacts(
  contacts: CastingContact[],
  brand?: string | null,
  market: "FR" | "BENELUX" = "FR"
): Promise<CastingContact[]> {
  const blocklist = await loadCastingRecipientBlocklist();
  return contacts.filter((c) => {
    // Si le contact a un marché CRM, il doit matcher le marché talent.
    if (c.market && c.market !== market) return false;
    return !isForbiddenCastingRecipient(c, blocklist, { brand, market });
  });
}

/**
 * Emails bloqués sur la ligne de cette mission (1 mail / mois / ligne).
 */
export async function findEmailsBlockedByCooldown(
  emails: string[],
  excludeMissionId: string,
  line?: SendLine
): Promise<Set<string>> {
  if (emails.length === 0) return new Set();
  const resolvedLine = line || (await resolveMissionSendLine(excludeMissionId));
  const { blocked } = await filterEmailsBySendGuard(emails, {
    excludeMissionId,
    line: resolvedLine,
  });
  return new Set(blocked.map((b) => b.email));
}

export type ScheduleSendPreflight =
  | {
      ok: true;
      contacts: CastingContact[];
      /** Contacts nouveaux mais bloqués cooldown/plafond (sans force). */
      blockedContacts?: Array<{ email: string; message: string }>;
    }
  | { ok: false; error: string; canForce?: boolean };

/**
 * Verifie qu'une mission peut etre envoyee :
 *  - sujet + corps non vides
 *  - au moins 1 contact valide
 *  - au moins 1 contact pas encore contacte sur cette mission
 *  - les emails ne sont pas tous bloques par le cooldown
 *
 * Si la mission est deja partiellement envoyee, seuls les nouveaux
 * contacts (absents de `sentMessageIds`) sont consideres.
 *
 * Plafond : 1 mail initial / email sur la ligne
 *   - indiv : 20 j (pipeline talent)
 *   - projet : 30 j (Projets outreach SOLO)
 *   - projet-multi : 30 j (Projets outreach MULTI / projet commun — séparé du SOLO)
 *   - outreach : 30 j
 * Indiv : + 1 vague / marque / 20 j (tous talents — ex. H&M pour Flavy bloque Océane).
 * Bypass urgent : options.force=true (+ motif côté API). Opt-out non bypassable.
 */
export async function preflightCastingSend(
  mission: {
    id: string;
    draftEmailSubject: string | null;
    draftEmailBody: string | null;
    clientContacts: unknown;
    castingResearchSnapshot?: unknown;
    sentMessageIds?: unknown;
    talentId?: string | null;
    creatorName?: string | null;
    marqueId?: string | null;
    targetBrandKey?: string | null;
    targetBrand?: string | null;
  },
  options: { force?: boolean; humanSendAck?: boolean } = {}
): Promise<ScheduleSendPreflight> {
  const snap = mission.castingResearchSnapshot;
  const swaMode = isSalesWritingAgentMission(snap);
  const contacts = parseCastingContacts(mission.clientContacts);
  const scopedEmails = contacts
    .map((c) => String(c.email || "").trim().toLowerCase())
    .filter((e) => e.includes("@"));
  if (swaMode) {
    const readiness = evaluateSwaMissionSendReadiness({
      snap,
      clientContacts: mission.clientContacts,
      // Ne juger QUE les contacts de cette file (Clarisse cochée ≠ Louise).
      emails: scopedEmails.length > 0 ? scopedEmails : undefined,
      humanSendAck: options.humanSendAck === true,
    });
    if (!readiness.canShowReadyToSend) {
      return {
        ok: false,
        error:
          readiness.blockingReasons[0] ||
          "Brouillons SWA non envoyables (QC / validation).",
      };
    }
    if (contacts.length === 0) {
      return { ok: false, error: "Aucun destinataire email sur la mission." };
    }
    for (const c of contacts) {
      const resolved = resolveCastingMailContentForContact({
        snap,
        clientContacts: mission.clientContacts,
        contact: c,
        legacySubject: "",
        legacyBodyHtml: "",
        targetBrand: String(mission.targetBrand || ""),
        ownerFirstname: "Leyna",
        humanSendAck: options.humanSendAck === true,
      });
      if (!resolved.ok) {
        return { ok: false, error: resolved.error };
      }
    }
  }
  const subject = String(mission.draftEmailSubject || "").trim();
  const body = String(mission.draftEmailBody || "").trim();
  if (!swaMode && (!subject || !body)) {
    return {
      ok: false,
      error: "Le brouillon est incomplet (sujet et corps requis).",
    };
  }
  // Sécurité technique : pas de localhost / tokens cassés (+ identité si indiv).
  try {
    const {
      assessIndivSalesSecurity,
      hasBlockingIndivSecurityIssue,
      rewriteLocalhostKitUrlsInHtml,
    } = await import("@/lib/indiv-sales-copy");
    const payloads = swaMode
      ? resolveSwaRecipientDrafts({
          snap,
          clientContacts: mission.clientContacts,
        })
          .filter(
            (d) =>
              scopedEmails.length === 0 || scopedEmails.includes(d.email)
          )
          .map((d) => ({ subject: d.subject, body: d.bodyHtml }))
      : [{ subject, body }];
    let assignedSender = undefined as
      | {
          ownerFirstname: string;
          fromEmail: string;
          voice: "leyna" | "joey";
          hasGmailToken: boolean;
        }
      | undefined;
    if (mission.talentId && (mission.marqueId || mission.id)) {
      try {
        const { resolveIndivAssignedSender } = await import(
          "@/lib/indiv-sales-copy/mission-sender-server"
        );
        assignedSender = await resolveIndivAssignedSender({
          contactMissionId: mission.id,
          marqueId: mission.marqueId,
        });
      } catch {
        assignedSender = undefined;
      }
    }
    for (const payload of payloads) {
      const cleanedBody = rewriteLocalhostKitUrlsInHtml(payload.body);
      const sec = assessIndivSalesSecurity(
        `${payload.subject}\n${cleanedBody}`,
        {
          stage: "draft",
          assignedSender,
        }
      );
      if (hasBlockingIndivSecurityIssue(sec)) {
        return {
          ok: false,
          error: `Brouillon refusé (sécurité) : ${sec
            .filter((i) => i.blocking)
            .map((i) => i.message)
            .join(" · ")}`,
        };
      }
    }
  } catch {
    /* soft — ne bloque pas si module KO */
  }
  // Toujours passer missionId : schedule-send n’envoie pas toujours talentId,
  // sinon le garde-fou retombe en FR et rebloque les @loreal.com Benelux.
  const guardMarket = await castingGuardMarketForMission({
    missionId: mission.id,
    talentId: mission.talentId,
  });
  if (isHardBlockedCastingBrand(mission.targetBrand, { market: guardMarket })) {
    return {
      ok: false,
      error:
        "Envoi bloqué : marque L’Oréal / Nyx — aucun mail casting ne peut partir vers ce groupe.",
    };
  }
  const allowedContacts = await filterAllowedCastingContacts(
    contacts,
    mission.targetBrand,
    guardMarket
  );
  if (allowedContacts.length === 0) {
    return {
      ok: false,
      error:
        "Aucun contact client valide (prenom + email obligatoires). Les adresses Glow Up / talents / L’Oréal-Nyx sont exclues.",
    };
  }
  const alreadySent = extractAlreadySentEmails(mission.sentMessageIds);
  const newContacts = allowedContacts.filter(
    (c) => !alreadySent.has((c.email || "").toLowerCase())
  );
  if (newContacts.length === 0) {
    return {
      ok: false,
      error:
        "Tous les contacts ont deja recu le mail sur cette mission. Ajoute un nouveau contact pour declencher un envoi.",
    };
  }

  const line = await resolveMissionSendLine(mission.id);

  if (line === "indiv") {
    // Charger les clés marque / talent si absentes du payload preflight.
    let marqueId = mission.marqueId;
    let targetBrandKey = mission.targetBrandKey;
    let targetBrand = mission.targetBrand;
    let talentId = mission.talentId;
    let creatorName = mission.creatorName;
    if (
      marqueId === undefined ||
      targetBrandKey === undefined ||
      talentId === undefined
    ) {
      const row = await prisma.contactMission.findUnique({
        where: { id: mission.id },
        select: {
          marqueId: true,
          targetBrandKey: true,
          targetBrand: true,
          talentId: true,
          creatorName: true,
        },
      });
      marqueId = row?.marqueId;
      targetBrandKey = row?.targetBrandKey;
      targetBrand = row?.targetBrand ?? targetBrand;
      talentId = row?.talentId ?? talentId;
      creatorName = row?.creatorName ?? creatorName;
    }
    const brandGuard = await evaluateIndivBrandSendGuard(
      {
        id: mission.id,
        talentId,
        creatorName,
        marqueId,
        targetBrandKey,
        targetBrand,
      },
      { force: options.force === true }
    );
    if (!brandGuard.allowed) {
      return {
        ok: false,
        error: brandGuard.message,
        canForce: brandGuard.canForce,
      };
    }
  }

  const { allowed, blocked } = await filterEmailsBySendGuard(
    newContacts.map((c) => c.email!),
    {
      excludeMissionId: mission.id,
      line,
      force: options.force === true,
    }
  );
  const allowedSet = new Set(allowed);
  const reachable = newContacts.filter((c) =>
    allowedSet.has((c.email || "").toLowerCase())
  );

  if (reachable.length === 0) {
    const optOutOnly =
      blocked.length > 0 && blocked.every((b) => b.guard.reason === "opt-out");
    const sample = blocked[0]?.guard.message;
    return {
      ok: false,
      error:
        sample ||
        `Tous les nouveaux contacts ont déjà reçu un mail sur cette ligne ce mois-ci (max 1/mois).`,
      canForce: !optOutOnly,
    };
  }
  return {
    ok: true,
    contacts: reachable,
    blockedContacts: blocked.map((b) => ({
      email: b.email,
      message: b.guard.message,
    })),
  };
}

/** Talent(s) lies a la mission pour mettre a jour les liens du brouillon a l'envoi. */
async function loadMissionTalentsForSend(mission: {
  talentId?: string | null;
  creatorName?: string | null;
}): Promise<TalentLinkInput[]> {
  if (mission.talentId) {
    const talent = await prisma.talent.findUnique({
      where: { id: mission.talentId },
      select: { prenom: true, nom: true, instagram: true },
    });
    if (talent) return [talent];
  }
  const name = String(mission.creatorName || "").trim();
  if (!name) return [];
  const parts = name.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return [];
  return [{ prenom: parts[0], nom: parts.slice(1).join(" ") || null, instagram: null }];
}

/**
 * Capte la langue de chaque contact depuis la FICHE CLIENT (fiche marque) :
 * renvoie une map email(minuscule) -> "fr" | "en" à partir de
 * `MarqueContact.language`. C'est la source de vérité de la langue d'envoi :
 * la langue définie sur la fiche client pilote la traduction automatique, sans
 * réglage manuel sur la carte pipeline.
 */
async function loadBrandContactLanguages(mission: {
  marqueId?: string | null;
  targetBrand?: string | null;
}): Promise<Map<string, "fr" | "en">> {
  const map = new Map<string, "fr" | "en">();
  const marqueId = String(mission.marqueId || "").trim();
  const brand = String(mission.targetBrand || "").trim();
  if (!marqueId && !brand) return map;

  // FR + Benelux (étape 2 carto pose la langue sur les deux fiches).
  // Si un email existe des deux côtés, EN gagne (jamais écraser EN par un FR miroir).
  try {
    const { loadBrandContactsFrAndBe } = await import("@/lib/crm-brand-contacts");
    const rows = await loadBrandContactsFrAndBe({
      marqueIds: marqueId ? [marqueId] : [],
      brandNames: brand ? [brand] : [],
      requireEmail: true,
    });
    for (const c of rows) {
      const email = String(c.email || "").trim().toLowerCase();
      if (!email) continue;
      const lang = c.language === "en" ? "en" : "fr";
      const prev = map.get(email);
      if (prev === "en" || lang === "en") map.set(email, "en");
      else map.set(email, lang);
    }
    if (map.size > 0) return map;
  } catch {
    // fallback MarqueContact seul ci-dessous
  }

  if (!marqueId) return map;
  const contacts = await prisma.marqueContact.findMany({
    where: { marqueId },
    select: { email: true, language: true },
  });
  for (const c of contacts) {
    const email = String(c.email || "").trim().toLowerCase();
    if (!email) continue;
    const raw = String(c.language || "").trim().toLowerCase();
    if (raw === "en" || raw.startsWith("en")) map.set(email, "en");
    else if (raw === "fr" || raw.startsWith("fr")) map.set(email, "fr");
  }
  return map;
}

/**
 * Set des emails deja envoyes avec SUCCES sur la mission (presents dans
 * `sentMessageIds` sans `error`). Ces emails ne seront pas re-envoyes : on
 * permet ainsi d'ajouter de nouveaux contacts apres l'envoi initial et de
 * leur envoyer le mail sans rejouer l'envoi sur les destinataires deja
 * contactes.
 */
export function extractAlreadySentEmails(sentMessageIds: unknown): Set<string> {
  if (!sentMessageIds || typeof sentMessageIds !== "object") return new Set();
  const out = new Set<string>();
  for (const [email, record] of Object.entries(
    sentMessageIds as Record<string, SentMessageRecord>
  )) {
    if (record?.messageId && !record.error) {
      out.add(email.toLowerCase());
    }
  }
  return out;
}

export type CastingSendPreviewRecipient = {
  email: string;
  firstname: string;
  lastname: string;
  language: "fr" | "en";
  translated: boolean;
  subject: string;
  bodyHtml: string;
  willSend: boolean;
  skipReason: string | null;
  /**
   * Aperçu d'exemple : aucun contact n'est encore enregistré sur la carte,
   * les variables sont remplacées par des valeurs fictives (Prénom / Nom).
   */
  isSample?: boolean;
};

export type CastingSendPreview = {
  fromEmail: string;
  targetBrand: string;
  sourceLanguage: "fr" | "en";
  recipients: CastingSendPreviewRecipient[];
  warnings: string[];
};

/**
 * Apercu EXACT de l'envoi, sans rien envoyer ni rien ecrire en base.
 * Reutilise le MEME pipeline que executeCastingSend (liens talents,
 * normalisation HTML Gmail, langue captee par contact depuis la fiche
 * client, traduction auto, variables {{...}} remplacees par contact).
 * Le tracking est globalement désactivé (anti-spam) — l'aperçu et l'envoi
 * utilisent donc le même HTML (liens en dur, sans pixel).
 *
 * `overrides` permet de previsualiser le contenu en cours de redaction
 * dans le composer (pas encore sauvegarde sur la mission).
 */
export async function buildCastingSendPreview(
  missionId: string,
  overrides: {
    subject?: string;
    bodyHtml?: string;
    sourceLanguage?: "fr" | "en";
  } = {}
): Promise<CastingSendPreview> {
  const contactMissionModel = (prisma as unknown as { contactMission: any }).contactMission;
  const mission = await contactMissionModel.findUnique({ where: { id: missionId } });
  if (!mission) {
    throw new Error("Mission introuvable");
  }

  const subjectTpl =
    overrides.subject !== undefined
      ? String(overrides.subject).trim()
      : String(mission.draftEmailSubject || "").trim();
  const bodyRaw =
    overrides.bodyHtml !== undefined
      ? String(overrides.bodyHtml).trim()
      : String(mission.draftEmailBody || "").trim();
  const missionTalents = await loadMissionTalentsForSend(mission);
  const bodyTpl = normalizeEditorHtmlForEmail(
    upgradeTalentLinksInHtml(bodyRaw, missionTalents)
  );

  const sourceLang: "fr" | "en" =
    overrides.sourceLanguage ??
    (String(mission.draftLanguage || "").toLowerCase() === "en" ? "en" : "fr");
  const missionLang: "fr" | "en" | null =
    String(mission.clientLanguage || "").toUpperCase() === "EN"
      ? "en"
      : String(mission.clientLanguage || "").toUpperCase() === "FR"
        ? "fr"
        : null;
  const fallbackLang: "fr" | "en" = missionLang || sourceLang;

  // Priorité : langue fiche (carto étape 2) > sélecteur mission > brouillon.
  const contactLangByEmail = await loadBrandContactLanguages(mission);
  const resolveContactLang = (email: string): "fr" | "en" => {
    const fromCrm = contactLangByEmail.get(email);
    if (fromCrm) return fromCrm;
    if (missionLang) return missionLang;
    return fallbackLang;
  };
  const sender = await resolvePortfolioSender(mission.marqueId);

  const versions = new Map<"fr" | "en", { subject: string; body: string }>();
  versions.set(sourceLang, { subject: subjectTpl, body: bodyTpl });
  const warnings: string[] = [];
  const getVersion = async (
    lang: "fr" | "en"
  ): Promise<{ subject: string; body: string }> => {
    const cached = versions.get(lang);
    if (cached) return cached;
    if (!subjectTpl && !bodyTpl) {
      const v = { subject: subjectTpl, body: bodyTpl };
      versions.set(lang, v);
      return v;
    }
    try {
      const tr = await translateEmail({
        subject: subjectTpl,
        bodyHtml: bodyTpl,
        targetLanguage: lang,
      });
      const v = { subject: tr.subject, body: tr.body };
      versions.set(lang, v);
      return v;
    } catch (e) {
      if (e instanceof TranslateEmailError) {
        warnings.push(
          `Traduction auto en ${lang === "en" ? "anglais" : "français"} indisponible : la version d'origine sera envoyée.`
        );
        const v = { subject: subjectTpl, body: bodyTpl };
        versions.set(lang, v);
        return v;
      }
      throw e;
    }
  };

  const previewGuardMarket = await castingGuardMarketForMission({
    missionId: mission.id,
    talentId: mission.talentId,
  });
  const allContacts = await filterAllowedCastingContacts(
    parseCastingContacts(mission.clientContacts),
    mission.targetBrand,
    previewGuardMarket
  );
  // Pas encore de contact sur la carte : on montre quand même l'aperçu avec
  // un contact fictif (les variables sont remplacées par Prénom / Nom) pour
  // voir le rendu final sans attendre l'ajout des contacts.
  const isSamplePreview = allContacts.length === 0;
  const previewContacts: CastingContact[] = isSamplePreview
    ? [{ firstname: "Prénom", lastname: "Nom", email: "contact@exemple.com", role: "" }]
    : allContacts;
  const alreadySent = extractAlreadySentEmails(mission.sentMessageIds);
  const newEmails = previewContacts
    .map((c) => (c.email || "").toLowerCase())
    .filter((e) => e && !alreadySent.has(e));
  const forceSend = Boolean(mission.forceSend);
  const blocked =
    forceSend || isSamplePreview
      ? new Set<string>()
      : await findEmailsBlockedByCooldown(newEmails, missionId);

  const recipients: CastingSendPreviewRecipient[] = [];
  for (const contact of previewContacts) {
    const email = (contact.email || "").toLowerCase();
    if (!email) continue;
    const isAlreadySent = alreadySent.has(email);
    const isBlocked = !isAlreadySent && blocked.has(email);
    const contactLang = resolveContactLang(email);
    const version = await getVersion(contactLang);
    const vars = {
      firstname: contact.firstname || "",
      lastname: contact.lastname || "",
      company: String(mission.targetBrand || ""),
      ownerFirstname: sender.ownerFirstname,
    };
    recipients.push({
      email,
      firstname: contact.firstname || "",
      lastname: contact.lastname || "",
      language: contactLang,
      translated: contactLang !== sourceLang,
      subject: ensureBrandInSubject(
        applyCastingTemplateVars(version.subject, vars),
        vars.company
      ),
      bodyHtml: applyCastingTemplateVars(version.body, vars),
      willSend: !isSamplePreview && !isAlreadySent && !isBlocked,
      skipReason: isSamplePreview
        ? "Exemple : aucun contact enregistré sur la carte. Les variables sont remplacées par des valeurs fictives (Prénom / Nom)."
        : isAlreadySent
        ? "Déjà contacté sur cette carte : ne recevra pas de nouvel envoi."
        : isBlocked
        ? `Cooldown anti-spam ${CASTING_COOLDOWN_DAYS}j actif (contacté récemment via une autre carte).`
        : null,
      ...(isSamplePreview ? { isSample: true } : {}),
    });
  }

  return {
    fromEmail: sender.fromEmail,
    targetBrand: String(mission.targetBrand || "").trim(),
    sourceLanguage: sourceLang,
    recipients,
    warnings,
  };
}

/**
 * Charge le PDF de présentation du projet outreach pour le joindre au mail
 * (si le toggle projet est activé et qu’un fichier est uploadé).
 */
async function loadCampaignPresentationAttachment(
  campaignId: string | null | undefined
): Promise<GmailAttachment[] | undefined> {
  const id = String(campaignId || "").trim();
  if (!id) return undefined;
  try {
    const campaign = await prisma.talentProspectingCampaign.findUnique({
      where: { id },
      select: {
        includePresentationInEmails: true,
        presentationPdfUrl: true,
        presentationFileName: true,
      },
    });
    if (
      !campaign?.includePresentationInEmails ||
      !campaign.presentationPdfUrl
    ) {
      return undefined;
    }
    const res = await fetch(campaign.presentationPdfUrl);
    if (!res.ok) {
      console.error(
        `[casting-auto-send] fetch présentation PDF échoué (${res.status})`,
        campaign.presentationPdfUrl
      );
      return undefined;
    }
    const content = Buffer.from(await res.arrayBuffer());
    if (content.length === 0) return undefined;
    // Gmail ~25 Mo ; on reste prudent.
    if (content.length > 20 * 1024 * 1024) {
      console.error(
        `[casting-auto-send] présentation PDF trop lourde (${content.length} octets)`
      );
      return undefined;
    }
    const filename =
      String(campaign.presentationFileName || "").trim() || "presentation.pdf";
    return [
      {
        filename: filename.toLowerCase().endsWith(".pdf")
          ? filename
          : `${filename}.pdf`,
        contentType: "application/pdf",
        content,
      },
    ];
  } catch (e) {
    console.error("[casting-auto-send] loadCampaignPresentationAttachment:", e);
    return undefined;
  }
}

/** Préfixe `sendError` pendant l’envoi initial — anti course client×cron. */
const CASTING_SEND_CLAIM = "__sending_cast__:";
const CASTING_SEND_CLAIM_TTL_MS = 10 * 60 * 1000;

function parseCastingSendClaimTs(error: string | null | undefined): number | null {
  if (!error?.startsWith(CASTING_SEND_CLAIM)) return null;
  const ts = Number(error.slice(CASTING_SEND_CLAIM.length));
  return Number.isFinite(ts) ? ts : null;
}

/**
 * Verrou atomique anti course (timer UI + cron toutes les 5 min).
 * Sans ça : même contact ×2–×4 à 3–5 s d’écart (Peugeot/Benjamin, Cabaia, Guerlain).
 */
async function claimCastingSendSlot(
  missionId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const contactMissionModel = (prisma as unknown as { contactMission: any })
    .contactMission;
  const touch = await contactMissionModel.findUnique({
    where: { id: missionId },
    select: { sendError: true },
  });
  if (!touch) return { ok: false, error: "Mission introuvable" };

  const claimTs = parseCastingSendClaimTs(touch.sendError);
  if (claimTs != null && Date.now() - claimTs < CASTING_SEND_CLAIM_TTL_MS) {
    return { ok: false, error: "Envoi déjà en cours." };
  }
  if (claimTs != null && Date.now() - claimTs >= CASTING_SEND_CLAIM_TTL_MS) {
    await contactMissionModel.update({
      where: { id: missionId },
      data: { sendError: null },
    });
  }

  const claimToken = `${CASTING_SEND_CLAIM}${Date.now()}`;
  const claimed = await contactMissionModel.updateMany({
    where: {
      id: missionId,
      OR: [
        { sendError: null },
        { NOT: { sendError: { startsWith: CASTING_SEND_CLAIM } } },
      ],
    },
    data: { sendError: claimToken },
  });
  if (claimed.count === 0) {
    return { ok: false, error: "Envoi déjà en cours." };
  }
  return { ok: true };
}

/** Libère le claim seulement s’il est encore posé (sinon on garde sendError réel). */
async function releaseCastingSendClaim(missionId: string): Promise<void> {
  const contactMissionModel = (prisma as unknown as { contactMission: any })
    .contactMission;
  await contactMissionModel
    .updateMany({
      where: {
        id: missionId,
        sendError: { startsWith: CASTING_SEND_CLAIM },
      },
      data: { sendError: null },
    })
    .catch((e: unknown) =>
      console.warn(`[executeCastingSend] release claim ${missionId}:`, e)
    );
}

/**
 * Envoi reel : pour chaque contact recevable (non bloque par cooldown ni
 * deja contacte avec succes sur cette mission), remplace les variables,
 * injecte le tracking, envoie via Gmail. Si la mission est deja SENT et
 * qu'on ajoute un nouveau contact, seuls les nouveaux contacts recoivent
 * le mail. Les anciennes lignes de `sentMessageIds` sont preservees.
 *
 * Anti-doublon : claim atomique (même bug que relances Pinko — timer UI × cron).
 */
export async function executeCastingSend(missionId: string): Promise<SendOutcome> {
  const claim = await claimCastingSendSlot(missionId);
  if (!claim.ok) {
    return {
      attempted: 0,
      succeeded: 0,
      failed: 0,
      errors: [claim.error],
      byEmail: {},
    };
  }
  try {
    return await executeCastingSendAfterClaim(missionId);
  } finally {
    await releaseCastingSendClaim(missionId);
  }
}

async function executeCastingSendAfterClaim(missionId: string): Promise<SendOutcome> {
  const contactMissionModel = (prisma as unknown as { contactMission: any }).contactMission;
  const mission = await contactMissionModel.findUnique({ where: { id: missionId } });
  if (!mission) {
    throw new Error("Mission introuvable");
  }
  try {
    const snap =
      mission.castingResearchSnapshot &&
      typeof mission.castingResearchSnapshot === "object"
        ? (mission.castingResearchSnapshot as Record<string, unknown>)
        : null;
    const isIndiv =
      snap?.indivPipeline === true ||
      String(snap?.promptVersion || "").startsWith("indiv-sales") ||
      Boolean(snap?.senderVoice);
    if (isIndiv) {
      const {
        isIndivQcBlockingSend,
        assessIndivSalesSecurity,
        hasBlockingIndivSecurityIssue,
        rewriteLocalhostKitUrlsInHtml,
        enforceIndivSenderIdentityInHtml,
      } = await import("@/lib/indiv-sales-copy");
      const { resolveIndivAssignedSender } = await import(
        "@/lib/indiv-sales-copy/mission-sender-server"
      );
      // File pending = déjà ackée à la planification (clic Envoyer).
      const pendingQueued = Array.isArray(snap?.pendingSendEmails)
        ? (snap!.pendingSendEmails as unknown[]).some((e) =>
            String(e || "").includes("@")
          )
        : false;
      if (
        !pendingQueued &&
        isIndivQcBlockingSend(mission.castingResearchSnapshot)
      ) {
        throw new Error(
          "INDIV_QC_REVIEW_REQUIRED — revue manuelle obligatoire avant envoi."
        );
      }
      // Aligné schedule-send : sans analyse commerciale, pas de gate CI.
      // Avec pending queue, l’approbation humaine a déjà été persistée.
      const hasCommercialIntel =
        snap?.commercialIntelligence &&
        typeof snap.commercialIntelligence === "object";
      if (hasCommercialIntel && !pendingQueued) {
        const {
          resolveCommercialSendGatesFromSnapshot,
          assertCanSendCommercial,
        } = await import("@/lib/commercial-intelligence-agent/send-gates");
        const ciGates = resolveCommercialSendGatesFromSnapshot(snap);
        const sendGate = assertCanSendCommercial(ciGates);
        if (!sendGate.ok) {
          throw new Error(
            `${sendGate.code || "INDIV_COMMERCIAL_SEND_BLOCKED"} — ${
              sendGate.error || "Envoi bloqué par la politique commerciale."
            }`
          );
        }
      }
      const assigned = await resolveIndivAssignedSender({
        contactMissionId: mission.id,
        marqueId: mission.marqueId,
      });
      const lang =
        String(mission.draftLanguage || "").toLowerCase() === "en"
          ? "en"
          : "fr";
      let bodyHtml = String(mission.draftEmailBody || "");
      bodyHtml = rewriteLocalhostKitUrlsInHtml(bodyHtml);
      bodyHtml = enforceIndivSenderIdentityInHtml(
        bodyHtml,
        assigned.ownerFirstname,
        lang
      );
      if (bodyHtml !== String(mission.draftEmailBody || "")) {
        await contactMissionModel.update({
          where: { id: mission.id },
          data: { draftEmailBody: bodyHtml },
        });
        mission.draftEmailBody = bodyHtml;
      }
      const sec = assessIndivSalesSecurity(
        `${mission.draftEmailSubject || ""}\n${bodyHtml}`,
        { stage: "send", assignedSender: assigned, language: lang }
      );
      if (hasBlockingIndivSecurityIssue(sec)) {
        throw new Error(
          `INDIV_TECH_BLOCK — ${sec
            .filter((i) => i.blocking)
            .map((i) => i.message)
            .join(" · ")}`
        );
      }
      // Envoi depuis la boîte portefeuille (pas de bascule silencieuse Leyna)
      (mission as { __indivAssignedFrom?: string }).__indivAssignedFrom =
        assigned.fromEmail;
      (mission as { __indivOwnerFirstname?: string }).__indivOwnerFirstname =
        assigned.ownerFirstname;
    }
  } catch (e) {
    if (
      e instanceof Error &&
      (e.message.startsWith("INDIV_QC") || e.message.startsWith("INDIV_TECH"))
    ) {
      throw e;
    }
  }
  const guardMarket = await castingGuardMarketForMission({
    missionId,
    talentId: mission.talentId,
  });
  if (isHardBlockedCastingBrand(mission.targetBrand, { market: guardMarket })) {
    throw new Error(
      "Envoi bloqué : marque L’Oréal / Nyx — aucun mail casting ne peut partir vers ce groupe."
    );
  }

  const presentationAttachments = await loadCampaignPresentationAttachment(
    mission.campaignId
  );

  // File pending (envoi séparé) : ne pas faire échouer Clarisse à cause de Louise.
  const snapForPending =
    mission.castingResearchSnapshot &&
    typeof mission.castingResearchSnapshot === "object"
      ? (mission.castingResearchSnapshot as Record<string, unknown>)
      : null;
  const pendingForReadiness = Array.isArray(snapForPending?.pendingSendEmails)
    ? (snapForPending!.pendingSendEmails as unknown[])
        .map((e) => String(e || "").trim().toLowerCase())
        .filter((e) => e.includes("@"))
    : [];
  if (isSalesWritingAgentMission(mission.castingResearchSnapshot)) {
    const readiness = evaluateSwaMissionSendReadiness({
      snap: mission.castingResearchSnapshot,
      clientContacts: mission.clientContacts,
      emails:
        pendingForReadiness.length > 0 ? pendingForReadiness : undefined,
      // Ack déjà persisté à la planification ; garde-fou soft si flags encore chauds.
      humanSendAck: pendingForReadiness.length > 0,
    });
    if (!readiness.canShowReadyToSend) {
      throw new Error(
        `SWA_SEND_BLOCKED — ${
          readiness.blockingReasons[0] ||
          "Brouillons SWA non envoyables (QC / validation)."
        }`
      );
    }
  }

  const subjectTpl = String(mission.draftEmailSubject || "").trim();
  const bodyRaw = String(mission.draftEmailBody || "").trim();
  const missionTalents = await loadMissionTalentsForSend(mission);
  const bodyTpl = normalizeEditorHtmlForEmail(
    upgradeTalentLinksInHtml(bodyRaw, missionTalents)
  );

  // Traduction auto (FR<->EN) — même système que /outreach, MAIS la langue
  // cible est captée AUTOMATIQUEMENT depuis la fiche client : chaque contact
  // reçoit le mail dans sa langue (MarqueContact.language), sans réglage manuel.
  // Le brouillon est rédigé dans `draftLanguage` (source). Si la langue d'un
  // contact diffère de la source, le mail est traduit (une seule fois par
  // langue, réutilisé pour tous les contacts de cette langue). En cas d'échec,
  // on retombe sur la version d'origine (l'erreur est consignée dans sendError).
  const sourceLang: "fr" | "en" =
    String(mission.draftLanguage || "").toLowerCase() === "en" ? "en" : "fr";
  // Sélecteur mission = fallback. La langue posée en carto (fiche CRM
  // FR+BE) prime — sinon un défaut « FR » pipeline écrase l’EN étape 2.
  const missionLang: "fr" | "en" | null =
    String(mission.clientLanguage || "").toUpperCase() === "EN"
      ? "en"
      : String(mission.clientLanguage || "").toUpperCase() === "FR"
        ? "fr"
        : null;
  const fallbackLang: "fr" | "en" = missionLang || sourceLang;

  const contactLangByEmail = await loadBrandContactLanguages(mission);
  const resolveContactLang = (email: string): "fr" | "en" => {
    const fromCrm = contactLangByEmail.get(email);
    if (fromCrm) return fromCrm;
    if (missionLang) return missionLang;
    return fallbackLang;
  };
  const indivFrom = String(
    (mission as { __indivAssignedFrom?: string }).__indivAssignedFrom || ""
  )
    .trim()
    .toLowerCase();
  const indivOwner = String(
    (mission as { __indivOwnerFirstname?: string }).__indivOwnerFirstname || ""
  ).trim();
  const sender = indivFrom.includes("@")
    ? {
        fromEmail: indivFrom,
        ownerFirstname: indivOwner || (await resolvePortfolioSender(mission.marqueId)).ownerFirstname,
        assignedToId: null as string | null,
        usedFallback: false,
      }
    : await resolvePortfolioSender(mission.marqueId);
  const fromEmail = sender.fromEmail;
  const ownerFirstname = sender.ownerFirstname;

  // Cache des versions traduites par langue (la source n'est jamais retraduite).
  const versions = new Map<"fr" | "en", { subject: string; body: string }>();
  versions.set(sourceLang, { subject: subjectTpl, body: bodyTpl });
  const translationErrors: string[] = [];
  const getVersion = async (
    lang: "fr" | "en"
  ): Promise<{ subject: string; body: string }> => {
    const cached = versions.get(lang);
    if (cached) return cached;
    if (!subjectTpl && !bodyTpl) {
      const v = { subject: subjectTpl, body: bodyTpl };
      versions.set(lang, v);
      return v;
    }
    try {
      const tr = await translateEmail({
        subject: subjectTpl,
        bodyHtml: bodyTpl,
        targetLanguage: lang,
      });
      const v = { subject: tr.subject, body: tr.body };
      versions.set(lang, v);
      return v;
    } catch (e) {
      if (e instanceof TranslateEmailError) {
        translationErrors.push(
          `Traduction auto en ${lang === "en" ? "anglais" : "français"} indisponible : version d'origine envoyée.`
        );
        const v = { subject: subjectTpl, body: bodyTpl };
        versions.set(lang, v);
        return v;
      }
      throw e;
    }
  };

  const snapPending =
    mission.castingResearchSnapshot &&
    typeof mission.castingResearchSnapshot === "object"
      ? (mission.castingResearchSnapshot as Record<string, unknown>)
      : null;
  // Si pendingSendEmails est présent (même []), on n’envoie QUE cette file —
  // jamais le reste des clientContacts (ex. Louise décochée).
  const hasPendingQueue =
    snapPending != null &&
    Object.prototype.hasOwnProperty.call(snapPending, "pendingSendEmails");
  const pendingSendEmails = Array.isArray(snapPending?.pendingSendEmails)
    ? (snapPending!.pendingSendEmails as unknown[])
        .map((e) => String(e || "").trim().toLowerCase())
        .filter((e) => e.includes("@"))
    : [];
  const pendingSet = hasPendingQueue ? new Set(pendingSendEmails) : null;

  const allContacts = await filterAllowedCastingContacts(
    parseCastingContacts(mission.clientContacts).filter((c) =>
      pendingSet
        ? pendingSet.has(String(c.email || "").trim().toLowerCase())
        : true
    ),
    mission.targetBrand,
    guardMarket
  );
  const alreadySent = extractAlreadySentEmails(mission.sentMessageIds);
  const newContacts = allContacts.filter(
    (c) => !alreadySent.has((c.email || "").toLowerCase())
  );
  const emails = newContacts.map((c) => c.email!);
  // forceSend = projet urgent : ignore plafonds email + marque indiv, jamais l'opt-out.
  const line = await resolveMissionSendLine(missionId);

  if (line === "indiv" && !mission.forceSend) {
    const brandGuard = await evaluateIndivBrandSendGuard(
      {
        id: missionId,
        talentId: mission.talentId,
        creatorName: mission.creatorName,
        marqueId: mission.marqueId,
        targetBrandKey: mission.targetBrandKey,
        targetBrand: mission.targetBrand,
      },
      { force: false }
    );
    if (!brandGuard.allowed) {
      return {
        attempted: newContacts.length,
        succeeded: 0,
        failed: newContacts.length,
        errors: [brandGuard.message],
        byEmail: Object.fromEntries(
          newContacts.map((c) => [
            (c.email || "").toLowerCase(),
            { error: brandGuard.message },
          ])
        ),
      };
    }
  }

  const { blocked: blockedList } = await filterEmailsBySendGuard(emails, {
    excludeMissionId: missionId,
    line,
    force: Boolean(mission.forceSend),
  });
  const blocked = new Set(blockedList.map((b) => b.email));

  const outcome: SendOutcome = {
    attempted: 0,
    succeeded: 0,
    failed: 0,
    errors: [],
    byEmail: {},
  };

  const previousMessages: Record<string, SentMessageRecord> =
    mission.sentMessageIds && typeof mission.sentMessageIds === "object"
      ? { ...(mission.sentMessageIds as Record<string, SentMessageRecord>) }
      : {};

  const now = new Date();
  const stagger = shouldStaggerBulk(newContacts.length);

  // Assigne un créneau (7h30–19h, gap 3 min, reprise J+1 7h30) aux contacts
  // pas encore planifiés / envoyés.
  if (stagger) {
    const needSchedule = newContacts.filter((c) => {
      const email = (c.email || "").toLowerCase();
      if (!email || blocked.has(email)) return false;
      const rec = previousMessages[email];
      return !rec?.pendingSendAt;
    });
    if (needSchedule.length > 0) {
      const times = computeStaggeredSendTimesFrom(needSchedule.length, now);
      for (let i = 0; i < needSchedule.length; i += 1) {
        const email = (needSchedule[i].email || "").toLowerCase();
        previousMessages[email] = {
          ...previousMessages[email],
          pendingSendAt: times[i]!.toISOString(),
        };
      }
    }
  }

  // Blocages cooldown : on les enregistre tout de suite (pas d'attente pacing).
  for (const contact of newContacts) {
    const email = (contact.email || "").toLowerCase();
    if (!email || !blocked.has(email)) continue;
    // Déjà consigné lors d'un passage précédent (vague étalée).
    if (previousMessages[email]?.error && !previousMessages[email]?.messageId) {
      continue;
    }
    outcome.attempted += 1;
    outcome.failed += 1;
    const detail =
      blockedList.find((b) => b.email === email)?.guard.message ||
      `${email} : plafond 1 mail/mois sur cette ligne`;
    outcome.errors.push(detail);
    outcome.byEmail[email] = { error: detail };
  }

  const dueSendable = newContacts.filter((c) => {
    const email = (c.email || "").toLowerCase();
    if (!email || blocked.has(email)) return false;
    if (!stagger) return true;
    const pending = previousMessages[email]?.pendingSendAt;
    if (!pending) return true;
    return new Date(pending).getTime() <= now.getTime();
  });

  // Rien à envoyer maintenant : on fige les créneaux et on reporte.
  if (stagger && dueSendable.length === 0) {
    let nextAt: Date | null = null;
    for (const c of newContacts) {
      const email = (c.email || "").toLowerCase();
      if (!email || blocked.has(email)) continue;
      if (outcome.byEmail[email]?.messageId) continue;
      const pending = previousMessages[email]?.pendingSendAt;
      if (!pending) continue;
      const t = new Date(pending);
      if (!nextAt || t.getTime() < nextAt.getTime()) nextAt = t;
    }
    const mergedEarly = { ...previousMessages, ...outcome.byEmail };
    const stillPending = newContacts.some((c) => {
      const email = (c.email || "").toLowerCase();
      if (!email || blocked.has(email)) return false;
      const rec = mergedEarly[email];
      return !(rec?.messageId && !rec.error);
    });
    await contactMissionModel.update({
      where: { id: missionId },
      data: {
        sentMessageIds: mergedEarly,
        sendError: outcome.errors.length > 0 ? outcome.errors.join(" | ") : null,
        scheduledSendAt: stillPending ? nextAt : null,
        ...(mission.forceSend && !stillPending
          ? {
              forceSend: false,
              brandCooldownUntil: null,
              brandCooldownReason: null,
            }
          : {}),
      },
    });
    return outcome;
  }

  // 1 mail Gmail max / passage si vague multi-contacts (cron toutes les ~5 min).
  const sendQueue = stagger ? dueSendable.slice(0, 1) : dueSendable;

  const swaSnap = mission.castingResearchSnapshot;
  const swaSend = isSalesWritingAgentMission(swaSnap);

  for (const contact of sendQueue) {
    const email = (contact.email || "").toLowerCase();
    if (!email) continue;
    outcome.attempted += 1;
    const contactLang = resolveContactLang(email);
    const content = resolveCastingMailContentForContact({
      snap: swaSnap,
      clientContacts: mission.clientContacts,
      contact,
      legacySubject: subjectTpl,
      legacyBodyHtml: bodyTpl,
      targetBrand: String(mission.targetBrand || ""),
      ownerFirstname,
    });
    if (!content.ok) {
      outcome.failed += 1;
      outcome.errors.push(content.error);
      outcome.byEmail[email] = { error: content.error };
      continue;
    }
    // SWA : contenu individuel. Legacy : version traduite du template partagé.
    let versionSubject = content.subject;
    let versionBody = content.bodyHtml;
    if (!swaSend) {
      const version = await getVersion(contactLang);
      versionSubject = version.subject;
      versionBody = version.body;
    } else if (contactLang !== sourceLang) {
      try {
        const tr = await translateEmail({
          subject: content.subject,
          bodyHtml: content.bodyHtml,
          targetLanguage: contactLang,
        });
        versionSubject = tr.subject;
        versionBody = tr.body;
      } catch (e) {
        if (!(e instanceof TranslateEmailError)) throw e;
        translationErrors.push(
          `Traduction SWA ${email} → ${contactLang} indisponible — version source.`
        );
      }
    }
    const personalizedSubject = ensureBrandInSubject(
      applyCastingTemplateVars(versionSubject, {
        firstname: contact.firstname || "",
        lastname: contact.lastname || "",
        company: String(mission.targetBrand || ""),
        ownerFirstname,
      }),
      String(mission.targetBrand || "")
    );
    const personalizedBody = applyCastingTemplateVars(versionBody, {
      firstname: contact.firstname || "",
      lastname: contact.lastname || "",
      company: String(mission.targetBrand || ""),
      ownerFirstname,
    });
    if (swaSend && /\{\{\s*[\w.\s]+\s*\}\}/.test(`${personalizedSubject}\n${personalizedBody}`)) {
      outcome.failed += 1;
      const err = `Variables non résolues — envoi SWA bloqué pour ${email}`;
      outcome.errors.push(err);
      outcome.byEmail[email] = { error: err };
      continue;
    }
    const trackedBody = injectCastingTracking(
      scrubIdentityLabels(personalizedBody),
      missionId,
      email
    );
    try {
      const messageId = await sendGmail({
        fromEmail,
        to: email,
        subject: personalizedSubject,
        htmlBody: trackedBody,
        attachments: presentationAttachments,
      });
      outcome.succeeded += 1;
      outcome.byEmail[email] = {
        messageId,
        threadId: messageId,
        fromEmail,
      };
      // Persist immédiat : si crash / timeout après Gmail, le prochain claim
      // voit alreadySent et ne renvoie pas (évite ×2 après TTL).
      const { pendingSendAt: _p, error: _e, ...kept } =
        previousMessages[email] || {};
      previousMessages[email] = {
        ...kept,
        messageId,
        threadId: messageId,
        fromEmail,
      };
      await contactMissionModel
        .update({
          where: { id: missionId },
          data: { sentMessageIds: { ...previousMessages } },
        })
        .catch((e: unknown) =>
          console.warn(`[executeCastingSend] early persist ${email}:`, e)
        );
    } catch (error) {
      outcome.failed += 1;
      const msg = error instanceof Error ? error.message : "Erreur Gmail inconnue";
      outcome.errors.push(`${email} : ${msg}`);
      outcome.byEmail[email] = { error: msg, fromEmail };
    }
  }

  const mergedMessages = { ...previousMessages, ...outcome.byEmail };

  // Prochain créneau encore en attente (contacts non envoyés avec pending).
  let nextScheduledAt: Date | null = null;
  for (const c of newContacts) {
    const email = (c.email || "").toLowerCase();
    if (!email) continue;
    const rec = mergedMessages[email];
    if (rec?.messageId && !rec.error) continue;
    if (blocked.has(email)) continue;
    const pending = rec?.pendingSendAt;
    if (!pending) continue;
    const t = new Date(pending);
    if (t.getTime() <= now.getTime()) {
      // Dû mais pas traité ce passage (cap 1/run) → dès le prochain cron.
      if (!nextScheduledAt || now.getTime() < nextScheduledAt.getTime()) {
        nextScheduledAt = now;
      }
      continue;
    }
    if (!nextScheduledAt || t.getTime() < nextScheduledAt.getTime()) {
      nextScheduledAt = t;
    }
  }

  const remainingToSend = newContacts.some((c) => {
    const email = (c.email || "").toLowerCase();
    if (!email || blocked.has(email)) return false;
    const rec = mergedMessages[email];
    return !(rec?.messageId && !rec.error);
  });

  // Si sentAt existe déjà, on le garde (relances J+3). Mais si le stage est
  // encore DRAFTED_FOR_VALIDATION alors que des mails sont partis, on doit
  // quand même passer en SENT — sinon la carte reste bloquée dans
  // « prêt à envoyer ».
  const wasAlreadySent = Boolean(mission.sentAt);
  const stillDrafted =
    String(mission.stage || "") === "DRAFTED_FOR_VALIDATION";
  const stageUpdate =
    outcome.succeeded > 0 && (!wasAlreadySent || stillDrafted)
      ? {
          stage: "SENT" as const,
          status: "SENT" as const,
          ...(wasAlreadySent ? {} : { sentAt: new Date() }),
        }
      : {};

  const combinedErrors =
    translationErrors.length > 0
      ? [...translationErrors, ...outcome.errors]
      : outcome.errors;

  const clearPendingSend =
    pendingSet &&
    (!remainingToSend ||
      [...pendingSet].every((e) => {
        const rec = mergedMessages[e];
        return Boolean(rec?.messageId && !rec.error);
      }));

  await contactMissionModel.update({
    where: { id: missionId },
    data: {
      ...stageUpdate,
      sentMessageIds: mergedMessages,
      sendError: combinedErrors.length > 0 ? combinedErrors.join(" | ") : null,
      scheduledSendAt: remainingToSend ? nextScheduledAt : null,
      // Flag de forcage : on ne le consomme que quand toute la vague est finie.
      ...(mission.forceSend && !remainingToSend
        ? {
            forceSend: false,
            brandCooldownUntil: null,
            brandCooldownReason: null,
          }
        : {}),
      ...(outcome.succeeded > 0 && bodyTpl !== bodyRaw ? { draftEmailBody: bodyTpl } : {}),
      ...(snapPending && (clearPendingSend || pendingSet)
        ? {
            castingResearchSnapshot: (() => {
              const next = { ...snapPending };
              if (clearPendingSend) {
                delete next.pendingSendEmails;
                delete next.pendingSendDrafts;
                return next;
              }
              // Envois partiels : retire seulement les emails déjà partis.
              const stillPending = [...(pendingSet || [])].filter((e) => {
                const rec = mergedMessages[e];
                return !(rec?.messageId && !rec.error);
              });
              next.pendingSendEmails = stillPending;
              const drafts =
                next.pendingSendDrafts &&
                typeof next.pendingSendDrafts === "object" &&
                !Array.isArray(next.pendingSendDrafts)
                  ? {
                      ...(next.pendingSendDrafts as Record<string, unknown>),
                    }
                  : {};
              for (const e of Object.keys(drafts)) {
                if (!stillPending.includes(e)) delete drafts[e];
              }
              next.pendingSendDrafts = drafts;
              return next;
            })(),
          }
        : {}),
    },
  });

  if (outcome.succeeded > 0) {
    try {
      const { mirrorCondensationSend } = await import("@/lib/brand-condensation");
      const sentAt =
        (stageUpdate as { sentAt?: Date }).sentAt ||
        mission.sentAt ||
        new Date();
      await mirrorCondensationSend({
        primaryMissionId: missionId,
        sentAt,
        sentMessageIds: mergedMessages,
        status: "SENT",
      });
    } catch (mirrorErr) {
      console.error("mirrorCondensationSend:", mirrorErr);
    }

    // Métriques indiv (prompt version / envoi) — soft-fail.
    try {
      const line = await resolveMissionSendLine(missionId);
      if (line === "indiv") {
        const snap =
          mission.castingResearchSnapshot &&
          typeof mission.castingResearchSnapshot === "object"
            ? (mission.castingResearchSnapshot as Record<string, unknown>)
            : {};
        const { upsertIndivProspectingMetric } = await import(
          "@/lib/indiv-sales-copy"
        );
        const { resolvePortfolioSender } = await import(
          "@/lib/marque-portfolio-server"
        );
        const portfolio = await resolvePortfolioSender(mission.marqueId);
        await upsertIndivProspectingMetric({
          missionId,
          promptVersion: String(snap.promptVersion || "legacy"),
          senderEmail: portfolio.fromEmail || null,
          senderVoice: String(snap.senderVoice || ""),
          talentId: mission.talentId,
          talentName: mission.creatorName,
          marqueId: mission.marqueId,
          brandName: String(mission.targetBrand || ""),
          sentAt:
            (stageUpdate as { sentAt?: Date }).sentAt ||
            mission.sentAt ||
            new Date(),
        });
      }
    } catch (metricErr) {
      console.warn("[indiv-metrics] send hook:", metricErr);
    }

    // Enrôlement CRM outreach si le contact n'y est pas encore.
    // Ne modifie PAS une cible déjà suivie (lignes indépendantes).
    const createdById = String(mission.createdById || "").trim();
    if (createdById) {
      const sentAt =
        (stageUpdate as { sentAt?: Date }).sentAt ||
        mission.sentAt ||
        new Date();
      for (const contact of newContacts) {
        const email = (contact.email || "").toLowerCase();
        if (!email || !outcome.byEmail[email]?.messageId) continue;
        try {
          await enrollIfMissingAfterPipelineSend({
            email,
            firstname: contact.firstname,
            lastname: contact.lastname,
            company: String(mission.targetBrand || ""),
            marqueId: mission.marqueId || null,
            language: resolveContactLang(email),
            createdById,
            sentAt,
            sourceLabel: "Mail pipeline casting envoyé",
          });
        } catch (enrollErr) {
          console.warn(
            `[executeCastingSend] enroll outreach ${email}:`,
            enrollErr
          );
        }
      }
    }
  }

  return outcome;
}

/**
 * Template du mail de relance J+3 (manuel ou cron).
 * - Court volontairement : à J+3 le mail initial est encore frais, son rôle est
 *   de remonter dans la boîte avec une vraie question (la relance « valeur
 *   ajoutée » media kit/stats/call, c'est la relance 2 à J+10)
 * - Personnalisé talent x marque
 * - Variables : {{contact.firstname}} → Bonjour Marie / Bonjour
 * - Signature = {{owner.firstname}} (Joey / Leyna selon la boîte d’envoi)
 */
export function buildDefaultRelanceTemplate(
  targetBrand: string,
  language: "fr" | "en" = "fr",
  creatorName?: string,
  /** @deprecated Ignoré — ne plus injecter le titre interne du projet dans le mail. */
  _projectTitle?: string | null
): string {
  const brand = (targetBrand || "").trim();
  const talent = (creatorName || "").trim().replace(/\s+/g, " ");

  if (language === "en") {
    const brandPart = brand ? `<strong>${brand}</strong>` : `your brand`;
    const talentPart = talent ? `<strong>${talent}</strong>` : null;

    return [
      `<p>Hi {{contact.firstname}},</p>`,
      `<p>I hope you're doing well 😊</p>`,
      talentPart
        ? `<p>I'm following up on the collaboration I suggested between ${talentPart} and ${brandPart} — a profile that can really bring your next activations to life, with content that feels native and performs.</p>`
        : `<p>I'm following up on my collaboration proposal for ${brandPart} — an activation designed to bring your next campaigns to life with creators who convert.</p>`,
      `<p>Availability moves fast on our side: if the timing works for you, I can lock everything in quickly (media kit, estimates, content angles).</p>`,
      `<p>Would you be interested in ${talent ? "this creator" : "these creators"}, or could you let me know <strong>what your next campaigns would be</strong>?</p>`,
      `<p>Best regards,<br/><strong>{{owner.firstname}}</strong><br/>Glow Up Agence</p>`,
    ].join("");
  }

  const brandPart = brand ? `<strong>${brand}</strong>` : `votre marque`;
  const talentPart = talent ? `<strong>${talent}</strong>` : null;

  return [
    `<p>Bonjour {{contact.firstname}},</p>`,
    `<p>J'espère que vous allez bien 😊</p>`,
    talentPart
      ? `<p>Je reviens vers vous au sujet de la collaboration entre ${talentPart} et ${brandPart} — un profil qui peut vraiment faire vivre vos prochaines activations, avec un contenu natif et performant.</p>`
      : `<p>Je reviens vers vous au sujet de ma proposition de collaboration pour ${brandPart} — une activation pensée pour faire vivre vos prochaines campagnes avec des créateurs qui convertissent.</p>`,
    `<p>Les disponibilités bougent vite de notre côté : si le timing vous convient, je peux tout verrouiller rapidement (media kit, estimations, angles de contenus).</p>`,
    `<p>Seriez-vous intéressé par ${talent ? "ce créateur" : "ces créateurs"}, ou pourriez-vous me dire <strong>quelles seraient vos prochaines campagnes</strong> ?</p>`,
    `<p>Belle journée,<br/><strong>{{owner.firstname}}</strong><br/>Glow Up Agence</p>`,
  ].join("");
}

function formatTalentListHtml(names: string[]): string {
  const cleaned = names.map((n) => n.trim()).filter(Boolean);
  if (cleaned.length === 0) return "nos talents";
  if (cleaned.length === 1) return `<strong>${cleaned[0]}</strong>`;
  if (cleaned.length === 2) {
    return `<strong>${cleaned[0]}</strong> et <strong>${cleaned[1]}</strong>`;
  }
  const head = cleaned
    .slice(0, -1)
    .map((n) => `<strong>${n}</strong>`)
    .join(", ");
  return `${head} et <strong>${cleaned[cleaned.length - 1]}</strong>`;
}

/** Liste les talents uniquement — jamais le titre interne du projet (trop CRM). */
function formatProjectsListHtml(
  projects: Array<{ creatorName: string; projectTitle: string | null }>,
  _language: "fr" | "en"
): string {
  const seen = new Set<string>();
  const items: string[] = [];
  for (const p of projects) {
    const name = (p.creatorName || "").trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(`→ <strong>${name}</strong>`);
  }
  return items.join("<br />");
}

export type CondensationRelanceProject = {
  creatorName: string;
  projectTitle?: string | null;
};

/** Relance J+3 pour un mail condensé (plusieurs projets / talents). */
export function buildCondensationRelanceTemplate(
  targetBrand: string,
  creatorNames: string[],
  language: "fr" | "en" = "fr",
  /** @deprecated Titres projets internes — non injectés dans le mail. */
  _projects?: CondensationRelanceProject[] | null
): string {
  const brand = (targetBrand || "").trim();
  const talentsHtml = formatTalentListHtml(creatorNames);

  if (language === "en") {
    const brandPart = brand ? `<strong>${brand}</strong>` : `your brand`;
    return [
      `<p>Hi {{contact.firstname}},</p>`,
      `<p>I hope you're doing well 😊</p>`,
      `<p>I'm following up on our multi-talent proposal for ${brandPart}, with ${talentsHtml} — several strong angles to activate your brand with content that feels native and converts.</p>`,
      `<p>We can move fast: media kits, performance estimates and tailored content ideas ready to send as soon as you give us the green light.</p>`,
      `<p>Would you be interested in these creators, or could you let me know <strong>what your next campaigns would be</strong>?</p>`,
      `<p>Best regards,<br/><strong>{{owner.firstname}}</strong><br/>Glow Up Agence</p>`,
    ].join("");
  }

  const brandPart = brand ? `<strong>${brand}</strong>` : `votre marque`;
  return [
    `<p>Bonjour {{contact.firstname}},</p>`,
    `<p>J'espère que vous allez bien 😊</p>`,
    `<p>Je reviens vers vous sur notre proposition multi-talents pour ${brandPart}, avec ${talentsHtml} — plusieurs angles forts pour activer votre marque avec du contenu natif et qui convertit.</p>`,
    `<p>On peut avancer vite : media kits, estimations de performance et idées de contenus sur mesure prêts à partir dès votre feu vert.</p>`,
    `<p>Seriez-vous intéressé par ces créateurs, ou pourriez-vous me dire <strong>quelles seraient vos prochaines campagnes</strong> ?</p>`,
    `<p>Belle journée,<br/><strong>{{owner.firstname}}</strong><br/>Glow Up Agence</p>`,
  ].join("");
}

/** Relance 2 (valeur ajoutée) pour un mail condensé multi-projets. */
export function buildCondensationRelance2Template(
  targetBrand: string,
  creatorNames: string[],
  language: "fr" | "en" = "fr",
  firstSentAt?: Date | null,
  /** @deprecated Titres projets internes — non injectés dans le mail. */
  _projects?: CondensationRelanceProject[] | null
): string {
  const brand = (targetBrand || "").trim();
  const talentsHtml = formatTalentListHtml(creatorNames);
  const n = Math.max(creatorNames.filter(Boolean).length, 2);

  if (language === "en") {
    const brandPart = brand ? `<strong>${brand}</strong>` : `your brand`;
    const intro = firstSentAt
      ? `One last follow-up on my message from ${formatRelanceDate(firstSentAt, "en")} — I presented ${talentsHtml} for a high-impact collaboration with ${brandPart}.`
      : `One last follow-up on my previous message — I presented ${talentsHtml} for a high-impact collaboration with ${brandPart}.`;

    return [
      `Hi {{contact.firstname}},`,
      `<br /><br />`,
      `I hope you're doing well 😊`,
      `<br /><br />`,
      intro,
      `<br /><br />`,
      `To make the decision effortless, I can send you right away:`,
      `<br />`,
      `→ the ${n} creators' full media kits<br />`,
      `→ audience &amp; engagement stats for each<br />`,
      `→ content ideas tailored to ${brandPart}`,
      `<br /><br />`,
      `These profiles are ready to activate — you'd get native content, clear reach estimates, and a setup we can launch quickly.`,
      `<br /><br />`,
      `Would you be interested in these creators, or could you let me know <strong>what your next campaigns would be</strong>?`,
      `<br /><br />`,
      `And if this isn't the right moment or the right contact, just let me know — happy to follow up later.`,
      `<br /><br />`,
      `Have a great day,<br /><strong>{{owner.firstname}}</strong><br />Glow Up Agence`,
    ].join("");
  }

  const brandPart = brand ? `<strong>${brand}</strong>` : `votre marque`;
  const intro = firstSentAt
    ? `Un dernier suivi suite à mon message du ${formatRelanceDate(firstSentAt, "fr")} — je vous présentais ${talentsHtml} pour une collaboration à fort impact avec ${brandPart}.`
    : `Un dernier suivi suite à mon précédent message — je vous présentais ${talentsHtml} pour une collaboration à fort impact avec ${brandPart}.`;

  return [
    `Bonjour {{contact.firstname}},`,
    `<br /><br />`,
    `J'espère que vous allez bien 😊`,
    `<br /><br />`,
    intro,
    `<br /><br />`,
    `Pour vous faciliter la décision, je peux vous envoyer immédiatement :`,
    `<br />`,
    `→ les media kits complets des ${n} profils<br />`,
    `→ leurs statistiques d'audience &amp; d'engagement<br />`,
    `→ des idées de contenus pensées pour ${brandPart}`,
    `<br /><br />`,
    `Ces profils sont prêts à activer — contenu natif, estimations de reach claires, et un set-up qu'on peut lancer rapidement.`,
    `<br /><br />`,
    `Seriez-vous intéressé par ces créateurs, ou pourriez-vous me dire <strong>quelles seraient vos prochaines campagnes</strong> ?`,
    `<br /><br />`,
    `Et si ce n'est pas le bon moment ou que je ne m'adresse pas à la bonne personne, dites-le-moi simplement — je reviendrai vers vous plus tard.`,
    `<br /><br />`,
    `Belle journée à vous,<br /><strong>{{owner.firstname}}</strong><br />Glow Up Agence`,
  ].join("");
}

/** Date du premier mail formatée (« 18 juin 2026 » / « June 18, 2026 »). */
function formatRelanceDate(date: Date, language: "fr" | "en"): string {
  return new Intl.DateTimeFormat(language === "en" ? "en-US" : "fr-FR", {
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(date);
}

/**
 * Modèle de relance J+3 du module Outreach (cycle client) : relance « valeur
 * ajoutée » qui rappelle la proposition initiale (date du premier mail), propose
 * des éléments concrets (media kits, reach…) et demande l'intérêt / les prochaines campagnes.
 */
export function buildOutreachRelanceTemplate(
  targetBrand: string,
  language: "fr" | "en" = "fr",
  firstSentAt?: Date | null
): string {
  const brand = (targetBrand || "").trim();

  if (language === "en") {
    const brandPart = brand ? `<strong>${brand}</strong>` : `your brand`;
    const intro = firstSentAt
      ? `I'm following up on my message from ${formatRelanceDate(firstSentAt, "en")} — I suggested a multi-talent activation for ${brandPart}, with complementary profiles to bring your next campaigns to life.`
      : `I'm following up on my previous message — I suggested a multi-talent activation for ${brandPart}, with complementary profiles to bring your next campaigns to life.`;

    return [
      `Hi {{contact.firstname}},`,
      `<br /><br />`,
      `I hope you're doing well 😊`,
      `<br /><br />`,
      intro,
      `<br /><br />`,
      `To help you project the results, I can send you right away:`,
      `<br />`,
      `→ the creators' full media kits<br />`,
      `→ reach &amp; engagement estimates<br />`,
      `→ content ideas tailored to your activations`,
      `<br /><br />`,
      `It's a ready-to-go package — several profiles, one clear pitch, and a fast launch if the timing works.`,
      `<br /><br />`,
      `Would you be interested in these creators, or could you let me know <strong>what your next campaigns would be</strong>?`,
      `<br /><br />`,
      `Have a great day,<br /><strong>{{owner.firstname}}</strong><br />Glow Up Agence`,
    ].join("");
  }

  const brandPart = brand ? `<strong>${brand}</strong>` : `votre marque`;
  const intro = firstSentAt
    ? `Je reviens vers vous suite à mon message du ${formatRelanceDate(firstSentAt, "fr")} — je vous proposais une activation multi-talents pour ${brandPart}, avec des profils complémentaires pour faire vivre vos prochaines campagnes.`
    : `Je reviens vers vous suite à mon précédent message — je vous proposais une activation multi-talents pour ${brandPart}, avec des profils complémentaires pour faire vivre vos prochaines campagnes.`;

  return [
    `Bonjour {{contact.firstname}},`,
    `<br /><br />`,
    `J'espère que vous allez bien 😊`,
    `<br /><br />`,
    intro,
    `<br /><br />`,
    `Pour vous aider à vous projeter sur les résultats, je peux vous envoyer immédiatement :`,
    `<br />`,
    `→ les media kits complets des créatrices<br />`,
    `→ les estimations de reach &amp; engagement<br />`,
    `→ des idées de contenus adaptés à vos activations`,
    `<br /><br />`,
    `C'est un package prêt à activer — plusieurs profils, un pitch clair, et un lancement rapide si le timing vous convient.`,
    `<br /><br />`,
    `Seriez-vous intéressé par ces créateurs, ou pourriez-vous me dire <strong>quelles seraient vos prochaines campagnes</strong> ?`,
    `<br /><br />`,
    `Belle journée à vous,<br /><strong>{{owner.firstname}}</strong><br />Glow Up Agence`,
  ].join("");
}

/**
 * Modèle de la relance 2 (J+10 ouvrés après la relance J+3) : relance « valeur
 * ajoutée » à la manière du module Outreach, personnalisée pour UN talent.
 * Rappelle la proposition initiale (date du premier mail), propose des éléments
 * concrets (media kit du talent, stats, idées de contenus) et demande l'intérêt /
 * les prochaines campagnes.
 */
export function buildCastingRelance2Template(
  targetBrand: string,
  creatorName: string,
  language: "fr" | "en" = "fr",
  firstSentAt?: Date | null,
  /** @deprecated Ignoré — ne plus injecter le titre interne du projet dans le mail. */
  _projectTitle?: string | null
): string {
  const brand = (targetBrand || "").trim();
  const talent = (creatorName || "").trim().replace(/\s+/g, " ");

  if (language === "en") {
    const brandPart = brand ? `<strong>${brand}</strong>` : `your brand`;
    const talentPart = talent ? `<strong>${talent}</strong>` : `our creator`;
    const intro = firstSentAt
      ? `One last follow-up on my message from ${formatRelanceDate(firstSentAt, "en")} — I suggested a collaboration between ${talentPart} and ${brandPart}.`
      : `One last follow-up on my previous message — I suggested a collaboration between ${talentPart} and ${brandPart}.`;

    return [
      `Hi {{contact.firstname}},`,
      `<br /><br />`,
      `I hope you're doing well 😊`,
      `<br /><br />`,
      intro,
      `<br /><br />`,
      `The fit between ${talentPart} and ${brandPart} is genuinely strong — authentic content, an audience that matches, and a format that can deliver real impact for your next campaign.`,
      `<br /><br />`,
      `To make it concrete, I can send you right away:`,
      `<br />`,
      `→ ${talent ? `${talent}'s` : "the creator's"} full media kit<br />`,
      `→ audience &amp; engagement stats<br />`,
      `→ content ideas tailored to ${brandPart}`,
      `<br /><br />`,
      `Would you be interested in this creator, or could you let me know <strong>what your next campaigns would be</strong>?`,
      `<br /><br />`,
      `And if this isn't the right moment or the right contact on your side, just let me know — I'll be happy to reach out at a better time.`,
      `<br /><br />`,
      `Have a great day,<br /><strong>{{owner.firstname}}</strong><br />Glow Up Agence`,
    ].join("");
  }

  const brandPart = brand ? `<strong>${brand}</strong>` : `votre marque`;
  const talentPart = talent ? `<strong>${talent}</strong>` : `notre talent`;
  const intro = firstSentAt
    ? `Un dernier suivi suite à mon message du ${formatRelanceDate(firstSentAt, "fr")} — je vous proposais une collaboration entre ${talentPart} et ${brandPart}.`
    : `Un dernier suivi suite à mon précédent message — je vous proposais une collaboration entre ${talentPart} et ${brandPart}.`;

  return [
    `Bonjour {{contact.firstname}},`,
    `<br /><br />`,
    `J'espère que vous allez bien 😊`,
    `<br /><br />`,
    intro,
    `<br /><br />`,
    `Le fit entre ${talentPart} et ${brandPart} est vraiment solide — contenu authentique, audience alignée, et un format capable de générer un vrai impact sur votre prochaine campagne.`,
    `<br /><br />`,
    `Pour concrétiser, je peux vous envoyer immédiatement :`,
    `<br />`,
    `→ le media kit complet de ${talent || "la créatrice"}<br />`,
    `→ ses statistiques d'audience &amp; d'engagement<br />`,
    `→ des idées de contenus pensées pour ${brandPart}`,
    `<br /><br />`,
    `Seriez-vous intéressé par ce créateur, ou pourriez-vous me dire <strong>quelles seraient vos prochaines campagnes</strong> ?`,
    `<br /><br />`,
    `Et si ce n'est pas le bon moment ou que je ne m'adresse pas à la bonne personne chez vous, dites-le-moi simplement — je reviendrai vers vous à un moment plus opportun.`,
    `<br /><br />`,
    `Belle journée à vous,<br /><strong>{{owner.firstname}}</strong><br />Glow Up Agence`,
  ].join("");
}

export type CastingRelanceRecipient = {
  email: string;
  firstname: string;
  lastname: string;
  threadId: string;
  body: string;
};

export type CastingRelanceSkipped = {
  email: string;
  firstname: string;
  lastname: string;
  reason: "replied" | "bounced";
};

export type CastingRelanceDraft = {
  subject: string;
  /** Corps modèle "neutre" {{prenom}} → utile pour édition côté UI */
  bodyTemplate: string;
  recipients: CastingRelanceRecipient[];
  /** Contacts exclus de la relance : ont répondu, ou adresse en bounce. */
  skipped: CastingRelanceSkipped[];
  targetBrand: string;
  /** 1 = relance J+3, 2 = relance « valeur ajoutée » (après R1). */
  round: 1 | 2;
};

/**
 * Construit la prévisualisation de la relance (sujet + corps par destinataire)
 * sans rien envoyer. Utilisé par le bouton "Relancer maintenant" du pipeline.
 *
 * Les contacts qui ont DÉJÀ RÉPONDU (vérifié thread par thread via Gmail) et
 * les adresses en bounce sont exclus des destinataires et listés dans
 * `skipped` : la relance ne part que vers les contacts restés sans réponse.
 *
 * `round` : 1 = template court J+3, 2 = template valeur ajoutée (après R1).
 * Si omis, déduit de l'état mission (`relanceSentAt` → round 2).
 */
export async function buildCastingRelanceDraft(
  missionId: string,
  options: { round?: 1 | 2 } = {}
): Promise<CastingRelanceDraft> {
  const contactMissionModel = (prisma as unknown as { contactMission: any }).contactMission;
  const mission = await contactMissionModel.findUnique({
    where: { id: missionId },
    include: { campaign: { select: { title: true } } },
  });
  if (!mission) throw new Error("Mission introuvable");

  const round: 1 | 2 =
    options.round === 1 || options.round === 2
      ? options.round
      : mission.relanceSentAt
        ? 2
        : 1;

  const sentByEmail =
    mission.sentMessageIds && typeof mission.sentMessageIds === "object"
      ? (mission.sentMessageIds as Record<string, SentMessageRecord>)
      : {};

  const relanceLang: "fr" | "en" =
    String(mission.clientLanguage || "").toUpperCase() === "EN" ? "en" : "fr";

  const subjectSrc = String(mission.draftEmailSubject || "").trim();
  const defaultSubjectBase =
    relanceLang === "en" ? "Our collaboration proposal" : "Notre proposition de collaboration";
  const targetBrand = String(mission.targetBrand || "").trim();
  const subject = (
    subjectSrc.toLowerCase().startsWith("re:")
      ? subjectSrc
      : `Re: ${subjectSrc || defaultSubjectBase}`
  )
    .replace(/\{\{\s*contact\.company\s*\}\}/gi, targetBrand || "—")
    .replace(/\{\{\s*contact\.marques\s*\}\}/gi, targetBrand || "—");

  const projectTitle =
    (mission.campaign?.title && String(mission.campaign.title).trim()) || null;
  const condensationCtx = await (async () => {
    try {
      const { getCondensationRelanceContext } = await import("@/lib/brand-condensation");
      return await getCondensationRelanceContext(missionId);
    } catch {
      return null;
    }
  })();
  const condensationNames = condensationCtx?.creators ?? null;
  const condensationProjects = condensationCtx?.projects ?? null;

  let bodyTemplate: string | null = null;
  try {
    const { generateCastingRelanceBody } = await import("@/lib/casting-relance-ai");
    const sendLine = await resolveMissionSendLine(missionId);
    const ai = await generateCastingRelanceBody({
      missionId,
      round,
      language: relanceLang,
      targetBrand,
      previousSubject: subjectSrc,
      previousBodyHtml: String(mission.draftEmailBody || ""),
      firstSentAt: mission.sentAt ? new Date(mission.sentAt) : null,
      creatorNames: condensationNames,
      sendLine,
    });
    bodyTemplate = ai?.bodyHtml?.trim() || null;
  } catch {
    bodyTemplate = null;
  }
  if (!bodyTemplate) {
    bodyTemplate =
      condensationNames && condensationNames.length >= 2
        ? round === 2
          ? buildCondensationRelance2Template(
              targetBrand,
              condensationNames,
              relanceLang,
              mission.sentAt ? new Date(mission.sentAt) : null,
              condensationProjects
            )
          : buildCondensationRelanceTemplate(
              targetBrand,
              condensationNames,
              relanceLang,
              condensationProjects
            )
        : round === 2
          ? buildCastingRelance2Template(
              targetBrand,
              String(mission.creatorName || ""),
              relanceLang,
              mission.sentAt ? new Date(mission.sentAt) : null,
              projectTitle
            )
          : buildDefaultRelanceTemplate(
              targetBrand,
              relanceLang,
              String(mission.creatorName || ""),
              projectTitle
            );
  }

  const recipients: CastingRelanceRecipient[] = [];
  const skipped: CastingRelanceSkipped[] = [];
  const activeContactEmails = new Set(
    parseCastingContacts(mission.clientContacts).map((c) =>
      (c.email || "").toLowerCase()
    )
  );
  for (const [email, record] of Object.entries(sentByEmail)) {
    if (!record?.threadId || record.error) continue;
    const emailKey = email.toLowerCase();
    // AO / contacts retirés de la carte / skipRelance : pas de relance.
    if (record.skipRelance || !activeContactEmails.has(emailKey)) continue;
    const contact = parseCastingContacts(mission.clientContacts).find(
      (c) => (c.email || "").toLowerCase() === emailKey
    );
    const firstname = contact?.firstname || "";
    const lastname = contact?.lastname || "";

    // Un contact qui a répondu (ou dont l'adresse est en bounce) est exclu
    // de la relance : elle ne part que vers ceux restés sans réponse.
    const threadFrom =
      (record.fromEmail || "").trim().toLowerCase() ||
      castingThreadFromEmail(sentByEmail);
    try {
      const activity = await checkThreadActivity(threadFrom, record.threadId);
      if (activity.replied) {
        skipped.push({ email, firstname, lastname, reason: "replied" });
        continue;
      }
      if (activity.bounced) {
        skipped.push({ email, firstname, lastname, reason: "bounced" });
        continue;
      }
    } catch {
      // Vérification impossible : on garde le contact dans la liste (le
      // garde-fou d'executeCastingRelance re-vérifiera à l'envoi).
    }

    const body = applyCastingTemplateVars(bodyTemplate, {
      firstname,
      lastname,
      company: targetBrand,
      ownerFirstname: ownerFirstnameFromEmail(threadFrom),
    });
    recipients.push({
      email,
      firstname,
      lastname,
      threadId: record.threadId,
      body,
    });
  }

  return { subject, bodyTemplate, recipients, skipped, targetBrand, round };
}

export type CastingRelanceSendOptions = {
  subjectOverride?: string;
  bodyOverride?: string;
  /**
   * Numéro de la relance : 1 = relance courte J+3 (défaut), 2 = relance
   * « valeur ajoutée » J+10 ouvrés après la relance 1 (style Outreach,
   * personnalisée talent). La relance 2 écrit dans relance2SentAt /
   * relance2MessageIds / relance2Error.
   */
  round?: 1 | 2;
  /**
   * Emails à NE PAS relancer (ex. contacts ayant déjà répondu). La relance
   * part quand même vers les autres destinataires de la mission : une réponse
   * d'un contact ne doit pas bloquer la relance des autres.
   */
  excludeEmails?: string[];
  /**
   * Si fourni (non vide), seuls ces emails sont relancés (intersection avec
   * les destinataires valides). Utile pour la sélection manuelle côté UI.
   */
  includeEmails?: string[];
  /**
   * Saute la vérification Gmail « ce contact a-t-il déjà répondu ? » faite
   * par défaut avant CHAQUE relance. À réserver au cron, qui vient de faire
   * cette vérification lui-même (évite de doubler les appels API Gmail).
   */
  skipReplyCheck?: boolean;
  /**
   * N’ajoute pas la citation du mail d’origine sous la relance.
   * Utile pour un renvoi « excuse formatage » (évite de republier le pavé).
   */
  skipQuotedOriginal?: boolean;
};

/** Préfixe stocké dans relance(2)Error pendant l’envoi — anti double-cron casting. */
const CASTING_RELANCE_CLAIM_R1 = "__sending_r1__:";
const CASTING_RELANCE_CLAIM_R2 = "__sending_r2__:";
const CASTING_RELANCE_CLAIM_TTL_MS = 15 * 60 * 1000;

function parseCastingRelanceClaimTs(
  error: string | null | undefined,
  prefix: string
): number | null {
  if (!error?.startsWith(prefix)) return null;
  const ts = Number(error.slice(prefix.length));
  return Number.isFinite(ts) ? ts : null;
}

/**
 * Verrou atomique anti course (cron casting ×2). Sans ça, Joey (et Leyna)
 * renvoient la même R1 à 5–15 s d’écart (Pinko / Eurostar / Levi’s / Loavies).
 */
async function claimCastingRelanceSlot(
  missionId: string,
  round: 1 | 2
): Promise<{ ok: true } | { ok: false; error: string }> {
  const contactMissionModel = (prisma as unknown as { contactMission: any })
    .contactMission;
  const prefix =
    round === 1 ? CASTING_RELANCE_CLAIM_R1 : CASTING_RELANCE_CLAIM_R2;
  const touch = await contactMissionModel.findUnique({
    where: { id: missionId },
    select: {
      relanceSentAt: true,
      relance2SentAt: true,
      relanceCancelledAt: true,
      relanceError: true,
      relance2Error: true,
    },
  });
  if (!touch) return { ok: false, error: "Mission introuvable" };
  if (touch.relanceCancelledAt) {
    return { ok: false, error: "Relances annulées pour cette mission." };
  }
  if (round === 1 && touch.relanceSentAt) {
    return { ok: false, error: "La relance 1 a déjà été envoyée." };
  }
  if (round === 2) {
    if (!touch.relanceSentAt) {
      return { ok: false, error: "La relance 1 doit partir avant la relance 2." };
    }
    if (touch.relance2SentAt) {
      return { ok: false, error: "La relance 2 a déjà été envoyée." };
    }
  }

  const currentError = round === 1 ? touch.relanceError : touch.relance2Error;
  const claimTs = parseCastingRelanceClaimTs(currentError, prefix);
  if (claimTs != null && Date.now() - claimTs < CASTING_RELANCE_CLAIM_TTL_MS) {
    return { ok: false, error: "Relance déjà en cours d’envoi." };
  }
  if (claimTs != null && Date.now() - claimTs >= CASTING_RELANCE_CLAIM_TTL_MS) {
    await contactMissionModel.update({
      where: { id: missionId },
      data: round === 1 ? { relanceError: null } : { relance2Error: null },
    });
  }

  const claimToken = `${prefix}${Date.now()}`;
  const claimed = await contactMissionModel.updateMany({
    where:
      round === 1
        ? {
            id: missionId,
            relanceSentAt: null,
            relanceCancelledAt: null,
            OR: [
              { relanceError: null },
              { NOT: { relanceError: { startsWith: CASTING_RELANCE_CLAIM_R1 } } },
            ],
          }
        : {
            id: missionId,
            relanceSentAt: { not: null },
            relance2SentAt: null,
            relanceCancelledAt: null,
            OR: [
              { relance2Error: null },
              {
                NOT: {
                  relance2Error: { startsWith: CASTING_RELANCE_CLAIM_R2 },
                },
              },
            ],
          },
    data:
      round === 1
        ? { relanceError: claimToken }
        : { relance2Error: claimToken },
  });

  if (claimed.count === 0) {
    return {
      ok: false,
      error:
        round === 1
          ? "La relance 1 a déjà été envoyée ou est en cours."
          : "La relance 2 a déjà été envoyée ou est en cours.",
    };
  }
  return { ok: true };
}

/**
 * Relance J+3 : envoie une relance courte en repondant au thread Gmail
 * d'origine. Une seule fois (relanceSentAt non null = skip).
 *
 * @param options.subjectOverride remplace le sujet par défaut
 * @param options.bodyOverride    remplace le corps HTML ; les jetons
 *   {{contact.firstname}}, {{contact.lastname}}, {{contact.company}},
 *   {{owner.firstname}} y sont remplacés par contact.
 */
export async function executeCastingRelance(
  missionId: string,
  options: CastingRelanceSendOptions = {}
): Promise<{
  attempted: number;
  succeeded: number;
  failed: number;
  /** Contacts sautés car ils ont déjà répondu (exclusion ou garde-fou Gmail). */
  skippedReplied: number;
  /** Contacts sautés car leur adresse est en échec de remise (bounce). */
  skippedBounced: number;
  errors: string[];
}> {
  const contactMissionModel = (prisma as unknown as { contactMission: any }).contactMission;
  const mission = await contactMissionModel.findUnique({
    where: { id: missionId },
    include: {
      campaign: { select: { title: true, status: true, isActive: true } },
    },
  });
  if (!mission) throw new Error("Mission introuvable");
  if (mission.campaign?.status === "CLOSED" || mission.campaign?.isActive === false) {
    throw new Error(
      `Projet « ${mission.campaign?.title || "clos"} » clôturé : les relances sont bloquées.`
    );
  }
  if (mission.relanceCancelledAt) {
    throw new Error("Relances annulées pour cette mission.");
  }
  const relanceGuardMarket = await castingGuardMarketForMission({
    missionId,
    talentId: mission.talentId,
  });
  if (
    isHardBlockedCastingBrand(mission.targetBrand, {
      market: relanceGuardMarket,
    })
  ) {
    throw new Error(
      "Relance bloquée : marque L’Oréal / Nyx — aucun mail casting ne peut partir vers ce groupe."
    );
  }

  const round: 1 | 2 = options.round === 2 ? 2 : 1;

  // Claim AVANT l’IA + multi-envois Gmail — sinon 2 crons chevauchés
  // renvoient toute la vague (Pinko / Eurostar / Levi’s / Loavies côté Joey).
  const claim = await claimCastingRelanceSlot(missionId, round);
  if (!claim.ok) {
    return {
      attempted: 0,
      succeeded: 0,
      failed: 0,
      skippedReplied: 0,
      skippedBounced: 0,
      errors: [claim.error],
    };
  }

  const releaseClaim = async (errorMsg: string) => {
    await contactMissionModel
      .update({
        where: { id: missionId },
        data:
          round === 1
            ? { relanceError: errorMsg }
            : { relance2Error: errorMsg },
      })
      .catch((e: unknown) =>
        console.warn(`[executeCastingRelance] release claim R${round}:`, e)
      );
  };

  try {
    return await executeCastingRelanceAfterClaim({
      missionId,
      mission,
      contactMissionModel,
      round,
      options,
      releaseClaim,
      relanceGuardMarket,
    });
  } catch (error) {
    // Ne libère PAS le claim si des mails sont déjà partis (évite un 2e envoi).
    // Les sorties contrôlées (condensation, etc.) appellent releaseClaim elles-mêmes.
    const msg = error instanceof Error ? error.message : "Erreur inconnue";
    console.error(`[executeCastingRelance] abort R${round} ${missionId}:`, msg);
    throw error;
  }
}

async function executeCastingRelanceAfterClaim(args: {
  missionId: string;
  mission: any;
  contactMissionModel: any;
  round: 1 | 2;
  options: CastingRelanceSendOptions;
  releaseClaim: (errorMsg: string) => Promise<void>;
  relanceGuardMarket: "FR" | "BENELUX";
}): Promise<{
  attempted: number;
  succeeded: number;
  failed: number;
  skippedReplied: number;
  skippedBounced: number;
  errors: string[];
}> {
  const {
    missionId,
    mission,
    contactMissionModel,
    round,
    options,
    releaseClaim,
    relanceGuardMarket,
  } = args;

  const sentByEmail =
    mission.sentMessageIds && typeof mission.sentMessageIds === "object"
      ? (mission.sentMessageIds as Record<string, SentMessageRecord>)
      : {};

  // Langue de la relance = langue RÉELLE du thread de chaque contact.
  // Deux cas à l'envoi initial :
  //  - la langue du contact (fiche client / clientLanguage) différait de
  //    `draftLanguage` → le mail a été TRADUIT → le thread est dans la langue
  //    du contact ;
  //  - sinon le brouillon est parti TEL QUEL → le thread est dans la langue
  //    réelle du texte (détectée, car draftLanguage/clientLanguage sont
  //    souvent vides ou faux en base : brouillons anglais marqués « FR »).
  const draftDeclaredLang: "fr" | "en" =
    String(mission.draftLanguage || "").toLowerCase() === "en" ? "en" : "fr";
  const draftActualLang: "fr" | "en" = detectMailLanguage(
    String(mission.draftEmailSubject || ""),
    String(mission.draftEmailBody || "")
  );
  // Langue utilisée pour la traduction du mail d'origine cité : celle du texte.
  const sourceLang: "fr" | "en" = draftActualLang;
  const missionLang: "fr" | "en" | null =
    String(mission.clientLanguage || "").toUpperCase() === "EN"
      ? "en"
      : String(mission.clientLanguage || "").toUpperCase() === "FR"
        ? "fr"
        : null;
  const fallbackLang: "fr" | "en" = missionLang || draftDeclaredLang;
  const contactLangByEmail = await loadBrandContactLanguages(mission);
  /**
   * Langue d’envoi = fiche CRM (carto) en priorité, sinon sélecteur mission,
   * sinon langue réelle du brouillon.
   */
  const threadLangFor = (email: string): "fr" | "en" => {
    const fromFiche = contactLangByEmail.get(email.toLowerCase());
    if (fromFiche) return fromFiche;
    if (missionLang) return missionLang;
    return draftActualLang;
  };

  const subjectSrcRaw = String(mission.draftEmailSubject || "").trim();
  const originalSrcRaw = String(mission.draftEmailBody || "").trim();
  const targetBrand = String(mission.targetBrand || "").trim();
  // Si une relance a été éditée à la main (preview), on l'utilise telle quelle
  // pour tous (pas de retraduction par contact).
  const hasOverride = Boolean(
    (options.subjectOverride && options.subjectOverride.trim()) ||
      (options.bodyOverride && options.bodyOverride.trim())
  );

  let condensationNames: string[] | null = null;
  let condensationProjects: CondensationRelanceProject[] | null = null;
  try {
    const { getCondensationRelanceContext } = await import("@/lib/brand-condensation");
    const ctx = await getCondensationRelanceContext(missionId);
    // Legacy multi-projets sans groupId : seule la carte anchor envoie,
    // sinon on retombait en solo et on ne citait qu'UN talent/projet.
    if (ctx && ctx.creators.length >= 2 && !ctx.isAnchor) {
      const errMsg =
        "Carte membre d'un envoi condensé — relance portée par la carte principale (tous les talents).";
      await releaseClaim(errMsg);
      return {
        attempted: 0,
        succeeded: 0,
        failed: 0,
        skippedReplied: 0,
        skippedBounced: 0,
        errors: [errMsg],
      };
    }
    condensationNames = ctx?.creators ?? null;
    condensationProjects = ctx?.projects ?? null;
  } catch {
    condensationNames = null;
    condensationProjects = null;
  }
  const projectTitle =
    (mission.campaign?.title && String(mission.campaign.title).trim()) || null;

  type RelanceVersion = {
    subject: string;
    bodyTemplate: string;
    originalBodyTpl: string;
    sentDateLabel: string;
    aiGenerated?: boolean;
  };
  const relanceVersions = new Map<"fr" | "en", RelanceVersion>();
  /** Une génération IA par langue (pas par contact). */
  const aiBodyByLang = new Map<"fr" | "en", string | null>();

  const getRelanceVersion = async (lang: "fr" | "en"): Promise<RelanceVersion> => {
    const cached = relanceVersions.get(lang);
    if (cached) return cached;
    let subjectSrc = subjectSrcRaw;
    let originalBodyTpl = originalSrcRaw;
    if (!hasOverride && sourceLang !== lang && (subjectSrc || originalBodyTpl)) {
      try {
        const tr = await translateEmail({
          subject: subjectSrc,
          bodyHtml: originalBodyTpl,
          targetLanguage: lang,
        });
        subjectSrc = tr.subject || subjectSrc;
        originalBodyTpl = tr.body || originalBodyTpl;
      } catch (e) {
        if (!(e instanceof TranslateEmailError)) throw e;
      }
    }
    const isCondensed = Boolean(condensationNames && condensationNames.length >= 2);
    const defaultSubjectBase =
      lang === "en"
        ? isCondensed
          ? "Our joint collaboration proposal"
          : "Our collaboration proposal"
        : isCondensed
          ? "Notre proposition commune"
          : "Notre proposition de collaboration";
    // Sujet : Re: du mail initial, avec {{contact.company}} déjà résolu (bug historique).
    let subject =
      (options.subjectOverride && options.subjectOverride.trim()) ||
      (subjectSrc.toLowerCase().startsWith("re:")
        ? subjectSrc
        : `Re: ${subjectSrc || defaultSubjectBase}`);
    subject = subject
      .replace(/\{\{\s*contact\.company\s*\}\}/gi, targetBrand || "—")
      .replace(/\{\{\s*contact\.marques\s*\}\}/gi, targetBrand || "—");

    let bodyTemplate = options.bodyOverride && options.bodyOverride.trim();
    let aiGenerated = false;

    if (!bodyTemplate) {
      // Génération IA (mail initial + profils) — fallback template si échec.
      if (!aiBodyByLang.has(lang)) {
        try {
          const { generateCastingRelanceBody } = await import(
            "@/lib/casting-relance-ai"
          );
          const sendLine = await resolveMissionSendLine(missionId);
          const ai = await generateCastingRelanceBody({
            missionId,
            round,
            language: lang,
            targetBrand,
            previousSubject: subjectSrcRaw,
            previousBodyHtml: originalSrcRaw,
            firstSentAt: mission.sentAt ? new Date(mission.sentAt) : null,
            creatorNames: condensationNames,
            sendLine,
          });
          aiBodyByLang.set(lang, ai?.bodyHtml?.trim() || null);
        } catch (e) {
          console.warn(
            `[executeCastingRelance] IA KO ${missionId}:`,
            e instanceof Error ? e.message : e
          );
          aiBodyByLang.set(lang, null);
        }
      }
      const aiBody = aiBodyByLang.get(lang);
      if (aiBody) {
        bodyTemplate = aiBody;
        aiGenerated = true;
      } else {
        bodyTemplate = isCondensed
          ? round === 2
            ? buildCondensationRelance2Template(
                targetBrand,
                condensationNames!,
                lang,
                mission.sentAt ? new Date(mission.sentAt) : null,
                condensationProjects
              )
            : buildCondensationRelanceTemplate(
                targetBrand,
                condensationNames!,
                lang,
                condensationProjects
              )
          : round === 2
            ? buildCastingRelance2Template(
                targetBrand,
                String(mission.creatorName || ""),
                lang,
                mission.sentAt ? new Date(mission.sentAt) : null,
                projectTitle
              )
            : buildDefaultRelanceTemplate(
                targetBrand,
                lang,
                String(mission.creatorName || ""),
                projectTitle
              );
      }
    }

    const sentDateLabel = mission.sentAt
      ? formatRelanceDate(new Date(mission.sentAt), lang)
      : "";
    const v: RelanceVersion = {
      subject,
      bodyTemplate,
      originalBodyTpl,
      sentDateLabel,
      aiGenerated,
    };
    relanceVersions.set(lang, v);
    return v;
  };

  // Portefeuille marque prioritaire (Joey/Leyna) — ne jamais rester collé à
  // un fromEmail figé d’un 1er envoi Leyna si la fiche est passée chez Joey.
  const portfolioSender = await resolvePortfolioSender(mission.marqueId);
  const portfolioFrom = (portfolioSender.fromEmail || "")
    .trim()
    .toLowerCase();
  const defaultFromEmail =
    (portfolioFrom.includes("@") ? portfolioFrom : "") ||
    castingThreadFromEmail(sentByEmail);
  const defaultOwnerFirstname = ownerFirstnameFromEmail(defaultFromEmail);
  const fromNameCache = new Map<string, string>();
  const senderLabelFor = async (fromEmail: string) => {
    let name = fromNameCache.get(fromEmail);
    if (!name) {
      name = await getGmailFromName(fromEmail);
      fromNameCache.set(fromEmail, name);
    }
    return `${name} <${fromEmail}>`;
  };

  const excluded = new Set(
    (options.excludeEmails || []).map((e) => e.trim().toLowerCase()).filter(Boolean)
  );
  const included =
    Array.isArray(options.includeEmails) && options.includeEmails.length > 0
      ? new Set(
          options.includeEmails.map((e) => e.trim().toLowerCase()).filter(Boolean)
        )
      : null;

  const relanceMessages: Record<string, string> = {};
  const errors: string[] = [];
  let attempted = 0;
  let succeeded = 0;
  let failed = 0;
  let skippedReplied = 0;
  let skippedBounced = 0;
  // Contacts dont la réponse est détectée ICI (garde-fou) : sert à flagger
  // la mission `replied=true` même sur une relance manuelle.
  const repliedDetected: string[] = [];

  const recipientBlocklist = await loadCastingRecipientBlocklist();
  const activeContactEmails = new Set(
    parseCastingContacts(mission.clientContacts).map((c) =>
      (c.email || "").toLowerCase()
    )
  );

  for (const [email, record] of Object.entries(sentByEmail)) {
    if (!record?.threadId || record.error) continue;
    const emailKey = email.trim().toLowerCase();
    // AO / contacts retirés de la carte / skipRelance : pas de relance.
    if (record.skipRelance || !activeContactEmails.has(emailKey)) continue;
    if (included && !included.has(emailKey)) continue;
    if (excluded.has(emailKey)) {
      skippedReplied += 1;
      continue;
    }
    const contactForGuard = parseCastingContacts(mission.clientContacts).find(
      (c) => (c.email || "").toLowerCase() === emailKey
    );
    if (
      isForbiddenCastingRecipient(
        {
          email: emailKey,
          firstname: contactForGuard?.firstname,
          lastname: contactForGuard?.lastname,
        },
        recipientBlocklist,
        { brand: mission.targetBrand, market: relanceGuardMarket }
      )
    ) {
      continue;
    }
    // Garde-fou systématique : on ne relance JAMAIS un contact qui a déjà
    // répondu, et on ne relance pas une adresse en échec de remise (bounce).
    // Vérifié thread par thread via Gmail, sauf si l'appelant (cron) vient
    // déjà de faire cette vérification (skipReplyCheck).
    const touchFrom =
      (record.fromEmail || "").trim().toLowerCase() || defaultFromEmail;
    // Toujours la boîte portefeuille si dispo ; sinon boîte du 1er envoi.
    const fromEmail = defaultFromEmail || touchFrom;
    const sameMailbox = Boolean(touchFrom && touchFrom === fromEmail);
    const ownerFirstname =
      ownerFirstnameFromEmail(fromEmail) || defaultOwnerFirstname;

    if (!options.skipReplyCheck) {
      try {
        // Activité thread : lire depuis la boîte qui possède le fil.
        const activity = await checkThreadActivity(
          touchFrom || fromEmail,
          record.threadId
        );
        if (activity.replied) {
          skippedReplied += 1;
          repliedDetected.push(email);
          continue;
        }
        if (activity.bounced) {
          skippedBounced += 1;
          continue;
        }
      } catch (e) {
        // Vérification Gmail impossible : on tente quand même la relance
        // (comportement historique), l'erreur éventuelle sera loggée à l'envoi.
        console.warn(
          `[executeCastingRelance] checkThreadActivity KO pour ${email} :`,
          e instanceof Error ? e.message : e
        );
      }
    }
    attempted += 1;
    const contact = parseCastingContacts(mission.clientContacts).find(
      (c) => (c.email || "").toLowerCase() === email.toLowerCase()
    );
    const firstname = contact?.firstname || "";
    const lastname = contact?.lastname || "";
    const vars = {
      firstname,
      lastname,
      company: targetBrand,
      ownerFirstname,
    };
    // Langue du thread de CE contact (fiche client + langue réelle du brouillon).
    const contactLang = threadLangFor(email);
    const ver = await getRelanceVersion(contactLang);
    const bodyWithVars = applyCastingTemplateVars(ver.bodyTemplate, vars);
    const body = normalizeEditorHtmlForEmail(bodyWithVars);
    const trackedBody = injectCastingTracking(body, missionId, email);

    // Citation du mail d'origine + In-Reply-To : la relance devient une vraie
    // réponse, threadée côté destinataire (le contenu initial reste visible
    // même si l'original est tombé dans ses spams).
    const senderLabel = await senderLabelFor(touchFrom || fromEmail);
    const quotedOriginal =
      options.skipQuotedOriginal || !ver.originalBodyTpl
        ? ""
        : buildQuotedOriginal(
            applyCastingTemplateVars(ver.originalBodyTpl, vars),
            {
              dateLabel: ver.sentDateLabel,
              senderLabel,
            }
          );
    const finalHtml = `${trackedBody}${quotedOriginal}`;
    // Relance 2 : on répond au message le plus récent du thread (la relance 1
    // si elle est partie pour ce contact), sinon au mail initial.
    const relance1Ids =
      mission.relanceMessageIds && typeof mission.relanceMessageIds === "object"
        ? (mission.relanceMessageIds as Record<string, string>)
        : {};
    const replyToMessageId =
      (round === 2 ? relance1Ids[email] || relance1Ids[email.toLowerCase()] : undefined) ||
      record.messageId;
    // RFC Message-ID lu depuis la boîte propriétaire du mail initial.
    const inReplyTo = replyToMessageId
      ? (await getMessageRfcId(touchFrom || fromEmail, replyToMessageId)) ||
        undefined
      : undefined;

    try {
      const personalizedSubject = ensureBrandInSubject(
        applyCastingTemplateVars(ver.subject, vars),
        targetBrand
      );
      // Signature déjà dans le body IA — ne PAS ré-appender la signature Gmail.
      const messageId = await sendGmail({
        fromEmail,
        to: email,
        subject: personalizedSubject,
        htmlBody: scrubIdentityLabels(finalHtml),
        threadId: sameMailbox ? record.threadId : undefined,
        inReplyTo,
        includeSignature: false,
      });
      relanceMessages[email] = messageId;
      succeeded += 1;
    } catch (error) {
      failed += 1;
      const msg = error instanceof Error ? error.message : "Erreur Gmail inconnue";
      errors.push(`${email} : ${msg}`);
    }
  }

  try {
    // Cas particulier : TOUS les destinataires relançables ont répondu ou
    // sont en bounce (attempted=0 à cause des exclusions). On marque quand
    // même la relance comme traitée pour que le cron ne repasse pas indéfiniment.
    const allRepliedNoSend = attempted === 0 && (skippedReplied > 0 || skippedBounced > 0);
    const roundData =
      round === 2
        ? {
            relance2SentAt:
              succeeded > 0 || allRepliedNoSend ? new Date() : mission.relance2SentAt,
            relance2MessageIds:
              succeeded > 0 ? relanceMessages : mission.relance2MessageIds,
            relance2Error: errors.length > 0 ? errors.join(" | ") : null,
          }
        : {
            relanceSentAt:
              succeeded > 0 || allRepliedNoSend ? new Date() : mission.relanceSentAt,
            relanceMessageIds: succeeded > 0 ? relanceMessages : mission.relanceMessageIds,
            relanceError: errors.length > 0 ? errors.join(" | ") : null,
            // Si l'envoi manuel réussit on lève l'éventuelle annulation pour
            // garder l'historique cohérent.
            ...(succeeded > 0 ? { relanceCancelledAt: null, relanceCancelledById: null } : {}),
          };
    const updated = await contactMissionModel.update({
      where: { id: missionId },
      data: {
        ...roundData,
        status: succeeded > 0 ? "RELANCED" : mission.status,
        // Réponse détectée pendant le garde-fou (relance manuelle) : on
        // flagge la mission comme répondue pour le pipeline.
        ...(repliedDetected.length > 0
          ? {
              replied: true,
              ...(mission.stage === "SENT" ? { stage: "RESPONSE_RECEIVED" as const } : {}),
            }
          : {}),
      },
      select: {
        id: true,
        relanceSentAt: true,
        relance2SentAt: true,
        status: true,
        relanceMessageIds: true,
        relance2MessageIds: true,
        sentAt: true,
        sentMessageIds: true,
      },
    });
    if (succeeded > 0) {
      try {
        const { mirrorCondensationSend } = await import("@/lib/brand-condensation");
        await mirrorCondensationSend({
          primaryMissionId: missionId,
          sentAt: updated.sentAt || new Date(),
          sentMessageIds: updated.sentMessageIds,
          status: "RELANCED",
          relanceSentAt: updated.relanceSentAt,
          relanceMessageIds: updated.relanceMessageIds,
          relance2SentAt: updated.relance2SentAt,
          relance2MessageIds: updated.relance2MessageIds,
        });
      } catch (mirrorErr) {
        console.error("mirrorCondensationSend (relance):", mirrorErr);
      }

      // Filet : enrôler si le contact n'était toujours pas dans un cycle
      // après l'envoi initial (ou s'il a été ajouté entre-temps).
      const createdById = String(mission.createdById || "").trim();
      if (createdById) {
        const contactsByEmail = new Map(
          parseCastingContacts(mission.clientContacts).map((c) => [
            (c.email || "").toLowerCase(),
            c,
          ])
        );
        const sentAt = new Date();
        for (const email of Object.keys(relanceMessages)) {
          const contact = contactsByEmail.get(email);
          try {
            await enrollIfMissingAfterPipelineSend({
              email,
              firstname: contact?.firstname,
              lastname: contact?.lastname,
              company: String(mission.targetBrand || ""),
              marqueId: mission.marqueId || null,
              createdById,
              sentAt,
              sourceLabel:
                round === 2
                  ? "Relance pipeline casting R2 envoyée"
                  : "Relance pipeline casting R1 envoyée",
            });
          } catch (enrollErr) {
            console.warn(
              `[executeCastingRelance] enroll outreach ${email}:`,
              enrollErr
            );
          }
        }
      }
    }
    const usedAi = [...relanceVersions.values()].some((v) => v.aiGenerated);
    console.info(
      `[executeCastingRelance] ${missionId} round=${round} ai=${usedAi ? "1" : "0"} attempted=${attempted} succeeded=${succeeded} failed=${failed} skippedReplied=${skippedReplied} skippedBounced=${skippedBounced} → relanceSentAt=${updated.relanceSentAt?.toISOString() ?? "null"} relance2SentAt=${updated.relance2SentAt?.toISOString() ?? "null"} status=${updated.status}`
    );
  } catch (err) {
    // Cas critique : Gmail a expédié mais la DB n'a pas pu être mise à jour.
    // On log loud pour qu'on retrouve la trace dans Vercel.
    console.error(
      `[executeCastingRelance] ❌ DB UPDATE FAILED for ${missionId} (succeeded=${succeeded})`,
      err
    );
    // Si au moins un mail est parti : figer relanceSentAt pour bloquer un 2e cron.
    if (succeeded > 0) {
      const stamp = new Date();
      await contactMissionModel
        .update({
          where: { id: missionId },
          data:
            round === 2
              ? {
                  relance2SentAt: stamp,
                  relance2MessageIds: relanceMessages,
                  relance2Error: `DB update failed after send: ${
                    err instanceof Error ? err.message : String(err)
                  }`,
                }
              : {
                  relanceSentAt: stamp,
                  relanceMessageIds: relanceMessages,
                  relanceError: `DB update failed after send: ${
                    err instanceof Error ? err.message : String(err)
                  }`,
                },
        })
        .catch((e: unknown) =>
          console.error(
            `[executeCastingRelance] ❌ claim/sentAt salvage KO ${missionId}:`,
            e
          )
        );
    } else {
      await releaseClaim(
        err instanceof Error ? err.message : "DB update failed"
      );
    }
    throw err;
  }

  return { attempted, succeeded, failed, skippedReplied, skippedBounced, errors };
}
