"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Loader2,
  Pencil,
  SkipForward,
  Sparkles,
  UserPlus,
  X,
} from "lucide-react";
import { isBelgianPays } from "@/lib/pays";
import {
  cacheOutreachBrandResearchMarkets,
  cacheOutreachLeynaExchangeMarkets,
  cacheOutreachRosterFitMarkets,
  cacheOutreachSelectedTalentsMarkets,
  cacheOutreachTalentResearchMarkets,
  cacheProjectLeynaExchange,
  loadOutreachBrandResearchCacheMarkets,
  loadOutreachLeynaExchangeCacheMarkets,
  loadOutreachRosterFitCacheMarkets,
  loadOutreachSelectedTalentsCacheMarkets,
  loadOutreachTalentResearchCacheMarkets,
  loadProjectBrandResearchCache,
  loadProjectLeynaExchangeCache,
  lookupOutreachBrandCache,
  outreachCacheMarketsForContact,
  type OutreachCachedBrandResearch,
  type OutreachCachedLeynaExchange,
  type OutreachCachedRosterFitItem,
  type OutreachCachedTalentResearchItem,
} from "@/lib/outreach-clients-batch-cache";
import {
  cacheIndivBrandResearch,
  cacheIndivLeynaExchange,
  cacheIndivTalentResearch,
  loadIndivBrandResearchCache,
  loadIndivLeynaExchangeCache,
  loadIndivTalentResearchCache,
  lookupIndivBrandCache,
  type IndivCachedBrandResearch,
  type IndivCachedLeynaExchange,
  type IndivCachedTalentResearchItem,
} from "@/lib/indiv-talent-batch-cache";
import { ensureContactFirstnameToken } from "@/lib/outreach-mail-vps/ensure-contact-firstname-token";
import { normalizeEditorHtmlForEmail } from "@/lib/email-body-html";
import RichEmailEditor from "@/components/email/RichEmailEditor";
import {
  CommercialIntelPanel,
  type CommercialIntelSnap,
} from "@/components/outreach/CommercialIntelPanel";
import type { SalesWritingMeta } from "@/components/outreach/SalesWritingTechPanel";
import {
  IndivWizardWorkspace,
  type IndivWizardStep,
} from "@/components/outreach/IndivWizardWorkspace";
import {
  SendSchedulePicker,
  scheduledAtFromPicker,
  type SendScheduleMode,
} from "@/components/outreach/SendSchedulePicker";
import { formatParisDatetimeLocalLabel } from "@/lib/paris-datetime";

/** Enrichit talent-research avec l’angle casting (roster-fit) pour la rédaction. */
function mergeCastingAnglesIntoTalentResearch(
  research: OutreachCachedTalentResearchItem[],
  fits: OutreachCachedRosterFitItem[] | null | undefined
): OutreachCachedTalentResearchItem[] {
  if (!fits?.length) return research;
  const byId = new Map(fits.map((f) => [f.talentId, f]));
  return research.map((r) => {
    const fit = byId.get(r.talentId);
    if (!fit) return r;
    const suggestedAngle = (fit.suggestedAngle || "").trim();
    const castingWhyFit = (fit.whyFit || "").trim();
    if (!suggestedAngle && !castingWhyFit) return r;
    return {
      ...r,
      ...(suggestedAngle ? { suggestedAngle } : {}),
      ...(castingWhyFit ? { castingWhyFit } : {}),
    };
  });
}

const LICORICE = "#1A1110";
const OLD_ROSE = "#C08B8B";
const TEA_GREEN = "#C8F285";

export type OutreachChatVpsRecap = {
  engine?: string;
  notes?: string;
  brandAnalysis?: string;
  historySummary?: string;
  influenceSummary?: string;
  talentWhySummary?: string;
  otherInfo?: string;
  hasExchange?: boolean | null;
  alerts?: string[];
  branch?: string | null;
  endMarker?: string;
  /** Shortlist Chat tour 2 — sync UI live. */
  selectedTalentNames?: string[];
  selectedTalentIds?: string[];
  pipelineStep?: number;
};

export type OutreachCastingTargetRef = {
  id: string;
  firstname: string;
  lastname: string;
  email: string;
  language?: string | null;
  pipeline?: "FR" | "BENELUX";
  /** Fiche CRM : FR, BENELUX, ou BOTH (présent sur les 2). */
  market?: "FR" | "BENELUX" | "BOTH" | null;
  siblingTargetId?: string;
  siblingPipeline?: "FR" | "BENELUX";
  draftSubject?: string | null;
  draftBodyHtml?: string | null;
  /** Boîte d’envoi portefeuille (Joey / Leyna). */
  fromEmail?: string | null;
  /** ContactMission / marque pour résolution serveur du commercial (pipeline indiv). */
  contactMissionId?: string | null;
  marqueId?: string | null;
  /** Statut cycle — intro Joey seulement si TO_CONTACT. */
  status?: string | null;
  castingResearchSnapshot?: {
    chatVps?: OutreachChatVpsRecap | null;
    leynaExchange?: OutreachCachedLeynaExchange | null;
    commercialIntelligence?: unknown;
    savedAt?: string;
    promptVersion?: string;
    writingProvider?: string;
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
};

export type OutreachCastingBrand = {
  groupKey: string;
  company: string;
  coveredBrands?: string[];
  emails?: string[];
  pipeline?: "FR" | "BENELUX";
  alsoInSiblingMarket?: boolean;
  targets: OutreachCastingTargetRef[];
  /** Contexte ops libre — le mail généré doit s'y adapter. */
  draftContext?: string | null;
  strategyReason?: string | null;
  recommendedAngle?: string | null;
  objective?: string | null;
  dos?: string | null;
  donts?: string | null;
  creatorName?: string | null;
  /** Mode projet : talents pitchés pour cette marque (figés). */
  selectedTalentIds?: string[];
  /** Condensation cross-projets : ne pas réutiliser le PDF de la campagne courante pour tous. */
  condensationGroupId?: string | null;
  marqueId?: string | null;
  pitchBrand?: string | null;
};

export type ProjectWizardCampaignBrief = {
  id?: string;
  title: string;
  description?: string | null;
  objective?: string | null;
  deliverables?: string | null;
  angles?: string | null;
  timeline?: string | null;
  budgetRange?: string | null;
  dos?: string | null;
  donts?: string | null;
  mode?: "SOLO" | "MULTI";
  /** Extrait texte du PDF de présentation (si déjà chargé côté parent). */
  presentationExcerpt?: string | null;
  presentationPdfUrl?: string | null;
};

type PresskitTalent = {
  id: string;
  prenom: string;
  nom: string;
  photo?: string | null;
  pays?: string | null;
  niches?: string[];
  instagram?: string | null;
  igFollowers?: number;
  igEngagement?: number;
  ttFollowers?: number;
  ttEngagement?: number;
};

type Props = {
  open: boolean;
  market: "FR" | "BENELUX";
  readBothMarkets?: boolean;
  brands: OutreachCastingBrand[];
  onClose: () => void;
  onFlash?: (kind: "success" | "error", message: string) => void;
  /** Persiste le brouillon généré (sujet + HTML) sur les cibles du groupe. */
  onSaveDraft: (
    brand: OutreachCastingBrand,
    subject: string,
    bodyHtml: string,
    meta?: {
      needsManualReview?: boolean;
      promptVersion?: string;
      senderVoice?: string;
      historyTier?: string;
      generatedBodyHash?: string;
      qualityIssues?: string[];
      writingProvider?: string;
      writingDecision?: string;
      writingAngleUsed?: string;
      commercialOpportunityChosen?: string;
      commercialOpportunityReason?: string;
      commercialOpportunityFacts?: string[];
      writingQc?: SalesWritingMeta["writingQc"];
      writingMetrics?: SalesWritingMeta["writingMetrics"];
      writingDebug?: SalesWritingMeta["writingDebug"];
      recipientDrafts?: Array<Record<string, unknown>>;
      activeRecipientEmail?: string;
    }
  ) => Promise<void>;
  /** Ouvre le CastingComposer pour contrôle / envoi (draft optionnel = anti-race). */
  onReviewBrand: (
    groupKey: string,
    draft?: { subject: string; bodyHtml: string }
  ) => void;
  /**
   * Envoi direct depuis l’aperçu mail (indiv : schedule-send).
   * Si absent → seul « Contrôler » reste.
   */
  onSendBrand?: (
    groupKey: string,
    draft: { subject: string; bodyHtml: string },
    opts?: { recipientEmail?: string; scheduledAt?: string | null }
  ) => Promise<void>;
  /** Après rédaction batch réussie — parent peut recharger les targets. */
  onDraftsWritten?: () => void;
  /**
   * Ajoute un contact sur la marque courante (avant rédaction).
   * Pipeline casting indiv : PATCH clientContacts, sans schedule-send.
   */
  onAddContact?: (
    groupKey: string,
    contact: {
      firstname: string;
      lastname: string;
      email: string;
      role?: string;
      market?: "FR" | "BENELUX";
      kind?: "client" | "agency";
      partnerId?: string | null;
      partnerName?: string | null;
    }
  ) => Promise<void>;
  /** File enrichissement CRM depuis Rédiger (ferme le wizard côté parent). */
  onRequestEnrichissement?: (groupKey: string) => Promise<void>;
  /** Compteurs 30s par contact (parent pipeline indiv). */
  pendingScheduledSends?: Array<{
    missionId: string;
    scheduledAt: number;
    recipientEmail?: string;
    recipientLabel?: string;
    brandLabel?: string;
  }>;
  onCancelScheduledSend?: (missionId: string) => void;
  scheduledNowTick?: number;
  /**
   * Mode pipeline indiv : 1 talent verrouillé × N marques.
   * Utilise les caches indiv + sélection auto de ce talent.
   */
  lockedTalentId?: string | null;
  /**
   * Mode explicite. Si absent : indiv si lockedTalentId, sinon outreach.
   * `project` = Projets Outreach (talents figés, pas de roster-fit, job VPS).
   */
  mode?: "outreach" | "indiv" | "project";
  /** Campagne projet (requis si mode=project). */
  campaignId?: string | null;
  /** Brief campagne pour fallback rédaction client (mode project). */
  campaignBrief?: ProjectWizardCampaignBrief | null;
  /** Roster talents de la campagne (mode project) — remplace le presskit. */
  allowedTalents?: PresskitTalent[];
  /** Libellé header (ex. « Casting indiv · Tatiana »). */
  wizardTitle?: string;
  /**
   * ADMIN test INDIV : propage adminTest au generate-email / CI
   * (flag global peut rester off).
   */
  commercialIntelAdminTest?: boolean;
  /**
   * Mode indiv + doc projet (ex. « Rédiger temporaire » depuis projets-outreach).
   * Si URL fournie : case PJ dans IndivWizardWorkspace ; si attach=true →
   * presentationPdfAttached au generate-email + sync éventuelle via callback.
   */
  presentationPdfUrl?: string | null;
  presentationFileName?: string | null;
  attachPresentationPdf?: boolean;
  onAttachPresentationPdfChange?: (next: boolean) => void;
};

type WizardContactDraft = {
  firstname: string;
  lastname: string;
  email: string;
  role: string;
};

type WizardCrmHit = {
  id: string;
  firstname: string;
  lastname: string;
  email: string;
  role: string;
  market?: "FR" | "BENELUX";
};

type Phase = "casting" | "writing" | "review";

function pitchNamesForBrand(b: OutreachCastingBrand): string[] {
  const covered = (b.coveredBrands || []).map((x) => x.trim()).filter(Boolean);
  if (covered.length > 0) return Array.from(new Set(covered));
  const company = (b.company || "").trim();
  return company ? [company] : [];
}

function defaultPitchBrand(b: OutreachCastingBrand): string {
  return pitchNamesForBrand(b)[0] || (b.company || "").trim();
}

function nicheColor(i: number): string {
  const colors = ["#1A1110", "#C08B8B", "#5B7C6E", "#8B6F5C"];
  return colors[i % colors.length]!;
}

function formatFollowers(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n || 0);
}

function fitScoreColor(score: number): { bg: string; color: string; border: string } {
  if (score >= 75)
    return { bg: "#ecfdf5", color: "#065f46", border: "#a7f3d0" };
  if (score >= 50)
    return { bg: "#fffbeb", color: "#92400e", border: "#fde68a" };
  return { bg: "#f8fafc", color: "#64748b", border: "#e2e8f0" };
}

function autoPickRecommended(
  fits: OutreachCachedRosterFitItem[],
  max = 8
): string[] {
  return [...fits]
    .filter((f) => f.recommended)
    .sort((a, b) => b.fitScore - a.fitScore)
    .slice(0, max)
    .map((f) => f.talentId);
}

function skipStorageKey(market: string, both: boolean): string {
  return `outreach-casting-skip:${both ? "BOTH" : market}`;
}

function loadSkipSet(market: string, both: boolean): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = localStorage.getItem(skipStorageKey(market, both));
    if (!raw) return new Set();
    const arr = JSON.parse(raw) as string[];
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

function saveSkipSet(market: string, both: boolean, set: Set<string>) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(
      skipStorageKey(market, both),
      JSON.stringify(Array.from(set))
    );
  } catch {
    // ignore
  }
}

function mapSalesWritingRecipientDraft(d: Record<string, unknown>) {
  const facts = Array.isArray(d.commercialOpportunityFacts)
    ? d.commercialOpportunityFacts.map((x) => String(x)).filter(Boolean)
    : undefined;
  return {
    email: String(d.email || "").trim().toLowerCase(),
    name: (d.name as string | null) || null,
    subject: String(d.subject || ""),
    bodyHtml: String(d.bodyHtml || ""),
    decision: typeof d.decision === "string" ? d.decision : undefined,
    needsManualReview: Boolean(d.needsManualReview),
    canSendCandidate: Boolean(d.canSendCandidate),
    commercialOpportunityChosen:
      typeof d.commercialOpportunityChosen === "string"
        ? d.commercialOpportunityChosen
        : undefined,
    commercialOpportunityReason:
      typeof d.commercialOpportunityReason === "string"
        ? d.commercialOpportunityReason
        : undefined,
    commercialOpportunityFacts: facts,
    qc:
      d.qc && typeof d.qc === "object"
        ? (d.qc as {
            passed?: boolean;
            blocking?: string[];
            warnings?: string[];
          })
        : undefined,
  };
}

/**
 * Wizard Outreach Clients : marque (brief cache) → talents → Suivant,
 * puis batch rédaction, puis file de contrôle.
 */
