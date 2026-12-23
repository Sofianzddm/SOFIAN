"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Image from "next/image";
import { useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TiptapUnderline from "@tiptap/extension-underline";
import {
  Bold,
  Italic,
  Underline as UnderlineIcon,
  Link as LinkIcon,
  List,
  ListOrdered,
  X,
  Loader2,
  Eye,
  Pencil,
  Linkedin,
  Check,
} from "lucide-react";
import { useSession } from "next-auth/react";
import EmailComposer from "./EmailComposer";
import {
  talentToTiptapNode,
  upgradeTalentLinksInHtml,
  ensureTalentExtralinksInHtml,
  removeTalentFromEmailHtml,
} from "@/lib/talent-email-links";
import {
  normalizeEditorHtmlForEmail,
  plainTextToEmailHtml,
} from "@/lib/email-body-html";
import { ensureContactFirstnameToken } from "@/lib/outreach-mail-vps/ensure-contact-firstname-token";
import { isBelgianPays } from "@/lib/pays";
import {
  buildDraftPrepBrief,
  type DraftPrepBrief,
} from "@/lib/draft-prep-brief";
import {
  isJoeyPortfolioEmail,
  ownerFirstnameFromEmail,
} from "@/lib/marque-portfolio";
import {
  SalesWritingTechPanel,
  type SalesWritingMeta,
} from "@/components/outreach/SalesWritingTechPanel";

function swaDraftsFromClientContacts(
  clientContacts: unknown
): Array<{
  email: string;
  name?: string | null;
  subject: string;
  bodyHtml: string;
  decision?: string;
  needsManualReview?: boolean;
  commercialOpportunityChosen?: string;
  commercialOpportunityReason?: string;
  commercialOpportunityFacts?: string[];
  qc?: { passed?: boolean; blocking?: string[]; warnings?: string[] };
}> {
  if (!Array.isArray(clientContacts)) return [];
  return clientContacts
    .map((raw) => {
      const c = raw as Record<string, unknown>;
      const email = String(c.email || "").trim().toLowerCase();
      const subject = String(c.draftSubject || "").trim();
      const bodyHtml = String(c.draftBodyHtml || "").trim();
      if (!email.includes("@") || (!subject && !bodyHtml)) return null;
      return {
        email,
        name:
          `${c.firstname || ""} ${c.lastname || ""}`.trim() || null,
        subject,
        bodyHtml,
        decision:
          typeof c.draftDecision === "string" ? c.draftDecision : undefined,
        needsManualReview: Boolean(c.needsManualReview),
      };
    })
    .filter(Boolean) as Array<{
    email: string;
    name?: string | null;
    subject: string;
    bodyHtml: string;
    decision?: string;
    needsManualReview?: boolean;
  }>;
}

const JOEY_EMPTY_LEYNA_EXCHANGE = {
  hasExchange: false,
  hasSentNoReplyOnly: false,
  tone: null as "tu" | "vous" | null,
  bannerLabel: "Compte Joey — pas de scan Leyna (intro BD)",
  alerts: [] as string[],
  promptBlockFr: "",
  promptBlockEn: "",
  scanStatus: "empty" as const,
  fetchedAt: new Date().toISOString(),
  contacts: [] as Array<{
    email: string;
    subject?: string | null;
    tone?: "tu" | "vous" | null;
    notes?: string;
    alerts?: string[];
    lastExchangeAt?: string | null;
    clientSnippet?: string | null;
    status?: "exchange" | "sent_no_reply";
    messageCount?: number;
  }>,
};

const LICORICE = "#1A1110";
const OLD_ROSE = "#C08B8B";
const TEA_GREEN = "#C8F285";
const OLD_LACE = "#F5EBE0";

/** « Boss (via Nice Work) » → marque Boss, agence Nice Work. */
function parseBrandViaAgency(label: string): { brand: string; agency: string | null } {
  const raw = String(label || "").trim();
  if (!raw) return { brand: "", agency: null };
  const m = raw.match(/^(.+?)\s*\(\s*via\s+(.+?)\s*\)\s*$/i);
  if (m?.[1] && m[2]) return { brand: m[1].trim(), agency: m[2].trim() };
  return { brand: raw, agency: null };
}

type CastingRecipient = {
  id: string;
  firstname: string;
  lastname: string;
  email: string;
  /** Poste / rôle du contact côté marque. */
  role?: string;
  /** Langue fiche CRM : "fr" | "en" */
  language?: "fr" | "en";
  linkedinUrl?: string;
  /** Sous-marques couvertes par ce contact (variable {{ contact.marques }}). */
  marques?: string[];
  /** Client France ou Benelux (drapeau à la sélection). */
  market?: "FR" | "BENELUX";
};

function contactMarketFlag(market?: "FR" | "BENELUX" | null): string {
  return market === "BENELUX" ? "🇧🇪" : market === "FR" ? "🇫🇷" : "";
}

/** Langue d'écriture : client EN (mission ou fiche CRM) → anglais systématique. */
function resolveClientEmailLanguage(
  contact: CastingCompanyRecipients | null,
  selectedIds?: Set<string>
): "fr" | "en" {
  if (!contact) return "fr";
  if (contact.missionBrief?.clientLanguage === "EN") return "en";
  if (contact.missionBrief?.clientLanguage === "FR") return "fr";
  const pool =
    selectedIds && selectedIds.size > 0
      ? contact.contacts.filter((c) => selectedIds.has(c.id))
      : contact.contacts;
  const langs = pool
    .map((c) => String(c.language || "").toLowerCase())
    .filter((l): l is "fr" | "en" => l === "fr" || l === "en");
  if (langs.length === 0) return "fr";
  const enCount = langs.filter((l) => l === "en").length;
  return enCount >= langs.length / 2 ? "en" : "fr";
}

type CastingCompanyRecipients = {
  company: string;
  contacts: CastingRecipient[];
  /** Repris depuis HubSpot (casting_email_*) pour éditer un brouillon existant */
  initialSubject?: string;
  initialBodyHtml?: string;
  /** Snapshot SWA (recipientDrafts + meta) — source de vérité multi-destinataires. */
  writingSnapshot?: {
    writingProvider?: string;
    promptVersion?: string;
    writingDecision?: string;
    writingAngleUsed?: string;
    commercialOpportunityChosen?: string;
    commercialOpportunityReason?: string;
    commercialOpportunityFacts?: string[];
    writingQc?: SalesWritingMeta["writingQc"];
    writingMetrics?: SalesWritingMeta["writingMetrics"];
    writingDebug?: SalesWritingMeta["writingDebug"];
    needsManualReview?: boolean;
    recipientDrafts?: Array<Record<string, unknown>>;
    activeRecipientEmail?: string;
  } | null;
  missionBrief?: {
    id: string;
    /** Fiche marque CRM — requis pour CI / portefeuille. */
    marqueId?: string | null;
    creatorName: string;
    targetBrand: string;
    strategyReason: string;
    recommendedAngle?: string | null;
    objective?: string | null;
    dos?: string | null;
    donts?: string | null;
    /** Contexte ops libre — le mail doit s'y adapter. */
    draftContext?: string | null;
    priority: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
    status: "READY_FOR_CASTING" | "EMAIL_DRAFTED" | "APPROVED_BY_SALES" | "SENT" | "CANCELLED";
    /** Stage pipeline (ex. IN_NEGOTIATION → bloque prospection auto). */
    stage?: string | null;
    clientLanguage?: "FR" | "EN" | null;
    clientContacts?: Array<{ firstname?: string; lastname?: string; email?: string; role?: string }> | null;
    deadlineAt?: string | null;
    campaignName?: string | null;
    /** Champs brief projet (parcours /projets-outreach uniquement). */
    projectTitle?: string | null;
    projectDescription?: string | null;
    deliverables?: string | null;
    angles?: string | null;
    timeline?: string | null;
    budgetRange?: string | null;
    /** Condensation : briefs des N projets du groupe (PRIMARY). */
    condensationBriefs?: Array<{
      missionId: string;
      talentId?: string | null;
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
    }> | null;
    /** Projet commun MULTI (même opportunité, N talents). */
    sharedProject?: boolean;
  } | null;
};

type PresskitTalent = {
  id: string;
  prenom: string;
  nom: string;
  photo: string | null;
  niches: string[];
  pays?: string | null;
  instagram?: string | null;
  igFollowers: number;
  igEngagement: number;
  ttFollowers: number;
  ttEngagement: number;
};

function nicheColor(index: number): string {
  const palette = ["#C08B8B", "#C8F285", "#1A1110", "#8B7355"];
  return palette[index % palette.length];
}

function primaryTalentStat(t: PresskitTalent): string {
  if (t.igFollowers > 0) {
    return `${new Intl.NumberFormat("fr-FR").format(t.igFollowers)} abonnés IG`;
  }
  if (t.igEngagement > 0) {
    return `${t.igEngagement.toFixed(1)} % engagement IG`;
  }
  if (t.ttFollowers > 0) {
    return `${new Intl.NumberFormat("fr-FR").format(t.ttFollowers)} abonnés TikTok`;
  }
  if (t.ttEngagement > 0) {
    return `${t.ttEngagement.toFixed(1)} % engagement TikTok`;
  }
  return "—";
}

/** Jetons type HubSpot — mêmes chaînes qu’en base / export */
const VARIABLES_CONTACT_OWNER: { token: string; label: string }[] = [
  { token: "{{ contact.firstname }}", label: "Prénom du contact" },
  { token: "{{contact.lastname}}", label: "Nom du contact" },
  { token: "{{ contact.company }}", label: "Nom de la marque" },
  { token: "{{ owner.firstname }}", label: "Prénom de la sales (expéditrice)" },
];

function applyTemplateVars(
  text: string,
  contact: { firstname: string; lastname: string; company: string; email: string; marques?: string },
  talentsOrdered: PresskitTalent[],
  ownerFirstName: string
): string {
  let s = text;
  const prenom = (contact.firstname || "").trim();
  const nom = (contact.lastname || "").trim();
  const nomComplet = `${prenom} ${nom}`.trim() || "—";
  const marque = (contact.company || "").trim() || "—";
  const marquesCouvertes = (contact.marques || "").trim() || marque;
  const emailContact = (contact.email || "").trim() || "—";
  const owner = (ownerFirstName || "").trim() || "—";

  s = s.replace(/\{\{\s*contact\.firstname\s*\}\}/gi, prenom);
  s = s.replace(/\{\{contact\.lastname\}\}/gi, nom);
  s = s.replace(/\{\{\s*contact\.company\s*\}\}/gi, marque);
  s = s.replace(/\{\{\s*contact\.marques\s*\}\}/gi, marquesCouvertes);
  s = s.replace(/\{\{\s*owner\.firstname\s*\}\}/gi, owner);

  /* Anciens jetons (brouillons déjà rédigés) */
  s = s.replace(/\{\{nom_complet\}\}/gi, nomComplet);
  s = s.replace(/\{\{prénom\}\}/gi, prenom);
  s = s.replace(/\{\{nom\}\}/gi, nom);
  s = s.replace(/\{\{marque\}\}/gi, marque);
  s = s.replace(/\{\{email_contact\}\}/gi, emailContact);

  s = s.replace(/\{\{\s*talent_(\d+)\s*\}\}/gi, (_, numStr: string) => {
    const n = parseInt(numStr, 10);
    if (!Number.isFinite(n) || n < 1) {
      return "[Talent — index invalide]";
    }
    const t = talentsOrdered[n - 1];
    return t
      ? `${t.prenom} ${t.nom}`.trim()
      : `[Talent ${n} — à sélectionner]`;
  });
  return s;
}

/** Premier prénom depuis le nom complet session (expéditrice) */
function firstNameFromSessionName(name: string | null | undefined): string {
  if (!name?.trim()) return "";
  return name.trim().split(/\s+/)[0] ?? "";
}

/**
 * Valeur pour un input `datetime-local` correspondant à l'heure MURALE de Paris
 * de `date` (indépendamment du fuseau du navigateur). Format « YYYY-MM-DDTHH:mm ».
 */
function toParisDatetimeLocal(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Paris",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const m: Record<string, string> = {};
  for (const p of parts) if (p.type !== "literal") m[p.type] = p.value;
  const hour = m.hour === "24" ? "00" : m.hour;
  return `${m.year}-${m.month}-${m.day}T${hour}:${m.minute}`;
}

/** Affiche un datetime-local Paris (« 2026-10-27T17:00 ») en libellé FR lisible. */
function formatParisDatetimeLocalLabel(value: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec((value || "").trim());
  if (!m) return null;
  const months = [
    "janvier",
    "février",
    "mars",
    "avril",
    "mai",
    "juin",
    "juillet",
    "août",
    "septembre",
    "octobre",
    "novembre",
    "décembre",
  ];
  const day = Number(m[3]);
  const monthLabel = months[Number(m[2]) - 1] || m[2];
  return `${day} ${monthLabel} à ${m[4]}:${m[5]}`;
}

type BrandResearchState = {
  recentCampaigns: string;
  newProducts: string;
  availabilityFrEu?: string;
  brandPositioning: string;
  influenceStrategy: string;
};

/** Corps stocké (mission / HubSpot) → contenu éditable TipTap */
function hubspotBodyToEditorHtml(raw: string | undefined): string {
  const t = (raw ?? "").trim();
  if (!t) return "<p></p>";
  if (t.startsWith("<")) return t;
  return plainTextToEmailHtml(t) || "<p></p>";
}

function missionStatusLabel(
  status: "READY_FOR_CASTING" | "EMAIL_DRAFTED" | "APPROVED_BY_SALES" | "SENT" | "CANCELLED"
): string {
  if (status === "EMAIL_DRAFTED") return "Brouillon en cours";
  if (status === "APPROVED_BY_SALES") return "Mail prêt";
  if (status === "SENT") return "Envoyé";
  if (status === "CANCELLED") return "Annulé";
  return "À rédiger";
}

export interface CastingComposerProps {
  open: boolean;
  contact: CastingCompanyRecipients | null;
  brandColumn?: "todo" | "progress" | "ready" | null;
  useHubspot?: boolean;
  /**
   * Marché ciblé. Sur "BENELUX", la colonne ne propose que les créateurs belges
   * et la génération IA précise que Glow Up développe le Benelux.
   * Sur "BOTH" (contacts FR+BE), tous les talents sont proposés (FR + BE).
   */
  market?: "FR" | "BENELUX" | "BOTH";
  /**
   * Pays de référence pour vérifier la dispo des nouveautés dans l'analyse marque
   * et la rédaction : "BE" pour une marque Unique BE (Belgique, sinon Europe),
   * "FR" par défaut (France, sinon Europe).
   */
  availabilityFocus?: "FR" | "BE";
  /** Libellé du bouton principal (défaut : « Marquer comme prêt »). */
  readyLabel?: string;
  /**
   * `send` (défaut) : « prêt » ouvre le choix des destinataires puis déclenche
   * l'envoi (parcours projets / outreach).
   * `queue` : « prêt » = prêt à envoyer — enregistre le brouillon et sort du
   * composer, sans envoi (parcours pipeline talent).
   */
  readyMode?: "send" | "queue";
  /** Langue de génération du mail pré-sélectionnée à l'ouverture (défaut : fr). */
  defaultLanguage?: "fr" | "en";
  /**
   * Affiche le sélecteur « Quand envoyer ? » (Maintenant / à une heure précise,
   * heure FR). L'échéance choisie est remontée via `onSaved(..., { scheduledAt })`.
   */
  allowSchedule?: boolean;
  /**
   * Si fourni, la colonne gauche ne montre que ce talent et le sélectionne
   * automatiquement (parcours projet outreach).
   */
  lockedTalentId?: string | null;
  /** Condensation : plusieurs talents verrouillés pour Grok. */
  lockedTalentIds?: string[] | null;
  /**
   * Active le pipeline analyse marque → analyse créateur(s) → rédaction.
   * Sur projets-outreach (missionBrief), c’est aussi activé automatiquement
   * avec des prompts adaptés au brief projet.
   */
  enableTalentResearch?: boolean;
  /**
   * Analyse marque pré-chargée (ex. batch « Analyser toutes les marques »
   * depuis l’onglet Rédaction) — évite de relancer l’API à l’ouverture.
   */
  initialBrandResearch?: BrandResearchState | null;
  /** Remonte une analyse fraîche au parent pour le cache projet. */
  onBrandResearchCached?: (brandName: string, research: BrandResearchState) => void;
  /** Analyse talents pré-chargée (même batch). */
  initialTalentResearch?: Array<{
    talentId: string;
    name: string;
    whoTheyAre: string;
    whatTheyDo?: string;
    profileAnalysis?: string;
    contentThemes: string;
    whyRelevant: string;
    proofPoints: string;
    sourcesUsed?: string;
    suggestedAngle?: string;
    castingWhyFit?: string;
  }> | null;
  onTalentResearchCached?: (
    brandName: string,
    research: Array<{
      talentId: string;
      name: string;
      whoTheyAre: string;
      whatTheyDo?: string;
      profileAnalysis?: string;
      contentThemes: string;
      whyRelevant: string;
      proofPoints: string;
      sourcesUsed?: string;
      suggestedAngle?: string;
      castingWhyFit?: string;
    }>
  ) => void;
  /**
   * Ids talents pré-sélectionnés (cache outreach) — restaurés à l’ouverture
   * si pas de lockedTalentIds. Si présent (même vide), prime sur les ids de
   * `initialTalentResearch` : un talent retiré par l’utilisateur ne revient pas.
   */
  initialSelectedTalentIds?: string[] | null;
  /** Remonte la sélection talents au parent pour le cache local. */
  onSelectedTalentsCached?: (brandName: string, talentIds: string[]) => void;
  /** Historique Leyna préchargé (batch projet / indiv). */
  initialLeynaExchange?: {
    hasExchange: boolean;
    tone?: "tu" | "vous" | null;
    bannerLabel?: string | null;
    alerts?: string[];
    contacts?: Array<{
      email: string;
      subject?: string | null;
      tone?: "tu" | "vous" | null;
      notes?: string;
      alerts?: string[];
      lastExchangeAt?: string | null;
      clientSnippet?: string | null;
    }>;
  } | null;
  onLeynaExchangeCached?: (
    brandName: string,
    research: {
      hasExchange: boolean;
      tone?: "tu" | "vous" | null;
      bannerLabel?: string | null;
      alerts?: string[];
      contacts?: Array<{
        email: string;
        subject?: string | null;
        tone?: "tu" | "vous" | null;
        notes?: string;
        alerts?: string[];
        lastExchangeAt?: string | null;
        clientSnippet?: string | null;
      }>;
    }
  ) => void;
  /** Snapshot Commercial Intelligence Agent (INDIV) déjà persisté. */
  initialCommercialIntelligence?: Record<string, unknown> | null;
  onCommercialIntelligenceCached?: (
    missionId: string,
    snap: Record<string, unknown>
  ) => void;
  /** ADMIN : autorise un test agent même si flag global off. */
  commercialIntelAdminTest?: boolean;
  /**
   * `modal` (défaut) : overlay plein écran.
   * `inline` : panneau intégré dans la page (projets outreach / Rédaction).
   */
  variant?: "modal" | "inline";
  /**
   * Boîte d’envoi portefeuille (outreach clients). Sert à l’intro Joey
   * en premier contact uniquement.
   */
  fromEmail?: string | null;
  /**
   * Statut cycle Outreach Clients (`TO_CONTACT` = premier contact).
   * Intro Joey uniquement si TO_CONTACT — jamais TO_RECONTACT.
   */
  outreachStatus?: "TO_CONTACT" | "WAITING" | "TO_RECONTACT" | "STOPPED" | string | null;
  onClose: () => void;
  onSaved: (
    status: "en_cours" | "pret" | "reset",
    draft?: {
      subject: string;
      bodyHtml: string;
      language: "fr" | "en";
      /** Heure d'envoi programmée (datetime-local, heure de Paris) ou null. */
      scheduledAt?: string | null;
      /** Destinataires cochés au moment de l'enregistrement / envoi. */
      selectedContacts?: Array<{
        id: string;
        firstname: string;
        lastname: string;
        email: string;
        role?: string;
        linkedinUrl?: string;
        market?: "FR" | "BENELUX";
      }>;
    },
    ctx?: {
      setProgress: (progress: { label: string; percent: number } | null) => void;
    }
  ) => void | Promise<void>;
  onError: (message: string) => void;
  onSuccess: (message: string) => void;
}

export default function CastingComposer({
  open,
  contact,
  brandColumn,
  useHubspot = true,
  market = "FR",
  availabilityFocus = "FR",
  readyLabel = "Marquer comme prêt",
  readyMode = "send",
  defaultLanguage = "fr",
  allowSchedule = false,
  lockedTalentId = null,
  lockedTalentIds = null,
  enableTalentResearch = false,
  initialBrandResearch = null,
  onBrandResearchCached,
  initialTalentResearch = null,
  onTalentResearchCached,
  initialSelectedTalentIds = null,
  onSelectedTalentsCached,
  initialLeynaExchange = null,
  onLeynaExchangeCached,
  initialCommercialIntelligence = null,
  onCommercialIntelligenceCached,
  commercialIntelAdminTest = false,
  variant = "modal",
  fromEmail = null,
  outreachStatus = null,
  onClose,
  onSaved,
  onError,
  onSuccess,
}: CastingComposerProps) {
  const joeyCold = isJoeyPortfolioEmail(fromEmail);
  const condensationBriefs = contact?.missionBrief?.condensationBriefs ?? null;

  // Clé stable (contenu) — évite qu'un nouveau tableau `lockedTalentIds` à chaque
  // render parent remonte l'effet d'init et efface le mail en cours de rédaction.
  const lockedTalentIdsKey = useMemo(() => {
    if (Array.isArray(condensationBriefs) && condensationBriefs.length >= 2) {
      const fromBriefs = condensationBriefs
        .map((b) => String(b.talentId || "").trim())
        .filter(Boolean);
      if (fromBriefs.length >= 2) {
        return Array.from(new Set(fromBriefs)).join("|");
      }
    }
    if (Array.isArray(lockedTalentIds) && lockedTalentIds.length > 0) {
      return lockedTalentIds.filter(Boolean).join("|");
    }
    if (lockedTalentId) return String(lockedTalentId);
    return "";
  }, [lockedTalentId, lockedTalentIds, condensationBriefs]);

  const effectiveLockedTalentIds = useMemo(
    () => (lockedTalentIdsKey ? lockedTalentIdsKey.split("|") : ([] as string[])),
    [lockedTalentIdsKey]
  );
  const isTalentLocked = effectiveLockedTalentIds.length > 0;

  const isCondensation = Boolean(
    condensationBriefs && condensationBriefs.length >= 2
  );
  /** Projets-outreach : même UX analyse marque + talent, prompts orientés brief. */
  const isProjectMode = Boolean(contact?.missionBrief);
  const effectiveTalentResearch = enableTalentResearch || isProjectMode;

  /** Briefs dans le même ordre que les talents verrouillés (talent_1 = projet 1). */
  const orderedCondensationBriefs = useMemo(() => {
    if (!condensationBriefs || condensationBriefs.length < 2) return [];
    if (effectiveLockedTalentIds.length === 0) return condensationBriefs;
    const byTalent = new Map(
      condensationBriefs
        .filter((b) => b.talentId)
        .map((b) => [String(b.talentId), b] as const)
    );
    const ordered: typeof condensationBriefs = [];
    const usedTalent = new Set<string>();
    for (const tid of effectiveLockedTalentIds) {
      const hit = byTalent.get(tid);
      if (hit) {
        ordered.push(hit);
        usedTalent.add(tid);
      }
    }
    for (const b of condensationBriefs) {
      const tid = String(b.talentId || "");
      if (tid && usedTalent.has(tid)) continue;
      if (!tid && ordered.includes(b)) continue;
      ordered.push(b);
      if (tid) usedTalent.add(tid);
    }
    return ordered;
  }, [condensationBriefs, effectiveLockedTalentIds]);

  const { data: session } = useSession();
  const isHeadOfSalesReadOnly = session?.user?.role === "HEAD_OF_SALES";
  const ownerFirstName = useMemo(
    () => firstNameFromSessionName(session?.user?.name),
    [session?.user?.name]
  );

  const previewRecipient = useMemo(() => {
    if (!contact) return null;
    const c0 = contact.contacts[0];
    if (!c0) return null;
    return {
      firstname: c0.firstname,
      lastname: c0.lastname,
      company: contact.company,
      email: c0.email,
      marques: (c0.marques || []).join(", "),
    };
  }, [contact]);

  // Sous-marques couvertes par les contacts du groupe (ex. Dove, Axe, Rexona).
  // La recherche IA + la génération du mail se basent sur ces marques concrètes
  // plutôt que sur la maison mère (« Unilever »), qui est trop générique.
  const coveredBrandsAll = useMemo(() => {
    if (!contact) return [] as string[];
    const set = new Set<string>();
    for (const c of contact.contacts) {
      for (const m of c.marques || []) {
        const v = (m || "").trim();
        if (v) set.add(v);
      }
    }
    return Array.from(set);
  }, [contact]);

  /**
   * Marque pitchée vs agence destinataire.
   * - Cible unique déjà définie (projet / 1 sous-marque) → auto, pas de sélecteur.
   * - Plusieurs sous-marques sans cible projet → sélecteur marque uniquement
   *   (les contacts CRM restent sélectionnés automatiquement).
   */
  const projectDefinedPitch = useMemo(() => {
    if (!contact?.missionBrief) return null;
    const fromBrief =
      String(contact.missionBrief.targetBrand || "").trim() ||
      String(contact.company || "").trim();
    if (!fromBrief) return null;
    return parseBrandViaAgency(fromBrief).brand || fromBrief;
  }, [contact]);

  const projectDefinedAgency = useMemo(() => {
    if (!contact?.missionBrief) return null;
    const fromBrief =
      String(contact.missionBrief.targetBrand || "").trim() ||
      String(contact.company || "").trim();
    if (!fromBrief) return null;
    const parsed = parseBrandViaAgency(fromBrief);
    if (parsed.agency) return parsed.agency;
    const company = String(contact.company || "").trim();
    const companyParsed = parseBrandViaAgency(company);
    if (
      companyParsed.agency &&
      companyParsed.brand.toLowerCase() === (parsed.brand || "").toLowerCase()
    ) {
      return companyParsed.agency;
    }
    if (
      company &&
      parsed.brand &&
      company.toLowerCase() !== parsed.brand.toLowerCase() &&
      company.toLowerCase() !== fromBrief.toLowerCase()
    ) {
      return companyParsed.agency || company;
    }
    return null;
  }, [contact]);

  const [pitchBrandOverride, setPitchBrandOverride] = useState<string | null>(null);

  /** Une seule sous-marque CRM → cible unique, pas de choix manuel. */
  const uniqueCoveredBrand =
    !projectDefinedPitch && coveredBrandsAll.length === 1
      ? coveredBrandsAll[0]!
      : null;

  /** Sélecteur visible seulement s’il n’y a pas déjà une cible unique. */
  const needsPitchBrandChoice =
    !projectDefinedPitch &&
    !uniqueCoveredBrand &&
    coveredBrandsAll.length > 1 &&
    !pitchBrandOverride?.trim();

  const researchBrandName = useMemo(() => {
    if (projectDefinedPitch) return projectDefinedPitch;
    if (pitchBrandOverride?.trim()) return pitchBrandOverride.trim();
    if (uniqueCoveredBrand) return uniqueCoveredBrand;
    if (coveredBrandsAll.length > 1) return "";
    const company = contact?.company?.trim() || "";
    return company ? parseBrandViaAgency(company).brand || company : "";
  }, [
    projectDefinedPitch,
    pitchBrandOverride,
    uniqueCoveredBrand,
    coveredBrandsAll,
    contact,
  ]);

  const agencyNameForPitch = useMemo(() => {
    if (projectDefinedAgency) return projectDefinedAgency;
    const companyRaw = contact?.company?.trim() || "";
    if (!companyRaw) return "";
    const companyParsed = parseBrandViaAgency(companyRaw);
    // Sous-marque(s) pitchée(s) ou cible projet : company = agence / maison si distincte.
    if (coveredBrandsAll.length > 0 || projectDefinedPitch) {
      const agencyCandidate = companyParsed.agency || companyParsed.brand;
      if (
        researchBrandName &&
        agencyCandidate.toLowerCase() !== researchBrandName.toLowerCase()
      ) {
        return agencyCandidate;
      }
      if (!researchBrandName && agencyCandidate) return agencyCandidate;
    }
    // « Marque (via Agence) » sans missionBrief.
    if (
      companyParsed.agency &&
      researchBrandName &&
      companyParsed.brand.toLowerCase() === researchBrandName.toLowerCase()
    ) {
      return companyParsed.agency;
    }
    return "";
  }, [
    projectDefinedAgency,
    contact,
    coveredBrandsAll,
    projectDefinedPitch,
    researchBrandName,
  ]);

  const [subject, setSubject] = useState("");
  const [salesWritingMeta, setSalesWritingMeta] =
    useState<SalesWritingMeta | null>(null);
  const [recipientDrafts, setRecipientDrafts] = useState<
    Array<{
      email: string;
      name?: string | null;
      subject: string;
      bodyHtml: string;
      decision?: string;
      needsManualReview?: boolean;
      commercialOpportunityChosen?: string;
      commercialOpportunityReason?: string;
      commercialOpportunityFacts?: string[];
      qc?: { passed?: boolean; blocking?: string[]; warnings?: string[] };
    }>
  >([]);
  const [activeRecipientEmail, setActiveRecipientEmail] = useState<
    string | null
  >(null);
  const [talents, setTalents] = useState<PresskitTalent[]>([]);
  /** Affichage sync : ne jamais flasher toute la liste si un lock est posé. */
  const displayTalents = useMemo(() => {
    if (effectiveLockedTalentIds.length === 0) return talents;
    const byId = new Map(talents.map((t) => [t.id, t]));
    return effectiveLockedTalentIds
      .map((id) => byId.get(id))
      .filter((t): t is PresskitTalent => Boolean(t));
  }, [talents, effectiveLockedTalentIds]);
  const [loadingTalents, setLoadingTalents] = useState(false);
  const [talentsError, setTalentsError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectedRecipientIds, setSelectedRecipientIds] = useState<Set<string>>(new Set());
  const [recipientPickerOpen, setRecipientPickerOpen] = useState(false);
  const [pendingSendDraft, setPendingSendDraft] = useState<{
    subject: string;
    bodyHtml: string;
    language: "fr" | "en";
    scheduledAt: string | null;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [sendProgress, setSendProgress] = useState<{
    label: string;
    percent: number;
  } | null>(null);
  const [editorEmpty, setEditorEmpty] = useState(true);
  /** Dernier champ focalisé : les variables s’y insèrent au clic */
  const [lastField, setLastField] = useState<"subject" | "body">("body");
  const [previewMode, setPreviewMode] = useState<"edit" | "preview">("edit");
  /** Re-render aperçu quand le corps change */
  const [bodyTick, setBodyTick] = useState(0);
  const subjectInputRef = useRef<HTMLInputElement>(null);
  const [brandResearch, setBrandResearch] = useState<BrandResearchState | null>(null);
  const [talentResearch, setTalentResearch] = useState<
    Array<{
      talentId: string;
      name: string;
      whoTheyAre: string;
      whatTheyDo?: string;
      profileAnalysis?: string;
      contentThemes: string;
      whyRelevant: string;
      proofPoints: string;
      sourcesUsed?: string;
      suggestedAngle?: string;
      castingWhyFit?: string;
    }> | null
  >(null);
  const prevSelectedTalentKeyRef = useRef<string | null>(null);
  const [isResearching, setIsResearching] = useState(false);
  const [isResearchingTalent, setIsResearchingTalent] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [chatVpsFilBusy, setChatVpsFilBusy] = useState(false);
  const [chatVpsFilStatus, setChatVpsFilStatus] = useState("");
  const chatVpsFilAbortRef = useRef(false);
  const [chatVpsRecap, setChatVpsRecap] = useState<{
    notes: string;
    hasExchange: boolean | null;
    historySummary: string;
    brandAnalysis?: string;
    influenceSummary: string;
    talentWhySummary?: string;
    otherInfo: string;
    alerts: string[];
  } | null>(null);
  const [leynaExchange, setLeynaExchange] = useState<{
    hasExchange: boolean;
    hasSentNoReplyOnly?: boolean;
    tone?: "tu" | "vous" | null;
    bannerLabel?: string | null;
    alerts?: string[];
    promptBlockFr?: string;
    promptBlockEn?: string;
    scanStatus?: "ok" | "empty" | "failed";
    fetchedAt?: string | null;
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
  } | null>(null);
  const [leynaExchangeChecked, setLeynaExchangeChecked] = useState(false);
  const [leynaExchangeLoading, setLeynaExchangeLoading] = useState(false);
  const [commercialIntel, setCommercialIntel] = useState<Record<
    string,
    unknown
  > | null>(
    initialCommercialIntelligence &&
      typeof initialCommercialIntelligence === "object"
      ? initialCommercialIntelligence
      : null
  );
  const [commercialIntelLive, setCommercialIntelLive] = useState<{
    step?: string;
    label?: string;
    detail?: string | null;
    at?: string;
    brandName?: string;
  } | null>(null);
  const [commercialIntelAvailable, setCommercialIntelAvailable] = useState<
    boolean | null
  >(null);
  const [commercialIntelSourceLabel, setCommercialIntelSourceLabel] = useState<
    string | null
  >(
    initialCommercialIntelligence
      ? "Commercial Intelligence Agent (persisté)"
      : null
  );
  const commercialIntelPollRef = useRef<number | null>(null);
  /** Pipeline talent×marque : synthèse confirmée avant rédaction. */
  const [prepBriefConfirmed, setPrepBriefConfirmed] = useState(false);

  const selectPitchBrand = useCallback(
    (brand: string) => {
      const next = brand.trim();
      if (!next) return;
      if (pitchBrandOverride?.trim() === next) return;
      setPitchBrandOverride(next);
      setBrandResearch(null);
      setTalentResearch(null);
      // Joey : pas de scan Leyna — garder le skip actif après changement de marque.
      if (joeyCold) {
        setLeynaExchange(JOEY_EMPTY_LEYNA_EXCHANGE);
        setLeynaExchangeChecked(true);
      } else {
        setLeynaExchange(null);
        setLeynaExchangeChecked(false);
      }
      setPrepBriefConfirmed(false);
    },
    [pitchBrandOverride, joeyCold]
  );

  const [emailLanguage, setEmailLanguage] = useState<"fr" | "en">("fr");
  // Programmation d'envoi (mode "at") — heure de Paris.
  const [sendMode, setSendMode] = useState<"now" | "at">("now");
  const [scheduledAt, setScheduledAt] = useState<string>("");
  const [markingSent, setMarkingSent] = useState(false);
  const [briefOpen, setBriefOpen] = useState(false);
  const [missionStatus, setMissionStatus] = useState<
    "READY_FOR_CASTING" | "EMAIL_DRAFTED" | "APPROVED_BY_SALES" | "SENT" | "CANCELLED" | null
  >(null);

  // Aperçu EXACT de l'envoi (pipeline talent) : le serveur rejoue le même
  // pipeline que l'envoi réel (variables, liens talents, HTML Gmail,
  // traduction auto par contact) sans rien envoyer.
  type SendPreviewRecipient = {
    email: string;
    firstname: string;
    lastname: string;
    language: "fr" | "en";
    translated: boolean;
    subject: string;
    bodyHtml: string;
    willSend: boolean;
    skipReason: string | null;
    /** Aperçu d'exemple (aucun contact enregistré, valeurs fictives). */
    isSample?: boolean;
  };
  type SendPreview = {
    fromEmail: string;
    targetBrand: string;
    sourceLanguage: "fr" | "en";
    recipients: SendPreviewRecipient[];
    warnings: string[];
  };
  const [sendPreviewOpen, setSendPreviewOpen] = useState(false);
  const [sendPreviewLoading, setSendPreviewLoading] = useState(false);
  const [sendPreviewError, setSendPreviewError] = useState<string | null>(null);
  const [sendPreview, setSendPreview] = useState<SendPreview | null>(null);

  type TalentDetailPreview = {
    id: string;
    prenom: string;
    nom: string;
    photo: string | null;
    email?: string;
    telephone?: string | null;
    bio?: string | null;
    presentation?: string | null;
    presentationEn?: string | null;
    ville?: string | null;
    pays?: string | null;
    instagram?: string | null;
    tiktok?: string | null;
    youtube?: string | null;
    snapchat?: string | null;
    niches: string[];
    selectedClients?: string[];
    commissionInbound?: number;
    commissionOutbound?: number;
    manager?: { prenom: string; nom: string } | null;
    stats?: Record<string, unknown> | null;
    tarifs?: Record<string, unknown> | null;
    collaborations?: Array<{
      id: string;
      marque?: { nom: string } | null;
      livrables?: unknown;
      createdAt?: string;
    }>;
    negociations?: Array<{
      id: string;
      marque?: { nom: string } | null;
      createdAt?: string;
    }>;
    demandesGift?: Array<{
      id: string;
      tm?: { prenom: string; nom: string } | null;
      accountManager?: { prenom: string; nom: string } | null;
      createdAt?: string;
    }>;
  };

  const [talentDetailOpen, setTalentDetailOpen] = useState(false);
  const [talentDetailLoading, setTalentDetailLoading] = useState(false);
  const [talentDetailError, setTalentDetailError] = useState<string | null>(null);
  const [talentDetail, setTalentDetail] = useState<TalentDetailPreview | null>(null);

  const rawTalentEntries = useMemo(() => {
    if (!talentDetail) return [];

    const safeValueToString = (v: unknown): string => {
      if (v === null) return "null";
      if (v === undefined) return "—";
      if (v instanceof Date) return v.toISOString();
      if (typeof v === "string") return v;
      if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint")
        return String(v);
      // Pour Decimal / types non-plains, on privilégie la conversion en string
      try {
        const s = String(v);
        if (s && s !== "[object Object]") return s;
      } catch {
        /* ignore */
      }
      try {
        return JSON.stringify(v);
      } catch {
        return "[unstringifiable]";
      }
    };

    const isPlainObject = (v: unknown): v is Record<string, unknown> => {
      if (!v || typeof v !== "object") return false;
      const proto = Object.getPrototypeOf(v);
      return proto === Object.prototype || proto === null;
    };

    type Entry = { path: string; value: string };
    const entries: Entry[] = [];
    const seen = new WeakSet<object>();
    const MAX_ENTRIES = 10000;

    const walk = (val: unknown, path: string, depth: number) => {
      if (entries.length >= MAX_ENTRIES) return;
      if (depth > 18) {
        entries.push({ path: path || "(root)", value: safeValueToString(val) });
        return;
      }
      if (val === null || val === undefined) {
        entries.push({ path: path || "(root)", value: safeValueToString(val) });
        return;
      }
      if (typeof val !== "object" || val instanceof Date) {
        entries.push({ path: path || "(root)", value: safeValueToString(val) });
        return;
      }
      if (seen.has(val as object)) {
        entries.push({ path: path || "(root)", value: "[circular]" });
        return;
      }
      seen.add(val as object);

      if (Array.isArray(val)) {
        if (val.length === 0) {
          entries.push({ path: path || "(root)", value: "[]" });
          return;
        }
        val.forEach((item, i) => {
          walk(item, path ? `${path}[${i}]` : `[${i}]`, depth + 1);
        });
        return;
      }

      if (!isPlainObject(val)) {
        entries.push({ path: path || "(root)", value: safeValueToString(val) });
        return;
      }

      const keys = Object.keys(val);
      if (keys.length === 0) {
        entries.push({ path: path || "(root)", value: "{}" });
        return;
      }

      for (const k of keys) {
        const nextPath = path ? `${path}.${k}` : k;
        walk((val as Record<string, unknown>)[k], nextPath, depth + 1);
        if (entries.length >= MAX_ENTRIES) break;
      }
    };

    walk(talentDetail, "", 0);
    return entries;
  }, [talentDetail]);

  const editor = useEditor({
    extensions: [StarterKit, TiptapUnderline],
    content: "",
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class:
          "prose prose-sm max-w-none min-h-[7rem] px-3 py-2 text-sm focus:outline-none",
        style: `font-family: Switzer, system-ui, sans-serif; color: ${LICORICE}`,
      },
      handleDOMEvents: {
        focus: () => {
          setLastField("body");
          return false;
        },
      },
    },
    onUpdate: ({ editor: ed }) => {
      setEditorEmpty(ed.isEmpty);
      setBodyTick((n) => n + 1);
    },
    onCreate: ({ editor: ed }) => {
      setEditorEmpty(ed.isEmpty);
    },
  });

  const insertVariable = useCallback(
    (token: string) => {
      if (lastField === "subject") {
        const el = subjectInputRef.current;
        if (!el) return;
        setSubject((prev) => {
          const start = Math.min(el.selectionStart ?? prev.length, prev.length);
          const end = Math.min(el.selectionEnd ?? prev.length, prev.length);
          const next = prev.slice(0, start) + token + prev.slice(end);
          const pos = start + token.length;
          queueMicrotask(() => {
            el.focus();
            el.setSelectionRange(pos, pos);
          });
          return next;
        });
        return;
      }
      editor?.chain().focus().insertContent(token).run();
    },
    [lastField, editor]
  );

  // Identité de session (contenu) : un nouveau objet `contact` parent à chaque
  // loadTargets (poll wizard ~3s / focus) ne doit pas réinit sélection + corps.
  const composerSessionKey = useMemo(() => {
    if (!open || !contact) return "";
    const ids = (contact.contacts || [])
      .map((c) => String(c.id || "").trim())
      .filter(Boolean)
      .sort()
      .join("|");
    const company = String(contact.company || "").trim();
    const missionId = contact.missionBrief?.id
      ? String(contact.missionBrief.id)
      : "";
    const sender = String(fromEmail || "").trim().toLowerCase();
    return `${company}::${ids}::${missionId}::${lockedTalentIdsKey}::${sender}`;
  }, [open, contact, lockedTalentIdsKey, fromEmail]);

  useEffect(() => {
    if (!composerSessionKey || !contact || !editor) return;
    const sub = (contact.initialSubject ?? "").trim();
    const bodyRaw = (contact.initialBodyHtml ?? "").trim();
    const hasHubspotDraft = sub.length > 0 || bodyRaw.length > 0;

    setSelectedRecipientIds(
      new Set((contact.contacts || []).map((c) => c.id).filter(Boolean))
    );
    setPreviewMode("edit");
    setLastField("body");
    setBriefOpen(
      Boolean(
        contact.missionBrief?.condensationBriefs &&
          contact.missionBrief.condensationBriefs.length >= 2
      )
    );
    // Nouveau contact / ouverture : reset du choix de marque pitchée.
    setPitchBrandOverride(null);
    // Cache batch parent : lu à l’ouverture seulement (pas en deps → pas de reset frappe).
    // Si plusieurs sous-marques, le cache joint n’est plus fiable → pas de préremplissage.
    const multiCovered =
      Array.from(
        new Set(
          (contact.contacts || [])
            .flatMap((c) => c.marques || [])
            .map((m) => (m || "").trim())
            .filter(Boolean)
        )
      ).length > 1;
    const cachedTalentResearch = multiCovered
      ? null
      : initialTalentResearch ?? null;
    setBrandResearch(multiCovered ? null : initialBrandResearch ?? null);
    // Sélection utilisateur (cache) prime sur l’analyse : talent retiré → ne revient pas.
    if (lockedTalentIdsKey) {
      setSelectedIds(new Set(lockedTalentIdsKey.split("|").filter(Boolean)));
      setTalentResearch(cachedTalentResearch);
      prevSelectedTalentKeyRef.current = lockedTalentIdsKey
        .split("|")
        .filter(Boolean)
        .sort()
        .join(",");
    } else {
      const fromResearch = (cachedTalentResearch || [])
        .map((t) => String(t.talentId || "").trim())
        .filter(Boolean);
      const fromSelection = (initialSelectedTalentIds || [])
        .map((id) => String(id || "").trim())
        .filter(Boolean);
      const hasSelectionCache = initialSelectedTalentIds != null;
      const restoreIds = hasSelectionCache ? fromSelection : fromResearch;
      setSelectedIds(new Set(restoreIds));
      // Aligne l’analyse sur la sélection restaurée (évite un wipe + réinjection).
      if (cachedTalentResearch && hasSelectionCache) {
        const idSet = new Set(restoreIds);
        const filtered = cachedTalentResearch.filter((t) =>
          idSet.has(String(t.talentId || "").trim())
        );
        setTalentResearch(filtered.length > 0 ? filtered : null);
      } else {
        setTalentResearch(cachedTalentResearch);
      }
      // Clé déjà posée → évite que l’effet « changement talent » wipe l’analyse.
      prevSelectedTalentKeyRef.current = [...restoreIds].sort().join(",");
    }
    if (joeyCold) {
      setLeynaExchange(JOEY_EMPTY_LEYNA_EXCHANGE);
      setLeynaExchangeChecked(true);
    } else if (!multiCovered && initialLeynaExchange) {
      setLeynaExchange(initialLeynaExchange);
      setLeynaExchangeChecked(true);
    } else {
      setLeynaExchange(null);
      setLeynaExchangeChecked(false);
    }
    if (
      initialCommercialIntelligence &&
      typeof initialCommercialIntelligence === "object"
    ) {
      setCommercialIntel(initialCommercialIntelligence);
      setCommercialIntelSourceLabel(
        "Commercial Intelligence Agent (persisté)"
      );
      setLeynaExchangeChecked(true);
    } else {
      setCommercialIntel(null);
      setCommercialIntelSourceLabel(null);
    }
    setCommercialIntelLive(null);
    // ADMIN test INDIV : agent disponible immédiatement (flag global peut être off).
    setCommercialIntelAvailable(
      commercialIntelAdminTest && contact?.missionBrief?.id ? true : null
    );
    setChatVpsRecap(null);

    // Probe dispo + cache mission (indépendant de la rédaction).
    const probeMissionId = contact?.missionBrief?.id
      ? String(contact.missionBrief.id)
      : "";
    if (probeMissionId) {
      const adminQs = commercialIntelAdminTest ? "&adminTest=1" : "";
      void fetch(
        `/api/casting/commercial-intelligence?missionId=${encodeURIComponent(probeMissionId)}${adminQs}`,
        { credentials: "include" }
      )
        .then(async (r) => {
          const pj = await r.json().catch(() => ({}));
          if (typeof pj.agentAvailable === "boolean") {
            setCommercialIntelAvailable(pj.agentAvailable);
          }
          if (
            pj.commercialIntelligence &&
            typeof pj.commercialIntelligence === "object"
          ) {
            setCommercialIntel(pj.commercialIntelligence);
            setCommercialIntelSourceLabel(
              pj.fresh
                ? "Commercial Intelligence Agent (cache mission)"
                : "Commercial Intelligence Agent (persisté)"
            );
            setLeynaExchangeChecked(true);
          }
        })
        .catch(() => {
          /* soft */
        });
    }
    setChatVpsFilBusy(false);
    setChatVpsFilStatus("");
    setPrepBriefConfirmed(false);
    // Client EN (fiche CRM / mission) → anglais d'emblée.
    setEmailLanguage(resolveClientEmailLanguage(contact) || defaultLanguage);
    setSendMode("now");
    setScheduledAt("");
    setSendProgress(null);
    setSaving(false);

    // Hydrate SWA recipientDrafts persistés (rechargement page inclus).
    const snapDrafts = Array.isArray(contact.writingSnapshot?.recipientDrafts)
      ? contact.writingSnapshot!.recipientDrafts!
          .map((d) => {
            const row = d as Record<string, unknown>;
            const email = String(row.email || "").trim().toLowerCase();
            if (!email.includes("@")) return null;
            return {
              email,
              name: (row.name as string | null) || null,
              subject: String(row.subject || ""),
              bodyHtml: String(row.bodyHtml || ""),
              decision:
                typeof row.decision === "string" ? row.decision : undefined,
              needsManualReview: Boolean(row.needsManualReview),
              commercialOpportunityChosen:
                typeof row.commercialOpportunityChosen === "string"
                  ? row.commercialOpportunityChosen
                  : undefined,
              commercialOpportunityReason:
                typeof row.commercialOpportunityReason === "string"
                  ? row.commercialOpportunityReason
                  : undefined,
              commercialOpportunityFacts: Array.isArray(
                row.commercialOpportunityFacts
              )
                ? row.commercialOpportunityFacts.map(String)
                : undefined,
              qc:
                row.qc && typeof row.qc === "object"
                  ? (row.qc as {
                      passed?: boolean;
                      blocking?: string[];
                      warnings?: string[];
                    })
                  : undefined,
            };
          })
          .filter(Boolean)
      : [];
    const contactDrafts =
      swaDraftsFromClientContacts(contact.missionBrief?.clientContacts) || [];
    const mergedDrafts =
      (snapDrafts as NonNullable<typeof recipientDrafts>).length > 0
        ? (snapDrafts as NonNullable<typeof recipientDrafts>)
        : contactDrafts;
    setRecipientDrafts(mergedDrafts);
    const active =
      String(contact.writingSnapshot?.activeRecipientEmail || "").trim() ||
      mergedDrafts[0]?.email ||
      null;
    setActiveRecipientEmail(active);
    if (contact.writingSnapshot?.writingProvider || mergedDrafts.length > 0) {
      const activeDraft =
        mergedDrafts.find((d) => d.email === active) || mergedDrafts[0];
      setSalesWritingMeta({
        writingProvider:
          contact.writingSnapshot?.writingProvider || "sales-writing-agent",
        promptVersion: contact.writingSnapshot?.promptVersion,
        decision:
          activeDraft?.decision || contact.writingSnapshot?.writingDecision,
        angleUsed: contact.writingSnapshot?.writingAngleUsed,
        commercialOpportunityChosen:
          activeDraft?.commercialOpportunityChosen ||
          contact.writingSnapshot?.commercialOpportunityChosen,
        commercialOpportunityReason:
          activeDraft?.commercialOpportunityReason ||
          contact.writingSnapshot?.commercialOpportunityReason,
        commercialOpportunityFacts:
          activeDraft?.commercialOpportunityFacts ||
          contact.writingSnapshot?.commercialOpportunityFacts,
        writingQc: activeDraft?.qc || contact.writingSnapshot?.writingQc,
        writingMetrics: contact.writingSnapshot?.writingMetrics,
        needsManualReview:
          activeDraft?.needsManualReview ??
          contact.writingSnapshot?.needsManualReview,
        writingDebug: contact.writingSnapshot?.writingDebug,
      });
    } else {
      setSalesWritingMeta(null);
    }

    const activeBody = active
      ? mergedDrafts.find((d) => d.email === active)
      : null;
    if (activeBody?.subject && activeBody?.bodyHtml) {
      setSubject(activeBody.subject);
      editor.commands.setContent(hubspotBodyToEditorHtml(activeBody.bodyHtml));
    } else if (hasHubspotDraft) {
      setSubject(sub);
      editor.commands.setContent(hubspotBodyToEditorHtml(bodyRaw));
    } else {
      setSubject("");
      editor.commands.setContent("<p></p>");
    }
    setEditorEmpty(!editor.getText().trim());
    setBodyTick((n) => n + 1);
    // Snapshot caches / brouillon à l’ouverture de session seulement —
    // pas à chaque nouvelle ref `contact` (poll outreach / wizard).
    // eslint-disable-next-line react-hooks/exhaustive-deps -- session key = identité
  }, [composerSessionKey, editor, defaultLanguage]);

  // Sync sélection talents si le lock change sans remonter le brouillon.
  useEffect(() => {
    if (!open || !lockedTalentIdsKey) return;
    setSelectedIds(new Set(lockedTalentIdsKey.split("|")));
  }, [open, lockedTalentIdsKey]);

  useEffect(() => {
    if (!open || !contact?.missionBrief) {
      setMissionStatus(null);
      return;
    }
    setMissionStatus(contact.missionBrief.status);
  }, [open, contact]);

  const markMissionAsSent = useCallback(async () => {
    if (!contact?.missionBrief?.id) return;
    setMarkingSent(true);
    try {
      const res = await fetch("/api/strategy/contact-missions", {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ missionId: contact.missionBrief.id, status: "SENT" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(typeof data.error === "string" ? data.error : "Mise à jour mission impossible.");
      }
      setMissionStatus("SENT");
      onSuccess("Mission marquée comme envoyée.");
    } catch (e: unknown) {
      onError(e instanceof Error ? e.message : "Erreur inattendue.");
    } finally {
      setMarkingSent(false);
    }
  }, [contact, onError, onSuccess]);

  const openSendPreview = useCallback(async () => {
    const missionId = contact?.missionBrief?.id;
    if (!missionId) return;
    setSendPreviewOpen(true);
    setSendPreviewLoading(true);
    setSendPreviewError(null);
    setSendPreview(null);
    try {
      const res = await fetch(
        `/api/strategy/contact-missions/${missionId}/preview-send`,
        {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            subject: subject.trim(),
            bodyHtml: normalizeEditorHtmlForEmail(editor?.getHTML() ?? ""),
            language: emailLanguage,
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data.error === "string" ? data.error : "Aperçu impossible."
        );
      }
      setSendPreview(data.preview as SendPreview);
    } catch (e: unknown) {
      setSendPreviewError(e instanceof Error ? e.message : "Erreur réseau.");
    } finally {
      setSendPreviewLoading(false);
    }
  }, [contact, subject, editor, emailLanguage]);

  const closeSendPreview = useCallback(() => {
    setSendPreviewOpen(false);
    setSendPreview(null);
    setSendPreviewError(null);
    setSendPreviewLoading(false);
  }, []);

  /** Payload brief projet pour les APIs brand/talent-research. */
  const projectResearchPayload = useMemo(() => {
    const mb = contact?.missionBrief;
    if (!mb) return null;
    if (isCondensation && orderedCondensationBriefs.length >= 2) {
      return {
        sharedProject: Boolean(mb.sharedProject),
        projectBriefs: orderedCondensationBriefs.map((b) => ({
          talentId: b.talentId || null,
          projectTitle: b.projectTitle || null,
          projectDescription: b.projectDescription || null,
          creatorName: b.creatorName || null,
          targetBrand: b.targetBrand || mb.targetBrand || null,
          strategyReason: b.strategyReason || null,
          recommendedAngle: b.recommendedAngle || null,
          objective: b.objective || null,
          deliverables: b.deliverables || null,
          angles: b.angles || null,
          timeline: b.timeline || null,
          budgetRange: b.budgetRange || null,
          dos: b.dos || null,
          donts: b.donts || null,
        })),
      };
    }
    return {
      projectBrief: {
        talentId: effectiveLockedTalentIds[0] || null,
        projectTitle: mb.projectTitle || mb.campaignName || null,
        projectDescription: mb.projectDescription || null,
        creatorName: mb.creatorName,
        targetBrand: mb.targetBrand,
        strategyReason: mb.strategyReason,
        recommendedAngle: mb.recommendedAngle || null,
        objective: mb.objective || null,
        deliverables: mb.deliverables || null,
        angles: mb.angles || null,
        timeline: mb.timeline || null,
        budgetRange: mb.budgetRange || null,
        dos: mb.dos || null,
        donts: mb.donts || null,
        draftContext: mb.draftContext || null,
      },
    };
  }, [
    contact?.missionBrief,
    isCondensation,
    orderedCondensationBriefs,
    effectiveLockedTalentIds,
  ]);

  const selectedRecipientEmails = useMemo(() => {
    if (!contact) return [] as string[];
    return (contact.contacts || [])
      .filter((c) => selectedRecipientIds.has(c.id) && String(c.email || "").includes("@"))
      .map((c) => String(c.email).trim());
  }, [contact, selectedRecipientIds]);

  const fetchLeynaExchange = useCallback(async () => {
    if (joeyCold) {
      setLeynaExchange(JOEY_EMPTY_LEYNA_EXCHANGE);
      setLeynaExchangeChecked(true);
      setLeynaExchangeLoading(false);
      return;
    }
    if (needsPitchBrandChoice || !researchBrandName.trim()) {
      onError("Choisis d’abord la marque pitchée (distincte de l’agence).");
      return;
    }
    const brand = researchBrandName.trim();
    const missionId = contact?.missionBrief?.id
      ? String(contact.missionBrief.id)
      : "";

    // INDIV / missionBrief → nouvel agent CI (découplé de la rédaction)
    if (missionId) {
      setLeynaExchangeLoading(true);
      setCommercialIntelLive({
        step: "cache_check",
        label: "Démarrage analyse commerciale",
        brandName: brand,
        at: new Date().toISOString(),
      });
      if (commercialIntelPollRef.current) {
        window.clearInterval(commercialIntelPollRef.current);
        commercialIntelPollRef.current = null;
      }
      const adminQs = commercialIntelAdminTest ? "&adminTest=1" : "";
      commercialIntelPollRef.current = window.setInterval(() => {
        void (async () => {
          try {
            const pr = await fetch(
              `/api/casting/commercial-intelligence?missionId=${encodeURIComponent(missionId)}${adminQs}`,
              { credentials: "include" }
            );
            const pj = await pr.json().catch(() => ({}));
            if (typeof pj.agentAvailable === "boolean") {
              setCommercialIntelAvailable(pj.agentAvailable);
            }
            if (pj.liveProgress) setCommercialIntelLive(pj.liveProgress);
            if (pj.commercialIntelligence) {
              setCommercialIntel(pj.commercialIntelligence);
            }
          } catch {
            /* ignore poll errors */
          }
        })();
      }, 1200);

      try {
        const res = await fetch("/api/casting/commercial-intelligence", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contactMissionId: missionId,
            recipientEmails: selectedRecipientEmails,
            // Actualiser / relance explicite → toujours forcer (bypass cache
            // mission + global/context). Première ouverture sans intel reste
            // gérée par le probe GET / cache si présent.
            force: true,
            adminTest: commercialIntelAdminTest,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (typeof data.agentAvailable === "boolean") {
          setCommercialIntelAvailable(data.agentAvailable);
        }
        if (!res.ok) {
          // INDIV missionBrief : aucun fallback silencieux vers l’ancien moteur.
          // (Legacy Leyna uniquement hors pipeline mission / si flag + adminTest absents.)
          if (data.code === "CI_AGENT_DISABLED") {
            setCommercialIntelAvailable(false);
            setCommercialIntelSourceLabel(null);
            onError(
              String(
                data.error ||
                  "Commercial Intelligence Agent indisponible — active le test admin ou le flag."
              )
            );
            return;
          }
          throw new Error(
            typeof data.error === "string"
              ? data.error
              : "Analyse commerciale impossible"
          );
        }
        setCommercialIntelAvailable(true);
        if (data.commercialIntelligence) {
          setCommercialIntel(data.commercialIntelligence);
          setCommercialIntelSourceLabel(
            data.reused
              ? "Commercial Intelligence Agent (cache mission)"
              : `Commercial Intelligence Agent · ${data.accessReason || "run"}`
          );
          setLeynaExchangeChecked(true);
          onCommercialIntelligenceCached?.(
            missionId,
            data.commercialIntelligence
          );
        }
        setCommercialIntelLive(null);
      } catch (e) {
        onError(
          e instanceof Error ? e.message : "Analyse commerciale impossible."
        );
      } finally {
        if (commercialIntelPollRef.current) {
          window.clearInterval(commercialIntelPollRef.current);
          commercialIntelPollRef.current = null;
        }
        setLeynaExchangeLoading(false);
      }
      return;
    }

    // Hors INDIV missionBrief : legacy Leyna inchangé (SOLO/casting/etc.)
    const talentNames = (
      effectiveLockedTalentIds.length > 0
        ? effectiveLockedTalentIds
            .map((id) => talents.find((t) => t.id === id))
            .filter((t): t is PresskitTalent => Boolean(t))
        : talents.filter((t) => selectedIds.has(t.id))
    ).map((t) => `${t.prenom} ${t.nom}`.trim());

    setLeynaExchangeLoading(true);
    setLeynaExchangeChecked(false);
    try {
      const res = await fetch("/api/casting/leyna-exchange-context", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipientEmails: selectedRecipientEmails,
          brandName: brand,
          agencyName: agencyNameForPitch || undefined,
          talentNames,
        }),
      });
      const data = await res.json().catch(() => ({}));
      const ctx = data?.context;
      const next =
        ctx && typeof ctx === "object"
          ? (ctx as {
              hasExchange: boolean;
              hasSentNoReplyOnly?: boolean;
              tone?: "tu" | "vous" | null;
              bannerLabel?: string | null;
              alerts?: string[];
              promptBlockFr?: string;
              promptBlockEn?: string;
              scanStatus?: "ok" | "empty" | "failed";
              fetchedAt?: string | null;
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
            })
          : {
              hasExchange: false,
              scanStatus: "failed" as const,
              fetchedAt: new Date().toISOString(),
            };
      setLeynaExchange(next);
      setLeynaExchangeChecked(true);
      if (brand) onLeynaExchangeCached?.(brand, next);
    } catch {
      const next = {
        hasExchange: false,
        scanStatus: "failed" as const,
        fetchedAt: new Date().toISOString(),
        bannerLabel: "Scan Leyna échoué — réessayer",
      };
      setLeynaExchange(next);
      setLeynaExchangeChecked(true);
      if (brand) onLeynaExchangeCached?.(brand, next);
    } finally {
      setLeynaExchangeLoading(false);
    }
  }, [
    joeyCold,
    needsPitchBrandChoice,
    selectedRecipientEmails,
    researchBrandName,
    agencyNameForPitch,
    onError,
    talents,
    selectedIds,
    effectiveLockedTalentIds,
    onLeynaExchangeCached,
    contact?.missionBrief?.id,
    commercialIntel,
    commercialIntelAdminTest,
    onCommercialIntelligenceCached,
  ]);

  const runBrandResearch = useCallback(async () => {
    if (needsPitchBrandChoice || !researchBrandName.trim()) {
      onError(
        needsPitchBrandChoice
          ? "Choisis d’abord la marque pitchée (distincte de l’agence)."
          : "Nom de marque manquant pour la recherche."
      );
      return;
    }
    setIsResearching(true);
    try {
      const res = await fetch("/api/casting/brand-research", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          brandName: researchBrandName,
          availabilityFocus,
          ...(projectResearchPayload || {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data.error === "string" ? data.error : "Recherche marque impossible."
        );
      }
      const research = data as BrandResearchState;
      setBrandResearch(research);
      onBrandResearchCached?.(researchBrandName.trim(), research);
      // Nouvelle analyse marque → l'ancien fit créateurs n'est plus valide.
      if (effectiveTalentResearch) setTalentResearch(null);
      // Leyna : invalider le scan précédent — sauf Joey (pas de scan, intro BD).
      if (joeyCold) {
        setLeynaExchange(JOEY_EMPTY_LEYNA_EXCHANGE);
        setLeynaExchangeChecked(true);
      } else {
        setLeynaExchange(null);
        setLeynaExchangeChecked(false);
      }
      setPrepBriefConfirmed(false);
    } catch (e: unknown) {
      onError(e instanceof Error ? e.message : "Erreur réseau.");
    } finally {
      setIsResearching(false);
    }
  }, [
    needsPitchBrandChoice,
    researchBrandName,
    availabilityFocus,
    onError,
    effectiveTalentResearch,
    projectResearchPayload,
    onBrandResearchCached,
    joeyCold,
  ]);

  const runTalentResearch = useCallback(async () => {
    if (!effectiveTalentResearch) return;
    if (needsPitchBrandChoice || !researchBrandName.trim()) {
      onError(
        needsPitchBrandChoice
          ? "Choisis d’abord la marque pitchée (distincte de l’agence)."
          : "Nom de marque manquant pour la recherche."
      );
      return;
    }
    if (!brandResearch) {
      onError("Analyse d’abord la marque, puis sélectionne les créateurs.");
      return;
    }
    const selectedForResearch =
      effectiveLockedTalentIds.length > 0
        ? effectiveLockedTalentIds
            .map((id) => talents.find((t) => t.id === id))
            .filter((t): t is PresskitTalent => Boolean(t))
        : talents.filter((t) => selectedIds.has(t.id));
    if (selectedForResearch.length === 0) {
      onError("Sélectionne les créateurs à gauche, puis lance leur analyse.");
      return;
    }
    const talentsToResearch = selectedForResearch.slice(0, 8);
    setIsResearchingTalent(true);
    try {
      const res = await fetch("/api/casting/talent-research", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          brandName: researchBrandName,
          talentIds: talentsToResearch.map((t) => t.id),
          strategyReason: contact?.missionBrief?.strategyReason || "",
          recommendedAngle: contact?.missionBrief?.recommendedAngle || "",
          ...(projectResearchPayload || {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data.error === "string"
            ? data.error
            : "Recherche créateur impossible."
        );
      }
      const list = Array.isArray(data.talents) ? data.talents : [];
      setTalentResearch(list);
      if (list.length > 0) {
        onTalentResearchCached?.(researchBrandName.trim(), list);
      }
      // Ne plus wipe Leyna : le scan boîte (marque + emails) reste valide après
      // l’analyse créateurs. Sinon le batch « Analyser boîte Leyna » / un scan
      // manuel était perdu dès qu’on analysait les talents.
      setPrepBriefConfirmed(false);
    } catch (e: unknown) {
      setTalentResearch(null);
      onError(e instanceof Error ? e.message : "Erreur réseau.");
    } finally {
      setIsResearchingTalent(false);
    }
  }, [
    needsPitchBrandChoice,
    effectiveTalentResearch,
    researchBrandName,
    brandResearch,
    onError,
    talents,
    selectedIds,
    effectiveLockedTalentIds,
    contact?.missionBrief?.strategyReason,
    contact?.missionBrief?.recommendedAngle,
    projectResearchPayload,
    onTalentResearchCached,
  ]);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingTalents(true);
    setTalentsError(null);
    // Sur le marché BENELUX, la colonne ne propose que les créateurs belges
    fetch(`/api/talents?presskit=true&market=${market}`, { credentials: "include" })
      .then(async (res) => {
        if (!res.ok) {
          const j = await res.json().catch(() => ({}));
          throw new Error(
            typeof j.message === "string" ? j.message : "Chargement des talents impossible."
          );
        }
        return res.json();
      })
      .then(async (data: { talents?: PresskitTalent[] }) => {
        if (cancelled) return;
        const allRaw = Array.isArray(data.talents) ? data.talents : [];
        // Filet client : en BENELUX, exclure tout talent explicitement hors Belgique.
        const all =
          market === "BENELUX"
            ? allRaw.filter(
                (t) =>
                  t.pays == null ||
                  String(t.pays).trim() === "" ||
                  isBelgianPays(t.pays)
              )
            : allRaw;
        let filtered =
          effectiveLockedTalentIds.length > 0
            ? all.filter((t) => effectiveLockedTalentIds.includes(t.id))
            : all;

        // Si des talents du projet ne sont pas dans le presskit market, on les charge à part.
        if (effectiveLockedTalentIds.length > 0) {
          const missing = effectiveLockedTalentIds.filter(
            (id) => !filtered.some((t) => t.id === id)
          );
          for (const tid of missing) {
            try {
              const one = await fetch(`/api/talents/${tid}`, {
                credentials: "include",
              });
              const payload = await one.json().catch(() => ({}));
              const t = payload?.talent;
              if (one.ok && t) {
                filtered = [
                  ...filtered,
                  {
                    id: String(t.id),
                    prenom: String(t.prenom || ""),
                    nom: String(t.nom || ""),
                    photo: t.photo ?? null,
                    niches: Array.isArray(t.niches) ? t.niches : [],
                    instagram: t.instagram ?? null,
                    igFollowers: Number(t.stats?.igFollowers || t.igFollowers || 0),
                    igEngagement: Number(t.stats?.igEngagement || t.igEngagement || 0),
                    ttFollowers: Number(t.stats?.ttFollowers || t.ttFollowers || 0),
                    ttEngagement: Number(t.stats?.ttEngagement || t.ttEngagement || 0),
                  },
                ];
              }
            } catch {
              // ignore
            }
          }
        }

        if (cancelled) return;
        setTalents(
          effectiveLockedTalentIds.length > 0
            ? effectiveLockedTalentIds
                .map((id) => filtered.find((t) => t.id === id))
                .filter((t): t is PresskitTalent => Boolean(t))
            : filtered
        );
        if (effectiveLockedTalentIds.length > 0) {
          setSelectedIds(new Set(effectiveLockedTalentIds));
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setTalentsError(e instanceof Error ? e.message : "Erreur réseau.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingTalents(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, market, lockedTalentIdsKey]);

  const selectedTalents = useMemo(() => {
    const selected = talents.filter((t) => selectedIds.has(t.id));
    if (effectiveLockedTalentIds.length > 1) {
      return effectiveLockedTalentIds
        .map((id) => selected.find((t) => t.id === id))
        .filter((t): t is PresskitTalent => Boolean(t));
    }
    return selected;
  }, [talents, selectedIds, effectiveLockedTalentIds]);

  // Clé basée sur selectedIds (pas selectedTalents) : les talents async
  // ne doivent pas faire basculer "" → "ids" et wipe l’analyse restaurée.
  const selectedTalentKey = useMemo(
    () => Array.from(selectedIds).sort().join(","),
    [selectedIds]
  );

  // Si on change de talent, l'ancienne analyse créateur n'est plus valide.
  // Garde l’analyse si la sélection correspond encore aux ids analysés.
  useEffect(() => {
    if (!effectiveTalentResearch) return;
    if (prevSelectedTalentKeyRef.current === null) {
      prevSelectedTalentKeyRef.current = selectedTalentKey;
      return;
    }
    if (prevSelectedTalentKeyRef.current === selectedTalentKey) return;
    prevSelectedTalentKeyRef.current = selectedTalentKey;

    const researchedIds = new Set(
      (talentResearch || [])
        .map((t) => String(t.talentId || "").trim())
        .filter(Boolean)
    );
    const selectedSet = new Set(
      selectedTalentKey.split(",").map((s) => s.trim()).filter(Boolean)
    );
    if (
      researchedIds.size > 0 &&
      researchedIds.size === selectedSet.size &&
      [...researchedIds].every((id) => selectedSet.has(id))
    ) {
      return;
    }
    setTalentResearch(null);
    setPrepBriefConfirmed(false);
  }, [selectedTalentKey, effectiveTalentResearch, talentResearch]);

  /** Brouillon déjà prêt (ex. Chat VPS / wizard) — on peut quand même re-rédiger. */
  const hasIncomingDraft = Boolean(
    (contact?.initialSubject || "").trim() &&
      (contact?.initialBodyHtml || "").trim()
  );

  /** Synthèse pré-rédaction (aussi en re-rédaction : sinon bouton mort). */
  const showPrepBrief =
    Boolean(contact?.missionBrief) || Boolean(effectiveTalentResearch);

  const draftPrepBrief: DraftPrepBrief | null = useMemo(() => {
    if (!showPrepBrief || !contact) return null;
    // Joey : pas de scan Leyna — la synthèse doit s’afficher dès marque (+ talents) OK.
    if (!brandResearch || (!joeyCold && !leynaExchangeChecked)) return null;
    if (effectiveTalentResearch && (!talentResearch || talentResearch.length === 0)) {
      return null;
    }
    const pitch =
      researchBrandName ||
      contact.missionBrief?.targetBrand ||
      contact.company ||
      "la marque";
    const talentName = selectedTalents
      .map((t) => `${t.prenom} ${t.nom}`.trim())
      .filter(Boolean)
      .join(", ");
    const leynaForBrief = joeyCold
      ? leynaExchange || JOEY_EMPTY_LEYNA_EXCHANGE
      : leynaExchange;
    return buildDraftPrepBrief({
      recipients: (contact.contacts || [])
        .filter((c) => selectedRecipientIds.has(c.id))
        .map((c) => ({
          firstname: c.firstname,
          lastname: c.lastname,
          email: c.email,
          role: c.role,
        })),
      pitchBrand: pitch,
      agencyName: agencyNameForPitch || null,
      talentName: talentName || contact.missionBrief?.creatorName || null,
      strategyAngle: contact.missionBrief?.recommendedAngle || null,
      talentWhyRelevant: talentResearch?.[0]?.whyRelevant || null,
      leyna: {
        scanStatus:
          leynaForBrief?.scanStatus || (leynaForBrief ? "ok" : "empty"),
        hasExchange: Boolean(leynaForBrief?.hasExchange),
        tone: leynaForBrief?.tone ?? null,
        hits: (leynaForBrief?.contacts || []).map((c) => ({
          email: String(c.email || ""),
          subject: c.subject ?? null,
          lastExchangeAt: c.lastExchangeAt ?? null,
          status: c.status === "sent_no_reply" ? "sent_no_reply" : "exchange",
          notes: c.notes,
          alerts: c.alerts,
          messageCount: c.messageCount,
          matchedBrand: pitch,
        })),
        alerts: leynaForBrief?.alerts,
        promptBlockFr: leynaForBrief?.promptBlockFr,
        promptBlockEn: leynaForBrief?.promptBlockEn,
        fetchedAt: leynaForBrief?.fetchedAt,
        bannerLabel: leynaForBrief?.bannerLabel,
      },
      brandResearchStatus: brandResearch ? "ok" : "empty",
      talentResearchStatus:
        Array.isArray(talentResearch) && talentResearch.length > 0 ? "ok" : "empty",
      missionStage: contact.missionBrief?.stage || null,
    });
  }, [
    showPrepBrief,
    contact,
    brandResearch,
    joeyCold,
    leynaExchangeChecked,
    leynaExchange,
    effectiveTalentResearch,
    talentResearch,
    researchBrandName,
    agencyNameForPitch,
    selectedTalents,
    selectedRecipientIds,
  ]);

  useEffect(() => {
    setPrepBriefConfirmed(false);
  }, [draftPrepBrief?.summaryText]);

  // Joey / re-rédiger : pas de friction « Valider la synthèse » — sinon bouton mort.
  useEffect(() => {
    if (!draftPrepBrief) return;
    if (joeyCold || hasIncomingDraft) {
      setPrepBriefConfirmed(true);
    }
  }, [draftPrepBrief, joeyCold, hasIncomingDraft]);

  const runGenerateEmail = useCallback(async () => {
    if (!contact) return;
    if (needsPitchBrandChoice || !researchBrandName.trim()) {
      onError("Choisis d’abord la marque pitchée (distincte de l’agence).");
      return;
    }
    if (!brandResearch) {
      onError("Analyse d’abord la marque (bouton « Analyser la marque »).");
      return;
    }
    if (selectedTalents.length === 0) {
      onError("Sélectionne au moins un talent dans la colonne de gauche.");
      return;
    }
    if (effectiveTalentResearch && (!talentResearch || talentResearch.length === 0)) {
      onError("Analyse ensuite les créateurs sélectionnés, puis rédige.");
      return;
    }
    // Outreach Clients / projets / indiv : historique Leyna obligatoire avant rédaction
    // (sauf Joey — cold intro BD, pas de scan).
    if (
      (Boolean(contact.missionBrief) || effectiveTalentResearch) &&
      !joeyCold &&
      !leynaExchangeChecked
    ) {
      onError("Analyse ensuite l’historique Leyna, puis rédige.");
      return;
    }
    // Synthèse : obligatoire seulement si affichée et pas Joey / re-rédaction.
    if (
      showPrepBrief &&
      draftPrepBrief &&
      !joeyCold &&
      !hasIncomingDraft &&
      !prepBriefConfirmed
    ) {
      onError("Valide d’abord la synthèse (destinataire, marque, historique, angle).");
      return;
    }
    setIsGenerating(true);
    try {
      const talentsPayload = selectedTalents.map((t) => {
        const followers = Math.max(t.igFollowers || 0, t.ttFollowers || 0);
        const eng =
          t.igEngagement > 0
            ? t.igEngagement
            : t.ttEngagement > 0
              ? t.ttEngagement
              : undefined;
        return {
          talentId: t.id,
          name: `${t.prenom} ${t.nom}`.trim(),
          niche: (t.niches || []).join(", ") || "—",
          followers,
          igFollowers: typeof t.igFollowers === "number" ? t.igFollowers : 0,
          ttFollowers: typeof t.ttFollowers === "number" ? t.ttFollowers : 0,
          instagram: t.instagram ?? null,
          ...(typeof eng === "number" ? { engagementRate: eng } : {}),
        };
      });
      // Brouillon = toujours FR ; traduction EN à l’envoi (langue contact).
      const genLanguage: "fr" | "en" = "fr";
      if (genLanguage !== emailLanguage) setEmailLanguage(genLanguage);

      const res = await fetch("/api/casting/generate-email", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          language: genLanguage,
          market,
          availabilityFocus,
          brandName: researchBrandName || contact.company,
          agencyName: agencyNameForPitch || undefined,
          brandResearch,
          talents: talentsPayload,
          recipientEmails: selectedRecipientEmails,
          recipientContacts: (contact.contacts || [])
            .filter((c) =>
              selectedRecipientEmails.includes(
                String(c.email || "").trim().toLowerCase()
              )
            )
            .map((c) => ({
              email: String(c.email || "").trim(),
              firstname: c.firstname || null,
              lastname: c.lastname || null,
              name:
                `${c.firstname || ""} ${c.lastname || ""}`.trim() || null,
            })),
          // Régénération ciblée d’un onglet destinataire (SWA multi).
          ...(activeRecipientEmail &&
          recipientDrafts.length > 0 &&
          selectedRecipientEmails.includes(activeRecipientEmail)
            ? {
                regenerateRecipientEmail: activeRecipientEmail,
                existingRecipientDrafts: recipientDrafts,
              }
            : {}),
          requireLeynaScan: !joeyCold,
          fromEmail: fromEmail || undefined,
          skipLeynaScan: joeyCold || undefined,
          outreachStatus: outreachStatus || undefined,
          missionStage: contact.missionBrief?.stage || null,
          draftPrepBrief: draftPrepBrief || undefined,
          // Revue négo lue + bouton « Revue faite » → autorise la rédaction manuelle.
          negotiationReviewAcknowledged:
            Boolean(prepBriefConfirmed) &&
            Boolean(draftPrepBrief?.needsNegotiationReview),
          leynaExchangeCache: (() => {
            const src = joeyCold
              ? leynaExchange || JOEY_EMPTY_LEYNA_EXCHANGE
              : leynaExchange;
            if (!src) return undefined;
            return {
              hasExchange: Boolean(src.hasExchange),
              hasSentNoReplyOnly: Boolean(
                (src as { hasSentNoReplyOnly?: boolean }).hasSentNoReplyOnly
              ),
              tone: src.tone ?? null,
              bannerLabel: src.bannerLabel ?? null,
              alerts: src.alerts || [],
              promptBlockFr:
                (src as { promptBlockFr?: string }).promptBlockFr || "",
              promptBlockEn:
                (src as { promptBlockEn?: string }).promptBlockEn || "",
              scanStatus:
                (src as { scanStatus?: "ok" | "empty" | "failed" }).scanStatus ||
                (src.hasExchange ? "ok" : "empty"),
              fetchedAt:
                (src as { fetchedAt?: string | null }).fetchedAt || null,
              contacts: src.contacts || [],
            };
          })(),
          ...(effectiveTalentResearch && talentResearch
            ? { talentResearch }
            : {}),
          // Uniquement si missionBrief (projets-outreach / pipeline talent).
          // Outreach Clients passe missionBrief: null → pas de projectBrief → prompt inchangé.
          ...(contact.missionBrief
            ? {
                contactMissionId: contact.missionBrief.id,
                marqueId: contact.missionBrief.marqueId || undefined,
                adminTest: commercialIntelAdminTest || undefined,
                ...(isCondensation && orderedCondensationBriefs.length >= 2
                  ? {
                      sharedProject: Boolean(contact.missionBrief.sharedProject),
                      projectBriefs: orderedCondensationBriefs.map((b) => ({
                        projectTitle: b.projectTitle || null,
                        projectDescription: b.projectDescription || null,
                        creatorName: b.creatorName || null,
                        targetBrand:
                          b.targetBrand ||
                          contact.missionBrief?.targetBrand ||
                          null,
                        strategyReason: b.strategyReason || null,
                        recommendedAngle: b.recommendedAngle || null,
                        objective: b.objective || null,
                        deliverables: b.deliverables || null,
                        angles: b.angles || null,
                        timeline: b.timeline || null,
                        budgetRange: b.budgetRange || null,
                        dos: b.dos || null,
                        donts: b.donts || null,
                      })),
                    }
                  : {
                      projectBrief: {
                        projectTitle:
                          contact.missionBrief.projectTitle ||
                          contact.missionBrief.campaignName ||
                          null,
                        projectDescription:
                          contact.missionBrief.projectDescription || null,
                        creatorName: contact.missionBrief.creatorName,
                        targetBrand: contact.missionBrief.targetBrand,
                        strategyReason: contact.missionBrief.strategyReason,
                        recommendedAngle:
                          contact.missionBrief.recommendedAngle || null,
                        objective: contact.missionBrief.objective || null,
                        deliverables: contact.missionBrief.deliverables || null,
                        angles: contact.missionBrief.angles || null,
                        timeline: contact.missionBrief.timeline || null,
                        budgetRange: contact.missionBrief.budgetRange || null,
                        dos: contact.missionBrief.dos || null,
                        donts: contact.missionBrief.donts || null,
                        draftContext: contact.missionBrief.draftContext || null,
                        talentId: lockedTalentId || undefined,
                      },
                    }),
              }
            : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.code === "NEEDS_NEGOTIATION_REVIEW") {
          throw new Error(
            `Revue négociation requise — pas de prospection auto. ${
              typeof data.error === "string" ? data.error : ""
            }`.trim()
          );
        }
        if (data.code === "LEYNA_SCAN_FAILED") {
          throw new Error(
            typeof data.error === "string"
              ? data.error
              : "Scan Leyna échoué — réessaie avant de rédiger."
          );
        }
        throw new Error(
          typeof data.error === "string" ? data.error : "Génération impossible."
        );
      }
      if (data.leynaExchange && typeof data.leynaExchange === "object") {
        setLeynaExchange(data.leynaExchange);
        setLeynaExchangeChecked(true);
      }
      const subjectNext = typeof data.subject === "string" ? data.subject : "";
      let bodyNext = typeof data.body === "string" ? data.body : "";
      const knownFirstnames = (contact?.contacts || [])
        .map((c) => String(c.firstname || "").trim())
        .filter(Boolean);
      const asHtml = ensureContactFirstnameToken(
        bodyNext.trim().startsWith("<")
          ? bodyNext
          : plainTextToEmailHtml(bodyNext) || "<p></p>",
        knownFirstnames
      );
      // Nom du talent toujours en extralink Instagram cliquable.
      const linkedHtml = ensureTalentExtralinksInHtml(
        upgradeTalentLinksInHtml(
          asHtml,
          selectedTalents.map((t) => ({
            prenom: t.prenom,
            nom: t.nom,
            instagram: t.instagram,
          }))
        ),
        selectedTalents.map((t) => ({
          prenom: t.prenom,
          nom: t.nom,
          instagram: t.instagram,
        }))
      );
      setSubject(subjectNext);
      editor?.commands.setContent(normalizeEditorHtmlForEmail(linkedHtml) || linkedHtml);
      setEditorEmpty(!editor?.getText().trim());
      setBodyTick((n) => n + 1);
      const swaDrafts = Array.isArray(data.recipientDrafts)
        ? data.recipientDrafts
            .map((d: Record<string, unknown>) => ({
              email: String(d.email || "").trim().toLowerCase(),
              name: (d.name as string | null) || null,
              subject: String(d.subject || ""),
              bodyHtml: String(d.bodyHtml || ""),
              decision:
                typeof d.decision === "string" ? d.decision : undefined,
              needsManualReview: Boolean(d.needsManualReview),
              commercialOpportunityChosen:
                typeof d.commercialOpportunityChosen === "string"
                  ? d.commercialOpportunityChosen
                  : undefined,
              commercialOpportunityReason:
                typeof d.commercialOpportunityReason === "string"
                  ? d.commercialOpportunityReason
                  : undefined,
              commercialOpportunityFacts: Array.isArray(
                d.commercialOpportunityFacts
              )
                ? d.commercialOpportunityFacts.map(String)
                : undefined,
              qc:
                d.qc && typeof d.qc === "object"
                  ? (d.qc as {
                      passed?: boolean;
                      blocking?: string[];
                      warnings?: string[];
                    })
                  : undefined,
            }))
            .filter((d: { email: string }) => d.email.includes("@"))
        : [];
      setRecipientDrafts(swaDrafts);
      setActiveRecipientEmail(
        typeof data.activeRecipientEmail === "string"
          ? data.activeRecipientEmail
          : swaDrafts[0]?.email || null
      );
      if (
        data.writingProvider === "sales-writing-agent" ||
        data.writingMetrics ||
        data.promptVersion
      ) {
        setSalesWritingMeta({
          writingProvider:
            typeof data.writingProvider === "string"
              ? data.writingProvider
              : "sales-writing-agent",
          promptVersion:
            typeof data.promptVersion === "string"
              ? data.promptVersion
              : undefined,
          decision:
            typeof data.decision === "string" ? data.decision : undefined,
          angleUsed:
            typeof data.angleUsed === "string" ? data.angleUsed : undefined,
          commercialOpportunityChosen:
            typeof data.commercialOpportunityChosen === "string"
              ? data.commercialOpportunityChosen
              : undefined,
          commercialOpportunityReason:
            typeof data.commercialOpportunityReason === "string"
              ? data.commercialOpportunityReason
              : undefined,
          commercialOpportunityFacts: Array.isArray(
            data.commercialOpportunityFacts
          )
            ? data.commercialOpportunityFacts.map(String)
            : undefined,
          writingQc:
            data.writingQc && typeof data.writingQc === "object"
              ? data.writingQc
              : undefined,
          writingMetrics:
            data.writingMetrics && typeof data.writingMetrics === "object"
              ? data.writingMetrics
              : undefined,
          needsManualReview: Boolean(data.needsManualReview),
          writingDebug:
            data.writingDebug && typeof data.writingDebug === "object"
              ? data.writingDebug
              : undefined,
        });
      } else {
        setSalesWritingMeta(null);
      }
      const exchangeNote =
        data.leynaExchange?.hasExchange && data.leynaExchange?.bannerLabel
          ? ` · ${data.leynaExchange.bannerLabel}`
          : "";
      // genLanguage est toujours "fr" (traduction EN à l’envoi).
      const providerNote =
        data.writingProvider === "sales-writing-agent"
          ? ` · Sales Writing ${
              typeof data.promptVersion === "string"
                ? data.promptVersion
                : ""
            } (${
              typeof data.writingMetrics?.estimatedCostUsd === "number"
                ? `$${data.writingMetrics.estimatedCostUsd.toFixed(3)}`
                : "ok"
            })`
          : " · moteur legacy (pas SWA)";
      onSuccess(`Brouillon prêt.${exchangeNote}${providerNote}`);
    } catch (e: unknown) {
      onError(e instanceof Error ? e.message : "Erreur réseau.");
    } finally {
      setIsGenerating(false);
    }
  }, [
    contact,
    needsPitchBrandChoice,
    brandResearch,
    talentResearch,
    effectiveTalentResearch,
    leynaExchangeChecked,
    prepBriefConfirmed,
    draftPrepBrief,
    showPrepBrief,
    hasIncomingDraft,
    leynaExchange,
    selectedTalents,
    selectedRecipientIds,
    emailLanguage,
    market,
    availabilityFocus,
    researchBrandName,
    agencyNameForPitch,
    editor,
    onError,
    onSuccess,
    isCondensation,
    orderedCondensationBriefs,
    selectedRecipientEmails,
    fromEmail,
    joeyCold,
    outreachStatus,
    commercialIntelAdminTest,
    lockedTalentId,
    activeRecipientEmail,
    recipientDrafts,
  ]);

  /** Fil serveur depuis le composer outreach (1 marque). */
  const runChatVpsFil = useCallback(async () => {
    if (!contact || chatVpsFilBusy) return;
    if (selectedTalents.length === 0) {
      onError("Sélectionne au moins un talent dans la colonne de gauche.");
      return;
    }
    const pitch = (researchBrandName || contact.company || "").trim();
    if (!pitch) {
      onError("Choisis d’abord la marque pitchée.");
      return;
    }

    const talentsPayload = selectedTalents.map((t) => {
      const tr = (talentResearch || []).find(
        (r) =>
          r.talentId === t.id ||
          r.name.toLowerCase() === `${t.prenom} ${t.nom}`.trim().toLowerCase()
      ) as
        | {
            whoTheyAre?: string;
            whatTheyDo?: string;
            profileAnalysis?: string;
            contentThemes?: string;
            whyRelevant?: string;
            proofPoints?: string;
            suggestedAngle?: string;
            castingWhyFit?: string;
          }
        | undefined;
      return {
        name: `${t.prenom} ${t.nom}`.trim(),
        instagram: t.instagram || null,
        niches: t.niches || [],
        pays: t.pays || null,
        igFollowers: t.igFollowers || 0,
        ttFollowers: t.ttFollowers || 0,
        igEngagement: t.igEngagement || 0,
        ttEngagement: t.ttEngagement || 0,
        whoTheyAre: tr?.whoTheyAre || "",
        whatTheyDo: tr?.whatTheyDo || "",
        profileAnalysis: tr?.profileAnalysis || "",
        contentThemes: tr?.contentThemes || "",
        whyRelevant: tr?.whyRelevant || "",
        proofPoints: tr?.proofPoints || "",
        suggestedAngle: tr?.suggestedAngle || "",
        castingWhyFit: tr?.castingWhyFit || "",
      };
    });
    const rosterAnalysis = {
      brandAnalysis: [
        brandResearch?.brandPositioning || "",
        brandResearch?.influenceStrategy || "",
      ]
        .filter(Boolean)
        .join(" · "),
      selectionLogic: "",
      talentFits: selectedTalents.map((t) => {
        const tr = (talentResearch || []).find(
          (r) =>
            r.talentId === t.id ||
            r.name.toLowerCase() ===
              `${t.prenom} ${t.nom}`.trim().toLowerCase()
        );
        return {
          name: `${t.prenom} ${t.nom}`.trim(),
          priority: "",
          why:
            (tr?.castingWhyFit || "").trim() ||
            (tr?.whyRelevant || "").trim() ||
            (tr?.suggestedAngle || "").trim() ||
            "",
        };
      }),
    };
    const contacts = (contact.contacts || [])
      .filter(
        (c) =>
          selectedRecipientIds.size === 0 || selectedRecipientIds.has(c.id)
      )
      .map((c) => ({
        firstname: c.firstname || "",
        lastname: c.lastname || "",
        email: c.email,
        language: null as string | null,
      }));
    const language =
      resolveClientEmailLanguage(contact, selectedRecipientIds) === "en"
        ? "en"
        : emailLanguage;

    chatVpsFilAbortRef.current = false;
    setChatVpsFilBusy(true);
    setChatVpsFilStatus("Lancement fil serveur…");
    setChatVpsRecap(null);

    const applyChatVpsResult = (opts: {
      subject: string;
      bodyHtml: string;
      notes: string;
      recap: {
        notes: string;
        hasExchange: boolean | null;
        historySummary: string;
        brandAnalysis?: string;
        influenceSummary: string;
        talentWhySummary?: string;
        otherInfo: string;
        alerts: string[];
      } | null;
      successMsg: string;
    }) => {
      const knownFirstnames = (contact?.contacts || [])
        .map((c) => String(c.firstname || "").trim())
        .filter(Boolean);
      const asHtml = ensureContactFirstnameToken(
        opts.bodyHtml.trim().startsWith("<")
          ? opts.bodyHtml
          : plainTextToEmailHtml(opts.bodyHtml) || "<p></p>",
        knownFirstnames
      );
      const linkedHtml = ensureTalentExtralinksInHtml(
        upgradeTalentLinksInHtml(
          asHtml,
          selectedTalents.map((t) => ({
            prenom: t.prenom,
            nom: t.nom,
            instagram: t.instagram,
          }))
        ),
        selectedTalents.map((t) => ({
          prenom: t.prenom,
          nom: t.nom,
          instagram: t.instagram,
        }))
      );
      setSubject(opts.subject);
      editor?.commands.setContent(
        normalizeEditorHtmlForEmail(linkedHtml) || linkedHtml
      );
      setEditorEmpty(!editor?.getText().trim());
      setBodyTick((n) => n + 1);
      if (opts.recap) setChatVpsRecap(opts.recap);
      onSuccess(opts.successMsg);
    };

    try {
      // Rattrapage : réponse déjà capturée mais rejetée par la certif carto
      try {
        const healthRes = await fetch("/api/casting/outreach-mail-vps", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "health", brandName: pitch }),
        });
        const health = (await healthRes.json().catch(() => ({}))) as {
          jobs?: Array<{
            state?: string;
            error?: string | null;
            promptPreview?: string;
            answerChars?: number;
            endMarker?: string;
          }>;
        };
        const orphan = (health.jobs || []).find(
          (j) =>
            j.state === "error" &&
            /Capture non certifiée|ancrages/i.test(String(j.error || "")) &&
            /business developer/i.test(String(j.promptPreview || "")) &&
            (j.answerChars || 0) >= 800 &&
            j.endMarker
        );
        const salvageKey = orphan?.endMarker
          ? `outreachVpsSalvaged:${orphan.endMarker}`
          : "";
        if (
          orphan?.endMarker &&
          salvageKey &&
          typeof sessionStorage !== "undefined" &&
          !sessionStorage.getItem(salvageKey)
        ) {
          setChatVpsFilStatus("Récupération réponse Serveur…");
          const salvageRes = await fetch("/api/casting/outreach-mail-vps", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              mode: "read",
              brandName: pitch,
              endMarker: orphan.endMarker,
            }),
          });
          const salvageData = (await salvageRes.json().catch(() => ({}))) as {
            ready?: boolean;
            subject?: string;
            bodyHtml?: string;
            notes?: string;
            recap?: {
              notes: string;
              hasExchange: boolean | null;
              historySummary: string;
              brandAnalysis?: string;
              influenceSummary: string;
              talentWhySummary?: string;
              otherInfo: string;
              alerts: string[];
            };
          };
          if (
            salvageRes.ok &&
            salvageData.ready &&
            salvageData.subject &&
            salvageData.bodyHtml
          ) {
            sessionStorage.setItem(salvageKey, "1");
            const alertN = salvageData.recap?.alerts?.length || 0;
            applyChatVpsResult({
              subject: String(salvageData.subject).trim(),
              bodyHtml: String(salvageData.bodyHtml).trim(),
              notes: String(salvageData.notes || "").trim(),
              recap: salvageData.recap || null,
              successMsg:
                alertN > 0
                  ? `Réponse serveur récupérée — ${alertN} alerte${alertN > 1 ? "s" : ""}`
                  : "Réponse serveur récupérée — contrôle le mail.",
            });
            return;
          }
        }
      } catch {
        /* ignore — on lance un nouveau fil */
      }

      const startRes = await fetch("/api/casting/outreach-mail-vps", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "start",
          brandName: pitch,
          company: contact.company,
          coveredBrands: coveredBrandsAll,
          market:
            market === "BOTH" ? "BOTH" : market === "BENELUX" ? "BENELUX" : "FR",
          contacts:
            contacts.length > 0
              ? contacts
              : selectedRecipientEmails.map((email) => ({
                  firstname: "",
                  lastname: "",
                  email,
                  language: null,
                })),
          talents: talentsPayload,
          fromEmail: fromEmail || null,
          outreachStatus: outreachStatus || null,
          brandResearch: brandResearch
            ? {
                recentCampaigns: brandResearch.recentCampaigns || "",
                newProducts: brandResearch.newProducts || "",
                availabilityFrEu: brandResearch.availabilityFrEu || "",
                brandPositioning: brandResearch.brandPositioning || "",
                influenceStrategy: brandResearch.influenceStrategy || "",
              }
            : null,
          rosterAnalysis,
          draftContext: draftPrepBrief?.proposedAngle || null,
          language,
        }),
      });
      const startData = (await startRes.json().catch(() => ({}))) as {
        error?: string;
        endMarker?: string;
      };
      if (!startRes.ok) {
        throw new Error(
          typeof startData.error === "string"
            ? startData.error
            : "Impossible de lancer le fil serveur"
        );
      }
      const endMarker = String(startData.endMarker || "").trim();
      if (!endMarker) throw new Error("endMarker manquant");

      setChatVpsFilStatus("Serveur recherche mail + rédige…");
      const deadline = Date.now() + 10 * 60_000;
      let subjectNext = "";
      let bodyNext = "";
      let notes = "";
      let recap: {
        notes: string;
        hasExchange: boolean | null;
        historySummary: string;
        brandAnalysis?: string;
        influenceSummary: string;
        talentWhySummary?: string;
        otherInfo: string;
        alerts: string[];
      } | null = null;
      while (Date.now() < deadline) {
        if (chatVpsFilAbortRef.current) throw new Error("Annulé");
        await new Promise((r) => setTimeout(r, 2500));
        const readRes = await fetch("/api/casting/outreach-mail-vps", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "read",
            brandName: pitch,
            endMarker,
          }),
        });
        const readData = (await readRes.json().catch(() => ({}))) as {
          error?: string;
          ready?: boolean;
          state?: string;
          answerChars?: number;
          subject?: string;
          bodyHtml?: string;
          notes?: string;
          recap?: {
            notes: string;
            hasExchange: boolean | null;
            historySummary: string;
            brandAnalysis?: string;
            influenceSummary: string;
            talentWhySummary?: string;
            otherInfo: string;
            alerts: string[];
          };
        };
        if (!readRes.ok) {
          throw new Error(
            typeof readData.error === "string"
              ? readData.error
              : "Lecture fil impossible"
          );
        }
        if (readData.ready) {
          subjectNext = String(readData.subject || "").trim();
          bodyNext = String(readData.bodyHtml || "").trim();
          notes = String(readData.notes || "").trim();
          recap = readData.recap || {
            notes,
            hasExchange: null,
            historySummary: "",
            brandAnalysis: "",
            influenceSummary: "",
            talentWhySummary: "",
            otherInfo: "",
            alerts: [],
          };
          break;
        }
        setChatVpsFilStatus(
          `Serveur… ${readData.state || "running"}${
            readData.answerChars ? ` · ${readData.answerChars} car.` : ""
          }`
        );
      }
      if (!subjectNext || !bodyNext) {
        // Dernière chance : dernier mail BD déjà capturé pour cette marque
        setChatVpsFilStatus("Récupération dernière réponse Chat…");
        const recoverRes = await fetch("/api/casting/outreach-mail-vps", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "recover", brandName: pitch }),
        });
        const recoverData = (await recoverRes.json().catch(() => ({}))) as {
          ready?: boolean;
          subject?: string;
          bodyHtml?: string;
          notes?: string;
          recap?: typeof recap;
          error?: string;
        };
        if (
          recoverRes.ok &&
          recoverData.ready &&
          recoverData.subject &&
          recoverData.bodyHtml
        ) {
          subjectNext = String(recoverData.subject).trim();
          bodyNext = String(recoverData.bodyHtml).trim();
          notes = String(recoverData.notes || "").trim();
          recap = recoverData.recap || null;
        } else {
          throw new Error("Timeout — le fil serveur n’a pas fini à temps");
        }
      }

      const alertN = recap?.alerts?.length || 0;
      applyChatVpsResult({
        subject: subjectNext,
        bodyHtml: bodyNext,
        notes,
        recap,
        successMsg:
          alertN > 0
            ? `Fil serveur prêt — ${alertN} alerte${alertN > 1 ? "s" : ""} (voir récap)`
            : notes
              ? `Fil serveur prêt — récap affiché`
              : "Fil serveur prêt — contrôle le mail puis envoie.",
      });
    } catch (e: unknown) {
      onError(e instanceof Error ? e.message : "Fil serveur impossible.");
    } finally {
      setChatVpsFilBusy(false);
      setChatVpsFilStatus("");
    }
  }, [
    contact,
    chatVpsFilBusy,
    selectedTalents,
    researchBrandName,
    talentResearch,
    selectedRecipientIds,
    selectedRecipientEmails,
    emailLanguage,
    coveredBrandsAll,
    market,
    fromEmail,
    outreachStatus,
    brandResearch,
    draftPrepBrief,
    editor,
    onError,
    onSuccess,
  ]);

  const previewSubjectResolved = useMemo(() => {
    if (!contact || !previewRecipient) return "";
    return applyTemplateVars(subject, previewRecipient, selectedTalents, ownerFirstName);
  }, [subject, contact, previewRecipient, selectedTalents, ownerFirstName]);

  const previewBodyResolved = useMemo(() => {
    if (!contact || !editor || !previewRecipient) return "";
    const previewBody = applyTemplateVars(
      editor.getHTML(),
      previewRecipient,
      selectedTalents,
      ownerFirstName
    );
    return normalizeEditorHtmlForEmail(previewBody);
  }, [contact, selectedTalents, editor, bodyTick, ownerFirstName, previewRecipient]);

  const persistSelectedTalents = useCallback(
    (ids: Set<string>) => {
      const brand = researchBrandName.trim();
      if (!brand || isTalentLocked) return;
      onSelectedTalentsCached?.(brand, Array.from(ids));
    },
    [researchBrandName, isTalentLocked, onSelectedTalentsCached]
  );

  const toggleTalent = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      persistSelectedTalents(next);
      return next;
    });
  };

  const removeTalent = (id: string) => {
    const removed = talents.find((t) => t.id === id);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      persistSelectedTalents(next);
      return next;
    });
    if (removed && editor) {
      const nextHtml = removeTalentFromEmailHtml(editor.getHTML(), {
        prenom: removed.prenom,
        nom: removed.nom,
        instagram: removed.instagram,
      });
      editor.commands.setContent(
        normalizeEditorHtmlForEmail(nextHtml) || "<p></p>"
      );
      setEditorEmpty(!editor.getText().trim());
      setBodyTick((n) => n + 1);
    }
    setTalentResearch((prev) => {
      if (!prev) return prev;
      const next = prev.filter((t) => String(t.talentId || "").trim() !== id);
      const brand = researchBrandName.trim();
      if (brand) onTalentResearchCached?.(brand, next);
      return next.length > 0 ? next : null;
    });
  };

  const openTalentDetail = useCallback(async (id: string) => {
    setTalentDetailOpen(true);
    setTalentDetailLoading(true);
    setTalentDetailError(null);
    setTalentDetail(null);
    try {
      const res = await fetch(`/api/talents/${id}`, { credentials: "include" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data.error === "string" ? data.error : "Erreur de chargement."
        );
      }
      setTalentDetail(data as TalentDetailPreview);
    } catch (e: unknown) {
      setTalentDetailError(e instanceof Error ? e.message : "Erreur réseau.");
    } finally {
      setTalentDetailLoading(false);
    }
  }, []);

  const insertTalentLink = useCallback(
    (t: PresskitTalent) => {
      if (!editor) return;
      editor
        .chain()
        .focus()
        .insertContent([
          talentToTiptapNode({
            prenom: t.prenom,
            nom: t.nom,
            instagram: t.instagram,
          }),
          { type: "text", text: " " },
        ])
        .run();
      setLastField("body");
    },
    [editor]
  );

  const closeTalentDetail = () => {
    setTalentDetailOpen(false);
    setTalentDetail(null);
    setTalentDetailError(null);
    setTalentDetailLoading(false);
  };

  const getBodyHtml = () => normalizeEditorHtmlForEmail(editor?.getHTML() ?? "");

  const runSaved = async (
    status: "en_cours" | "pret" | "reset",
    draft?: {
      subject: string;
      bodyHtml: string;
      language: "fr" | "en";
      scheduledAt?: string | null;
      selectedContacts?: Array<{
        id: string;
        firstname: string;
        lastname: string;
        email: string;
        role?: string;
        linkedinUrl?: string;
        market?: "FR" | "BENELUX";
      }>;
    }
  ) => {
    if (status === "pret") {
      if (readyMode === "queue") {
        setSendProgress({ label: "Passage en prêt à envoyer…", percent: 20 });
      } else {
        const n = draft?.selectedContacts?.length ?? 0;
        setSendProgress({
          label:
            n > 0
              ? `Préparation de l'envoi (${n} destinataire${n > 1 ? "s" : ""})…`
              : "Préparation de l'envoi…",
          percent: 8,
        });
      }
    } else if (status === "en_cours") {
      setSendProgress({ label: "Enregistrement du brouillon…", percent: 40 });
    } else {
      setSendProgress({ label: "Mise à jour…", percent: 40 });
    }
    try {
      await Promise.resolve(
        onSaved(status, draft, {
          setProgress: (p) => setSendProgress(p),
        })
      );
      if (status === "pret") {
        setSendProgress({
          label: readyMode === "queue" ? "Prêt à envoyer ✓" : "Envoi terminé",
          percent: 100,
        });
      }
    } finally {
      // Laisse voir le 100% un instant si le parent n'a pas encore fermé.
      window.setTimeout(() => setSendProgress(null), 400);
    }
  };

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!isHeadOfSalesReadOnly);
  }, [editor, isHeadOfSalesReadOnly]);

  const submit = async (status: "en_cours" | "pret") => {
    if (!contact) return;
    const sub = subject.trim();
    if (!sub) {
      onError("L’objet de l’email est obligatoire.");
      return;
    }
    // Programmation : uniquement à l'envoi (« prêt »), pas pour un brouillon.
    if (allowSchedule && status === "pret" && sendMode === "at" && !scheduledAt) {
      onError("Choisis une date et une heure d'envoi.");
      return;
    }
    const scheduledValue =
      allowSchedule && status === "pret" && sendMode === "at" ? scheduledAt : null;
    const bodyHtml = getBodyHtml();

    // Pipeline talent : « prêt » = file prêt à envoyer, sans envoi ni picker.
    if (readyMode === "queue" && status === "pret") {
      const hasEmailRecipients = (contact.contacts || []).some((c) =>
        String(c.email || "").includes("@")
      );
      if (!hasEmailRecipients) {
        onError(
          "Aucun destinataire avec email — impossible de marquer prêt à envoyer."
        );
        return;
      }
      setSaving(true);
      try {
        await runSaved("pret", {
          subject: sub,
          bodyHtml,
          language: emailLanguage,
          scheduledAt: null,
        });
        const marque = contact.company || "la marque";
        onSuccess(`Mail prêt à envoyer pour ${marque} ✓`);
        onClose();
      } catch (e: unknown) {
        setSendProgress(null);
        onError(e instanceof Error ? e.message : "Erreur inattendue.");
      } finally {
        setSaving(false);
      }
      return;
    }

    // Parcours projet / mission : avant envoi, on choisit les contacts fiche marque.
    if (!useHubspot && status === "pret" && contact.missionBrief) {
      if (contact.contacts.length === 0) {
        onError(
          "Aucun contact avec email sur la fiche marque. Ajoute-les sur la fiche CRM d’abord."
        );
        return;
      }
      setPendingSendDraft({
        subject: sub,
        bodyHtml,
        language: emailLanguage,
        scheduledAt: scheduledValue,
      });
      // Garde la sélection des chips si déjà faite ; sinon FR+BE → vide pour forcer le choix.
      const hasBothMarkets =
        contact.contacts.some((c) => c.market === "FR") &&
        contact.contacts.some((c) => c.market === "BENELUX");
      setSelectedRecipientIds((prev) => {
        if (prev.size > 0) {
          const stillValid = new Set(
            [...prev].filter((id) => contact.contacts.some((c) => c.id === id))
          );
          if (stillValid.size > 0) return stillValid;
        }
        if (hasBothMarkets) return new Set();
        return new Set(contact.contacts.map((c) => c.id).filter(Boolean));
      });
      setRecipientPickerOpen(true);
      return;
    }

    const selectedContacts = contact.contacts
      .filter((c) => selectedRecipientIds.size === 0 || selectedRecipientIds.has(c.id))
      .map((c) => ({
        id: c.id,
        firstname: c.firstname,
        lastname: c.lastname,
        email: c.email,
        role: c.role,
        linkedinUrl: c.linkedinUrl,
        market: c.market,
      }));

    const contactIds = useHubspot
      ? selectedContacts.map((c) => c.id).filter(Boolean)
      : [];
    setSaving(true);
    try {
      // Permet la rédaction même sans contacts HubSpot reliés.
      if (!useHubspot || contactIds.length === 0) {
        await runSaved(status, {
          subject: sub,
          bodyHtml,
          language: emailLanguage,
          scheduledAt: scheduledValue,
          selectedContacts,
        });
        if (status === "en_cours") {
          onSuccess("Brouillon enregistré (sans contact HubSpot).");
        } else {
          const marque = contact.company || "la marque";
          onSuccess(`Email prêt pour ${marque} ✓ (contacts à ajouter)`);
          onClose();
        }
        return;
      }

      const res = await fetch("/api/hubspot/casting", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contactIds,
          subject: sub,
          body: bodyHtml,
          status,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data.error === "string" ? data.error : "Enregistrement impossible."
        );
      }
      await runSaved(status, {
        subject: sub,
        bodyHtml,
        language: emailLanguage,
        scheduledAt: scheduledValue,
        selectedContacts,
      });
      if (status === "en_cours") {
        onSuccess("Brouillon enregistré");
      } else {
        const marque = contact.company || "la marque";
        onSuccess(`Email prêt pour ${marque} ✓`);
        onClose();
      }
    } catch (e: unknown) {
      setSendProgress(null);
      onError(e instanceof Error ? e.message : "Erreur inattendue.");
    } finally {
      setSaving(false);
    }
  };

  const confirmRecipientPickerSend = async () => {
    if (!contact || !pendingSendDraft) return;
    const selectedContacts = contact.contacts
      .filter((c) => selectedRecipientIds.has(c.id))
      .map((c) => ({
        id: c.id,
        firstname: c.firstname,
        lastname: c.lastname,
        email: c.email,
        role: c.role,
        linkedinUrl: c.linkedinUrl,
        market: c.market,
      }));
    if (selectedContacts.length === 0) {
      onError("Coche au moins un contact destinataire.");
      return;
    }
    setSaving(true);
    setRecipientPickerOpen(false);
    try {
      await runSaved("pret", {
        ...pendingSendDraft,
        selectedContacts,
      });
      setPendingSendDraft(null);
    } catch (e: unknown) {
      setSendProgress(null);
      onError(e instanceof Error ? e.message : "Erreur inattendue.");
    } finally {
      setSaving(false);
    }
  };

  const resetToTodo = async () => {
    if (!contact) return;
    const contactIds = useHubspot ? contact.contacts.map((c) => c.id).filter(Boolean) : [];
    setSaving(true);
    try {
      if (contactIds.length === 0) {
        onSaved("reset");
        onSuccess("Remis à traiter");
        onClose();
        return;
      }

      const res = await fetch("/api/hubspot/casting", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contactIds,
          status: "",
          subject: "",
          body: "",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data.error === "string" ? data.error : "Action impossible."
        );
      }
      onSaved("reset");
      onSuccess("Remis à traiter");
      onClose();
    } catch (e: unknown) {
      onError(e instanceof Error ? e.message : "Erreur inattendue.");
    } finally {
      setSaving(false);
    }
  };

  const setLink = () => {
    if (!editor) return;
    const prev = editor.getAttributes("link").href as string | undefined;
    const url = window.prompt("URL du lien", prev || "https://");
    if (url === null) return;
    const trimmed = url.trim();
    if (trimmed === "") {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      return;
    }
    editor.chain().focus().extendMarkRange("link").setLink({ href: trimmed }).run();
  };

  if (!open || !contact) return null;

  // Titre : marque pitchée + agence si distincte ; sinon company (pipeline).
  const brandTitle = (() => {
    const company = contact.company || "Marque";
    if (projectDefinedPitch) return projectDefinedPitch;
    if (researchBrandName && agencyNameForPitch) {
      return `${researchBrandName} · via ${agencyNameForPitch}`;
    }
    if (researchBrandName) return researchBrandName;
    if (coveredBrandsAll.length > 1) {
      return `${company} (choisir la marque)`;
    }
    return company;
  })();

  const isInline = variant === "inline";

  return (
    <div
      className={
        isInline
          ? "relative w-full"
          : "fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-black/45 p-0 sm:p-4"
      }
      role="dialog"
      aria-modal={!isInline}
      aria-labelledby="casting-composer-title"
    >
      <div
        className={
          isInline
            ? "flex w-full flex-col overflow-hidden rounded-2xl border border-[#E8DED0] shadow-sm"
            : "flex w-full max-w-5xl flex-col overflow-hidden rounded-none sm:rounded-2xl border border-[#E8DED0] shadow-xl"
        }
        style={{
          backgroundColor: OLD_LACE,
          ...(isInline
            ? {
                height: "calc(100dvh - 5.5rem)",
                maxHeight: "calc(100dvh - 5.5rem)",
              }
            : {
                height: "min(820px, 100dvh)",
                maxHeight: "100dvh",
              }),
        }}
      >
        <div
          className={`flex shrink-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b ${isInline ? "px-4 py-2" : "px-4 sm:px-5 py-3"}`}
          style={{ borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)` }}
        >
          <div className="min-w-0">
            <h2
              id="casting-composer-title"
              className={`font-semibold ${isInline ? "text-base" : "text-lg"}`}
              style={{ fontFamily: "Spectral, serif", color: LICORICE }}
            >
              {isProjectMode
                ? `Rédiger · ${brandTitle}`
                : hasIncomingDraft
                  ? `Re-rédiger / contrôler — ${brandTitle}`
                  : `Rédiger l’email — ${brandTitle}`}
            </h2>
            {isProjectMode ? (
              <p className="m-0 text-[11px] opacity-60" style={{ color: LICORICE }}>
                {selectedTalents[0]
                  ? `${selectedTalents[0].prenom} ${selectedTalents[0].nom}`.trim()
                  : "Talent"}
                {" · "}
                {(contact?.contacts || []).some((c) =>
                  String(c.email || "").includes("@")
                )
                  ? `${(contact?.contacts || []).filter((c) => String(c.email || "").includes("@")).length} destinataire(s)`
                  : "Aucun destinataire"}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-2 transition-colors hover:bg-black/5"
            aria-label="Fermer"
          >
            <X className="h-5 w-5" style={{ color: LICORICE }} />
          </button>
        </div>

        {needsPitchBrandChoice ? (
          <div
            className="shrink-0 border-b px-4 py-2 sm:px-5"
            style={{
              borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)`,
              backgroundColor: `color-mix(in srgb, ${TEA_GREEN} 18%, white)`,
            }}
          >
            <p className="text-xs font-medium mb-1.5" style={{ color: LICORICE }}>
              {agencyNameForPitch
                ? `Agence « ${agencyNameForPitch} » — quelle marque pitches-tu ?`
                : "Plusieurs marques possibles — laquelle pitches-tu ?"}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {coveredBrandsAll.map((b) => (
                <button
                  key={b}
                  type="button"
                  onClick={() => selectPitchBrand(b)}
                  className="rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors"
                  style={{
                    borderColor: `color-mix(in srgb, ${OLD_ROSE} 45%, transparent)`,
                    backgroundColor: "white",
                    color: LICORICE,
                  }}
                >
                  {b}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
          {/* Colonne talents — largeur fixe desktop (évite le trou beige au milieu) */}
          <div
            className="flex w-full max-h-[38vh] shrink-0 flex-col overflow-hidden border-b md:max-h-none md:w-[260px] md:border-b-0 md:border-r"
            style={{
              borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)`,
            }}
          >
            <div className="px-4 py-3 shrink-0">
              <h3
                className="text-sm font-semibold mb-2"
                style={{ fontFamily: "Spectral, serif", color: LICORICE }}
              >
                {isTalentLocked
                  ? effectiveLockedTalentIds.length > 1
                    ? "Talents de la condensation"
                    : "Talent du projet"
                  : market === "BENELUX"
                    ? "Créateurs belges"
                    : market === "BOTH"
                      ? "Talents FR + BE"
                      : "Sélectionner les talents"}
              </h3>
              {!isTalentLocked && market === "BENELUX" && (
                <p className="text-[11px] mb-2 opacity-70" style={{ color: LICORICE }}>
                  Uniquement les talents dont le pays est Belgique.
                </p>
              )}
              {!isTalentLocked && market === "BOTH" && (
                <p className="text-[11px] mb-2 opacity-70" style={{ color: LICORICE }}>
                  Contact FR + BE : tu peux proposer tous tes talents (France et Belgique).
                </p>
              )}
              {talentsError && (
                <p className="text-xs text-red-600 mb-2">{talentsError}</p>
              )}
            </div>
            <div className="flex-1 overflow-y-auto px-4 pb-4 space-y-2">
              {loadingTalents && (
                <div className="flex items-center gap-2 text-sm" style={{ color: OLD_ROSE }}>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Chargement…
                </div>
              )}
              {!loadingTalents && !talentsError && displayTalents.length === 0 && (
                <p className="text-xs opacity-70" style={{ color: LICORICE }}>
                  {market === "BENELUX"
                    ? "Aucun créateur belge trouvé (pays « Belgique » sur la fiche talent)."
                    : "Aucun talent disponible."}
                </p>
              )}
              {!loadingTalents &&
                displayTalents.map((t) => {
                  const sel = selectedIds.has(t.id);
                  return (
                    <div
                      key={t.id}
                      role="button"
                      tabIndex={0}
                      aria-pressed={sel}
                      onClick={() => {
                        if (isTalentLocked) return;
                        toggleTalent(t.id);
                      }}
                      onKeyDown={(e) => {
                        if (isTalentLocked) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          toggleTalent(t.id);
                        }
                      }}
                      className={`w-full text-left rounded-xl border-2 p-2.5 transition-colors bg-white/80 ${
                        isTalentLocked ? "cursor-default" : "cursor-pointer"
                      } ${
                        sel ? "shadow-sm" : "border-transparent hover:border-black/10"
                      }`}
                      style={
                        sel
                          ? { borderColor: TEA_GREEN }
                          : { borderColor: "transparent" }
                      }
                    >
                      <div className="flex gap-2.5">
                        <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-lg bg-gray-200">
                          {t.photo ? (
                            <Image
                              src={t.photo}
                              alt=""
                              fill
                              className="object-cover"
                              sizes="48px"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center text-xs text-gray-500">
                              —
                            </div>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p
                            className="truncate text-sm font-semibold"
                            style={{ color: LICORICE }}
                          >
                            {t.prenom} {t.nom}
                          </p>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {(t.niches || []).slice(0, 2).map((n, i) => (
                              <span
                                key={n}
                                className="rounded-full px-1.5 py-0.5 text-[10px] text-white"
                                style={{ backgroundColor: nicheColor(i) }}
                              >
                                {n}
                              </span>
                            ))}
                          </div>
                          <p className="mt-1 text-xs opacity-80" style={{ color: LICORICE }}>
                            {primaryTalentStat(t)}
                          </p>
                          <div className="mt-1.5 flex flex-wrap gap-1">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openTalentDetail(t.id);
                              }}
                              onKeyDown={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white/90 px-2 py-0.5 text-[11px] hover:bg-white"
                              style={{ color: LICORICE }}
                            >
                              <Eye className="h-3.5 w-3.5" />
                              Détail
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                insertTalentLink(t);
                              }}
                              onKeyDown={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white/90 px-2 py-0.5 text-[11px] hover:bg-white"
                              style={{ color: LICORICE }}
                              title="Insérer dans le mail"
                            >
                              ↳ Insérer
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
            </div>
            {selectedTalents.length > 0 && !isTalentLocked && (
              <div className="px-4 py-3 border-t shrink-0 bg-white/50">
                <p className="text-xs font-medium mb-2" style={{ color: LICORICE }}>
                  Talents choisis
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {selectedTalents.map((t) => (
                    <span
                      key={t.id}
                      className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded-full"
                      style={{ backgroundColor: TEA_GREEN, color: LICORICE }}
                    >
                      {t.prenom} {t.nom}
                      <button
                        type="button"
                        className="rounded-full p-0.5 hover:bg-black/10"
                        onClick={() => removeTalent(t.id)}
                        aria-label={`Retirer ${t.prenom}`}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Colonne email */}
          <div
            className="flex min-h-0 flex-col overflow-hidden"
            style={{ flex: "1 1 0%", minWidth: 0 }}
          >
            <div
              className={
                isInline
                  ? "max-h-[34%] shrink-0 space-y-2 overflow-y-auto overscroll-contain border-b px-4 py-2"
                  : "min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-3"
              }
              style={
                isInline
                  ? { borderColor: `color-mix(in srgb, ${OLD_ROSE} 25%, transparent)` }
                  : undefined
              }
            >
              <div className="flex flex-wrap gap-1.5">
                {contact.contacts.length === 0 ? (
                  <p className="text-xs opacity-70" style={{ color: LICORICE }}>
                    Aucun contact avec email sur cette marque.
                  </p>
                ) : (
                  contact.contacts.map((c) => {
                    const checked = selectedRecipientIds.has(c.id);
                    const brandsLabel =
                      (c.marques || []).length > 0
                        ? `${(c.marques || []).join(", ")} (${contact.company})`
                        : contact.company;
                    return (
                      <label
                        key={c.id}
                        className={`inline-flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs px-2.5 py-1 rounded-2xl cursor-pointer select-none ${
                          checked ? "" : "opacity-50"
                        }`}
                        style={{
                          backgroundColor: checked ? TEA_GREEN : "white",
                          color: LICORICE,
                          border: checked
                            ? "1px solid transparent"
                            : `1px solid color-mix(in srgb, ${OLD_ROSE} 40%, transparent)`,
                        }}
                        title={c.email}
                      >
                        <input
                          type="checkbox"
                          className="accent-[#1A1110]"
                          checked={checked}
                          disabled={isHeadOfSalesReadOnly}
                          onChange={() => {
                            setSelectedRecipientIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(c.id)) next.delete(c.id);
                              else next.add(c.id);
                              return next;
                            });
                          }}
                        />
                        <span style={{ fontWeight: 600 }}>
                          {contactMarketFlag(c.market)
                            ? `${contactMarketFlag(c.market)} `
                            : ""}
                          {`${c.firstname} ${c.lastname}`.trim() || "—"}
                        </span>
                        {c.role ? (
                          <span className="opacity-80 rounded-full bg-black/5 px-1.5 py-0.5">
                            {c.role}
                          </span>
                        ) : null}
                        <span className="opacity-80 truncate max-w-[12rem]">{c.email || ""}</span>
                        {c.linkedinUrl ? (
                          <a
                            href={c.linkedinUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-0.5 underline opacity-90"
                            title="Voir LinkedIn"
                          >
                            <Linkedin className="w-3.5 h-3.5" />
                            LinkedIn
                          </a>
                        ) : null}
                        <span className="opacity-90 truncate max-w-[10rem]">— {brandsLabel}</span>
                      </label>
                    );
                  })
                )}
              </div>

              {contact.missionBrief && (
                <section className="rounded-lg border border-amber-200 bg-amber-50 text-xs overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setBriefOpen((v) => !v)}
                    className="w-full flex items-center justify-between gap-2 px-3 py-1.5 text-left font-semibold text-amber-900 hover:bg-amber-100/60"
                  >
                    <span className="truncate">
                      {isCondensation
                        ? `Condensation — ${orderedCondensationBriefs.length} projets → ${contact.missionBrief.targetBrand}`
                        : `Brief — ${contact.missionBrief.creatorName} → ${contact.missionBrief.targetBrand}`}
                    </span>
                    <span className="shrink-0 text-[10px] font-medium uppercase tracking-wide text-amber-700">
                      {briefOpen ? "Masquer" : "Voir"}
                    </span>
                  </button>
                  {briefOpen && (
                    <div className="max-h-40 space-y-1.5 overflow-y-auto border-t border-amber-200/80 px-3 pb-2 pt-1">
                      <p className="text-amber-800">
                        <strong>Statut :</strong>{" "}
                        {missionStatus
                          ? missionStatusLabel(missionStatus)
                          : missionStatusLabel(contact.missionBrief.status)}
                        {isCondensation ? (
                          <span className="text-amber-700"> · 1 mail pour le groupe</span>
                        ) : null}
                      </p>
                      {isCondensation ? (
                        <div className="space-y-2">
                          {orderedCondensationBriefs.map((b, idx) => {
                            const title =
                              (b.projectTitle || "").trim() || `Projet ${idx + 1}`;
                            const talent = (b.creatorName || "").trim() || "Talent";
                            const reason = (b.strategyReason || "").trim();
                            const objective = (b.objective || "").trim();
                            const description = (b.projectDescription || "").trim();
                            return (
                              <div
                                key={b.missionId || `brief-${idx}`}
                                className="rounded-lg border border-amber-200 bg-white p-2.5 space-y-1"
                              >
                                <p className="text-[10px] font-semibold uppercase tracking-wide text-amber-600">
                                  Projet {idx + 1} · talent_{idx + 1}
                                </p>
                                <p className="font-semibold text-amber-950">{talent}</p>
                                <p className="text-amber-900 leading-snug">{title}</p>
                                {description ? (
                                  <p className="text-amber-800/90 leading-snug line-clamp-3">
                                    {description}
                                  </p>
                                ) : null}
                                {reason ? (
                                  <p className="text-amber-900 leading-snug">
                                    <strong>Raison :</strong> {reason}
                                  </p>
                                ) : null}
                                {objective ? (
                                  <p className="text-amber-800">
                                    <strong>Objectif :</strong> {objective}
                                  </p>
                                ) : null}
                                {b.deliverables ? (
                                  <p className="text-amber-800">
                                    <strong>Livrables :</strong> {b.deliverables}
                                  </p>
                                ) : null}
                                {b.recommendedAngle ? (
                                  <p className="text-amber-800">
                                    <strong>Angle :</strong> {b.recommendedAngle}
                                  </p>
                                ) : null}
                                {b.dos ? (
                                  <p className="text-amber-800">
                                    <strong>Do :</strong> {b.dos}
                                  </p>
                                ) : null}
                                {b.donts ? (
                                  <p className="text-amber-800">
                                    <strong>Don&apos;t :</strong> {b.donts}
                                  </p>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <>
                          {contact.missionBrief.projectTitle ? (
                            <p className="font-semibold text-amber-950">
                              {contact.missionBrief.projectTitle}
                            </p>
                          ) : null}
                          {contact.missionBrief.projectDescription ? (
                            <p className="text-amber-800 leading-snug line-clamp-3">
                              {contact.missionBrief.projectDescription}
                            </p>
                          ) : null}
                          <p className="text-amber-900">
                            {contact.missionBrief.strategyReason}
                          </p>
                          {contact.missionBrief.recommendedAngle && (
                            <p className="text-amber-800">
                              <strong>Angle :</strong>{" "}
                              {contact.missionBrief.recommendedAngle}
                            </p>
                          )}
                          {(contact.missionBrief.objective ||
                            contact.missionBrief.priority) && (
                            <p className="text-amber-800">
                              <strong>Objectif :</strong>{" "}
                              {contact.missionBrief.objective || "—"} ·{" "}
                              <strong>Priorité :</strong>{" "}
                              {contact.missionBrief.priority}
                            </p>
                          )}
                          {contact.missionBrief.dos && (
                            <p className="text-amber-800">
                              <strong>Do :</strong> {contact.missionBrief.dos}
                            </p>
                          )}
                          {contact.missionBrief.donts && (
                            <p className="text-amber-800">
                              <strong>Don&apos;t :</strong>{" "}
                              {contact.missionBrief.donts}
                            </p>
                          )}
                        </>
                      )}
                      {contact.missionBrief.clientLanguage && (
                        <p className="text-amber-800">
                          <strong>Langue :</strong>{" "}
                          {contact.missionBrief.clientLanguage === "FR"
                            ? "Français"
                            : "Anglais"}
                        </p>
                      )}
                      {Array.isArray(contact.missionBrief.clientContacts) &&
                        contact.missionBrief.clientContacts.length > 0 && (
                          <div className="space-y-0.5">
                            <p className="text-amber-800 font-semibold">
                              Contacts client
                            </p>
                            {contact.missionBrief.clientContacts.map((c, idx) => (
                              <p
                                key={`${c.email || "contact"}-${idx}`}
                                className="text-xs text-amber-900"
                              >
                                {`${c.firstname || ""} ${c.lastname || ""}`.trim() ||
                                  "Contact"}{" "}
                                - {c.email || "email non renseigné"}
                                {c.role ? ` (${c.role})` : ""}
                              </p>
                            ))}
                          </div>
                        )}
                      {missionStatus !== "SENT" && (
                        <div className="pt-1">
                          <button
                            type="button"
                            onClick={markMissionAsSent}
                            disabled={markingSent}
                            className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-xs text-emerald-700 disabled:opacity-60"
                          >
                            {markingSent
                              ? "Mise à jour..."
                              : "Marquer mission envoyée"}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </section>
              )}
            </div>

            <div
              className={`min-h-0 flex-1 px-4 py-2 ${
                isInline ? "overflow-hidden" : "overflow-y-auto"
              }`}
            >
              {isHeadOfSalesReadOnly ? (
                <section
                  className="h-full space-y-3 overflow-y-auto rounded-xl border bg-white p-4"
                  style={{ borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)` }}
                >
                  <p className="text-xs uppercase tracking-wide" style={{ color: OLD_ROSE }}>
                    Lecture seule - mail rédigé
                  </p>
                  <div>
                    <p className="text-[11px] uppercase opacity-70" style={{ color: LICORICE }}>
                      Objet
                    </p>
                    <p className="text-sm font-semibold" style={{ color: LICORICE }}>
                      {subject || "—"}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] uppercase opacity-70" style={{ color: LICORICE }}>
                      Corps
                    </p>
                    <div
                      className="prose prose-sm max-w-none border-t pt-3 text-sm"
                      style={{ color: LICORICE }}
                      dangerouslySetInnerHTML={{
                        __html:
                          normalizeEditorHtmlForEmail(editor?.getHTML() || "") || "—",
                      }}
                    />
                  </div>
                </section>
              ) : (
                <div className={isInline ? "flex h-full min-h-0 flex-col gap-2" : "space-y-2"}>
                  {showPrepBrief && draftPrepBrief ? (
                    <section
                      className="shrink-0 rounded-xl border bg-white p-3"
                      style={{
                        borderColor: draftPrepBrief.needsNegotiationReview
                          ? "rgba(180,83,9,0.45)"
                          : `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)`,
                      }}
                    >
                      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                        <p
                          className="text-[11px] font-semibold uppercase tracking-wide"
                          style={{ color: OLD_ROSE }}
                        >
                          {isProjectMode
                            ? "Contrôle commercial"
                            : "Synthèse avant rédaction"}
                        </p>
                        {prepBriefConfirmed ? (
                          <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                            Validée
                          </span>
                        ) : (
                          <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                            À valider
                          </span>
                        )}
                      </div>
                      {isProjectMode ? (
                        <p
                          className="m-0 text-[12px] leading-snug"
                          style={{ color: LICORICE }}
                        >
                          {draftPrepBrief.needsNegotiationReview
                            ? "Négociation / réponse en cours — revue obligatoire avant rédaction."
                            : "Valide le contrôle pour autoriser la rédaction (détail dans Commercial Intelligence)."}
                        </p>
                      ) : (
                        <pre
                          className="max-h-40 overflow-y-auto whitespace-pre-wrap font-sans text-[11px] leading-relaxed"
                          style={{ color: LICORICE }}
                        >
                          {draftPrepBrief.summaryText}
                        </pre>
                      )}
                      {draftPrepBrief.needsNegotiationReview && !isProjectMode ? (
                        <p className="mt-2 text-[11px] font-medium text-amber-800">
                          Négociation / réponse en cours — pas de prospection auto. Lis
                          l’historique, puis valide pour autoriser la rédaction manuelle.
                        </p>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => setPrepBriefConfirmed(true)}
                        disabled={prepBriefConfirmed}
                        className="mt-2 rounded-lg px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
                        style={{
                          backgroundColor: draftPrepBrief.needsNegotiationReview
                            ? "#b45309"
                            : LICORICE,
                        }}
                      >
                        {prepBriefConfirmed
                          ? "Contrôle validé — tu peux rédiger"
                          : draftPrepBrief.needsNegotiationReview
                            ? "Revue faite — autoriser la rédaction"
                            : "Valider le contrôle"}
                      </button>
                    </section>
                  ) : null}
                  <div className={isInline ? "min-h-0 flex-1" : undefined}>
                    {hasIncomingDraft &&
                    !salesWritingMeta &&
                    /\{\{\s*contact\./i.test(subject) ? (
                      <div className="mb-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-950">
                        Brouillon legacy (Grok / tokens) — ce n’est pas le Sales
                        Writing Agent. Ferme et clique{" "}
                        <strong>Rédiger</strong> (ADMIN) ou{" "}
                        <strong>Wizard casting</strong> pour générer avec{" "}
                        <code>sales-writing-v1.1.2-frozen</code>, ou régénère
                        ici (ADMIN).
                      </div>
                    ) : null}
                    {recipientDrafts.length > 0 ? (
                      <div className="mb-2 space-y-1.5">
                        <div className="flex flex-wrap gap-1.5">
                          {recipientDrafts.map((d) => {
                            const active = d.email === activeRecipientEmail;
                            const label =
                              String(d.name || "").trim() ||
                              d.email.split("@")[0] ||
                              d.email;
                            const blocked =
                              d.decision === "NEEDS_REWRITE" ||
                              d.decision === "BLOCKED" ||
                              d.qc?.passed === false ||
                              d.needsManualReview;
                            return (
                              <button
                                key={d.email}
                                type="button"
                                onClick={() => {
                                  // Persiste l’édition courante avant de changer d’onglet.
                                  if (activeRecipientEmail && editor) {
                                    const curEmail = activeRecipientEmail;
                                    const curSubject = subject;
                                    const curBody = editor.getHTML();
                                    setRecipientDrafts((prev) =>
                                      prev.map((x) =>
                                        x.email === curEmail
                                          ? {
                                              ...x,
                                              subject: curSubject,
                                              bodyHtml: curBody,
                                            }
                                          : x
                                      )
                                    );
                                  }
                                  setActiveRecipientEmail(d.email);
                                  setSubject(d.subject);
                                  const html =
                                    normalizeEditorHtmlForEmail(d.bodyHtml) ||
                                    d.bodyHtml;
                                  editor?.commands.setContent(html);
                                  setEditorEmpty(!editor?.getText().trim());
                                  setBodyTick((n) => n + 1);
                                  if (salesWritingMeta) {
                                    setSalesWritingMeta({
                                      ...salesWritingMeta,
                                      decision:
                                        d.decision || salesWritingMeta.decision,
                                      commercialOpportunityChosen:
                                        d.commercialOpportunityChosen ||
                                        salesWritingMeta.commercialOpportunityChosen,
                                      commercialOpportunityReason:
                                        d.commercialOpportunityReason ||
                                        salesWritingMeta.commercialOpportunityReason,
                                      commercialOpportunityFacts:
                                        d.commercialOpportunityFacts ||
                                        salesWritingMeta.commercialOpportunityFacts,
                                      writingQc:
                                        d.qc || salesWritingMeta.writingQc,
                                      needsManualReview:
                                        d.needsManualReview ??
                                        salesWritingMeta.needsManualReview,
                                    });
                                  }
                                }}
                                className="rounded-lg border px-2.5 py-1 text-[11px] font-semibold"
                                style={{
                                  borderColor: active ? OLD_ROSE : "#E5E7EB",
                                  background: active
                                    ? "color-mix(in srgb, #C08B8B 18%, white)"
                                    : "white",
                                  color: LICORICE,
                                }}
                                title={`${d.email}${blocked ? " · validation requise" : ""}`}
                              >
                                {label}
                                {blocked ? " · ⚠" : ""}
                              </button>
                            );
                          })}
                        </div>
                        {activeRecipientEmail ? (
                          <p className="m-0 text-[11px] opacity-70" style={{ color: LICORICE }}>
                            {activeRecipientEmail}
                            {(() => {
                              const d = recipientDrafts.find(
                                (x) => x.email === activeRecipientEmail
                              );
                              if (!d) return null;
                              const parts = [
                                d.decision || null,
                                d.qc?.passed === false
                                  ? `QC: ${(d.qc.blocking || []).join(", ") || "KO"}`
                                  : null,
                                d.commercialOpportunityChosen
                                  ? `Opp.: ${d.commercialOpportunityChosen.slice(0, 80)}`
                                  : null,
                              ].filter(Boolean);
                              return parts.length
                                ? ` · ${parts.join(" · ")}`
                                : "";
                            })()}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                    {salesWritingMeta ? (
                      <div className="mb-2">
                        <SalesWritingTechPanel
                          meta={salesWritingMeta}
                          accent={OLD_ROSE}
                        />
                      </div>
                    ) : null}
                    <EmailComposer
                      subject={subject}
                      onSubjectChange={setSubject}
                      language={emailLanguage}
                      onLanguageChange={setEmailLanguage}
                      brandName={brandTitle}
                      brandResearch={brandResearch}
                      availabilityFocus={availabilityFocus}
                      onBrandResearch={runBrandResearch}
                      isResearching={isResearching}
                      enableTalentResearch={effectiveTalentResearch}
                      projectResearchMode={isProjectMode}
                      onTalentResearch={runTalentResearch}
                      isResearchingTalent={isResearchingTalent}
                      talentResearch={talentResearch}
                      enableLeynaExchange={
                        !joeyCold &&
                        (Boolean(contact?.missionBrief) ||
                          effectiveTalentResearch)
                      }
                      onLeynaExchangeResearch={() => void fetchLeynaExchange()}
                      isResearchingLeynaExchange={leynaExchangeLoading}
                      leynaExchange={leynaExchange}
                      leynaExchangeChecked={leynaExchangeChecked}
                      commercialIntel={
                        (commercialIntel as import("@/components/outreach/CommercialIntelPanel").CommercialIntelSnap) ||
                        null
                      }
                      commercialIntelLive={commercialIntelLive}
                      commercialIntelAvailable={
                        commercialIntelAvailable === null
                          ? Boolean(contact?.missionBrief?.id)
                          : commercialIntelAvailable
                      }
                      commercialIntelSourceLabel={commercialIntelSourceLabel}
                      talentsSelected={selectedTalents}
                      isGenerating={isGenerating}
                      onGenerate={runGenerateEmail}
                      onGenerateChatVps={
                        // Outreach clients / pipeline talent research — pas projets.
                        effectiveTalentResearch && !isProjectMode
                          ? () => void runChatVpsFil()
                          : undefined
                      }
                      isGeneratingChatVps={chatVpsFilBusy}
                      chatVpsStatus={chatVpsFilStatus}
                      chatVpsRecap={chatVpsRecap}
                      editor={editor}
                      fillHeight={isInline}
                      showPipelineVariables={Boolean(contact?.missionBrief)}
                      showMarquesVariable={Boolean(
                        contact?.contacts?.some((c) => (c.marques || []).length > 0)
                      )}
                      researchTargetLabel={
                        coveredBrandsAll.length > 0 ? researchBrandName : null
                      }
                      hasRecipients={(contact?.contacts || []).some((c) =>
                        String(c.email || "").includes("@")
                      )}
                      recipients={(contact?.contacts || [])
                        .filter((c) => String(c.email || "").includes("@"))
                        .map((c) => ({
                          name: `${c.firstname || ""} ${c.lastname || ""}`.trim(),
                          email: String(c.email || "").trim(),
                          role: (c as { role?: string }).role || null,
                        }))}
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="shrink-0">
            {allowSchedule && !isHeadOfSalesReadOnly && (
              <div
                className="px-5 py-3 border-t shrink-0 bg-white/70"
                style={{ borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)` }}
              >
                <p className="text-xs font-medium mb-2" style={{ color: LICORICE }}>
                  Quand envoyer ?
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setSendMode("now")}
                    className="text-left rounded-xl border-2 px-3 py-2"
                    style={{
                      borderColor: sendMode === "now" ? TEA_GREEN : `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)`,
                      backgroundColor: sendMode === "now" ? `color-mix(in srgb, ${TEA_GREEN} 25%, white)` : "transparent",
                    }}
                  >
                    <span className="block text-sm font-semibold" style={{ color: LICORICE }}>
                      Maintenant
                    </span>
                    <span className="block text-[11px] opacity-70" style={{ color: LICORICE }}>
                      Les mails partent tout de suite.
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSendMode("at");
                      if (!scheduledAt) {
                        const d = new Date(Date.now() + 60 * 60 * 1000);
                        d.setMinutes(0, 0, 0);
                        if (d.getTime() < Date.now() + 15 * 60 * 1000) {
                          d.setHours(d.getHours() + 1);
                        }
                        setScheduledAt(toParisDatetimeLocal(d));
                      }
                    }}
                    className="text-left rounded-xl border-2 px-3 py-2"
                    style={{
                      borderColor: sendMode === "at" ? TEA_GREEN : `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)`,
                      backgroundColor: sendMode === "at" ? `color-mix(in srgb, ${TEA_GREEN} 25%, white)` : "transparent",
                    }}
                  >
                    <span className="block text-sm font-semibold" style={{ color: LICORICE }}>
                      À une heure précise
                    </span>
                    <span className="block text-[11px] opacity-70" style={{ color: LICORICE }}>
                      Tu choisis la date et l'heure (heure FR).
                    </span>
                  </button>
                </div>
                {sendMode === "at" && (
                  <div className="mt-2">
                    <label className="block text-[11px] font-medium mb-1" style={{ color: LICORICE }}>
                      Date et heure d'envoi (heure française)
                    </label>
                    <input
                      type="datetime-local"
                      value={scheduledAt}
                      onChange={(e) => setScheduledAt(e.target.value)}
                      className="w-full rounded-xl border px-3 py-2 text-sm"
                      style={{ borderColor: `color-mix(in srgb, ${OLD_ROSE} 45%, transparent)`, color: LICORICE }}
                    />
                    {formatParisDatetimeLocalLabel(scheduledAt) && (
                      <p
                        className="mt-2 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold"
                        style={{ backgroundColor: "#EAF7D6", color: "#3F6212" }}
                      >
                        Part le {formatParisDatetimeLocalLabel(scheduledAt)} (heure FR)
                      </p>
                    )}
                    <p className="text-[11px] opacity-70 mt-1" style={{ color: LICORICE }}>
                      Les mails sont légèrement étalés (~1/min) à partir de cette heure.
                    </p>
                  </div>
                )}
              </div>
            )}

            {(sendProgress || saving) && (
              <div
                className="px-5 pt-3 pb-1 border-t shrink-0"
                style={{ borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)` }}
              >
                <div className="flex items-center justify-between gap-3 mb-1.5">
                  <p className="text-xs font-medium truncate" style={{ color: LICORICE }}>
                    {sendProgress?.label || "Traitement en cours…"}
                  </p>
                  <span className="text-[11px] tabular-nums shrink-0" style={{ color: OLD_ROSE }}>
                    {Math.round(sendProgress?.percent ?? 0)}%
                  </span>
                </div>
                <div
                  className="h-2 w-full overflow-hidden rounded-full"
                  style={{ backgroundColor: `color-mix(in srgb, ${OLD_ROSE} 18%, white)` }}
                >
                  <div
                    className="h-full rounded-full transition-[width] duration-500 ease-out"
                    style={{
                      width: `${Math.min(100, Math.max(0, sendProgress?.percent ?? 12))}%`,
                      backgroundColor: TEA_GREEN,
                    }}
                  />
                </div>
              </div>
            )}

            <div
              className="flex flex-wrap items-center justify-end gap-2 px-5 py-3 border-t shrink-0 bg-white/95"
              style={{ borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)` }}
            >
              {!isHeadOfSalesReadOnly && brandColumn === "ready" && (
                <button
                  type="button"
                  onClick={resetToTodo}
                  disabled={saving}
                  className="px-4 py-2 text-sm rounded-xl border transition-colors hover:bg-red-50 disabled:opacity-50"
                  style={{ borderColor: "#FCA5A5", color: "#991B1B" }}
                  title="Vide le statut et l’email sur tous les contacts"
                >
                  ↩️ Remettre à traiter
                </button>
              )}
              {contact.missionBrief?.id && (
                <button
                  type="button"
                  onClick={() => void openSendPreview()}
                  disabled={saving}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm rounded-xl border-2 transition-colors hover:shadow-sm disabled:opacity-50"
                  style={{ borderColor: LICORICE, backgroundColor: "white", color: LICORICE }}
                  title="Affiche le mail exactement comme il partira pour chaque contact (variables remplacées, traduction auto, mise en forme Gmail)"
                >
                  <Eye className="w-4 h-4" />
                  Aperçu envoi exact
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                disabled={saving}
                className="px-4 py-2 text-sm rounded-xl hover:bg-black/5 transition-colors"
                style={{ color: LICORICE }}
              >
                Annuler
              </button>
              {!isHeadOfSalesReadOnly && (
                <>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => submit("en_cours")}
                    className="px-4 py-2 text-sm rounded-xl border-2 transition-colors"
                    style={{ borderColor: OLD_ROSE, color: LICORICE }}
                  >
                    Enregistrer brouillon
                  </button>
                  <button
                    type="button"
                    disabled={
                      saving ||
                      (isProjectMode &&
                        !(contact?.contacts || []).some((c) =>
                          String(c.email || "").includes("@")
                        )) ||
                      !subject.trim() ||
                      !(editor?.getText() || "").trim()
                    }
                    onClick={() => submit("pret")}
                    className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-xl transition-opacity disabled:opacity-60"
                    style={{ backgroundColor: TEA_GREEN, color: LICORICE }}
                    title={
                      isProjectMode &&
                      !(contact?.contacts || []).some((c) =>
                        String(c.email || "").includes("@")
                      )
                        ? "Ajoute un destinataire avec email avant de marquer prêt"
                        : !subject.trim() || !(editor?.getText() || "").trim()
                          ? "Objet et corps requis"
                          : undefined
                    }
                  >
                    {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                    {allowSchedule && sendMode === "at"
                      ? "Programmer l'envoi"
                      : isProjectMode &&
                          !(contact?.contacts || []).some((c) =>
                            String(c.email || "").includes("@")
                          )
                        ? "Destinataire manquant"
                        : readyLabel}
                  </button>
                </>
              )}
            </div>
            </div>
          </div>
        </div>

        {sendPreviewOpen && (
          <div
            className="fixed inset-0 z-[220] bg-black/50 flex items-center justify-center p-4"
            onClick={closeSendPreview}
            role="dialog"
            aria-modal="true"
            aria-label="Aperçu exact de l'envoi"
          >
            <div
              className="w-full max-w-3xl max-h-[calc(100dvh-4rem)] overflow-hidden flex flex-col rounded-2xl shadow-xl border border-[#E8DED0] bg-white"
              onClick={(e) => e.stopPropagation()}
              style={{ fontFamily: "Switzer, system-ui, sans-serif" }}
            >
              <div
                className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between px-4 sm:px-5 py-3 border-b shrink-0"
                style={{ borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)`, backgroundColor: OLD_LACE }}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Eye className="w-4 h-4 shrink-0" style={{ color: LICORICE }} />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate" style={{ color: LICORICE, fontFamily: "Spectral, serif" }}>
                      Aperçu exact de l'envoi — {sendPreview?.targetBrand || brandTitle}
                    </p>
                    <p className="text-[11px] opacity-70 truncate" style={{ color: LICORICE }}>
                      Le mail est affiché tel qu'il partira réellement : variables remplacées, liens talents, traduction auto selon la fiche client.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={closeSendPreview}
                  className="p-2 rounded-lg hover:bg-black/5 transition-colors shrink-0"
                  aria-label="Fermer l'aperçu"
                  style={{ color: LICORICE }}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-3">
                {sendPreviewLoading && (
                  <div className="flex items-center gap-2 text-sm py-8 justify-center" style={{ color: OLD_ROSE }}>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Préparation de l'aperçu (traduction auto si besoin)…
                  </div>
                )}

                {sendPreviewError && (
                  <p className="text-sm rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-red-700">
                    {sendPreviewError}
                  </p>
                )}

                {!sendPreviewLoading && !sendPreviewError && sendPreview && (
                  <>
                    {sendPreview.warnings.map((w, i) => (
                      <p
                        key={`warn-${i}`}
                        className="text-xs rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800"
                      >
                        ⚠️ {w}
                      </p>
                    ))}

                    {sendPreview.recipients.length === 0 && (
                      <p className="text-sm rounded-xl border border-gray-200 bg-gray-50 px-3 py-3 text-gray-600">
                        Aucun contact client enregistré sur cette carte. Ajoute les contacts
                        (« Ajouter contact client » sur la carte pipeline) pour voir l'aperçu
                        exact par destinataire.
                      </p>
                    )}

                    {sendPreview.recipients.map((r) => (
                      <div
                        key={r.email}
                        className={`rounded-xl border overflow-hidden ${r.willSend || r.isSample ? "" : "opacity-70"}`}
                        style={{ borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)` }}
                      >
                        <div
                          className="px-4 py-2.5 border-b space-y-0.5"
                          style={{ borderColor: `color-mix(in srgb, ${OLD_ROSE} 25%, transparent)`, backgroundColor: OLD_LACE }}
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className="text-[10px] px-1.5 py-0.5 rounded-full font-semibold"
                              style={
                                r.isSample
                                  ? { backgroundColor: "#E0E7FF", color: "#3730A3" }
                                  : r.willSend
                                  ? { backgroundColor: TEA_GREEN, color: LICORICE }
                                  : { backgroundColor: "#FEE2E2", color: "#991B1B" }
                              }
                            >
                              {r.isSample
                                ? "Exemple — contacts non ajoutés"
                                : r.willSend
                                ? "Sera envoyé"
                                : "Ne partira pas"}
                            </span>
                            <span
                              className="text-[10px] px-1.5 py-0.5 rounded-full bg-white border"
                              style={{ color: LICORICE, borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)` }}
                            >
                              {r.language === "en" ? "🇬🇧 Anglais" : "🇫🇷 Français"}
                              {r.translated ? " · traduit auto" : ""}
                            </span>
                          </div>
                          {r.skipReason && (
                            <p className={`text-[11px] ${r.isSample ? "text-indigo-700" : "text-red-700"}`}>
                              {r.skipReason}
                            </p>
                          )}
                          <p className="text-xs" style={{ color: LICORICE }}>
                            <span className="opacity-60">De :</span>{" "}
                            <span className="font-medium">
                              {ownerFirstnameFromEmail(
                                sendPreview.fromEmail || fromEmail
                              )}{" "}
                              &lt;{sendPreview.fromEmail}&gt;
                            </span>
                          </p>
                          <p className="text-xs" style={{ color: LICORICE }}>
                            <span className="opacity-60">À :</span>{" "}
                            <span className="font-medium">
                              {`${r.firstname} ${r.lastname}`.trim() || "—"} &lt;{r.email}&gt;
                            </span>
                          </p>
                          <p className="text-xs" style={{ color: LICORICE }}>
                            <span className="opacity-60">Objet :</span>{" "}
                            <span className="font-semibold">{r.subject || "—"}</span>
                          </p>
                        </div>
                        <div
                          className="px-4 py-3 text-sm bg-white"
                          style={{ color: LICORICE, fontFamily: "Arial, Helvetica, sans-serif" }}
                          dangerouslySetInnerHTML={{ __html: r.bodyHtml || "—" }}
                        />
                      </div>
                    ))}

                    <p className="text-[11px] opacity-60 px-1" style={{ color: LICORICE }}>
                      Note : le tracking (pixel / liens) est désactivé pour limiter les spams —
                      les liens partent en dur, sans pixel d&apos;ouverture.
                    </p>
                  </>
                )}
              </div>

              <div
                className="flex items-center justify-end px-5 py-3 border-t shrink-0 bg-white"
                style={{ borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)` }}
              >
                <button
                  type="button"
                  onClick={closeSendPreview}
                  className="px-4 py-2 text-sm rounded-xl border-2"
                  style={{ borderColor: OLD_ROSE, color: LICORICE }}
                >
                  Fermer
                </button>
              </div>
            </div>
          </div>
        )}
        {talentDetailOpen && (
          <div
            className="fixed inset-0 z-[200] bg-black/40 flex items-center justify-center p-4"
            onClick={closeTalentDetail}
            role="dialog"
            aria-modal="true"
            aria-label="Fiche talent"
          >
            <div
              className="w-full max-w-md overflow-hidden rounded-2xl shadow-xl border border-[#E8DED0] bg-white"
              onClick={(e) => e.stopPropagation()}
              style={{ fontFamily: "Switzer, system-ui, sans-serif" }}
            >
              <div
                className="flex items-center justify-between px-4 py-3 border-b shrink-0"
                style={{
                  borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)`,
                }}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Eye className="w-4 h-4" style={{ color: LICORICE }} />
                  <p className="text-sm font-semibold truncate" style={{ color: LICORICE }}>
                    Fiche talent
                  </p>
                </div>
                <button
                  type="button"
                  onClick={closeTalentDetail}
                  className="p-2 rounded-lg hover:bg-black/5 transition-colors"
                  aria-label="Fermer la fiche talent"
                  style={{ color: LICORICE }}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-4">
                {talentDetailLoading && (
                  <div className="flex items-center gap-2 text-sm" style={{ color: OLD_ROSE }}>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Chargement…
                  </div>
                )}

                {talentDetailError && (
                  <p className="text-sm" style={{ color: OLD_ROSE }}>
                    {talentDetailError}
                  </p>
                )}

                {!talentDetailLoading && !talentDetailError && talentDetail && (
                  <div className="space-y-3">
                    {/* Header simple */}
                    <div className="flex items-start gap-3">
                      <div className="relative w-14 h-14 rounded-lg overflow-hidden bg-gray-200 shrink-0">
                        {talentDetail.photo ? (
                          <Image
                            src={talentDetail.photo}
                            alt=""
                            fill
                            className="object-cover"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-xs text-gray-500">
                            —
                          </div>
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <p
                          className="font-semibold truncate"
                          style={{ color: LICORICE }}
                        >
                          {talentDetail.prenom} {talentDetail.nom}
                        </p>

                        <div className="flex flex-wrap gap-1 mt-1">
                          {(talentDetail.niches || []).slice(0, 6).map((n, i) => (
                            <span
                              key={`${n}-${i}`}
                              className="text-[10px] px-1.5 py-0.5 rounded-full text-white"
                              style={{ backgroundColor: nicheColor(i) }}
                            >
                              {n}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Présentation + bio */}
                    {(talentDetail.presentation || talentDetail.bio) && (
                      <div className="space-y-2">
                        {talentDetail.presentation && (
                          <p
                            className="text-sm leading-relaxed"
                            style={{ color: LICORICE }}
                          >
                            {talentDetail.presentation.length > 320
                              ? `${talentDetail.presentation.slice(0, 320)}…`
                              : talentDetail.presentation}
                          </p>
                        )}
                        {talentDetail.bio && (
                          <p
                            className="text-sm leading-relaxed opacity-90"
                            style={{ color: LICORICE }}
                          >
                            {talentDetail.bio.length > 220
                              ? `${talentDetail.bio.slice(0, 220)}…`
                              : talentDetail.bio}
                          </p>
                        )}
                      </div>
                    )}

                    {/* Réseaux + stats essentielles (IG/TikTok + vues/clics stories) */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div className="rounded-xl border p-3" style={{ borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)` }}>
                        <p className="text-xs opacity-75" style={{ color: OLD_ROSE }}>
                          IG (audience)
                        </p>
                        <p className="text-sm font-medium" style={{ color: LICORICE }}>
                          {typeof (talentDetail.stats as any)?.igFollowers === "number"
                            ? `${new Intl.NumberFormat("fr-FR").format((talentDetail.stats as any).igFollowers)} abonnés`
                            : "—"}
                        </p>
                        {typeof (talentDetail.stats as any)?.igEngagement === "number" && (
                          <p className="text-xs mt-1 opacity-80" style={{ color: LICORICE }}>
                            Engagement {((talentDetail.stats as any).igEngagement as number).toFixed(1)}%
                          </p>
                        )}
                        {typeof (talentDetail.stats as any)?.storyViews30d === "number" && (
                          <p className="text-xs mt-2 opacity-80" style={{ color: LICORICE }}>
                            Stories vues 30j : {new Intl.NumberFormat("fr-FR").format((talentDetail.stats as any).storyViews30d)}
                          </p>
                        )}
                        {typeof (talentDetail.stats as any)?.storyViews7d === "number" && (
                          <p className="text-xs mt-1 opacity-80" style={{ color: LICORICE }}>
                            Stories vues 7j : {new Intl.NumberFormat("fr-FR").format((talentDetail.stats as any).storyViews7d)}
                          </p>
                        )}
                        {typeof (talentDetail.stats as any)?.storyLinkClicks30d === "number" && (
                          <p className="text-xs mt-1 opacity-80" style={{ color: LICORICE }}>
                            Clics liens 30j : {new Intl.NumberFormat("fr-FR").format((talentDetail.stats as any).storyLinkClicks30d)}
                          </p>
                        )}
                      </div>

                      <div className="rounded-xl border p-3" style={{ borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)` }}>
                        <p className="text-xs opacity-75" style={{ color: OLD_ROSE }}>
                          TikTok (audience)
                        </p>
                        <p className="text-sm font-medium" style={{ color: LICORICE }}>
                          {typeof (talentDetail.stats as any)?.ttFollowers === "number"
                            ? `${new Intl.NumberFormat("fr-FR").format((talentDetail.stats as any).ttFollowers)} abonnés`
                            : "—"}
                        </p>
                        {typeof (talentDetail.stats as any)?.ttEngagement === "number" && (
                          <p className="text-xs mt-1 opacity-80" style={{ color: LICORICE }}>
                            Engagement {((talentDetail.stats as any).ttEngagement as number).toFixed(1)}%
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Contact + localisation */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div className="rounded-xl border p-3" style={{ borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)` }}>
                        <p className="text-xs opacity-75" style={{ color: OLD_ROSE }}>Email</p>
                        <p className="text-sm font-medium" style={{ color: LICORICE }}>
                          {talentDetail.email ? talentDetail.email : "—"}
                        </p>
                      </div>
                      <div className="rounded-xl border p-3" style={{ borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)` }}>
                        <p className="text-xs opacity-75" style={{ color: OLD_ROSE }}>Téléphone</p>
                        <p className="text-sm font-medium" style={{ color: LICORICE }}>
                          {talentDetail.telephone ? talentDetail.telephone : "—"}
                        </p>
                      </div>
                      <div className="rounded-xl border p-3" style={{ borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)` }}>
                        <p className="text-xs opacity-75" style={{ color: OLD_ROSE }}>Ville</p>
                        <p className="text-sm font-medium" style={{ color: LICORICE }}>
                          {talentDetail.ville ? talentDetail.ville : "—"}
                        </p>
                      </div>
                      <div className="rounded-xl border p-3" style={{ borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)` }}>
                        <p className="text-xs opacity-75" style={{ color: OLD_ROSE }}>Pays</p>
                        <p className="text-sm font-medium" style={{ color: LICORICE }}>
                          {talentDetail.pays ? talentDetail.pays : "—"}
                        </p>
                      </div>
                    </div>

                    {/* Tarifs (lisibles) */}
                    <div className="rounded-xl border p-3" style={{ borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)` }}>
                      <p className="text-sm font-semibold" style={{ color: LICORICE }}>
                        Tarifs (aperçu)
                      </p>
                      <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div>
                          <p className="text-[11px] opacity-75" style={{ color: OLD_ROSE }}>Story</p>
                          <p className="text-sm font-medium" style={{ color: LICORICE }}>
                            {((talentDetail.tarifs as any)?.tarifStory ?? null) ? `${String((talentDetail.tarifs as any).tarifStory)}€` : "—"}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] opacity-75" style={{ color: OLD_ROSE }}>Post</p>
                          <p className="text-sm font-medium" style={{ color: LICORICE }}>
                            {((talentDetail.tarifs as any)?.tarifPost ?? null) ? `${String((talentDetail.tarifs as any).tarifPost)}€` : "—"}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] opacity-75" style={{ color: OLD_ROSE }}>Reel</p>
                          <p className="text-sm font-medium" style={{ color: LICORICE }}>
                            {((talentDetail.tarifs as any)?.tarifReel ?? null) ? `${String((talentDetail.tarifs as any).tarifReel)}€` : "—"}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] opacity-75" style={{ color: OLD_ROSE }}>TikTok (vidéo)</p>
                          <p className="text-sm font-medium" style={{ color: LICORICE }}>
                            {((talentDetail.tarifs as any)?.tarifTiktokVideo ?? null) ? `${String((talentDetail.tarifs as any).tarifTiktokVideo)}€` : "—"}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] opacity-75" style={{ color: OLD_ROSE }}>YouTube (vidéo)</p>
                          <p className="text-sm font-medium" style={{ color: LICORICE }}>
                            {((talentDetail.tarifs as any)?.tarifYoutubeVideo ?? null) ? `${String((talentDetail.tarifs as any).tarifYoutubeVideo)}€` : "—"}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] opacity-75" style={{ color: OLD_ROSE }}>Shooting</p>
                          <p className="text-sm font-medium" style={{ color: LICORICE }}>
                            {((talentDetail.tarifs as any)?.tarifShooting ?? null) ? `${String((talentDetail.tarifs as any).tarifShooting)}€` : "—"}
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* Collaborations / Négociations (résumé) */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div className="rounded-xl border p-3" style={{ borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)` }}>
                        <p className="text-sm font-semibold" style={{ color: LICORICE }}>Collaborations</p>
                        <p className="text-xs opacity-75" style={{ color: OLD_ROSE }}>
                          {(talentDetail.collaborations?.length ?? 0)} total
                        </p>
                        <div className="mt-2 space-y-1">
                          {(talentDetail.collaborations ?? []).slice(0, 3).map((c) => (
                            <div key={c.id} className="text-xs" style={{ color: LICORICE }}>
                              <span className="font-medium">{c.marque?.nom ?? "Marque"}</span>
                              {c.createdAt ? ` — ${new Date(c.createdAt).toLocaleDateString("fr-FR")}` : ""}
                            </div>
                          ))}
                          {(talentDetail.collaborations ?? []).length === 0 && (
                            <p className="text-xs opacity-60">—</p>
                          )}
                        </div>
                      </div>
                      <div className="rounded-xl border p-3" style={{ borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)` }}>
                        <p className="text-sm font-semibold" style={{ color: LICORICE }}>Négociations</p>
                        <p className="text-xs opacity-75" style={{ color: OLD_ROSE }}>
                          {(talentDetail.negociations?.length ?? 0)} total
                        </p>
                        <div className="mt-2 space-y-1">
                          {(talentDetail.negociations ?? []).slice(0, 3).map((n) => (
                            <div key={n.id} className="text-xs" style={{ color: LICORICE }}>
                              <span className="font-medium">{n.marque?.nom ?? "Marque"}</span>
                              {n.createdAt ? ` — ${new Date(n.createdAt).toLocaleDateString("fr-FR")}` : ""}
                            </div>
                          ))}
                          {(talentDetail.negociations ?? []).length === 0 && (
                            <p className="text-xs opacity-60">—</p>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Infos brutes (JSON) - replié */}
                    <details className="rounded-xl border p-3" open={false}>
                      <summary className="text-sm font-medium cursor-pointer" style={{ color: LICORICE }}>
                        Infos brutes (toutes les données)
                      </summary>
                      <div className="mt-2">
                        <div className="max-h-64 overflow-auto border rounded-lg">
                          <table className="w-full text-left">
                            <tbody>
                              {rawTalentEntries.length === 0 ? (
                                <tr>
                                  <td className="p-3 text-xs opacity-70" style={{ color: LICORICE }}>
                                    —
                                  </td>
                                </tr>
                              ) : (
                                rawTalentEntries.map((e, idx) => (
                                  <tr key={`${e.path}-${idx}`} className="border-t">
                                    <td
                                      className="p-2 align-top font-mono text-[11px] text-slate-700 break-all"
                                      style={{ width: "52%" }}
                                    >
                                      {e.path}
                                    </td>
                                    <td
                                      className="p-2 align-top font-mono text-[11px] text-slate-900 break-all"
                                    >
                                      {e.value}
                                    </td>
                                  </tr>
                                ))
                              )}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    </details>
                  </div>
                )}

                {!talentDetailLoading && !talentDetailError && !talentDetail && (
                  <p className="text-sm" style={{ color: OLD_ROSE }}>
                    Impossible d’afficher la fiche pour le moment.
                  </p>
                )}
              </div>
            </div>
          </div>
        )}
        {typeof document !== "undefined" &&
          recipientPickerOpen &&
          contact &&
          createPortal(
            <div
              className="fixed inset-0 z-[500] bg-black/50 flex items-center justify-center p-4"
              onClick={() => {
                setRecipientPickerOpen(false);
                setPendingSendDraft(null);
              }}
              role="dialog"
              aria-modal="true"
              aria-label="Choisir les destinataires"
            >
              <div
                className="w-full max-w-lg max-h-[calc(100dvh-4rem)] overflow-hidden flex flex-col rounded-2xl shadow-xl border border-[#E8DED0] bg-white"
                onClick={(e) => e.stopPropagation()}
                style={{ fontFamily: "Switzer, system-ui, sans-serif" }}
              >
                <div
                  className="px-5 py-3 border-b shrink-0"
                  style={{
                    borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)`,
                    backgroundColor: OLD_LACE,
                  }}
                >
                  <h3 className="text-base font-semibold" style={{ color: LICORICE }}>
                    Choisis les clients (FR / Benelux)
                  </h3>
                  <p className="text-xs mt-1 opacity-80" style={{ color: LICORICE }}>
                    Coche les destinataires pour {contact.company} avant l’envoi Leyna.
                  </p>
                </div>
                <div className="flex-1 overflow-y-auto p-4 space-y-2">
                  {contact.contacts.map((c) => {
                    const checked = selectedRecipientIds.has(c.id);
                    return (
                      <label
                        key={c.id}
                        className={`flex items-start gap-3 rounded-xl border px-3 py-2.5 cursor-pointer ${
                          checked ? "bg-white" : "bg-gray-50 opacity-70"
                        }`}
                        style={{
                          borderColor: checked
                            ? TEA_GREEN
                            : `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)`,
                        }}
                      >
                        <input
                          type="checkbox"
                          className="mt-1 accent-[#1A1110]"
                          checked={checked}
                          onChange={() => {
                            setSelectedRecipientIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(c.id)) next.delete(c.id);
                              else next.add(c.id);
                              return next;
                            });
                          }}
                        />
                        <div className="min-w-0 flex-1">
                          <div
                            className="text-sm font-medium"
                            style={{ color: LICORICE }}
                          >
                            {contactMarketFlag(c.market)
                              ? `${contactMarketFlag(c.market)} `
                              : ""}
                            {`${c.firstname} ${c.lastname}`.trim() || "Contact"}
                            {c.market === "BENELUX" ? (
                              <span className="ml-1.5 text-[10px] font-semibold opacity-70">
                                Benelux
                              </span>
                            ) : c.market === "FR" ? (
                              <span className="ml-1.5 text-[10px] font-semibold opacity-70">
                                France
                              </span>
                            ) : null}
                          </div>
                          {c.role ? (
                            <div
                              className="text-xs mt-0.5 opacity-80"
                              style={{ color: LICORICE }}
                            >
                              {c.role}
                            </div>
                          ) : (
                            <div
                              className="text-xs mt-0.5 opacity-50"
                              style={{ color: LICORICE }}
                            >
                              Poste non renseigné
                            </div>
                          )}
                          <div
                            className="text-xs mt-0.5 opacity-70 break-all"
                            style={{ color: LICORICE }}
                          >
                            {c.email}
                          </div>
                        </div>
                        {c.linkedinUrl ? (
                          <a
                            href={c.linkedinUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] shrink-0 hover:bg-black/5"
                            style={{ borderColor: OLD_ROSE, color: LICORICE }}
                          >
                            <Linkedin className="w-3.5 h-3.5" />
                            LinkedIn
                          </a>
                        ) : null}
                      </label>
                    );
                  })}
                </div>
                <div
                  className="flex items-center justify-between gap-2 px-5 py-3 border-t shrink-0"
                  style={{
                    borderColor: `color-mix(in srgb, ${OLD_ROSE} 35%, transparent)`,
                  }}
                >
                  <button
                    type="button"
                    className="text-xs underline opacity-70"
                    style={{ color: LICORICE }}
                    onClick={() => {
                      const all = contact.contacts.every((c) =>
                        selectedRecipientIds.has(c.id)
                      );
                      setSelectedRecipientIds(
                        all
                          ? new Set()
                          : new Set(
                              contact.contacts.map((c) => c.id).filter(Boolean)
                            )
                      );
                    }}
                  >
                    Tout cocher / décocher
                  </button>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className="px-3 py-2 text-sm rounded-xl hover:bg-black/5"
                      style={{ color: LICORICE }}
                      onClick={() => {
                        setRecipientPickerOpen(false);
                        setPendingSendDraft(null);
                      }}
                    >
                      Annuler
                    </button>
                    <button
                      type="button"
                      disabled={saving || selectedRecipientIds.size === 0}
                      onClick={confirmRecipientPickerSend}
                      className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-xl disabled:opacity-50"
                      style={{ backgroundColor: TEA_GREEN, color: LICORICE }}
                    >
                      {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                      {allowSchedule && sendMode === "at"
                        ? `Programmer (${selectedRecipientIds.size})`
                        : `Envoyer (${selectedRecipientIds.size})`}
                    </button>
                  </div>
                </div>
              </div>
            </div>,
            document.body
          )}
      </div>
    </div>
  );
}