export default function OutreachCastingWizard({
  open,
  market,
  readBothMarkets = false,
  brands,
  onClose,
  onFlash,
  onSaveDraft,
  onReviewBrand,
  onSendBrand,
  onDraftsWritten,
  onAddContact,
  onRequestEnrichissement,
  pendingScheduledSends,
  onCancelScheduledSend,
  scheduledNowTick,
  lockedTalentId = null,
  mode,
  campaignId = null,
  campaignBrief = null,
  allowedTalents,
  wizardTitle,
  commercialIntelAdminTest = false,
  presentationPdfUrl = null,
  presentationFileName = null,
  attachPresentationPdf = false,
  onAttachPresentationPdfChange,
}: Props) {
  const isProjectMode = mode === "project";
  const isIndivMode =
    mode === "indiv" || (!mode && Boolean(lockedTalentId) && !isProjectMode);
  const effectivePresentationPdfUrl =
    presentationPdfUrl || campaignBrief?.presentationPdfUrl || null;
  const isOutreachMode =
    mode === "outreach" || (!mode && !isIndivMode && !isProjectMode);
  const viewCacheMarkets = useMemo(
    (): Array<"FR" | "BENELUX"> =>
      readBothMarkets ? ["FR", "BENELUX"] : [market],
    [readBothMarkets, market]
  );
  const talentMarket: "FR" | "BENELUX" | "BOTH" = readBothMarkets
    ? "BOTH"
    : market;

  const [phase, setPhase] = useState<Phase>("casting");
  const [index, setIndex] = useState(0);
  const [skipped, setSkipped] = useState<Set<string>>(() => new Set());
  const [pitchOverride, setPitchOverride] = useState<Record<string, string>>(
    {}
  );
  /** Contexte ops par marque (avant rédaction) — ex. calendrier de l'avent. */
  const [draftContextByBrand, setDraftContextByBrand] = useState<
    Record<string, string>
  >({});
  const [selectedByBrand, setSelectedByBrand] = useState<
    Record<string, string[]>
  >({});
  const [talents, setTalents] = useState<PresskitTalent[]>([]);
  const [loadingTalents, setLoadingTalents] = useState(false);
  const [talentsError, setTalentsError] = useState<string | null>(null);

  const [writeDone, setWriteDone] = useState(0);
  const [writeTotal, setWriteTotal] = useState(0);
  const [writeCurrent, setWriteCurrent] = useState("");
  const [writeFailed, setWriteFailed] = useState(0);
  const [readyKeys, setReadyKeys] = useState<string[]>([]);
  const [negoReviewKeys, setNegoReviewKeys] = useState<string[]>([]);
  /** Aperçu mail dans le wizard (outreach + indiv). */
  const [localDrafts, setLocalDrafts] = useState<
    Record<
      string,
      { subject: string; bodyHtml: string; chatVps?: OutreachChatVpsRecap | null }
    >
  >({});
  /** Métadonnées Sales Writing Agent par marque (tech panel). */
  const [writingMetaByBrand, setWritingMetaByBrand] = useState<
    Record<string, SalesWritingMeta>
  >({});
  const [writingCompare, setWritingCompare] = useState<{
    grok?: {
      subject?: string;
      body?: string;
      durationMs?: number;
      model?: string;
      error?: string | null;
    };
    salesWritingAgent?: {
      subject?: string;
      body?: string;
      durationMs?: number;
      model?: string;
      metrics?: { estimatedCostUsd?: number };
      decision?: string;
      error?: string | null;
    };
  } | null>(null);
  const [compareWritingBusy, setCompareWritingBusy] = useState(false);
  const [recipientDraftsByBrand, setRecipientDraftsByBrand] = useState<
    Record<
      string,
      Array<{
        email: string;
        name?: string | null;
        subject: string;
        bodyHtml: string;
        decision?: string;
        needsManualReview?: boolean;
        canSendCandidate?: boolean;
        commercialOpportunityChosen?: string;
        commercialOpportunityReason?: string;
        commercialOpportunityFacts?: string[];
        qc?: { passed?: boolean; blocking?: string[]; warnings?: string[] };
      }>
    >
  >({});
  const [activeRecipientByBrand, setActiveRecipientByBrand] = useState<
    Record<string, string>
  >({});
  const [regeneratingRecipientEmail, setRegeneratingRecipientEmail] = useState<
    string | null
  >(null);
  /** Research manuelle depuis l’onglet Research (INDIV). */
  const [analyzingBrandKey, setAnalyzingBrandKey] = useState<string | null>(
    null
  );
  const [analyzingTalentKey, setAnalyzingTalentKey] = useState<string | null>(
    null
  );
  const abortRef = useRef<AbortController | null>(null);

  /** Fits casting IA indexés par groupKey → talentId */
  const [fitByBrand, setFitByBrand] = useState<
    Record<string, Record<string, OutreachCachedRosterFitItem>>
  >({});
  const [fitRunning, setFitRunning] = useState(false);
  const [fitDone, setFitDone] = useState(0);
  const [fitTotal, setFitTotal] = useState(0);
  const [fitCurrent, setFitCurrent] = useState("");
  const [fitFailed, setFitFailed] = useState(0);
  const [expandedFitId, setExpandedFitId] = useState<string | null>(null);
  /** Job serveur (survit à la fermeture de page). */
  const [fitJobId, setFitJobId] = useState<string | null>(null);
  const fitPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** Verrou global (autre user / Contabo) — grise Analyser même hors mon job. */
  const [globalWizardBusy, setGlobalWizardBusy] = useState<{
    kind: "fit" | "outreach";
    id: string;
    label: string;
  } | null>(null);

  /** Ajout contact avant rédaction (pipeline casting). */
  const [contactFormOpen, setContactFormOpen] = useState(false);
  const [contactDraft, setContactDraft] = useState<WizardContactDraft>({
    firstname: "",
    lastname: "",
    email: "",
    role: "",
  });
  const [contactSaving, setContactSaving] = useState(false);
  const [crmHits, setCrmHits] = useState<WizardCrmHit[]>([]);
  const [crmSearching, setCrmSearching] = useState(false);
  const [crmSearched, setCrmSearched] = useState(false);
  const [enrichBusy, setEnrichBusy] = useState(false);
  /** Contacts ajoutés dans le wizard avant que le parent renvoie `brands`. */
  const [extraTargetsByBrand, setExtraTargetsByBrand] = useState<
    Record<string, OutreachCastingTargetRef[]>
  >({});
  const appliedFitBrandsRef = useRef<Set<string>>(new Set());
  const appliedBrandResearchRef = useRef<Set<string>>(new Set());
  /** Rédaction d’une seule marque (sans bloquer le batch casting). */
  const [writingOneKey, setWritingOneKey] = useState<string | null>(null);
  const writeOneAbortRef = useRef<AbortController | null>(null);
  const [sendingKey, setSendingKey] = useState<string | null>(null);
  const [sendScheduleMode, setSendScheduleMode] =
    useState<SendScheduleMode>("now");
  const [sendScheduledAt, setSendScheduledAt] = useState("");
  const wizardScheduledAt = scheduledAtFromPicker(
    sendScheduleMode,
    sendScheduledAt
  );
  const ensureWizardSchedule = () => {
    if (sendScheduleMode === "at" && !wizardScheduledAt) {
      onFlash?.("error", "Choisis une date et une heure d'envoi.");
      return false;
    }
    return true;
  };
  const wizardSendOpts = (recipientEmail?: string) => ({
    ...(recipientEmail ? { recipientEmail } : {}),
    ...(wizardScheduledAt ? { scheduledAt: wizardScheduledAt } : {}),
  });
  const wizardSendSuccess = (fallback: string) => {
    if (!wizardScheduledAt) return fallback;
    const label = formatParisDatetimeLocalLabel(wizardScheduledAt);
    return label
      ? `Envoi programmé le ${label} (heure FR)`
      : fallback;
  };
  const [editingDraftKey, setEditingDraftKey] = useState<string | null>(null);
  const [editSubject, setEditSubject] = useState("");
  const [editBodyHtml, setEditBodyHtml] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [removingRecipient, setRemovingRecipient] = useState(false);
  const [sentKeys, setSentKeys] = useState<string[]>([]);
  /** Emails déjà planifiés / envoyés par marque (envoi multi-brouillons). */
  const [sentEmailsByBrand, setSentEmailsByBrand] = useState<
    Record<string, string[]>
  >({});
  /** Dès qu’un fit marque est done → rédaction (client outreach / serveur indiv). */
  const [autoWriteAfterFit, setAutoWriteAfterFit] = useState(true);
  const [autoWriteQueueLen, setAutoWriteQueueLen] = useState(0);
  const [autoWriteCurrent, setAutoWriteCurrent] = useState("");
  /** Invalide le cache marque indiv après analyse inline (clic → fit). */
  const [indivCacheTick, setIndivCacheTick] = useState(0);
  const [brandPrepCurrent, setBrandPrepCurrent] = useState("");
  /** Indiv : rédaction via CastingIndivDraftJob (survit à la fermeture). */
  const [serverDraftRunning, setServerDraftRunning] = useState(false);
  const [serverDraftJobId, setServerDraftJobId] = useState<string | null>(null);
  const [serverDraftDone, setServerDraftDone] = useState(0);
  const [serverDraftTotal, setServerDraftTotal] = useState(0);
  const [serverDraftFailed, setServerDraftFailed] = useState(0);
  const [serverDraftCurrent, setServerDraftCurrent] = useState("");
  const autoWriteAfterFitRef = useRef(true);
  /** true après « Arrêter casting » — ignore les polls / reprises auto. */
  const userStoppedCastingRef = useRef(false);
  /** Abort le POST « Analyser » en vol — sinon Arrêter laisse le POST créer un nouveau job. */
  const fitLaunchAbortRef = useRef<AbortController | null>(null);
  const fitJobIdRef = useRef<string | null>(null);
  const serverDraftJobIdRef = useRef<string | null>(null);
  const autoWriteQueueRef = useRef<
    Array<{ groupKey: string; talentIds: string[] }>
  >([]);
  const autoWriteBusyRef = useRef(false);
  const autoWriteDoneKeysRef = useRef<Set<string>>(new Set());
  const drainAutoWriteRef = useRef<() => void>(() => {});
  const enqueueAutoWriteRef = useRef<(groupKey: string, talentIds: string[]) => void>(
    () => {}
  );
  const serverDraftPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pendingServerDraftKeysRef = useRef<Set<string>>(new Set());
  /** Déjà envoyés (ou en cours d’envoi) au job rédaction serveur. */
  const serverDraftQueuedRef = useRef<Set<string>>(new Set());
  /** Dernier `completed` pour lequel on a rafraîchi la file « Prêt à contrôler ». */
  const serverDraftNotifiedCompletedRef = useRef(0);
  /** Empreinte progrès job projet — si figée, on re-kick le process. */
  const projectDraftProgressRef = useRef({ key: "", stagnant: 0 });
  const projectDraftNudgeAtRef = useRef(0);
  const serverDraftStartingRef = useRef(false);
  const startIndivServerDraftRef = useRef<(keys?: string[]) => void>(() => {});
  const startProjectServerDraftRef = useRef<(keys?: string[]) => void>(() => {});
  const startOutreachServerDraftRef = useRef<
    (
      keys?: string[],
      talentIdsByKey?: Record<string, string[]>,
      opts?: { forceRewrite?: boolean }
    ) => void
  >(() => {});
  const presentationExcerptRef = useRef<string | null>(
    campaignBrief?.presentationExcerpt || null
  );
  const readyKeysRef = useRef<string[]>([]);
  const localDraftsRef = useRef(localDrafts);
  const fitByBrandRef = useRef(fitByBrand);
  const selectedByBrandRef = useRef(selectedByBrand);
  /** Outreach : un seul auto-lancement d’analyse par ouverture du wizard. */
  const runRosterFitBatchRef = useRef<() => void>(() => {});
  useEffect(() => {
    fitByBrandRef.current = fitByBrand;
  }, [fitByBrand]);
  useEffect(() => {
    selectedByBrandRef.current = selectedByBrand;
  }, [selectedByBrand]);

  useEffect(() => {
    readyKeysRef.current = readyKeys;
  }, [readyKeys]);
  useEffect(() => {
    localDraftsRef.current = localDrafts;
  }, [localDrafts]);

  // Précharge l’extrait texte du PDF présentation (projet + indiv temporaire).
  useEffect(() => {
    if (!open) return;
    const wantPdf =
      isProjectMode ||
      (isIndivMode && Boolean(effectivePresentationPdfUrl) && attachPresentationPdf);
    if (!wantPdf) return;
    if (campaignBrief?.presentationExcerpt) {
      presentationExcerptRef.current = campaignBrief.presentationExcerpt;
      return;
    }
    const campaignKey = campaignId || campaignBrief?.id;
    const pdfUrl = effectivePresentationPdfUrl;
    if (!campaignKey || !pdfUrl) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(
          `/api/projets-outreach/${campaignKey}/presentation?text=1`,
          { credentials: "include" }
        );
        const data = (await res.json().catch(() => ({}))) as {
          presentationExcerpt?: string | null;
        };
        if (cancelled || !res.ok) return;
        const excerpt = String(data.presentationExcerpt || "").trim();
        if (excerpt) presentationExcerptRef.current = excerpt;
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    open,
    isProjectMode,
    isIndivMode,
    attachPresentationPdf,
    campaignId,
    campaignBrief?.id,
    campaignBrief?.presentationExcerpt,
    effectivePresentationPdfUrl,
  ]);

  /** Marché fit isolé en indiv pour ne pas collisionner avec Outreach FR. */
  const fitMarketKey = isProjectMode && campaignId
    ? `PROJECT:${campaignId}`
    : lockedTalentId
      ? `INDIV:${lockedTalentId}`
      : readBothMarkets
        ? "BOTH"
        : market;

  useEffect(() => {
    autoWriteAfterFitRef.current = autoWriteAfterFit;
  }, [autoWriteAfterFit]);

  useEffect(() => {
    fitJobIdRef.current = fitJobId;
  }, [fitJobId]);

  useEffect(() => {
    serverDraftJobIdRef.current = serverDraftJobId;
  }, [serverDraftJobId]);

  const [projectCacheTick, setProjectCacheTick] = useState(0);
  const [leynaScanLoading, setLeynaScanLoading] = useState(false);
  const [leynaScanOpen, setLeynaScanOpen] = useState(true);
  const [indivStep, setIndivStep] = useState<IndivWizardStep>("compose");
  /** Clients cochés pour rédaction / envoi séparé (INDIV). */
  const [selectedEmailsByBrand, setSelectedEmailsByBrand] = useState<
    Record<string, string[]>
  >({});
  const [commercialIntelLive, setCommercialIntelLive] = useState<{
    step?: string;
    label?: string;
    detail?: string | null;
    at?: string;
    brandName?: string;
  } | null>(null);
  const indivBrandKeyRef = useRef<string | null>(null);

  const brandCache = useMemo(
    () => loadOutreachBrandResearchCacheMarkets(viewCacheMarkets),
    [viewCacheMarkets, open, brands]
  );
  const leynaCache = useMemo(
    () => loadOutreachLeynaExchangeCacheMarkets(viewCacheMarkets),
    [viewCacheMarkets, open, brands, projectCacheTick]
  );

  const projectBrandCache = useMemo(
    () =>
      isProjectMode && campaignId
        ? loadProjectBrandResearchCache(campaignId)
        : {},
    [isProjectMode, campaignId, open, brands, projectCacheTick]
  );
  const projectLeynaCache = useMemo(
    () =>
      isProjectMode && campaignId
        ? loadProjectLeynaExchangeCache(campaignId)
        : {},
    [isProjectMode, campaignId, open, brands, projectCacheTick]
  );

  const indivBrandCache = useMemo(
    () =>
      lockedTalentId ? loadIndivBrandResearchCache(lockedTalentId) : {},
    [lockedTalentId, open, brands, indivCacheTick]
  );

  /**
   * Marques du lot wizard. Brief marque optionnel : le worker roster-fit /
   * outreach-draft le remplit s’il manque (même logique que Pipeline indiv).
   */
  const brandsWithCache = useMemo(
    () =>
      brands
        .filter((b) => pitchNamesForBrand(b).length > 0)
        .map((b) => {
          const extras = extraTargetsByBrand[b.groupKey] || [];
          if (!extras.length) return b;
          const existing = new Set(
            b.targets
              .map((t) =>
                String(t.email || "")
                  .trim()
                  .toLowerCase()
              )
              .filter((e) => e.includes("@"))
          );
          const toAdd = extras.filter((t) => {
            const e = String(t.email || "")
              .trim()
              .toLowerCase();
            return e.includes("@") && !existing.has(e);
          });
          if (!toAdd.length) return b;
          return {
            ...b,
            emails: Array.from(
              new Set([
                ...(b.emails || []).map((e) => e.toLowerCase()).filter(Boolean),
                ...toAdd.map((t) =>
                  String(t.email || "")
                    .trim()
                    .toLowerCase()
                ),
              ])
            ),
            targets: [
              ...b.targets.filter((t) =>
                String(t.email || "").includes("@")
              ),
              ...toAdd,
            ],
          };
        }),
    [brands, extraTargetsByBrand]
  );

  /** Mail réellement prêt (sujet + corps) — pas un placeholder Contabo. */
  const brandHasReadyMail = useCallback(
    (b: OutreachCastingBrand) => {
      const local = localDrafts[b.groupKey];
      if (
        String(local?.subject || "").trim() &&
        String(local?.bodyHtml || "").trim()
      ) {
        return true;
      }
      return b.targets.some(
        (t) =>
          Boolean((t.draftSubject || "").trim()) &&
          Boolean((t.draftBodyHtml || "").trim())
      );
    },
    [localDrafts]
  );

  /**
   * Marques encore dans le wizard complet. Dès qu’un mail est prêt, il sort
   * vers la file « Prêt » / bouton Ouvrir.
   * Exception : lot 100 % prêt (focus « Ouvrir ») → on garde pour l’aperçu.
   */
  const activeWizardBrands = useMemo(() => {
    const pending = brandsWithCache.filter((b) => !brandHasReadyMail(b));
    if (pending.length === 0 && brandsWithCache.length > 0) {
      return brandsWithCache;
    }
    return pending;
  }, [brandsWithCache, brandHasReadyMail]);

  /** Lot ouvert via « Ouvrir » : tout est déjà rédigé → aperçu, pas de reprise fit marché. */
  const lotAlreadyReady = useMemo(
    () =>
      brandsWithCache.length > 0 &&
      brandsWithCache.every((b) => brandHasReadyMail(b)),
    [brandsWithCache, brandHasReadyMail]
  );

  // Init sélection + skips à l’ouverture.
  useEffect(() => {
    if (!open) {
      return;
    }
    // Purge les « pending draft » orphelins — sinon une vieille session
    // relançait fit/rédac à l’ouverture sans clic.
    try {
      sessionStorage.removeItem(`casting-outreach-pending-draft:${fitMarketKey}`);
      if (lockedTalentId) {
        sessionStorage.removeItem(
          `casting-indiv-pending-draft:${lockedTalentId}`
        );
      }
      if (campaignId) {
        sessionStorage.removeItem(
          `casting-project-pending-draft:${campaignId}`
        );
      }
    } catch {
      /* ignore */
    }
    userStoppedCastingRef.current = false;
    setPhase("casting");
    setIndex(0);
    setWriteDone(0);
    setWriteTotal(0);
    setWriteCurrent("");
    setWriteFailed(0);
    setReadyKeys([]);
    setNegoReviewKeys([]);
    setPitchOverride({});
    setFitRunning(false);
    setFitDone(0);
    setFitTotal(0);
    setFitCurrent("");
    setFitFailed(0);
    setExpandedFitId(null);
    setWritingOneKey(null);
    setSendingKey(null);
    setSentKeys([]);
    setExtraTargetsByBrand({});
    setSelectedEmailsByBrand({});
    setSentEmailsByBrand({});
    setEnrichBusy(false);
    setFitJobId(null);
    setAutoWriteQueueLen(0);
    setAutoWriteCurrent("");
    setServerDraftRunning(false);
    setServerDraftJobId(null);
    setServerDraftDone(0);
    setServerDraftTotal(0);
    setServerDraftFailed(0);
    setServerDraftCurrent("");
    appliedFitBrandsRef.current = new Set();
    appliedBrandResearchRef.current = new Set();
    autoWriteQueueRef.current = [];
    autoWriteBusyRef.current = false;
    autoWriteDoneKeysRef.current = new Set();
    pendingServerDraftKeysRef.current = new Set();
    serverDraftQueuedRef.current = new Set();
    serverDraftNotifiedCompletedRef.current = 0;
    projectDraftProgressRef.current = { key: "", stagnant: 0 };
    projectDraftNudgeAtRef.current = 0;
    serverDraftStartingRef.current = false;
    if (fitPollRef.current) {
      clearInterval(fitPollRef.current);
      fitPollRef.current = null;
    }
    if (serverDraftPollRef.current) {
      clearInterval(serverDraftPollRef.current);
      serverDraftPollRef.current = null;
    }
    writeOneAbortRef.current?.abort();

    const skip = loadSkipSet(
      isProjectMode && campaignId
        ? `project:${campaignId}`
        : isIndivMode
          ? `indiv:${lockedTalentId}`
          : market,
      isProjectMode || isIndivMode ? false : readBothMarkets
    );
    setSkipped(skip);

    const selectedCache =
      loadOutreachSelectedTalentsCacheMarkets(viewCacheMarkets);
    const rosterFitCache =
      loadOutreachRosterFitCacheMarkets(viewCacheMarkets);
    const nextSel: Record<string, string[]> = {};
    const nextFit: Record<
      string,
      Record<string, OutreachCachedRosterFitItem>
    > = {};
    const nextDrafts: Record<
      string,
      { subject: string; bodyHtml: string; chatVps?: OutreachChatVpsRecap | null }
    > = {};
    const nextWritingMeta: typeof writingMetaByBrand = {};
    const nextRecipientDrafts: typeof recipientDraftsByBrand = {};
    const nextActiveRecipient: Record<string, string> = {};
    const nextReady: string[] = [];
    const nextContexts: Record<string, string> = {};
    let leynaSeeded = false;
    for (const b of brands) {
      const pitch = defaultPitchBrand(b);
      const seededCtx = String(b.draftContext || "").trim();
      if (seededCtx) nextContexts[b.groupKey] = seededCtx;
      const existing = b.targets.find(
        (t) =>
          (t.draftSubject || "").trim() && (t.draftBodyHtml || "").trim()
      );
      if (existing) {
        const snapRow = b.targets.find(
          (t) =>
            t.castingResearchSnapshot?.chatVps ||
            t.castingResearchSnapshot?.leynaExchange ||
            t.castingResearchSnapshot?.promptVersion ||
            t.castingResearchSnapshot?.writingProvider
        );
        const snapChat = snapRow?.castingResearchSnapshot?.chatVps || null;
        const snapLeyna = snapRow?.castingResearchSnapshot?.leynaExchange || null;
        const snapFull = (snapRow?.castingResearchSnapshot ||
          existing.castingResearchSnapshot) as
          | {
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
            }
          | null
          | undefined;
        if (snapFull?.writingProvider || snapFull?.promptVersion) {
          nextWritingMeta[b.groupKey] = {
            writingProvider: snapFull.writingProvider || "grok",
            promptVersion: snapFull.promptVersion,
            decision: snapFull.writingDecision,
            angleUsed: snapFull.writingAngleUsed,
            commercialOpportunityChosen: snapFull.commercialOpportunityChosen,
            commercialOpportunityReason: snapFull.commercialOpportunityReason,
            commercialOpportunityFacts: snapFull.commercialOpportunityFacts,
            writingQc: snapFull.writingQc,
            writingMetrics: snapFull.writingMetrics,
            writingDebug: snapFull.writingDebug,
            needsManualReview: Boolean(snapFull.needsManualReview),
          };
        }
        const snapDrafts = (
          snapFull as { recipientDrafts?: unknown } | null | undefined
        )?.recipientDrafts;
        if (Array.isArray(snapDrafts) && snapDrafts.length) {
          nextRecipientDrafts[b.groupKey] = snapDrafts
            .map((d) => mapSalesWritingRecipientDraft(d as Record<string, unknown>))
            .filter((d) => d.email.includes("@"));
          const active =
            String(
              (snapFull as { activeRecipientEmail?: string } | null)
                ?.activeRecipientEmail || ""
            ).trim() || nextRecipientDrafts[b.groupKey][0]?.email;
          if (active) nextActiveRecipient[b.groupKey] = active;
        }
        nextDrafts[b.groupKey] = {
          subject: String(existing.draftSubject || "").trim(),
          bodyHtml: String(existing.draftBodyHtml || "").trim(),
          chatVps: snapChat,
        };
        nextReady.push(b.groupKey);
        // Historique Leyna déjà en snapshot (job Contabo) → cache UI dès l’ouverture.
        if (snapLeyna && pitch) {
          cacheOutreachLeynaExchangeMarkets(viewCacheMarkets, pitch, snapLeyna);
          leynaSeeded = true;
        }
      }
      if (isProjectMode) {
        const fromBrand = (b.selectedTalentIds || [])
          .map((id) => String(id || "").trim())
          .filter(Boolean)
          .slice(0, 8);
        const fallback =
          fromBrand.length > 0
            ? fromBrand
            : (allowedTalents || []).map((t) => t.id).slice(0, 8);
        if (fallback.length > 0) nextSel[b.groupKey] = fallback;
      } else if (lockedTalentId) {
        nextSel[b.groupKey] = [lockedTalentId];
      }
      const fits =
        lookupOutreachBrandCache(
          rosterFitCache,
          pitch,
          b.company,
          ...(b.coveredBrands || [])
        ) || null;
      if (fits && fits.length > 0) {
        const map: Record<string, OutreachCachedRosterFitItem> = {};
        for (const f of fits) {
          if (f?.talentId) map[f.talentId] = f;
        }
        nextFit[b.groupKey] = map;
        // Sélection = OUI casting (pas un vieux cache qui ignore les nouveaux OUI).
        if (!isProjectMode && !lockedTalentId) {
          const oui = autoPickRecommended(fits, 8);
          if (oui.length > 0) {
            nextSel[b.groupKey] = oui;
          } else {
            const cachedIds =
              lookupOutreachBrandCache(
                selectedCache,
                pitch,
                b.company,
                ...(b.coveredBrands || [])
              ) || [];
            if (cachedIds.length > 0) nextSel[b.groupKey] = cachedIds;
          }
        }
      } else if (!isProjectMode && !lockedTalentId) {
        const ids =
          lookupOutreachBrandCache(
            selectedCache,
            pitch,
            b.company,
            ...(b.coveredBrands || [])
          ) || [];
        if (ids.length > 0) nextSel[b.groupKey] = ids;
      }
    }
    setSelectedByBrand(nextSel);
    setFitByBrand(nextFit);
    setLocalDrafts(nextDrafts);
    setWritingMetaByBrand(nextWritingMeta);
    setRecipientDraftsByBrand(nextRecipientDrafts);
    setActiveRecipientByBrand(nextActiveRecipient);
    // Indiv : ne pré-cocher que les contacts qui ont déjà un brouillon distinct.
    if (isIndivMode) {
      const seededSelected: Record<string, string[]> = {};
      for (const [gk, drafts] of Object.entries(nextRecipientDrafts)) {
        seededSelected[gk] = drafts
          .filter((d) => d.subject?.trim() && d.bodyHtml?.trim())
          .map((d) => d.email.toLowerCase());
      }
      setSelectedEmailsByBrand(seededSelected);
    }
    setReadyKeys(nextReady);
    setDraftContextByBrand(nextContexts);
    if (leynaSeeded) setProjectCacheTick((n) => n + 1);

    // Reprendre à la première marque non skip / sans sélection (outreach)
    // ou sans brouillon (indiv — talent déjà sélectionné).
    // Si tout est déjà rédigé (ex. « Ouvrir » Longchamp prêt) → index 0.
    const startIdx = brandsWithCache.findIndex((b) => {
      if (skip.has(b.groupKey)) return false;
      if (lockedTalentId) return !nextDrafts[b.groupKey];
      if (nextDrafts[b.groupKey]) return false;
      const sel = nextSel[b.groupKey] || [];
      return sel.length === 0;
    });
    setIndex(startIdx >= 0 ? startIdx : 0);
    // « Ouvrir » sur mail déjà prêt → rester en casting pour voir l’aperçu tout de suite
    // (évite l’écran review vide si un job marché reprend en fond).
    if (Object.keys(nextDrafts).length > 0) {
      const allReady =
        brands.filter((b) => pitchNamesForBrand(b).length > 0).length > 0 &&
        brands
          .filter((b) => pitchNamesForBrand(b).length > 0)
          .every((b) => nextDrafts[b.groupKey]);
      if (allReady) setPhase("casting");
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps -- snapshot à l’open

  // Après reload targets (job serveur fini), hydrate brouillons + « Prêt à contrôler ».
  // Important : un placeholder chatVps (subject/body vides) ne doit PAS bloquer le vrai mail.
  useEffect(() => {
    if (!open) return;
    const readyFromTargets: string[] = [];
    let leynaHydrated = false;
    setLocalDrafts((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const b of brands) {
        const pitch = defaultPitchBrand(b);
        const snapRow = b.targets.find(
          (t) =>
            t.castingResearchSnapshot?.chatVps ||
            t.castingResearchSnapshot?.leynaExchange
        );
        const snap = snapRow?.castingResearchSnapshot?.chatVps || null;
        const snapLeyna = snapRow?.castingResearchSnapshot?.leynaExchange || null;
        if (snapLeyna && pitch) {
          cacheOutreachLeynaExchangeMarkets(viewCacheMarkets, pitch, snapLeyna);
          leynaHydrated = true;
        }
        const existing = b.targets.find(
          (t) =>
            (t.draftSubject || "").trim() && (t.draftBodyHtml || "").trim()
        );
        if (existing) {
          const subject = String(existing.draftSubject || "").trim();
          const bodyHtml = String(existing.draftBodyHtml || "").trim();
          const cur = next[b.groupKey];
          const needsBody =
            !cur ||
            !(cur.subject || "").trim() ||
            !(cur.bodyHtml || "").trim();
          if (needsBody) {
            next[b.groupKey] = {
              subject,
              bodyHtml,
              chatVps: snap || cur?.chatVps || null,
            };
            changed = true;
          } else if (cur && !cur.chatVps && snap) {
            next[b.groupKey] = { ...cur, chatVps: snap };
            changed = true;
          }
          readyFromTargets.push(b.groupKey);
          continue;
        }
        if (snap) {
          const cur = next[b.groupKey];
          if (cur && !cur.chatVps) {
            next[b.groupKey] = { ...cur, chatVps: snap };
            changed = true;
          }
        }
      }
      return changed ? next : prev;
    });
    if (leynaHydrated) setProjectCacheTick((n) => n + 1);
    if (readyFromTargets.length > 0) {
      setReadyKeys((prev) => {
        const next = new Set(prev);
        let changed = false;
        for (const k of readyFromTargets) {
          if (!next.has(k)) {
            next.add(k);
            changed = true;
          }
        }
        return changed ? Array.from(next) : prev;
      });
    }
  }, [open, brands, viewCacheMarkets]);

  // Charge le presskit selon le marché (pas en mode projet).
  useEffect(() => {
    if (!open || isProjectMode) return;
    let cancelled = false;
    setLoadingTalents(true);
    setTalentsError(null);
    const q =
      talentMarket === "BOTH"
        ? "presskit=true&market=FR"
        : `presskit=true&market=${talentMarket}`;
    fetch(`/api/talents?${q}`, { credentials: "include" })
      .then(async (res) => {
        if (!res.ok) {
          const j = await res.json().catch(() => ({}));
          throw new Error(
            typeof j.message === "string"
              ? j.message
              : "Chargement des talents impossible."
          );
        }
        return res.json();
      })
      .then((data: { talents?: PresskitTalent[] }) => {
        if (cancelled) return;
        const allRaw = Array.isArray(data.talents) ? data.talents : [];
        const all =
          talentMarket === "BENELUX"
            ? allRaw.filter(
                (t) =>
                  t.pays == null ||
                  String(t.pays).trim() === "" ||
                  isBelgianPays(t.pays)
              )
            : allRaw;
        setTalents(all);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setTalentsError(
            e instanceof Error ? e.message : "Erreur réseau talents."
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingTalents(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, talentMarket]);

  const current = activeWizardBrands[index] || null;

  // Index collé au lot actif (mails prêts retirés au fil de l’eau).
  useEffect(() => {
    if (!open) return;
    if (activeWizardBrands.length === 0) {
      if (index !== 0) setIndex(0);
      return;
    }
    if (index >= activeWizardBrands.length) {
      setIndex(activeWizardBrands.length - 1);
    }
  }, [open, activeWizardBrands, index]);

  // Lot déjà 100 % prêt (ex. « Ouvrir » Karl) → rester sur l’aperçu mail + Leyna.
  useEffect(() => {
    if (!open || !lotAlreadyReady) return;
    if (phase !== "casting") setPhase("casting");
  }, [open, lotAlreadyReady, phase]);

  // Plus aucune marque à caster → écran review (job Contabo peut continuer).
  // Sauf lot déjà prêt : on garde le casting pour voir le brouillon.
  useEffect(() => {
    if (!open) return;
    if (lotAlreadyReady) return;
    if (activeWizardBrands.length > 0) return;
    if (!(serverDraftRunning || fitRunning)) return;
    if (phase === "casting" || phase === "writing") setPhase("review");
  }, [
    open,
    lotAlreadyReady,
    activeWizardBrands.length,
    serverDraftRunning,
    fitRunning,
    phase,
  ]);

  useEffect(() => {
    setExpandedFitId(null);
  }, [index, current?.groupKey]);

  // Poll verrou outreach (FR/BE/Contabo). INDIV / PROJECT = file isolée,
  // pas Contabo → pas de grillage depuis ce poll.
  useEffect(() => {
    if (!open || lockedTalentId || isProjectMode) {
      setGlobalWizardBusy(null);
      return;
    }
    let cancelled = false;
    const tick = async () => {
      try {
        const res = await fetch(
          `/api/casting/roster-fit-jobs?market=${encodeURIComponent(fitMarketKey)}`,
          { credentials: "include" }
        );
        if (!res.ok || cancelled) return;
        const data = (await res.json().catch(() => ({}))) as {
          wizardBusy?: {
            kind: "fit" | "outreach";
            id: string;
            label: string;
          } | null;
        };
        if (cancelled) return;
        const busy = data.wizardBusy || null;
        // Notre job local → Arrêter OK, pas un verrou « ailleurs ».
        const ownId = fitJobIdRef.current || serverDraftJobIdRef.current;
        if (ownId && busy?.id === ownId) {
          setGlobalWizardBusy(null);
          return;
        }
        if (fitJobIdRef.current || serverDraftJobIdRef.current) {
          setGlobalWizardBusy(null);
          return;
        }
        setGlobalWizardBusy(busy);
      } catch {
        /* soft */
      }
    };
    void tick();
    const id = setInterval(() => void tick(), 4_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [open, lockedTalentId, isProjectMode, fitMarketKey]);

  useEffect(() => {
    setContactFormOpen(false);
    setContactDraft({ firstname: "", lastname: "", email: "", role: "" });
    setCrmHits([]);
    setCrmSearching(false);
    setCrmSearched(false);
    setContactSaving(false);
  }, [current?.groupKey]);

  const searchWizardCrmContacts = useCallback(async () => {
    if (!current) return;
    const brand = (current.company || "").trim();
    if (!brand) return;
    setCrmSearching(true);
    setCrmSearched(false);
    try {
      const includeBe =
        mode === "project" || readBothMarkets || market === "BENELUX"
          ? "&includeBenelux=1"
          : "";
      const res = await fetch(
        `/api/marques/contacts?brand=${encodeURIComponent(
          brand
        )}${includeBe}&includeExcluded=1`,
        { credentials: "include" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data.error === "string"
            ? data.error
            : "Recherche contacts impossible."
        );
      }
      const rows = Array.isArray(data.contacts) ? data.contacts : [];
      setCrmHits(
        rows
          .map(
            (c: {
              id?: string;
              firstname?: string;
              lastname?: string;
              email?: string;
              role?: string;
              market?: string;
            }) => {
              const raw = String(c.market || "").toUpperCase();
              const hitMarket =
                raw === "BENELUX" || raw === "BOTH"
                  ? ("BENELUX" as const)
                  : ("FR" as const);
              return {
                id: String(c.id || c.email || Math.random()),
                firstname: String(c.firstname || "").trim(),
                lastname: String(c.lastname || "").trim(),
                email: String(c.email || "").trim(),
                role: String(c.role || "").trim(),
                market: hitMarket,
              };
            }
          )
          .filter((c: WizardCrmHit) =>
            market === "BENELUX" && !readBothMarkets
              ? c.market === "BENELUX"
              : true
          )
      );
      setCrmSearched(true);
    } catch (e) {
      onFlash?.(
        "error",
        e instanceof Error ? e.message : "Recherche contacts impossible."
      );
      setCrmHits([]);
      setCrmSearched(true);
    } finally {
      setCrmSearching(false);
    }
  }, [current, market, mode, onFlash, readBothMarkets]);

  const appendContactToBrand = useCallback(
    (
      groupKey: string,
      contact: {
        firstname: string;
        lastname: string;
        email: string;
        role?: string;
        market?: "FR" | "BENELUX";
      }
    ) => {
      const email = contact.email.trim().toLowerCase();
      const brand = brands.find((b) => b.groupKey === groupKey);
      const fromEmail =
        brand?.targets.find((t) => t.fromEmail)?.fromEmail || null;
      const snap =
        brand?.targets.find((t) => t.castingResearchSnapshot)
          ?.castingResearchSnapshot || null;
      const nextTarget: OutreachCastingTargetRef = {
        id: `${groupKey}-${email}`,
        contactMissionId: groupKey,
        marqueId: brand?.targets.find((t) => t.marqueId)?.marqueId || null,
        firstname: contact.firstname,
        lastname: contact.lastname,
        email,
        language: "fr",
        market: contact.market === "BENELUX" ? "BENELUX" : "FR",
        draftSubject: null,
        draftBodyHtml: null,
        fromEmail,
        castingResearchSnapshot: snap,
      };
      setExtraTargetsByBrand((prev) => {
        const cur = prev[groupKey] || [];
        if (
          cur.some(
            (t) =>
              String(t.email || "")
                .trim()
                .toLowerCase() === email
          )
        ) {
          return prev;
        }
        return { ...prev, [groupKey]: [...cur, nextTarget] };
      });
      setSelectedEmailsByBrand((prev) => {
        const cur = prev[groupKey] || [];
        if (cur.map((e) => e.toLowerCase()).includes(email)) return prev;
        return { ...prev, [groupKey]: [...cur, email] };
      });
      setActiveRecipientByBrand((prev) => ({
        ...prev,
        [groupKey]: email,
      }));
    },
    [brands]
  );

  const saveWizardContact = useCallback(async () => {
    if (!current || !onAddContact) return;
    const firstname = contactDraft.firstname.trim();
    const lastname = contactDraft.lastname.trim();
    const email = contactDraft.email.trim().toLowerCase();
    const role = contactDraft.role.trim();
    if (!firstname || !email.includes("@")) {
      onFlash?.("error", "Prénom et email valides requis.");
      return;
    }
    setContactSaving(true);
    try {
      await onAddContact(current.groupKey, {
        firstname,
        lastname,
        email,
        ...(role ? { role } : {}),
      });
      appendContactToBrand(current.groupKey, {
        firstname,
        lastname,
        email,
        ...(role ? { role } : {}),
      });
      setContactDraft({ firstname: "", lastname: "", email: "", role: "" });
      setContactFormOpen(false);
      setCrmHits([]);
      setCrmSearched(false);
      onFlash?.(
        "success",
        role
          ? `Contact ajouté · ${firstname}${lastname ? ` ${lastname}` : ""} (${role})`
          : `Contact ajouté · ${firstname}${lastname ? ` ${lastname}` : ""}`
      );
    } catch (e) {
      onFlash?.(
        "error",
        e instanceof Error ? e.message : "Ajout du contact impossible."
      );
    } finally {
      setContactSaving(false);
    }
  }, [appendContactToBrand, contactDraft, current, onAddContact, onFlash]);

  const requestEnrichissementFromWizard = useCallback(async () => {
    if (!current || !onRequestEnrichissement) return;
    setEnrichBusy(true);
    try {
      await onRequestEnrichissement(current.groupKey);
    } catch (e) {
      onFlash?.(
        "error",
        e instanceof Error ? e.message : "Enrichissement impossible."
      );
    } finally {
      setEnrichBusy(false);
    }
  }, [current, onFlash, onRequestEnrichissement]);

  const currentPitch = useMemo(() => {
    if (!current) return "";
    return (
      pitchOverride[current.groupKey] ||
      defaultPitchBrand(current)
    );
  }, [current, pitchOverride]);

  const currentBrief = useMemo((): OutreachCachedBrandResearch | null => {
    if (!current || !currentPitch) return null;
    if (lockedTalentId) {
      const indiv = lookupIndivBrandCache(
        indivBrandCache,
        currentPitch,
        current.company,
        ...(current.coveredBrands || [])
      ) as IndivCachedBrandResearch | null;
      return indiv;
    }
    if (isProjectMode) {
      return (
        lookupOutreachBrandCache(
          projectBrandCache,
          currentPitch,
          current.company,
          ...(current.coveredBrands || [])
        ) ||
        lookupOutreachBrandCache(
          brandCache,
          currentPitch,
          current.company,
          ...(current.coveredBrands || [])
        )
      );
    }
    return lookupOutreachBrandCache(
      brandCache,
      currentPitch,
      current.company,
      ...(current.coveredBrands || [])
    );
  }, [
    current,
    currentPitch,
    brandCache,
    projectBrandCache,
    lockedTalentId,
    indivBrandCache,
    isProjectMode,
  ]);

  const currentLeyna = useMemo((): OutreachCachedLeynaExchange | null => {
    if (!current || !currentPitch) return null;
    if (lockedTalentId) {
      return (lookupIndivBrandCache(
        loadIndivLeynaExchangeCache(lockedTalentId),
        currentPitch,
        current.company,
        ...(current.coveredBrands || [])
      ) as OutreachCachedLeynaExchange | null);
    }
    const fromCache = isProjectMode
      ? lookupOutreachBrandCache(
          projectLeynaCache,
          currentPitch,
          current.company,
          ...(current.coveredBrands || [])
        ) ||
        lookupOutreachBrandCache(
          leynaCache,
          currentPitch,
          current.company,
          ...(current.coveredBrands || [])
        )
      : lookupOutreachBrandCache(
          leynaCache,
          currentPitch,
          current.company,
          ...(current.coveredBrands || [])
        );
    if (fromCache) return fromCache;
    // Fallback snapshot cible (après reset cache / job annulé post-scan).
    const fromSnap = current.targets.find(
      (t) => t.castingResearchSnapshot?.leynaExchange
    )?.castingResearchSnapshot?.leynaExchange;
    return fromSnap || null;
  }, [
    current,
    currentPitch,
    lockedTalentId,
    isProjectMode,
    projectLeynaCache,
    leynaCache,
    projectCacheTick,
  ]);

  const currentDraft = useMemo(() => {
    if (!current) return null;
    const local = localDrafts[current.groupKey];
    if (
      String(local?.subject || "").trim() &&
      String(local?.bodyHtml || "").trim()
    ) {
      return local;
    }
    // Fallback Neon / targets (Ouvrir sur marque Prêt si localDrafts pas encore hydraté)
    const t = current.targets.find(
      (x) =>
        Boolean((x.draftSubject || "").trim()) &&
        Boolean((x.draftBodyHtml || "").trim())
    );
    if (!t) return null;
    return {
      subject: String(t.draftSubject || "").trim(),
      bodyHtml: String(t.draftBodyHtml || "").trim(),
      chatVps: t.castingResearchSnapshot?.chatVps || null,
    };
  }, [current, localDrafts]);

  /** Snapshot Commercial Intelligence (persisté sur la mission — pas de re-run à l’ouverture). */
  const currentCommercialIntel = useMemo((): CommercialIntelSnap | null => {
    if (!current) return null;
    const fromTarget = current.targets.find(
      (t) => t.castingResearchSnapshot?.commercialIntelligence
    )?.castingResearchSnapshot?.commercialIntelligence;
    return (fromTarget as CommercialIntelSnap) || null;
  }, [current, localDrafts, projectCacheTick]);

  /** INDIV : toujours l’onglet Rédaction (plus de Research / CI). */
  useEffect(() => {
    if (!isIndivMode || !current) return;
    const key = current.groupKey;
    if (indivBrandKeyRef.current === key) return;
    indivBrandKeyRef.current = key;
    setIndivStep("compose");
  }, [isIndivMode, current]);

  useEffect(() => {
    if (!isIndivMode) return;
    setIndivStep("compose");
  }, [isIndivMode, currentDraft?.subject, currentDraft?.bodyHtml]);

  /** Findings Leyna / notes issus de la rédaction (pas le scan Gmail optionnel). */
  const currentChatVps = useMemo((): OutreachChatVpsRecap | null => {
    if (!current) return null;
    const fromDraft = localDrafts[current.groupKey]?.chatVps;
    if (fromDraft && (fromDraft.notes || fromDraft.historySummary)) {
      return fromDraft;
    }
    const fromSnap = current.targets.find(
      (t) => t.castingResearchSnapshot?.chatVps
    )?.castingResearchSnapshot?.chatVps;
    return fromSnap || null;
  }, [current, localDrafts]);

  const currentSelected = useMemo(() => {
    if (!current) return new Set<string>();
    return new Set(selectedByBrand[current.groupKey] || []);
  }, [current, selectedByBrand]);

  const castingProgress = useMemo(() => {
    let done = 0;
    for (const b of brandsWithCache) {
      if (skipped.has(b.groupKey)) {
        done += 1;
        continue;
      }
      // Indiv / projet : talents figés → on compte les mails rédigés.
      if (isIndivMode || isProjectMode) {
        if (localDrafts[b.groupKey] || readyKeys.includes(b.groupKey)) {
          done += 1;
        }
        continue;
      }
      if ((selectedByBrand[b.groupKey] || []).length > 0) done += 1;
    }
    return { done, total: brandsWithCache.length };
  }, [
    brandsWithCache,
    skipped,
    selectedByBrand,
    isIndivMode,
    isProjectMode,
    localDrafts,
    readyKeys,
  ]);

  const skipStorageKey = isProjectMode && campaignId
    ? `project:${campaignId}`
    : isIndivMode
      ? `indiv:${lockedTalentId}`
      : market;

  const writableBrands = useMemo(
    () =>
      brandsWithCache.filter(
        (b) =>
          !skipped.has(b.groupKey) &&
          (selectedByBrand[b.groupKey] || []).length > 0
      ),
    [brandsWithCache, skipped, selectedByBrand]
  );

  const persistSelection = useCallback(
    (brand: OutreachCastingBrand, pitch: string, ids: string[]) => {
      const markets = outreachCacheMarketsForContact({
        pipeline: brand.pipeline || market,
        alsoInSiblingMarket: brand.alsoInSiblingMarket || readBothMarkets,
      });
      if (pitch) cacheOutreachSelectedTalentsMarkets(markets, pitch, ids);
    },
    [market, readBothMarkets]
  );

  const toggleTalent = useCallback(
    (talentId: string) => {
      if (!current) return;
      // Mode indiv : talent figé.
      if (lockedTalentId || isProjectMode) return;
      setSelectedByBrand((prev) => {
        const cur = new Set(prev[current.groupKey] || []);
        if (cur.has(talentId)) cur.delete(talentId);
        else {
          if (cur.size >= 8) return prev;
          cur.add(talentId);
        }
        const ids = Array.from(cur);
        persistSelection(current, currentPitch, ids);
        return { ...prev, [current.groupKey]: ids };
      });
    },
    [current, currentPitch, persistSelection, lockedTalentId, isProjectMode]
  );

  const goNext = useCallback(() => {
    if (!current) return;
    const ids = selectedByBrand[current.groupKey] || [];
    if (ids.length === 0) {
      onFlash?.("error", "Sélectionne au moins un talent, ou passe la marque.");
      return;
    }
    if (index < activeWizardBrands.length - 1) {
      setIndex((i) => i + 1);
    } else {
      setPhase("review");
      onFlash?.(
        "success",
        `Casting terminé (${writableBrands.length} marque${writableBrands.length > 1 ? "s" : ""}). Lance « Rédiger ».`
      );
    }
  }, [
    current,
    selectedByBrand,
    index,
    activeWizardBrands.length,
    writableBrands.length,
    onFlash,
  ]);

  const skipBrand = useCallback(() => {
    if (!current) return;
    setSkipped((prev) => {
      const next = new Set(prev);
      next.add(current.groupKey);
      saveSkipSet(
        skipStorageKey,
        isProjectMode || isIndivMode ? false : readBothMarkets,
        next
      );
      return next;
    });
    if (index < activeWizardBrands.length - 1) {
      setIndex((i) => i + 1);
    } else {
      setPhase("review");
    }
  }, [
    current,
    index,
    activeWizardBrands.length,
    skipStorageKey,
    isProjectMode,
    isIndivMode,
    readBothMarkets,
  ]);

  const unskipAndEdit = useCallback(
    (groupKey: string) => {
      setSkipped((prev) => {
        const next = new Set(prev);
        next.delete(groupKey);
        saveSkipSet(
          skipStorageKey,
          isProjectMode || isIndivMode ? false : readBothMarkets,
          next
        );
        return next;
      });
      const idx = activeWizardBrands.findIndex((b) => b.groupKey === groupKey);
      if (idx >= 0) {
        setIndex(idx);
        setPhase("casting");
      }
    },
    [
      activeWizardBrands,
      skipStorageKey,
      isProjectMode,
      isIndivMode,
      readBothMarkets,
    ]
  );

  const currentFits = useMemo(() => {
    if (!current) return {} as Record<string, OutreachCachedRosterFitItem>;
    return fitByBrand[current.groupKey] || {};
  }, [current, fitByBrand]);

  const sortedTalents = useMemo(() => {
    const base = isProjectMode
      ? (() => {
          const ids = new Set(
            (current ? selectedByBrand[current.groupKey] : null) ||
              (allowedTalents || []).map((t) => t.id)
          );
          return talents.filter((t) => ids.has(t.id));
        })()
      : lockedTalentId
        ? talents.filter((t) => t.id === lockedTalentId)
        : talents;
    const hasFits = Object.keys(currentFits).length > 0;
    if (!hasFits) return base;
    return [...base].sort((a, b) => {
      const fa = currentFits[a.id];
      const fb = currentFits[b.id];
      const ra = fa?.recommended ? 1 : 0;
      const rb = fb?.recommended ? 1 : 0;
      if (ra !== rb) return rb - ra;
      return (fb?.fitScore || 0) - (fa?.fitScore || 0);
    });
  }, [
    talents,
    currentFits,
    lockedTalentId,
    isProjectMode,
    current,
    selectedByBrand,
    allowedTalents,
  ]);

  // Projet : roster = talents campagne (pas le presskit).
  useEffect(() => {
    if (!open || !isProjectMode) return;
    if (!allowedTalents || allowedTalents.length === 0) return;
    setTalents(allowedTalents);
    setLoadingTalents(false);
    setTalentsError(null);
  }, [open, isProjectMode, allowedTalents]);

  // Indiv temporaire (projet) : seed le talent campagne tout de suite.
  useEffect(() => {
    if (!open || !isIndivMode || isProjectMode) return;
    if (!allowedTalents || allowedTalents.length === 0) return;
    setTalents((prev) => {
      const byId = new Map(prev.map((t) => [t.id, t]));
      for (const t of allowedTalents) {
        if (!byId.has(t.id)) byId.set(t.id, t);
      }
      return Array.from(byId.values());
    });
    setLoadingTalents(false);
  }, [open, isIndivMode, isProjectMode, allowedTalents]);

  // Indiv : si le talent n’est pas dans le presskit marché, on le charge à part.
  useEffect(() => {
    if (!open || !lockedTalentId || isProjectMode) return;
    if (talents.some((t) => t.id === lockedTalentId)) return;
    let cancelled = false;
    fetch(`/api/talents/${encodeURIComponent(lockedTalentId)}`, {
      credentials: "include",
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return;
        const t = data.talent || data;
        if (!t?.id || cancelled) return;
        const stats = t.stats || {};
        const niches = Array.isArray(t.niches)
          ? t.niches.map((n: unknown) => String(n || "").trim()).filter(Boolean)
          : [];
        setTalents((prev) => {
          if (prev.some((x) => x.id === lockedTalentId)) return prev;
          return [
            {
              id: String(t.id),
              prenom: String(t.prenom || ""),
              nom: String(t.nom || ""),
              photo: t.photoUrl || t.photo || null,
              pays: t.pays || null,
              niches,
              instagram: t.instagram || null,
              igFollowers: Number(stats.igFollowers || 0) || 0,
              igEngagement: Number(stats.igEngagement || 0) || 0,
              ttFollowers: Number(stats.ttFollowers || 0) || 0,
              ttEngagement: Number(stats.ttEngagement || 0) || 0,
            },
            ...prev,
          ];
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, lockedTalentId, talents]);

  const brandsMissingFit = useMemo(() => {
    return brandsWithCache.filter((b) => {
      if (skipped.has(b.groupKey)) return false;
      const map = fitByBrand[b.groupKey];
      return !map || Object.keys(map).length === 0;
    });
  }, [brandsWithCache, skipped, fitByBrand]);

  const hasBrandBrief = useCallback(
    (brandResearch?: OutreachCachedBrandResearch | null) =>
      Boolean(
        brandResearch &&
          (brandResearch.newProducts ||
            brandResearch.brandPositioning ||
            brandResearch.influenceStrategy ||
            brandResearch.recentCampaigns ||
            brandResearch.availabilityFrEu)
      ),
    []
  );

  /** Dès que l’AI a fini la marque → cache UI tout de suite (sans attendre le fit). */
  const applyBrandResearchLive = useCallback(
    (
      groupKey: string,
      brandName: string,
      company: string | null | undefined,
      brandResearch?: OutreachCachedBrandResearch | null
    ) => {
      if (!hasBrandBrief(brandResearch) || !brandResearch) return;
      if (appliedBrandResearchRef.current.has(groupKey)) return;
      appliedBrandResearchRef.current.add(groupKey);
      const brand = brandsWithCache.find((b) => b.groupKey === groupKey);
      const pitch =
        (brand && (pitchOverride[brand.groupKey] || defaultPitchBrand(brand))) ||
        brandName;
      const markets = outreachCacheMarketsForContact({
        pipeline: brand?.pipeline || market,
        alsoInSiblingMarket:
          brand?.alsoInSiblingMarket || readBothMarkets,
      });
      if (lockedTalentId) {
        cacheIndivBrandResearch(
          lockedTalentId,
          pitch || company || brandName,
          brandResearch as IndivCachedBrandResearch
        );
        setIndivCacheTick((n) => n + 1);
      } else {
        cacheOutreachBrandResearchMarkets(
          markets,
          pitch || company || brandName,
          brandResearch
        );
      }
      setBrandPrepCurrent("");
      setProjectCacheTick((n) => n + 1);
    },
    [
      hasBrandBrief,
      brandsWithCache,
      pitchOverride,
      market,
      readBothMarkets,
      lockedTalentId,
    ]
  );

  const applyJobBrandResult = useCallback(
    (
      groupKey: string,
      brandName: string,
      company: string | null | undefined,
      list: OutreachCachedRosterFitItem[],
      brandResearch?: OutreachCachedBrandResearch | null
    ) => {
      if (appliedFitBrandsRef.current.has(groupKey)) return;
      appliedFitBrandsRef.current.add(groupKey);

      const brand = brandsWithCache.find((b) => b.groupKey === groupKey);
      const pitch =
        (brand && (pitchOverride[brand.groupKey] || defaultPitchBrand(brand))) ||
        brandName;
      const markets = outreachCacheMarketsForContact({
        pipeline: brand?.pipeline || market,
        alsoInSiblingMarket:
          brand?.alsoInSiblingMarket || readBothMarkets,
      });
      cacheOutreachRosterFitMarkets(markets, pitch, list);
      applyBrandResearchLive(groupKey, brandName, company, brandResearch);

      const map: Record<string, OutreachCachedRosterFitItem> = {};
      for (const f of list) {
        if (f?.talentId) map[f.talentId] = f;
      }
      // Sync refs tout de suite (sinon startOutreach lit encore l’ancienne sélection).
      fitByBrandRef.current = {
        ...fitByBrandRef.current,
        [groupKey]: map,
      };
      setFitByBrand((prev) => ({ ...prev, [groupKey]: map }));

      if (brand) {
        const picks = lockedTalentId
          ? [lockedTalentId]
          : autoPickRecommended(list, 8);
        if (picks.length > 0) {
          persistSelection(brand, pitch, picks);
          selectedByBrandRef.current = {
            ...selectedByBrandRef.current,
            [groupKey]: picks,
          };
          setSelectedByBrand((prev) => ({ ...prev, [groupKey]: picks }));
        }
      }
    },
    [
      brandsWithCache,
      pitchOverride,
      market,
      readBothMarkets,
      persistSelection,
      lockedTalentId,
      applyBrandResearchLive,
    ]
  );

  const stopFitPoll = useCallback(() => {
    if (fitPollRef.current) {
      clearInterval(fitPollRef.current);
      fitPollRef.current = null;
    }
  }, []);

  const pollFitJob = useCallback(
    async (jobId: string) => {
      try {
        if (userStoppedCastingRef.current) {
          stopFitPoll();
          setFitRunning(false);
          return;
        }
        const res = await fetch(`/api/casting/roster-fit-jobs/${jobId}`, {
          credentials: "include",
        });
        const data = (await res.json().catch(() => ({}))) as {
          status?: string;
          cancelRequested?: boolean;
          completed?: number;
          failed?: number;
          totalBrands?: number;
          currentBrandName?: string | null;
          brands?: Array<{
            groupKey: string;
            brandName: string;
            company?: string | null;
            status: string;
            brandResearch?: OutreachCachedBrandResearch | null;
            talents?: OutreachCachedRosterFitItem[];
          }>;
          error?: string;
        };
        if (!res.ok) return;

        if (userStoppedCastingRef.current || data.cancelRequested) {
          stopFitPoll();
          setFitRunning(false);
          setFitJobId(null);
          return;
        }

        setFitDone(Number(data.completed || 0) + Number(data.failed || 0));
        setFitFailed(Number(data.failed || 0));
        setFitTotal(Number(data.totalBrands || 0));
        setFitCurrent(data.currentBrandName || "");
        if (/AI\s*·\s*Analyse marque/i.test(String(data.currentBrandName || ""))) {
          setBrandPrepCurrent(
            String(data.currentBrandName || "")
              .replace(/^AI\s*·\s*Analyse marque\s*·\s*/i, "")
              .trim() || data.currentBrandName || ""
          );
        } else if (
          /AI\s*·\s*Fit/i.test(String(data.currentBrandName || ""))
        ) {
          setBrandPrepCurrent("");
        }

        for (const b of data.brands || []) {
          // Analyse marque prête → noter tout de suite dans l’app (avant la fin du fit).
          if (b.status === "running" && hasBrandBrief(b.brandResearch)) {
            applyBrandResearchLive(
              b.groupKey,
              b.brandName,
              b.company,
              b.brandResearch
            );
          }
          if (b.status === "done" && Array.isArray(b.talents) && b.talents.length) {
            applyJobBrandResult(
              b.groupKey,
              b.brandName,
              b.company,
              b.talents,
              b.brandResearch
            );
            if (
              userStoppedCastingRef.current ||
              !autoWriteAfterFitRef.current
            )
              continue;
            const hasDraft =
              Boolean(localDraftsRef.current[b.groupKey]) ||
              readyKeysRef.current.includes(b.groupKey);
            if (hasDraft || autoWriteDoneKeysRef.current.has(b.groupKey)) {
              continue;
            }
            // File serveur dès que le fit marque est OK (pas attendre la fin du lot).
            if (!serverDraftQueuedRef.current.has(b.groupKey)) {
              // Toujours les OUI frais du job — pas une sélection cache obsolète.
              const picks = lockedTalentId
                ? [lockedTalentId]
                : autoPickRecommended(b.talents, 8);
              if (picks.length === 0) continue;
              selectedByBrandRef.current = {
                ...selectedByBrandRef.current,
                [b.groupKey]: picks,
              };
              setSelectedByBrand((prev) => ({
                ...prev,
                [b.groupKey]: picks,
              }));
              pendingServerDraftKeysRef.current.add(b.groupKey);
              try {
                const storageKey = lockedTalentId
                  ? `casting-indiv-pending-draft:${lockedTalentId}`
                  : `casting-outreach-pending-draft:${fitMarketKey}`;
                sessionStorage.setItem(
                  storageKey,
                  JSON.stringify(
                    Array.from(pendingServerDraftKeysRef.current)
                  )
                );
              } catch {
                /* ignore */
              }
              if (lockedTalentId) {
                startIndivServerDraftRef.current([b.groupKey]);
              } else {
                startOutreachServerDraftRef.current([b.groupKey], {
                  [b.groupKey]: picks,
                });
              }
            }
          }
        }

        const terminal = ["completed", "failed", "cancelled"].includes(
          String(data.status || "")
        );
        if (terminal) {
          stopFitPoll();
          setFitRunning(false);
          setBrandPrepCurrent("");
          setFitJobId(null);
          fitJobIdRef.current = null;
          const ok = Number(data.completed || 0);
          const fail = Number(data.failed || 0);
          if (data.status === "cancelled") {
            onFlash?.(
              "error",
              `Analyse casting arrêtée (${ok} OK${fail ? `, ${fail} échec(s)` : ""}).`
            );
          } else {
            const leftoverTalentIds: Record<string, string[]> = {};
            if (autoWriteAfterFitRef.current) {
              for (const b of data.brands || []) {
                if (b.status !== "done" || !Array.isArray(b.talents)) continue;
                const hasDraft =
                  Boolean(localDraftsRef.current[b.groupKey]) ||
                  readyKeysRef.current.includes(b.groupKey);
                if (
                  hasDraft ||
                  autoWriteDoneKeysRef.current.has(b.groupKey) ||
                  serverDraftQueuedRef.current.has(b.groupKey)
                ) {
                  continue;
                }
                const picks = lockedTalentId
                  ? [lockedTalentId]
                  : autoPickRecommended(b.talents, 8);
                if (picks.length === 0) continue;
                selectedByBrandRef.current = {
                  ...selectedByBrandRef.current,
                  [b.groupKey]: picks,
                };
                setSelectedByBrand((prev) => ({
                  ...prev,
                  [b.groupKey]: picks,
                }));
                pendingServerDraftKeysRef.current.add(b.groupKey);
                leftoverTalentIds[b.groupKey] = picks;
              }
            }
            const pendingDraft = pendingServerDraftKeysRef.current.size;
            onFlash?.(
              fail > 0 && ok === 0 ? "error" : "success",
              ok > 0
                ? `Casting analysé · ${ok} marque${ok > 1 ? "s" : ""}${
                    fail ? ` · ${fail} échec(s)` : ""
                  }${
                    autoWriteAfterFitRef.current && pendingDraft > 0
                      ? " · rédaction lancée (tu peux quitter)."
                      : autoWriteAfterFitRef.current
                        ? " · aucun OUI casting → pas de rédaction auto."
                        : ". Vérifie les OUI puis rédige."
                  }`
                : "Analyse casting échouée — réessaie."
            );
            if (autoWriteAfterFitRef.current && pendingDraft > 0) {
              if (lockedTalentId) {
                startIndivServerDraftRef.current(
                  Array.from(pendingServerDraftKeysRef.current)
                );
              } else {
                startOutreachServerDraftRef.current(
                  Array.from(pendingServerDraftKeysRef.current),
                  leftoverTalentIds
                );
              }
            }
          }
        }
      } catch (e) {
        console.error("[outreach-casting] poll job:", e);
      }
    },
    [
      applyJobBrandResult,
      applyBrandResearchLive,
      hasBrandBrief,
      stopFitPoll,
      onFlash,
      lockedTalentId,
      fitMarketKey,
    ]
  );

  const startFitPoll = useCallback(
    (jobId: string) => {
      // Ne PAS reset userStopped ici : sinon une reprise auto après Arrêter
      // réarme le casting. Le reset se fait uniquement au clic « Analyser ».
      if (userStoppedCastingRef.current) return;
      stopFitPoll();
      setFitJobId(jobId);
      fitJobIdRef.current = jobId;
      setFitRunning(true);
      void pollFitJob(jobId);
      fitPollRef.current = setInterval(() => {
        void pollFitJob(jobId);
      }, 3000);
    },
    [stopFitPoll, pollFitJob]
  );

  // Reprend le job fit actif (FR / BENELUX / BOTH / INDIV:talentId).
  useEffect(() => {
    if (!open) return;
    // « Ouvrir » sur mail déjà prêt : ne pas coller le fit marché (ex. 14/83).
    if (lotAlreadyReady) return;
    let cancelled = false;
    const marketKey = fitMarketKey;
    void (async () => {
      try {
        const res = await fetch(
          `/api/casting/roster-fit-jobs?market=${encodeURIComponent(marketKey)}`,
          { credentials: "include" }
        );
        const data = (await res.json().catch(() => ({}))) as {
          active?: {
            id: string;
            status: string;
            market?: string;
            totalBrands?: number;
            completed?: number;
            failed?: number;
            currentBrandName?: string | null;
          } | null;
          jobs?: Array<{
            id: string;
            status: string;
            market?: string;
            totalBrands?: number;
            completed?: number;
            failed?: number;
            currentBrandName?: string | null;
          }>;
        };
        if (cancelled || !res.ok || userStoppedCastingRef.current) return;
        const match =
          (data.jobs || []).find(
            (j) =>
              j.market === marketKey &&
              ["pending", "running"].includes(j.status)
          ) ||
          (data.active &&
          data.active.market === marketKey &&
          ["pending", "running"].includes(data.active.status)
            ? data.active
            : null);
        if (!match?.id || userStoppedCastingRef.current) return;
        setFitTotal(Number(match.totalBrands || 0));
        setFitDone(
          Number(match.completed || 0) + Number(match.failed || 0)
        );
        setFitFailed(Number(match.failed || 0));
        setFitCurrent(match.currentBrandName || "");
        startFitPoll(match.id);
        onFlash?.(
          "success",
          lockedTalentId
            ? "Job casting indiv repris — tu peux quitter, la rédaction serveur suivra."
            : `Job casting ${marketKey} repris — d’autres marchés peuvent tourner en parallèle.`
        );
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, fitMarketKey, lockedTalentId, lotAlreadyReady]); // eslint-disable-line react-hooks/exhaustive-deps -- snapshot à l’open / market

  useEffect(() => {
    return () => {
      stopFitPoll();
    };
  }, [stopFitPoll]);

  const runRosterFitBatch = useCallback(async () => {
    if (globalWizardBusy) {
      onFlash?.(
        "error",
        `Un casting est déjà en cours (${globalWizardBusy.label}). Arrête-le avant.`
      );
      return;
    }
    if (fitRunning || fitJobId || phase !== "casting") {
      if (fitRunning || fitJobId) {
        onFlash?.(
          "error",
          "Un casting est déjà en cours — arrête-le avant d’en relancer un."
        );
      }
      return;
    }
    userStoppedCastingRef.current = false;
    fitLaunchAbortRef.current?.abort();
    const launchAc = new AbortController();
    fitLaunchAbortRef.current = launchAc;
    if (talents.length === 0) {
      onFlash?.("error", "Roster talents pas encore chargée.");
      return;
    }
    const targets =
      brandsMissingFit.length > 0
        ? brandsMissingFit
        : brandsWithCache.filter((b) => !skipped.has(b.groupKey));
    if (targets.length === 0) {
      onFlash?.("error", "Aucune marque à analyser (tout déjà fait ou skip).");
      return;
    }

    const talentIds = (
      lockedTalentId
        ? [lockedTalentId]
        : talents.map((t) => t.id).filter(Boolean)
    ).slice(0, 30);

    // Outreach : d’abord analyse marque + fit (comme avant), puis Chat
    // (Leyna + mail) via autoWriteAfterFit / case cochée.

    // Garde les fits déjà appliqués SAUF les marques qu’on ré-analyse
    // (sinon applyJobBrandResult no-op → sélection OUI jamais mise à jour).
    const targetKeys = new Set(targets.map((b) => b.groupKey));
    appliedFitBrandsRef.current = new Set(
      Object.keys(fitByBrand).filter(
        (k) =>
          !targetKeys.has(k) &&
          Object.keys(fitByBrand[k] || {}).length > 0
      )
    );
    // Re-analyser → autorise une nouvelle écriture du brief marque en live.
    appliedBrandResearchRef.current = new Set(
      [...appliedBrandResearchRef.current].filter((k) => !targetKeys.has(k))
    );
    setFitRunning(true);
    setFitDone(0);
    setFitTotal(targets.length);
    setFitFailed(0);
    setFitCurrent(targets[0]?.company || "");
    setBrandPrepCurrent("");

    try {
      // Brief optionnel : worker fait analyse marque si manquant (survit / VPS).
      const liveIndivCache = lockedTalentId
        ? loadIndivBrandResearchCache(lockedTalentId)
        : {};
      const emptyBrief: OutreachCachedBrandResearch = {
        recentCampaigns: "",
        newProducts: "",
        availabilityFrEu: "",
        brandPositioning: "",
        influenceStrategy: "",
      };

      const payloadBrands: Array<{
        groupKey: string;
        brandName: string;
        company: string;
        brandResearch: OutreachCachedBrandResearch;
        targetIds?: string[];
        pipeline?: "FR" | "BENELUX";
      }> = [];

      for (const brand of targets) {
        const pitch =
          pitchOverride[brand.groupKey] || defaultPitchBrand(brand);
        const brief = lockedTalentId
          ? ((lookupIndivBrandCache(
              liveIndivCache,
              pitch,
              brand.company,
              ...(brand.coveredBrands || [])
            ) as OutreachCachedBrandResearch | null) || emptyBrief)
          : lookupOutreachBrandCache(
              brandCache,
              pitch,
              brand.company,
              ...(brand.coveredBrands || [])
            ) || emptyBrief;
        // Brief vide OK : worker roster-fit fait l’analyse marque, puis le
        // draft job enchaîne Leyna + rédaction (outreach = indiv).
        payloadBrands.push({
          groupKey: brand.groupKey,
          brandName: pitch || brand.company,
          company: brand.company,
          brandResearch: brief,
          ...(lockedTalentId
            ? {}
            : {
                targetIds: brand.targets.map((t) => t.id).filter(Boolean),
                pipeline:
                  brand.pipeline === "BENELUX" ? "BENELUX" : ("FR" as const),
              }),
        });
      }

      if (payloadBrands.length === 0) {
        throw new Error("Aucune marque à analyser pour ce lot.");
      }

      if (userStoppedCastingRef.current || launchAc.signal.aborted) {
        setFitRunning(false);
        setBrandPrepCurrent("");
        return;
      }

      setFitTotal(payloadBrands.length);
      setFitCurrent(payloadBrands[0]?.brandName || "");

      const res = await fetch("/api/casting/roster-fit-jobs", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        signal: launchAc.signal,
        body: JSON.stringify({
          market: fitMarketKey,
          talentIds,
          brands: payloadBrands,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        jobId?: string;
        parallelActive?: number;
        error?: string;
        message?: string;
        busy?: { kind: "fit" | "outreach"; id: string; label: string };
      };
      if (!res.ok || !data.jobId) {
        if (res.status === 409) {
          if (data.busy) setGlobalWizardBusy(data.busy);
          throw new Error(
            typeof data.error === "string"
              ? data.error
              : "Un casting est déjà en cours — arrête-le avant d’en relancer un."
          );
        }
        throw new Error(
          typeof data.error === "string" ? data.error : "Impossible de lancer le job"
        );
      }
      // Arrêt pendant le POST : le job vient d’être créé → le tuer tout de suite.
      if (userStoppedCastingRef.current || launchAc.signal.aborted) {
        try {
          await fetch(`/api/casting/roster-fit-jobs/${data.jobId}`, {
            method: "DELETE",
            credentials: "include",
          });
        } catch {
          /* ignore */
        }
        setFitRunning(false);
        setBrandPrepCurrent("");
        setFitCurrent("");
        return;
      }
      const n = Number(data.parallelActive || 1);
      onFlash?.(
        "success",
        data.message ||
          `Casting lancé (${n} actif${n > 1 ? "s" : ""}) — marque + fit puis rédaction (tu peux quitter).`
      );
      startFitPoll(data.jobId);
    } catch (e) {
      if (launchAc.signal.aborted || userStoppedCastingRef.current) {
        setFitRunning(false);
        setBrandPrepCurrent("");
        setFitCurrent("");
        return;
      }
      setFitRunning(false);
      setBrandPrepCurrent("");
      onFlash?.(
        "error",
        e instanceof Error ? e.message : "Lancement job impossible."
      );
    }
  }, [
    fitRunning,
    fitJobId,
    globalWizardBusy,
    phase,
    talents,
    brandsMissingFit,
    brandsWithCache,
    skipped,
    pitchOverride,
    brandCache,
    fitByBrand,
    fitMarketKey,
    startFitPoll,
    onFlash,
    lockedTalentId,
  ]);

  useEffect(() => {
    runRosterFitBatchRef.current = () => {
      void runRosterFitBatch();
    };
  }, [runRosterFitBatch]);

  // Pas d’auto-start à l’ouverture : le casting ne part que sur clic
  // « Analyser le casting » (évite la boucle fit/rédac sans action user).

  const writeBrandDraft = useCallback(
    async (
      brand: OutreachCastingBrand,
      signal: AbortSignal,
      talentIdsOverride?: string[]
    ): Promise<{ needsNego: boolean; subject: string; bodyHtml: string }> => {
      const pitch =
        pitchOverride[brand.groupKey] || defaultPitchBrand(brand);
      const talentIds = (
        talentIdsOverride?.length
          ? talentIdsOverride
          : selectedByBrand[brand.groupKey] || []
      ).slice(0, 8);
      if (talentIds.length === 0) {
        throw new Error("Aucun talent sélectionné");
      }
      // Indiv pipeline : fit obligatoire. Indiv depuis projet (campaignId) : talent figé, pas de fit.
      if (isIndivMode && lockedTalentId && !isProjectMode && !campaignId) {
        const fit = fitByBrand[brand.groupKey]?.[lockedTalentId];
        if (!fit) {
          throw new Error(
            "Fit casting obligatoire — lance « Analyser le casting »."
          );
        }
      }

      const markets = outreachCacheMarketsForContact({
        pipeline: brand.pipeline || market,
        alsoInSiblingMarket: brand.alsoInSiblingMarket || readBothMarkets,
      });

      const talentCacheLive = loadOutreachTalentResearchCacheMarkets(
        viewCacheMarkets
      );

      let talentResearch: OutreachCachedTalentResearchItem[] | null = null;
      if (lockedTalentId) {
        talentResearch =
          (lookupIndivBrandCache(
            loadIndivTalentResearchCache(lockedTalentId),
            pitch,
            brand.company,
            ...(brand.coveredBrands || [])
          ) as IndivCachedTalentResearchItem[] | null) || null;
        // « Rédiger temporaire » projet : cache local po-talent-research.
        if (!talentResearch && campaignId && typeof window !== "undefined") {
          try {
            const raw = sessionStorage.getItem(
              `po-talent-research:${campaignId}`
            );
            if (raw) {
              const parsed = JSON.parse(raw) as Record<
                string,
                OutreachCachedTalentResearchItem[]
              >;
              talentResearch =
                lookupOutreachBrandCache(
                  parsed,
                  pitch,
                  brand.company,
                  ...(brand.coveredBrands || [])
                ) || null;
            }
          } catch {
            /* ignore */
          }
        }
      } else {
        talentResearch =
          lookupOutreachBrandCache(
            talentCacheLive,
            pitch,
            brand.company,
            ...(brand.coveredBrands || [])
          ) || null;
      }
      const cachedIds = new Set(
        (talentResearch || []).map((t) => t.talentId).filter(Boolean)
      );
      const sameSet =
        talentResearch &&
        cachedIds.size === talentIds.length &&
        talentIds.every((id) => cachedIds.has(id));

      if (!sameSet) {
        const trRes = await fetch("/api/casting/talent-research", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          signal,
          body: JSON.stringify({ brandName: pitch, talentIds }),
        });
        const trData = await trRes.json().catch(() => ({}));
        if (!trRes.ok) {
          throw new Error(
            typeof trData.error === "string"
              ? trData.error
              : "Analyse talents impossible"
          );
        }
        const list = Array.isArray(trData.talents) ? trData.talents : [];
        talentResearch = list as OutreachCachedTalentResearchItem[];
        if (lockedTalentId) {
          cacheIndivTalentResearch(lockedTalentId, pitch, list);
        } else {
          cacheOutreachTalentResearchMarkets(markets, pitch, talentResearch);
          cacheOutreachSelectedTalentsMarkets(markets, pitch, talentIds);
        }
      }

      const brandResearch = (() => {
        if (lockedTalentId) {
          const fromIndiv = lookupIndivBrandCache(
            loadIndivBrandResearchCache(lockedTalentId),
            pitch,
            brand.company,
            ...(brand.coveredBrands || [])
          ) as OutreachCachedBrandResearch | null;
          if (fromIndiv) return fromIndiv;
          if (campaignId) {
            return (
              lookupOutreachBrandCache(
                loadProjectBrandResearchCache(campaignId),
                pitch,
                brand.company,
                ...(brand.coveredBrands || [])
              ) || null
            );
          }
          return null;
        }
        if (isProjectMode && campaignId) {
          return (
            lookupOutreachBrandCache(
              loadProjectBrandResearchCache(campaignId),
              pitch,
              brand.company,
              ...(brand.coveredBrands || [])
            ) ||
            lookupOutreachBrandCache(
              brandCache,
              pitch,
              brand.company,
              ...(brand.coveredBrands || [])
            )
          );
        }
        return lookupOutreachBrandCache(
          brandCache,
          pitch,
          brand.company,
          ...(brand.coveredBrands || [])
        );
      })();
      if (!brandResearch) {
        throw new Error(
          isProjectMode || (isIndivMode && campaignId)
            ? "Analyse marque manquante — lance « Marques » dans le projet, ou « Rédiger serveur » (analyse auto)."
            : isIndivMode
              ? "Analyse marque manquante — lance « Marques » dans la barre batch."
              : "Analyse marque manquante — relance le batch marques."
        );
      }

      // Portefeuille résolu avant tout usage d’historique Gmail (indiv Joey = cold).
      const fromEmailEarly =
        brand.targets
          .map((t) => String(t.fromEmail || "").trim().toLowerCase())
          .find((e) => e.includes("@")) || null;
      const isJoeySenderEarly =
        Boolean(fromEmailEarly?.startsWith("joey@")) ||
        Boolean(fromEmailEarly && fromEmailEarly.includes("joey@"));

      const leyna =
        isIndivMode && isJoeySenderEarly
          ? null
          : lockedTalentId
            ? ((lookupIndivBrandCache(
                loadIndivLeynaExchangeCache(lockedTalentId),
                pitch,
                brand.company,
                ...(brand.coveredBrands || [])
              ) as IndivCachedLeynaExchange | null) ||
                (campaignId
                  ? ((lookupOutreachBrandCache(
                      loadProjectLeynaExchangeCache(campaignId),
                      pitch,
                      brand.company,
                      ...(brand.coveredBrands || [])
                    ) as OutreachCachedLeynaExchange | null) ||
                      null)
                  : null))
            : isProjectMode && campaignId
              ? (lookupOutreachBrandCache(
                  loadProjectLeynaExchangeCache(campaignId),
                  pitch,
                  brand.company,
                  ...(brand.coveredBrands || [])
                ) as OutreachCachedLeynaExchange | null) ||
                (lookupOutreachBrandCache(
                  leynaCache,
                  pitch,
                  brand.company,
                  ...(brand.coveredBrands || [])
                ) as OutreachCachedLeynaExchange | null)
              : (lookupOutreachBrandCache(
                  leynaCache,
                  pitch,
                  brand.company,
                  ...(brand.coveredBrands || [])
                ) as OutreachCachedLeynaExchange | null);

      // Angles casting (Oui/Non) → injectés dans la rédaction, sans remplacer talent-research.
      const rosterFits =
        lookupOutreachBrandCache(
          loadOutreachRosterFitCacheMarkets(viewCacheMarkets),
          pitch,
          brand.company,
          ...(brand.coveredBrands || [])
        ) ||
        (fitByBrand[brand.groupKey]
          ? Object.values(fitByBrand[brand.groupKey] || {})
          : null);
      const talentResearchWithAngles = mergeCastingAnglesIntoTalentResearch(
        talentResearch || [],
        rosterFits
      );

      const selectedTalents = talentIds
        .map((id) => talents.find((t) => t.id === id))
        .filter((t): t is PresskitTalent => Boolean(t));

      const talentsPayload = selectedTalents.map((t) => {
        const followers = Math.max(t.igFollowers || 0, t.ttFollowers || 0);
        const eng =
          (t.igEngagement || 0) > 0
            ? t.igEngagement
            : (t.ttEngagement || 0) > 0
              ? t.ttEngagement
              : undefined;
        return {
          talentId: t.id,
          name: `${t.prenom} ${t.nom}`.trim(),
          niche: (t.niches || []).join(", ") || "—",
          followers,
          igFollowers: t.igFollowers || 0,
          ttFollowers: t.ttFollowers || 0,
          instagram: t.instagram ?? null,
          ...(typeof eng === "number" ? { engagementRate: eng } : {}),
        };
      });

      const recipientEmails = (brand.emails || [])
        .map((e) => e.trim().toLowerCase())
        .filter((e) => e.includes("@"));
      // Brouillon = FR ; EN à l’envoi (langue contact).
      const lang: "fr" | "en" = "fr";
      const lockedTalentBelgian =
        Boolean(lockedTalentId) &&
        isBelgianPays(talents.find((t) => t.id === lockedTalentId)?.pays);
      const composerMarket =
        lockedTalentBelgian
          ? "BENELUX"
          : brand.alsoInSiblingMarket || readBothMarkets
            ? "BOTH"
            : brand.pipeline === "BENELUX"
              ? "BENELUX"
              : "FR";
      const availabilityFocus: "FR" | "BE" =
        lockedTalentBelgian ||
        (brand.pipeline === "BENELUX" && !brand.alsoInSiblingMarket)
          ? "BE"
          : "FR";
      const agencyName =
        brand.company &&
        brand.company.toLowerCase() !== pitch.toLowerCase()
          ? brand.company
          : undefined;

      const draftContext = String(
        draftContextByBrand[brand.groupKey] ?? brand.draftContext ?? ""
      ).trim();
      const indivAttachPdf =
        isIndivMode &&
        attachPresentationPdf &&
        Boolean(effectivePresentationPdfUrl);
      const indivPdfExcerpt = indivAttachPdf
        ? presentationExcerptRef.current ||
          campaignBrief?.presentationExcerpt ||
          null
        : null;
      const projectBrief = isProjectMode
        ? undefined
        : isIndivMode
          ? {
              talentId: lockedTalentId || null,
              projectTitle: null,
              projectDescription: null,
              creatorName: brand.creatorName || null,
              targetBrand: pitch,
              strategyReason: brand.strategyReason || null,
              recommendedAngle: brand.recommendedAngle || null,
              objective: brand.objective || null,
              deliverables: null,
              angles: null,
              timeline: null,
              budgetRange: null,
              dos: brand.dos || null,
              donts: brand.donts || null,
              draftContext: draftContext || null,
              ...(indivPdfExcerpt
                ? { presentationExcerpt: indivPdfExcerpt }
                : {}),
            }
          : draftContext
            ? { targetBrand: pitch, draftContext }
            : undefined;

      const projectPayload: Record<string, unknown> = {};
      if (indivAttachPdf) {
        projectPayload.presentationPdfAttached = true;
      }
      if (isProjectMode && campaignBrief) {
        // Condensation : 1 PDF par projet frère — jamais le deck de la campagne
        // courante collé sur tous les talents.
        if (brand.condensationGroupId) {
          try {
            const briefsRes = await fetch(
              `/api/projets-outreach/condensation-briefs?missionId=${encodeURIComponent(brand.groupKey)}`,
              { credentials: "include", signal }
            );
            const briefsData = (await briefsRes.json().catch(() => ({}))) as {
              condensationBriefs?: Array<Record<string, unknown>>;
            };
            const siblingBriefs = Array.isArray(briefsData.condensationBriefs)
              ? briefsData.condensationBriefs
              : [];
            if (briefsRes.ok && siblingBriefs.length >= 2) {
              projectPayload.sharedProject = false;
              projectPayload.projectBriefs = siblingBriefs.map((b) => ({
                ...b,
                targetBrand: pitch,
              }));
            }
          } catch {
            /* fallback mono ci-dessous */
          }
        }

        if (
          !Array.isArray(projectPayload.projectBriefs) ||
          (projectPayload.projectBriefs as unknown[]).length < 2
        ) {
          const pdfExcerpt =
            presentationExcerptRef.current ||
            campaignBrief.presentationExcerpt ||
            null;
          // MULTI / SOLO : un seul projet → un seul PDF partagé (OK).
          const briefs = talentsPayload.map((t) => ({
            talentId: t.talentId,
            projectTitle: campaignBrief.title,
            projectDescription: campaignBrief.description ?? null,
            creatorName: t.name,
            targetBrand: pitch,
            strategyReason: brand.strategyReason || null,
            recommendedAngle: brand.recommendedAngle || null,
            objective: brand.objective || campaignBrief.objective || null,
            deliverables: campaignBrief.deliverables ?? null,
            angles: campaignBrief.angles ?? null,
            timeline: campaignBrief.timeline ?? null,
            budgetRange: campaignBrief.budgetRange ?? null,
            dos: brand.dos || campaignBrief.dos || null,
            donts: brand.donts || campaignBrief.donts || null,
            draftContext: draftContext || null,
            ...(pdfExcerpt ? { presentationExcerpt: pdfExcerpt } : {}),
          }));
          if (briefs.length >= 2) {
            projectPayload.sharedProject = campaignBrief.mode === "MULTI";
            projectPayload.projectBriefs = briefs;
          } else if (briefs.length === 1) {
            projectPayload.projectBrief = briefs[0];
          }
        }
        if (campaignBrief.presentationPdfUrl) {
          projectPayload.presentationPdfAttached = true;
        }
      }

      const fromEmail = fromEmailEarly;
      const contactMissionId =
        brand.targets
          .map((t) => String(t.contactMissionId || t.id || "").trim())
          .find((id) => id.length > 0) || null;
      const marqueId =
        brand.targets
          .map((t) => String(t.marqueId || "").trim())
          .find((id) => id.length > 0) || null;
      const outreachStatus =
        brand.targets.map((t) => String(t.status || "").trim()).find(Boolean) ||
        null;
      const isJoeySender = isJoeySenderEarly;
      // Indiv Joey : seed cache cold (aucune donnée Leyna résiduelle).
      if (isIndivMode && isJoeySender && lockedTalentId) {
        cacheIndivLeynaExchange(lockedTalentId, pitch, {
          hasExchange: false,
          hasSentNoReplyOnly: false,
          tone: null,
          bannerLabel: "Compte Joey — cold prospecting · pas de scan Gmail",
          alerts: [],
          promptBlockFr: "",
          promptBlockEn: "",
          scanStatus: "empty",
          fetchedAt: new Date().toISOString(),
          contacts: [],
        });
      }

      const genOnce = async (ackNego: boolean) => {
        const res = await fetch("/api/casting/generate-email", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          signal,
          body: JSON.stringify({
            language: lang,
            market: composerMarket,
            availabilityFocus,
            brandName: pitch,
            agencyName,
            brandResearch,
            talents: talentsPayload,
            recipientEmails,
            recipientContacts: brand.targets.map((t) => ({
              email: String(t.email || "").trim(),
              firstname: t.firstname || null,
              lastname: t.lastname || null,
              name:
                `${t.firstname || ""} ${t.lastname || ""}`.trim() || null,
            })),
            fromEmail,
            contactMissionId: contactMissionId || undefined,
            marqueId: marqueId || undefined,
            adminTest: commercialIntelAdminTest || undefined,
            outreachStatus,
            // Indiv Joey → cold, zéro scan ; Leyna → historique ; SOLO/MULTI inchangé via isJoeySender.
            requireLeynaScan: !isJoeySender,
            skipLeynaScan: isJoeySender || undefined,
            talentResearch:
              talentResearchWithAngles.length > 0
                ? talentResearchWithAngles
                : talentResearch || undefined,
            negotiationReviewAcknowledged: ackNego || undefined,
            projectBrief,
            ...projectPayload,
            leynaExchangeCache:
              isJoeySender
                ? {
                    hasExchange: false,
                    hasSentNoReplyOnly: false,
                    tone: null,
                    bannerLabel:
                      "Compte Joey — cold prospecting · pas de scan Gmail",
                    alerts: [],
                    promptBlockFr: "",
                    promptBlockEn: "",
                    scanStatus: "empty" as const,
                    fetchedAt: new Date().toISOString(),
                    contacts: [],
                  }
                : leyna
                  ? {
                      hasExchange: Boolean(leyna.hasExchange),
                      hasSentNoReplyOnly: Boolean(leyna.hasSentNoReplyOnly),
                      tone: leyna.tone ?? null,
                      bannerLabel: leyna.bannerLabel ?? null,
                      alerts: leyna.alerts || [],
                      promptBlockFr: leyna.promptBlockFr || "",
                      promptBlockEn: leyna.promptBlockEn || "",
                      scanStatus:
                        leyna.scanStatus ||
                        (leyna.hasExchange ? "ok" : "empty"),
                      fetchedAt: leyna.fetchedAt || null,
                      contacts: leyna.contacts || [],
                    }
                  : undefined,
          }),
        });
        const data = await res.json().catch(() => ({}));
        return { res, data };
      };

      let needsNego = false;
      let { res: genRes, data: genData } = await genOnce(false);
      if (!genRes.ok && genData.code === "NEEDS_NEGOTIATION_REVIEW") {
        needsNego = true;
        ({ res: genRes, data: genData } = await genOnce(true));
      }
      // Indiv QC : parfois 422 sans body ; ou 200 avec needsManualReview + body.
      const subject = String(genData.subject || "").trim();
      const bodyHtml = String(genData.body || "").trim();
      if (!genRes.ok) {
        if (
          genData.code === "INDIV_QUALITY_REJECT" &&
          subject &&
          bodyHtml
        ) {
          // Brouillon à revoir — on sauve quand même.
        } else {
          throw new Error(
            typeof genData.error === "string"
              ? genData.error
              : "Génération mail impossible"
          );
        }
      }
      if (!subject || !bodyHtml) {
        throw new Error(
          typeof genData.error === "string"
            ? genData.error
            : "Mail généré vide"
        );
      }

      const drafts =
        Array.isArray(genData.recipientDrafts) && genData.recipientDrafts.length
          ? genData.recipientDrafts
              .map((d: Record<string, unknown>) =>
                mapSalesWritingRecipientDraft(d)
              )
              .filter((d: { email: string }) => d.email.includes("@"))
          : [];
      const activeRecipientEmail =
        typeof genData.activeRecipientEmail === "string"
          ? genData.activeRecipientEmail
          : drafts[0]?.email;
      const commercialOpportunityFacts = Array.isArray(
        genData.commercialOpportunityFacts
      )
        ? genData.commercialOpportunityFacts.map(String)
        : undefined;
      const writingMetaPayload: SalesWritingMeta = {
        writingProvider:
          typeof genData.writingProvider === "string"
            ? genData.writingProvider
            : "grok",
        promptVersion:
          typeof genData.promptVersion === "string"
            ? genData.promptVersion
            : undefined,
        decision:
          typeof genData.decision === "string" ? genData.decision : undefined,
        angleUsed:
          typeof genData.angleUsed === "string" ? genData.angleUsed : undefined,
        commercialOpportunityChosen:
          typeof genData.commercialOpportunityChosen === "string"
            ? genData.commercialOpportunityChosen
            : undefined,
        commercialOpportunityReason:
          typeof genData.commercialOpportunityReason === "string"
            ? genData.commercialOpportunityReason
            : undefined,
        commercialOpportunityFacts,
        writingQc:
          genData.writingQc && typeof genData.writingQc === "object"
            ? genData.writingQc
            : undefined,
        writingMetrics:
          genData.writingMetrics && typeof genData.writingMetrics === "object"
            ? genData.writingMetrics
            : undefined,
        needsManualReview: Boolean(genData.needsManualReview),
        writingDebug:
          genData.writingDebug && typeof genData.writingDebug === "object"
            ? genData.writingDebug
            : undefined,
      };

      await onSaveDraft(brand, subject, bodyHtml, {
        needsManualReview: Boolean(genData.needsManualReview),
        promptVersion:
          typeof genData.promptVersion === "string"
            ? genData.promptVersion
            : undefined,
        senderVoice:
          typeof genData.senderVoice === "string"
            ? genData.senderVoice
            : undefined,
        historyTier:
          typeof genData.historyTier === "string"
            ? genData.historyTier
            : undefined,
        generatedBodyHash:
          typeof genData.generatedBodyHash === "string"
            ? genData.generatedBodyHash
            : undefined,
        qualityIssues: Array.isArray(genData.issues)
          ? genData.issues.map(String)
          : undefined,
        writingProvider: writingMetaPayload.writingProvider,
        writingDecision: writingMetaPayload.decision,
        writingAngleUsed: writingMetaPayload.angleUsed,
        commercialOpportunityChosen:
          writingMetaPayload.commercialOpportunityChosen,
        commercialOpportunityReason:
          writingMetaPayload.commercialOpportunityReason,
        commercialOpportunityFacts:
          writingMetaPayload.commercialOpportunityFacts,
        writingQc: writingMetaPayload.writingQc,
        writingMetrics: writingMetaPayload.writingMetrics,
        writingDebug: writingMetaPayload.writingDebug,
        recipientDrafts: drafts.length ? drafts : undefined,
        activeRecipientEmail: activeRecipientEmail || undefined,
      });
      setLocalDrafts((prev) => ({
        ...prev,
        [brand.groupKey]: { subject, bodyHtml },
      }));
      if (
        genData.writingProvider ||
        genData.writingMetrics ||
        genData.promptVersion
      ) {
        setWritingMetaByBrand((prev) => ({
          ...prev,
          [brand.groupKey]: writingMetaPayload,
        }));
      }
      if (drafts.length) {
        setRecipientDraftsByBrand((prev) => ({
          ...prev,
          [brand.groupKey]: drafts,
        }));
        if (activeRecipientEmail) {
          setActiveRecipientByBrand((prev) => ({
            ...prev,
            [brand.groupKey]: activeRecipientEmail,
          }));
        }
      }
      if (genData.needsManualReview) {
        onFlash?.(
          "success",
          `Brouillon ${brand.pitchBrand || "marque"} sauvé — revue QC requise avant envoi.`
        );
      } else if (genData.writingProvider === "sales-writing-agent") {
        const cost =
          genData.writingMetrics?.totalEstimatedCostUsd ??
          genData.writingMetrics?.estimatedCostUsd;
        const n = Array.isArray(genData.recipientDrafts)
          ? genData.recipientDrafts.length
          : 1;
        onFlash?.(
          "success",
          `Sales Writing · ${n} brouillon${n > 1 ? "s" : ""} · ${
            typeof cost === "number" ? `$${Number(cost).toFixed(3)}` : "ok"
          } · ${(Number(genData.writingMetrics?.durationMs || 0) / 1000).toFixed(1)}s`
        );
      }
      return { needsNego, subject, bodyHtml };
    },
    [
      pitchOverride,
      selectedByBrand,
      draftContextByBrand,
      market,
      readBothMarkets,
      viewCacheMarkets,
      brandCache,
      leynaCache,
      fitByBrand,
      talents,
      onSaveDraft,
      lockedTalentId,
      isIndivMode,
      isProjectMode,
      campaignId,
      campaignBrief,
      attachPresentationPdf,
      effectivePresentationPdfUrl,
    ]
  );

  const analyzeCurrentLeyna = useCallback(async () => {
    if (!current || !currentPitch || leynaScanLoading) return;
    const currentFromEmail =
      current.targets
        .map((t) => String(t.fromEmail || "").trim().toLowerCase())
        .find((e) => e.includes("@")) || null;
    const currentIsJoey =
      Boolean(currentFromEmail?.startsWith("joey@")) ||
      Boolean(currentFromEmail && currentFromEmail.includes("joey@"));
    if (currentIsJoey) {
      const payload: OutreachCachedLeynaExchange = {
        hasExchange: false,
        hasSentNoReplyOnly: false,
        tone: null,
        bannerLabel: "Compte Joey — cold prospecting · pas de scan Gmail",
        alerts: [],
        promptBlockFr: "",
        promptBlockEn: "",
        scanStatus: "empty",
        fetchedAt: new Date().toISOString(),
        contacts: [],
      };
      if (isProjectMode && campaignId) {
        cacheProjectLeynaExchange(campaignId, currentPitch, payload);
      } else if (lockedTalentId) {
        cacheIndivLeynaExchange(lockedTalentId, currentPitch, payload);
      } else {
        const markets = outreachCacheMarketsForContact({
          pipeline: current.pipeline || market,
          alsoInSiblingMarket:
            current.alsoInSiblingMarket || readBothMarkets,
        });
        cacheOutreachLeynaExchangeMarkets(markets, currentPitch, payload);
      }
      setProjectCacheTick((n) => n + 1);
      setLeynaScanOpen(true);
      onFlash?.(
        "success",
        `Compte Joey — cold prospecting, pas de scan Gmail · ${currentPitch}`
      );
      return;
    }
    setLeynaScanLoading(true);
    try {
      const recipientEmails = (current.emails || [])
        .map((e) => e.trim().toLowerCase())
        .filter((e) => e.includes("@"));
      const talentIds = selectedByBrand[current.groupKey] || [];
      const talentNames = talentIds
        .map((id) => {
          const t = talents.find((x) => x.id === id);
          return t ? `${t.prenom} ${t.nom}`.trim() : "";
        })
        .filter(Boolean);
      const agencyName =
        current.company &&
        current.company.toLowerCase() !== currentPitch.toLowerCase()
          ? current.company
          : undefined;
      const res = await fetch("/api/casting/leyna-exchange-context", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipientEmails,
          brandName: currentPitch,
          agencyName,
          talentNames,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        context?: OutreachCachedLeynaExchange;
      };
      if (!res.ok) {
        throw new Error(
          typeof data.error === "string"
            ? data.error
            : "Scan historique Leyna impossible"
        );
      }
      const ctx = (data.context || {
        hasExchange: false,
      }) as OutreachCachedLeynaExchange;
      const payload: OutreachCachedLeynaExchange = {
        hasExchange: Boolean(ctx.hasExchange),
        hasSentNoReplyOnly: Boolean(ctx.hasSentNoReplyOnly),
        tone: ctx.tone ?? null,
        bannerLabel: ctx.bannerLabel ?? null,
        alerts: Array.isArray(ctx.alerts) ? ctx.alerts : [],
        promptBlockFr: ctx.promptBlockFr || "",
        promptBlockEn: ctx.promptBlockEn || "",
        scanStatus:
          ctx.scanStatus || (ctx.hasExchange ? "ok" : "empty"),
        fetchedAt: ctx.fetchedAt || new Date().toISOString(),
        contacts: Array.isArray(ctx.contacts) ? ctx.contacts : [],
        ops:
          ctx.ops && typeof ctx.ops === "object"
            ? (ctx.ops as OutreachCachedLeynaExchange["ops"])
            : null,
      };
      if (isProjectMode && campaignId) {
        cacheProjectLeynaExchange(campaignId, currentPitch, payload);
      } else if (lockedTalentId) {
        cacheIndivLeynaExchange(lockedTalentId, currentPitch, payload);
      } else {
        const markets = outreachCacheMarketsForContact({
          pipeline: current.pipeline || market,
          alsoInSiblingMarket:
            current.alsoInSiblingMarket || readBothMarkets,
        });
        cacheOutreachLeynaExchangeMarkets(markets, currentPitch, payload);
      }
      setProjectCacheTick((n) => n + 1);
      setLeynaScanOpen(true);
      onFlash?.(
        "success",
        payload.hasExchange
          ? payload.bannerLabel ||
              `Échange Leyna trouvé · ${currentPitch}`
          : `Boîte Leyna scannée — aucun échange · ${currentPitch}`
      );
    } catch (e) {
      onFlash?.(
        "error",
        e instanceof Error ? e.message : "Scan Leyna impossible."
      );
    } finally {
      setLeynaScanLoading(false);
    }
  }, [
    current,
    currentPitch,
    leynaScanLoading,
    selectedByBrand,
    talents,
    isProjectMode,
    campaignId,
    lockedTalentId,
    market,
    readBothMarkets,
    onFlash,
  ]);

  /** File série : même writeBrandDraft que le bouton manuel (qualité identique). */
  const drainAutoWriteQueue = useCallback(async () => {
    if (autoWriteBusyRef.current) return;
    autoWriteBusyRef.current = true;
    try {
      while (autoWriteQueueRef.current.length > 0) {
        if (!autoWriteAfterFitRef.current) {
          autoWriteQueueRef.current = [];
          setAutoWriteQueueLen(0);
          setAutoWriteCurrent("");
          break;
        }
        const next = autoWriteQueueRef.current.shift()!;
        setAutoWriteQueueLen(autoWriteQueueRef.current.length);
        const brand = brandsWithCache.find((b) => b.groupKey === next.groupKey);
        if (!brand || skipped.has(next.groupKey)) continue;
        if (autoWriteDoneKeysRef.current.has(next.groupKey)) continue;
        if (readyKeys.includes(next.groupKey)) {
          autoWriteDoneKeysRef.current.add(next.groupKey);
          continue;
        }
        const hasDraft = brand.targets.some(
          (t) =>
            (t.draftSubject || "").trim() && (t.draftBodyHtml || "").trim()
        );
        if (hasDraft) {
          autoWriteDoneKeysRef.current.add(next.groupKey);
          setReadyKeys((prev) =>
            prev.includes(next.groupKey) ? prev : [...prev, next.groupKey]
          );
          continue;
        }

        const ac = new AbortController();
        writeOneAbortRef.current = ac;
        setWritingOneKey(next.groupKey);
        setAutoWriteCurrent(brand.company);
        try {
          const { needsNego } = await writeBrandDraft(
            brand,
            ac.signal,
            next.talentIds
          );
          if (ac.signal.aborted) break;
          autoWriteDoneKeysRef.current.add(next.groupKey);
          setReadyKeys((prev) =>
            prev.includes(next.groupKey) ? prev : [...prev, next.groupKey]
          );
          if (needsNego) {
            setNegoReviewKeys((prev) =>
              prev.includes(next.groupKey) ? prev : [...prev, next.groupKey]
            );
          }
          onDraftsWritten?.();
        } catch (e) {
          if (ac.signal.aborted) break;
          console.error(
            `[outreach-casting] auto-write ${brand.company}:`,
            e
          );
          onFlash?.(
            "error",
            e instanceof Error
              ? `Rédaction auto ${brand.company} : ${e.message}`
              : `Rédaction auto impossible (${brand.company}).`
          );
        } finally {
          if (writeOneAbortRef.current === ac) {
            setWritingOneKey(null);
          }
          setAutoWriteCurrent("");
        }
      }
    } finally {
      autoWriteBusyRef.current = false;
      setAutoWriteQueueLen(autoWriteQueueRef.current.length);
      if (autoWriteQueueRef.current.length > 0) {
        void drainAutoWriteRef.current();
      }
    }
  }, [
    brandsWithCache,
    skipped,
    readyKeys,
    writeBrandDraft,
    onDraftsWritten,
    onFlash,
  ]);

  useEffect(() => {
    drainAutoWriteRef.current = () => {
      void drainAutoWriteQueue();
    };
  }, [drainAutoWriteQueue]);

  const enqueueAutoWrite = useCallback(
    (groupKey: string, talentIds: string[]) => {
      if (!autoWriteAfterFitRef.current) return;
      if (!talentIds.length) return;
      if (autoWriteDoneKeysRef.current.has(groupKey)) return;
      if (readyKeysRef.current.includes(groupKey)) return;
      if (localDraftsRef.current[groupKey]) return;
      if (skipped.has(groupKey)) return;
      const brand = brandsWithCache.find((b) => b.groupKey === groupKey);
      if (brand) {
        const needsWrite = brand.targets.some((t) => {
          const st = String(t.status || "TO_CONTACT").toUpperCase();
          if (st === "WAITING" || st === "STOPPED") return false;
          if (st === "TO_RECONTACT") return true;
          const hasDraft =
            Boolean((t.draftSubject || "").trim()) &&
            Boolean((t.draftBodyHtml || "").trim());
          return !hasDraft;
        });
        if (!needsWrite) {
          // Déjà prêt / envoyé → sort de la file auto-write.
          autoWriteDoneKeysRef.current.add(groupKey);
          return;
        }
      }
      if (
        autoWriteQueueRef.current.some((q) => q.groupKey === groupKey) ||
        writingOneKey === groupKey
      ) {
        return;
      }
      autoWriteQueueRef.current.push({ groupKey, talentIds });
      setAutoWriteQueueLen(autoWriteQueueRef.current.length);
      void drainAutoWriteRef.current();
    },
    [skipped, writingOneKey, brandsWithCache]
  );

  useEffect(() => {
    enqueueAutoWriteRef.current = enqueueAutoWrite;
  }, [enqueueAutoWrite]);

  const stopServerDraftPoll = useCallback(() => {
    if (serverDraftPollRef.current) {
      clearInterval(serverDraftPollRef.current);
      serverDraftPollRef.current = null;
    }
  }, []);

  const cancelFitJob = useCallback(async () => {
    // Stop immédiat UI + jobs (fit + rédaction serveur + file client).
    userStoppedCastingRef.current = true;
    fitLaunchAbortRef.current?.abort();
    setAutoWriteAfterFit(false);
    autoWriteAfterFitRef.current = false;
    pendingServerDraftKeysRef.current = new Set();
    serverDraftQueuedRef.current = new Set();
    serverDraftStartingRef.current = false;
    autoWriteQueueRef.current = [];
    setAutoWriteQueueLen(0);
    setAutoWriteCurrent("");
    setWritingOneKey(null);
    setBrandPrepCurrent("");
    setFitCurrent("Arrêt…");
    abortRef.current?.abort();
    writeOneAbortRef.current?.abort();
    stopFitPoll();
    stopServerDraftPoll();
    // garder fitRunning true jusqu’à DELETE OK — sinon le bouton
    // « Analyser » remplace « Arrêter » au même endroit et un 2e clic relance.

    try {
      if (isProjectMode && campaignId) {
        sessionStorage.removeItem(
          `casting-project-pending-draft:${campaignId}`
        );
      } else if (lockedTalentId) {
        sessionStorage.removeItem(
          `casting-indiv-pending-draft:${lockedTalentId}`
        );
      } else {
        sessionStorage.removeItem(
          `casting-outreach-pending-draft:${fitMarketKey}`
        );
      }
    } catch {
      /* ignore */
    }

    const fitIds = new Set<string>();
    const fitId = fitJobIdRef.current || fitJobId;
    if (fitId) fitIds.add(fitId);

    if (!isProjectMode) {
      try {
        const res = await fetch(
          `/api/casting/roster-fit-jobs?market=${encodeURIComponent(fitMarketKey)}`,
          { credentials: "include" }
        );
        const data = (await res.json().catch(() => ({}))) as {
          jobs?: { id?: string }[];
          active?: { id?: string } | null;
        };
        for (const j of data.jobs || []) {
          if (j?.id) fitIds.add(j.id);
        }
        if (data.active?.id) fitIds.add(data.active.id);
      } catch {
        /* ignore */
      }
      for (const id of fitIds) {
        try {
          await fetch(`/api/casting/roster-fit-jobs/${id}`, {
            method: "DELETE",
            credentials: "include",
          });
        } catch {
          /* ignore */
        }
      }
    }
    setFitJobId(null);
    fitJobIdRef.current = null;

    const draftId = serverDraftJobIdRef.current || serverDraftJobId;
    const draftIds = new Set<string>();
    if (draftId) draftIds.add(draftId);

    // Annule aussi tout job rédaction actif du marché (évite reprise fantôme).
    if (!isProjectMode && !lockedTalentId) {
      try {
        const res = await fetch(
          `/api/casting/outreach-draft-jobs?market=${encodeURIComponent(fitMarketKey)}`,
          { credentials: "include" }
        );
        const data = (await res.json().catch(() => ({}))) as {
          jobs?: { id?: string }[];
          active?: { id?: string } | null;
        };
        for (const j of data.jobs || []) {
          if (j?.id) draftIds.add(j.id);
        }
        if (data.active?.id) draftIds.add(data.active.id);
      } catch {
        /* ignore */
      }
    }

    for (const id of draftIds) {
      try {
        const path = isProjectMode
          ? `/api/casting/project-draft-jobs/${id}`
          : lockedTalentId
            ? `/api/casting/indiv-draft-jobs/${id}`
            : `/api/casting/outreach-draft-jobs/${id}`;
        await fetch(path, { method: "DELETE", credentials: "include" });
      } catch {
        /* ignore */
      }
    }
    // Filet zombies Contabo : cancel job-by-job ne coupe pas toujours le
    // marker de STEP pipeline. Sweep global outreach (DB + Contabo).
    if (!isProjectMode && !lockedTalentId) {
      try {
        await fetch(
          `/api/casting/outreach-draft-jobs?market=${encodeURIComponent(fitMarketKey)}`,
          { method: "DELETE", credentials: "include" }
        );
      } catch {
        /* ignore */
      }
    }
    setServerDraftJobId(null);
    serverDraftJobIdRef.current = null;
    setServerDraftCurrent("");
    setServerDraftDone(0);
    setServerDraftTotal(0);
    setServerDraftFailed(0);
    setFitRunning(false);
    setServerDraftRunning(false);
    setFitCurrent("");

    onFlash?.(
      "error",
      "Casting arrêté — fit + rédaction + Contabo coupés."
    );
  }, [
    fitJobId,
    serverDraftJobId,
    lockedTalentId,
    fitMarketKey,
    isProjectMode,
    campaignId,
    stopFitPoll,
    stopServerDraftPoll,
    onFlash,
  ]);

  const pollIndivServerDraft = useCallback(
    async (jobId: string) => {
      try {
        const res = await fetch(`/api/casting/indiv-draft-jobs/${jobId}`, {
          credentials: "include",
        });
        const data = (await res.json().catch(() => ({}))) as {
          status?: string;
          completed?: number;
          failed?: number;
          totalMissions?: number;
          currentBrandName?: string | null;
          commercialIntelLive?: {
            brandName?: string;
            step?: string;
            label?: string;
            detail?: string | null;
            at?: string;
          } | null;
          items?: Array<{
            missionId: string;
            status: string;
            draftSubject?: string | null;
            draftBodyHtml?: string | null;
          }>;
        };
        if (!res.ok) return;

        if (data.commercialIntelLive?.step) {
          setCommercialIntelLive(data.commercialIntelLive);
        } else if (
          ["completed", "failed", "cancelled"].includes(
            String(data.status || "")
          )
        ) {
          setCommercialIntelLive(null);
        }

        setServerDraftDone(
          Number(data.completed || 0) + Number(data.failed || 0)
        );
        setServerDraftFailed(Number(data.failed || 0));
        setServerDraftTotal(Number(data.totalMissions || 0));
        setServerDraftCurrent(data.currentBrandName || "");
        setAutoWriteCurrent(data.currentBrandName || "");
        setAutoWriteQueueLen(
          Math.max(
            0,
            Number(data.totalMissions || 0) -
              Number(data.completed || 0) -
              Number(data.failed || 0)
          )
        );

        const doneItems = (data.items || []).filter((it) => {
          if (it.status !== "done") return false;
          return (
            Boolean(String(it.draftSubject || "").trim()) &&
            Boolean(String(it.draftBodyHtml || "").trim())
          );
        });
        if (doneItems.length > 0) {
          const freshReady = doneItems.filter(
            (it) => !readyKeysRef.current.includes(it.missionId)
          );
          setReadyKeys((prev) => {
            const next = new Set(prev);
            for (const it of doneItems) next.add(it.missionId);
            return Array.from(next);
          });
          setLocalDrafts((prev) => {
            const next = { ...prev };
            for (const it of doneItems) {
              next[it.missionId] = {
                subject: String(it.draftSubject || "").trim(),
                bodyHtml: String(it.draftBodyHtml || "").trim(),
              };
              autoWriteDoneKeysRef.current.add(it.missionId);
              pendingServerDraftKeysRef.current.delete(it.missionId);
            }
            return next;
          });
          if (freshReady.length > 0) onDraftsWritten?.();
        }
        const completedNow = Number(data.completed || 0);
        if (completedNow > serverDraftNotifiedCompletedRef.current) {
          serverDraftNotifiedCompletedRef.current = completedNow;
          onDraftsWritten?.();
        }

        const terminal = ["completed", "failed", "cancelled"].includes(
          String(data.status || "")
        );
        if (terminal) {
          stopServerDraftPoll();
          setServerDraftRunning(false);
          setServerDraftJobId(null);
          setAutoWriteCurrent("");
          setAutoWriteQueueLen(0);
          const ok = Number(data.completed || 0);
          const fail = Number(data.failed || 0);
          onDraftsWritten?.();
          onFlash?.(
            data.status === "cancelled" || (ok === 0 && fail > 0)
              ? "error"
              : "success",
            data.status === "cancelled"
              ? `Rédaction serveur arrêtée (${ok} OK${fail ? `, ${fail} échec(s)` : ""}).`
              : ok > 0
                ? `Mails rédigés serveur · ${ok}${
                    fail ? ` · ${fail} échec(s)` : ""
                  }. Contrôle dans « Prêt à contrôler ».`
                : "Rédaction serveur échouée — réessaie."
          );
          // Enchaîne s’il reste des marques fittées en attente.
          const leftover = Array.from(pendingServerDraftKeysRef.current).filter(
            (k) =>
              !autoWriteDoneKeysRef.current.has(k) &&
              !readyKeysRef.current.includes(k) &&
              !serverDraftQueuedRef.current.has(k)
          );
          if (leftover.length > 0 && autoWriteAfterFitRef.current) {
            startIndivServerDraftRef.current(leftover);
          }
        }
      } catch (e) {
        console.error("[outreach-casting] poll indiv draft:", e);
      }
    },
    [stopServerDraftPoll, onDraftsWritten, onFlash]
  );

  const startIndivServerDraft = useCallback(
    async (keys?: string[]) => {
      if (!lockedTalentId || serverDraftStartingRef.current) return;
      const source =
        keys && keys.length > 0
          ? keys
          : Array.from(pendingServerDraftKeysRef.current);
      const missionIds = [
        ...new Set(
          source.filter((k) => {
            if (!k) return false;
            if (autoWriteDoneKeysRef.current.has(k)) return false;
            if (readyKeysRef.current.includes(k)) return false;
            if (localDraftsRef.current[k]) return false;
            if (serverDraftQueuedRef.current.has(k)) return false;
            return true;
          })
        ),
      ];
      if (missionIds.length === 0) return;
      if (serverDraftJobId && serverDraftRunning) {
        for (const k of missionIds) pendingServerDraftKeysRef.current.add(k);
        return;
      }

      serverDraftStartingRef.current = true;
      for (const k of missionIds) serverDraftQueuedRef.current.add(k);
      try {
        // Job déjà chaîné par le worker fit → on poll, pas de doublon.
        const existingRes = await fetch(
          `/api/casting/indiv-draft-jobs?talentId=${encodeURIComponent(lockedTalentId)}`,
          { credentials: "include" }
        );
        const existing = (await existingRes.json().catch(() => ({}))) as {
          active?: {
            id: string;
            status: string;
            totalMissions?: number;
            completed?: number;
            failed?: number;
            currentBrandName?: string | null;
          } | null;
        };
        if (
          existingRes.ok &&
          existing.active?.id &&
          ["pending", "running"].includes(existing.active.status)
        ) {
          for (const k of missionIds) {
            pendingServerDraftKeysRef.current.delete(k);
          }
          setServerDraftJobId(existing.active.id);
          setServerDraftRunning(true);
          setServerDraftTotal(Number(existing.active.totalMissions || 0));
          setServerDraftDone(
            Number(existing.active.completed || 0) +
              Number(existing.active.failed || 0)
          );
          setServerDraftFailed(Number(existing.active.failed || 0));
          setServerDraftCurrent(existing.active.currentBrandName || "");
          setAutoWriteCurrent(existing.active.currentBrandName || "");
          onFlash?.(
            "success",
            "Rédaction serveur déjà en cours (enchaînée après le fit)."
          );
          stopServerDraftPoll();
          void pollIndivServerDraft(existing.active.id);
          serverDraftPollRef.current = setInterval(() => {
            void pollIndivServerDraft(existing.active!.id);
          }, 3000);
          return;
        }

        const items = missionIds.map((missionId) => {
          const brand = brandsWithCache.find((b) => b.groupKey === missionId);
          const pitch = brand
            ? pitchOverride[brand.groupKey] || defaultPitchBrand(brand)
            : "";
          const draftContext = String(
            draftContextByBrand[missionId] ?? brand?.draftContext ?? ""
          ).trim();
          return {
            missionId,
            talentId: lockedTalentId,
            brandName: pitch || brand?.company || "Marque",
            draftContext: draftContext || null,
          };
        });
        // Persiste le contexte ops avant le job pour que le prompt s'y adapte.
        await Promise.all(
          items.map(async (it) => {
            if (it.draftContext === null && !draftContextByBrand[it.missionId]) {
              // Rien saisi et rien en DB → pas de PATCH inutile.
              if (!brandsWithCache.find((b) => b.groupKey === it.missionId)?.draftContext) {
                return;
              }
            }
            try {
              await fetch("/api/strategy/contact-missions", {
                method: "PATCH",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  missionId: it.missionId,
                  draftContext: it.draftContext,
                }),
              });
            } catch {
              /* best-effort : le job relira aussi draftContext du payload */
            }
          })
        );
        const res = await fetch("/api/casting/indiv-draft-jobs", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            talentId: lockedTalentId,
            items,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          jobId?: string;
          totalMissions?: number;
          message?: string;
          error?: string;
        };
        if (!res.ok || !data.jobId) {
          throw new Error(
            typeof data.error === "string"
              ? data.error
              : "Impossible de lancer la rédaction serveur"
          );
        }
        for (const k of missionIds) {
          pendingServerDraftKeysRef.current.delete(k);
        }
        try {
          const rest = Array.from(pendingServerDraftKeysRef.current);
          if (rest.length === 0) {
            sessionStorage.removeItem(
              `casting-indiv-pending-draft:${lockedTalentId}`
            );
          } else {
            sessionStorage.setItem(
              `casting-indiv-pending-draft:${lockedTalentId}`,
              JSON.stringify(rest)
            );
          }
        } catch {
          /* ignore */
        }
        setServerDraftJobId(data.jobId);
        setServerDraftRunning(true);
        setServerDraftDone(0);
        setServerDraftFailed(0);
        setServerDraftTotal(Number(data.totalMissions || items.length));
        setServerDraftCurrent(items[0]?.brandName || "");
        setAutoWriteCurrent(items[0]?.brandName || "");
        setAutoWriteQueueLen(items.length);
        onFlash?.(
          "success",
          data.message ||
            `Rédaction serveur (${items.length}) — tu peux quitter la page.`
        );
        stopServerDraftPoll();
        void pollIndivServerDraft(data.jobId);
        serverDraftPollRef.current = setInterval(() => {
          void pollIndivServerDraft(data.jobId!);
        }, 3000);
      } catch (e) {
        for (const k of missionIds) serverDraftQueuedRef.current.delete(k);
        setServerDraftRunning(false);
        setServerDraftJobId(null);
        onFlash?.(
          "error",
          `${e instanceof Error ? e.message : "Rédaction serveur impossible."} — bascule rédaction navigateur.`
        );
        // Fallback : même qualité client si le job serveur refuse.
        for (const k of missionIds) {
          enqueueAutoWriteRef.current(k, [lockedTalentId]);
        }
      } finally {
        serverDraftStartingRef.current = false;
      }
    },
    [
      lockedTalentId,
      serverDraftJobId,
      serverDraftRunning,
      brandsWithCache,
      pitchOverride,
      draftContextByBrand,
      stopServerDraftPoll,
      pollIndivServerDraft,
      onFlash,
    ]
  );

  useEffect(() => {
    startIndivServerDraftRef.current = (keys?: string[]) => {
      void startIndivServerDraft(keys);
    };
  }, [startIndivServerDraft]);

  const pollProjectServerDraft = useCallback(
    async (jobId: string) => {
      try {
        const res = await fetch(`/api/casting/project-draft-jobs/${jobId}`, {
          credentials: "include",
        });
        const data = (await res.json().catch(() => ({}))) as {
          status?: string;
          totalMissions?: number;
          completed?: number;
          failed?: number;
          currentBrandName?: string | null;
          items?: Array<{
            missionId: string;
            brandName: string;
            status: string;
            error?: string | null;
            draftSubject?: string | null;
            draftBodyHtml?: string | null;
          }>;
        };
        if (!res.ok) return;

        const completed = Number(data.completed || 0);
        const failed = Number(data.failed || 0);
        const total = Number(data.totalMissions || 0);
        setServerDraftDone(completed + failed);
        setServerDraftFailed(failed);
        setServerDraftTotal(total);
        setServerDraftCurrent(data.currentBrandName || "");
        setAutoWriteCurrent(data.currentBrandName || "");

        for (const it of data.items || []) {
          if (it.status !== "done") continue;
          pendingServerDraftKeysRef.current.delete(it.missionId);
          serverDraftQueuedRef.current.delete(it.missionId);
          const subject = String(it.draftSubject || "").trim();
          const bodyHtml = String(it.draftBodyHtml || "").trim();
          if (!subject || !bodyHtml) continue;
          const brand = brandsWithCache.find((b) => b.groupKey === it.missionId);
          if (!brand) continue;
          if (
            !localDraftsRef.current[it.missionId] &&
            !readyKeysRef.current.includes(it.missionId)
          ) {
            setLocalDrafts((prev) => ({
              ...prev,
              [it.missionId]: { subject, bodyHtml },
            }));
            setReadyKeys((prev) =>
              prev.includes(it.missionId) ? prev : [...prev, it.missionId]
            );
            autoWriteDoneKeysRef.current.add(it.missionId);
          }
        }

        setAutoWriteQueueLen(Math.max(0, total - completed - failed));

        // Si la file ne bouge plus (serveur relancé / kick perdu) → re-kick.
        const progressKey = `${completed}:${failed}:${data.currentBrandName || ""}:${data.status || ""}`;
        if (
          data.status === "pending" ||
          data.status === "running"
        ) {
          const prev = projectDraftProgressRef.current;
          if (prev.key === progressKey) {
            prev.stagnant += 1;
          } else {
            projectDraftProgressRef.current = { key: progressKey, stagnant: 0 };
          }
          const now = Date.now();
          if (
            projectDraftProgressRef.current.stagnant >= 2 &&
            now - projectDraftNudgeAtRef.current > 15_000
          ) {
            projectDraftNudgeAtRef.current = now;
            void fetch(`/api/casting/project-draft-jobs/${jobId}/process`, {
              method: "POST",
              credentials: "include",
              headers: { "Content-Type": "application/json" },
              body: "{}",
            }).catch(() => {});
          }
        } else {
          projectDraftProgressRef.current = { key: "", stagnant: 0 };
        }

        if (completed > serverDraftNotifiedCompletedRef.current) {
          serverDraftNotifiedCompletedRef.current = completed;
          onDraftsWritten?.();
        }

        if (
          data.status === "completed" ||
          data.status === "failed" ||
          data.status === "cancelled"
        ) {
          stopServerDraftPoll();
          setServerDraftRunning(false);
          setServerDraftJobId(null);
          setServerDraftCurrent("");
          setAutoWriteQueueLen(0);
          setPhase("review");
          onDraftsWritten?.();
          if (campaignId) {
            try {
              sessionStorage.removeItem(
                `casting-project-pending-draft:${campaignId}`
              );
            } catch {
              /* ignore */
            }
          }
          if (data.status === "completed") {
            onFlash?.(
              "success",
              `Rédaction projet terminée (${completed} ok${
                failed > 0 ? `, ${failed} échec(s)` : ""
              }).`
            );
          } else if (data.status === "failed") {
            onFlash?.(
              "error",
              `Rédaction projet échouée (${failed} échec(s)).`
            );
          } else if (data.status === "cancelled") {
            onFlash?.(
              "error",
              `Rédaction projet arrêtée (${completed} ok${
                failed > 0 ? `, ${failed} échec(s)` : ""
              }).`
            );
          }
          // Marques ajoutées pendant le job (stash) → relance.
          const leftover = Array.from(pendingServerDraftKeysRef.current).filter(
            (k) =>
              !autoWriteDoneKeysRef.current.has(k) &&
              !readyKeysRef.current.includes(k) &&
              !serverDraftQueuedRef.current.has(k)
          );
          if (leftover.length > 0) {
            startProjectServerDraftRef.current(leftover);
          }
        }
      } catch (e) {
        console.error("[outreach-casting] poll project draft:", e);
      }
    },
    [stopServerDraftPoll, onDraftsWritten, onFlash, brandsWithCache, campaignId]
  );

  const startProjectServerDraft = useCallback(
    async (keys?: string[]) => {
      if (!isProjectMode || !campaignId || serverDraftStartingRef.current) {
        return;
      }
      const source =
        keys && keys.length > 0
          ? keys
          : Array.from(pendingServerDraftKeysRef.current);
      const missionIds = [
        ...new Set(
          source.filter((k) => {
            if (!k) return false;
            if (autoWriteDoneKeysRef.current.has(k)) return false;
            if (readyKeysRef.current.includes(k)) return false;
            if (localDraftsRef.current[k]) return false;
            if (serverDraftQueuedRef.current.has(k)) return false;
            return true;
          })
        ),
      ];
      // Si aucun keys passé → toutes les marques éligibles du lot.
      const pool =
        missionIds.length > 0
          ? missionIds
          : brandsWithCache
              .filter((b) => {
                if (skipped.has(b.groupKey)) return false;
                if (autoWriteDoneKeysRef.current.has(b.groupKey)) return false;
                if (readyKeysRef.current.includes(b.groupKey)) return false;
                if (localDraftsRef.current[b.groupKey]) return false;
                return (selectedByBrand[b.groupKey] || []).length > 0;
              })
              .map((b) => b.groupKey);
      if (pool.length === 0) {
        onFlash?.("error", "Aucune marque à rédiger.");
        return;
      }

      // Job déjà en cours + un autre POST en vol → stash (sera flushé en fin de poll).
      if (serverDraftStartingRef.current) {
        for (const k of pool) pendingServerDraftKeysRef.current.add(k);
        return;
      }

      serverDraftStartingRef.current = true;
      for (const k of pool) serverDraftQueuedRef.current.add(k);
      const wasRunning = Boolean(serverDraftJobId && serverDraftRunning);
      try {
        const items = pool.map((missionId) => {
          const brand = brandsWithCache.find((b) => b.groupKey === missionId);
          const pitch = brand
            ? pitchOverride[brand.groupKey] || defaultPitchBrand(brand)
            : "";
          const draftContext = String(
            draftContextByBrand[missionId] ?? brand?.draftContext ?? ""
          ).trim();
          return {
            missionId,
            brandName: pitch || brand?.company || "Marque",
            talentIds: selectedByBrand[missionId] || brand?.selectedTalentIds || [],
            draftContext: draftContext || null,
          };
        });

        const res = await fetch("/api/casting/project-draft-jobs", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            campaignId,
            items,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          jobId?: string;
          totalMissions?: number;
          completed?: number;
          failed?: number;
          currentBrandName?: string | null;
          appended?: number;
          message?: string;
          error?: string;
        };
        if (!res.ok || !data.jobId) {
          throw new Error(
            typeof data.error === "string"
              ? data.error
              : "Impossible de lancer la rédaction serveur"
          );
        }
        for (const k of pool) {
          pendingServerDraftKeysRef.current.delete(k);
        }
        try {
          const prevRaw = sessionStorage.getItem(
            `casting-project-pending-draft:${campaignId}`
          );
          const prev = prevRaw ? (JSON.parse(prevRaw) as string[]) : [];
          const merged = [
            ...new Set([
              ...(Array.isArray(prev) ? prev : []),
              ...pool,
            ]),
          ];
          sessionStorage.setItem(
            `casting-project-pending-draft:${campaignId}`,
            JSON.stringify(merged)
          );
        } catch {
          /* ignore */
        }
        setServerDraftJobId(data.jobId);
        setServerDraftRunning(true);
        const total = Number(data.totalMissions || items.length);
        const completed = Number(data.completed || 0);
        const failed = Number(data.failed || 0);
        // Ne pas reset la barre si on append sur un job déjà en cours.
        setServerDraftTotal(total);
        setServerDraftDone(completed + failed);
        setServerDraftFailed(failed);
        setServerDraftCurrent(
          data.currentBrandName || items[0]?.brandName || ""
        );
        setAutoWriteCurrent(
          data.currentBrandName || items[0]?.brandName || ""
        );
        setAutoWriteQueueLen(Math.max(0, total - completed - failed));
        setPhase("review");
        onFlash?.(
          "success",
          data.message ||
            `Rédaction serveur (${items.length}) — tu peux quitter la page.`
        );
        if (!wasRunning || serverDraftJobId !== data.jobId) {
          stopServerDraftPoll();
          void pollProjectServerDraft(data.jobId);
          serverDraftPollRef.current = setInterval(() => {
            void pollProjectServerDraft(data.jobId!);
          }, 3000);
        } else {
          void pollProjectServerDraft(data.jobId);
        }
      } catch (e) {
        for (const k of pool) serverDraftQueuedRef.current.delete(k);
        const msg =
          e instanceof Error ? e.message : "Rédaction serveur impossible.";
        const alreadyDone =
          /aucune mission éligible|déjà/i.test(msg) ||
          /brouillon/i.test(msg);
        if (alreadyDone && campaignId) {
          try {
            sessionStorage.removeItem(
              `casting-project-pending-draft:${campaignId}`
            );
          } catch {
            /* ignore */
          }
          for (const k of pool) {
            pendingServerDraftKeysRef.current.delete(k);
            autoWriteDoneKeysRef.current.add(k);
          }
          onFlash?.("success", "Brouillons déjà prêts — rien à relancer.");
        } else {
          if (!wasRunning) {
            setServerDraftRunning(false);
            setServerDraftJobId(null);
          }
          onFlash?.(
            "error",
            `${msg} — bascule rédaction navigateur.`
          );
          for (const k of pool) {
            const tids = selectedByBrand[k] || [];
            if (tids.length > 0) enqueueAutoWriteRef.current(k, tids);
          }
        }
      } finally {
        serverDraftStartingRef.current = false;
      }
    },
    [
      isProjectMode,
      campaignId,
      serverDraftJobId,
      serverDraftRunning,
      brandsWithCache,
      skipped,
      selectedByBrand,
      pitchOverride,
      draftContextByBrand,
      stopServerDraftPoll,
      pollProjectServerDraft,
      onFlash,
    ]
  );

  useEffect(() => {
    startProjectServerDraftRef.current = (keys?: string[]) => {
      void startProjectServerDraft(keys);
    };
  }, [startProjectServerDraft]);

  const pollOutreachServerDraft = useCallback(
    async (jobId: string) => {
      try {
        const res = await fetch(`/api/casting/outreach-draft-jobs/${jobId}`, {
          credentials: "include",
        });
        const data = (await res.json().catch(() => ({}))) as {
          status?: string;
          completed?: number;
          failed?: number;
          totalBrands?: number;
          currentBrandName?: string | null;
          items?: Array<{
            groupKey: string;
            brandName?: string;
            company?: string | null;
            status: string;
            draftSubject?: string | null;
            draftBodyHtml?: string | null;
            chatVps?: OutreachChatVpsRecap | null;
            leynaExchange?: OutreachCachedLeynaExchange | null;
          }>;
        };
        if (!res.ok) return;

        setServerDraftDone(
          Number(data.completed || 0) + Number(data.failed || 0)
        );
        setServerDraftFailed(Number(data.failed || 0));
        setServerDraftTotal(Number(data.totalBrands || 0));
        setServerDraftCurrent(data.currentBrandName || "");
        setAutoWriteCurrent(data.currentBrandName || "");
        setAutoWriteQueueLen(
          Math.max(
            0,
            Number(data.totalBrands || 0) -
              Number(data.completed || 0) -
              Number(data.failed || 0)
          )
        );

        // Leyna scannée avant rédaction → cache UI tout de suite.
        let leynaCached = false;
        for (const it of data.items || []) {
          const raw = it.leynaExchange;
          if (!raw || typeof raw !== "object") continue;
          const pitch = String(it.brandName || "").trim();
          if (!pitch) continue;
          const payload: OutreachCachedLeynaExchange = {
            hasExchange: Boolean(raw.hasExchange),
            hasSentNoReplyOnly: Boolean(raw.hasSentNoReplyOnly),
            tone: raw.tone ?? null,
            bannerLabel: raw.bannerLabel ?? null,
            alerts: Array.isArray(raw.alerts) ? raw.alerts : [],
            promptBlockFr: raw.promptBlockFr || "",
            promptBlockEn: raw.promptBlockEn || "",
            scanStatus:
              raw.scanStatus || (raw.hasExchange ? "ok" : "empty"),
            fetchedAt: raw.fetchedAt || new Date().toISOString(),
            contacts: Array.isArray(raw.contacts) ? raw.contacts : [],
            ops:
              raw.ops && typeof raw.ops === "object"
                ? (raw.ops as OutreachCachedLeynaExchange["ops"])
                : null,
          };
          cacheOutreachLeynaExchangeMarkets(viewCacheMarkets, pitch, payload);
          leynaCached = true;
        }
        if (leynaCached) {
          setProjectCacheTick((n) => n + 1);
          setLeynaScanOpen(true);
        }

        // Tours Chat live (marque / shortlist) → UI dès qu’un tour est fini.
        const liveItems = (data.items || []).filter(
          (it) =>
            (it.status === "running" || it.status === "done") && it.chatVps
        );
        if (liveItems.length > 0) {
          setLocalDrafts((prev) => {
            const next = { ...prev };
            for (const it of liveItems) {
              const cv = it.chatVps;
              if (!cv) continue;
              next[it.groupKey] = {
                subject: next[it.groupKey]?.subject || "",
                bodyHtml: next[it.groupKey]?.bodyHtml || "",
                chatVps: {
                  ...(next[it.groupKey]?.chatVps || {}),
                  ...cv,
                },
              };
            }
            return next;
          });
          setSelectedByBrand((prev) => {
            let changed = false;
            const next = { ...prev };
            for (const it of liveItems) {
              let ids = Array.isArray(it.chatVps?.selectedTalentIds)
                ? it.chatVps!.selectedTalentIds!.filter(Boolean)
                : [];
              // Fallback : noms shortlist → ids roster (ex. Mélissa mal mappée côté serveur)
              if (
                ids.length === 0 &&
                Array.isArray(it.chatVps?.selectedTalentNames) &&
                it.chatVps!.selectedTalentNames!.length > 0
              ) {
                const norm = (s: string) =>
                  s
                    .normalize("NFD")
                    .replace(/[\u0300-\u036f]/g, "")
                    .toLowerCase()
                    .replace(/[^a-z0-9\s]/g, " ")
                    .replace(/\s+/g, " ")
                    .trim();
                const names = it.chatVps!.selectedTalentNames!.map(norm);
                ids = talents
                  .filter((t) => {
                    const full = norm(`${t.prenom || ""} ${t.nom || ""}`);
                    return names.some(
                      (n) =>
                        full === n ||
                        full.includes(n) ||
                        n.includes(full) ||
                        full.split(" ")[0] === n.split(" ")[0]
                    );
                  })
                  .map((t) => t.id)
                  .filter(Boolean)
                  .slice(0, 8);
              }
              if (ids.length === 0) continue;
              const prevIds = prev[it.groupKey] || [];
              const same =
                prevIds.length === ids.length &&
                ids.every((id) => prevIds.includes(id));
              if (!same) {
                next[it.groupKey] = ids;
                selectedByBrandRef.current = {
                  ...selectedByBrandRef.current,
                  [it.groupKey]: ids,
                };
                changed = true;
              }
            }
            return changed ? next : prev;
          });
          setProjectCacheTick((n) => n + 1);
        }

        // Prêt = status done + sujet + corps (reste visible dans le lot).
        const doneItems = (data.items || []).filter((it) => {
          if (it.status !== "done") return false;
          const subject = String(it.draftSubject || "").trim();
          const bodyHtml = String(it.draftBodyHtml || "").trim();
          return Boolean(subject && bodyHtml);
        });
        if (doneItems.length > 0) {
          const freshReady = doneItems.filter(
            (it) => !readyKeysRef.current.includes(it.groupKey)
          );
          setReadyKeys((prev) => {
            const next = new Set(prev);
            for (const it of doneItems) next.add(it.groupKey);
            return Array.from(next);
          });
          setLocalDrafts((prev) => {
            const next = { ...prev };
            for (const it of doneItems) {
              const subject = String(it.draftSubject || "").trim();
              const bodyHtml = String(it.draftBodyHtml || "").trim();
              next[it.groupKey] = {
                subject,
                bodyHtml,
                chatVps: it.chatVps || prev[it.groupKey]?.chatVps || null,
              };
              autoWriteDoneKeysRef.current.add(it.groupKey);
              pendingServerDraftKeysRef.current.delete(it.groupKey);
            }
            return next;
          });
          // Sync file Outreach (badge Prêt) — la marque reste dans le wizard.
          if (freshReady.length > 0) onDraftsWritten?.();
        }
        // Échec : retire « Mail prêt » / aperçu local (sinon l’ancien brouillon reste).
        const failedItems = (data.items || []).filter(
          (it) => it.status === "failed" || it.status === "skipped"
        );
        if (failedItems.length > 0) {
          const failedKeys = new Set(failedItems.map((it) => it.groupKey));
          for (const k of failedKeys) {
            autoWriteDoneKeysRef.current.delete(k);
            serverDraftQueuedRef.current.delete(k);
            pendingServerDraftKeysRef.current.delete(k);
          }
          setReadyKeys((prev) => prev.filter((k) => !failedKeys.has(k)));
          setLocalDrafts((prev) => {
            let changed = false;
            const next = { ...prev };
            for (const k of failedKeys) {
              if (next[k]) {
                delete next[k];
                changed = true;
              }
            }
            return changed ? next : prev;
          });
        }
        // Rafraîchit la file Outreach au fur et à mesure (badge « Prêt à contrôler »)
        // sans attendre la fin du job VPS.
        const completedNow = Number(data.completed || 0);
        if (completedNow > serverDraftNotifiedCompletedRef.current) {
          serverDraftNotifiedCompletedRef.current = completedNow;
          onDraftsWritten?.();
        }

        const terminal = ["completed", "failed", "cancelled"].includes(
          String(data.status || "")
        );
        if (terminal) {
          stopServerDraftPoll();
          setServerDraftRunning(false);
          setServerDraftJobId(null);
          setAutoWriteCurrent("");
          setAutoWriteQueueLen(0);
          const ok = Number(data.completed || 0);
          const fail = Number(data.failed || 0);
          onDraftsWritten?.();
          onFlash?.(
            data.status === "cancelled" || (ok === 0 && fail > 0)
              ? "error"
              : "success",
            data.status === "cancelled"
              ? `Rédaction arrêtée (${ok} OK${fail ? `, ${fail} échec(s)` : ""}).`
              : ok > 0
                ? `Mails rédigés · ${ok}${
                    fail ? ` · ${fail} échec(s)` : ""
                  }. Contrôle dans « Prêt à contrôler ».`
                : "Rédaction échouée — réessaie."
          );
          const leftover = Array.from(pendingServerDraftKeysRef.current).filter(
            (k) =>
              !autoWriteDoneKeysRef.current.has(k) &&
              !readyKeysRef.current.includes(k) &&
              !serverDraftQueuedRef.current.has(k)
          );
          if (leftover.length > 0 && autoWriteAfterFitRef.current) {
            startOutreachServerDraftRef.current(leftover);
          }
        }
      } catch (e) {
        console.error("[outreach-casting] poll outreach draft:", e);
      }
    },
    [stopServerDraftPoll, onDraftsWritten, onFlash, viewCacheMarkets, talents]
  );

  const startOutreachServerDraft = useCallback(
    async (
      keys?: string[],
      talentIdsByKey?: Record<string, string[]>,
      opts?: { forceRewrite?: boolean }
    ) => {
      if (lockedTalentId || serverDraftStartingRef.current) return;
      const forceRewrite = Boolean(opts?.forceRewrite);
      const source =
        keys && keys.length > 0
          ? keys
          : Array.from(pendingServerDraftKeysRef.current);
      const groupKeys = [
        ...new Set(
          source.filter((k) => {
            if (!k) return false;
            // Relance explicite : on ignore les verrous « déjà prêt ».
            if (!forceRewrite) {
              if (autoWriteDoneKeysRef.current.has(k)) return false;
              if (readyKeysRef.current.includes(k)) return false;
              if (localDraftsRef.current[k]) return false;
            }
            if (serverDraftQueuedRef.current.has(k)) return false;
            return true;
          })
        ),
      ];
      if (groupKeys.length === 0) return;
      if (serverDraftJobId && serverDraftRunning) {
        for (const k of groupKeys) pendingServerDraftKeysRef.current.add(k);
        return;
      }

      serverDraftStartingRef.current = true;
      for (const k of groupKeys) serverDraftQueuedRef.current.add(k);
      try {
        const liveBrandCache = loadOutreachBrandResearchCacheMarkets(
          viewCacheMarkets
        );
        const items = groupKeys
          .map((groupKey) => {
            const brand = brandsWithCache.find((b) => b.groupKey === groupKey);
            if (!brand) return null;
            const pitch =
              pitchOverride[brand.groupKey] || defaultPitchBrand(brand);
            const fitsMap = fitByBrandRef.current[groupKey] || {};
            const fromOverride = (talentIdsByKey?.[groupKey] || [])
              .map((id) => String(id || "").trim())
              .filter(Boolean);
            const fromSelection = (
              selectedByBrandRef.current[groupKey] || []
            )
              .map((id) => String(id || "").trim())
              .filter(Boolean);
            const fromOui = autoPickRecommended(
              Object.values(fitsMap),
              8
            );
            // Override (Relancer) > sélection UI explicite > OUI casting.
            // Ne JAMAIS écraser une sélection UI par les OUI (sinon « anciens
            // talents » au relance — cas Printemps).
            const talentIds = (
              fromOverride.length > 0
                ? fromOverride
                : fromSelection.length > 0
                  ? fromSelection
                  : fromOui
            ).slice(0, fromOverride.length > 0 ? 30 : 8);
            // Mail prêt → hors wizard sauf Relancer (forceRewrite).
            // WAITING / STOPPED → jamais réécrit.
            // TO_RECONTACT : toujours éligible (a forcément un lastSentAt).
            const targetIds = brand.targets
              .filter((t) => {
                const st = String(t.status || "TO_CONTACT").toUpperCase();
                if (st === "WAITING" || st === "STOPPED") return false;
                if (st === "TO_RECONTACT") return true;
                if (forceRewrite) return true;
                // Cycle encore non envoyé : lastSentAt = déjà parti → skip.
                if ((t as { lastSentAt?: string | null }).lastSentAt) {
                  return false;
                }
                const hasDraft =
                  Boolean((t.draftSubject || "").trim()) &&
                  Boolean((t.draftBodyHtml || "").trim());
                return !hasDraft;
              })
              .map((t) => t.id)
              .filter(Boolean);
            const brandResearch =
              lookupOutreachBrandCache(
                liveBrandCache,
                pitch,
                brand.company,
                ...(brand.coveredBrands || [])
              ) || {
                recentCampaigns: "",
                newProducts: "",
                availabilityFrEu: "",
                brandPositioning: "",
                influenceStrategy: "",
              };
            if (talentIds.length === 0 || targetIds.length === 0) {
              return null;
            }
            const rosterFits = talentIds
              .map((id) => fitsMap[id])
              .filter(Boolean);
            return {
              groupKey,
              brandName: pitch || brand.company,
              company: brand.company,
              pipeline: brand.pipeline === "BENELUX" ? "BENELUX" : "FR",
              targetIds,
              talentIds,
              brandResearch,
              rosterFits,
            };
          })
          .filter((it): it is NonNullable<typeof it> => Boolean(it));

        if (items.length === 0) {
          throw new Error(
            "Impossible de lancer la rédaction (brief / talents / cibles manquants)."
          );
        }

        const res = await fetch("/api/casting/outreach-draft-jobs", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            market: fitMarketKey,
            items,
            forceRewrite,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          jobId?: string;
          totalBrands?: number;
          message?: string;
          error?: string;
        };
        if (!res.ok || !data.jobId) {
          throw new Error(
            typeof data.error === "string"
              ? data.error
              : "Impossible de lancer la rédaction"
          );
        }
        for (const it of items) {
          pendingServerDraftKeysRef.current.delete(it.groupKey);
          if (forceRewrite) {
            autoWriteDoneKeysRef.current.delete(it.groupKey);
          }
        }
        if (forceRewrite) {
          setReadyKeys((prev) =>
            prev.filter((k) => !items.some((it) => it.groupKey === k))
          );
          setLocalDrafts((prev) => {
            const next = { ...prev };
            for (const it of items) delete next[it.groupKey];
            return next;
          });
        }
        try {
          const rest = Array.from(pendingServerDraftKeysRef.current);
          const storageKey = `casting-outreach-pending-draft:${fitMarketKey}`;
          if (rest.length === 0) {
            sessionStorage.removeItem(storageKey);
          } else {
            sessionStorage.setItem(storageKey, JSON.stringify(rest));
          }
        } catch {
          /* ignore */
        }
        setServerDraftJobId(data.jobId);
        setServerDraftRunning(true);
        setServerDraftDone(0);
        setServerDraftFailed(0);
        setServerDraftTotal(Number(data.totalBrands || items.length));
        setServerDraftCurrent(items[0]?.brandName || "");
        setAutoWriteCurrent(items[0]?.brandName || "");
        setAutoWriteQueueLen(items.length);
        onFlash?.(
          "success",
          data.message ||
            (forceRewrite
              ? `Relance rédaction · ${items.length} marque${
                  items.length > 1 ? "s" : ""
                } — Contabo réécrit.`
              : `Rédaction · ${items.length} marque${
                  items.length > 1 ? "s" : ""
                } — tu peux quitter.`)
        );
        stopServerDraftPoll();
        void pollOutreachServerDraft(data.jobId);
        serverDraftPollRef.current = setInterval(() => {
          void pollOutreachServerDraft(data.jobId!);
        }, 1500);
      } catch (e) {
        for (const k of groupKeys) serverDraftQueuedRef.current.delete(k);
        setServerDraftRunning(false);
        setServerDraftJobId(null);
        const msg =
          e instanceof Error ? e.message : "Rédaction impossible.";
        // Contabo obligatoire en outreach — pas de bascule navigateur (qualité / file).
        const contaboMissing =
          /OUTREACH_CHAT_VPS_URL|VPS Chat|tunnel VPS outreach|Contabo/i.test(
            msg
          );
        onFlash?.(
          "error",
          contaboMissing
            ? `${msg} — pas de bascule navigateur (Contabo outreach requis).`
            : `${msg} — bascule rédaction navigateur.`
        );
        if (!contaboMissing) {
          for (const k of groupKeys) {
            const fitsMap = fitByBrandRef.current[k] || {};
            const ids = (
              talentIdsByKey?.[k] ||
              selectedByBrandRef.current[k] ||
              autoPickRecommended(Object.values(fitsMap), 8)
            ).slice(0, 8);
            if (ids.length > 0) enqueueAutoWriteRef.current(k, ids);
          }
        }
      } finally {
        serverDraftStartingRef.current = false;
      }
    },
    [
      lockedTalentId,
      serverDraftJobId,
      serverDraftRunning,
      brandsWithCache,
      pitchOverride,
      viewCacheMarkets,
      fitMarketKey,
      stopServerDraftPoll,
      pollOutreachServerDraft,
      onFlash,
    ]
  );

  useEffect(() => {
    startOutreachServerDraftRef.current = (
      keys?: string[],
      talentIdsByKey?: Record<string, string[]>,
      opts?: { forceRewrite?: boolean }
    ) => {
      void startOutreachServerDraft(keys, talentIdsByKey, opts);
    };
  }, [startOutreachServerDraft]);

  // Reprend un job rédaction projet actif (même après fermeture).
  useEffect(() => {
    if (!open || !isProjectMode || !campaignId) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(
          `/api/casting/project-draft-jobs?campaignId=${encodeURIComponent(campaignId)}`,
          { credentials: "include" }
        );
        const data = (await res.json().catch(() => ({}))) as {
          active?: {
            id: string;
            status: string;
            totalMissions?: number;
            completed?: number;
            failed?: number;
            currentBrandName?: string | null;
          } | null;
        };
        if (cancelled) return;
        if (
          res.ok &&
          data.active?.id &&
          ["pending", "running"].includes(data.active.status)
        ) {
          setServerDraftJobId(data.active.id);
          setServerDraftRunning(true);
          setServerDraftTotal(Number(data.active.totalMissions || 0));
          setServerDraftDone(
            Number(data.active.completed || 0) +
              Number(data.active.failed || 0)
          );
          setServerDraftFailed(Number(data.active.failed || 0));
          setServerDraftCurrent(data.active.currentBrandName || "");
          setAutoWriteCurrent(data.active.currentBrandName || "");
          setPhase("review");
          stopServerDraftPoll();
          void pollProjectServerDraft(data.active.id);
          serverDraftPollRef.current = setInterval(() => {
            void pollProjectServerDraft(data.active!.id);
          }, 3000);
          onFlash?.(
            "success",
            "Rédaction serveur reprise — tu peux quitter, ça continue."
          );
          return;
        }
        // Pas de relance auto depuis sessionStorage (évite boucle sans clic).
        try {
          sessionStorage.removeItem(
            `casting-project-pending-draft:${campaignId}`
          );
        } catch {
          /* ignore */
        }
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, isProjectMode, campaignId]); // eslint-disable-line react-hooks/exhaustive-deps -- snapshot à l’open

  // Reprend un job rédaction indiv actif (même après fermeture).
  useEffect(() => {
    if (!open || !lockedTalentId || isProjectMode) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(
          `/api/casting/indiv-draft-jobs?talentId=${encodeURIComponent(lockedTalentId)}`,
          { credentials: "include" }
        );
        const data = (await res.json().catch(() => ({}))) as {
          active?: {
            id: string;
            status: string;
            totalMissions?: number;
            completed?: number;
            failed?: number;
            currentBrandName?: string | null;
          } | null;
        };
        if (cancelled) return;
        if (res.ok && data.active?.id && ["pending", "running"].includes(data.active.status)) {
          setServerDraftJobId(data.active.id);
          setServerDraftRunning(true);
          setServerDraftTotal(Number(data.active.totalMissions || 0));
          setServerDraftDone(
            Number(data.active.completed || 0) + Number(data.active.failed || 0)
          );
          setServerDraftFailed(Number(data.active.failed || 0));
          setServerDraftCurrent(data.active.currentBrandName || "");
          setAutoWriteCurrent(data.active.currentBrandName || "");
          stopServerDraftPoll();
          void pollIndivServerDraft(data.active.id);
          serverDraftPollRef.current = setInterval(() => {
            void pollIndivServerDraft(data.active!.id);
          }, 3000);
          onFlash?.(
            "success",
            "Rédaction serveur reprise — tu peux quitter, ça continue."
          );
          return;
        }
        // Pas de relance auto depuis sessionStorage (évite boucle sans clic).
        try {
          sessionStorage.removeItem(
            `casting-indiv-pending-draft:${lockedTalentId}`
          );
        } catch {
          /* ignore */
        }
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, lockedTalentId]); // eslint-disable-line react-hooks/exhaustive-deps -- snapshot à l’open

  // Reprend un job rédaction outreach actif (même après fermeture).
  useEffect(() => {
    if (!open || lockedTalentId || isProjectMode) return;
    // « Ouvrir » sur mail déjà prêt : rester sur l’aperçu, sans reprise file marché.
    if (lotAlreadyReady) return;
    let cancelled = false;
    const marketKey = fitMarketKey;
    void (async () => {
      try {
        const res = await fetch(
          `/api/casting/outreach-draft-jobs?market=${encodeURIComponent(marketKey)}`,
          { credentials: "include" }
        );
        const data = (await res.json().catch(() => ({}))) as {
          active?: {
            id: string;
            status: string;
            totalBrands?: number;
            completed?: number;
            failed?: number;
            currentBrandName?: string | null;
          } | null;
        };
        if (cancelled) return;
        if (
          res.ok &&
          data.active?.id &&
          ["pending", "running"].includes(data.active.status)
        ) {
          setServerDraftJobId(data.active.id);
          setServerDraftRunning(true);
          setServerDraftTotal(Number(data.active.totalBrands || 0));
          setServerDraftDone(
            Number(data.active.completed || 0) + Number(data.active.failed || 0)
          );
          setServerDraftFailed(Number(data.active.failed || 0));
          setServerDraftCurrent(data.active.currentBrandName || "");
          setAutoWriteCurrent(data.active.currentBrandName || "");
          stopServerDraftPoll();
          void pollOutreachServerDraft(data.active.id);
          serverDraftPollRef.current = setInterval(() => {
            void pollOutreachServerDraft(data.active!.id);
          }, 1500);
          onFlash?.(
            "success",
            "Rédaction reprise — tu peux quitter, ça continue."
          );
          return;
        }
        // Pas de relance auto depuis sessionStorage : sinon le wizard
        // redémarre une rédaction alors que l’user n’a rien lancé.
        try {
          sessionStorage.removeItem(
            `casting-outreach-pending-draft:${marketKey}`
          );
        } catch {
          /* ignore */
        }
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, lockedTalentId, fitMarketKey, lotAlreadyReady]); // eslint-disable-line react-hooks/exhaustive-deps -- snapshot à l’open

  useEffect(() => {
    return () => {
      stopServerDraftPoll();
    };
  }, [stopServerDraftPoll]);

  /** Rédige la marque courante tout de suite (batch casting peut continuer). */
  const runWriteCurrentBrand = useCallback(async () => {
    if (!current || writingOneKey || phase === "writing") return;
    const ids = selectedByBrand[current.groupKey] || [];
    if (ids.length === 0) {
      onFlash?.("error", "Sélectionne au moins un talent.");
      return;
    }
    if (isIndivMode && lockedTalentId) {
      const fit = fitByBrand[current.groupKey]?.[lockedTalentId];
      if (!fit) {
        onFlash?.(
          "error",
          "Fit casting obligatoire — clique « Analyser le casting »."
        );
        return;
      }
    }

    // Déjà rédigé → ouvre le composer pour contrôler / envoyer.
    const existing =
      localDrafts[current.groupKey] ||
      (() => {
        const t = current.targets.find(
          (x) =>
            (x.draftSubject || "").trim() && (x.draftBodyHtml || "").trim()
        );
        return t
          ? {
              subject: String(t.draftSubject || "").trim(),
              bodyHtml: String(t.draftBodyHtml || "").trim(),
            }
          : null;
      })();
    // Outreach Contabo — Relancer vide le brouillon + réécrit avec la sélection UI.
    if (isOutreachMode) {
      if (globalWizardBusy && !serverDraftRunning) {
        onFlash?.(
          "error",
          `Un casting est déjà en cours (${globalWizardBusy.label}). Attends la fin.`
        );
        return;
      }
      if (serverDraftRunning) {
        onFlash?.(
          "error",
          "Une rédaction tourne déjà — attends ou arrête-la."
        );
        return;
      }
      // Relance : enlève les verrous locaux (sinon le bouton « Mail prêt » ne relaie rien).
      autoWriteDoneKeysRef.current.delete(current.groupKey);
      serverDraftQueuedRef.current.delete(current.groupKey);
      pendingServerDraftKeysRef.current.delete(current.groupKey);
      setReadyKeys((prev) => prev.filter((k) => k !== current.groupKey));
      setLocalDrafts((prev) => {
        if (!prev[current.groupKey]) return prev;
        const next = { ...prev };
        delete next[current.groupKey];
        return next;
      });
      await startOutreachServerDraft(
        [current.groupKey],
        { [current.groupKey]: ids },
        { forceRewrite: true }
      );
      return;
    }

    // Déjà prêt (hors outreach serveur) : reste dans le wizard.
    if (readyKeys.includes(current.groupKey) && existing) {
      onFlash?.(
        "success",
        `Mail prêt pour ${current.company} — relis l’aperçu puis Envoyer.`
      );
      return;
    }

    writeOneAbortRef.current?.abort();
    const ac = new AbortController();
    writeOneAbortRef.current = ac;
    setWritingOneKey(current.groupKey);

    try {
      const { needsNego } = await writeBrandDraft(current, ac.signal);
      if (ac.signal.aborted) return;
      setReadyKeys((prev) =>
        prev.includes(current.groupKey) ? prev : [...prev, current.groupKey]
      );
      if (needsNego) {
        setNegoReviewKeys((prev) =>
          prev.includes(current.groupKey) ? prev : [...prev, current.groupKey]
        );
      }
      onDraftsWritten?.();
      onFlash?.(
        "success",
        `Mail rédigé pour ${current.company} — aperçu ci-dessous.`
      );
      // Reste dans le wizard pour voir le mail (pas d’ouverture auto du composer).
    } catch (e) {
      if (ac.signal.aborted) return;
      console.error(`[outreach-casting] write-one ${current.company}:`, e);
      onFlash?.(
        "error",
        e instanceof Error ? e.message : "Rédaction impossible."
      );
    } finally {
      if (writeOneAbortRef.current === ac) {
        setWritingOneKey(null);
      }
    }
  }, [
    current,
    writingOneKey,
    phase,
    selectedByBrand,
    readyKeys,
    localDrafts,
    writeBrandDraft,
    onDraftsWritten,
    onFlash,
    isIndivMode,
    isOutreachMode,
    lockedTalentId,
    fitByBrand,
    serverDraftRunning,
    globalWizardBusy,
    startOutreachServerDraft,
  ]);

  const runWriteBatch = useCallback(async () => {
    if (phase === "writing" || writingOneKey) return;
    const targets = writableBrands;
    if (targets.length === 0) {
      onFlash?.("error", "Aucune marque avec talents sélectionnés.");
      return;
    }

    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setPhase("writing");
    setWriteDone(0);
    setWriteTotal(targets.length);
    setWriteFailed(0);
    setWriteCurrent(targets[0]?.company || "");
    const ready: string[] = [...readyKeys];
    const nego: string[] = [];
    let ok = 0;
    let fail = 0;

    for (const brand of targets) {
      if (ac.signal.aborted) break;
      const pitch =
        pitchOverride[brand.groupKey] || defaultPitchBrand(brand);
      setWriteCurrent(pitch || brand.company);

      try {
        const { needsNego } = await writeBrandDraft(brand, ac.signal);
        if (needsNego && !nego.includes(brand.groupKey)) {
          nego.push(brand.groupKey);
        }
        if (!ready.includes(brand.groupKey)) ready.push(brand.groupKey);
        ok += 1;
      } catch (e) {
        if (ac.signal.aborted) break;
        fail += 1;
        console.error(
          `[outreach-casting] write ${brand.company}:`,
          e
        );
      } finally {
        if (!ac.signal.aborted) {
          setWriteDone((d) => d + 1);
          setWriteFailed(fail);
        }
      }
    }

    if (ac.signal.aborted) {
      setPhase("review");
      return;
    }

    setReadyKeys(ready);
    setNegoReviewKeys(nego);
    setPhase("review");
    onDraftsWritten?.();
    if (fail > 0) {
      onFlash?.(
        "error",
        `Rédaction OK ${ok}/${targets.length}. ${fail} en échec — tu peux relancer.`
      );
    } else {
      onFlash?.(
        "success",
        `Mails rédigés (${ok}). Contrôle puis envoie marque par marque.`
      );
    }
  }, [
    phase,
    writingOneKey,
    writableBrands,
    readyKeys,
    pitchOverride,
    writeBrandDraft,
    onDraftsWritten,
    onFlash,
  ]);

  const stopWrite = useCallback(() => {
    abortRef.current?.abort();
    setPhase("review");
    onFlash?.("success", "Rédaction interrompue — brouillons déjà sauvés conservés.");
  }, [onFlash]);

  if (!open) return null;

  const pct =
    writeTotal > 0
      ? Math.min(100, Math.round((writeDone / writeTotal) * 100))
      : 0;

  return (
    <div
      className="fixed inset-0 z-[120] flex items-stretch justify-center bg-black/50 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={
        wizardTitle ||
        (isProjectMode
          ? "Wizard casting projet"
          : isIndivMode
            ? "Casting indiv"
            : "Wizard casting Outreach")
      }
    >
      <div
        className={`flex h-full w-full flex-col overflow-hidden bg-[#FBF8F4] shadow-2xl sm:h-[min(92vh,900px)] sm:rounded-2xl ${
          isIndivMode ? "max-w-5xl" : "max-w-6xl"
        }`}
        style={{ border: `1px solid ${OLD_ROSE}44` }}
      >
        {/* Header */}
        <div
          className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-2.5"
          style={{ borderColor: "#E5E0DA", background: "#fff" }}
        >
          <div className="min-w-0">
            <p
              className="m-0 text-sm font-semibold"
              style={{ fontFamily: "Spectral, serif", color: LICORICE }}
            >
              {wizardTitle ||
                (isProjectMode
                  ? "Wizard casting · Projet"
                  : isIndivMode
                    ? "Rédiger · INDIV"
                    : "Wizard casting · Outreach")}
            </p>
            {!isIndivMode ? (
              <p className="m-0 text-[11px] text-slate-500">
                {phase === "casting"
                  ? isProjectMode
                    ? `Talents figés · ${castingProgress.done}/${castingProgress.total} marques · VPS`
                    : `Sélection talents · ${castingProgress.done}/${castingProgress.total} marques`
                  : phase === "writing"
                    ? `Rédaction · ${writeCurrent || "…"}`
                    : `Contrôle · ${readyKeys.length} prêt${readyKeys.length > 1 ? "s" : ""}`}
              </p>
            ) : (
              <p className="m-0 text-[11px] text-slate-500">
                {current?.company || "Marque"}
                {lockedTalentId
                  ? ` · ${
                      talents.find((t) => t.id === lockedTalentId)
                        ? `${talents.find((t) => t.id === lockedTalentId)!.prenom} ${talents.find((t) => t.id === lockedTalentId)!.nom}`.trim()
                        : "Talent"
                    }`
                  : ""}
                {" · "}
                {castingProgress.done}/{castingProgress.total}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"
            aria-label="Fermer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Progress pills — uniquement marques encore dans le wizard */}
        {phase === "casting" && activeWizardBrands.length > 0 && (
          <div className="flex shrink-0 gap-1 overflow-x-auto border-b px-4 py-2" style={{ borderColor: "#E5E0DA" }}>
            {activeWizardBrands.map((b, i) => {
              const sel = (selectedByBrand[b.groupKey] || []).length;
              const isSkip = skipped.has(b.groupKey);
              const isDone =
                isIndivMode || isProjectMode
                  ? isSkip
                  : isSkip || sel > 0;
              const isCurrent = i === index;
              return (
                <button
                  key={b.groupKey}
                  type="button"
                  onClick={() => setIndex(i)}
                  title={b.company}
                  className="h-2 w-6 shrink-0 rounded-full transition"
                  style={{
                    background: isCurrent
                      ? LICORICE
                      : isDone
                        ? TEA_GREEN
                        : "#E5E0DA",
                  }}
                />
              );
            })}
          </div>
        )}

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto">
          {brandsWithCache.length === 0 ||
          (activeWizardBrands.length === 0 && !serverDraftRunning && !fitRunning) ? (
            <div className="p-8 text-center text-sm text-slate-500">
              {brandsWithCache.length === 0 && readyKeys.length === 0
                ? isIndivMode || isProjectMode
                  ? "Aucune marque dans ce lot."
                  : "Aucune marque à caster dans cette file. Recharge la page ou change d’onglet."
                : "Aucune marque restante dans ce lot."}
            </div>
          ) : isIndivMode && current ? (
            <IndivWizardWorkspace
              brandName={current.company}
              pitchName={currentPitch || current.company}
              presentationPdfUrl={effectivePresentationPdfUrl}
              presentationFileName={presentationFileName}
              attachPresentationPdf={attachPresentationPdf}
              onAttachPresentationPdfChange={onAttachPresentationPdfChange}
              talentName={
                lockedTalentId
                  ? (() => {
                      const t = talents.find((x) => x.id === lockedTalentId);
                      return t
                        ? `${t.prenom} ${t.nom}`.trim()
                        : current.creatorName || "Talent";
                    })()
                  : current.creatorName || "Talent"
              }
              ownerName={
                current.targets.find((t) => t.fromEmail)?.fromEmail?.includes(
                  "joey@"
                )
                  ? "Joey"
                  : "Leyna"
              }
              brandIndex={index + 1}
              brandTotal={activeWizardBrands.length}
              step={indivStep}
              onStepChange={setIndivStep}
              brandBrief={currentBrief}
              analyzingBrand={analyzingBrandKey === current.groupKey}
              onAnalyzeBrand={() => {
                void (async () => {
                  if (!current || analyzingBrandKey) return;
                  const pitch = currentPitch || current.company;
                  setAnalyzingBrandKey(current.groupKey);
                  try {
                    const res = await fetch("/api/casting/brand-research", {
                      method: "POST",
                      credentials: "include",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        brandName: pitch,
                        availabilityFocus:
                          lockedTalentId &&
                          isBelgianPays(
                            talents.find((t) => t.id === lockedTalentId)?.pays
                          )
                            ? "BE"
                            : "FR",
                        forceRefresh: true,
                        projectBrief: lockedTalentId
                          ? {
                              talentId: lockedTalentId,
                              creatorName: (() => {
                                if (current.creatorName)
                                  return current.creatorName;
                                const t = talents.find(
                                  (x) => x.id === lockedTalentId
                                );
                                return t
                                  ? `${t.prenom} ${t.nom}`.trim()
                                  : null;
                              })(),
                              targetBrand: pitch,
                              strategyReason: current.strategyReason || null,
                              recommendedAngle:
                                current.recommendedAngle || null,
                              objective: current.objective || null,
                              dos: current.dos || null,
                              donts: current.donts || null,
                              draftContext:
                                draftContextByBrand[current.groupKey] ||
                                current.draftContext ||
                                null,
                            }
                          : undefined,
                      }),
                    });
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok) {
                      throw new Error(
                        typeof data.error === "string"
                          ? data.error
                          : "Analyse marque impossible"
                      );
                    }
                    appliedBrandResearchRef.current.delete(current.groupKey);
                    applyBrandResearchLive(
                      current.groupKey,
                      pitch,
                      current.company,
                      data as OutreachCachedBrandResearch
                    );
                    onFlash?.(
                      "success",
                      `Brand Research · ${pitch} prêt`
                    );
                  } catch (e) {
                    onFlash?.(
                      "error",
                      e instanceof Error
                        ? e.message
                        : "Analyse marque impossible"
                    );
                  } finally {
                    setAnalyzingBrandKey(null);
                  }
                })();
              }}
              analyzingTalent={analyzingTalentKey === current.groupKey}
              onAnalyzeTalent={() => {
                void (async () => {
                  if (!current || !lockedTalentId || analyzingTalentKey) return;
                  const pitch = currentPitch || current.company;
                  setAnalyzingTalentKey(current.groupKey);
                  try {
                    const res = await fetch("/api/casting/talent-research", {
                      method: "POST",
                      credentials: "include",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        brandName: pitch,
                        talentIds: [lockedTalentId],
                        strategyReason: current.strategyReason || null,
                        recommendedAngle: current.recommendedAngle || null,
                        projectBrief: {
                          talentId: lockedTalentId,
                          creatorName: current.creatorName || null,
                          targetBrand: pitch,
                          strategyReason: current.strategyReason || null,
                          recommendedAngle: current.recommendedAngle || null,
                          objective: current.objective || null,
                          dos: current.dos || null,
                          donts: current.donts || null,
                          draftContext:
                            draftContextByBrand[current.groupKey] ||
                            current.draftContext ||
                            null,
                        },
                      }),
                    });
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok) {
                      throw new Error(
                        typeof data.error === "string"
                          ? data.error
                          : "Analyse talent impossible"
                      );
                    }
                    const list = Array.isArray(data.talents) ? data.talents : [];
                    cacheIndivTalentResearch(lockedTalentId, pitch, list);
                    setIndivCacheTick((n) => n + 1);
                    onFlash?.(
                      "success",
                      `Talent Research · ${current.creatorName || "talent"} prêt`
                    );
                  } catch (e) {
                    onFlash?.(
                      "error",
                      e instanceof Error
                        ? e.message
                        : "Analyse talent impossible"
                    );
                  } finally {
                    setAnalyzingTalentKey(null);
                  }
                })();
              }}
              talentCards={sortedTalents.map((t) => {
                const fit = currentFits[t.id];
                const researchList =
                  lockedTalentId && currentPitch
                    ? ((lookupIndivBrandCache(
                        loadIndivTalentResearchCache(lockedTalentId),
                        currentPitch,
                        current.company,
                        ...(current.coveredBrands || [])
                      ) as IndivCachedTalentResearchItem[] | null) || [])
                    : [];
                const research = researchList.find((r) => r.talentId === t.id);
                return {
                  id: t.id,
                  name: `${t.prenom} ${t.nom}`.trim(),
                  angle: fit?.suggestedAngle || null,
                  whyFit: fit?.whyFit || research?.whyRelevant || null,
                  summary: research
                    ? [research.whoTheyAre, research.contentThemes]
                        .filter(Boolean)
                        .join(" · ")
                    : null,
                };
              })}
              intel={currentCommercialIntel}
              liveProgress={
                serverDraftRunning &&
                commercialIntelLive &&
                (!commercialIntelLive.brandName ||
                  !currentPitch ||
                  String(commercialIntelLive.brandName)
                    .toLowerCase()
                    .includes(String(currentPitch).toLowerCase()) ||
                  String(currentPitch)
                    .toLowerCase()
                    .includes(
                      String(commercialIntelLive.brandName).toLowerCase()
                    ))
                  ? commercialIntelLive
                  : null
              }
              intelLoading={Boolean(
                serverDraftRunning &&
                  serverDraftCurrent &&
                  currentPitch &&
                  String(serverDraftCurrent)
                    .toLowerCase()
                    .includes(String(currentPitch).toLowerCase())
              )}
              onRefreshIntel={() => {
                startIndivServerDraftRef.current([current.groupKey]);
              }}
              onGenerateMail={() => {
                if (currentCommercialIntel?.canDraft === false) {
                  onFlash?.(
                    "error",
                    currentCommercialIntel.suspendReason ||
                      (currentCommercialIntel.blockingReasons || []).join(
                        " · "
                      ) ||
                      "Rédaction bloquée — mail non généré."
                  );
                  return;
                }
                setIndivStep("compose");
                startIndivServerDraftRef.current([current.groupKey]);
              }}
              draft={
                currentDraft
                  ? {
                      subject: currentDraft.subject,
                      bodyHtml: currentDraft.bodyHtml,
                    }
                  : null
              }
              recipients={current.targets
                .map((t) => {
                  const marketRaw = String(t.market || t.pipeline || "")
                    .trim()
                    .toUpperCase();
                  const market =
                    marketRaw === "BOTH" || marketRaw === "BENELUX"
                      ? (marketRaw as "BOTH" | "BENELUX")
                      : marketRaw === "FR"
                        ? ("FR" as const)
                        : null;
                  return {
                    name: `${t.firstname || ""} ${t.lastname || ""}`.trim(),
                    email: String(t.email || "").trim(),
                    market,
                  };
                })
                .filter((r) => r.email.includes("@"))}
              senderLabel={
                current.targets.find((t) => t.fromEmail)?.fromEmail ||
                "leyna@glowupagence.fr"
              }
              selectedEmails={
                selectedEmailsByBrand[current.groupKey] ??
                (isIndivMode
                  ? []
                  : current.targets
                      .map((t) => String(t.email || "").trim().toLowerCase())
                      .filter((e) => e.includes("@")))
              }
              onToggleRecipient={(email) => {
                const key = current.groupKey;
                const normalized = email.trim().toLowerCase();
                setSelectedEmailsByBrand((prev) => {
                  // Indiv : départ à [] (pas « tous cochés »). Autres modes : défaut = tous.
                  const defaults = isIndivMode
                    ? []
                    : current.targets
                        .map((t) => String(t.email || "").trim().toLowerCase())
                        .filter((e) => e.includes("@"));
                  const cur = Object.prototype.hasOwnProperty.call(prev, key)
                    ? prev[key]
                    : defaults;
                  const set = new Set(cur.map((e) => e.toLowerCase()));
                  const wasOn = set.has(normalized);
                  if (wasOn) set.delete(normalized);
                  else set.add(normalized);
                  // Activer le contact qu’on vient de cocher pour rédiger son mail.
                  if (!wasOn) {
                    setActiveRecipientByBrand((a) => ({
                      ...a,
                      [key]: normalized,
                    }));
                  }
                  return { ...prev, [key]: Array.from(set) };
                });
              }}
              draftContext={draftContextByBrand[current.groupKey] || ""}
              onDraftContextChange={(v) =>
                setDraftContextByBrand((prev) => ({
                  ...prev,
                  [current.groupKey]: v,
                }))
              }
              editing={editingDraftKey === current.groupKey}
              editSubject={editSubject}
              editBodyHtml={editBodyHtml}
              onEditSubject={setEditSubject}
              onEditBodyHtml={setEditBodyHtml}
              onToggleEdit={() => {
                if (editingDraftKey === current.groupKey) {
                  setEditingDraftKey(null);
                  return;
                }
                const activeEmail = String(
                  activeRecipientByBrand[current.groupKey] ||
                    current.targets.find((t) =>
                      String(t.email || "").includes("@")
                    )?.email ||
                    ""
                )
                  .trim()
                  .toLowerCase();
                const multi =
                  recipientDraftsByBrand[current.groupKey] || [];
                const hit = multi.find(
                  (d) => d.email.toLowerCase() === activeEmail
                );
                // Jamais préremplir avec le mail d’un autre contact (même si 1 seul coché).
                setEditingDraftKey(current.groupKey);
                setEditSubject(hit?.subject || "");
                setEditBodyHtml(hit?.bodyHtml || "");
                setIndivStep("compose");
              }}
              onSaveEdit={() => {
                void (async () => {
                  if (!current) return;
                  setSavingEdit(true);
                  try {
                    const subject = editSubject.trim();
                    const bodyHtml =
                      normalizeEditorHtmlForEmail(editBodyHtml) ||
                      editBodyHtml.trim();
                    if (!subject || !bodyHtml) {
                      onFlash?.(
                        "error",
                        "Objet et corps requis pour enregistrer ce mail."
                      );
                      return;
                    }
                    const activeEmail = String(
                      activeRecipientByBrand[current.groupKey] ||
                        current.targets.find((t) =>
                          String(t.email || "").includes("@")
                        )?.email ||
                        ""
                    )
                      .trim()
                      .toLowerCase();
                    if (!activeEmail.includes("@")) {
                      onFlash?.(
                        "error",
                        "Coche / active un contact avant d’enregistrer."
                      );
                      return;
                    }
                    const target = current.targets.find(
                      (t) =>
                        String(t.email || "")
                          .trim()
                          .toLowerCase() === activeEmail
                    );
                    const list = [
                      ...(recipientDraftsByBrand[current.groupKey] || []),
                    ];
                    const idx = list.findIndex(
                      (d) => d.email.toLowerCase() === activeEmail
                    );
                    const row = {
                      email: activeEmail,
                      name:
                        [target?.firstname, target?.lastname]
                          .filter(Boolean)
                          .join(" ")
                          .trim() || activeEmail.split("@")[0],
                      subject,
                      bodyHtml,
                      canSendCandidate: true,
                      needsManualReview: false,
                    };
                    if (idx >= 0) list[idx] = { ...list[idx], ...row };
                    else list.push(row);
                    setRecipientDraftsByBrand((prev) => ({
                      ...prev,
                      [current.groupKey]: list,
                    }));
                    // S’assurer que le contact est coché après enregistrement.
                    setSelectedEmailsByBrand((prev) => {
                      const cur = new Set(
                        (prev[current.groupKey] || []).map((e) =>
                          e.toLowerCase()
                        )
                      );
                      cur.add(activeEmail);
                      return {
                        ...prev,
                        [current.groupKey]: Array.from(cur),
                      };
                    });
                    await onSaveDraft(current, subject, bodyHtml, {
                      recipientDrafts: list,
                      activeRecipientEmail: activeEmail,
                    });
                    setLocalDrafts((prev) => ({
                      ...prev,
                      [current.groupKey]: {
                        ...prev[current.groupKey],
                        subject,
                        bodyHtml,
                        chatVps: prev[current.groupKey]?.chatVps || null,
                      },
                    }));
                    setEditingDraftKey(null);
                    onFlash?.(
                      "success",
                      `Mail enregistré pour ${row.name} · ${activeEmail}`
                    );
                  } catch (e) {
                    onFlash?.(
                      "error",
                      e instanceof Error
                        ? e.message
                        : "Impossible d’enregistrer."
                    );
                  } finally {
                    setSavingEdit(false);
                  }
                })();
              }}
              savingEdit={savingEdit}
              onSend={
                onSendBrand
                  ? () => {
                      void (async () => {
                        if (!current) return;
                        const activeEmail =
                          activeRecipientByBrand[current.groupKey] ||
                          current.targets.find((t) =>
                            String(t.email || "").includes("@")
                          )?.email ||
                          "";
                        const multi =
                          recipientDraftsByBrand[current.groupKey] || [];
                        const emailNorm = String(activeEmail)
                          .trim()
                          .toLowerCase();
                        const hit = multi.find(
                          (d) => d.email.toLowerCase() === emailNorm
                        );
                        // Jamais envoyer le brouillon d’un autre contact.
                        const draft =
                          hit?.subject?.trim() && hit?.bodyHtml?.trim()
                            ? {
                                subject: hit.subject,
                                bodyHtml: hit.bodyHtml,
                              }
                            : null;
                        if (!draft) {
                          onFlash?.(
                            "error",
                            "Brouillon manquant pour ce contact — Enregistrer d’abord."
                          );
                          return;
                        }
                        if (!emailNorm.includes("@")) {
                          onFlash?.(
                            "error",
                            "Aucun destinataire — impossible d’envoyer."
                          );
                          return;
                        }
                        setSendingKey(current.groupKey);
                        try {
                          if (!ensureWizardSchedule()) return;
                          await onSendBrand(
                            current.groupKey,
                            draft,
                            wizardSendOpts(emailNorm)
                          );
                          setSentEmailsByBrand((prev) => {
                            const cur = new Set(
                              (prev[current.groupKey] || []).map((e) =>
                                e.toLowerCase()
                              )
                            );
                            cur.add(emailNorm);
                            return {
                              ...prev,
                              [current.groupKey]: Array.from(cur),
                            };
                          });
                          onFlash?.(
                            "success",
                            wizardSendSuccess(
                              `Envoi dans 30 s → ${emailNorm} (tu peux annuler pendant le compte à rebours)`
                            )
                          );
                        } catch (e) {
                          onFlash?.(
                            "error",
                            e instanceof Error
                              ? e.message
                              : "Envoi impossible."
                          );
                        } finally {
                          setSendingKey(null);
                        }
                      })();
                    }
                  : undefined
              }
              onSendRecipient={
                onSendBrand
                  ? (email) => {
                      void (async () => {
                        if (!current) return;
                        const multi =
                          recipientDraftsByBrand[current.groupKey] || [];
                        const emailNorm = email.toLowerCase();
                        const hit = multi.find(
                          (d) => d.email.toLowerCase() === emailNorm
                        );
                        const draft =
                          hit?.subject?.trim() && hit?.bodyHtml?.trim()
                            ? {
                                subject: hit.subject,
                                bodyHtml: hit.bodyHtml,
                              }
                            : null;
                        if (!draft) {
                          onFlash?.(
                            "error",
                            "Brouillon manquant pour ce contact — Enregistrer d’abord."
                          );
                          return;
                        }
                        setSendingKey(current.groupKey);
                        try {
                          if (!ensureWizardSchedule()) return;
                          await onSendBrand(
                            current.groupKey,
                            draft,
                            wizardSendOpts(emailNorm)
                          );
                          setSentEmailsByBrand((prev) => {
                            const cur = new Set(
                              (prev[current.groupKey] || []).map((e) =>
                                e.toLowerCase()
                              )
                            );
                            cur.add(emailNorm);
                            return {
                              ...prev,
                              [current.groupKey]: Array.from(cur),
                            };
                          });
                          onFlash?.(
                            "success",
                            wizardSendSuccess(
                              `Envoi dans 30 s → ${email} (tu peux annuler pendant le compte à rebours)`
                            )
                          );
                        } catch (e) {
                          onFlash?.(
                            "error",
                            e instanceof Error
                              ? e.message
                              : "Envoi impossible."
                          );
                        } finally {
                          setSendingKey(null);
                        }
                      })();
                    }
                  : undefined
              }
              sending={sendingKey === current.groupKey}
              sent={sentKeys.includes(current.groupKey)}
              sendScheduleMode={sendScheduleMode}
              sendScheduledAt={sendScheduledAt}
              onSendScheduleModeChange={setSendScheduleMode}
              onSendScheduledAtChange={setSendScheduledAt}
              generating={
                writingOneKey === current.groupKey ||
                (serverDraftRunning &&
                  Boolean(serverDraftCurrent) &&
                  String(serverDraftCurrent)
                    .toLowerCase()
                    .includes(String(currentPitch || current.company).toLowerCase()))
              }
              pitchOptions={pitchNamesForBrand(current)}
              onPitchChange={(name) =>
                setPitchOverride((p) => ({
                  ...p,
                  [current.groupKey]: name,
                }))
              }
              joeyCold={current.targets.some((t) =>
                String(t.fromEmail || "")
                  .toLowerCase()
                  .startsWith("joey@")
              )}
              writingMeta={writingMetaByBrand[current.groupKey] || null}
              writingCompare={writingCompare}
              compareWritingBusy={compareWritingBusy}
              recipientDrafts={
                recipientDraftsByBrand[current.groupKey] || null
              }
              removingRecipient={removingRecipient}
              onRemoveRecipient={(email) => {
                void (async () => {
                  if (!current) return;
                  const key = current.groupKey;
                  const normalized = String(email || "")
                    .trim()
                    .toLowerCase();
                  if (!normalized.includes("@")) return;
                  setRemovingRecipient(true);
                  try {
                    const prevList =
                      recipientDraftsByBrand[key] || [];
                    const list = prevList.filter(
                      (d) => d.email.toLowerCase() !== normalized
                    );
                    setRecipientDraftsByBrand((prev) => ({
                      ...prev,
                      [key]: list,
                    }));
                    setSelectedEmailsByBrand((prev) => {
                      const cur = new Set(
                        (prev[key] || []).map((e) => e.toLowerCase())
                      );
                      cur.delete(normalized);
                      return { ...prev, [key]: Array.from(cur) };
                    });
                    const nextActive =
                      list[0]?.email ||
                      Array.from(
                        new Set(
                          (selectedEmailsByBrand[key] || [])
                            .map((e) => e.toLowerCase())
                            .filter((e) => e !== normalized)
                        )
                      )[0] ||
                      "";
                    setActiveRecipientByBrand((prev) => ({
                      ...prev,
                      [key]: nextActive,
                    }));
                    setEditingDraftKey(null);
                    const keep =
                      list.find(
                        (d) =>
                          d.email.toLowerCase() === nextActive.toLowerCase()
                      ) || list[0];
                    const subject =
                      keep?.subject ||
                      localDrafts[key]?.subject ||
                      "";
                    const bodyHtml =
                      keep?.bodyHtml ||
                      localDrafts[key]?.bodyHtml ||
                      "";
                    if (keep?.subject && keep?.bodyHtml) {
                      setLocalDrafts((prev) => ({
                        ...prev,
                        [key]: {
                          ...prev[key],
                          subject: keep.subject,
                          bodyHtml: keep.bodyHtml,
                          chatVps: prev[key]?.chatVps || null,
                        },
                      }));
                    } else {
                      setLocalDrafts((prev) => {
                        const copy = { ...prev };
                        const cur = copy[key];
                        if (cur) {
                          copy[key] = {
                            ...cur,
                            subject: "",
                            bodyHtml: "",
                          };
                        }
                        return copy;
                      });
                    }
                    await onSaveDraft(current, subject, bodyHtml, {
                      recipientDrafts: list,
                      activeRecipientEmail: nextActive || undefined,
                    });
                    const label =
                      prevList.find(
                        (d) => d.email.toLowerCase() === normalized
                      )?.name || normalized.split("@")[0];
                    onFlash?.(
                      "success",
                      `${label || normalized} retiré(e) — brouillon supprimé.`
                    );
                  } catch (e) {
                    onFlash?.(
                      "error",
                      e instanceof Error
                        ? e.message
                        : "Impossible de retirer ce contact."
                    );
                  } finally {
                    setRemovingRecipient(false);
                  }
                })();
              }}
              activeRecipientEmail={
                activeRecipientByBrand[current.groupKey] || null
              }
              onActiveRecipientChange={(email) => {
                const nextEmail = String(email || "")
                  .trim()
                  .toLowerCase();
                setActiveRecipientByBrand((prev) => ({
                  ...prev,
                  [current.groupKey]: nextEmail,
                }));
                const d = (recipientDraftsByBrand[current.groupKey] || []).find(
                  (x) => x.email.toLowerCase() === nextEmail
                );
                if (editingDraftKey === current.groupKey) {
                  // Changement d’onglet en édition → charger CE contact (vide si pas encore de mail).
                  setEditSubject(d?.subject || "");
                  setEditBodyHtml(d?.bodyHtml || "");
                }
                if (d?.subject && d?.bodyHtml) {
                  setLocalDrafts((prev) => ({
                    ...prev,
                    [current.groupKey]: {
                      ...prev[current.groupKey],
                      subject: d.subject,
                      bodyHtml: d.bodyHtml,
                      chatVps: prev[current.groupKey]?.chatVps || null,
                    },
                  }));
                }
              }}
              regeneratingRecipientEmail={regeneratingRecipientEmail}
              onRegenerateRecipient={(email) => {
                void (async () => {
                  if (!current) return;
                  setRegeneratingRecipientEmail(email);
                  try {
                    const recipientEmails = current.targets
                      .map((t) => String(t.email || "").trim())
                      .filter((e) => e.includes("@"));
                    const fromEmail =
                      current.targets.find((t) => t.fromEmail)?.fromEmail ||
                      "leyna@glowupagence.fr";
                    const existing =
                      recipientDraftsByBrand[current.groupKey] || [];
                    const res = await fetch("/api/casting/generate-email", {
                      method: "POST",
                      credentials: "include",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        language: "fr",
                        brandName: currentPitch || current.company,
                        brandResearch: {
                          recentCampaigns:
                            currentBrief?.recentCampaigns || "",
                          newProducts: currentBrief?.newProducts || "",
                          brandPositioning:
                            currentBrief?.brandPositioning || "",
                          influenceStrategy:
                            currentBrief?.influenceStrategy || "",
                        },
                        talents: sortedTalents
                          .filter((t) =>
                            lockedTalentId ? t.id === lockedTalentId : true
                          )
                          .slice(0, 1)
                          .map((t) => ({
                            name: `${t.prenom} ${t.nom}`.trim(),
                            niche: "—",
                            followers: 0,
                            instagram: t.instagram || null,
                            talentId: t.id,
                          })),
                        recipientEmails,
                        recipientContacts: current.targets.map((t) => ({
                          email: String(t.email || "").trim(),
                          firstname: t.firstname || null,
                          lastname: t.lastname || null,
                          name: `${t.firstname || ""} ${t.lastname || ""}`.trim() || null,
                        })),
                        fromEmail,
                        contactMissionId: current.groupKey,
                        marqueId: current.marqueId || undefined,
                        adminTest: commercialIntelAdminTest || undefined,
                        regenerateRecipientEmail: email,
                        existingRecipientDrafts: existing,
                        requireLeynaScan: !String(fromEmail)
                          .toLowerCase()
                          .startsWith("joey@"),
                        skipLeynaScan: String(fromEmail)
                          .toLowerCase()
                          .startsWith("joey@"),
                        projectBrief: {
                          creatorName: current.creatorName || null,
                          targetBrand: currentPitch || current.company,
                        },
                        ...(isIndivMode &&
                        attachPresentationPdf &&
                        effectivePresentationPdfUrl
                          ? { presentationPdfAttached: true }
                          : {}),
                      }),
                    });
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok && !data.recipientDrafts) {
                      throw new Error(
                        typeof data.error === "string"
                          ? data.error
                          : "Régénération impossible"
                      );
                    }
                    if (Array.isArray(data.recipientDrafts)) {
                      const drafts = data.recipientDrafts.map(
                        (d: Record<string, unknown>) =>
                          mapSalesWritingRecipientDraft(d)
                      );
                      setRecipientDraftsByBrand((prev) => ({
                        ...prev,
                        [current.groupKey]: drafts,
                      }));
                      const active =
                        drafts.find(
                          (d: { email: string }) => d.email === email
                        ) || drafts[0];
                      if (active?.subject && active?.bodyHtml) {
                        setLocalDrafts((prev) => ({
                          ...prev,
                          [current.groupKey]: {
                            ...prev[current.groupKey],
                            subject: active.subject,
                            bodyHtml: active.bodyHtml,
                            chatVps: prev[current.groupKey]?.chatVps || null,
                          },
                        }));
                        await onSaveDraft(current, active.subject, active.bodyHtml, {
                          needsManualReview: Boolean(data.needsManualReview),
                          promptVersion:
                            typeof data.promptVersion === "string"
                              ? data.promptVersion
                              : undefined,
                          writingProvider: "sales-writing-agent",
                          writingDecision:
                            typeof active.decision === "string"
                              ? active.decision
                              : typeof data.decision === "string"
                                ? data.decision
                                : undefined,
                          writingAngleUsed:
                            typeof data.angleUsed === "string"
                              ? data.angleUsed
                              : undefined,
                          commercialOpportunityChosen:
                            active.commercialOpportunityChosen ||
                            (typeof data.commercialOpportunityChosen ===
                            "string"
                              ? data.commercialOpportunityChosen
                              : undefined),
                          commercialOpportunityReason:
                            active.commercialOpportunityReason ||
                            (typeof data.commercialOpportunityReason ===
                            "string"
                              ? data.commercialOpportunityReason
                              : undefined),
                          commercialOpportunityFacts:
                            active.commercialOpportunityFacts ||
                            (Array.isArray(data.commercialOpportunityFacts)
                              ? data.commercialOpportunityFacts.map(String)
                              : undefined),
                          writingQc:
                            active.qc ||
                            (data.writingQc &&
                            typeof data.writingQc === "object"
                              ? data.writingQc
                              : undefined),
                          writingMetrics:
                            data.writingMetrics &&
                            typeof data.writingMetrics === "object"
                              ? data.writingMetrics
                              : undefined,
                          writingDebug:
                            data.writingDebug &&
                            typeof data.writingDebug === "object"
                              ? data.writingDebug
                              : undefined,
                          recipientDrafts: drafts,
                          activeRecipientEmail: active.email,
                        });
                      }
                      if (data.writingMetrics || data.writingProvider) {
                        setWritingMetaByBrand((prev) => ({
                          ...prev,
                          [current.groupKey]: {
                            ...(prev[current.groupKey] || {}),
                            writingProvider: "sales-writing-agent",
                            promptVersion:
                              typeof data.promptVersion === "string"
                                ? data.promptVersion
                                : prev[current.groupKey]?.promptVersion,
                            decision:
                              typeof active?.decision === "string"
                                ? active.decision
                                : typeof data.decision === "string"
                                  ? data.decision
                                  : prev[current.groupKey]?.decision,
                            angleUsed:
                              typeof data.angleUsed === "string"
                                ? data.angleUsed
                                : prev[current.groupKey]?.angleUsed,
                            commercialOpportunityChosen:
                              active?.commercialOpportunityChosen ||
                              (typeof data.commercialOpportunityChosen ===
                              "string"
                                ? data.commercialOpportunityChosen
                                : prev[current.groupKey]
                                    ?.commercialOpportunityChosen),
                            commercialOpportunityReason:
                              active?.commercialOpportunityReason ||
                              (typeof data.commercialOpportunityReason ===
                              "string"
                                ? data.commercialOpportunityReason
                                : prev[current.groupKey]
                                    ?.commercialOpportunityReason),
                            commercialOpportunityFacts:
                              active?.commercialOpportunityFacts ||
                              (Array.isArray(data.commercialOpportunityFacts)
                                ? data.commercialOpportunityFacts.map(String)
                                : prev[current.groupKey]
                                    ?.commercialOpportunityFacts),
                            writingQc:
                              active?.qc ||
                              (data.writingQc &&
                              typeof data.writingQc === "object"
                                ? data.writingQc
                                : prev[current.groupKey]?.writingQc),
                            writingMetrics: data.writingMetrics,
                            needsManualReview: Boolean(data.needsManualReview),
                            writingDebug:
                              data.writingDebug &&
                              typeof data.writingDebug === "object"
                                ? data.writingDebug
                                : prev[current.groupKey]?.writingDebug,
                          },
                        }));
                      }
                    }
                    onFlash?.(
                      "success",
                      `Onglet régénéré · ${email} · $${Number(
                        data.writingMetrics?.estimatedCostUsd || 0
                      ).toFixed(3)}`
                    );
                  } catch (e) {
                    onFlash?.(
                      "error",
                      e instanceof Error ? e.message : "Régénération échouée"
                    );
                  } finally {
                    setRegeneratingRecipientEmail(null);
                  }
                })();
              }}
              onCompareWriting={
                commercialIntelAdminTest
                  ? () => {
                      void (async () => {
                        if (!current) return;
                        setCompareWritingBusy(true);
                        setWritingCompare(null);
                        try {
                          const recipientEmails = current.targets
                            .map((t) => String(t.email || "").trim())
                            .filter((e) => e.includes("@"));
                          const fromEmail =
                            current.targets.find((t) => t.fromEmail)?.fromEmail ||
                            "leyna@glowupagence.fr";
                          const res = await fetch(
                            "/api/casting/generate-email",
                            {
                              method: "POST",
                              credentials: "include",
                              headers: {
                                "Content-Type": "application/json",
                              },
                              body: JSON.stringify({
                                language: "fr",
                                brandName: currentPitch || current.company,
                                brandResearch: {
                                  recentCampaigns:
                                    currentBrief?.recentCampaigns || "",
                                  newProducts: currentBrief?.newProducts || "",
                                  brandPositioning:
                                    currentBrief?.brandPositioning || "",
                                  influenceStrategy:
                                    currentBrief?.influenceStrategy || "",
                                },
                                talents: sortedTalents
                                  .filter((t) =>
                                    lockedTalentId
                                      ? t.id === lockedTalentId
                                      : true
                                  )
                                  .slice(0, 1)
                                  .map((t) => ({
                                    name: `${t.prenom} ${t.nom}`.trim(),
                                    niche: "—",
                                    followers: 0,
                                    instagram: t.instagram || null,
                                    talentId: t.id,
                                  })),
                                recipientEmails,
                                fromEmail,
                                contactMissionId: current.groupKey,
                                marqueId: current.marqueId || undefined,
                                adminTest: true,
                                compareWritingProviders: true,
                                requireLeynaScan: !String(fromEmail)
                                  .toLowerCase()
                                  .startsWith("joey@"),
                                skipLeynaScan: String(fromEmail)
                                  .toLowerCase()
                                  .startsWith("joey@"),
                                projectBrief: {
                                  creatorName: current.creatorName || null,
                                  targetBrand:
                                    currentPitch || current.company,
                                },
                              }),
                            }
                          );
                          const data = await res.json().catch(() => ({}));
                          if (!res.ok || !data.compare) {
                            throw new Error(
                              typeof data.error === "string"
                                ? data.error
                                : "Comparaison impossible"
                            );
                          }
                          setWritingCompare(data.compare);
                          onFlash?.(
                            "success",
                            "Comparaison Grok vs Sales Writing — brouillon actif non modifié."
                          );
                        } catch (e) {
                          onFlash?.(
                            "error",
                            e instanceof Error
                              ? e.message
                              : "Comparaison échouée"
                          );
                        } finally {
                          setCompareWritingBusy(false);
                        }
                      })();
                    }
                  : undefined
              }
              onSaveWritingFeedback={async (payload) => {
                const res = await fetch("/api/sales-writing/examples", {
                  method: "POST",
                  credentials: "include",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    language: "fr",
                    voice: current.targets.some((t) =>
                      String(t.fromEmail || "")
                        .toLowerCase()
                        .startsWith("joey@")
                    )
                      ? "joey"
                      : "leyna",
                    brandName: currentPitch || current.company,
                    talentName: current.creatorName || null,
                    missionId: current.groupKey,
                    initialDraft:
                      payload.initialDraft ||
                      currentDraft?.bodyHtml ||
                      "",
                    correctedDraft: payload.correctedDraft,
                    note: payload.note,
                    correctionComment: payload.correctionComment,
                  }),
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) {
                  throw new Error(
                    typeof data.error === "string"
                      ? data.error
                      : "Enregistrement impossible"
                  );
                }
                onFlash?.("success", "Exemple Writing Library enregistré.");
              }}
              onAddContact={
                onAddContact
                  ? async (contact) => {
                      if (!current) return;
                      try {
                        await onAddContact(current.groupKey, contact);
                        appendContactToBrand(current.groupKey, contact);
                        const label = `${contact.firstname}${
                          contact.lastname ? ` ${contact.lastname}` : ""
                        }`.trim();
                        const flag =
                          contact.market === "BENELUX" ? "🇧🇪" : "🇫🇷";
                        const kindBit =
                          contact.kind === "agency"
                            ? ` · agence${
                                contact.partnerName
                                  ? ` ${contact.partnerName}`
                                  : ""
                              }`
                            : " · marque";
                        onFlash?.(
                          "success",
                          `Contact CRM ${flag}${kindBit} · ${label}${
                            contact.role ? ` (${contact.role})` : ""
                          }`
                        );
                      } catch (e) {
                        onFlash?.(
                          "error",
                          e instanceof Error
                            ? e.message
                            : "Ajout du contact impossible."
                        );
                        throw e;
                      }
                    }
                  : undefined
              }
              onRequestEnrichissement={
                onRequestEnrichissement
                  ? () => requestEnrichissementFromWizard()
                  : undefined
              }
              enrichissementBusy={enrichBusy}
              includeBeneluxCrm={true}
              talentBelgian={
                lockedTalentId
                  ? isBelgianPays(
                      talents.find((t) => t.id === lockedTalentId)?.pays
                    )
                  : false
              }
              pendingSends={(pendingScheduledSends || [])
                .filter((s) => s.missionId === current.groupKey)
                .map((s) => ({
                  email: String(s.recipientEmail || "").toLowerCase(),
                  label: s.recipientLabel || s.recipientEmail || "",
                  scheduledAt: s.scheduledAt,
                }))}
              nowTick={scheduledNowTick}
              onCancelPendingSend={
                onCancelScheduledSend
                  ? () => onCancelScheduledSend(current.groupKey)
                  : undefined
              }
            />
          ) : current &&
            (phase === "casting" ||
              lotAlreadyReady ||
              Boolean(currentDraft)) ? (
            <div className="grid h-full min-h-0 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px]">
              {/* Brief + meta */}
              <div className="space-y-4 border-b p-4 lg:border-b-0 lg:border-r" style={{ borderColor: "#E5E0DA" }}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h2
                      className="m-0 text-xl font-semibold"
                      style={{ fontFamily: "Spectral, serif", color: LICORICE }}
                    >
                      {current.company}
                    </h2>
                    <p className="m-0 mt-1 text-xs text-slate-500">
                      Marque {index + 1}/{activeWizardBrands.length}
                      {current.alsoInSiblingMarket ? " · FR+BE" : current.pipeline === "BENELUX" ? " · BE" : " · FR"}
                      {" · "}
                      {current.targets.length} contact
                      {current.targets.length > 1 ? "s" : ""}
                    </p>
                  </div>
                  {skipped.has(current.groupKey) && (
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                      Passée
                    </span>
                  )}
                </div>

                {pitchNamesForBrand(current).length > 1 && (
                  <div className="flex flex-wrap gap-1.5">
                    {pitchNamesForBrand(current).map((name) => {
                      const active = currentPitch === name;
                      return (
                        <button
                          key={name}
                          type="button"
                          onClick={() =>
                            setPitchOverride((p) => ({
                              ...p,
                              [current.groupKey]: name,
                            }))
                          }
                          className="rounded-full border px-2.5 py-1 text-xs font-medium"
                          style={{
                            borderColor: active ? LICORICE : "#E5E0DA",
                            background: active ? LICORICE : "#fff",
                            color: active ? "#fff" : LICORICE,
                          }}
                        >
                          {name}
                        </button>
                      );
                    })}
                  </div>
                )}

                <section
                  className="rounded-xl border bg-white p-3"
                  style={{ borderColor: "#E5E0DA" }}
                >
                  <label
                    className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide"
                    style={{ color: OLD_ROSE }}
                    htmlFor={`draft-context-${current.groupKey}`}
                  >
                    Contexte pour la rédaction
                  </label>
                  <textarea
                    id={`draft-context-${current.groupKey}`}
                    rows={2}
                    value={draftContextByBrand[current.groupKey] || ""}
                    onChange={(e) => {
                      const v = e.target.value;
                      setDraftContextByBrand((prev) => ({
                        ...prev,
                        [current.groupKey]: v,
                      }));
                    }}
                    placeholder='Ex. « demander le calendrier de l’avent » — le mail s’adaptera'
                    className="w-full resize-y rounded-lg border bg-[#FBF8F4] px-3 py-2 text-[12px] leading-relaxed outline-none focus:border-slate-400"
                    style={{ borderColor: "#E5E0DA", color: LICORICE }}
                  />
                  <p className="m-0 mt-1.5 text-[10.5px] text-slate-500">
                    Optionnel. Si rempli, sujet + corps du mail s’alignent sur ce
                    contexte (prioritaire sur un pitch générique).
                  </p>
                </section>

                <section
                  className="rounded-xl border bg-white p-3"
                  style={{ borderColor: `${OLD_ROSE}55` }}
                >
                  <p
                    className="mb-2 text-[11px] font-semibold uppercase tracking-wide"
                    style={{ color: OLD_ROSE }}
                  >
                    Ce qu’on pitch · {currentPitch}
                  </p>
                  {currentBrief ? (
                    <div className="space-y-2 text-[12px] leading-relaxed" style={{ color: LICORICE }}>
                      {currentBrief.newProducts?.trim() ? (
                        <p className="m-0">
                          <span className="font-semibold">Nouveautés — </span>
                          {currentBrief.newProducts}
                        </p>
                      ) : null}
                      {currentBrief.availabilityFrEu?.trim() ? (
                        <p className="m-0 opacity-80">
                          <span className="font-semibold">Dispo — </span>
                          {currentBrief.availabilityFrEu}
                        </p>
                      ) : null}
                      {currentBrief.brandPositioning?.trim() ? (
                        <p className="m-0">
                          <span className="font-semibold">Positionnement — </span>
                          {currentBrief.brandPositioning}
                        </p>
                      ) : null}
                      {currentBrief.influenceStrategy?.trim() ? (
                        <p className="m-0">
                          <span className="font-semibold">Influence — </span>
                          {currentBrief.influenceStrategy}
                        </p>
                      ) : null}
                      {currentBrief.recentCampaigns?.trim() ? (
                        <p className="m-0 opacity-80">
                          <span className="font-semibold">Campagnes — </span>
                          {currentBrief.recentCampaigns}
                        </p>
                      ) : null}
                    </div>
                  ) : (
                    <p className="m-0 text-xs text-slate-500">
                      Pas d’analyse marque en cache pour cette pitch.
                    </p>
                  )}
                </section>

                <section
                  className="rounded-xl border bg-white p-3"
                  style={{
                    borderColor:
                      (currentLeyna?.alerts?.length || 0) > 0
                        ? "#E11D48"
                        : currentChatVps?.hasExchange ||
                            currentLeyna?.hasExchange
                          ? "#C4B5E8"
                          : "#E5E0DA",
                    background:
                      (currentLeyna?.alerts?.length || 0) > 0
                        ? "#FFF1F2"
                        : currentChatVps?.hasExchange ||
                            currentLeyna?.hasExchange
                          ? "#F8F5FC"
                          : undefined,
                  }}
                >
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <p
                      className="m-0 text-[11px] font-semibold uppercase tracking-wide"
                      style={{ color: OLD_ROSE }}
                    >
                      Historique Leyna · échanges client
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {currentLeyna ? (
                        <button
                          type="button"
                          onClick={() => setLeynaScanOpen((v) => !v)}
                          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium hover:bg-black/5"
                          style={{ color: OLD_ROSE }}
                        >
                          {currentLeyna.hasExchange
                            ? currentLeyna.tone === "tu"
                              ? "Scan Gmail · tutoiement"
                              : currentLeyna.tone === "vous"
                                ? "Scan Gmail · vouvoiement"
                                : "Scan Gmail · échange"
                            : "Scan Gmail · aucun échange"}
                          {leynaScanOpen ? (
                            <ChevronDown className="h-3 w-3" />
                          ) : (
                            <ChevronRight className="h-3 w-3" />
                          )}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => void analyzeCurrentLeyna()}
                        disabled={leynaScanLoading || !currentPitch}
                        className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold disabled:opacity-50"
                        style={{ borderColor: OLD_ROSE, color: LICORICE }}
                        title="Aperçu Gmail optionnel — le job scanne Leyna avant chaque mail"
                      >
                        {leynaScanLoading ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            Analyse…
                          </>
                        ) : currentLeyna ? (
                          "Rescanner Gmail"
                        ) : (
                          "Scan Gmail (optionnel)"
                        )}
                      </button>
                    </div>
                  </div>
                  <CommercialIntelPanel
                    accent={OLD_ROSE}
                    intel={currentCommercialIntel}
                    liveProgress={
                      serverDraftRunning &&
                      commercialIntelLive &&
                      (!commercialIntelLive.brandName ||
                        !currentPitch ||
                        String(commercialIntelLive.brandName)
                          .toLowerCase()
                          .includes(String(currentPitch).toLowerCase()) ||
                        String(currentPitch)
                          .toLowerCase()
                          .includes(
                            String(commercialIntelLive.brandName).toLowerCase()
                          ))
                        ? commercialIntelLive
                        : null
                    }
                    loading={Boolean(
                      serverDraftRunning &&
                        serverDraftCurrent &&
                        currentPitch &&
                        String(serverDraftCurrent)
                          .toLowerCase()
                          .includes(String(currentPitch).toLowerCase())
                    )}
                    onRefresh={() => {
                      if (!current) return;
                      startIndivServerDraftRef.current([current.groupKey]);
                    }}
                    onGenerateMail={() => {
                      if (!current) return;
                      if (currentCommercialIntel?.canDraft === false) {
                        onFlash?.(
                          "error",
                          currentCommercialIntel.suspendReason ||
                            (currentCommercialIntel.blockingReasons || []).join(
                              " · "
                            ) ||
                            "Rédaction bloquée — mail non généré."
                        );
                        return;
                      }
                      startIndivServerDraftRef.current([current.groupKey]);
                    }}
                    onOpenSources={() => setLeynaScanOpen(true)}
                    refreshDisabled={!lockedTalentId || serverDraftRunning}
                    generateDisabled={
                      !lockedTalentId ||
                      serverDraftRunning ||
                      currentCommercialIntel?.canDraft === false
                    }
                    generateBlockedReason={
                      currentCommercialIntel?.canDraft === false
                        ? currentCommercialIntel?.suspendReason ||
                          (currentCommercialIntel?.blockingReasons || []).join(
                            " · "
                          ) ||
                          "Rédaction bloquée"
                        : null
                    }
                  />
                  {(() => {
                    // notes type « Serveur · Historique Leyna: noté » = statut Contabo,
                    // pas l’historique client — on ne l’affiche pas comme contenu.
                    const progressOnlyNotes = /(?:ChatGPT|Serveur)\s*·\s*(Historique Leyna|Mail|Tour\s*\d)/i.test(
                      String(currentChatVps?.notes || "")
                    );
                    const realSummary = String(
                      currentChatVps?.historySummary || ""
                    ).trim();
                    const realNotes =
                      !progressOnlyNotes &&
                      String(currentChatVps?.notes || "").trim();
                    if (
                      !currentChatVps ||
                      (!realSummary && !realNotes && !currentChatVps.branch)
                    ) {
                      return null;
                    }
                    return (
                      <div
                        className="mb-2 space-y-1.5 text-[12px] leading-relaxed"
                        style={{ color: LICORICE }}
                      >
                        <p className="m-0 text-[11px] font-semibold opacity-70">
                          Trouvé via Leyna
                          {currentChatVps.branch
                            ? ` · branche ${currentChatVps.branch}`
                            : ""}
                          {currentChatVps.hasExchange === true
                            ? " · échange oui"
                            : currentChatVps.hasExchange === false
                              ? " · échange non"
                              : ""}
                        </p>
                        {realSummary ? (
                          <p className="m-0 whitespace-pre-wrap">
                            {realSummary}
                          </p>
                        ) : realNotes ? (
                          <p className="m-0 whitespace-pre-wrap opacity-90">
                            {String(realNotes).slice(0, 600)}
                            {String(realNotes).length > 600 ? "…" : ""}
                          </p>
                        ) : null}
                        {currentChatVps.otherInfo ? (
                          <p className="m-0 text-[11px] opacity-75">
                            {currentChatVps.otherInfo}
                          </p>
                        ) : null}
                      </div>
                    );
                  })()}
                  {leynaScanLoading ? (
                    <p className="m-0 inline-flex items-center gap-1.5 text-xs text-slate-500">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Scan de la boîte Leyna en cours…
                    </p>
                  ) : current?.targets.some((t) =>
                      String(t.fromEmail || "")
                        .toLowerCase()
                        .startsWith("joey@")
                    ) && !currentLeyna ? (
                    <p className="m-0 text-xs text-slate-500">
                      Compte Joey — pas de scan boîte Leyna. Le mail se
                      présentera comme nouvelle business developer Glow Up qui
                      s’occupe du compte {currentPitch || current.company}.
                    </p>
                  ) : !currentChatVps && !currentLeyna ? (
                    <p className="m-0 text-xs text-slate-500">
                      D’abord analyse serveur de la boîte Leyna (alertes,
                      tutoiement/vouvoiement), affichée ici — puis rédaction.
                      Scan Gmail manuel optionnel.
                    </p>
                  ) : currentLeyna && !leynaScanOpen ? (
                    <p className="m-0 text-xs text-slate-500">
                      {currentLeyna.bannerLabel ||
                        (currentLeyna.hasExchange
                          ? "Historique Leyna prêt — ouvre « Scan Gmail » pour voir les échanges."
                          : "Aucun échange Leyna — rédaction cold.")}
                    </p>
                  ) : currentLeyna &&
                    (currentLeyna.alerts || []).length > 0 ? (
                    <div
                      className="mb-2 rounded-md px-2 py-1.5 space-y-1"
                      style={{
                        background: "#FFE4E6",
                        border: "1px solid #FB7185",
                        color: "#9F1239",
                      }}
                    >
                      <p className="m-0 font-bold text-[11px]">
                        Alertes urgentes
                      </p>
                      {(currentLeyna.alerts || []).map((a) => (
                        <p key={a} className="m-0 font-semibold">
                          {a}
                        </p>
                      ))}
                    </div>
                  ) : null}
                  {leynaScanOpen && currentLeyna ? (
                    <div
                      className="space-y-2 text-[12px] leading-relaxed"
                      style={{ color: LICORICE }}
                    >
                      {currentLeyna.ops &&
                      (currentLeyna.ops.recommendedAction ||
                        currentLeyna.ops.relationStatus) ? (
                        <div
                          className="rounded-md px-2.5 py-2 space-y-1"
                          style={{
                            background: "#F8F5FC",
                            border: "1px solid #C4B5E8",
                          }}
                        >
                          <p className="m-0 font-bold text-[11px] uppercase tracking-wide" style={{ color: OLD_ROSE }}>
                            Brief ops · avant rédaction
                          </p>
                          {currentLeyna.ops.relationStatus ? (
                            <p className="m-0">
                              <span className="font-semibold">Statut — </span>
                              {currentLeyna.ops.relationStatus}
                            </p>
                          ) : null}
                          {currentLeyna.ops.recommendedAction ? (
                            <p className="m-0">
                              <span className="font-semibold">À faire — </span>
                              {currentLeyna.ops.recommendedAction}
                            </p>
                          ) : null}
                          {currentLeyna.ops.angle ? (
                            <p className="m-0">
                              <span className="font-semibold">Angle — </span>
                              {currentLeyna.ops.angle}
                            </p>
                          ) : null}
                          {(currentLeyna.ops.excludeTalents || []).length > 0 ? (
                            <p className="m-0 font-semibold" style={{ color: "#9F1239" }}>
                              Exclure — {(currentLeyna.ops.excludeTalents || []).join(", ")}
                            </p>
                          ) : null}
                          {(currentLeyna.ops.doNot || []).length > 0 ? (
                            <ul className="m-0 list-disc pl-4 space-y-0.5">
                              {(currentLeyna.ops.doNot || []).slice(0, 6).map((d) => (
                                <li key={d}>{d}</li>
                              ))}
                            </ul>
                          ) : null}
                        </div>
                      ) : null}
                      {currentLeyna.hasExchange ? (
                        (currentLeyna.contacts || [])
                          .filter((c) => c.status !== "sent_no_reply")
                          .slice(0, 6)
                          .map((c, idx) => {
                            const when = c.lastExchangeAt
                              ? (() => {
                                  const d = new Date(c.lastExchangeAt!);
                                  return Number.isNaN(d.getTime())
                                    ? null
                                    : d.toLocaleDateString("fr-FR", {
                                        day: "numeric",
                                        month: "short",
                                        year: "numeric",
                                      });
                                })()
                              : null;
                            return (
                              <div
                                key={`${c.email}-${c.subject || idx}`}
                                className="space-y-0.5"
                              >
                                <p className="m-0 font-semibold">
                                  Échange · {c.email}
                                  {c.tone
                                    ? ` · ${c.tone === "tu" ? "tutoiement" : "vouvoiement"}`
                                    : ""}
                                  {when ? ` · ${when}` : ""}
                                  {c.subject ? ` — « ${c.subject} »` : ""}
                                </p>
                                {c.notes?.trim() ? (
                                  <p className="m-0 opacity-80">{c.notes}</p>
                                ) : null}
                                {c.clientSnippet?.trim() ? (
                                  <p className="m-0 italic opacity-70">
                                    « {c.clientSnippet} »
                                  </p>
                                ) : null}
                              </div>
                            );
                          })
                      ) : (
                        <p className="m-0 text-xs text-slate-500">
                          {currentLeyna.bannerLabel ||
                            "Aucun échange trouvé dans la boîte Leyna — rédaction cold."}
                        </p>
                      )}
                      {(currentLeyna.contacts || []).some(
                        (c) => c.status === "sent_no_reply"
                      ) ? (
                        <p className="m-0 text-[11px] text-slate-500">
                          +{" "}
                          {
                            (currentLeyna.contacts || []).filter(
                              (c) => c.status === "sent_no_reply"
                            ).length
                          }{" "}
                          envoi(s) Leyna sans réponse
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </section>

                <div className="text-[11px] text-slate-500">
                  Contacts :{" "}
                  {current.targets
                    .map((t) =>
                      `${t.firstname} ${t.lastname || ""}`.trim() || t.email
                    )
                    .join(" · ") || "—"}
                </div>

                {currentDraft ? (
                  <section
                    className="rounded-xl border bg-white p-3"
                    style={{ borderColor: TEA_GREEN }}
                  >
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <p
                        className="m-0 text-[11px] font-semibold uppercase tracking-wide"
                        style={{ color: "#3f6212" }}
                      >
                        {sentKeys.includes(current.groupKey)
                          ? "Mail envoyé / programmé"
                          : "Mail rédigé"}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        <span
                          className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold tracking-wide"
                          style={{ background: TEA_GREEN, color: LICORICE }}
                        >
                          Prêt
                        </span>
                        {!sentKeys.includes(current.groupKey) ? (
                          <button
                            type="button"
                            disabled={savingEdit}
                            onClick={() => {
                              if (editingDraftKey === current.groupKey) {
                                setEditingDraftKey(null);
                                return;
                              }
                              setEditingDraftKey(current.groupKey);
                              setEditSubject(currentDraft.subject);
                              setEditBodyHtml(currentDraft.bodyHtml);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold disabled:opacity-40"
                            style={{ borderColor: OLD_ROSE, color: LICORICE }}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            {editingDraftKey === current.groupKey
                              ? "Annuler"
                              : "Modifier"}
                          </button>
                        ) : null}
                        {onSendBrand &&
                        !sentKeys.includes(current.groupKey) &&
                        editingDraftKey !== current.groupKey ? (
                          <button
                            type="button"
                            disabled={sendingKey === current.groupKey}
                            onClick={() => {
                              void (async () => {
                                if (!current || !currentDraft) return;
                                const selected = (
                                  selectedEmailsByBrand[current.groupKey] ??
                                  (isIndivMode
                                    ? []
                                    : current.targets
                                        .map((t) =>
                                          String(t.email || "")
                                            .trim()
                                            .toLowerCase()
                                        )
                                        .filter((e) => e.includes("@")))
                                ).map((e) => e.toLowerCase());
                                if (isIndivMode && selected.length === 0) {
                                  onFlash?.(
                                    "error",
                                    "Coche au moins un contact avant d’envoyer."
                                  );
                                  return;
                                }
                                const multi =
                                  recipientDraftsByBrand[current.groupKey] ||
                                  [];
                                const toSend =
                                  isIndivMode
                                    ? multi
                                        .filter(
                                          (d) =>
                                            selected.includes(
                                              d.email.toLowerCase()
                                            ) &&
                                            d.subject?.trim() &&
                                            d.bodyHtml?.trim()
                                        )
                                        .map((d) => ({
                                          email: d.email.toLowerCase(),
                                          subject: d.subject,
                                          bodyHtml: d.bodyHtml,
                                        }))
                                    : [];
                                const queue =
                                  toSend.length > 0
                                    ? toSend
                                    : selected.length === 1 &&
                                        currentDraft.subject?.trim() &&
                                        currentDraft.bodyHtml?.trim()
                                      ? [
                                          {
                                            email: selected[0],
                                            subject: currentDraft.subject,
                                            bodyHtml: currentDraft.bodyHtml,
                                          },
                                        ]
                                      : !isIndivMode
                                        ? [
                                            {
                                              email: "",
                                              subject: currentDraft.subject,
                                              bodyHtml: currentDraft.bodyHtml,
                                            },
                                          ]
                                        : [];
                                if (queue.length === 0) {
                                  onFlash?.(
                                    "error",
                                    "Aucun brouillon pour les contacts cochés."
                                  );
                                  return;
                                }
                                if (!ensureWizardSchedule()) return;
                                setSendingKey(current.groupKey);
                                try {
                                  for (const item of queue) {
                                    await onSendBrand(
                                      current.groupKey,
                                      {
                                        subject: item.subject,
                                        bodyHtml: item.bodyHtml,
                                      },
                                      wizardSendOpts(
                                        item.email.includes("@")
                                          ? item.email
                                          : undefined
                                      )
                                    );
                                  }
                                  setSentKeys((prev) =>
                                    prev.includes(current.groupKey)
                                      ? prev
                                      : [...prev, current.groupKey]
                                  );
                                } catch (e) {
                                  onFlash?.(
                                    "error",
                                    e instanceof Error
                                      ? e.message
                                      : "Envoi impossible."
                                  );
                                } finally {
                                  setSendingKey(null);
                                }
                              })();
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-40"
                            style={{ background: LICORICE }}
                          >
                            {sendingKey === current.groupKey ? (
                              <>
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                Envoi…
                              </>
                            ) : (
                              "Envoyer"
                            )}
                          </button>
                        ) : null}
                      </div>
                    </div>
                    {editingDraftKey === current.groupKey ? (
                      <div className="space-y-2">
                        <label className="block space-y-1">
                          <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                            Objet
                          </span>
                          <input
                            type="text"
                            value={editSubject}
                            onChange={(e) => setEditSubject(e.target.value)}
                            className="w-full rounded-lg border px-2.5 py-2 text-sm"
                            style={{ borderColor: "#E5E0DA", color: LICORICE }}
                          />
                        </label>
                        <div className="space-y-1">
                          <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                            Corps
                          </span>
                          <p className="m-0 text-[11px] text-slate-500">
                            Texte normal — les liens talents restent cliquables
                            (pas besoin de HTML).
                          </p>
                          <RichEmailEditor
                            key={`edit-mail-${current.groupKey}-${editingDraftKey}`}
                            initialHtml={editBodyHtml}
                            onChangeHtml={setEditBodyHtml}
                            minHeight={220}
                            placeholder="Modifie le mail ici…"
                          />
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={
                              savingEdit ||
                              !editSubject.trim() ||
                              !editBodyHtml.trim()
                            }
                            onClick={() => {
                              void (async () => {
                                if (!current) return;
                                setSavingEdit(true);
                                try {
                                  const subject = editSubject.trim();
                                  const bodyHtml =
                                    normalizeEditorHtmlForEmail(editBodyHtml) ||
                                    editBodyHtml.trim();
                                  await onSaveDraft(current, subject, bodyHtml);
                                  setLocalDrafts((prev) => ({
                                    ...prev,
                                    [current.groupKey]: {
                                      ...prev[current.groupKey],
                                      subject,
                                      bodyHtml,
                                      chatVps:
                                        prev[current.groupKey]?.chatVps || null,
                                    },
                                  }));
                                  setEditingDraftKey(null);
                                  onFlash?.(
                                    "success",
                                    `Mail modifié · ${current.company}`
                                  );
                                } catch (e) {
                                  onFlash?.(
                                    "error",
                                    e instanceof Error
                                      ? e.message
                                      : "Impossible d’enregistrer."
                                  );
                                } finally {
                                  setSavingEdit(false);
                                }
                              })();
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
                            style={{ background: OLD_ROSE }}
                          >
                            {savingEdit ? (
                              <>
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                Enregistrement…
                              </>
                            ) : (
                              "Enregistrer"
                            )}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <p
                          className="m-0 mb-2 text-sm font-semibold"
                          style={{ color: LICORICE }}
                        >
                          {currentDraft.subject}
                        </p>
                        <div
                          className="max-h-56 overflow-y-auto rounded-lg border bg-[#FBF8F4] p-3 text-[12px] leading-relaxed prose prose-sm max-w-none"
                          style={{ borderColor: "#E5E0DA", color: LICORICE }}
                          dangerouslySetInnerHTML={{
                            __html: currentDraft.bodyHtml,
                          }}
                        />
                      </>
                    )}
                  </section>
                ) : writingOneKey === current.groupKey ||
                  (autoWriteCurrent &&
                    current.company === autoWriteCurrent) ||
                  (serverDraftRunning &&
                    serverDraftCurrent === current.company) ? (
                  <div
                    className="flex items-center gap-2 rounded-xl border px-3 py-2.5 text-xs"
                    style={{ borderColor: "#E5E0DA", color: OLD_ROSE }}
                  >
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Rédaction du mail en cours…
                  </div>
                ) : null}
              </div>

              {/* Talents */}
              <div className="flex min-h-0 flex-col p-4">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <p
                    className="m-0 text-sm font-semibold"
                    style={{ color: LICORICE }}
                  >
                    {isProjectMode
                      ? "Talents du projet (figés)"
                      : isIndivMode
                        ? "Talent (verrouillé)"
                        : talentMarket === "BOTH"
                          ? "Talents FR + BE"
                          : talentMarket === "BENELUX"
                            ? "Créateurs belges"
                            : "Sélectionner les talents"}
                  </p>
                  <span className="text-[11px] text-slate-500">
                    {isProjectMode
                      ? `${currentSelected.size} talent${currentSelected.size > 1 ? "s" : ""}`
                      : isIndivMode
                        ? currentFits[lockedTalentId || ""]?.recommended
                          ? "Oui"
                          : currentFits[lockedTalentId || ""]
                            ? "Non"
                            : "Fit…"
                        : `${currentSelected.size}/8`}
                  </span>
                </div>
                {talentsError && (
                  <p className="mb-2 text-xs text-red-600">{talentsError}</p>
                )}
                <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
                  {loadingTalents ? (
                    <div className="flex items-center gap-2 text-sm" style={{ color: OLD_ROSE }}>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Chargement…
                    </div>
                  ) : (
                    sortedTalents.map((t) => {
                      const sel = currentSelected.has(t.id);
                      const fit = currentFits[t.id];
                      const expanded = expandedFitId === t.id;
                      const scoreStyle = fit
                        ? fitScoreColor(fit.fitScore)
                        : null;
                      return (
                        <div
                          key={t.id}
                          className="rounded-xl border-2 bg-white/80 transition"
                          style={{
                            borderColor: sel
                              ? TEA_GREEN
                              : fit?.recommended
                                ? "#bbf7d0"
                                : "transparent",
                          }}
                        >
                          <div className="flex w-full gap-2.5 p-2.5 text-left">
                            <button
                              type="button"
                              onClick={() => toggleTalent(t.id)}
                              className="flex min-w-0 flex-1 gap-2.5 text-left"
                            >
                              <div className="relative h-11 w-11 shrink-0 overflow-hidden rounded-lg bg-gray-200">
                                {t.photo ? (
                                  <Image
                                    src={t.photo}
                                    alt=""
                                    fill
                                    className="object-cover"
                                    sizes="44px"
                                  />
                                ) : (
                                  <div className="flex h-full w-full items-center justify-center text-[10px] text-gray-500">
                                    —
                                  </div>
                                )}
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <p
                                    className="truncate text-sm font-semibold"
                                    style={{ color: LICORICE }}
                                  >
                                    {t.prenom} {t.nom}
                                  </p>
                                  {fit ? (
                                    <>
                                      <span
                                        className="rounded-full px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide"
                                        style={{
                                          background: fit.recommended
                                            ? "#dcfce7"
                                            : "#f1f5f9",
                                          color: fit.recommended
                                            ? "#166534"
                                            : "#64748b",
                                        }}
                                      >
                                        {fit.recommended ? "Oui" : "Non"}
                                      </span>
                                      {scoreStyle ? (
                                        <span
                                          className="rounded-full border px-1.5 py-0.5 text-[10px] font-semibold"
                                          style={{
                                            background: scoreStyle.bg,
                                            color: scoreStyle.color,
                                            borderColor: scoreStyle.border,
                                          }}
                                        >
                                          {fit.fitScore}/100
                                        </span>
                                      ) : null}
                                    </>
                                  ) : null}
                                </div>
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
                                <p className="mt-0.5 text-[10px] text-slate-500">
                                  IG {formatFollowers(t.igFollowers || 0)}
                                </p>
                              </div>
                              {sel ? (
                                <Check
                                  className="h-4 w-4 shrink-0"
                                  style={{ color: "#3f6212" }}
                                />
                              ) : null}
                            </button>
                            {fit ? (
                              <button
                                type="button"
                                aria-label="Détail fit"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setExpandedFitId(expanded ? null : t.id);
                                }}
                                className="shrink-0 self-start rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                              >
                                <ChevronDown
                                  className={`h-4 w-4 transition ${expanded ? "rotate-180" : ""}`}
                                />
                              </button>
                            ) : null}
                          </div>
                          {fit && expanded ? (
                            <div
                              className="space-y-1.5 border-t px-2.5 pb-2.5 pt-2 text-[11px] leading-snug"
                              style={{ borderColor: "#E5E0DA", color: LICORICE }}
                            >
                              <p className="m-0">
                                <span className="font-semibold">Fit — </span>
                                {fit.whyFit}
                              </p>
                              {fit.risks?.trim() ? (
                                <p className="m-0 opacity-80">
                                  <span className="font-semibold">Risques — </span>
                                  {fit.risks}
                                </p>
                              ) : null}
                              {fit.suggestedAngle?.trim() ? (
                                <p className="m-0">
                                  <span className="font-semibold">Angle — </span>
                                  {fit.suggestedAngle}
                                </p>
                              ) : null}
                              {fit.proofPoints?.trim() ? (
                                <p className="m-0 opacity-80">
                                  <span className="font-semibold">Preuves — </span>
                                  {fit.proofPoints}
                                </p>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          ) : phase === "writing" ? (
            <div className="flex flex-col items-center justify-center gap-4 p-10">
              <Loader2 className="h-8 w-8 animate-spin" style={{ color: OLD_ROSE }} />
              <p className="m-0 text-sm font-medium" style={{ color: LICORICE }}>
                Analyse talents + rédaction · {writeCurrent}
              </p>
              <div className="w-full max-w-md">
                <div className="mb-1 flex justify-between text-[11px] text-slate-500">
                  <span>
                    {writeDone}/{writeTotal}
                    {writeFailed > 0 ? ` · ${writeFailed} échec(s)` : ""}
                  </span>
                  <span>{pct}%</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{ width: `${pct}%`, background: LICORICE }}
                  />
                </div>
              </div>
              <button
                type="button"
                onClick={stopWrite}
                className="rounded-lg border px-3 py-1.5 text-sm"
                style={{ borderColor: "#E5E0DA", color: LICORICE }}
              >
                Arrêter
              </button>
            </div>
          ) : (
            <div className="space-y-3 p-4">
              {(() => {
                const pendingWrite = writableBrands.filter(
                  (b) => !readyKeys.includes(b.groupKey)
                ).length;
                const pipelineBusy =
                  fitRunning ||
                  serverDraftRunning ||
                  Boolean(brandPrepCurrent) ||
                  Boolean(autoWriteCurrent) ||
                  autoWriteQueueLen > 0 ||
                  Boolean(writingOneKey);
                const doneN = readyKeys.length;
                const totalN = Math.max(
                  writableBrands.length,
                  serverDraftTotal,
                  1
                );
                const reviewPct = Math.min(
                  100,
                  Math.round(
                    (Math.max(doneN, serverDraftDone) / totalN) * 100
                  )
                );
                const statusLine = (() => {
                  const curFit = String(fitCurrent || "");
                  const curDraft = String(serverDraftCurrent || "");
                  if (
                    fitRunning &&
                    (/AI\s*·\s*Analyse marque/i.test(curFit) || brandPrepCurrent)
                  ) {
                    return (
                      curFit ||
                      `AI · Analyse marque · ${brandPrepCurrent || "…"}`
                    );
                  }
                  if (fitRunning) {
                    return /AI\s*·/i.test(curFit)
                      ? curFit
                      : `AI · Fit casting · ${curFit || "…"} · ${fitDone}/${fitTotal}`;
                  }
                  if (serverDraftRunning) {
                    return /(?:ChatGPT|Serveur)/i.test(curDraft)
                      ? `${curDraft} · ${serverDraftDone}/${serverDraftTotal} · tu peux quitter`
                      : `Serveur · Leyna + mail · ${curDraft || "…"} · ${serverDraftDone}/${serverDraftTotal} · tu peux quitter`;
                  }
                  if (writingOneKey || autoWriteCurrent) {
                    return `Rédaction · ${
                      autoWriteCurrent ||
                      brandsWithCache.find((x) => x.groupKey === writingOneKey)
                        ?.company ||
                      "…"
                    }`;
                  }
                  if (autoWriteQueueLen > 0) {
                    return `File rédaction · ${autoWriteQueueLen} restante${autoWriteQueueLen > 1 ? "s" : ""}`;
                  }
                  if (pendingWrite > 0) {
                    return `${pendingWrite} en attente de rédaction`;
                  }
                  return "Tout est prêt";
                })();
                return (
                  <>
                    <div
                      className="rounded-xl border bg-white p-3"
                      style={{ borderColor: "#E5E0DA" }}
                    >
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <p
                          className="m-0 inline-flex items-center gap-2 text-sm font-medium"
                          style={{ color: LICORICE }}
                        >
                          {pipelineBusy ? (
                            <Loader2
                              className="h-4 w-4 shrink-0 animate-spin"
                              style={{ color: OLD_ROSE }}
                            />
                          ) : null}
                          {statusLine}
                        </p>
                        <span className="text-[11px] text-slate-500">
                          {doneN}/{totalN} prêt
                          {doneN > 1 ? "s" : ""} · {reviewPct}%
                        </span>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full rounded-full transition-all duration-500"
                          style={{
                            width: `${pipelineBusy && reviewPct === 0 ? 8 : reviewPct}%`,
                            background: pipelineBusy ? OLD_ROSE : TEA_GREEN,
                          }}
                        />
                      </div>
                      {fitRunning || autoWriteQueueLen > 0 || autoWriteCurrent ? (
                        <p className="m-0 mt-2 text-[11px] text-slate-500">
                          {fitRunning
                            ? `Fit ${fitDone}/${Math.max(fitTotal, 1)}`
                            : null}
                          {fitRunning &&
                          (autoWriteCurrent || autoWriteQueueLen > 0)
                            ? " · "
                            : null}
                          {autoWriteCurrent
                            ? `En cours : ${autoWriteCurrent}`
                            : autoWriteQueueLen > 0
                              ? `File : ${autoWriteQueueLen}`
                              : null}
                        </p>
                      ) : null}
                    </div>
                    <p className="m-0 text-sm" style={{ color: LICORICE }}>
                      {activeWizardBrands.length} encore dans le wizard
                      {readyKeys.length > 0
                        ? ` · ${readyKeys.length} sorti${readyKeys.length > 1 ? "s" : ""} → Prêt à contrôler`
                        : ""}
                      {negoReviewKeys.length > 0
                        ? ` · ${negoReviewKeys.length} avec revue négo (suite prudente)`
                        : ""}
                    </p>
                  </>
                );
              })()}
              <ul className="m-0 space-y-2 p-0 list-none">
                {activeWizardBrands.map((b) => {
                  const isSkip = skipped.has(b.groupKey);
                  const sel = selectedByBrand[b.groupKey] || [];
                  const draftSubject =
                    localDrafts[b.groupKey]?.subject ||
                    b.targets.find((t) => t.draftSubject)?.draftSubject ||
                    "";
                  const ready =
                    readyKeys.includes(b.groupKey) || brandHasReadyMail(b);
                  const isWritingNow =
                    writingOneKey === b.groupKey ||
                    autoWriteCurrent === b.company ||
                    (serverDraftRunning &&
                      serverDraftCurrent === b.company);
                  const hasFit = Object.keys(fitByBrand[b.groupKey] || {}).length > 0;
                  const waitingFit = fitRunning && !hasFit && !ready && !isSkip;
                  return (
                    <li
                      key={b.groupKey}
                      className="flex flex-wrap items-center gap-2 rounded-xl border bg-white px-3 py-2.5"
                      style={{
                        borderColor: isWritingNow ? OLD_ROSE : "#E5E0DA",
                      }}
                    >
                      <div className="min-w-0 flex-1">
                        <p
                          className="m-0 truncate text-sm font-semibold"
                          style={{ color: LICORICE }}
                        >
                          {b.company}
                        </p>
                        <p className="m-0 text-[11px] text-slate-500">
                          {isSkip
                            ? "Passée"
                            : sel.length > 0
                              ? `${sel.length} talent${sel.length > 1 ? "s" : ""}`
                              : "Sans sélection"}
                          {ready && draftSubject
                            ? ` · ${draftSubject}`
                            : ready
                              ? " · Brouillon prêt"
                              : ""}
                          {negoReviewKeys.includes(b.groupKey)
                            ? " · Revue négo"
                            : ""}
                        </p>
                      </div>
                      {isSkip ? (
                        <button
                          type="button"
                          onClick={() => unskipAndEdit(b.groupKey)}
                          className="rounded-lg border px-2.5 py-1 text-xs font-medium"
                          style={{ borderColor: "#E5E0DA", color: LICORICE }}
                        >
                          Reprendre
                        </button>
                      ) : sel.length === 0 ? (
                        <button
                          type="button"
                          onClick={() => {
                            const idx = activeWizardBrands.findIndex(
                              (x) => x.groupKey === b.groupKey
                            );
                            if (idx >= 0) {
                              setIndex(idx);
                              setPhase("casting");
                            }
                          }}
                          className="rounded-lg border px-2.5 py-1 text-xs font-medium"
                          style={{ borderColor: "#E5E0DA", color: LICORICE }}
                        >
                          Choisir talents
                        </button>
                      ) : ready || brandHasReadyMail(b) ? (
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              const idx = activeWizardBrands.findIndex(
                                (x) => x.groupKey === b.groupKey
                              );
                              if (idx >= 0) {
                                setIndex(idx);
                                setPhase("casting");
                              }
                            }}
                            className="rounded-lg border px-2.5 py-1 text-xs font-medium"
                            style={{
                              borderColor: "#E5E0DA",
                              color: LICORICE,
                            }}
                          >
                            Voir le mail
                          </button>
                          {onSendBrand &&
                          (localDrafts[b.groupKey] ||
                            (Boolean(draftSubject) &&
                              Boolean(
                                (
                                  b.targets.find((t) => t.draftBodyHtml)
                                    ?.draftBodyHtml || ""
                                ).trim()
                              ))) &&
                          !sentKeys.includes(b.groupKey) ? (
                            <button
                              type="button"
                              disabled={sendingKey === b.groupKey}
                              onClick={() => {
                                const d = localDrafts[b.groupKey] || {
                                  subject: draftSubject,
                                  bodyHtml: String(
                                    b.targets.find((t) =>
                                      (t.draftBodyHtml || "").trim()
                                    )?.draftBodyHtml || ""
                                  ),
                                };
                                if (!d.subject?.trim() || !d.bodyHtml?.trim())
                                  return;
                                void (async () => {
                                  const selected = (
                                    selectedEmailsByBrand[b.groupKey] ??
                                    (isIndivMode
                                      ? []
                                      : b.targets
                                          .map((t) =>
                                            String(t.email || "")
                                              .trim()
                                              .toLowerCase()
                                          )
                                          .filter((e) => e.includes("@")))
                                  ).map((e) => e.toLowerCase());
                                  if (isIndivMode && selected.length === 0) {
                                    onFlash?.(
                                      "error",
                                      "Coche au moins un contact avant d’envoyer."
                                    );
                                    return;
                                  }
                                  const multi =
                                    recipientDraftsByBrand[b.groupKey] || [];
                                  let queue = multi
                                    .filter(
                                      (x) =>
                                        selected.includes(
                                          x.email.toLowerCase()
                                        ) &&
                                        x.subject?.trim() &&
                                        x.bodyHtml?.trim()
                                    )
                                    .map((x) => ({
                                      email: x.email.toLowerCase(),
                                      subject: x.subject,
                                      bodyHtml: x.bodyHtml,
                                    }));
                                  if (
                                    queue.length === 0 &&
                                    selected.length === 1
                                  ) {
                                    queue = [
                                      {
                                        email: selected[0],
                                        subject: d.subject,
                                        bodyHtml: d.bodyHtml,
                                      },
                                    ];
                                  }
                                  if (isIndivMode && queue.length === 0) {
                                    onFlash?.(
                                      "error",
                                      "Aucun brouillon pour les contacts cochés."
                                    );
                                    return;
                                  }
                                  if (!ensureWizardSchedule()) return;
                                  setSendingKey(b.groupKey);
                                  try {
                                    if (queue.length > 0) {
                                      for (const item of queue) {
                                        await onSendBrand(
                                          b.groupKey,
                                          {
                                            subject: item.subject,
                                            bodyHtml: item.bodyHtml,
                                          },
                                          wizardSendOpts(item.email)
                                        );
                                      }
                                    } else {
                                      await onSendBrand(
                                        b.groupKey,
                                        d,
                                        wizardSendOpts()
                                      );
                                    }
                                    setSentKeys((prev) =>
                                      prev.includes(b.groupKey)
                                        ? prev
                                        : [...prev, b.groupKey]
                                    );
                                    onFlash?.(
                                      "success",
                                      isIndivMode
                                        ? `Envoi dans 30 s · ${queue.length} contact${
                                            queue.length > 1 ? "s" : ""
                                          } coché${
                                            queue.length > 1 ? "s" : ""
                                          }`
                                        : `Envoi programmé · ${b.company}`
                                    );
                                  } catch (e) {
                                    onFlash?.(
                                      "error",
                                      e instanceof Error
                                        ? e.message
                                        : "Envoi impossible."
                                    );
                                  } finally {
                                    setSendingKey(null);
                                  }
                                })();
                              }}
                              className="rounded-lg px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-40"
                              style={{ background: LICORICE }}
                            >
                              {sendingKey === b.groupKey
                                ? "Envoi…"
                                : "Envoyer"}
                            </button>
                          ) : sentKeys.includes(b.groupKey) ? (
                            <span className="text-[11px] text-emerald-700">
                              Programmé
                            </span>
                          ) : null}
                        </div>
                      ) : isWritingNow ? (
                        <span
                          className="inline-flex items-center gap-1.5 text-[11px] font-medium"
                          style={{ color: OLD_ROSE }}
                        >
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          Rédaction…
                        </span>
                      ) : waitingFit ? (
                        <span
                          className="inline-flex items-center gap-1.5 text-[11px] font-medium"
                          style={{ color: OLD_ROSE }}
                        >
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          Fit…
                        </span>
                      ) : autoWriteQueueLen > 0 ||
                        fitRunning ||
                        serverDraftRunning ? (
                        <span className="text-[11px] text-slate-400">
                          Dans la file
                          {serverDraftRunning ? " serveur" : ""}
                        </span>
                      ) : (
                        <span className="text-[11px] text-slate-400">
                          En attente rédaction
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t px-4 py-3"
          style={{ borderColor: "#E5E0DA", background: "#fff" }}
        >
          {isIndivMode ? (
            <>
              <button
                type="button"
                onClick={skipBrand}
                disabled={
                  !current || Boolean(writingOneKey) || serverDraftRunning
                }
                className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium disabled:opacity-40"
                style={{ borderColor: "#E5E0DA", color: LICORICE }}
              >
                <SkipForward className="h-4 w-4" />
                Passer
              </button>
              <div className="min-w-0 flex-1 px-2 text-center">
                <p className="m-0 text-[11px] text-slate-500">
                  {(() => {
                    if (serverDraftRunning) {
                      return `Analyse / rédaction · ${serverDraftCurrent || "…"} · ${serverDraftDone}/${serverDraftTotal}`;
                    }
                    if (fitRunning) {
                      return `Fit · ${fitCurrent || "…"}`;
                    }
                    if (!current) return "Rédige ou génère un mail, puis envoie";
                    const selected = (
                      selectedEmailsByBrand[current.groupKey] ??
                      (isIndivMode
                        ? []
                        : current.targets
                            .map((t) =>
                              String(t.email || "")
                                .trim()
                                .toLowerCase()
                            )
                            .filter((e) => e.includes("@")))
                    ).map((e) => e.toLowerCase());
                    const sentSet = new Set(
                      (sentEmailsByBrand[current.groupKey] || []).map((e) =>
                        e.toLowerCase()
                      )
                    );
                    const multi =
                      recipientDraftsByBrand[current.groupKey] || [];
                    const ready = multi.filter(
                      (d) =>
                        selected.includes(d.email.toLowerCase()) &&
                        d.subject?.trim() &&
                        d.bodyHtml?.trim() &&
                        !sentSet.has(d.email.toLowerCase())
                    );
                    if (ready.length > 1) {
                      return `${ready.length} brouillons prêts — envoi des mails rédigés`;
                    }
                    if (ready.length === 1) {
                      return `Brouillon prêt — envoi → ${ready[0].name || ready[0].email.split("@")[0]}`;
                    }
                    if (currentDraft) {
                      return selected.length
                        ? "Enregistre un mail distinct par contact (Modifier → Enregistrer)"
                        : "Brouillon prêt — coche un contact à droite";
                    }
                    return "Rédige ou génère un mail, puis envoie";
                  })()}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {current && !currentDraft ? (
                  <button
                    type="button"
                    onClick={() => {
                      setIndivStep("compose");
                      startIndivServerDraftRef.current([current.groupKey]);
                    }}
                    disabled={
                      Boolean(writingOneKey) ||
                      serverDraftRunning ||
                      (Boolean(lockedTalentId) &&
                        !fitByBrand[current.groupKey]?.[lockedTalentId || ""] &&
                        !readyKeys.includes(current.groupKey))
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold text-white disabled:opacity-40"
                    style={{ background: OLD_ROSE }}
                  >
                    {writingOneKey === current.groupKey ||
                    serverDraftRunning ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Génération…
                      </>
                    ) : (
                      "Générer le mail"
                    )}
                  </button>
                ) : null}
                {onSendBrand && current
                  ? (() => {
                      const selected = (
                        selectedEmailsByBrand[current.groupKey] ??
                        (isIndivMode
                          ? []
                          : current.targets
                              .map((t) =>
                                String(t.email || "")
                                  .trim()
                                  .toLowerCase()
                              )
                              .filter((e) => e.includes("@")))
                      ).map((e) => e.toLowerCase());
                      const sentSet = new Set(
                        (sentEmailsByBrand[current.groupKey] || []).map((e) =>
                          e.toLowerCase()
                        )
                      );
                      const multi =
                        recipientDraftsByBrand[current.groupKey] || [];
                      const readyFromMulti = multi.filter(
                        (d) =>
                          selected.includes(d.email.toLowerCase()) &&
                          d.subject?.trim() &&
                          d.bodyHtml?.trim() &&
                          !sentSet.has(d.email.toLowerCase())
                      );
                      const canFallbackSingle =
                        readyFromMulti.length === 0 &&
                        selected.length === 1 &&
                        Boolean(currentDraft?.subject?.trim()) &&
                        Boolean(currentDraft?.bodyHtml?.trim()) &&
                        !sentSet.has(selected[0]);
                      const hasSomethingToSend =
                        readyFromMulti.length > 0 || canFallbackSingle;
                      if (!hasSomethingToSend) return null;
                      return (
                  <button
                    type="button"
                    disabled={
                      Boolean(writingOneKey) ||
                      sendingKey === current.groupKey ||
                      editingDraftKey === current.groupKey
                    }
                    onClick={() => {
                      const brand = current;
                      if (!brand) return;
                      const selectedEmails = (
                        selectedEmailsByBrand[brand.groupKey] ??
                        (isIndivMode
                          ? []
                          : brand.targets
                              .map((t) =>
                                String(t.email || "")
                                  .trim()
                                  .toLowerCase()
                              )
                              .filter((e) => e.includes("@")))
                      ).map((e) => e.toLowerCase());
                      if (selectedEmails.length === 0) {
                        onFlash?.(
                          "error",
                          "Coche un contact client avant d’envoyer."
                        );
                        return;
                      }
                      const already = new Set(
                        (sentEmailsByBrand[brand.groupKey] || []).map((e) =>
                          e.toLowerCase()
                        )
                      );
                      const multiDrafts =
                        recipientDraftsByBrand[brand.groupKey] || [];
                      let toSend = multiDrafts
                        .filter(
                          (d) =>
                            selectedEmails.includes(d.email.toLowerCase()) &&
                            d.subject?.trim() &&
                            d.bodyHtml?.trim() &&
                            !already.has(d.email.toLowerCase())
                        )
                        .map((d) => ({
                          email: d.email.toLowerCase(),
                          subject: d.subject,
                          bodyHtml: d.bodyHtml,
                        }));
                      if (
                        toSend.length === 0 &&
                        selectedEmails.length === 1 &&
                        currentDraft?.subject?.trim() &&
                        currentDraft?.bodyHtml?.trim()
                      ) {
                        toSend = [
                          {
                            email: selectedEmails[0],
                            subject: currentDraft.subject,
                            bodyHtml: currentDraft.bodyHtml,
                          },
                        ];
                      }
                      if (toSend.length === 0) {
                        onFlash?.(
                          "error",
                          "Enregistre un brouillon pour chaque contact (onglet → Modifier → Enregistrer)."
                        );
                        return;
                      }
                      if (!ensureWizardSchedule()) return;
                      void (async () => {
                        setSendingKey(brand.groupKey);
                        const okEmails: string[] = [];
                        try {
                          for (const item of toSend) {
                            await onSendBrand(
                              brand.groupKey,
                              {
                                subject: item.subject,
                                bodyHtml: item.bodyHtml,
                              },
                              wizardSendOpts(item.email)
                            );
                            okEmails.push(item.email);
                          }
                          const finalSent = new Set(
                            [
                              ...(sentEmailsByBrand[brand.groupKey] || []),
                              ...okEmails,
                            ].map((e) => e.toLowerCase())
                          );
                          setSentEmailsByBrand((prev) => ({
                            ...prev,
                            [brand.groupKey]: Array.from(finalSent),
                          }));
                          const remainingReady = multiDrafts.filter(
                            (d) =>
                              selectedEmails.includes(d.email.toLowerCase()) &&
                              d.subject?.trim() &&
                              d.bodyHtml?.trim() &&
                              !finalSent.has(d.email.toLowerCase())
                          );
                          if (remainingReady.length === 0) {
                            setSentKeys((prev) =>
                              prev.includes(brand.groupKey)
                                ? prev
                                : [...prev, brand.groupKey]
                            );
                          }
                          onFlash?.(
                            "success",
                            toSend.length > 1
                              ? `${toSend.length} envois planifiés (${toSend
                                  .map((t) => t.email.split("@")[0])
                                  .join(", ")})`
                              : `Envoi programmé → ${toSend[0].email}`
                          );
                        } catch (e) {
                          if (okEmails.length > 0) {
                            setSentEmailsByBrand((prev) => {
                              const cur = new Set(
                                (prev[brand.groupKey] || []).map((x) =>
                                  x.toLowerCase()
                                )
                              );
                              for (const eOk of okEmails) cur.add(eOk);
                              return {
                                ...prev,
                                [brand.groupKey]: Array.from(cur),
                              };
                            });
                          }
                          onFlash?.(
                            "error",
                            e instanceof Error
                              ? e.message
                              : "Envoi impossible."
                          );
                        } finally {
                          setSendingKey(null);
                        }
                      })();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold text-white disabled:opacity-40"
                    style={{ background: OLD_ROSE }}
                    title="Envoie chaque brouillon enregistré (un mail distinct par contact)"
                  >
                    {sendingKey === current.groupKey ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Envoi…
                      </>
                    ) : readyFromMulti.length > 1 ? (
                      `Contrôler et envoyer (${readyFromMulti.length})`
                    ) : (
                      "Contrôler et envoyer"
                    )}
                  </button>
                      );
                    })()
                  : null}
                <button
                  type="button"
                  onClick={() => {
                    if (!current) return;
                    if (index < activeWizardBrands.length - 1) {
                      setIndex((i) => i + 1);
                    } else {
                      onFlash?.(
                        "success",
                        "Lot INDIV parcouru — ferme ou reviens aux marques restantes."
                      );
                    }
                  }}
                  disabled={!current || Boolean(writingOneKey)}
                  className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-semibold text-white disabled:opacity-40"
                  style={{ background: LICORICE }}
                >
                  Suivant
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </>
          ) : phase === "casting" ? (
            <>
              <button
                type="button"
                onClick={skipBrand}
                disabled={!current || Boolean(writingOneKey)}
                className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium disabled:opacity-40"
                style={{ borderColor: "#E5E0DA", color: LICORICE }}
              >
                <SkipForward className="h-4 w-4" />
                Passer
              </button>
              <div className="flex min-w-0 flex-1 flex-col items-center gap-1 px-2">
                {fitRunning ||
                serverDraftRunning ||
                autoWriteCurrent ||
                autoWriteQueueLen > 0 ? (
                  <>
                    <p className="m-0 text-center text-[11px] text-slate-500">
                      {fitRunning
                        ? /AI\s*·\s*Analyse marque/i.test(
                            String(fitCurrent || "")
                          ) || brandPrepCurrent
                          ? String(fitCurrent || "").trim() ||
                            `AI · Analyse marque · ${brandPrepCurrent || "…"}`
                          : /AI\s*·/i.test(String(fitCurrent || ""))
                            ? String(fitCurrent)
                            : `AI · Fit casting · ${fitCurrent || "…"} · ${fitDone}/${fitTotal}`
                        : serverDraftRunning
                          ? /(?:ChatGPT|Serveur)/i.test(String(serverDraftCurrent || ""))
                            ? `${serverDraftCurrent} · ${serverDraftDone}/${serverDraftTotal}`
                            : `Serveur · Leyna + mail · ${serverDraftCurrent || "…"} · ${serverDraftDone}/${serverDraftTotal}`
                          : "Casting terminé"}
                      {fitFailed > 0
                        ? ` · ${fitFailed} échec${fitFailed > 1 ? "s" : ""}`
                        : ""}
                      {serverDraftFailed > 0
                        ? ` · ${serverDraftFailed} rédac. échec`
                        : ""}
                      {!serverDraftRunning && autoWriteAfterFit
                        ? autoWriteCurrent
                          ? ` · serveur ${autoWriteCurrent}`
                          : autoWriteQueueLen > 0
                            ? ` · file serveur ${autoWriteQueueLen}`
                            : " · puis serveur ON"
                        : ""}
                      {fitRunning || serverDraftRunning
                        ? " · tu peux quitter"
                        : ""}
                    </p>
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600">
                      <input
                        type="checkbox"
                        checked={autoWriteAfterFit}
                        onChange={(e) => {
                          const on = e.target.checked;
                          setAutoWriteAfterFit(on);
                          if (!on) {
                            autoWriteQueueRef.current = [];
                            setAutoWriteQueueLen(0);
                          }
                        }}
                      />
                      {isOutreachMode
                        ? "AI marque + fit → Contabo Leyna puis mail — tu peux quitter"
                        : isIndivMode
                          ? "AI marque + fit → serveur app (Leyna + mail, pas Contabo)"
                          : "AI marque + fit → serveur Leyna puis mail"}
                    </label>
                    {fitRunning || serverDraftRunning ? (
                      <button
                        type="button"
                        onClick={() => void cancelFitJob()}
                        className="rounded-lg border px-3 py-1.5 text-xs font-medium"
                        style={{ borderColor: "#E5E0DA", color: LICORICE }}
                      >
                        {serverDraftRunning && !fitRunning
                          ? "Arrêter le serveur"
                          : "Arrêter casting AI"}
                      </button>
                    ) : null}
                  </>
                ) : isProjectMode ? (
                  <div className="flex flex-col items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void startProjectServerDraft()}
                      disabled={
                        brandsWithCache.length === 0 ||
                        Boolean(writingOneKey) ||
                        serverDraftRunning
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-40"
                      style={{
                        borderColor: OLD_ROSE,
                        color: LICORICE,
                        background: "#FDF6F4",
                      }}
                      title="Marque → talents → Leyna → mails sur le VPS (tu peux quitter)"
                    >
                      <Sparkles className="h-4 w-4" style={{ color: OLD_ROSE }} />
                      {`Rédiger serveur (${
                        brandsWithCache.filter(
                          (b) =>
                            !skipped.has(b.groupKey) &&
                            !readyKeys.includes(b.groupKey) &&
                            !localDrafts[b.groupKey]
                        ).length
                      })`}
                    </button>
                    <p className="m-0 text-center text-[11px] text-slate-500">
                      Talents figés · marque + Leyna + mails · tu peux quitter
                    </p>
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void runRosterFitBatch()}
                      disabled={
                        !current ||
                        talents.length === 0 ||
                        brandsWithCache.length === 0 ||
                        Boolean(writingOneKey) ||
                        Boolean(fitRunning) ||
                        Boolean(fitJobId) ||
                        Boolean(globalWizardBusy)
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-40 disabled:cursor-not-allowed"
                      style={{
                        borderColor: OLD_ROSE,
                        color: LICORICE,
                        background: "#FDF6F4",
                      }}
                      title={
                        globalWizardBusy
                          ? `Casting déjà en cours (${globalWizardBusy.label}). Arrête-le avant.`
                          : fitRunning || fitJobId
                            ? "Un casting est déjà en cours — arrête-le avant d’en relancer un"
                            : isOutreachMode
                              ? autoWriteAfterFit
                                ? "AI · marque + fit, puis Serveur · Leyna + mail — tu peux quitter"
                                : "AI · marque + fit OUI/NON seulement"
                              : "Analyse marque si besoin, puis fit OUI/NON, Leyna et rédaction serveur"
                      }
                    >
                      <Sparkles className="h-4 w-4" style={{ color: OLD_ROSE }} />
                      {globalWizardBusy || fitRunning || fitJobId
                        ? "Casting déjà en cours…"
                        : brandsMissingFit.length > 0 &&
                            Object.keys(fitByBrand).length > 0
                          ? `Analyser le casting (${brandsMissingFit.length})`
                          : Object.keys(fitByBrand).length >=
                              brandsWithCache.filter((b) => !skipped.has(b.groupKey))
                                .length && brandsWithCache.length > 0
                            ? "Relancer l’analyse casting"
                            : "Analyser le casting"}
                    </button>
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600">
                      <input
                        type="checkbox"
                        checked={autoWriteAfterFit}
                        onChange={(e) => setAutoWriteAfterFit(e.target.checked)}
                      />
                      {isOutreachMode
                        ? "AI marque + fit → Contabo Leyna puis mail — tu peux quitter"
                        : isIndivMode
                          ? "AI marque + fit → serveur app (Leyna + mail, pas Contabo)"
                          : "AI marque + fit → serveur Leyna puis mail"}
                    </label>
                  </div>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {current && currentSelected.size > 0 ? (
                  <button
                    type="button"
                    onClick={() => void runWriteCurrentBrand()}
                    disabled={
                      Boolean(writingOneKey) ||
                      // Fit du lot en cours OK si CETTE marque a déjà son fit.
                      (!isProjectMode &&
                        Boolean(fitRunning) &&
                        !(lockedTalentId
                          ? Boolean(
                              fitByBrand[current.groupKey]?.[lockedTalentId]
                            )
                          : Object.keys(fitByBrand[current.groupKey] || {})
                              .length > 0)) ||
                      (Boolean(serverDraftRunning) &&
                        !readyKeys.includes(current.groupKey) &&
                        serverDraftQueuedRef.current.has(current.groupKey)) ||
                      (isOutreachMode &&
                        Boolean(globalWizardBusy) &&
                        !serverDraftRunning) ||
                      (isIndivMode &&
                        !isProjectMode &&
                        Boolean(lockedTalentId) &&
                        !fitByBrand[current.groupKey]?.[lockedTalentId || ""] &&
                        !readyKeys.includes(current.groupKey))
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold text-white disabled:opacity-40 disabled:cursor-not-allowed"
                    style={{ background: OLD_ROSE }}
                    title={
                      isOutreachMode && globalWizardBusy && !serverDraftRunning
                        ? `Casting déjà en cours (${globalWizardBusy.label})`
                        : isIndivMode &&
                            !isProjectMode &&
                            lockedTalentId &&
                            !fitByBrand[current.groupKey]?.[lockedTalentId]
                          ? "Fit casting obligatoire d’abord"
                          : readyKeys.includes(current.groupKey)
                            ? "Relancer : vide le brouillon et réécrit Contabo avec la sélection"
                            : isOutreachMode
                              ? "Rédige cette marque (même moteur que l’auto-rédaction)"
                              : "Rédige cette marque tout de suite (même si le lot fit continue)"
                    }
                  >
                    {writingOneKey === current.groupKey ||
                    (isOutreachMode &&
                      serverDraftRunning &&
                      serverDraftQueuedRef.current.has(current.groupKey)) ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Rédaction…
                      </>
                    ) : readyKeys.includes(current.groupKey) ? (
                      "Relancer rédaction"
                    ) : (
                      "Rédiger cette marque"
                    )}
                  </button>
                ) : null}
                {onSendBrand && !isProjectMode && !isIndivMode ? (
                  <div className="w-full basis-full">
                    <SendSchedulePicker
                      compact
                      mode={sendScheduleMode}
                      scheduledAt={sendScheduledAt}
                      onModeChange={setSendScheduleMode}
                      onScheduledAtChange={setSendScheduledAt}
                      disabled={Boolean(sendingKey)}
                    />
                  </div>
                ) : null}
                {onSendBrand &&
                current &&
                currentDraft &&
                !sentKeys.includes(current.groupKey) ? (
                  <button
                    type="button"
                    disabled={
                      Boolean(writingOneKey) ||
                      sendingKey === current.groupKey ||
                      editingDraftKey === current.groupKey
                    }
                    onClick={() => {
                      const brand = current;
                      const draft = currentDraft;
                      if (!brand || !draft) return;
                      void (async () => {
                        const selected = (
                          selectedEmailsByBrand[brand.groupKey] ??
                          (isIndivMode
                            ? []
                            : brand.targets
                                .map((t) =>
                                  String(t.email || "")
                                    .trim()
                                    .toLowerCase()
                                )
                                .filter((e) => e.includes("@")))
                        ).map((e) => e.toLowerCase());
                        if (isIndivMode && selected.length === 0) {
                          onFlash?.(
                            "error",
                            "Coche au moins un contact avant d’envoyer."
                          );
                          return;
                        }
                        const multi =
                          recipientDraftsByBrand[brand.groupKey] || [];
                        let queue = multi
                          .filter(
                            (d) =>
                              selected.includes(d.email.toLowerCase()) &&
                              d.subject?.trim() &&
                              d.bodyHtml?.trim()
                          )
                          .map((d) => ({
                            email: d.email.toLowerCase(),
                            subject: d.subject,
                            bodyHtml: d.bodyHtml,
                          }));
                        if (
                          queue.length === 0 &&
                          selected.length === 1 &&
                          draft.subject?.trim() &&
                          draft.bodyHtml?.trim()
                        ) {
                          queue = [
                            {
                              email: selected[0],
                              subject: draft.subject,
                              bodyHtml: draft.bodyHtml,
                            },
                          ];
                        }
                        if (isIndivMode && queue.length === 0) {
                          onFlash?.(
                            "error",
                            "Aucun brouillon pour les contacts cochés."
                          );
                          return;
                        }
                        if (!ensureWizardSchedule()) return;
                        setSendingKey(brand.groupKey);
                        try {
                          if (queue.length > 0) {
                            for (const item of queue) {
                              await onSendBrand(
                                brand.groupKey,
                                {
                                  subject: item.subject,
                                  bodyHtml: item.bodyHtml,
                                },
                                wizardSendOpts(item.email)
                              );
                            }
                          } else {
                            await onSendBrand(
                              brand.groupKey,
                              {
                                subject: draft.subject,
                                bodyHtml: draft.bodyHtml,
                              },
                              wizardSendOpts()
                            );
                          }
                          setSentKeys((prev) =>
                            prev.includes(brand.groupKey)
                              ? prev
                              : [...prev, brand.groupKey]
                          );
                          onFlash?.(
                            "success",
                            isIndivMode
                              ? `Envoi dans 30 s · ${queue.length} contact${
                                  queue.length > 1 ? "s" : ""
                                } coché${queue.length > 1 ? "s" : ""}`
                              : `Envoi programmé · ${brand.company}`
                          );
                        } catch (e) {
                          onFlash?.(
                            "error",
                            e instanceof Error
                              ? e.message
                              : "Envoi impossible."
                          );
                        } finally {
                          setSendingKey(null);
                        }
                      })();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold text-white disabled:opacity-40"
                    style={{ background: OLD_ROSE }}
                    title="Contrôle l’aperçu ci-dessus puis programme l’envoi pour cette marque"
                  >
                    {sendingKey === current.groupKey ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Envoi…
                      </>
                    ) : (
                      "Contrôler et envoyer"
                    )}
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={goNext}
                  disabled={
                    !current ||
                    currentSelected.size === 0 ||
                    Boolean(writingOneKey)
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-semibold text-white disabled:opacity-40"
                  style={{ background: LICORICE }}
                >
                  Suivant
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </>
          ) : phase === "writing" ? (
            <div className="w-full text-center text-xs text-slate-500">
              Ne ferme pas l’onglet pendant la rédaction…
            </div>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setPhase("casting");
                  setIndex(0);
                }}
                className="rounded-lg border px-3 py-2 text-sm font-medium"
                style={{ borderColor: "#E5E0DA", color: LICORICE }}
              >
                Revoir le casting
              </button>
              <button
                type="button"
                onClick={() => void runWriteBatch()}
                disabled={writableBrands.length === 0}
                className="rounded-lg px-3.5 py-2 text-sm font-semibold text-white disabled:opacity-40"
                style={{ background: LICORICE }}
              >
                {readyKeys.length > 0 &&
                writableBrands.every((b) => readyKeys.includes(b.groupKey))
                  ? `Relancer rédaction (${writableBrands.length})`
                  : `Analyser talents + rédiger (${writableBrands.length})`}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
