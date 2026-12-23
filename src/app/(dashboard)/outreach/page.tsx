"use client";

/**
 * Module Outreach — cycle de contact clients 45 jours.
 *
 * Files : À contacter (nouveaux clients) → En attente (mail envoyé,
 * relance auto J+3, compteur 45j) → À recontacter (J+45 écoulés, nouveau
 * mail à rédiger) → et on boucle. La réponse d'un client est affichée comme
 * info mais ne le sort PAS du cycle ; seul un stop manuel le fait.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import {
  Loader2,
  Mail,
  Plus,
  Repeat,
  X,
  Eye,
  MousePointerClick,
  Clock,
  CheckCircle2,
  AlertCircle,
  Send,
  StopCircle,
  PlayCircle,
  PauseCircle,
  Trash2,
  ChevronDown,
  ChevronUp,
  MessageSquareReply,
  Cloud,
  PenLine,
  FileSpreadsheet,
  ExternalLink,
  UserPlus,
  MailWarning,
  Search,
  ArrowUpDown,
  Building2,
  ArrowLeftRight,
} from "lucide-react";
import CastingComposer from "@/app/(dashboard)/casting-outreach/CastingComposer";
import { businessDaysAfter } from "@/lib/business-days";
import InboundExchangeBadge, {
  type LastInboundExchange,
} from "@/components/outreach/InboundExchangeBadge";
import OutreachClientsBatchAnalyzeBar from "@/components/outreach/OutreachClientsBatchAnalyzeBar";
import OutreachCastingWizard, {
  type OutreachCastingBrand,
} from "@/components/outreach/OutreachCastingWizard";
import {
  cacheOutreachBrandResearchMarkets,
  cacheOutreachLeynaExchangeMarkets,
  cacheOutreachSelectedTalentsMarkets,
  cacheOutreachTalentResearchMarkets,
  clearOutreachCastingLocalCaches,
  ensureOutreachCastingCacheEpoch,
  loadOutreachBrandResearchCacheMarkets,
  loadOutreachLeynaExchangeCacheMarkets,
  loadOutreachSelectedTalentsCacheMarkets,
  loadOutreachTalentResearchCacheMarkets,
  lookupOutreachBrandCache,
  outreachCacheMarketsForContact,
  type OutreachCachedBrandResearch,
  type OutreachCachedLeynaExchange,
  type OutreachCachedTalentResearchItem,
} from "@/lib/outreach-clients-batch-cache";
import {
  formatRecontactHoldDate,
  isRecontactHoldActive,
} from "@/lib/recontact-hold";

const LICORICE = "#1A1110";
const OLD_ROSE = "#C08B8B";
const TEA_GREEN = "#C8F285";
const OLD_LACE = "#F5EBE0";

const ALLOWED = ["ADMIN", "CASTING_MANAGER"];
// Doit rester aligné avec OUTREACH_RELANCE_BUSINESS_DAYS (lib/outreach-send.ts).
const RELANCE_BUSINESS_DAYS = 3;
/** Aligné avec OUTREACH_RELANCE2_BUSINESS_DAYS (casting / projets). */
const RELANCE2_BUSINESS_DAYS = 10;
/** Aligné avec OUTREACH_RELANCE2_CATCHUP_SINCE_ISO — pas de R2 si R1 avant. */
const RELANCE2_CATCHUP_SINCE = new Date("2026-09-25T00:00:00+02:00");
function relance2Eligible(relance1SentAt: string | null | undefined): boolean {
  if (!relance1SentAt) return false;
  return new Date(relance1SentAt).getTime() >= RELANCE2_CATCHUP_SINCE.getTime();
}

/** Libellé badge d'envoi programmé (heure Europe/Paris). */
function formatParisSendAt(
  iso: string,
  nowMs: number = Date.now()
): { short: string; full: string; overdue: boolean } {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return { short: "Programmé", full: "Envoi programmé", overdue: false };
  }
  const parisDay = (value: Date) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Paris",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(value);
  const time = d.toLocaleTimeString("fr-FR", {
    timeZone: "Europe/Paris",
    hour: "2-digit",
    minute: "2-digit",
  });
  const whenLabel = d.toLocaleString("fr-FR", {
    timeZone: "Europe/Paris",
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  });
  const overdue = d.getTime() <= nowMs;
  if (overdue) {
    return {
      short: `En attente d'envoi (prévu ${time})`,
      full: `Échéance ${whenLabel} dépassée — départ au prochain passage auto (toutes les 5 min), ou clique « Envoyer maintenant ».`,
      overdue: true,
    };
  }
  const full = `Envoi prévu le ${whenLabel} (heure FR)`;
  if (parisDay(d) === parisDay(new Date(nowMs))) {
    return { short: `Part à ${time}`, full, overdue: false };
  }
  const dayLabel = d.toLocaleDateString("fr-FR", {
    timeZone: "Europe/Paris",
    day: "numeric",
    month: "short",
  });
  return { short: `Part le ${dayLabel} à ${time}`, full, overdue: false };
}

type Market = "FR" | "BENELUX";
/** Vue file : uniques FR / uniques BE / présents dans les deux pipelines. */
type MarketView = "FR" | "BENELUX" | "BOTH";
// Marché choisi par contact à l'import : « BOTH » = fiche FR + BE, un seul mail
// (offre talents des deux marchés). Unique FR / Unique BE = un seul pipeline.
type RowMarket = Market | "BOTH";

/**
 * Base d'API du module : bascule entre la prospection clients FR
 * (/api/outreach) et la prospection BENELUX (/api/benelux-outreach). Les deux
 * exposent des endpoints au même chemin et à la même forme → un simple
 * changement de base suffit pour toute la page. Variable de module mise à jour
 * (synchroniquement, pendant le rendu) par le composant selon le marché actif.
 */
let OUTREACH_API_BASE = "/api/outreach";
function outreachApi(path: string): string {
  return `${OUTREACH_API_BASE}${path}`;
}

function outreachApiForPipeline(pipeline: Market | undefined, path: string): string {
  const base =
    pipeline === "BENELUX"
      ? "/api/benelux-outreach"
      : pipeline === "FR"
        ? "/api/outreach"
        : OUTREACH_API_BASE;
  return `${base}${path}`;
}

type TargetStatus = "TO_CONTACT" | "WAITING" | "TO_RECONTACT" | "STOPPED";

type TouchSummary = {
  id: string;
  cycleNumber: number;
  subject: string;
  sentAt: string | null;
  relanceSentAt: string | null;
  relance2SentAt?: string | null;
  relanceCancelledAt: string | null;
  repliedAt: string | null;
  openCount: number;
  openedAt: string | null;
  lastOpenAt: string | null;
  clickCount: number;
  clickedAt: string | null;
  lastClickAt: string | null;
  sendError: string | null;
};

type TouchClick = {
  id: string;
  url: string;
  clickedAt: string;
};

type Touch = TouchSummary & {
  bodyHtml: string;
  relanceError: string | null;
  lastClickUrl: string | null;
  clicks?: TouchClick[];
};

type PortfolioOwner = {
  id: string;
  prenom: string | null;
  nom: string | null;
  email: string | null;
  role: string;
};

type Target = {
  id: string;
  marqueId: string;
  firstname: string;
  lastname: string | null;
  email: string;
  company: string;
  language: string;
  fromEmail: string | null;
  /** Portefeuille fiche marque (Leyna / Joey). */
  assignedToId?: string | null;
  assignedTo?: PortfolioOwner | null;
  /** Id marque FR pour PATCH assign (null en BE sans lien FR). */
  assignMarqueId?: string | null;
  status: TargetStatus;
  draftSubject: string | null;
  draftBodyHtml: string | null;
  castingResearchSnapshot?: {
    brandName?: string;
    brandResearch?: OutreachCachedBrandResearch | null;
    talentResearch?: OutreachCachedTalentResearchItem[] | null;
    leynaExchange?: OutreachCachedLeynaExchange | null;
    chatVps?: {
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
    } | null;
    savedAt?: string;
  } | null;
  cycleCount: number;
  lastSentAt: string | null;
  nextRecontactAt: string | null;
  lastRepliedAt: string | null;
  scheduledSendAt: string | null;
  autoRescheduleReason: string | null;
  autoRescheduledAt: string | null;
  manualHoldUntil: string | null;
  manualHoldNote: string | null;
  hubspotContactId: string | null;
  hubspotSyncedAt: string | null;
  createdAt: string;
  updatedAt?: string;
  touches: TouchSummary[];
  /** Autres marques (filles) couvertes par ce contact, hors marque principale. */
  coveredBrands?: string[];
  /** Dernier mail reçu de ce contact (inbound / demande entrante). */
  lastInbound?: LastInboundExchange | null;
  /** Aussi présent dans le pipeline frère (FR ↔ BENELUX) — cas FR+BE. */
  alsoInSiblingMarket?: boolean;
  /** Pipeline d'origine (utile en vue FR+BE où les deux listes sont fusionnées). */
  pipeline?: Market;
  /**
   * Cible miroir dans le pipeline frère (vue FR+BE fusionnée : 1 contact =
   * 1 mail, talents FR+BE). Après envoi on avance aussi ce côté sans renvoyer.
   */
  siblingTargetId?: string;
  siblingPipeline?: Market;
  siblingMarqueId?: string;
};

/** Boîte Gmail connectée, utilisable comme expéditrice d'un cycle. */
type SenderAccount = {
  email: string;
  label: string;
};

const DEFAULT_SENDER_EMAIL = "leyna@glowupagence.fr";

function senderLabel(accounts: SenderAccount[], fromEmail: string | null): string {
  const email = (fromEmail || "").trim().toLowerCase() || DEFAULT_SENDER_EMAIL;
  const account = accounts.find((a) => a.email.toLowerCase() === email);
  if (account) return account.label;
  if (email === DEFAULT_SENDER_EMAIL) return "Leyna";
  return email;
}

/** Résultat final renvoyé par /api/outreach/send-bulk (mode flux ou JSON). */
type BulkSendResult = {
  sent: number;
  /** Mode « à une heure précise » : nombre de mails programmés + échéances. */
  scheduled?: number;
  firstScheduledAt?: string | null;
  lastScheduledAt?: string | null;
  failed: { email: string; error: string }[];
  needsConfirmation: {
    targetId: string;
    email: string;
    message: string;
    suggestedNextRecontactAt?: string;
  }[];
  hubspotSynced?: number;
  translated: number;
  translationFailed: "en" | "fr" | null;
};

/**
 * Appelle /api/outreach/send-bulk en mode flux (NDJSON) et relaie chaque
 * événement de progression à `onProgress`, puis renvoie le résultat final.
 * Si le serveur ne renvoie pas de flux (anciennes réponses JSON), on retombe
 * proprement sur un parse JSON classique.
 */
async function sendBulkStreaming(
  payload: {
    targetIds: string[];
    subject: string;
    bodyHtml: string;
    sourceLanguage: "fr" | "en";
    mode?: "now" | "at";
    /** Mode « at » : heure murale de Paris (valeur d'un input datetime-local). */
    scheduledAt?: string;
    force?: boolean;
    /** Pipeline d'origine (FR / BENELUX) — obligatoire en vue FR+BE. */
    pipeline?: Market;
  },
  onProgress: (p: { done: number; total: number; label: string }) => void
): Promise<BulkSendResult> {
  const { pipeline, ...body } = payload;
  const res = await fetch(outreachApiForPipeline(pipeline, "/send-bulk"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, stream: true }),
  });

  const contentType = res.headers.get("Content-Type") || "";
  if (!res.body || !contentType.includes("ndjson")) {
    // Pas de flux : réponse JSON simple (ou erreur).
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Erreur d'envoi");
    return data as BulkSendResult;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let result: BulkSendResult | null = null;

  const handleLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (event.type === "progress") {
      onProgress({
        done: Number(event.done) || 0,
        total: Number(event.total) || 0,
        label: String(event.label || ""),
      });
    } else if (event.type === "result") {
      result = event as unknown as BulkSendResult;
    } else if (event.type === "error") {
      throw new Error(String(event.error || "Erreur d'envoi"));
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nlIndex: number;
    while ((nlIndex = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nlIndex);
      buffer = buffer.slice(nlIndex + 1);
      handleLine(line);
    }
  }
  if (buffer) handleLine(buffer);

  if (!result) throw new Error("Réponse d'envoi incomplète.");
  return result;
}

/** Contact importé depuis une cartographie (fichier Claude/Excel), en attente d'email. */
type PendingContact = {
  id: string;
  prenom: string | null;
  nom: string;
  email: string | null;
  poste: string | null;
  perimetre: string | null;
  localisation: string | null;
  priorite: string | null;
  linkedinUrl: string | null;
  language: string;
  marqueId: string;
  company: string;
  /** Autres marques couvertes par cette personne (agrégées par email). */
  coveredBrands?: string[];
  emailSuggested?: string | null;
  emailLookupStatus?: string | null;
  suggestions?: Array<{
    email: string;
    kind: string;
    domain: string;
    confidence: string;
    label: string;
  }>;
};

const TAB_DEFS: { key: TargetStatus; label: string }[] = [
  { key: "TO_CONTACT", label: "À contacter" },
  { key: "WAITING", label: "En attente" },
  { key: "TO_RECONTACT", label: "À recontacter" },
  { key: "STOPPED", label: "Stoppés" },
];

function formatDate(dateStr: string | null): string {
  if (!dateStr) return "—";
  return new Date(dateStr).toLocaleDateString("fr-FR", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

/** Brouillon prêt à relire / envoyer (pas encore programmé). */
function targetHasReadyDraft(t: Target): boolean {
  return (
    Boolean((t.draftSubject || "").trim()) &&
    Boolean((t.draftBodyHtml || "").trim()) &&
    !t.scheduledSendAt
  );
}

/** Date réelle de rédaction (snapshot serveur) sinon dernière màj cible. */
function targetDraftWrittenAt(t: Target): Date | null {
  const hasDraft =
    Boolean((t.draftSubject || "").trim()) &&
    Boolean((t.draftBodyHtml || "").trim());
  if (!hasDraft) return null;
  const raw = t.castingResearchSnapshot?.savedAt || t.updatedAt || null;
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatDraftWrittenBadge(d: Date): string {
  return `Rédigé le ${d.toLocaleDateString("fr-FR", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })}`;
}

function groupDraftWrittenAt(targets: Target[]): Date | null {
  let best: Date | null = null;
  for (const t of targets) {
    const d = targetDraftWrittenAt(t);
    if (!d) continue;
    if (!best || d.getTime() > best.getTime()) best = d;
  }
  return best;
}

type CastingServerProgress = {
  kind: "fit" | "draft";
  id: string;
  done: number;
  total: number;
  failed: number;
  current: string;
};

/** Date + heure (utile pour la dernière ouverture, à la minute près). */
function formatDateTime(dateStr: string | null): string {
  if (!dateStr) return "—";
  return new Date(dateStr).toLocaleString("fr-FR", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Ancienneté lisible ("il y a 2h", "il y a 3j") pour la dernière ouverture. */
function timeAgo(dateStr: string | null): string {
  if (!dateStr) return "";
  const diffMs = Date.now() - new Date(dateStr).getTime();
  const min = Math.floor(diffMs / 60000);
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `il y a ${h} h`;
  const d = Math.floor(h / 24);
  if (d < 30) return `il y a ${d} j`;
  const mo = Math.floor(d / 30);
  return `il y a ${mo} mois`;
}

type SortKey = "default" | "opens" | "lastOpen" | "clicks" | "notOpened";

const SORT_DEFS: { key: SortKey; label: string }[] = [
  { key: "default", label: "Tri par défaut" },
  { key: "opens", label: "Plus d'ouvertures" },
  { key: "lastOpen", label: "Vu récemment" },
  { key: "clicks", label: "Plus de clics" },
  { key: "notOpened", label: "Jamais ouverts" },
];

function daysUntil(dateStr: string | null): number | null {
  if (!dateStr) return null;
  return Math.ceil((new Date(dateStr).getTime() - Date.now()) / (24 * 60 * 60 * 1000));
}

function tomorrowDateInput(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function holdIsActive(target: { manualHoldUntil?: string | null }): boolean {
  return isRecontactHoldActive(target.manualHoldUntil);
}

function holdUntilLabel(
  target: { manualHoldUntil?: string | null } | undefined
): string {
  if (!target?.manualHoldUntil) return "";
  return formatRecontactHoldDate(target.manualHoldUntil);
}

/** Libellé lisible pour un lien cliqué dans un mail (profil Insta/TikTok, talentbook…). */
function clickLabel(url: string): string {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "");
    const firstSegment = u.pathname.split("/").filter(Boolean)[0] || "";
    if (host.endsWith("instagram.com")) {
      const reserved = ["p", "reel", "reels", "stories", "explore"];
      if (firstSegment && !reserved.includes(firstSegment)) return `@${firstSegment}`;
      return "Instagram";
    }
    if (host.endsWith("tiktok.com")) {
      if (firstSegment.startsWith("@")) return `${firstSegment} (TikTok)`;
      return "TikTok";
    }
    if (u.pathname.toLowerCase().includes("talentbook")) return "Talentbook";
    return host;
  } catch {
    return url;
  }
}

/** Regroupe les clics par URL : un badge par lien avec le nombre de clics. */
function groupClicks(
  clicks: TouchClick[]
): { url: string; label: string; count: number; lastAt: string }[] {
  const map = new Map<string, { url: string; label: string; count: number; lastAt: string }>();
  for (const click of clicks) {
    const existing = map.get(click.url);
    if (existing) {
      existing.count += 1;
      if (click.clickedAt > existing.lastAt) existing.lastAt = click.clickedAt;
    } else {
      map.set(click.url, {
        url: click.url,
        label: clickLabel(click.url),
        count: 1,
        lastAt: click.clickedAt,
      });
    }
  }
  return Array.from(map.values()).sort((a, b) => b.count - a.count);
}

export default function OutreachPage() {
  const { data: session, status: sessionStatus } = useSession();
  const role = session?.user?.role || "";
  const isAdmin = role === "ADMIN";

  // Marché actif : Unique FR, Unique BE, ou FR+BE (présents dans les deux
  // pipelines). BOTH charge les deux APIs ; le côté actif suit le composer
  // (ou FR par défaut pour les actions hors composer).
  const [marketView, setMarketView] = useState<MarketView>("FR");
  const [composerGroup, setComposerGroup] = useState<{
    company: string;
    targets: Target[];
  } | null>(null);
  const market: Market =
    composerGroup?.targets[0]?.pipeline ||
    (marketView === "BENELUX" ? "BENELUX" : "FR");
  OUTREACH_API_BASE = market === "BENELUX" ? "/api/benelux-outreach" : "/api/outreach";
  const isBenelux = market === "BENELUX";
  const isBothView = marketView === "BOTH";
  /** Marché des jobs casting (aligné sur le wizard). */
  const castingJobMarket: "FR" | "BENELUX" | "BOTH" =
    marketView === "BOTH" ? "BOTH" : marketView === "BENELUX" ? "BENELUX" : "FR";
  // Réf lue par les chargements asynchrones : si l'utilisateur bascule de
  // marché pendant qu'un fetch est en cours, la réponse « périmée » de
  // l'ancien marché est ignorée (sinon les clients FR s'affichent en BENELUX).
  const marketRef = useRef(market);
  marketRef.current = market;

  const [targets, setTargets] = useState<Target[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<TargetStatus>("TO_CONTACT");
  const [sortBy, setSortBy] = useState<SortKey>("default");
  const [searchTerm, setSearchTerm] = useState("");

  const [showAddModal, setShowAddModal] = useState(false);
  const [showCartoModal, setShowCartoModal] = useState(false);
  const [showCastingWizard, setShowCastingWizard] = useState(false);
  /** Si set : wizard ouvert sur cette seule marque (bouton Rédiger). */
  const [wizardFocusGroupKey, setWizardFocusGroupKey] = useState<string | null>(
    null
  );
  /** Job fit / rédaction serveur encore actif après fermeture du wizard. */
  const [castingServerProgress, setCastingServerProgress] =
    useState<CastingServerProgress | null>(null);
  /** Verrou global (autre marché / user / Contabo) — grise « Wizard casting ». */
  const [castingWizardBusy, setCastingWizardBusy] = useState<{
    kind: "fit" | "outreach";
    id: string;
    label: string;
  } | null>(null);
  const castingProgressHadJobRef = useRef(false);
  const [pendingContacts, setPendingContacts] = useState<PendingContact[]>([]);
  const [editTarget, setEditTarget] = useState<Target | null>(null);
  // Correction d'erreur de classement : ce « client » est en réalité une agence.
  const [convertTarget, setConvertTarget] = useState<Target | null>(null);
  const [senderAccounts, setSenderAccounts] = useState<SenderAccount[]>([]);
  const [portfolioOwners, setPortfolioOwners] = useState<PortfolioOwner[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [expandedTouches, setExpandedTouches] = useState<Touch[]>([]);
  const [expandedLoading, setExpandedLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [holdEditor, setHoldEditor] = useState<{
    groupKey: string;
    date: string;
    note: string;
  } | null>(null);
  /** Tick pour rafraîchir les badges « Part à / En attente d'envoi ». */
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [checkingBounces, setCheckingBounces] = useState(false);
  // Progression de l'envoi groupé (traduction + envoi), affichée en overlay
  // quand plusieurs contacts sont concernés.
  const [sendProgress, setSendProgress] = useState<{
    done: number;
    total: number;
    label: string;
  } | null>(null);

  const flash = useCallback((kind: "success" | "error", message: string) => {
    if (kind === "success") {
      setSuccess(message);
      setTimeout(() => setSuccess(null), 4000);
    } else {
      setError(message);
      setTimeout(() => setError(null), 6000);
    }
  }, []);

  const loadTargets = useCallback(async () => {
    const requestView = marketView;
    const requestMarket: Market = requestView === "BENELUX" ? "BENELUX" : "FR";
    try {
      if (requestView === "BOTH") {
        const [frRes, beRes] = await Promise.all([
          fetch("/api/outreach/targets"),
          fetch("/api/benelux-outreach/targets"),
        ]);
        const frData = await frRes.json().catch(() => ({}));
        const beData = await beRes.json().catch(() => ({}));
        if (marketView !== "BOTH") return;
        if (!frRes.ok) throw new Error(frData.error || "Erreur de chargement FR");
        if (!beRes.ok) throw new Error(beData.error || "Erreur de chargement BE");
        const frList = (frData.targets || []) as Target[];
        const beList = (beData.targets || []) as Target[];
        const frEmails = new Set(
          frList.map((t) => (t.email || "").trim().toLowerCase()).filter(Boolean)
        );
        const beEmails = new Set(
          beList.map((t) => (t.email || "").trim().toLowerCase()).filter(Boolean)
        );
        const bothEmails = new Set(
          [...frEmails].filter((e) => beEmails.has(e))
        );
        // FR+BE = 1 contact / email (pas 2 cartes). FR prioritaire ; si seul BE
        // est encore « À contacter », on part de BE pour pouvoir envoyer.
        const frByEmail = new Map<string, Target>();
        for (const t of frList) {
          const email = (t.email || "").trim().toLowerCase();
          if (email && bothEmails.has(email)) frByEmail.set(email, t);
        }
        const beByEmail = new Map<string, Target>();
        for (const t of beList) {
          const email = (t.email || "").trim().toLowerCase();
          if (email && bothEmails.has(email)) beByEmail.set(email, t);
        }
        const merged: Target[] = [];
        for (const email of bothEmails) {
          const fr = frByEmail.get(email);
          const be = beByEmail.get(email);
          if (!fr || !be) continue;
          const preferBe =
            fr.status !== "TO_CONTACT" && be.status === "TO_CONTACT";
          const primary = preferBe ? be : fr;
          const sibling = preferBe ? fr : be;
          const pipe: Market = preferBe ? "BENELUX" : "FR";
          merged.push({
            ...primary,
            alsoInSiblingMarket: true,
            pipeline: pipe,
            siblingTargetId: sibling.id,
            siblingPipeline: preferBe ? "FR" : "BENELUX",
            siblingMarqueId: sibling.marqueId,
          });
        }
        setTargets(merged);
        return;
      }

      const base =
        requestMarket === "BENELUX" ? "/api/benelux-outreach" : "/api/outreach";
      const siblingBase =
        requestMarket === "BENELUX" ? "/api/outreach" : "/api/benelux-outreach";
      const [res, siblingRes] = await Promise.all([
        fetch(`${base}/targets`),
        fetch(`${siblingBase}/targets`),
      ]);
      const data = await res.json().catch(() => ({}));
      const siblingData = await siblingRes.json().catch(() => ({}));
      if (
        (marketView === "BENELUX" ? "BENELUX" : "FR") !== requestMarket ||
        marketView === "BOTH"
      ) {
        return;
      }
      if (!res.ok) throw new Error(data.error || "Erreur de chargement");
      const siblingEmails = new Set(
        ((siblingRes.ok ? siblingData.targets : []) as Target[])
          .map((t) => (t.email || "").trim().toLowerCase())
          .filter(Boolean)
      );
      setTargets(
        ((data.targets || []) as Target[]).map((t) => {
          const email = (t.email || "").trim().toLowerCase();
          return {
            ...t,
            pipeline: requestMarket,
            alsoInSiblingMarket:
              Boolean(t.alsoInSiblingMarket) ||
              (email ? siblingEmails.has(email) : false),
          };
        })
      );
    } catch (e) {
      if (marketView !== requestView) return;
      flash("error", e instanceof Error ? e.message : "Erreur de chargement");
    } finally {
      if (marketView === requestView) setLoading(false);
    }
  }, [flash, marketView]);

  const loadPendingContacts = useCallback(async () => {
    const requestMarket = marketRef.current;
    const base = requestMarket === "BENELUX" ? "/api/benelux-outreach" : "/api/outreach";
    try {
      const res = await fetch(`${base}/pending-contacts`);
      const data = await res.json();
      if (marketRef.current !== requestMarket) return;
      if (res.ok) setPendingContacts(data.contacts || []);
    } catch {
      /* non bloquant */
    }
  }, []);

  const loadSenderAccounts = useCallback(async () => {
    try {
      const res = await fetch("/api/gmail/accounts");
      const data = (await res.json().catch(() => ({}))) as {
        accounts?: Array<{
          email: string;
          displayName: string | null;
          user: { prenom: string; nom: string } | null;
        }>;
      };
      if (res.ok) {
        setSenderAccounts(
          (data.accounts || []).map((a) => ({
            email: a.email,
            label:
              a.displayName ||
              (a.user ? `${a.user.prenom} ${a.user.nom}`.trim() : a.email),
          }))
        );
      }
    } catch {
      /* non bloquant : fallback Leyna */
    }
  }, []);

  const loadPortfolioOwners = useCallback(async () => {
    try {
      const res = await fetch("/api/marques/portfolio-owners");
      const data = (await res.json().catch(() => ({}))) as {
        owners?: PortfolioOwner[];
      };
      if (res.ok) setPortfolioOwners(data.owners || []);
    } catch {
      /* non bloquant */
    }
  }, []);

  // Restaure le dernier marché choisi (persisté entre sessions).
  // Un deep-link /outreach?market=BENELUX&q=Entreprise (depuis l'annuaire
  // BENELUX) est prioritaire sur le marché mémorisé.
  // ?resetCasting=1 → vide caches analyse/sélection + URL propre (pas de wizard).
  useEffect(() => {
    if (typeof window === "undefined") return;
    // Invalide caches navigateur de toute l’équipe si epoch serveur a bougé.
    ensureOutreachCastingCacheEpoch();
    const params = new URLSearchParams(window.location.search);
    if (params.get("resetCasting") === "1") {
      clearOutreachCastingLocalCaches();
      params.delete("resetCasting");
      const qs = params.toString();
      window.history.replaceState(
        {},
        "",
        qs ? `${window.location.pathname}?${qs}` : window.location.pathname
      );
    }
    const urlMarket = params.get("market");
    const urlQuery = params.get("q");
    if (urlQuery) setSearchTerm(urlQuery);
    if (urlMarket === "BENELUX" || urlMarket === "FR" || urlMarket === "BOTH") {
      setMarketView(urlMarket);
      return;
    }
    const saved = window.localStorage.getItem("outreach.market");
    if (saved === "BENELUX" || saved === "FR" || saved === "BOTH") {
      setMarketView(saved);
    }
  }, []);

  useEffect(() => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem("outreach.market", marketView);
    }
  }, [marketView]);

  // Recharge à l'authentification ET à chaque changement de marché (les
  // données FR / BENELUX vivent dans des tables séparées).
  useEffect(() => {
    if (sessionStatus === "authenticated" && ALLOWED.includes(role)) {
      setLoading(true);
      setExpandedId(null);
      // Vide immédiatement les listes pour ne jamais afficher les clients
      // de l'autre marché pendant le chargement.
      setTargets([]);
      setPendingContacts([]);
      loadTargets();
      loadPendingContacts();
      loadSenderAccounts();
      loadPortfolioOwners();
    }
  }, [
    sessionStatus,
    role,
    marketView,
    loadTargets,
    loadPendingContacts,
    loadSenderAccounts,
    loadPortfolioOwners,
  ]);

  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  // Brouillons casting rédigés en arrière-plan (VPS) : sans refresh, le badge
  // « Prêt à contrôler » n’apparaît pas tant que la page garde l’ancien state.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") void loadTargets();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadTargets();
    }, 60_000);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      window.clearInterval(id);
    };
  }, [loadTargets]);

  /**
   * Suit les jobs fit / rédaction serveur hors wizard : badge « En cours »
   * même si Manon a fermé le modal / quitté la page puis revenu.
   */
  useEffect(() => {
    if (activeTab !== "TO_CONTACT" && activeTab !== "TO_RECONTACT") {
      setCastingServerProgress(null);
      setCastingWizardBusy(null);
      castingProgressHadJobRef.current = false;
      return;
    }
    let cancelled = false;
    const marketKey = castingJobMarket;

    const poll = async () => {
      if (document.visibilityState === "hidden") return;
      try {
        const [fitRes, draftRes] = await Promise.all([
          fetch(
            `/api/casting/roster-fit-jobs?market=${encodeURIComponent(marketKey)}`,
            { credentials: "include" }
          ),
          fetch(
            `/api/casting/outreach-draft-jobs?market=${encodeURIComponent(marketKey)}`,
            { credentials: "include" }
          ),
        ]);
        const fitData = (await fitRes.json().catch(() => ({}))) as {
          active?: {
            id: string;
            status: string;
            totalBrands?: number;
            completed?: number;
            failed?: number;
            currentBrandName?: string | null;
          } | null;
          wizardBusy?: {
            kind: "fit" | "outreach";
            id: string;
            label: string;
          } | null;
        };
        const draftData = (await draftRes.json().catch(() => ({}))) as {
          active?: {
            id: string;
            status: string;
            totalBrands?: number;
            completed?: number;
            failed?: number;
            currentBrandName?: string | null;
          } | null;
          wizardBusy?: {
            kind: "fit" | "outreach";
            id: string;
            label: string;
          } | null;
        };
        if (cancelled) return;

        const draft = draftData.active;
        const fit = fitData.active;
        const busy =
          fitData.wizardBusy || draftData.wizardBusy || null;
        setCastingWizardBusy(busy);
        // ignore jobs déjà stoppés (cancelRequested) même si status zombie
        if (
          draft &&
          ["pending", "running"].includes(String(draft.status || "")) &&
          !(draft as { cancelRequested?: boolean }).cancelRequested
        ) {
          castingProgressHadJobRef.current = true;
          setCastingServerProgress({
            kind: "draft",
            id: draft.id,
            done:
              Number(draft.completed || 0) + Number(draft.failed || 0),
            total: Number(draft.totalBrands || 0),
            failed: Number(draft.failed || 0),
            current: String(draft.currentBrandName || "").trim(),
          });
          return;
        }
        if (
          fit &&
          ["pending", "running"].includes(String(fit.status || "")) &&
          !(fit as { cancelRequested?: boolean }).cancelRequested
        ) {
          castingProgressHadJobRef.current = true;
          setCastingServerProgress({
            kind: "fit",
            id: fit.id,
            done: Number(fit.completed || 0) + Number(fit.failed || 0),
            total: Number(fit.totalBrands || 0),
            failed: Number(fit.failed || 0),
            current: String(fit.currentBrandName || "").trim(),
          });
          return;
        }

        if (castingProgressHadJobRef.current) {
          castingProgressHadJobRef.current = false;
          void loadTargets();
        }
        setCastingServerProgress(null);
      } catch {
        /* ignore poll errors */
      }
    };

    void poll();
    const id = window.setInterval(() => void poll(), 4000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [activeTab, castingJobMarket, loadTargets]);

  /** Évite de spammer /flush-scheduled à chaque re-render de la liste. */
  const flushInFlightRef = useRef(false);
  const lastFlushAtRef = useRef(0);

  /**
   * Filet anti-cron : dès qu'un mail programmé est en retard, on flush via
   * l'API session (pas besoin d'attendre Vercel). Sans ça, un badge
   * « Programmé 16:47 » peut rester bloqué si le cron rate son passage.
   */
  const flushOverdueScheduled = useCallback(async () => {
    const overdue = targets.some(
      (t) =>
        t.scheduledSendAt &&
        new Date(t.scheduledSendAt).getTime() <= Date.now()
    );
    if (!overdue) return;
    if (flushInFlightRef.current) return;
    if (Date.now() - lastFlushAtRef.current < 45_000) return;
    flushInFlightRef.current = true;
    lastFlushAtRef.current = Date.now();
    try {
      const pipelines = new Set<"FR" | "BENELUX">();
      for (const t of targets) {
        if (
          t.scheduledSendAt &&
          new Date(t.scheduledSendAt).getTime() <= Date.now()
        ) {
          pipelines.add(t.pipeline || "FR");
        }
      }
      const results = await Promise.all(
        [...pipelines].map(async (pipe) => {
          const res = await fetch(
            `${pipe === "BENELUX" ? "/api/benelux-outreach" : "/api/outreach"}/flush-scheduled`,
            { method: "POST" }
          );
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(
              typeof data.error === "string" ? data.error : "Flush impossible"
            );
          }
          return data as { sent?: number; failed?: number };
        })
      );
      const sent = results.reduce((n, r) => n + (r.sent || 0), 0);
      const failed = results.reduce((n, r) => n + (r.failed || 0), 0);
      if (sent > 0) {
        flash(
          "success",
          `${sent} mail${sent > 1 ? "s" : ""} programmé${sent > 1 ? "s" : ""} envoyé${sent > 1 ? "s" : ""} maintenant.`
        );
        await loadTargets();
      } else if (failed > 0) {
        flash(
          "error",
          `${failed} envoi${failed > 1 ? "s" : ""} programmé${failed > 1 ? "s" : ""} en échec — vois les notifs.`
        );
        await loadTargets();
      }
    } catch (e) {
      console.warn("[outreach] flush-scheduled:", e);
    } finally {
      flushInFlightRef.current = false;
    }
  }, [targets, flash, loadTargets]);

  useEffect(() => {
    void flushOverdueScheduled();
  }, [flushOverdueScheduled]);

  const counts = useMemo(() => {
    const c: Record<TargetStatus, number> = {
      TO_CONTACT: 0,
      WAITING: 0,
      TO_RECONTACT: 0,
      STOPPED: 0,
    };
    for (const t of targets) {
      const both = Boolean(t.alsoInSiblingMarket);
      if (marketView === "BOTH" ? !both : both) continue;
      const parked =
        holdIsActive(t) &&
        (t.status === "TO_CONTACT" || t.status === "TO_RECONTACT");
      c[parked ? "WAITING" : t.status] += 1;
    }
    return c;
  }, [targets, marketView]);

  const marketViewCounts = useMemo(() => {
    const toContact = targets.filter(
      (t) => t.status === "TO_CONTACT" && !holdIsActive(t)
    );
    if (marketView === "BOTH") {
      const emails = new Set(
        toContact.map((t) => (t.email || "").trim().toLowerCase()).filter(Boolean)
      );
      return { FR: null, BENELUX: null, BOTH: emails.size };
    }
    const both = toContact.filter((t) => t.alsoInSiblingMarket).length;
    const unique = toContact.length - both;
    return {
      FR: marketView === "FR" ? unique : null,
      BENELUX: marketView === "BENELUX" ? unique : null,
      BOTH: both,
    } as Record<MarketView, number | null>;
  }, [targets, marketView]);

  const visibleTargets = useMemo(() => {
    const byStatus = targets.filter((t) => {
      const parked =
        holdIsActive(t) &&
        (t.status === "TO_CONTACT" || t.status === "TO_RECONTACT");
      if (activeTab === "WAITING") return t.status === "WAITING" || parked;
      if (parked) return false;
      return t.status === activeTab;
    });
    // Tri Unique FR / Unique BE / FR+BE selon la présence dans le pipeline frère.
    const filtered = byStatus.filter((t) => {
      const both = Boolean(t.alsoInSiblingMarket);
      if (marketView === "BOTH") return both;
      return !both;
    });
    // Garde-fou anti-doublon : une même personne (email) ne doit jamais
    // apparaître deux fois (surtout en FR+BE). Si un état transitoire contient
    // deux versions, on garde celle qui couvre le plus de marques.
    const byEmail = new Map<string, (typeof filtered)[number]>();
    const order: string[] = [];
    for (const t of filtered) {
      const key = (t.email || t.id).toLowerCase();
      const prev = byEmail.get(key);
      if (!prev) {
        byEmail.set(key, t);
        order.push(key);
      } else if ((t.coveredBrands?.length || 0) > (prev.coveredBrands?.length || 0)) {
        byEmail.set(key, t);
      }
    }
    return order.map((k) => byEmail.get(k)!);
  }, [targets, activeTab, marketView]);

  /**
   * Regroupement par marque : un seul mail rédigé pour tous les contacts
   * d'une même boîte, envoyé individuellement à chacun. Dans « À contacter »,
   * on affiche aussi les contacts de carto importés sans email (il suffit
   * de noter le mail pour les faire entrer dans le cycle).
   */
  const visibleGroups = useMemo(() => {
    // Clé de regroupement = marque + ensemble EXACT des sous-marques couvertes.
    // Deux contacts d'une même maison mère (ex. Unilever) qui ne couvrent pas
    // exactement les mêmes marques filles sont ainsi séparés en cartes/mails
    // distincts (un mail commun n'aurait pas de sens s'ils ne partagent pas
    // toutes les marques). Les contacts sans sous-marque restent groupés
    // normalement par marque.
    const brandSetKey = (brands: string[] | undefined) =>
      brands && brands.length > 0
        ? [...brands].map((b) => b.trim().toLowerCase()).sort().join("|")
        : "";
    const map = new Map<
      string,
      {
        groupKey: string;
        marqueId: string;
        company: string;
        targets: Target[];
        pending: PendingContact[];
      }
    >();
    for (const t of visibleTargets) {
      // FR+BE : une carte par marque (pas une par pipeline) — les IDs FR/BE
      // diffèrent, on regroupe par nom d'entreprise.
      const key =
        marketView === "BOTH"
          ? `BOTH::${(t.company || "").trim().toLowerCase()}::${brandSetKey(t.coveredBrands)}`
          : `${t.pipeline || "FR"}::${t.marqueId}::${brandSetKey(t.coveredBrands)}`;
      const group = map.get(key);
      if (group) group.targets.push(t);
      else
        map.set(key, {
          groupKey: key,
          marqueId: t.marqueId,
          company: t.company,
          targets: [t],
          pending: [],
        });
    }
    if (activeTab === "TO_CONTACT" && marketView !== "BOTH") {
      const heldMarqueIds = new Set(
        targets.filter((t) => holdIsActive(t)).map((t) => t.marqueId)
      );
      for (const c of pendingContacts) {
        if (heldMarqueIds.has(c.marqueId)) continue;
        const key = `${c.marqueId}::${brandSetKey(c.coveredBrands)}`;
        const group = map.get(key);
        if (group) group.pending.push(c);
        else
          map.set(key, {
            groupKey: key,
            marqueId: c.marqueId,
            company: c.company,
            targets: [],
            pending: [c],
          });
      }
    }

    let groups = Array.from(map.values());

    // Brouillon Contabo = contacts éligibles au moment T seulement. Si une
    // partie du groupe a le mail prêt et l’autre non, on scinde : carte
    // « Prêt » = contacts avec brouillon ; carte à part = le reste (wizard).
    // Sinon on affiche 9 contacts alors que seuls 2 ont été rédigés.
    {
      const split: typeof groups = [];
      for (const g of groups) {
        if (g.targets.length < 2) {
          split.push(g);
          continue;
        }
        const ready = g.targets.filter(targetHasReadyDraft);
        const rest = g.targets.filter((t) => !targetHasReadyDraft(t));
        if (ready.length === 0 || rest.length === 0) {
          split.push(g);
          continue;
        }
        split.push({
          groupKey: `${g.groupKey}::ready`,
          marqueId: g.marqueId,
          company: g.company,
          targets: ready,
          pending: [],
        });
        split.push({
          groupKey: `${g.groupKey}::todo`,
          marqueId: g.marqueId,
          company: g.company,
          targets: rest,
          pending: g.pending,
        });
      }
      groups = split;
    }

    // Recherche : marque, nom du contact ou email.
    const q = searchTerm.trim().toLowerCase();
    if (q) {
      groups = groups.filter((g) => {
        if (g.company.toLowerCase().includes(q)) return true;
        if (
          g.targets.some(
            (t) =>
              `${t.firstname} ${t.lastname || ""}`.toLowerCase().includes(q) ||
              t.email.toLowerCase().includes(q)
          )
        )
          return true;
        return g.pending.some(
          (c) =>
            `${c.prenom || ""} ${c.nom || ""}`.toLowerCase().includes(q) ||
            (c.email || "").toLowerCase().includes(q)
        );
      });
    }

    // Métriques d'engagement agrégées par marque (sur le dernier mail de chaque contact).
    const metrics = (g: { targets: Target[] }) => {
      let opens = 0;
      let clicks = 0;
      let lastOpen = 0;
      for (const t of g.targets) {
        const latest = t.touches[0];
        if (!latest) continue;
        opens += latest.openCount || 0;
        clicks += latest.clickCount || 0;
        if (latest.lastOpenAt) {
          const ts = new Date(latest.lastOpenAt).getTime();
          if (ts > lastOpen) lastOpen = ts;
        }
      }
      return { opens, clicks, lastOpen };
    };

    if (sortBy === "notOpened") {
      groups = groups.filter((g) => metrics(g).opens === 0 && g.targets.length > 0);
    } else if (sortBy === "opens") {
      groups.sort((a, b) => metrics(b).opens - metrics(a).opens);
    } else if (sortBy === "clicks") {
      groups.sort((a, b) => metrics(b).clicks - metrics(a).clicks);
    } else if (sortBy === "lastOpen") {
      groups.sort((a, b) => metrics(b).lastOpen - metrics(a).lastOpen);
    }

    return groups;
  }, [visibleTargets, pendingContacts, activeTab, searchTerm, sortBy, marketView, targets]);

  /** Marques de la file active (À contacter / À recontacter) pour le batch analyse. */
  const batchBrandGroups = useMemo(() => {
    if (activeTab !== "TO_CONTACT" && activeTab !== "TO_RECONTACT") return [];
    return visibleGroups
      .filter((g) => g.targets.length > 0)
      .map((g) => {
        const covered = Array.from(
          new Set(
            g.targets.flatMap((t) => t.coveredBrands || []).map((b) => b.trim()).filter(Boolean)
          )
        );
        const emails = Array.from(
          new Set(
            g.targets
              .map((t) => (t.email || "").trim().toLowerCase())
              .filter((e) => e.includes("@"))
          )
        );
        const t0 = g.targets[0];
        return {
          groupKey: g.groupKey,
          company: g.company,
          coveredBrands: covered,
          emails,
          pipeline: (t0?.pipeline === "BENELUX" ? "BENELUX" : "FR") as Market,
          alsoInSiblingMarket: Boolean(t0?.alsoInSiblingMarket),
        };
      });
  }, [visibleGroups, activeTab]);

  /** Une carte file → payload wizard casting. */
  const groupToCastingBrand = useCallback(
    (g: {
      groupKey: string;
      company: string;
      targets: Target[];
    }): OutreachCastingBrand => {
      const covered = Array.from(
        new Set(
          g.targets
            .flatMap((t) => t.coveredBrands || [])
            .map((b) => b.trim())
            .filter(Boolean)
        )
      );
      const emails = Array.from(
        new Set(
          g.targets
            .map((t) => (t.email || "").trim().toLowerCase())
            .filter((e) => e.includes("@"))
        )
      );
      const t0 = g.targets[0];
      return {
        groupKey: g.groupKey,
        company: g.company,
        coveredBrands: covered,
        emails,
        pipeline: (t0?.pipeline === "BENELUX" ? "BENELUX" : "FR") as Market,
        alsoInSiblingMarket: Boolean(t0?.alsoInSiblingMarket),
        targets: g.targets.map((t) => ({
          id: t.id,
          firstname: t.firstname,
          lastname: t.lastname || "",
          email: t.email,
          language: t.language,
          pipeline: t.pipeline,
          siblingTargetId: t.siblingTargetId,
          siblingPipeline: t.siblingPipeline,
          draftSubject: t.draftSubject,
          draftBodyHtml: t.draftBodyHtml,
          fromEmail: t.fromEmail,
          status: t.status,
          castingResearchSnapshot: t.castingResearchSnapshot
            ? {
                chatVps: t.castingResearchSnapshot.chatVps || null,
                leynaExchange:
                  t.castingResearchSnapshot.leynaExchange || null,
                savedAt: t.castingResearchSnapshot.savedAt,
              }
            : null,
        })),
      };
    },
    []
  );

  /** Marques enrichies pour le wizard casting (talents → rédaction → contrôle). */
  const castingBrands = useMemo((): OutreachCastingBrand[] => {
    if (activeTab !== "TO_CONTACT" && activeTab !== "TO_RECONTACT") return [];
    return visibleGroups
      .filter((g) => g.targets.length > 0)
      // Mail déjà prêt → hors wizard complet (file « Prêt » + bouton Ouvrir).
      .filter((g) => !g.targets.some(targetHasReadyDraft))
      .map((g) => groupToCastingBrand(g));
  }, [visibleGroups, activeTab, groupToCastingBrand]);

  /** Lot complet, ou 1 marque si ouvert via « Rédiger le mail » / « Ouvrir ». */
  const wizardBrands = useMemo((): OutreachCastingBrand[] => {
    if (!wizardFocusGroupKey) return castingBrands;
    const fromList = castingBrands.filter(
      (b) => b.groupKey === wizardFocusGroupKey
    );
    if (fromList.length > 0) return fromList;
    // Focus explicite (« Ouvrir » / prêt à contrôler) : réinjecter même si
    // le mail est déjà rédigé — sinon Leyna + brouillon disparaissent de l’UI.
    const group = visibleGroups.find((g) => g.groupKey === wizardFocusGroupKey);
    if (!group || group.targets.length === 0) return [];
    return [groupToCastingBrand(group)];
  }, [
    castingBrands,
    wizardFocusGroupKey,
    visibleGroups,
    groupToCastingBrand,
  ]);

  const wizardFocusTitle = useMemo(() => {
    if (!wizardFocusGroupKey) return undefined;
    const company =
      wizardBrands[0]?.company ||
      visibleGroups.find((g) => g.groupKey === wizardFocusGroupKey)?.company;
    return company ? `Wizard casting · ${company}` : "Wizard casting · 1 marque";
  }, [wizardFocusGroupKey, wizardBrands, visibleGroups]);

  /**
   * Marché stable pour la barre batch (ne suit PAS le composer — sinon ouvrir
   * un contact BE en vue FR+BE basculait le décompte sur le cache BENELUX vide).
   */
  const batchCacheMarket: Market =
    marketView === "BENELUX" ? "BENELUX" : "FR";

  /**
   * Clés de lookup cache = chaque sous-marque séparément (jamais un join).
   * Si une seule marque → c’est la pitch ; si plusieurs → le composer force le choix
   * et ne préremplit pas un cache joint.
   */
  const composerCoveredBrands = useMemo(() => {
    if (!composerGroup) return [] as string[];
    return Array.from(
      new Set(
        composerGroup.targets
          .flatMap((t) => t.coveredBrands || [])
          .map((b) => b.trim())
          .filter(Boolean)
      )
    );
  }, [composerGroup]);

  const composerResearchBrandName = useMemo(() => {
    if (!composerGroup) return "";
    if (composerCoveredBrands.length === 1) return composerCoveredBrands[0]!;
    if (composerCoveredBrands.length > 1) return "";
    return composerGroup.company;
  }, [composerGroup, composerCoveredBrands]);

  /** Marchés cache pour le groupe ouvert (FR+BE → FR∪BE). */
  const composerCacheMarkets = useMemo((): Array<"FR" | "BENELUX"> => {
    if (!composerGroup?.targets[0]) {
      return marketView === "BOTH"
        ? ["FR", "BENELUX"]
        : [batchCacheMarket];
    }
    const t0 = composerGroup.targets[0];
    return outreachCacheMarketsForContact({
      pipeline: t0.pipeline === "BENELUX" ? "BENELUX" : "FR",
      alsoInSiblingMarket:
        Boolean(t0.alsoInSiblingMarket) || marketView === "BOTH",
    });
  }, [composerGroup, marketView, batchCacheMarket]);

  // Snapshot serveur → cache navigateur (Marque OK / Leyna OK à la réouverture).
  useEffect(() => {
    if (!composerGroup) return;
    const snap = composerGroup.targets.find(
      (t) => t.castingResearchSnapshot
    )?.castingResearchSnapshot;
    if (!snap) return;
    const brandKey =
      snap.brandName ||
      composerResearchBrandName ||
      composerGroup.company ||
      "";
    if (!brandKey) return;
    if (snap.brandResearch) {
      cacheOutreachBrandResearchMarkets(
        composerCacheMarkets,
        brandKey,
        snap.brandResearch
      );
    }
    if (Array.isArray(snap.talentResearch) && snap.talentResearch.length) {
      cacheOutreachTalentResearchMarkets(
        composerCacheMarkets,
        brandKey,
        snap.talentResearch
      );
    }
    if (snap.leynaExchange) {
      cacheOutreachLeynaExchangeMarkets(
        composerCacheMarkets,
        brandKey,
        snap.leynaExchange
      );
    }
  }, [
    composerGroup,
    composerResearchBrandName,
    composerCacheMarkets,
  ]);

  const toggleExpand = useCallback(
    async (target: Target) => {
      if (expandedId === target.id) {
        setExpandedId(null);
        setExpandedTouches([]);
        return;
      }
      setExpandedId(target.id);
      setExpandedTouches([]);
      setExpandedLoading(true);
      try {
        const res = await fetch(outreachApiForPipeline(target.pipeline, `/targets/${target.id}`));
        const data = await res.json();
        if (res.ok) setExpandedTouches(data.target?.touches || []);
      } finally {
        setExpandedLoading(false);
      }
    },
    [expandedId]
  );

  const handleStopResume = useCallback(
    async (target: Target, action: "stop" | "resume") => {
      const confirmMsg =
        action === "stop"
          ? `Sortir ${target.firstname} (${target.company}) du cycle de recontact ?`
          : `Remettre ${target.firstname} (${target.company}) dans le cycle ?`;
      if (!window.confirm(confirmMsg)) return;
      setActionBusy(target.id);
      try {
        const res = await fetch(
          outreachApiForPipeline(target.pipeline, `/targets/${target.id}`),
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action }),
          }
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Erreur");
        flash("success", action === "stop" ? "Client sorti du cycle." : "Client remis dans le cycle.");
        await loadTargets();
      } catch (e) {
        flash("error", e instanceof Error ? e.message : "Erreur");
      } finally {
        setActionBusy(null);
      }
    },
    [flash, loadTargets]
  );

  /** Envoie immédiatement un mail déjà programmé (sans attendre le cron). */
  const handleSendScheduledNow = useCallback(
    async (target: Target) => {
      if (
        !window.confirm(
          `Envoyer maintenant le mail programmé à ${target.firstname} (${target.email}) ?`
        )
      ) {
        return;
      }
      setActionBusy(target.id);
      try {
        const res = await fetch(
          outreachApiForPipeline(target.pipeline, `/targets/${target.id}`),
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "send-scheduled-now" }),
          }
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Erreur");
        flash("success", `Mail envoyé à ${target.email}.`);
        await loadTargets();
      } catch (e) {
        flash("error", e instanceof Error ? e.message : "Erreur");
      } finally {
        setActionBusy(null);
      }
    },
    [flash, loadTargets]
  );

  /** Bascule un contact Outreach Clients FR → pipeline BENELUX. */
  const handleConvertToBenelux = useCallback(
    async (target: Target) => {
      if (
        !window.confirm(
          `Passer ${target.firstname} (${target.company}) en Outreach BENELUX ?\n\n` +
            `Il sortira d'Outreach Clients FR (statut conservé) et sera suivi côté 🇧🇪 BENELUX.`
        )
      ) {
        return;
      }
      setActionBusy(target.id);
      try {
        const res = await fetch(
          `/api/outreach/targets/${target.id}/convert-to-benelux`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ companyName: target.company }),
          }
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Erreur lors de la bascule");
        flash("success", data.message || "Contact basculé en BENELUX.");
        await loadTargets();
      } catch (e) {
        flash("error", e instanceof Error ? e.message : "Erreur");
      } finally {
        setActionBusy(null);
      }
    },
    [flash, loadTargets]
  );

  const handleDelete = useCallback(
    async (target: Target) => {
      if (!window.confirm(`Supprimer définitivement ${target.firstname} (${target.company}) et son historique ?`))
        return;
      setActionBusy(target.id);
      try {
        const res = await fetch(
          outreachApiForPipeline(target.pipeline, `/targets/${target.id}`),
          { method: "DELETE" }
        );
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || "Erreur");
        }
        flash("success", "Client supprimé.");
        await loadTargets();
      } catch (e) {
        flash("error", e instanceof Error ? e.message : "Erreur");
      } finally {
        setActionBusy(null);
      }
    },
    [flash, loadTargets]
  );

  /**
   * Assigne la fiche marque à Leyna / Joey : maj CRM + fromEmail sur tous
   * les contacts du cycle (mails partent de leur boîte).
   */
  const handleAssignPortfolio = useCallback(
    async (
      group: { marqueId: string; company: string; targets: Target[] },
      assignedToId: string | null
    ) => {
      const assignMarqueId =
        group.targets
          .map((t) => t.assignMarqueId || (t.pipeline === "BENELUX" ? null : t.marqueId))
          .find((id) => Boolean(id)) ||
        (group.targets[0]?.pipeline === "BENELUX" ? null : group.marqueId);
      if (!assignMarqueId) {
        flash(
          "error",
          "Pas de fiche France liée — ouvre la fiche Benelux et lie une marque FR pour attribuer."
        );
        return;
      }
      const siblingBeId =
        group.targets.find((t) => t.pipeline === "BENELUX")?.marqueId ||
        group.targets.find((t) => t.siblingPipeline === "BENELUX")
          ?.siblingMarqueId ||
        null;
      setActionBusy(group.marqueId);
      try {
        const res = await fetch(`/api/marques/${assignMarqueId}/assign`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            assignedToId,
            marqueIdBe: siblingBeId || undefined,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || "Attribution impossible");
        }
        const owner = (data.assignedTo || null) as PortfolioOwner | null;
        const fromEmail =
          String(data.fromEmail || "").trim().toLowerCase() || null;
        const ownerId = owner?.id || assignedToId;
        setTargets((prev) =>
          prev.map((t) => {
            const sameMarque =
              t.marqueId === group.marqueId ||
              t.assignMarqueId === assignMarqueId ||
              t.siblingMarqueId === group.marqueId ||
              t.siblingMarqueId === assignMarqueId;
            if (!sameMarque) return t;
            return {
              ...t,
              fromEmail,
              assignedToId: ownerId,
              assignedTo: owner,
              assignMarqueId: assignMarqueId,
            };
          })
        );
        const label = owner
          ? [owner.prenom, owner.nom].filter(Boolean).join(" ").trim() ||
            owner.email ||
            "Attribué"
          : "Leyna (défaut)";
        flash(
          "success",
          `${group.company} → ${label}${fromEmail ? ` · ${fromEmail}` : ""}`
        );
      } catch (e) {
        flash("error", e instanceof Error ? e.message : "Erreur");
      } finally {
        setActionBusy(null);
      }
    },
    [flash]
  );

  /**
   * Retire toute la marque du cycle Outreach (ajout par erreur) : sort ses
   * contacts du cycle et les retire de la liste « en attente ». Les contacts
   * NE SONT PAS supprimés : ils restent dans le CRM (fiche marque). Admin uniquement.
   */
  const handleDeleteMarque = useCallback(
    async (group: { marqueId: string; company: string; targets: Target[]; pending: PendingContact[] }) => {
      const inCycle = group.targets.length;
      const waiting = group.pending.length;
      const detail = [
        inCycle > 0 ? `${inCycle} contact${inCycle > 1 ? "s" : ""} du cycle` : null,
        waiting > 0 ? `${waiting} contact${waiting > 1 ? "s" : ""} en attente` : null,
      ]
        .filter(Boolean)
        .join(" et ");
      if (
        !window.confirm(
          `Retirer ${group.company} de l'outreach ?\n\n${detail || "Aucun contact"} ` +
            `seront sortis du cycle (historique effacé). Les contacts NE SONT PAS supprimés : ` +
            `ils restent dans le CRM sur la fiche marque.`
        )
      )
        return;
      setActionBusy(group.marqueId);
      try {
        const primary = group.targets[0];
        const pipeline = primary?.pipeline;
        const res = await fetch(
          outreachApiForPipeline(pipeline, `/marques/${group.marqueId}`),
          { method: "DELETE" }
        );
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || "Erreur");
        }
        // FR+BE : retirer aussi le côté frère (autre marqueId / pipeline).
        const siblingMarqueIds = [
          ...new Set(
            group.targets
              .map((t) => t.siblingMarqueId)
              .filter((id): id is string => Boolean(id) && id !== group.marqueId)
          ),
        ];
        await Promise.all(
          siblingMarqueIds.map(async (marqueId) => {
            const siblingPipe =
              group.targets.find((t) => t.siblingMarqueId === marqueId)
                ?.siblingPipeline ||
              (pipeline === "FR" ? "BENELUX" : "FR");
            await fetch(
              outreachApiForPipeline(siblingPipe, `/marques/${marqueId}`),
              { method: "DELETE" }
            );
          })
        );
        flash("success", `${group.company} retirée de l'outreach.`);
        await Promise.all([loadTargets(), loadPendingContacts()]);
      } catch (e) {
        flash("error", e instanceof Error ? e.message : "Erreur");
      } finally {
        setActionBusy(null);
      }
    },
    [flash, loadTargets, loadPendingContacts]
  );

  const handleHoldMarque = useCallback(
    async (
      group: { groupKey: string; company: string; targets: Target[] },
      until: string | null,
      note?: string
    ) => {
      if (group.targets.length === 0) return;
      if (until) {
        const label = new Date(`${until}T12:00:00`).toLocaleDateString("fr-FR", {
          day: "numeric",
          month: "long",
          year: "numeric",
        });
        const ok = window.confirm(
          `${group.company} n'a pas de casting à traiter avant le ${label} ?\n\n` +
            `La marque sort de « À contacter » jusqu'à cette date, puis y revient avec la note.`
        );
        if (!ok) return;
      }
      setActionBusy(group.groupKey);
      try {
        const res = await fetch("/api/outreach/hold", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            targets: group.targets.map((t) => ({
              id: t.id,
              pipeline: t.pipeline || "FR",
            })),
            until,
            note: note || null,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Mise en attente impossible.");
        setHoldEditor(null);
        if (until) {
          flash(
            "success",
            `${group.company} en attente jusqu'au ${data.untilLabel || until}.`
          );
          setActiveTab("WAITING");
        } else {
          flash("success", `${group.company} est de retour dans À contacter.`);
          setActiveTab("TO_CONTACT");
        }
        await loadTargets();
      } catch (e) {
        flash("error", e instanceof Error ? e.message : "Erreur");
      } finally {
        setActionBusy(null);
      }
    },
    [flash, loadTargets]
  );

  /**
   * Contenu passé au composer (même composant que le pipeline talent).
   * Tous les contacts de la marque : un seul mail rédigé, envoyé
   * individuellement à chacun (variables personnalisées par contact).
   */
  const composerContact = useMemo(() => {
    if (!composerGroup) return null;
    // Fusionne les brouillons live (targets) — évite l’ouverture vide juste après save.
    const liveTargets = composerGroup.targets.map((t) => {
      const live = targets.find((x) => x.id === t.id);
      if (!live) return t;
      return {
        ...t,
        draftSubject: live.draftSubject ?? t.draftSubject,
        draftBodyHtml: live.draftBodyHtml ?? t.draftBodyHtml,
      };
    });
    const withDraft = liveTargets.find((t) => t.draftSubject || t.draftBodyHtml);
    return {
      company: composerGroup.company,
      contacts: liveTargets.map((t) => ({
        id: t.id,
        firstname: t.firstname,
        lastname: t.lastname || "",
        email: t.email,
        marques: t.coveredBrands || [],
      })),
      initialSubject: withDraft?.draftSubject || "",
      initialBodyHtml: withDraft?.draftBodyHtml || "",
      missionBrief: null,
    };
  }, [composerGroup, targets]);

  /** Brouillon partagé : enregistré sur chaque contact du groupe (+ miroir FR+BE). */
  const saveDraft = useCallback(
    async (targetsInGroup: Target[], subject: string, bodyHtml: string) => {
      const rows: { id: string; pipeline: Market | undefined }[] = [];
      for (const t of targetsInGroup) {
        rows.push({ id: t.id, pipeline: t.pipeline });
        if (t.siblingTargetId) {
          rows.push({
            id: t.siblingTargetId,
            pipeline: t.siblingPipeline,
          });
        }
      }
      await Promise.all(
        rows.map(async (row) => {
          const res = await fetch(
            outreachApiForPipeline(row.pipeline, `/targets/${row.id}`),
            {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "draft", subject, bodyHtml }),
            }
          );
          if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            throw new Error(data.error || "Impossible d'enregistrer le brouillon.");
          }
        })
      );
    },
    []
  );

  /**
   * Après un envoi FR+BE réussi : avance le pipeline frère sans renvoyer de mail
   * (le contact a déjà reçu l'offre talents des deux marchés).
   */
  const advanceFrBeSiblings = useCallback(async (targetsInGroup: Target[]) => {
    const byPipe = new Map<Market, string[]>();
    for (const t of targetsInGroup) {
      if (!t.siblingTargetId || !t.siblingPipeline) continue;
      const list = byPipe.get(t.siblingPipeline) || [];
      list.push(t.siblingTargetId);
      byPipe.set(t.siblingPipeline, list);
    }
    await Promise.all(
      [...byPipe.entries()].map(async ([pipe, targetIds]) => {
        // Lots de 25 max (plafond reschedule-bulk).
        for (let i = 0; i < targetIds.length; i += 25) {
          const chunk = targetIds.slice(i, i + 25);
          await fetch(outreachApiForPipeline(pipe, "/reschedule-bulk"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ targetIds: chunk }),
          });
        }
      })
    );
  }, []);

  /** Envoi / prog. d’un brouillon pour un groupe (wizard ou CastingComposer). */
  const sendGroupDraft = useCallback(
    async (
      group: { company: string; targets: Target[] },
      draft: {
        subject: string;
        bodyHtml: string;
        language?: "fr" | "en";
        scheduledAt?: string | null;
      }
    ) => {
      const ids = group.targets.map((t) => t.id);
      const sourceLanguage: "fr" | "en" =
        draft.language === "en" ? "en" : "fr";
      const scheduledAt = draft.scheduledAt || null;
      const sendMode: "now" | "at" = scheduledAt ? "at" : "now";
      const toTranslateCount = group.targets.filter(
        (t) => (t.language === "en" ? "en" : "fr") !== sourceLanguage
      ).length;

      const recipients = group.targets.map((t) => t.email).join(", ");
      const otherLangLabel = sourceLanguage === "fr" ? "anglais" : "français";
      const translateNote =
        toTranslateCount > 0
          ? `\n\n🌐 ${toTranslateCount} contact${
              toTranslateCount > 1 ? "s" : ""
            } recevr${toTranslateCount > 1 ? "ont" : "a"} la version traduite automatiquement en ${otherLangLabel}.`
          : "";
      const scheduleLabelFr =
        sendMode === "at" && scheduledAt
          ? (() => {
              const [d, hm] = scheduledAt.split("T");
              const [, mo, day] = (d || "").split("-");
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
              const moLabel = months[Number(mo) - 1] || mo;
              return `${Number(day)} ${moLabel} à ${hm}`;
            })()
          : null;
      const staggerNote =
        group.targets.length > 1 && sendMode !== "at"
          ? `\n\n⏱ Étalement anti-spam : ~1 mail / 3 min, max 19h (reprise 7h30 le lendemain si besoin).`
          : "";
      const scheduleNote = scheduleLabelFr
        ? `\n\n🕒 Programmé pour le ${scheduleLabelFr} (heure française).`
        : staggerNote;
      const verb = sendMode === "at" ? "Programmer" : "Envoyer";
      const confirmed = window.confirm(
        group.targets.length > 1
          ? `${verb} ce mail aux ${group.targets.length} contacts de ${group.company} ?\n\n${recipients}\n\nChacun reçoit son propre mail personnalisé (thread et relances séparés).${translateNote}${scheduleNote}\n\nAnnuler = garder en brouillon.`
          : `${verb} ce mail à ${recipients} depuis la boîte de Leyna ?${translateNote}${scheduleNote}\n\nAnnuler = garder en brouillon.`
      );
      await saveDraft(group.targets, draft.subject || "", draft.bodyHtml || "");
      if (!confirmed) {
        flash("success", "Brouillon enregistré (mail non envoyé).");
        await loadTargets();
        return;
      }

      const subjectToSend = draft.subject || "";
      const bodyToSend = draft.bodyHtml || "";
      const showProgress = group.targets.length > 1 || toTranslateCount > 0;
      if (showProgress) {
        setSendProgress({
          done: 0,
          total: ids.length,
          label: "Préparation de l'envoi…",
        });
      }

      const sendPipeline = group.targets[0]?.pipeline;
      let data: BulkSendResult;
      try {
        data = await sendBulkStreaming(
          {
            targetIds: ids,
            subject: subjectToSend,
            bodyHtml: bodyToSend,
            sourceLanguage,
            mode: sendMode,
            pipeline: sendPipeline,
            ...(sendMode === "at" && scheduledAt ? { scheduledAt } : {}),
          },
          (p) => {
            if (showProgress) setSendProgress(p);
          }
        );
      } finally {
        setSendProgress(null);
      }

      const failed: { email: string; error: string }[] = data.failed || [];
      const needsConfirmation: {
        targetId: string;
        email: string;
        message: string;
        suggestedNextRecontactAt?: string;
      }[] = data.needsConfirmation || [];

      if ((data.scheduled ?? 0) > 0 || data.sent > 0) {
        const okEmails = new Set(
          group.targets
            .filter(
              (t) =>
                !failed.some(
                  (f) => f.email.toLowerCase() === t.email.toLowerCase()
                ) && !needsConfirmation.some((c) => c.targetId === t.id)
            )
            .map((t) => t.email.toLowerCase())
        );
        await advanceFrBeSiblings(
          group.targets.filter((t) => okEmails.has(t.email.toLowerCase()))
        );
      }

      if ((data.scheduled ?? 0) > 0) {
        const n = data.scheduled ?? 0;
        const translatedNote =
          data.translated > 0
            ? ` · ${data.translated} traduit${data.translated > 1 ? "s" : ""} auto`
            : "";
        const whenLabel = scheduleLabelFr
          ? `pour le ${scheduleLabelFr} (heure FR)`
          : data.firstScheduledAt
            ? `à partir de ${new Date(data.firstScheduledAt).toLocaleString(
                "fr-FR",
                {
                  timeZone: "Europe/Paris",
                  dateStyle: "short",
                  timeStyle: "short",
                }
              )}`
            : "(étalement anti-spam)";
        flash(
          "success",
          `${n} mail${n > 1 ? "s" : ""} programmé${n > 1 ? "s" : ""} ${whenLabel}${translatedNote}${
            failed.length > 0
              ? ` · ${failed.length} échec${failed.length > 1 ? "s" : ""}`
              : ""
          }.`
        );
      } else if (data.sent > 0) {
        const translatedNote =
          data.translated > 0
            ? ` · ${data.translated} traduit${data.translated > 1 ? "s" : ""} auto`
            : "";
        flash(
          "success",
          `${data.sent} mail${data.sent > 1 ? "s" : ""} envoyé${
            data.sent > 1 ? "s" : ""
          } (${group.company}) — compteur 45 jours relancé${translatedNote}${
            failed.length > 0
              ? ` · ${failed.length} échec${failed.length > 1 ? "s" : ""}`
              : ""
          }.`
        );
      }
      if (data.translationFailed) {
        flash(
          "error",
          `⚠️ Traduction automatique en ${
            data.translationFailed === "en" ? "anglais" : "français"
          } indisponible : ces contacts ont reçu la version d'origine. Vérifie et renvoie si besoin.`
        );
      }
      if (failed.length > 0 && data.sent === 0) {
        flash(
          "error",
          failed.map((f) => `${f.email} : ${f.error}`).join(" | ")
        );
      }

      if (needsConfirmation.length > 0) {
        const fmtDate = (iso?: string) =>
          iso
            ? new Date(iso).toLocaleDateString("fr-FR", {
                day: "numeric",
                month: "long",
                year: "numeric",
              })
            : null;
        const lines = needsConfirmation
          .map((c) => {
            const next = fmtDate(c.suggestedNextRecontactAt);
            return next
              ? `• ${c.email} — ${c.message}\n  Mise en attente → recontact le ${next}.`
              : `• ${c.email} — ${c.message}`;
          })
          .join("\n");
        const sendAnyway = window.confirm(
          `${needsConfirmation.length} client${
            needsConfirmation.length > 1 ? "s ont" : " a"
          } déjà été contacté${needsConfirmation.length > 1 ? "s" : ""} récemment :\n\n${lines}\n\n` +
            `OK = Envoyer quand même maintenant\n` +
            `Annuler = Mettre en attente (recontact reprogrammé)`
        );

        const confirmIds = needsConfirmation.map((c) => c.targetId);
        if (sendAnyway) {
          const showForceProgress = confirmIds.length > 1;
          if (showForceProgress) {
            setSendProgress({
              done: 0,
              total: confirmIds.length,
              label: "Préparation de l'envoi…",
            });
          }
          let forceData: BulkSendResult;
          try {
            forceData = await sendBulkStreaming(
              {
                targetIds: confirmIds,
                subject: subjectToSend,
                bodyHtml: bodyToSend,
                sourceLanguage,
                force: true,
                pipeline: sendPipeline,
              },
              (p) => {
                if (showForceProgress) setSendProgress(p);
              }
            );
          } finally {
            setSendProgress(null);
          }
          const forceFailed: { email: string; error: string }[] =
            forceData.failed || [];
          if (forceData.sent > 0) {
            const forceOk = group.targets.filter(
              (t) =>
                confirmIds.includes(t.id) &&
                !forceFailed.some(
                  (f) => f.email.toLowerCase() === t.email.toLowerCase()
                )
            );
            await advanceFrBeSiblings(forceOk);
            flash(
              "success",
              `${forceData.sent} mail${forceData.sent > 1 ? "s" : ""} envoyé${
                forceData.sent > 1 ? "s" : ""
              } malgré un contact récent — compteur 45 jours relancé.`
            );
          }
          if (forceFailed.length > 0) {
            flash(
              "error",
              forceFailed.map((f) => `${f.email} : ${f.error}`).join(" | ")
            );
          }
        } else {
          const resWait = await fetch(
            outreachApiForPipeline(sendPipeline, "/reschedule-bulk"),
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ targetIds: confirmIds }),
            }
          );
          const waitData = await resWait.json();
          if (!resWait.ok) throw new Error(waitData.error || "Erreur");
          await advanceFrBeSiblings(
            group.targets.filter((t) => confirmIds.includes(t.id))
          );
          flash(
            "success",
            waitData.rescheduled === 1 && waitData.message
              ? waitData.message
              : `${waitData.rescheduled || 0} client(s) mis en attente (recontact reprogrammé).`
          );
        }
      }

      await loadTargets();
    },
    [saveDraft, flash, loadTargets, advanceFrBeSiblings]
  );

  const handleComposerSaved = useCallback(
    (
      status: "pret" | "en_cours" | "reset",
      draft?: {
        subject: string;
        bodyHtml: string;
        language?: "fr" | "en";
        scheduledAt?: string | null;
      }
    ) => {
      const group = composerGroup;
      if (!group) return;

      void (async () => {
        try {
          if (status === "reset") {
            await saveDraft(group.targets, "", "");
            flash("success", "Brouillon effacé.");
            await loadTargets();
            return;
          }

          if (status === "en_cours") {
            await saveDraft(
              group.targets,
              draft?.subject || "",
              draft?.bodyHtml || ""
            );
            await loadTargets();
            return;
          }

          await sendGroupDraft(group, {
            subject: draft?.subject || "",
            bodyHtml: draft?.bodyHtml || "",
            language: draft?.language,
            scheduledAt: draft?.scheduledAt,
          });
        } catch (e) {
          flash("error", e instanceof Error ? e.message : "Erreur");
        }
      })();
    },
    [composerGroup, saveDraft, flash, loadTargets, sendGroupDraft]
  );

  /**
   * Vérification rétroactive des bounces sur tous les mails déjà envoyés :
   * supprime les contacts dont l'adresse n'existe pas (mail revenu en erreur)
   * et corrige les fausses « réponses » (relance auto / postmaster).
   */
  const handleCheckBounces = useCallback(async () => {
    if (
      !window.confirm(
        "Vérifier tous les mails déjà envoyés ?\n\nLes contacts dont l'adresse n'existe pas (mail revenu en erreur) seront supprimés du cycle automatiquement."
      )
    )
      return;
    setCheckingBounces(true);
    try {
      const res = await fetch(outreachApi("/check-bounces"), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apply: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Vérification impossible.");
      const bounces: { name: string; company: string }[] = data.bounces || [];
      const falseReplies: unknown[] = data.falseReplies || [];
      if (bounces.length === 0 && falseReplies.length === 0) {
        flash("success", `${data.scanned} contact(s) vérifiés : aucune adresse invalide détectée.`);
      } else {
        const detail = bounces.map((b) => `${b.name} (${b.company})`).join(", ");
        flash(
          "success",
          `${data.scanned} contact(s) vérifiés — ${bounces.length} adresse(s) invalide(s) supprimée(s)${
            detail ? ` : ${detail}` : ""
          }${falseReplies.length > 0 ? ` — ${falseReplies.length} fausse(s) réponse(s) corrigée(s)` : ""}.`
        );
      }
      loadTargets();
    } catch (e: unknown) {
      flash("error", e instanceof Error ? e.message : "Erreur réseau.");
    } finally {
      setCheckingBounces(false);
    }
  }, [flash, loadTargets]);

  const handleRelanceNow = useCallback(
    async (target: Target, round: 1 | 2 = 1) => {
      const label =
        round === 1
          ? "relance 1 (J+3)"
          : "relance 2 (J+10 après la 1ʳᵉ)";
      if (
        !window.confirm(
          `Envoyer la ${label} maintenant dans le thread du dernier mail à ${target.email} ?\n\nCorps généré par IA (comme projets outreach). La relance auto correspondante ne repartira pas.`
        )
      )
        return;
      setActionBusy(target.id);
      try {
        const res = await fetch(
          outreachApiForPipeline(target.pipeline, `/targets/${target.id}/relance-now`),
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ round }),
          }
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Erreur");
        flash("success", `Relance ${round} envoyée.`);
        await loadTargets();
      } catch (e) {
        flash("error", e instanceof Error ? e.message : "Erreur");
      } finally {
        setActionBusy(null);
      }
    },
    [flash, loadTargets]
  );

  const handlePauseRelance = useCallback(
    async (target: Target, pause: boolean) => {
      const action = pause ? "pause-relance" : "resume-relance";
      setActionBusy(target.id);
      try {
        const res = await fetch(
          outreachApiForPipeline(target.pipeline, `/targets/${target.id}`),
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action }),
          }
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Erreur");
        flash(
          "success",
          pause
            ? "Relances auto (R1/R2) mises en pause."
            : "Relances auto (R1/R2) réactivées."
        );
        await loadTargets();
      } catch (e) {
        flash("error", e instanceof Error ? e.message : "Erreur");
      } finally {
        setActionBusy(null);
      }
    },
    [flash, loadTargets]
  );

  /**
   * Envoi forcé d'un seul contact : envoie immédiatement son brouillon avec
   * `force: true`, sans passer par le composer ni la demande de confirmation
   * « Envoyer quand même ». Ignore l'attente (Recontact dans Xj) et le garde-fou
   * « déjà contacté hors app ». Nécessite un brouillon enregistré.
   */
  const handleForceSend = useCallback(
    async (target: Target) => {
      const subject = (target.draftSubject || "").trim();
      const bodyHtml = (target.draftBodyHtml || "").trim();
      if (!subject || !bodyHtml) {
        flash(
          "error",
          "Aucun brouillon à envoyer : ouvre « Nouveau mail » pour rédiger d'abord."
        );
        return;
      }
      if (
        !window.confirm(
          `Forcer l'envoi du mail à ${target.email} maintenant ?\n\n` +
            `Le mail part immédiatement, même si le contact est en attente ou a déjà été contacté hors app. Le cycle 45 jours redémarre.`
        )
      )
        return;
      setActionBusy(target.id);
      try {
        const data = await sendBulkStreaming(
          {
            targetIds: [target.id],
            subject,
            bodyHtml,
            // Brouillon = FR ; send-bulk traduit si target.language === en.
            sourceLanguage: "fr",
            force: true,
            pipeline: target.pipeline,
          },
          () => {}
        );
        if (data.sent > 0) {
          await advanceFrBeSiblings([target]);
          flash(
            "success",
            `Mail envoyé à ${target.email} (envoi forcé) — compteur 45 jours relancé.`
          );
        } else if (data.failed && data.failed.length > 0) {
          flash("error", data.failed.map((f) => `${f.email} : ${f.error}`).join(" | "));
        } else {
          flash("error", "L'envoi n'a pas abouti.");
        }
        await loadTargets();
      } catch (e) {
        flash("error", e instanceof Error ? e.message : "Erreur");
      } finally {
        setActionBusy(null);
      }
    },
    [flash, loadTargets, advanceFrBeSiblings]
  );

  /** Contact de carto : on note son email → il entre dans le cycle. */
  const handleAddPendingToCycle = useCallback(
    async (contact: PendingContact, email: string) => {
      setActionBusy(contact.id);
      try {
        const res = await fetch(outreachApi("/targets"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ marqueContactId: contact.id, email }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Erreur");
        if (data.deferred || (typeof data.stillQueued === "number" && data.stillQueued > 0)) {
          flash(
            "success",
            data.message ||
              `Email noté pour ${contact.prenom || contact.nom}. Encore des mails à trouver avant outreach.`
          );
        } else if (data.enrolled && data.enrolled > 0) {
          flash(
            "success",
            data.message ||
              `${data.enrolled} contact(s) de ${contact.company} ajouté(s) au cycle.`
          );
        } else {
          flash(
            "success",
            `${contact.prenom || contact.nom} (${contact.company}) entre dans le cycle — email enregistré sur la fiche marque.`
          );
        }
        await Promise.all([loadTargets(), loadPendingContacts()]);
      } catch (e) {
        flash("error", e instanceof Error ? e.message : "Erreur");
      } finally {
        setActionBusy(null);
      }
    },
    [flash, loadTargets, loadPendingContacts]
  );

  if (sessionStatus === "loading") {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="w-8 h-8 animate-spin" style={{ color: OLD_ROSE }} />
      </div>
    );
  }

  if (sessionStatus === "authenticated" && !ALLOWED.includes(role)) {
    return (
      <div className="p-4 sm:p-8 text-center text-sm text-gray-500">
        Vous n&apos;avez pas accès à ce module.
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between mb-4">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2" style={{ color: LICORICE }}>
            <Repeat className="w-6 h-6" style={{ color: OLD_ROSE }} />
            {isBothView
              ? "Outreach FR + BE"
              : isBenelux
                ? "Outreach BENELUX"
                : "Outreach Clients"}
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            {isBothView
              ? "Contacts présents dans les deux marchés — un seul mail (talents FR + BE)."
              : isBenelux
                ? "Unique BE — prospection BENELUX uniquement (hors doublons FR+BE)."
                : "Unique FR — cycle clients France uniquement (hors doublons FR+BE)."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handleCheckBounces}
            disabled={checkingBounces}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold border transition hover:bg-gray-50 disabled:opacity-50"
            style={{ borderColor: "#E5E0DA", color: LICORICE }}
            title="Vérifie les threads Gmail des mails déjà envoyés : supprime les contacts dont l'adresse n'existe pas (mail revenu en erreur)"
          >
            {checkingBounces ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <MailWarning className="w-4 h-4" style={{ color: "#C2410C" }} />
            )}
            Vérifier les bounces
          </button>
          {!isBenelux && !isBothView && (
            <a
              href="/enrichissement"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold border transition hover:bg-gray-50"
              style={{ borderColor: "#E5E0DA", color: LICORICE }}
              title="Enrichissement : marques dont les emails manquent"
            >
              <Mail className="w-4 h-4" style={{ color: OLD_ROSE }} />
              Enrichissement
            </a>
          )}
          <button
            onClick={() => setShowCartoModal(true)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold border transition hover:bg-gray-50"
            style={{ borderColor: "#E5E0DA", color: LICORICE }}
            title="Coller une cartographie de contacts (fichier Claude / Excel)"
          >
            <FileSpreadsheet className="w-4 h-4" style={{ color: "#3D8B40" }} />
            Importer une carto
          </button>
          <button
            onClick={() => setShowAddModal(true)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold text-white transition hover:opacity-90"
            style={{ backgroundColor: LICORICE }}
          >
            <Plus className="w-4 h-4" />
            Ajouter un client
          </button>
        </div>
      </div>

      {/* Tri marché : toujours visible sur sa propre ligne */}
      <div
        className="flex flex-wrap items-center gap-2 mb-5 p-1.5 rounded-xl border"
        style={{ borderColor: "#E5E0DA", backgroundColor: OLD_LACE }}
        title="Trier Unique FR, Unique BE, ou présents dans les deux"
      >
        {(
          [
            { id: "FR" as const, label: "🇫🇷 Unique FR" },
            { id: "BENELUX" as const, label: "🇧🇪 Unique BE" },
            { id: "BOTH" as const, label: "🇫🇷🇧🇪 FR+BE" },
          ] as const
        ).map((m) => {
          const active = marketView === m.id;
          const count = marketViewCounts[m.id];
          return (
            <button
              key={m.id}
              type="button"
              onClick={() => setMarketView(m.id)}
              className="flex-1 min-w-[7.5rem] px-3.5 py-2.5 rounded-lg text-sm font-semibold transition"
              style={
                active
                  ? {
                      backgroundColor: LICORICE,
                      color: "white",
                      boxShadow: "0 6px 14px rgba(26,17,16,0.14)",
                    }
                  : { backgroundColor: "white", color: "#6B7280" }
              }
            >
              {m.label}
              {typeof count === "number" && count > 0 ? (
                <span className="ml-1.5 text-xs opacity-70">{count}</span>
              ) : null}
            </button>
          );
        })}
      </div>

      {/* Flash messages */}
      {error && (
        <div className="mb-4 flex items-center gap-2 px-4 py-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
          <AlertCircle className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}
      {success && (
        <div className="mb-4 flex items-center gap-2 px-4 py-3 rounded-lg border text-sm" style={{ backgroundColor: "#F4FBE8", borderColor: TEA_GREEN, color: LICORICE }}>
          <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: "#6B9B37" }} />
          {success}
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 mb-6">
        {TAB_DEFS.map((tab) => {
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className="px-4 py-2 rounded-full text-sm font-medium transition border"
              style={
                active
                  ? { backgroundColor: LICORICE, color: "white", borderColor: LICORICE }
                  : { backgroundColor: "white", color: LICORICE, borderColor: "#E5E0DA" }
              }
            >
              {tab.label}
              <span
                className="ml-2 px-1.5 py-0.5 rounded-full text-xs font-semibold"
                style={
                  active
                    ? { backgroundColor: TEA_GREEN, color: LICORICE }
                    : { backgroundColor: OLD_LACE, color: LICORICE }
                }
              >
                {counts[tab.key]}
              </span>
            </button>
          );
        })}
      </div>

      {/* Barre recherche + tri */}
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Rechercher une marque, un contact, un email…"
            className="w-full pl-9 pr-8 py-2 rounded-lg border text-sm focus:outline-none focus:ring-2"
            style={{ borderColor: "#E5E0DA" }}
          />
          {searchTerm && (
            <button
              onClick={() => setSearchTerm("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-gray-400 hover:text-gray-700"
              title="Effacer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <ArrowUpDown className="w-4 h-4 text-gray-400" />
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
            className="py-2 pl-3 pr-8 rounded-lg border text-sm font-medium cursor-pointer focus:outline-none focus:ring-2"
            style={{ borderColor: "#E5E0DA", color: LICORICE }}
            title="Trier les marques par engagement"
          >
            {SORT_DEFS.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {(activeTab === "TO_CONTACT" || activeTab === "TO_RECONTACT") &&
        !loading &&
        batchBrandGroups.length > 0 && (
        <div className="mb-4 space-y-2">
          <OutreachClientsBatchAnalyzeBar
            market={batchCacheMarket}
            readBothMarkets={marketView === "BOTH"}
            brands={batchBrandGroups}
            fileLabel={
              activeTab === "TO_RECONTACT" ? "À recontacter" : "À contacter"
            }
            onFlash={(kind, message) => {
              flash(kind, message);
            }}
          />
          {!castingServerProgress && castingWizardBusy ? (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2.5"
              style={{
                borderColor: "#E5E0DA",
                background: "#FBF8F4",
              }}
            >
              <p className="m-0 text-xs leading-snug text-slate-600">
                Casting déjà en cours ailleurs (
                {castingWizardBusy.label}) — FR / BENELUX / Contabo partagent
                le même verrou (l’indiv reste indépendant). Attends la fin ou
                Arrête depuis l’autre file.
              </p>
            </div>
          ) : null}
          {castingServerProgress ? (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2.5"
              style={{
                borderColor: `${OLD_ROSE}66`,
                background: "#FDF6F4",
              }}
            >
              <div className="min-w-0 flex-1">
                <p
                  className="m-0 inline-flex items-center gap-1.5 text-xs font-semibold"
                  style={{ color: LICORICE }}
                >
                  <Loader2
                    className="h-3.5 w-3.5 shrink-0 animate-spin"
                    style={{ color: OLD_ROSE }}
                  />
                  {castingServerProgress.kind === "draft"
                    ? "Rédaction en cours"
                    : "Casting en cours"}
                  <span className="font-normal text-slate-500">
                    · {castingServerProgress.done}/
                    {castingServerProgress.total || "…"}
                    {castingServerProgress.current
                      ? ` · ${castingServerProgress.current}`
                      : ""}
                    {castingServerProgress.failed > 0
                      ? ` · ${castingServerProgress.failed} échec(s)`
                      : ""}
                    {" — tu peux quitter, ça continue"}
                  </span>
                </p>
                {castingServerProgress.total > 0 ? (
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/80">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round(
                            (castingServerProgress.done /
                              castingServerProgress.total) *
                              100
                          )
                        )}%`,
                        background: OLD_ROSE,
                      }}
                    />
                  </div>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void (async () => {
                      const prog = castingServerProgress;
                      if (!prog) return;
                      try {
                        if (prog.kind === "fit") {
                          const res = await fetch(
                            `/api/casting/roster-fit-jobs?market=${encodeURIComponent(castingJobMarket)}`,
                            { credentials: "include" }
                          );
                          const data = (await res.json().catch(() => ({}))) as {
                            jobs?: { id?: string }[];
                            active?: { id?: string } | null;
                          };
                          const ids = new Set<string>();
                          if (prog.id) ids.add(prog.id);
                          for (const j of data.jobs || []) {
                            if (j?.id) ids.add(j.id);
                          }
                          if (data.active?.id) ids.add(data.active.id);
                          await Promise.all(
                            [...ids].map((id) =>
                              fetch(`/api/casting/roster-fit-jobs/${id}`, {
                                method: "DELETE",
                                credentials: "include",
                              })
                            )
                          );
                        } else {
                          const res = await fetch(
                            `/api/casting/outreach-draft-jobs?market=${encodeURIComponent(castingJobMarket)}`,
                            { credentials: "include" }
                          );
                          const data = (await res.json().catch(() => ({}))) as {
                            jobs?: { id?: string }[];
                            active?: { id?: string } | null;
                          };
                          const ids = new Set<string>();
                          if (prog.id) ids.add(prog.id);
                          for (const j of data.jobs || []) {
                            if (j?.id) ids.add(j.id);
                          }
                          if (data.active?.id) ids.add(data.active.id);
                          await Promise.all(
                            [...ids].map((id) =>
                              fetch(`/api/casting/outreach-draft-jobs/${id}`, {
                                method: "DELETE",
                                credentials: "include",
                              })
                            )
                          );
                        }
                      } catch {
                        /* ignore */
                      }
                      castingProgressHadJobRef.current = false;
                      setCastingServerProgress(null);
                      flash("error", "Casting arrêté.");
                    })();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold"
                  style={{ borderColor: "#E5E0DA", color: LICORICE, background: "#fff" }}
                >
                  Arrêter
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setComposerGroup(null);
                    setWizardFocusGroupKey(null);
                    setShowCastingWizard(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white"
                  style={{ background: OLD_ROSE }}
                >
                  Rouvrir le wizard
                </button>
              </div>
            </div>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5">
            <p className="m-0 text-xs leading-snug text-slate-500">
              Ouvre le wizard plein écran (comme Pipeline Casting) : marque +
              fit + Leyna + mails serveur, enregistrés en base.
            </p>
            <button
              type="button"
              disabled={
                castingBrands.length === 0 ||
                Boolean(castingWizardBusy && !castingServerProgress)
              }
              onClick={() => {
                setComposerGroup(null);
                setWizardFocusGroupKey(null);
                setShowCastingWizard(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-semibold text-white shadow-sm transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-40"
              style={{ background: OLD_ROSE }}
              title={
                castingWizardBusy && !castingServerProgress
                  ? `Casting déjà en cours (${castingWizardBusy.label})`
                  : castingBrands.length === 0
                    ? "Aucune marque dans cette file"
                    : "Ouvrir le wizard casting plein écran"
              }
            >
              Wizard casting
              {castingBrands.length > 0 ? ` (${castingBrands.length})` : ""}
            </button>
          </div>
        </div>
      )}

      {/* Liste */}
      {loading ? (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="w-8 h-8 animate-spin" style={{ color: OLD_ROSE }} />
        </div>
      ) : visibleGroups.length === 0 ? (
        <div className="text-center py-16 rounded-xl border border-dashed" style={{ borderColor: "#E5E0DA", backgroundColor: "#FBF8F4" }}>
          <Mail className="w-8 h-8 mx-auto mb-3 text-gray-300" />
          <p className="text-sm text-gray-500">
            {searchTerm.trim()
              ? `Aucun résultat pour « ${searchTerm.trim()} ».`
              : sortBy === "notOpened"
              ? "Tous les clients de cette file ont ouvert leur dernier mail."
              : activeTab === "TO_CONTACT"
              ? "Aucun nouveau client à contacter. Ajoute un client pour démarrer."
              : activeTab === "WAITING"
              ? "Aucun client en attente."
              : activeTab === "TO_RECONTACT"
              ? "Aucun client à recontacter pour l'instant."
              : "Aucun client stoppé."}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {visibleGroups.map((group) => {
            const groupBusy =
              group.targets.some((t) => actionBusy === t.id) ||
              actionBusy === group.marqueId ||
              actionBusy === group.groupKey;
            const holdTarget = group.targets.find(
              (t) => t.manualHoldUntil || t.manualHoldNote
            );
            const holdActive = group.targets.some((t) => holdIsActive(t));
            const canCompose = activeTab !== "STOPPED";
            const groupLangs = [
              ...group.targets.map((t) => (t.language === "en" ? "en" : "fr")),
              ...group.pending.map((c) => (c.language === "en" ? "en" : "fr")),
            ];
            const hasEnglish = groupLangs.includes("en");
            const hasFrench = groupLangs.includes("fr");
            const langKind: "fr" | "en" | "mixed" | null =
              groupLangs.length === 0
                ? null
                : hasEnglish && hasFrench
                ? "mixed"
                : hasEnglish
                ? "en"
                : "fr";
            const readyToReview = group.targets.some(targetHasReadyDraft);
            const scheduledAts = group.targets
              .map((t) => t.scheduledSendAt)
              .filter((v): v is string => Boolean(v))
              .map((v) => new Date(v).getTime())
              .filter((t) => !Number.isNaN(t))
              .sort((a, b) => a - b);
            const groupFirstScheduledAt =
              scheduledAts.length > 0
                ? new Date(scheduledAts[0]!).toISOString()
                : null;
            const groupLastScheduledAt =
              scheduledAts.length > 1
                ? new Date(scheduledAts[scheduledAts.length - 1]!).toISOString()
                : null;
            return (
              <div
                key={group.groupKey}
                className="rounded-xl border bg-white overflow-hidden"
                style={{
                  borderColor: readyToReview
                    ? "#C8F285"
                    : groupFirstScheduledAt
                      ? "#C8E6A0"
                      : "#E5E0DA",
                  boxShadow: readyToReview
                    ? "inset 3px 0 0 0 #C8F285"
                    : groupFirstScheduledAt
                      ? "inset 3px 0 0 0 #8BC34A"
                      : undefined,
                }}
              >
                {/* En-tête marque : un seul mail pour tous ses contacts */}
                <div
                  className="px-4 py-3 flex flex-wrap items-center gap-3 border-b"
                  style={{
                    backgroundColor: readyToReview
                      ? "#F7FCF0"
                      : groupFirstScheduledAt
                        ? "#F3FAE8"
                        : "#FBF8F4",
                    borderColor: "#F0EBE4",
                  }}
                >
                  <div className="flex-1 min-w-[180px] flex items-center gap-1.5">
                    <a
                      href={
                        (group.targets[0]?.pipeline || market) === "BENELUX"
                          ? `/marques/benelux/${group.marqueId}`
                          : `/marques/${group.marqueId}`
                      }
                      className="font-semibold text-sm hover:underline inline-flex items-center gap-1.5"
                      style={{ color: LICORICE }}
                      title={
                        (group.targets[0]?.pipeline || market) === "BENELUX"
                          ? "Ouvrir la fiche entreprise BENELUX (contacts et statut de prospection)"
                          : "Ouvrir la fiche marque (carto et contacts visibles par toute l'équipe)"
                      }
                    >
                      {group.company}
                      <ExternalLink className="w-3 h-3 text-gray-400" />
                    </a>
                    {groupFirstScheduledAt && (() => {
                      const first = formatParisSendAt(groupFirstScheduledAt, nowTick);
                      const last = groupLastScheduledAt
                        ? formatParisSendAt(groupLastScheduledAt, nowTick)
                        : null;
                      return (
                        <span
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold tracking-wide"
                          style={{
                            backgroundColor: first.overdue ? "#FEF3C7" : "#EAF7D6",
                            color: first.overdue ? "#92400E" : "#3F6212",
                          }}
                          title={
                            last
                              ? `${first.full} → ${last.short}`
                              : first.full
                          }
                        >
                          <Clock className="w-3 h-3" />
                          {last && !first.overdue && !last.overdue
                            ? `${first.short} → ${last.short.replace(/^Part (à|le) /, "")}`
                            : first.short}
                        </span>
                      );
                    })()}
                    {readyToReview && (
                      <span
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold tracking-wide"
                        style={{ backgroundColor: TEA_GREEN, color: LICORICE }}
                        title="Brouillon prêt — ouvre le wizard pour relire et envoyer"
                      >
                        <CheckCircle2 className="w-3 h-3" />
                        Prêt
                      </span>
                    )}
                    {(() => {
                      const writtenAt = groupDraftWrittenAt(group.targets);
                      if (!writtenAt) return null;
                      return (
                        <span
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold"
                          style={{
                            backgroundColor: "#EAF7D6",
                            color: LICORICE,
                          }}
                          title={writtenAt.toLocaleString("fr-FR")}
                        >
                          <PenLine className="h-3 w-3 opacity-80" />
                          {formatDraftWrittenBadge(writtenAt)}
                        </span>
                      );
                    })()}
                    {isBothView && (
                      <span
                        className="text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0"
                        style={{
                          backgroundColor: "#EEF2FF",
                          color: LICORICE,
                        }}
                        title="Contact FR+BE : un seul mail, offre talents France et Belgique"
                      >
                        🇫🇷🇧🇪 FR+BE
                      </span>
                    )}
                    {(() => {
                      const gb =
                        group.targets[0]?.coveredBrands ||
                        group.pending[0]?.coveredBrands ||
                        [];
                      if (gb.length === 0) return null;
                      return (
                        <span
                          className="text-xs font-medium truncate max-w-[280px]"
                          style={{ color: OLD_ROSE }}
                          title={gb.join(", ")}
                        >
                          · {gb.join(", ")}
                        </span>
                      );
                    })()}
                    {langKind === "fr" && (
                      <span
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wide"
                        style={{ backgroundColor: OLD_LACE, color: LICORICE }}
                        title="Client francophone : mail et relance auto en français"
                      >
                        🇫🇷 FR
                      </span>
                    )}
                    {langKind === "en" && (
                      <span
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wide"
                        style={{ backgroundColor: "#1E3A8A", color: "#FFFFFF" }}
                        title="Client anglophone : mail et relance auto en anglais"
                      >
                        🇬🇧 EN
                      </span>
                    )}
                    {langKind === "mixed" && (
                      <span
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wide"
                        style={{ backgroundColor: "#1E3A8A", color: "#FFFFFF" }}
                        title="Contacts mixtes : chacun reçoit sa langue (traduction auto à l'envoi)"
                      >
                        🇫🇷🇬🇧 FR + EN
                      </span>
                    )}
                    <span className="ml-1 text-xs text-gray-400">
                      {group.targets.length > 0 &&
                        `${group.targets.length} contact${group.targets.length > 1 ? "s" : ""}`}
                      {group.targets.length > 0 && group.pending.length > 0 && " · "}
                      {group.pending.length > 0 &&
                        `${group.pending.length} en attente d'email`}
                    </span>
                    {group.targets.length > 0 && (() => {
                      const assignMarqueId =
                        group.targets
                          .map(
                            (t) =>
                              t.assignMarqueId ||
                              (t.pipeline === "BENELUX" ? null : t.marqueId)
                          )
                          .find((id) => Boolean(id)) ||
                        (group.targets[0]?.pipeline === "BENELUX"
                          ? null
                          : group.marqueId);
                      const currentOwnerId =
                        group.targets.find((t) => t.assignedToId)?.assignedToId ||
                        "";
                      const currentFrom =
                        group.targets.find((t) => t.fromEmail)?.fromEmail ||
                        null;
                      return (
                        <label
                          className="ml-1 inline-flex items-center gap-1.5"
                          title={
                            assignMarqueId
                              ? `Portefeuille · mails depuis ${
                                  currentFrom || DEFAULT_SENDER_EMAIL
                                }`
                              : "Lie d’abord une fiche France pour attribuer"
                          }
                        >
                          <span className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                            Assigné
                          </span>
                          <select
                            value={currentOwnerId}
                            disabled={groupBusy || !assignMarqueId}
                            onChange={(e) => {
                              const v = e.target.value.trim();
                              void handleAssignPortfolio(
                                group,
                                v ? v : null
                              );
                            }}
                            className="max-w-[140px] rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-800 shadow-sm disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <option value="">Leyna (défaut)</option>
                            {portfolioOwners.map((o) => {
                              const label =
                                [o.prenom, o.nom]
                                  .filter(Boolean)
                                  .join(" ")
                                  .trim() ||
                                o.email ||
                                o.id;
                              return (
                                <option key={o.id} value={o.id}>
                                  {label}
                                </option>
                              );
                            })}
                          </select>
                        </label>
                      );
                    })()}
                  </div>
                  {canCompose && group.targets.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        // Toujours le wizard — jamais CastingComposer (même si déjà rédigé).
                        setComposerGroup(null);
                        setWizardFocusGroupKey(group.groupKey);
                        setShowCastingWizard(true);
                      }}
                      disabled={groupBusy}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
                      style={{
                        backgroundColor: readyToReview ? "#4D6B15" : LICORICE,
                      }}
                      title={
                        readyToReview
                          ? "Ouvre le wizard — mail prêt à relire / envoyer"
                          : group.targets.length > 1
                            ? "Wizard casting sur cette marque (mail commun, envoi par contact)"
                            : "Wizard casting sur cette marque"
                      }
                    >
                      {readyToReview ? (
                        <Eye className="w-3.5 h-3.5" />
                      ) : (
                        <Send className="w-3.5 h-3.5" />
                      )}
                      {readyToReview
                        ? "Ouvrir"
                        : activeTab === "TO_CONTACT"
                          ? "Rédiger le mail"
                          : "Nouveau mail"}
                      {!readyToReview &&
                        group.targets.length > 1 &&
                        ` (${group.targets.length})`}
                    </button>
                  )}
                  {group.targets.length > 0 &&
                    (holdActive ? (
                      <button
                        type="button"
                        onClick={() => void handleHoldMarque(group, null)}
                        disabled={groupBusy}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition disabled:opacity-50"
                        style={{ backgroundColor: "#FFF7E8", color: "#8A6D1A" }}
                        title="Ramener la marque dans À contacter maintenant"
                      >
                        <PlayCircle className="w-3.5 h-3.5" />
                        Reprendre
                      </button>
                    ) : (
                      holdEditor?.groupKey === group.groupKey ? null : (
                        <button
                          type="button"
                          onClick={() =>
                            setHoldEditor({
                              groupKey: group.groupKey,
                              date: tomorrowDateInput(),
                              note: "",
                            })
                          }
                          disabled={groupBusy}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition disabled:opacity-50"
                          style={{ backgroundColor: "#FFF7E8", color: "#8A6D1A" }}
                          title="Pas de casting ouvert — sortir de la file jusqu'à une date"
                        >
                          <Clock className="w-3.5 h-3.5" />
                          Mettre en attente
                        </button>
                      )
                    )
                  )}
                  {isAdmin && (
                    <button
                      onClick={() => handleDeleteMarque(group)}
                      disabled={groupBusy}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-gray-400 hover:text-red-600 hover:bg-red-50 transition disabled:opacity-50"
                      title="Retirer cette marque de l'outreach (admin) — ajout par erreur"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Retirer
                    </button>
                  )}
                  {holdEditor?.groupKey === group.groupKey && (
                    <div className="basis-full flex flex-wrap items-center gap-2 pt-1">
                      <span className="text-[11px] font-medium" style={{ color: "#8A6D1A" }}>
                        Reprendre {group.company} le
                      </span>
                      <input
                        type="date"
                        value={holdEditor.date}
                        min={tomorrowDateInput()}
                        onChange={(e) =>
                          setHoldEditor((prev) =>
                            prev ? { ...prev, date: e.target.value } : prev
                          )
                        }
                        className="rounded-lg border px-2 py-1 text-xs"
                        style={{ borderColor: "#E8D5A3" }}
                      />
                      <input
                        type="text"
                        value={holdEditor.note}
                        placeholder="Ex. pas de casting ouvert avant janvier"
                        onChange={(e) =>
                          setHoldEditor((prev) =>
                            prev ? { ...prev, note: e.target.value } : prev
                          )
                        }
                        className="min-w-[14rem] flex-1 rounded-lg border px-2 py-1 text-xs"
                        style={{ borderColor: "#E8D5A3" }}
                      />
                      <button
                        type="button"
                        disabled={groupBusy || !holdEditor.date}
                        onClick={() =>
                          void handleHoldMarque(group, holdEditor.date, holdEditor.note)
                        }
                        className="rounded-lg px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-50"
                        style={{ backgroundColor: "#8A6D1A" }}
                      >
                        {groupBusy ? "…" : "Valider"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setHoldEditor(null)}
                        className="rounded-lg px-2 py-1 text-xs text-gray-500"
                      >
                        Annuler
                      </button>
                    </div>
                  )}
                </div>
                {holdUntilLabel(holdTarget) && (
                  <div className="px-4 py-2 border-b" style={{ borderColor: "#F0EBE4", backgroundColor: "#FFFBF3" }}>
                    <p className="text-[11px] flex items-start gap-1" style={{ color: "#8A6D1A" }}>
                      <Clock className="w-3 h-3 mt-0.5 shrink-0" />
                      <span>
                        {holdActive
                          ? `En attente jusqu'au ${holdUntilLabel(holdTarget)}`
                          : `Reprise du ${holdUntilLabel(holdTarget)}`}
                        {holdTarget?.manualHoldNote ? ` — ${holdTarget.manualHoldNote}` : ""}
                      </span>
                    </p>
                  </div>
                )}

                {/* Contacts de la marque */}
                {group.targets.map((target) => {
                  const latest = target.touches[0] || null;
                  const days = daysUntil(target.nextRecontactAt);
                  const expanded = expandedId === target.id;
                  const busy = actionBusy === target.id;
                  // Relances auto : R1 J+3, R2 J+10 après R1 (R2 seulement si R1 ≥ 25/09).
                  const r2OnThisCycle = relance2Eligible(latest?.relanceSentAt);
                  const awaitingR2 =
                    Boolean(latest?.relanceSentAt) &&
                    !latest?.relance2SentAt &&
                    r2OnThisCycle;
                  const relancePaused =
                    target.status === "WAITING" &&
                    Boolean(latest?.sentAt) &&
                    !latest?.repliedAt &&
                    Boolean(latest?.relanceCancelledAt) &&
                    (!latest?.relanceSentAt || awaitingR2);
                  const relancePlannedAt =
                    target.status === "WAITING" &&
                    latest?.sentAt &&
                    !latest.relanceSentAt &&
                    !latest.repliedAt &&
                    !latest.relanceCancelledAt
                      ? businessDaysAfter(new Date(latest.sentAt), RELANCE_BUSINESS_DAYS)
                      : null;
                  const relance2PlannedAt =
                    target.status === "WAITING" &&
                    awaitingR2 &&
                    !latest?.repliedAt &&
                    !latest?.relanceCancelledAt &&
                    latest?.relanceSentAt
                      ? businessDaysAfter(
                          new Date(latest.relanceSentAt),
                          RELANCE2_BUSINESS_DAYS
                        )
                      : null;
                  const relanceDays = relancePlannedAt
                    ? daysUntil(relancePlannedAt.toISOString())
                    : null;
                  const relance2Days = relance2PlannedAt
                    ? daysUntil(relance2PlannedAt.toISOString())
                    : null;
                  // Boutons force / pause tant qu’il reste une relance auto possible
                  const relanceActionable =
                    target.status === "WAITING" &&
                    Boolean(latest?.sentAt) &&
                    !latest?.repliedAt &&
                    (!latest?.relanceSentAt || awaitingR2);
                  const canForceR1 =
                    relanceActionable && !latest?.relanceSentAt && !relancePaused;
                  const canForceR2 =
                    relanceActionable && awaitingR2 && !relancePaused;
                  return (
                    <div key={target.id} className="border-b last:border-b-0" style={{ borderColor: "#F5F1EB" }}>
                      <div className="px-4 py-2.5 flex flex-wrap items-center gap-3">
                        {/* Identité */}
                        <div className="min-w-[200px] flex-1">
                          <div className="font-medium text-sm flex items-center gap-1.5" style={{ color: LICORICE }}>
                            {target.firstname} {target.lastname || ""}
                            <span
                              className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase"
                              style={
                                target.language === "en"
                                  ? { backgroundColor: "#1E3A8A", color: "#FFFFFF" }
                                  : { backgroundColor: OLD_LACE, color: LICORICE }
                              }
                              title={
                                target.language === "en"
                                  ? "Ce contact reçoit le mail en anglais (modifiable via le crayon)"
                                  : "Ce contact reçoit le mail en français (modifiable via le crayon)"
                              }
                            >
                              {target.language === "en" ? "🇬🇧 EN" : "🇫🇷 FR"}
                            </span>
                            <InboundExchangeBadge exchange={target.lastInbound} />
                          </div>
                          <div className="text-xs text-gray-500 mt-0.5">{target.email}</div>
                          {target.coveredBrands && target.coveredBrands.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1 mt-1">
                              {target.coveredBrands.map((b) => (
                                <span
                                  key={b}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium"
                                  style={{ backgroundColor: "#F5EBE0", color: LICORICE }}
                                >
                                  <Building2 className="w-2.5 h-2.5" style={{ color: OLD_ROSE }} />
                                  {b}
                                </span>
                              ))}
                              <span className="text-[10px] text-gray-400">
                                ({group.company})
                              </span>
                            </div>
                          )}
                        </div>

                        {/* Badges */}
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          {target.fromEmail &&
                            target.fromEmail.toLowerCase() !== DEFAULT_SENDER_EMAIL && (
                              <span
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium"
                                style={{ backgroundColor: "#EEF2FF", color: "#4338CA" }}
                                title={`Cycle envoyé depuis ${target.fromEmail}`}
                              >
                                <Mail className="w-3 h-3" />
                                {senderLabel(senderAccounts, target.fromEmail)}
                              </span>
                            )}
                          {target.cycleCount > 0 && (
                            <span className="px-2 py-0.5 rounded-full font-medium" style={{ backgroundColor: OLD_LACE, color: LICORICE }}>
                              Cycle {target.cycleCount}
                            </span>
                          )}
                          {target.draftSubject && !target.scheduledSendAt && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium" style={{ backgroundColor: "#FDF1F1", color: "#A85B5B" }}>
                              <PenLine className="w-3 h-3" />
                              Brouillon
                            </span>
                          )}
                          {target.scheduledSendAt && (() => {
                            const label = formatParisSendAt(
                              target.scheduledSendAt,
                              nowTick
                            );
                            return (
                              <span
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-semibold"
                                style={{
                                  backgroundColor: label.overdue
                                    ? "#FEF3C7"
                                    : "#EAF7D6",
                                  color: label.overdue ? "#92400E" : "#3F6212",
                                }}
                                title={label.full}
                              >
                                <Clock className="w-3 h-3" />
                                {label.short}
                              </span>
                            );
                          })()}
                          {target.status === "WAITING" && days !== null && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium" style={{ backgroundColor: "#FFF7E8", color: "#8A6D1A" }}>
                              <Clock className="w-3 h-3" />
                              {days <= 0 ? "Recontact imminent" : `Recontact dans ${days}j`}
                            </span>
                          )}
                          {target.autoRescheduleReason && (
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium"
                              style={{ backgroundColor: "#FFF1E6", color: "#B45309" }}
                              title={target.autoRescheduleReason}
                            >
                              <MailWarning className="w-3 h-3" />
                              Déjà contacté hors app
                            </span>
                          )}
                          {target.lastRepliedAt && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium" style={{ backgroundColor: TEA_GREEN, color: LICORICE }}>
                              <MessageSquareReply className="w-3 h-3" />
                              A répondu
                            </span>
                          )}
                          {relancePlannedAt && (
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium"
                              style={{ backgroundColor: "#FDF1F1", color: "#A85B5B" }}
                              title={`Relance 1 auto (J+3 ouvrés) prévue le ${formatDate(
                                relancePlannedAt.toISOString()
                              )} — corps IA`}
                            >
                              <Repeat className="w-3 h-3" />
                              {relanceDays !== null && relanceDays <= 0
                                ? "R1 auto imminente"
                                : `R1 auto le ${formatDate(relancePlannedAt.toISOString())}`}
                            </span>
                          )}
                          {relance2PlannedAt && (
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium"
                              style={{ backgroundColor: "#FDF1F1", color: "#A85B5B" }}
                              title={`Relance 2 auto (J+10 ouvrés après R1) prévue le ${formatDate(
                                relance2PlannedAt.toISOString()
                              )} — corps IA`}
                            >
                              <Repeat className="w-3 h-3" />
                              {relance2Days !== null && relance2Days <= 0
                                ? "R2 auto imminente"
                                : `R2 auto le ${formatDate(relance2PlannedAt.toISOString())}`}
                            </span>
                          )}
                          {relancePaused && (
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium"
                              style={{ backgroundColor: "#FFF7E8", color: "#8A6D1A" }}
                              title={`Relances auto en pause${
                                latest?.relanceCancelledAt
                                  ? ` depuis le ${formatDate(latest.relanceCancelledAt)}`
                                  : ""
                              } — R1/R2 ne partiront pas tant qu'elles ne sont pas réactivées.`}
                            >
                              <PauseCircle className="w-3 h-3" />
                              Relances en pause
                            </span>
                          )}
                          {latest?.relanceSentAt && !latest?.relance2SentAt && (
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 font-medium"
                              title={`Relance 1 envoyée le ${formatDate(latest.relanceSentAt)}${
                                relance2PlannedAt
                                  ? ` — R2 prévue le ${formatDate(relance2PlannedAt.toISOString())}`
                                  : ""
                              }`}
                            >
                              <Repeat className="w-3 h-3" />
                              R1 le {formatDate(latest.relanceSentAt)}
                            </span>
                          )}
                          {latest?.relance2SentAt && (
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 font-medium"
                              title={`Relance 2 envoyée le ${formatDate(latest.relance2SentAt)} — cycle complet sur ce mail`}
                            >
                              <Repeat className="w-3 h-3" />
                              R2 le {formatDate(latest.relance2SentAt)}
                            </span>
                          )}
                          {latest && latest.openCount > 0 && (
                            <span
                              className="inline-flex items-center gap-1 text-gray-500"
                              title={
                                `Ouvert ${latest.openCount} fois\n` +
                                (latest.openedAt
                                  ? `1ère ouverture : ${formatDateTime(latest.openedAt)}\n`
                                  : "") +
                                (latest.lastOpenAt
                                  ? `Dernière : ${formatDateTime(latest.lastOpenAt)}`
                                  : "")
                              }
                            >
                              <Eye className="w-3.5 h-3.5" />
                              {latest.openCount}
                              {latest.lastOpenAt && (
                                <span className="text-gray-400">
                                  · {timeAgo(latest.lastOpenAt)}
                                </span>
                              )}
                            </span>
                          )}
                          {latest && latest.clickCount > 0 && (
                            <span
                              className="inline-flex items-center gap-1 text-gray-500"
                              title={
                                `Cliqué ${latest.clickCount} fois` +
                                (latest.lastClickAt
                                  ? `\nDernier clic : ${formatDateTime(latest.lastClickAt)}`
                                  : "")
                              }
                            >
                              <MousePointerClick className="w-3.5 h-3.5" />
                              {latest.clickCount}
                            </span>
                          )}
                          {target.hubspotSyncedAt && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium" style={{ backgroundColor: "#EAF3FF", color: "#2563A8" }} title="Contact HubSpot mis à jour (app_last_contacted_at)">
                              <Cloud className="w-3 h-3" />
                              HubSpot
                            </span>
                          )}
                          {latest?.sendError && (
                            <span className="inline-flex items-center gap-1 text-red-600" title={latest.sendError}>
                              <AlertCircle className="w-3.5 h-3.5" />
                              Erreur envoi
                            </span>
                          )}
                        </div>

                        {/* Dates */}
                        <div className="text-xs text-gray-400 min-w-[120px]">
                          {target.lastSentAt ? `Dernier mail : ${formatDate(target.lastSentAt)}` : `Ajouté : ${formatDate(target.createdAt)}`}
                        </div>

                        {/* Actions contact */}
                        <div className="flex items-center gap-1.5 ml-auto">
                          {canForceR1 && (
                            <button
                              onClick={() => handleRelanceNow(target, 1)}
                              disabled={busy}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition hover:bg-gray-50 disabled:opacity-50"
                              style={{ borderColor: "#E5E0DA", color: LICORICE }}
                              title="Forcer la relance 1 maintenant (corps IA). La R1 auto J+3 est alors annulée."
                            >
                              <Mail className="w-3.5 h-3.5" />
                              Relancer R1
                            </button>
                          )}
                          {canForceR2 && (
                            <button
                              onClick={() => handleRelanceNow(target, 2)}
                              disabled={busy}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition hover:bg-gray-50 disabled:opacity-50"
                              style={{ borderColor: "#E5E0DA", color: LICORICE }}
                              title="Forcer la relance 2 maintenant (corps IA). La R2 auto J+10 est alors annulée."
                            >
                              <Mail className="w-3.5 h-3.5" />
                              Relancer R2
                            </button>
                          )}
                          {relanceActionable && (
                            <button
                              onClick={() => handlePauseRelance(target, !relancePaused)}
                              disabled={busy}
                              className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-50 transition disabled:opacity-50"
                              style={relancePaused ? { color: "#8A6D1A" } : undefined}
                              title={
                                relancePaused
                                  ? "Réactiver les relances auto R1/R2"
                                  : "Mettre les relances auto R1/R2 en pause (le compteur 45 jours continue)"
                              }
                            >
                              {relancePaused ? (
                                <PlayCircle className="w-4 h-4" />
                              ) : (
                                <PauseCircle className="w-4 h-4" />
                              )}
                            </button>
                          )}
                          {target.scheduledSendAt && (
                            <button
                              onClick={() => void handleSendScheduledNow(target)}
                              disabled={busy}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
                              style={{ backgroundColor: "#3F6212" }}
                              title="Envoie immédiatement le mail programmé, sans attendre le prochain passage auto"
                            >
                              <Send className="w-3.5 h-3.5" />
                              Envoyer maintenant
                            </button>
                          )}
                          {canCompose && (
                            <button
                              onClick={() => {
                                setComposerGroup(null);
                                setWizardFocusGroupKey(group.groupKey);
                                setShowCastingWizard(true);
                              }}
                              disabled={busy}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition hover:bg-gray-50 disabled:opacity-50"
                              style={{ borderColor: "#E5E0DA", color: LICORICE }}
                              title="Wizard casting sur cette marque (même design que « Rédiger le mail »)"
                            >
                              <Send className="w-3.5 h-3.5" />
                              Nouveau mail
                            </button>
                          )}
                          {canCompose && target.draftSubject && target.draftBodyHtml && (
                            <button
                              onClick={() => handleForceSend(target)}
                              disabled={busy}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
                              style={{ backgroundColor: "#B45309" }}
                              title="Forcer l'envoi du brouillon maintenant, sans confirmation « déjà contacté » ni attente du recontact. Le cycle 45 jours redémarre."
                            >
                              <Send className="w-3.5 h-3.5" />
                              Forcer l&apos;envoi
                            </button>
                          )}
                          <button
                            onClick={() => setEditTarget(target)}
                            disabled={busy}
                            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-50 transition disabled:opacity-50"
                            title="Modifier le client (nom, entreprise…)"
                          >
                            <PenLine className="w-4 h-4" />
                          </button>
                          {market === "FR" && (
                            <>
                              <button
                                onClick={() => void handleConvertToBenelux(target)}
                                disabled={busy}
                                className="p-1.5 rounded-lg text-gray-400 hover:text-amber-800 hover:bg-amber-50 transition disabled:opacity-50"
                                title="Basculer ce client vers Outreach BENELUX"
                              >
                                <ArrowLeftRight className="w-4 h-4" />
                              </button>
                              <button
                                onClick={() => setConvertTarget(target)}
                                disabled={busy}
                                className="p-1.5 rounded-lg text-gray-400 hover:text-indigo-700 hover:bg-indigo-50 transition disabled:opacity-50"
                                title="Ce contact est en réalité une agence : le déplacer vers Prospection Agences"
                              >
                                <Building2 className="w-4 h-4" />
                              </button>
                            </>
                          )}
                          {target.status !== "STOPPED" ? (
                            <button
                              onClick={() => handleStopResume(target, "stop")}
                              disabled={busy}
                              className="p-1.5 rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50 transition disabled:opacity-50"
                              title="Sortir du cycle"
                            >
                              <StopCircle className="w-4 h-4" />
                            </button>
                          ) : (
                            <button
                              onClick={() => handleStopResume(target, "resume")}
                              disabled={busy}
                              className="p-1.5 rounded-lg text-gray-400 hover:text-green-700 hover:bg-green-50 transition disabled:opacity-50"
                              title="Remettre dans le cycle"
                            >
                              <PlayCircle className="w-4 h-4" />
                            </button>
                          )}
                          {isAdmin && (
                            <button
                              onClick={() => handleDelete(target)}
                              disabled={busy}
                              className="p-1.5 rounded-lg text-gray-300 hover:text-red-600 hover:bg-red-50 transition disabled:opacity-50"
                              title="Supprimer (admin)"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                          {target.cycleCount > 0 && (
                            <button
                              onClick={() => toggleExpand(target)}
                              className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-50 transition"
                              title="Historique"
                            >
                              {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Raison de replanification auto (déjà contacté hors app) */}
                      {target.autoRescheduleReason && (
                        <div className="px-4 pb-2 -mt-1">
                          <p
                            className="text-[11px] flex items-start gap-1"
                            style={{ color: "#B45309" }}
                          >
                            <MailWarning className="w-3 h-3 mt-0.5 shrink-0" />
                            <span>{target.autoRescheduleReason}</span>
                          </p>
                        </div>
                      )}

                      {/* Historique des touches */}
                      {expanded && (
                        <div className="border-t px-4 py-3" style={{ borderColor: "#F0EBE4", backgroundColor: "#FBF8F4" }}>
                          {expandedLoading ? (
                            <div className="flex items-center gap-2 text-xs text-gray-400 py-2">
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              Chargement de l&apos;historique…
                            </div>
                          ) : expandedTouches.length === 0 ? (
                            <p className="text-xs text-gray-400 py-2">Aucun mail envoyé.</p>
                          ) : (
                            <div className="space-y-2">
                              {expandedTouches.map((touch) => (
                                <div key={touch.id} className="rounded-lg border bg-white px-3 py-2" style={{ borderColor: "#EDE7DF" }}>
                                  <div className="flex flex-wrap items-center gap-2 text-xs">
                                    <span className="font-semibold" style={{ color: LICORICE }}>
                                      Cycle {touch.cycleNumber}
                                    </span>
                                    <span className="text-gray-500 truncate max-w-[320px]" title={touch.subject}>
                                      {touch.subject}
                                    </span>
                                    <span className="text-gray-400">{formatDate(touch.sentAt)}</span>
                                    {touch.relanceSentAt && (
                                      <span className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">
                                        Relance : {formatDate(touch.relanceSentAt)}
                                      </span>
                                    )}
                                    {!touch.relanceSentAt && touch.relanceCancelledAt && (
                                      <span
                                        className="px-1.5 py-0.5 rounded font-medium"
                                        style={{ backgroundColor: "#FFF7E8", color: "#8A6D1A" }}
                                      >
                                        Relance en pause
                                      </span>
                                    )}
                                    {touch.repliedAt && (
                                      <span className="px-1.5 py-0.5 rounded font-medium" style={{ backgroundColor: TEA_GREEN, color: LICORICE }}>
                                        Réponse : {formatDate(touch.repliedAt)}
                                      </span>
                                    )}
                                    <span
                                      className="inline-flex items-center gap-1 text-gray-400 ml-auto"
                                      title={
                                        touch.lastOpenAt
                                          ? `Dernière ouverture : ${formatDateTime(touch.lastOpenAt)}`
                                          : undefined
                                      }
                                    >
                                      <Eye className="w-3 h-3" /> {touch.openCount}
                                      <MousePointerClick className="w-3 h-3 ml-2" /> {touch.clickCount}
                                    </span>
                                  </div>
                                  {touch.openCount > 0 && (
                                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-gray-500">
                                      <span className="inline-flex items-center gap-1">
                                        <Eye className="w-3 h-3" style={{ color: OLD_ROSE }} />
                                        {touch.openCount} ouverture{touch.openCount > 1 ? "s" : ""}
                                      </span>
                                      {touch.openedAt && (
                                        <span>1ère : {formatDateTime(touch.openedAt)}</span>
                                      )}
                                      {touch.lastOpenAt &&
                                        touch.lastOpenAt !== touch.openedAt && (
                                          <span>
                                            Dernière : {formatDateTime(touch.lastOpenAt)}{" "}
                                            <span className="text-gray-400">
                                              ({timeAgo(touch.lastOpenAt)})
                                            </span>
                                          </span>
                                        )}
                                    </div>
                                  )}
                                  {touch.clicks && touch.clicks.length > 0 && (
                                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                      <span className="text-[11px] text-gray-400">Liens cliqués :</span>
                                      {groupClicks(touch.clicks).map((c) => (
                                        <a
                                          key={c.url}
                                          href={c.url}
                                          target="_blank"
                                          rel="noreferrer"
                                          title={`${c.count} clic${c.count > 1 ? "s" : ""} — dernier le ${formatDate(c.lastAt)}\n${c.url}`}
                                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[11px] font-medium hover:bg-gray-50 transition"
                                          style={{ borderColor: "#EDE7DF", color: LICORICE, backgroundColor: OLD_LACE }}
                                        >
                                          <MousePointerClick className="w-3 h-3" style={{ color: OLD_ROSE }} />
                                          {c.label}
                                          {c.count > 1 && <span className="text-gray-400">×{c.count}</span>}
                                        </a>
                                      ))}
                                    </div>
                                  )}
                                  {touch.sendError && (
                                    <p className="text-xs text-red-600 mt-1">{touch.sendError}</p>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}

                {/* Contacts de la carto en attente d'email */}
                {group.pending.length > 0 && (
                  <div style={{ backgroundColor: "#FCFBF8" }}>
                    <div className="px-4 pt-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-gray-400 flex items-center gap-1.5">
                      <FileSpreadsheet className="w-3.5 h-3.5" style={{ color: "#3D8B40" }} />
                      Carto importée — note l&apos;email pour lancer le contact
                    </div>
                    {group.pending.map((contact) => (
                      <PendingContactRow
                        key={contact.id}
                        contact={contact}
                        busy={actionBusy === contact.id}
                        onAdd={(email) => handleAddPendingToCycle(contact, email)}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Modals */}
      {showAddModal && (
        <AddClientModal
          senderAccounts={senderAccounts}
          allowSenderChoice={isAdmin}
          onClose={() => setShowAddModal(false)}
          onAdded={(count) => {
            setShowAddModal(false);
            setActiveTab("TO_CONTACT");
            flash(
              "success",
              count > 1
                ? `${count} clients ajoutés à la file « À contacter ».`
                : "Client ajouté à la file « À contacter »."
            );
            loadTargets();
          }}
          onRefresh={loadTargets}
          onError={(m) => flash("error", m)}
        />
      )}
      {showCartoModal && (
        <ImportCartoModal
          defaultMarket={market}
          onClose={() => setShowCartoModal(false)}
          onImported={(company, created, skippedCount, addedToCycle) => {
            setShowCartoModal(false);
            setActiveTab("TO_CONTACT");
            const waiting = created - addedToCycle;
            flash(
              "success",
              `Carto ${company} : ${created} contact${created > 1 ? "s" : ""} sur la fiche marque — ${addedToCycle} dans « À contacter »${
                waiting > 0 ? `, ${waiting} en attente d'email` : ""
              }${skippedCount > 0 ? ` (${skippedCount} déjà connu${skippedCount > 1 ? "s" : ""})` : ""}.`
            );
            loadPendingContacts();
            loadTargets();
          }}
          onError={(m) => flash("error", m)}
        />
      )}
      {editTarget && (
        <EditClientModal
          target={editTarget}
          senderAccounts={senderAccounts}
          allowSenderChoice={isAdmin}
          onClose={() => setEditTarget(null)}
          onSaved={() => {
            setEditTarget(null);
            flash("success", "Client mis à jour.");
            loadTargets();
          }}
          onError={(m) => flash("error", m)}
        />
      )}
      {convertTarget && (
        <ConvertToAgencyModal
          target={convertTarget}
          onClose={() => setConvertTarget(null)}
          onConverted={(message) => {
            setConvertTarget(null);
            flash("success", message);
            loadTargets();
          }}
          onError={(m) => flash("error", m)}
        />
      )}
      <OutreachCastingWizard
        open={showCastingWizard}
        market={batchCacheMarket}
        readBothMarkets={marketView === "BOTH"}
        brands={wizardBrands}
        wizardTitle={wizardFocusTitle}
        onClose={() => {
          setShowCastingWizard(false);
          setWizardFocusGroupKey(null);
          // Les rédactions serveur (VPS) continuent après fermeture :
          // on recharge pour afficher le badge « Prêt ».
          void loadTargets();
        }}
        onFlash={(kind, message) => flash(kind, message)}
        onSaveDraft={async (brand, subject, bodyHtml) => {
          // Map vers les Target complets de la file (pipeline + sibling FR+BE).
          const group = visibleGroups.find((g) => g.groupKey === brand.groupKey);
          const targetsInGroup =
            group?.targets && group.targets.length > 0
              ? group.targets
              : (brand.targets as unknown as Target[]);
          await saveDraft(targetsInGroup, subject, bodyHtml);
          // Optimistic : le composer de contrôle voit le brouillon sans attendre le reload.
          const touchIds = new Set<string>();
          for (const t of targetsInGroup) {
            touchIds.add(t.id);
            if (t.siblingTargetId) touchIds.add(t.siblingTargetId);
          }
          const nowIso = new Date().toISOString();
          setTargets((prev) =>
            prev.map((t) =>
              touchIds.has(t.id)
                ? {
                    ...t,
                    draftSubject: subject,
                    draftBodyHtml: bodyHtml,
                    updatedAt: nowIso,
                    castingResearchSnapshot: {
                      ...(t.castingResearchSnapshot || {}),
                      savedAt: nowIso,
                    },
                  }
                : t
            )
          );
        }}
        onReviewBrand={() => {
          // Reste dans le wizard — plus d’ouverture CastingComposer.
        }}
        onSendBrand={async (groupKey, draft, opts) => {
          const group = visibleGroups.find((g) => g.groupKey === groupKey);
          if (!group) {
            throw new Error("Marque introuvable dans la file — recharge la page.");
          }
          // Brouillon serveur = toujours FR ; EN = traduction send-bulk par contact.
          await sendGroupDraft(group, {
            subject: draft.subject,
            bodyHtml: draft.bodyHtml,
            language: "fr",
            scheduledAt: opts?.scheduledAt || null,
          });
        }}
        onDraftsWritten={() => {
          void loadTargets();
        }}
      />
      <CastingComposer
        open={Boolean(composerGroup)}
        contact={composerContact}
        brandColumn={"todo"}
        useHubspot={false}
        enableTalentResearch
        market={
          // FR+BE : un seul mail avec talents des deux marchés (jamais filtré BE-only).
          composerGroup?.targets.some((t) => t.alsoInSiblingMarket)
            ? "BOTH"
            : composerGroup?.targets[0]?.pipeline === "BENELUX"
              ? "BENELUX"
              : composerGroup?.targets[0]?.pipeline === "FR"
                ? "FR"
                : market
        }
        availabilityFocus={
          composerGroup &&
          composerGroup.targets.length > 0 &&
          composerGroup.targets.every(
            (t) => t.pipeline === "BENELUX" && !t.alsoInSiblingMarket
          )
            ? "BE"
            : "FR"
        }
        allowSchedule
        readyLabel={`Envoyer depuis ${senderLabel(
          senderAccounts,
          composerGroup?.targets[0]?.fromEmail ?? null
        )}`}
        fromEmail={composerGroup?.targets[0]?.fromEmail ?? null}
        outreachStatus={composerGroup?.targets[0]?.status ?? activeTab}
        defaultLanguage={
          composerGroup && composerGroup.targets.every((t) => t.language === "en")
            ? "en"
            : "fr"
        }
        initialBrandResearch={(() => {
          if (!composerGroup) return null;
          const snap = composerGroup.targets.find(
            (t) => t.castingResearchSnapshot?.brandResearch
          )?.castingResearchSnapshot;
          if (snap?.brandResearch) return snap.brandResearch;
          return lookupOutreachBrandCache(
            loadOutreachBrandResearchCacheMarkets(composerCacheMarkets),
            composerResearchBrandName,
            composerGroup.company,
            ...composerCoveredBrands
          );
        })()}
        initialTalentResearch={(() => {
          if (!composerGroup) return null;
          const snap = composerGroup.targets.find(
            (t) =>
              Array.isArray(t.castingResearchSnapshot?.talentResearch) &&
              (t.castingResearchSnapshot?.talentResearch?.length || 0) > 0
          )?.castingResearchSnapshot;
          if (Array.isArray(snap?.talentResearch) && snap.talentResearch.length) {
            return snap.talentResearch;
          }
          return lookupOutreachBrandCache(
            loadOutreachTalentResearchCacheMarkets(composerCacheMarkets),
            composerResearchBrandName,
            composerGroup.company,
            ...composerCoveredBrands
          );
        })()}
        initialSelectedTalentIds={
          composerGroup
            ? lookupOutreachBrandCache(
                loadOutreachSelectedTalentsCacheMarkets(composerCacheMarkets),
                composerResearchBrandName,
                composerGroup.company,
                ...composerCoveredBrands
              )
            : null
        }
        initialLeynaExchange={(() => {
          if (!composerGroup) return null;
          const snap = composerGroup.targets.find(
            (t) => t.castingResearchSnapshot?.leynaExchange
          )?.castingResearchSnapshot;
          if (snap?.leynaExchange) return snap.leynaExchange;
          return lookupOutreachBrandCache(
            loadOutreachLeynaExchangeCacheMarkets(composerCacheMarkets),
            composerResearchBrandName,
            composerGroup.company,
            ...composerCoveredBrands
          );
        })()}
        onBrandResearchCached={(brandName, research) => {
          // Uniquement sous la marque pitchée — pas sous le nom d’agence.
          // FR+BE : écrit les deux caches pour retrouver l’analyse partout.
          cacheOutreachBrandResearchMarkets(
            composerCacheMarkets,
            brandName,
            research
          );
        }}
        onTalentResearchCached={(brandName, research) => {
          cacheOutreachTalentResearchMarkets(
            composerCacheMarkets,
            brandName,
            research
          );
          // Garde aussi la sélection alignée sur l’analyse (réouverture).
          cacheOutreachSelectedTalentsMarkets(
            composerCacheMarkets,
            brandName,
            research.map((t) => t.talentId).filter(Boolean)
          );
        }}
        onSelectedTalentsCached={(brandName, talentIds) => {
          cacheOutreachSelectedTalentsMarkets(
            composerCacheMarkets,
            brandName,
            talentIds
          );
        }}
        onLeynaExchangeCached={(brandName, research) => {
          cacheOutreachLeynaExchangeMarkets(
            composerCacheMarkets,
            brandName,
            research
          );
        }}
        onClose={() => setComposerGroup(null)}
        onSaved={handleComposerSaved}
        onError={(m) => flash("error", m)}
        onSuccess={() => {}}
      />
      {sendProgress && (
        <SendProgressOverlay progress={sendProgress} />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Overlay : progression d'un envoi groupé (traduction + envoi)        */
/* ------------------------------------------------------------------ */

function SendProgressOverlay({
  progress,
}: {
  progress: { done: number; total: number; label: string };
}) {
  const pct =
    progress.total > 0
      ? Math.min(100, Math.round((progress.done / progress.total) * 100))
      : 0;
  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4">
      <div
        className="w-full max-w-md max-h-[100dvh] overflow-y-auto rounded-2xl bg-white p-4 sm:p-6 shadow-xl"
        style={{ border: `1px solid ${OLD_ROSE}33` }}
      >
        <div className="flex items-center gap-2.5">
          <Loader2 className="h-5 w-5 animate-spin" style={{ color: OLD_ROSE }} />
          <h3 className="text-base font-semibold" style={{ color: LICORICE }}>
            Envoi en cours…
          </h3>
        </div>
        <p className="mt-2 text-sm text-gray-600 truncate" title={progress.label}>
          {progress.label || "Préparation…"}
        </p>
        <div className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-gray-100">
          <div
            className="h-full rounded-full transition-all duration-300 ease-out"
            style={{
              width: `${pct}%`,
              backgroundColor: OLD_ROSE,
            }}
          />
        </div>
        <div className="mt-2 flex items-center justify-between text-xs text-gray-500">
          <span>
            {progress.done} / {progress.total}
          </span>
          <span>{pct}%</span>
        </div>
        <p className="mt-3 text-[11px] text-gray-400">
          Ne ferme pas cette fenêtre pendant l&apos;envoi.
        </p>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Modal : ajout d'un client                                           */
/* ------------------------------------------------------------------ */

type MarqueOption = {
  id: string;
  nom: string;
  secteur: string | null;
  ville: string | null;
  parent?: { id: string; nom: string } | null;
  contacts: {
    id: string;
    prenom: string | null;
    nom: string;
    email: string | null;
    poste: string | null;
    principal: boolean;
  }[];
  _count: { collaborations: number; outreachTargets: number };
};

type ContactOption = {
  id: string;
  prenom: string | null;
  nom: string;
  email: string | null;
  poste: string | null;
  principal: boolean;
  marque: MarqueOption;
  outreachStatus: TargetStatus | null;
};

/**
 * Une ligne du formulaire multi-contacts : une marque (existante ou nouvelle)
 * + un contact. Permet d'ajouter d'un coup plusieurs contacts répartis sur
 * plusieurs marques différentes (ex. Unilever → Dove, Axe, Ben & Jerry's…).
 */
type ClientLine = {
  key: string;
  selectedMarque: MarqueOption | null;
  createMode: boolean;
  query: string;
  selectedContactId: string | null;
  firstname: string;
  lastname: string;
  email: string;
  poste: string;
  language: "fr" | "en" | null;
  error: string | null;
};

function makeClientLine(marque: MarqueOption | null = null): ClientLine {
  return {
    key: Math.random().toString(36).slice(2),
    selectedMarque: marque,
    createMode: false,
    query: "",
    selectedContactId: null,
    firstname: "",
    lastname: "",
    email: "",
    poste: "",
    language: null,
    error: null,
  };
}

function isClientLineComplete(line: ClientLine): boolean {
  const companyChosen =
    Boolean(line.selectedMarque) || (line.createMode && line.query.trim().length > 0);
  return Boolean(
    companyChosen && line.firstname.trim() && line.email.trim() && line.language !== null
  );
}

/**
 * Éditeur d'une ligne (marque + contact). Recherche CRM débouncée locale à la
 * ligne, sélection/création de marque, pré-remplissage depuis un contact existant.
 */
function ClientLineEditor({
  line,
  index,
  canRemove,
  onChange,
  onRemove,
  onAddContactSameMarque,
}: {
  line: ClientLine;
  index: number;
  canRemove: boolean;
  onChange: (patch: Partial<ClientLine>) => void;
  onRemove: () => void;
  onAddContactSameMarque: () => void;
}) {
  const [options, setOptions] = useState<MarqueOption[]>([]);
  const [contactOptions, setContactOptions] = useState<ContactOption[]>([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (line.selectedMarque || line.createMode) return;
    const q = line.query.trim();
    if (q.length < 2) {
      setOptions([]);
      setContactOptions([]);
      return;
    }
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(outreachApi(`/marques?q=${encodeURIComponent(q)}`));
        const data = await res.json();
        if (res.ok) {
          setOptions(data.marques || []);
          setContactOptions(data.contacts || []);
        }
      } finally {
        setSearching(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [line.query, line.selectedMarque, line.createMode]);

  const pickContact = (c: MarqueOption["contacts"][number]) =>
    onChange({
      selectedContactId: c.id,
      firstname: c.prenom || "",
      lastname: c.prenom ? c.nom : "",
      email: c.email || "",
      poste: c.poste || "",
    });

  const clearContact = () =>
    onChange({ selectedContactId: null, firstname: "", lastname: "", email: "", poste: "" });

  const resetMarque = () => {
    onChange({
      selectedMarque: null,
      createMode: false,
      query: "",
      selectedContactId: null,
      firstname: "",
      lastname: "",
      email: "",
      poste: "",
    });
    setOptions([]);
    setContactOptions([]);
  };

  /** Résultat « personne » : sélectionne sa marque + pré-remplit le contact */
  const pickContactOption = (c: ContactOption) => {
    onChange({
      selectedMarque: c.marque,
      selectedContactId: c.id,
      firstname: c.prenom || "",
      lastname: c.prenom ? c.nom : "",
      email: c.email || "",
      poste: c.poste || "",
    });
    setOptions([]);
    setContactOptions([]);
  };

  const companyChosen =
    Boolean(line.selectedMarque) || (line.createMode && line.query.trim());

  return (
    <div
      className="rounded-2xl border p-4 space-y-4"
      style={{ borderColor: "#EDE7DF", backgroundColor: "#FDFBF8" }}
    >
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold uppercase tracking-wide" style={{ color: LICORICE }}>
          Contact {index + 1}
        </span>
        {canRemove && (
          <button
            onClick={onRemove}
            className="text-xs text-gray-400 hover:text-gray-700 inline-flex items-center gap-1"
          >
            <X className="w-3.5 h-3.5" />
            Retirer
          </button>
        )}
      </div>

      {line.error && (
        <div
          className="rounded-lg border px-3 py-2 text-xs"
          style={{ borderColor: "#F0C9C9", backgroundColor: "#FDF3F3", color: "#B23B3B" }}
        >
          {line.error}
        </div>
      )}

      {/* ---------- Étape 1 : la boîte ---------- */}
      <div>
        <label className="block text-xs font-semibold uppercase tracking-wide mb-2" style={{ color: OLD_ROSE }}>
          1. La boîte
        </label>

        {line.selectedMarque ? (
              <div className="flex items-center justify-between rounded-xl border px-4 py-3" style={{ borderColor: TEA_GREEN, backgroundColor: "#F8FCEF" }}>
                <div>
                  <div className="text-sm font-semibold" style={{ color: LICORICE }}>
                    {line.selectedMarque.nom}
                    {line.selectedMarque.parent && (
                      <span className="ml-1.5 font-normal text-gray-400">
                        ({line.selectedMarque.parent.nom})
                      </span>
                    )}
                  </div>
              <div className="text-xs text-gray-500 mt-0.5">
                {[line.selectedMarque.secteur, line.selectedMarque.ville].filter(Boolean).join(" · ") || "Fiche CRM existante"}
                {line.selectedMarque._count.collaborations > 0 &&
                  ` · ${line.selectedMarque._count.collaborations} collab${line.selectedMarque._count.collaborations > 1 ? "s" : ""}`}
              </div>
            </div>
            <button onClick={resetMarque} className="text-xs text-gray-500 hover:text-gray-800 underline">
              Changer
            </button>
          </div>
        ) : line.createMode ? (
          <div className="flex items-center justify-between rounded-xl border px-4 py-3" style={{ borderColor: "#E5E0DA", backgroundColor: "#FBF8F4" }}>
            <div>
              <div className="text-sm font-semibold" style={{ color: LICORICE }}>
                {line.query.trim() || "—"}
              </div>
              <div className="text-xs text-gray-500 mt-0.5">
                Nouvelle marque — sera créée dans le CRM
              </div>
            </div>
            <button onClick={resetMarque} className="text-xs text-gray-500 hover:text-gray-800 underline">
              Changer
            </button>
          </div>
        ) : (
          <div className="relative">
            <input
              value={line.query}
              onChange={(e) => onChange({ query: e.target.value })}
              autoFocus={index === 0}
              className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2"
              style={{ borderColor: "#E5E0DA" }}
              placeholder="Rechercher une marque ou une personne… (ex. Dove, Marie, marie@dove.com)"
            />
            {searching && (
              <Loader2 className="w-4 h-4 animate-spin absolute right-3 top-2.5 text-gray-300" />
            )}
            {line.query.trim().length >= 2 && (
              <div className="mt-2 rounded-xl border overflow-hidden" style={{ borderColor: "#EDE7DF" }}>
                {options.length > 0 && (
                  <div className="px-4 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-gray-400 bg-gray-50">
                    Marques
                  </div>
                )}
                {options.map((m) => (
                  <button
                    key={m.id}
                    onClick={() => {
                      onChange({ selectedMarque: m });
                      setOptions([]);
                      setContactOptions([]);
                    }}
                    className="w-full text-left px-4 py-2.5 hover:bg-gray-50 transition flex items-center justify-between gap-2 border-t"
                    style={{ borderColor: "#F5F1EB" }}
                  >
                        <div>
                          <div className="text-sm font-medium" style={{ color: LICORICE }}>
                            {m.nom}
                            {m.parent && (
                              <span className="ml-1.5 font-normal text-gray-400">
                                ({m.parent.nom})
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-gray-400">
                            {[m.secteur, m.ville].filter(Boolean).join(" · ") || "—"}
                            {m.contacts.length > 0 &&
                              ` · ${m.contacts.length} contact${m.contacts.length > 1 ? "s" : ""}`}
                          </div>
                        </div>
                    {m._count.outreachTargets > 0 && (
                      <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded-full font-medium" style={{ backgroundColor: OLD_LACE, color: LICORICE }}>
                        Déjà en cycle
                      </span>
                    )}
                  </button>
                ))}
                {contactOptions.length > 0 && (
                  <div className="px-4 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-gray-400 bg-gray-50">
                    Personnes
                  </div>
                )}
                {contactOptions.map((c) => {
                  const alreadyTracked = Boolean(c.outreachStatus);
                  return (
                    <button
                      key={c.id}
                      onClick={() => !alreadyTracked && pickContactOption(c)}
                      disabled={alreadyTracked}
                      className="w-full text-left px-4 py-2.5 transition flex items-center justify-between gap-2 border-t disabled:cursor-not-allowed disabled:opacity-60 hover:bg-gray-50"
                      style={{ borderColor: "#F5F1EB" }}
                      title={alreadyTracked ? "Ce contact est déjà suivi dans le cycle Outreach" : undefined}
                    >
                      <div>
                        <div className="text-sm font-medium" style={{ color: LICORICE }}>
                          {[c.prenom, c.prenom ? c.nom : null].filter(Boolean).join(" ") || c.nom}
                          <span className="ml-2 font-normal" style={{ color: OLD_ROSE }}>
                            {c.marque.nom}
                          </span>
                        </div>
                        <div className="text-xs text-gray-400">
                          {[c.email, c.poste].filter(Boolean).join(" · ") || "—"}
                        </div>
                      </div>
                      {alreadyTracked && (
                        <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded-full font-medium" style={{ backgroundColor: OLD_LACE, color: LICORICE }}>
                          Déjà en cycle
                        </span>
                      )}
                    </button>
                  );
                })}
                {!searching && options.length === 0 && contactOptions.length === 0 && (
                  <div className="px-4 py-2.5 text-xs text-gray-400 border-t" style={{ borderColor: "#F5F1EB" }}>
                    Aucun résultat dans le CRM pour « {line.query.trim()} »
                  </div>
                )}
                <button
                  onClick={() => onChange({ createMode: true })}
                  className="w-full text-left px-4 py-2.5 hover:bg-gray-50 transition text-sm flex items-center gap-2 border-t"
                  style={{ color: OLD_ROSE, borderColor: "#F5F1EB" }}
                >
                  <Plus className="w-3.5 h-3.5" />
                  Créer la marque « {line.query.trim()} »
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ---------- Étape 2 : le contact ---------- */}
      {companyChosen && (
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wide mb-2" style={{ color: OLD_ROSE }}>
            2. Le contact
          </label>

          {line.selectedMarque && line.selectedMarque.contacts.length > 0 && (
            <div className="mb-3">
              <p className="text-xs text-gray-500 mb-1.5">
                Contacts déjà dans le CRM — clique pour pré-remplir :
              </p>
              <div className="flex flex-wrap gap-1.5">
                {line.selectedMarque.contacts.map((c) => {
                  const active = line.selectedContactId === c.id;
                  return (
                    <button
                      key={c.id}
                      onClick={() => (active ? clearContact() : pickContact(c))}
                      className="px-2.5 py-1.5 rounded-lg border text-xs text-left transition"
                      style={
                        active
                          ? { borderColor: LICORICE, backgroundColor: LICORICE, color: "white" }
                          : { borderColor: "#E5E0DA", backgroundColor: "white", color: LICORICE }
                      }
                    >
                      <span className="font-medium">
                        {[c.prenom, c.prenom ? c.nom : null].filter(Boolean).join(" ") || c.nom}
                      </span>
                      {c.principal && <span className="ml-1">★</span>}
                      {c.email && (
                        <span className={active ? "block opacity-80" : "block text-gray-400"}>
                          {c.email}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Prénom *</label>
              <input
                value={line.firstname}
                onChange={(e) => onChange({ firstname: e.target.value })}
                className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2"
                style={{ borderColor: "#E5E0DA" }}
                placeholder="Marie"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Nom</label>
              <input
                value={line.lastname}
                onChange={(e) => onChange({ lastname: e.target.value })}
                className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2"
                style={{ borderColor: "#E5E0DA" }}
                placeholder="Dupont"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Email *</label>
              <input
                type="email"
                value={line.email}
                onChange={(e) => onChange({ email: e.target.value })}
                className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2"
                style={{ borderColor: "#E5E0DA" }}
                placeholder="marie@dove.com"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Poste</label>
              <input
                value={line.poste}
                onChange={(e) => onChange({ poste: e.target.value })}
                className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2"
                style={{ borderColor: "#E5E0DA" }}
                placeholder="Responsable influence"
              />
            </div>
          </div>
          <div className="mt-3">
            <label className="block text-xs font-medium text-gray-600 mb-1">
              Langue du client <span className="text-red-500">*</span>
            </label>
            <div className="flex gap-1.5">
              {(["fr", "en"] as const).map((lang) => {
                const active = line.language === lang;
                return (
                  <button
                    key={lang}
                    onClick={() => onChange({ language: lang })}
                    className="px-3 py-1.5 rounded-lg border text-xs font-medium transition"
                    style={
                      active
                        ? { borderColor: LICORICE, backgroundColor: LICORICE, color: "white" }
                        : { borderColor: "#E5E0DA", backgroundColor: "white", color: LICORICE }
                    }
                  >
                    {lang === "fr" ? "Français" : "English"}
                  </button>
                );
              })}
            </div>
            {line.language === null ? (
              <p className="text-xs mt-1" style={{ color: OLD_ROSE }}>
                Choix obligatoire : indique si le client parle français ou anglais.
              </p>
            ) : (
              <p className="text-xs text-gray-400 mt-1">
                Le mail et la relance auto J+3 partiront dans cette langue.
              </p>
            )}
          </div>

          {line.selectedMarque && (
            <button
              onClick={onAddContactSameMarque}
              className="mt-3 text-xs font-medium inline-flex items-center gap-1.5 hover:underline"
              style={{ color: OLD_ROSE }}
            >
              <Plus className="w-3.5 h-3.5" />
              Ajouter un autre contact chez {line.selectedMarque.nom}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function AddClientModal({
  senderAccounts,
  allowSenderChoice,
  onClose,
  onAdded,
  onRefresh,
  onError,
}: {
  senderAccounts: SenderAccount[];
  /** Choix de la boîte d'envoi réservé à l'ADMIN — sinon tout part de Leyna. */
  allowSenderChoice: boolean;
  onClose: () => void;
  /** Succès complet : nombre de contacts ajoutés (ferme le modal). */
  onAdded: (count: number) => void;
  /** Succès partiel : recharge la liste sans fermer le modal. */
  onRefresh: () => void;
  onError: (message: string) => void;
}) {
  const [lines, setLines] = useState<ClientLine[]>(() => [makeClientLine()]);
  const [fromEmail, setFromEmail] = useState("");
  const [saving, setSaving] = useState(false);

  const updateLine = (key: string, patch: Partial<ClientLine>) =>
    setLines((prev) =>
      prev.map((l) => {
        if (l.key !== key) return l;
        const next = { ...l, ...patch };
        // Toute édition efface l'erreur affichée (sauf si le patch la fixe).
        if (patch.error === undefined) next.error = null;
        return next;
      })
    );

  const addLine = () => setLines((prev) => [...prev, makeClientLine()]);
  const addContactForMarque = (marque: MarqueOption) =>
    setLines((prev) => [...prev, makeClientLine(marque)]);
  const removeLine = (key: string) =>
    setLines((prev) => (prev.length > 1 ? prev.filter((l) => l.key !== key) : prev));

  const completeCount = lines.filter(isClientLineComplete).length;
  const canSubmit = !saving && lines.length > 0 && lines.every(isClientLineComplete);

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);

    // Envoi séquentiel : un contact récalcitrant (email en doublon…) ne bloque
    // pas les autres. On collecte le résultat ligne par ligne.
    const results: { key: string; ok: boolean; error?: string }[] = [];
    for (const line of lines) {
      try {
        const res = await fetch(outreachApi("/targets"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            marqueId: line.selectedMarque?.id || undefined,
            company: line.selectedMarque ? undefined : line.query.trim(),
            firstname: line.firstname,
            lastname: line.lastname,
            email: line.email,
            poste: line.poste,
            language: line.language,
            fromEmail: allowSenderChoice ? fromEmail || undefined : undefined,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Erreur");
        results.push({ key: line.key, ok: true });
      } catch (e) {
        results.push({ key: line.key, ok: false, error: e instanceof Error ? e.message : "Erreur" });
      }
    }

    const okCount = results.filter((r) => r.ok).length;
    const failed = results.filter((r) => !r.ok);

    if (failed.length === 0) {
      onAdded(okCount);
      return;
    }

    // Succès partiel : on ne garde que les lignes en échec, avec leur message.
    const failedKeys = new Set(failed.map((f) => f.key));
    setLines((prev) =>
      prev
        .filter((l) => failedKeys.has(l.key))
        .map((l) => ({ ...l, error: failed.find((f) => f.key === l.key)?.error || "Erreur" }))
    );
    setSaving(false);
    if (okCount > 0) {
      onRefresh();
      onError(
        `${okCount} contact${okCount > 1 ? "s" : ""} ajouté${okCount > 1 ? "s" : ""} au cycle. ${failed.length} en échec — voir ci-dessous.`
      );
    } else {
      onError(failed[0].error || "Erreur");
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4">
      <div className="w-full max-w-2xl max-h-[100dvh] sm:max-h-[90vh] overflow-y-auto rounded-none sm:rounded-2xl bg-white shadow-xl">
        <div className="flex items-start justify-between gap-2 px-4 sm:px-5 py-4 border-b sticky top-0 bg-white rounded-t-2xl z-10" style={{ borderColor: "#F0EBE4" }}>
          <div>
            <h2 className="font-semibold" style={{ color: LICORICE }}>
              Nouveaux clients
            </h2>
            <p className="text-xs text-gray-400 mt-0.5">
              Ajoute plusieurs contacts d&apos;un coup, chacun rattaché à sa marque
              (ex. Unilever → Dove, Axe, Ben &amp; Jerry&apos;s…).
            </p>
          </div>
          <button onClick={onClose} className="p-1 rounded hover:bg-gray-100">
            <X className="w-4 h-4 text-gray-400" />
          </button>
        </div>

        <div className="px-5 py-4 space-y-4">
          {lines.map((line, i) => (
            <ClientLineEditor
              key={line.key}
              line={line}
              index={i}
              canRemove={lines.length > 1}
              onChange={(patch) => updateLine(line.key, patch)}
              onRemove={() => removeLine(line.key)}
              onAddContactSameMarque={() =>
                line.selectedMarque && addContactForMarque(line.selectedMarque)
              }
            />
          ))}

          <button
            onClick={addLine}
            className="w-full rounded-xl border border-dashed px-4 py-3 text-sm font-medium inline-flex items-center justify-center gap-2 hover:bg-gray-50 transition"
            style={{ borderColor: "#D8D0C6", color: OLD_ROSE }}
          >
            <Plus className="w-4 h-4" />
            Ajouter un contact / une marque
          </button>

          <p className="text-xs text-gray-400">
            Un nouveau contact est ajouté à la fiche marque s&apos;il n&apos;existe pas déjà
            (dédoublonnage par email).
          </p>

          {/* Boîte d'envoi (ADMIN) — commune à tous les contacts ajoutés */}
          {allowSenderChoice && senderAccounts.length > 1 && (
            <div className="pt-1">
              <label className="block text-xs font-semibold uppercase tracking-wide mb-2" style={{ color: OLD_ROSE }}>
                Boîte d&apos;envoi
              </label>
              <select
                value={fromEmail}
                onChange={(e) => setFromEmail(e.target.value)}
                className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2"
                style={{ borderColor: "#E5E0DA" }}
              >
                <option value="">Leyna (par défaut) — {DEFAULT_SENDER_EMAIL}</option>
                {senderAccounts
                  .filter((a) => a.email.toLowerCase() !== DEFAULT_SENDER_EMAIL)
                  .map((a) => (
                    <option key={a.email} value={a.email}>
                      {a.label} — {a.email}
                    </option>
                  ))}
              </select>
              <p className="text-xs text-gray-400 mt-1.5">
                Tout le cycle de ces clients (mails, relances, détection de réponses)
                partira de cette boîte.
              </p>
            </div>
          )}
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-2 px-4 sm:px-5 py-4 border-t sticky bottom-0 bg-white rounded-b-2xl" style={{ borderColor: "#F0EBE4" }}>
          <span className="text-xs text-gray-400">
            {completeCount} / {lines.length} prêt{completeCount > 1 ? "s" : ""}
          </span>
          <div className="flex gap-2">
            <button onClick={onClose} className="px-4 py-2 rounded-lg text-sm text-gray-600 hover:bg-gray-50">
              Annuler
            </button>
            <button
              onClick={submit}
              disabled={!canSubmit}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold text-white disabled:opacity-50"
              style={{ backgroundColor: LICORICE }}
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              Ajouter au cycle{completeCount > 1 ? ` (${completeCount})` : ""}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Modal : édition d'un client (nom, entreprise…)                      */
/* ------------------------------------------------------------------ */

function EditClientModal({
  target,
  senderAccounts,
  allowSenderChoice,
  onClose,
  onSaved,
  onError,
}: {
  target: Target;
  senderAccounts: SenderAccount[];
  /** Choix de la boîte d'envoi réservé à l'ADMIN — sinon tout part de Leyna. */
  allowSenderChoice: boolean;
  onClose: () => void;
  onSaved: () => void;
  onError: (message: string) => void;
}) {
  const [firstname, setFirstname] = useState(target.firstname);
  const [lastname, setLastname] = useState(target.lastname || "");
  const [email, setEmail] = useState(target.email);
  const [company, setCompany] = useState(target.company);
  const [language, setLanguage] = useState<"fr" | "en">(
    target.language === "en" ? "en" : "fr"
  );
  const [fromEmail, setFromEmail] = useState(
    (target.fromEmail || "").toLowerCase() === DEFAULT_SENDER_EMAIL
      ? ""
      : target.fromEmail || ""
  );
  const [saving, setSaving] = useState(false);

  const canSubmit = firstname.trim() && email.trim() && company.trim() && !saving;

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    try {
      const res = await fetch(
        outreachApiForPipeline(target.pipeline, `/targets/${target.id}`),
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "edit",
            firstname,
            lastname,
            email,
            company,
            language,
            // Sans le droit de choisir, on n'envoie pas le champ : la boîte
            // configurée par l'admin est conservée telle quelle.
            ...(allowSenderChoice ? { fromEmail: fromEmail || null } : {}),
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Erreur");
      onSaved();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Erreur");
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4">
      <div className="w-full max-w-md max-h-[100dvh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-white shadow-xl">
        <div className="flex items-start justify-between gap-2 px-4 sm:px-5 py-4 border-b" style={{ borderColor: "#F0EBE4" }}>
          <h2 className="font-semibold" style={{ color: LICORICE }}>
            Modifier le client
          </h2>
          <button onClick={onClose} className="p-1 rounded hover:bg-gray-100">
            <X className="w-4 h-4 text-gray-400" />
          </button>
        </div>
        <div className="px-5 py-4 space-y-3">
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">Marque / société *</label>
            <input
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2"
              style={{ borderColor: "#E5E0DA" }}
            />
            {company.trim() !== target.company && (
              <p className="text-xs text-gray-400 mt-1">
                Le client sera rattaché à cette marque (créée dans le CRM si besoin).
              </p>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Prénom *</label>
              <input
                value={firstname}
                onChange={(e) => setFirstname(e.target.value)}
                className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2"
                style={{ borderColor: "#E5E0DA" }}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Nom</label>
              <input
                value={lastname}
                onChange={(e) => setLastname(e.target.value)}
                className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2"
                style={{ borderColor: "#E5E0DA" }}
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">Email *</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2"
              style={{ borderColor: "#E5E0DA" }}
            />
            {email.trim().toLowerCase() !== target.email.toLowerCase() && (
              <p className="text-xs text-amber-600 mt-1">
                Attention : l&apos;historique des mails déjà envoyés reste lié à l&apos;ancien email.
              </p>
            )}
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">Langue du client</label>
            <div className="flex gap-1.5">
              {(["fr", "en"] as const).map((lang) => {
                const active = language === lang;
                return (
                  <button
                    key={lang}
                    onClick={() => setLanguage(lang)}
                    className="px-3 py-1.5 rounded-lg border text-xs font-medium transition"
                    style={
                      active
                        ? { borderColor: LICORICE, backgroundColor: LICORICE, color: "white" }
                        : { borderColor: "#E5E0DA", backgroundColor: "white", color: LICORICE }
                    }
                  >
                    {lang === "fr" ? "Français" : "English"}
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-gray-400 mt-1">
              La relance auto J+3 partira dans cette langue.
            </p>
          </div>
          {allowSenderChoice && senderAccounts.length > 1 && (
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Boîte d&apos;envoi</label>
              <select
                value={fromEmail}
                onChange={(e) => setFromEmail(e.target.value)}
                className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2"
                style={{ borderColor: "#E5E0DA" }}
              >
                <option value="">Leyna (par défaut) — {DEFAULT_SENDER_EMAIL}</option>
                {senderAccounts
                  .filter((a) => a.email.toLowerCase() !== DEFAULT_SENDER_EMAIL)
                  .map((a) => (
                    <option key={a.email} value={a.email}>
                      {a.label} — {a.email}
                    </option>
                  ))}
              </select>
              {(fromEmail || "").toLowerCase() !==
                ((target.fromEmail || "").toLowerCase() === DEFAULT_SENDER_EMAIL
                  ? ""
                  : (target.fromEmail || "").toLowerCase()) && (
                <p className="text-xs text-amber-600 mt-1">
                  Les prochains mails partiront de cette boîte. Les relances des mails
                  déjà envoyés restent sur l&apos;ancienne boîte (même fil Gmail).
                </p>
              )}
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 px-5 py-4 border-t" style={{ borderColor: "#F0EBE4" }}>
          <button onClick={onClose} className="px-4 py-2 rounded-lg text-sm text-gray-600 hover:bg-gray-50">
            Annuler
          </button>
          <button
            onClick={submit}
            disabled={!canSubmit}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold text-white disabled:opacity-50"
            style={{ backgroundColor: LICORICE }}
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            Enregistrer
          </button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Passer un client en agence (erreur de classement)                   */
/* ------------------------------------------------------------------ */

function ConvertToAgencyModal({
  target,
  onClose,
  onConverted,
  onError,
}: {
  target: Target;
  onClose: () => void;
  onConverted: (message: string) => void;
  onError: (message: string) => void;
}) {
  const [partners, setPartners] = useState<{ id: string; name: string; market: string }[]>([]);
  const [loadingPartners, setLoadingPartners] = useState(true);
  // "" = nouvelle agence, sinon id du Partner existant sélectionné.
  const [partnerId, setPartnerId] = useState("");
  const [newName, setNewName] = useState(target.company);
  const [newMarket, setNewMarket] = useState<"FR" | "BENELUX">("FR");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch("/api/partners/options")
      .then((r) => (r.ok ? r.json() : { partners: [] }))
      .then((d) => setPartners(Array.isArray(d.partners) ? d.partners : []))
      .catch(() => setPartners([]))
      .finally(() => setLoadingPartners(false));
  }, []);

  const canSubmit = !saving && (partnerId !== "" || newName.trim() !== "");

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/outreach/targets/${target.id}/convert-to-agency`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          partnerId
            ? { partnerId }
            : { agencyName: newName.trim(), market: newMarket }
        ),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Erreur lors de la conversion");
      onConverted(data.message || "Contact déplacé vers Prospection Agences.");
    } catch (error) {
      onError(error instanceof Error ? error.message : "Erreur lors de la conversion");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4">
      <div className="w-full max-w-md max-h-[100dvh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-white shadow-xl">
        <div className="flex items-start justify-between gap-2 px-4 sm:px-5 py-4 border-b" style={{ borderColor: "#F0EBE4" }}>
          <h2 className="font-semibold" style={{ color: LICORICE }}>
            Passer en agence
          </h2>
          <button onClick={onClose} className="p-1 rounded hover:bg-gray-100">
            <X className="w-4 h-4 text-gray-400" />
          </button>
        </div>
        <div className="px-5 py-4 space-y-3">
          <p className="text-sm text-gray-600">
            <strong style={{ color: LICORICE }}>
              {target.firstname} {target.lastname || ""}
            </strong>{" "}
            ({target.email}) sera sorti d&apos;Outreach Clients et suivi en{" "}
            <strong style={{ color: LICORICE }}>Prospection Agences</strong>. Son statut et son
            compteur de recontact sont conservés.
          </p>
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">Agence *</label>
            <select
              value={partnerId}
              onChange={(e) => setPartnerId(e.target.value)}
              className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 bg-white"
              style={{ borderColor: "#E5E0DA" }}
            >
              <option value="">➕ Nouvelle agence…</option>
              {partners.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.market === "BENELUX" ? " (Benelux)" : ""}
                </option>
              ))}
            </select>
            {loadingPartners && (
              <p className="text-xs text-gray-400 mt-1">Chargement des agences…</p>
            )}
          </div>
          {partnerId === "" && (
            <>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">
                  Nom de la nouvelle agence *
                </label>
                <input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Ex: WOO, Influence4You…"
                  className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2"
                  style={{ borderColor: "#E5E0DA" }}
                />
                <p className="text-xs text-gray-400 mt-1">
                  Une fiche agence (talent book inclus) sera créée. Si ce nom existe déjà, la
                  fiche existante sera réutilisée.
                </p>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Marché</label>
                <div className="flex gap-1.5">
                  {(["FR", "BENELUX"] as const).map((m) => {
                    const active = newMarket === m;
                    return (
                      <button
                        key={m}
                        onClick={() => setNewMarket(m)}
                        className="px-3 py-1.5 rounded-lg border text-xs font-medium transition"
                        style={
                          active
                            ? { borderColor: LICORICE, backgroundColor: LICORICE, color: "white" }
                            : { borderColor: "#E5E0DA", backgroundColor: "white", color: LICORICE }
                        }
                      >
                        {m === "FR" ? "France" : "Benelux"}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </div>
        <div className="flex justify-end gap-2 px-5 py-4 border-t" style={{ borderColor: "#F0EBE4" }}>
          <button onClick={onClose} className="px-4 py-2 rounded-lg text-sm text-gray-600 hover:bg-gray-50">
            Annuler
          </button>
          <button
            onClick={submit}
            disabled={!canSubmit}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold text-white disabled:opacity-50"
            style={{ backgroundColor: LICORICE }}
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            <Building2 className="w-4 h-4" />
            Passer en agence
          </button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Contact de carto en attente d'email                                 */
/* ------------------------------------------------------------------ */

function PendingContactRow({
  contact,
  busy,
  onAdd,
}: {
  contact: PendingContact;
  busy: boolean;
  onAdd: (email: string) => void;
}) {
  const [email, setEmail] = useState(contact.email || "");
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  return (
    <div className="px-4 py-2.5 flex flex-wrap items-center gap-3 border-b last:border-b-0" style={{ borderColor: "#F5F1EB" }}>
      <div className="min-w-[200px] flex-1">
        <div className="font-medium text-sm flex items-center gap-2" style={{ color: LICORICE }}>
          {[contact.prenom, contact.nom].filter(Boolean).join(" ")}
          <span
            className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase"
            style={
              contact.language === "en"
                ? { backgroundColor: "#1E3A8A", color: "#FFFFFF" }
                : { backgroundColor: OLD_LACE, color: LICORICE }
            }
            title={
              contact.language === "en"
                ? "Ce contact recevra le mail en anglais"
                : "Ce contact recevra le mail en français"
            }
          >
            {contact.language === "en" ? "🇬🇧 EN" : "🇫🇷 FR"}
          </span>
          {contact.emailLookupStatus === "QUEUED" && (
            <span
              className="px-1.5 py-0.5 rounded text-[10px] font-bold"
              style={{ backgroundColor: "#FEF3C7", color: "#92400E" }}
              title="En file enrichissement — emails à trouver"
            >
              Enrich.
            </span>
          )}
          {contact.priorite && (
            <span
              className="px-1.5 py-0.5 rounded text-[10px] font-bold"
              style={
                contact.priorite.toUpperCase() === "P1"
                  ? { backgroundColor: "#FDE8E8", color: "#B91C1C" }
                  : contact.priorite.toUpperCase() === "P2"
                    ? { backgroundColor: "#FFF7E8", color: "#8A6D1A" }
                    : { backgroundColor: "#F0F0F0", color: "#666" }
              }
            >
              {contact.priorite}
            </span>
          )}
          {contact.linkedinUrl && (
            <a
              href={contact.linkedinUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs font-normal underline"
              style={{ color: "#2563A8" }}
            >
              LinkedIn
            </a>
          )}
        </div>
        <div className="text-xs text-gray-500 mt-0.5 truncate max-w-[420px]">
          {[contact.poste, contact.perimetre, contact.localisation].filter(Boolean).join(" · ") || "—"}
        </div>
        {contact.coveredBrands && contact.coveredBrands.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 mt-1">
            {contact.coveredBrands.map((b) => (
              <span
                key={b}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium"
                style={{ backgroundColor: "#F5EBE0", color: LICORICE }}
              >
                <Building2 className="w-2.5 h-2.5" style={{ color: OLD_ROSE }} />
                {b}
              </span>
            ))}
            <span className="text-[10px] text-gray-400">({contact.company})</span>
          </div>
        )}
      </div>

      <div className="flex items-center gap-2 ml-auto">
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && valid && !busy) onAdd(email.trim().toLowerCase());
          }}
          placeholder="Note l'email…"
          className="w-56 px-3 py-1.5 rounded-lg border text-sm focus:outline-none focus:ring-2"
          style={{ borderColor: "#E5E0DA" }}
          disabled={busy}
        />
        <button
          onClick={() => onAdd(email.trim().toLowerCase())}
          disabled={!valid || busy}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-40"
          style={{ backgroundColor: LICORICE }}
          title="Enregistre l'email sur la fiche marque et lance le cycle de contact"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UserPlus className="w-3.5 h-3.5" />}
          Lancer
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Modal : import d'une cartographie (fichier Claude / Excel collé)    */
/* ------------------------------------------------------------------ */

type CartoParsedRow = {
  priorite: string;
  prenom: string;
  nom: string;
  poste: string;
  perimetre: string;
  localisation: string;
  linkedinUrl: string;
  email: string;
  /** Marque / sous-marque du contact (colonne « Marque » du fichier), sinon "". */
  marque: string;
};

/** Valeur de cellule ExcelJS → texte (gère liens, texte riche, formules). */
function excelCellToText(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") return value.replace(/[\t\r\n]+/g, " ").trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    const o = value as Record<string, unknown>;
    if (typeof o.hyperlink === "string") {
      const link = o.hyperlink;
      // Les emails sont souvent des liens mailto: dans Excel
      return link.startsWith("mailto:") ? link.slice(7) : link;
    }
    if (Array.isArray(o.richText)) {
      return (o.richText as { text?: string }[])
        .map((r) => r.text || "")
        .join("")
        .replace(/[\t\r\n]+/g, " ")
        .trim();
    }
    if (o.text != null) return excelCellToText(o.text);
    if (o.result != null) return excelCellToText(o.result);
  }
  return "";
}

/**
 * Lit un fichier de carto (.xlsx via ExcelJS, sinon texte .csv/.tsv) et le
 * convertit en texte tabulé pour le parseur commun.
 *
 * Convention multi-feuilles :
 * - Feuille 1 → influence (contacts carto) — lue ici
 * - Feuille 2 → AO / Appel d'offre — extraite côté API à l'import
 */
async function cartoFileToText(file: File): Promise<string> {
  if (/\.xlsx$/i.test(file.name)) {
    const ExcelJS = (await import("exceljs")).default;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await file.arrayBuffer());
    const worksheet = workbook.worksheets[0];
    if (!worksheet) throw new Error("Le fichier Excel ne contient aucune feuille.");

    const lines: string[] = [];
    worksheet.eachRow({ includeEmpty: true }, (row) => {
      const values = row.values as unknown[]; // index 1-based
      const cells: string[] = [];
      for (let col = 1; col < Math.max(values.length, 2); col++) {
        cells.push(excelCellToText(values[col]));
      }
      lines.push(cells.join("\t"));
    });
    return lines.join("\n");
  }
  if (/\.(xls|numbers)$/i.test(file.name)) {
    throw new Error(
      "Format non géré — enregistre le fichier en .xlsx ou .csv et réessaie."
    );
  }
  return file.text();
}

/**
 * Parse un tableau collé depuis Excel / Google Sheets (TSV) ou un CSV.
 * Détecte la ligne d'en-tête (Priorité, Prénom, Nom, Rôle, Périmètre,
 * Localisation, Statut, URL LinkedIn…) et propose le nom de la marque
 * depuis la ligne de titre (« Bonsoirs — Top Contacts Influence »).
 */
function parseCartoText(text: string): {
  rows: CartoParsedRow[];
  suggestedCompany: string;
  error: string | null;
} {
  const lines = text.split(/\r?\n/);
  const splitLine = (line: string): string[] =>
    line.includes("\t") ? line.split("\t") : line.split(";");

  const norm = (s: string) =>
    s
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim();

  let headerIdx = -1;
  let cols: Record<string, number> = {};
  for (let i = 0; i < lines.length; i++) {
    const cells = splitLine(lines[i]).map(norm);
    const prenomIdx = cells.findIndex((c) => c === "prenom" || c === "firstname" || c === "first name");
    const nomIdx = cells.findIndex((c) => c === "nom" || c === "lastname" || c === "last name");
    if (prenomIdx >= 0 && nomIdx >= 0) {
      headerIdx = i;
      cols = { prenom: prenomIdx, nom: nomIdx };
      cells.forEach((c, idx) => {
        if (c.startsWith("prior")) cols.priorite = idx;
        else if (c.includes("role") || c === "poste" || c === "titre") cols.poste = idx;
        else if (c.startsWith("perim")) cols.perimetre = idx;
        else if (c.startsWith("local")) cols.localisation = idx;
        else if (c.includes("linkedin")) cols.linkedinUrl = idx;
        else if (c.includes("mail")) cols.email = idx;
        // Colonne « Marque » / « Sous-marque » / « Brand » / « Enseigne »… :
        // permet de répartir les contacts d'un même fichier sur plusieurs
        // marques (ex. carto Unilever → Dove, Axe, Ben & Jerry's).
        else if (
          c.startsWith("marque") ||
          c.startsWith("sous-marque") ||
          c.startsWith("sous marque") ||
          c.startsWith("sousmarque") ||
          c === "brand" ||
          c === "enseigne" ||
          c === "societe" ||
          c === "entreprise"
        )
          cols.marque = idx;
      });
      break;
    }
  }

  if (headerIdx === -1) {
    return {
      rows: [],
      suggestedCompany: "",
      error:
        "Impossible de trouver la ligne d'en-tête (colonnes « Prénom » et « Nom »). Colle le tableau avec ses titres de colonnes.",
    };
  }

  // Nom de marque suggéré depuis le titre au-dessus du tableau
  let suggestedCompany = "";
  for (let i = 0; i < headerIdx; i++) {
    const first = splitLine(lines[i])[0]?.trim();
    if (first) {
      suggestedCompany = first.split(/—|–|-{2,}/)[0].trim();
      break;
    }
  }

  const cell = (cells: string[], key: string): string =>
    cols[key] !== undefined ? (cells[cols[key]] || "").trim() : "";

  const rows: CartoParsedRow[] = [];
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const cells = splitLine(lines[i]);
    const prenom = cell(cells, "prenom");
    const nom = cell(cells, "nom");
    if (!prenom && !nom) continue;
    rows.push({
      priorite: cell(cells, "priorite"),
      prenom,
      nom,
      poste: cell(cells, "poste"),
      perimetre: cell(cells, "perimetre"),
      localisation: cell(cells, "localisation"),
      linkedinUrl: cell(cells, "linkedinUrl"),
      email: cell(cells, "email"),
      marque: cell(cells, "marque"),
    });
  }

  return {
    rows,
    suggestedCompany,
    error: rows.length === 0 ? "Aucun contact trouvé sous la ligne d'en-tête." : null,
  };
}

/**
 * Champ marque d'une ligne d'import avec recherche CRM : au fur et à mesure de
 * la frappe, propose les marques existantes (pour éviter les doublons / fautes
 * de frappe) ; si rien ne correspond, indique que la marque sera créée.
 *
 * Le menu est rendu en `position: fixed` (coordonnées calculées depuis l'input)
 * pour ne pas être rogné par le conteneur scrollable de l'aperçu.
 */
function RowMarqueInput({
  value,
  placeholder,
  apiBase,
  onChange,
}: {
  value: string;
  placeholder: string;
  apiBase: string;
  onChange: (v: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [options, setOptions] = useState<MarqueOption[]>([]);
  const [searching, setSearching] = useState(false);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; width: number } | null>(null);

  const place = () => {
    const r = inputRef.current?.getBoundingClientRect();
    if (r) setCoords({ top: r.bottom + 4, left: r.left, width: r.width });
  };

  useEffect(() => {
    if (!open) return;
    const q = value.trim();
    if (q.length < 2) {
      setOptions([]);
      return;
    }
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`${apiBase}/marques?q=${encodeURIComponent(q)}`);
        const data = await res.json();
        if (res.ok) setOptions(data.marques || []);
      } finally {
        setSearching(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [value, open, apiBase]);

  const trimmed = value.trim();
  const exactMatch = options.some(
    (m) => m.nom.trim().toLowerCase() === trimmed.toLowerCase()
  );
  const showList = open && trimmed.length >= 2;

  return (
    <div className="relative flex-1 min-w-0">
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          place();
        }}
        onFocus={() => {
          setOpen(true);
          place();
        }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        placeholder={placeholder}
        className="w-full px-2 py-1 rounded-md border text-xs focus:outline-none focus:ring-2"
        style={{ borderColor: exactMatch ? TEA_GREEN : "#E5E0DA" }}
        title="Marque de ce contact — vide = marque par défaut ci-dessous"
      />
      {showList && coords && (
        <div
          className="fixed z-[60] rounded-md border bg-white shadow-lg max-h-44 overflow-y-auto"
          style={{ top: coords.top, left: coords.left, width: coords.width, borderColor: "#E5E0DA" }}
        >
          {searching && (
            <div className="px-2 py-1.5 text-xs text-gray-400 flex items-center gap-1.5">
              <Loader2 className="w-3 h-3 animate-spin" />
              Recherche…
            </div>
          )}
          {!searching &&
            options.map((m) => (
              <button
                key={m.id}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onChange(m.nom);
                  setOpen(false);
                }}
                className="w-full text-left px-2 py-1.5 text-xs hover:bg-gray-50 flex items-center justify-between gap-2"
              >
                <span className="font-medium truncate" style={{ color: LICORICE }}>
                  {m.nom}
                  {m.parent && (
                    <span className="ml-1.5 font-normal" style={{ color: OLD_ROSE }}>
                      ({m.parent.nom})
                    </span>
                  )}
                  {[m.secteur, m.ville].filter(Boolean).length > 0 && (
                    <span className="ml-1.5 font-normal text-gray-400">
                      {[m.secteur, m.ville].filter(Boolean).join(" · ")}
                    </span>
                  )}
                </span>
                <span
                  className="shrink-0 text-[10px] px-1.5 py-0.5 rounded-full font-medium"
                  style={{ backgroundColor: "#F8FCEF", color: LICORICE }}
                >
                  existe
                </span>
              </button>
            ))}
          {!searching && !exactMatch && (
            <div
              className="px-2 py-1.5 text-xs border-t"
              style={{ color: OLD_ROSE, borderColor: "#F5F1EB" }}
            >
              <Plus className="w-3 h-3 inline mr-1" />
              Nouvelle marque « {trimmed} » — sera créée
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ImportCartoModal({
  onClose,
  onImported,
  onError,
  defaultMarket,
}: {
  onClose: () => void;
  onImported: (company: string, created: number, skipped: number, addedToCycle: number) => void;
  onError: (message: string) => void;
  /** Marché présélectionné (= onglet actif de /outreach), ajustable dans la modale. */
  defaultMarket: Market;
}) {
  const [rawText, setRawText] = useState("");
  const [parsed, setParsed] = useState<CartoParsedRow[]>([]);
  const [parseError, setParseError] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileObj, setFileObj] = useState<File | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  // Marché de destination de l'import : FR ou BENELUX (tables séparées).
  const [importMarket, setImportMarket] = useState<Market>(defaultMarket);
  const importApi = (path: string): string =>
    `${importMarket === "BENELUX" ? "/api/benelux-outreach" : "/api/outreach"}${path}`;

  // Marque : recherche CRM (réutilise l'autocomplete du module)
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<MarqueOption[]>([]);
  const [searching, setSearching] = useState(false);
  const [selectedMarque, setSelectedMarque] = useState<MarqueOption | null>(null);
  const [createMode, setCreateMode] = useState(false);
  const [language, setLanguage] = useState<"fr" | "en" | null>(null);
  // Override de langue par contact (index → langue). Sinon on applique le
  // choix global ci-dessus à tous les contacts.
  const [rowLangs, setRowLangs] = useState<Record<number, "fr" | "en">>({});
  // Override de marché par contact (index → FR|BENELUX|BOTH). Sinon on applique
  // le marché par défaut (`importMarket`). « BOTH » = le contact est dupliqué
  // dans les deux fiches (FR + BENELUX) et prospecté dans chaque pipeline.
  const [rowMarkets, setRowMarkets] = useState<Record<number, RowMarket>>({});
  const marketForRow = (i: number): RowMarket => rowMarkets[i] ?? importMarket;
  // Override de marque par contact (index → nom de marque). Vide → le contact
  // est rattaché à la marque par défaut (section « La marque » ci-dessous).
  // Pré-rempli depuis la colonne « Marque » du fichier si elle existe.
  const [rowMarques, setRowMarques] = useState<Record<number, string>>({});
  const marqueForRow = (i: number): string =>
    rowMarques[i] ?? parsed[i]?.marque ?? "";
  // Mode multi-marques : le plus souvent un import = une seule marque, donc on
  // masque le champ marque par contact. On l'active pour les cas exceptionnels
  // (ex. Unilever → Dove, Axe…) ou automatiquement si le fichier a une colonne.
  const [multiMarque, setMultiMarque] = useState(false);
  const [saving, setSaving] = useState(false);

  // Marché par défaut (toggle d'en-tête) : l'appliquer remet à zéro les choix
  // par contact. « FR+BE » force tous les contacts dans les deux marchés. Si
  // l'annuaire change (FR ≠ BENELUX), on réinitialise aussi la sélection
  // d'entreprise pour ne pas rattacher au mauvais CRM.
  const applyMarketToAll = (m: RowMarket) => {
    if (m === "BOTH") {
      const all: Record<number, RowMarket> = {};
      parsed.forEach((_, i) => {
        all[i] = "BOTH";
      });
      setRowMarkets(all);
      return;
    }
    setRowMarkets({});
    if (m === importMarket) return;
    setImportMarket(m);
    setSelectedMarque(null);
    setCreateMode(false);
    setQuery("");
    setOptions([]);
  };

  useEffect(() => {
    if (selectedMarque || createMode) return;
    const q = query.trim();
    if (q.length < 2) {
      setOptions([]);
      return;
    }
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(importApi(`/marques?q=${encodeURIComponent(q)}`));
        const data = await res.json();
        if (res.ok) setOptions(data.marques || []);
      } finally {
        setSearching(false);
      }
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, selectedMarque, createMode, importMarket]);

  const handlePaste = (text: string, sourceFileName?: string) => {
    setRawText(text);
    setRowLangs({});
    setRowMarkets({});
    setRowMarques({});
    if (!text.trim()) {
      setParsed([]);
      setParseError(null);
      setMultiMarque(false);
      return;
    }
    const result = parseCartoText(text);
    setParsed(result.rows);
    setParseError(result.error);
    // Le fichier contient une colonne « Marque » → on active le multi-marques
    // pour afficher directement la répartition détectée.
    setMultiMarque(result.rows.some((r) => r.marque.trim().length > 0));
    // Pré-remplit la recherche marque depuis le titre du tableau, sinon
    // depuis le nom du fichier (« Bonsoirs - Top Contacts.xlsx » → Bonsoirs)
    const suggestion =
      result.suggestedCompany ||
      (sourceFileName
        ? sourceFileName
            .replace(/\.[^.]+$/, "")
            .split(/—|–|_|-/)[0]
            .trim()
        : "");
    if (suggestion && !selectedMarque && !query.trim()) {
      setQuery(suggestion);
    }
  };

  const handleFile = async (file: File | undefined | null) => {
    if (!file) return;
    setFileLoading(true);
    setParseError(null);
    try {
      const text = await cartoFileToText(file);
      setFileName(file.name);
      setFileObj(file);
      handlePaste(text, file.name);
    } catch (e) {
      setFileName(null);
      setFileObj(null);
      setParseError(e instanceof Error ? e.message : "Impossible de lire ce fichier.");
    } finally {
      setFileLoading(false);
    }
  };

  const companyChosen = Boolean(selectedMarque) || (createMode && query.trim());
  const canSubmit =
    companyChosen && parsed.length > 0 && language !== null && !saving;

  // Marque appliquée aux contacts sans marque propre (colonne / override vide).
  const defaultBrandName = selectedMarque?.nom ?? query.trim();

  /** Encode le fichier original en base64 pour le conserver sur la fiche marque. */
  const encodeFile = async (file: File): Promise<string> => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    return btoa(binary);
  };

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    try {
      const filePayload =
        fileObj && fileObj.size <= 10 * 1024 * 1024
          ? { name: fileObj.name, type: fileObj.type, base64: await encodeFile(fileObj) }
          : undefined;

      // Nom d'entreprise partagé entre les deux fiches (FR ≠ BENELUX) : on
      // rattache par id seulement dans le marché de l'annuaire sélectionné,
      // sinon on résout/crée la fiche par nom dans l'autre marché.
      const companyName = selectedMarque?.nom ?? query.trim();

      // Répartition des contacts par marché (toggle par ligne).
      const groups: Record<Market, (CartoParsedRow & { language: "fr" | "en" })[]> = {
        FR: [],
        BENELUX: [],
      };
      const defaultLang: "fr" | "en" = language ?? "fr";
      parsed.forEach((row, i) => {
        const mkt = marketForRow(i);
        // Marque du contact : override UI > colonne du fichier > marque par
        // défaut (résolue côté serveur si la valeur ligne est vide).
        const rowMarque = marqueForRow(i).trim();
        const enriched = { ...row, language: rowLangs[i] ?? defaultLang, marque: rowMarque };
        // « BOTH » : le contact est dupliqué dans les deux pipelines.
        if (mkt === "FR" || mkt === "BOTH") groups.FR.push(enriched);
        if (mkt === "BENELUX" || mkt === "BOTH") groups.BENELUX.push(enriched);
      });

      const apiFor = (m: Market) =>
        `${m === "BENELUX" ? "/api/benelux-outreach" : "/api/outreach"}/import-carto`;

      let totalCreated = 0;
      let totalSkipped = 0;
      let totalCycle = 0;

      for (const m of ["FR", "BENELUX"] as const) {
        const rows = groups[m];
        if (rows.length === 0) continue;
        const useSelectedId = Boolean(selectedMarque?.id) && m === importMarket;
        const res = await fetch(apiFor(m), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            marqueId: useSelectedId ? selectedMarque?.id : undefined,
            company: useSelectedId ? undefined : companyName,
            rows,
            language,
            // Le fichier original n'est stocké que sur la fiche du marché par défaut.
            file: m === importMarket ? filePayload : undefined,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Erreur d'import");
        totalCreated += data.created || 0;
        totalSkipped += data.skipped || 0;
        totalCycle += data.addedToCycle || 0;
      }

      onImported(companyName, totalCreated, totalSkipped, totalCycle);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Erreur d'import");
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4">
      <div className="w-full max-w-2xl max-h-[100dvh] sm:max-h-[90vh] overflow-y-auto rounded-none sm:rounded-2xl bg-white shadow-xl">
        <div className="flex items-start justify-between gap-2 px-4 sm:px-5 py-4 border-b sticky top-0 bg-white rounded-t-2xl z-10" style={{ borderColor: "#F0EBE4" }}>
          <h2 className="font-semibold flex items-center gap-2" style={{ color: LICORICE }}>
            <FileSpreadsheet className="w-4 h-4" style={{ color: "#3D8B40" }} />
            Importer une cartographie de contacts
          </h2>
          <button onClick={onClose} className="p-1 rounded hover:bg-gray-100">
            <X className="w-4 h-4 text-gray-400" />
          </button>
        </div>

        <div className="px-5 py-4 space-y-4">
          <p className="text-xs text-gray-500">
            Importe directement le fichier Excel généré par Claude (ou colle le tableau).
            Les contacts sont rattachés à la fiche entreprise — visible par toute
            l&apos;équipe — et apparaissent dans « À contacter » : il ne reste qu&apos;à
            noter l&apos;email de chacun pour lancer le cycle.
          </p>

          {/* ---------- 1. Le fichier ---------- */}
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wide mb-2" style={{ color: OLD_ROSE }}>
              1. Le fichier
            </label>

            <label
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                handleFile(e.dataTransfer.files?.[0]);
              }}
              className="flex flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed px-4 py-6 cursor-pointer transition"
              style={{
                borderColor: dragOver ? "#3D8B40" : fileName ? TEA_GREEN : "#E5E0DA",
                backgroundColor: dragOver ? "#F2FAF2" : fileName ? "#F8FCEF" : "#FBF8F4",
              }}
            >
              <input
                type="file"
                accept=".xlsx,.csv,.tsv,.txt"
                className="hidden"
                onChange={(e) => {
                  handleFile(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              {fileLoading ? (
                <Loader2 className="w-6 h-6 animate-spin" style={{ color: "#3D8B40" }} />
              ) : (
                <FileSpreadsheet className="w-6 h-6" style={{ color: "#3D8B40" }} />
              )}
              {fileName ? (
                <>
                  <span className="text-sm font-semibold" style={{ color: LICORICE }}>
                    {fileName}
                  </span>
                  <span className="text-xs text-gray-500">
                    Clique ou glisse un autre fichier pour remplacer
                  </span>
                </>
              ) : (
                <>
                  <span className="text-sm font-semibold" style={{ color: LICORICE }}>
                    Glisse le fichier ici, ou clique pour le choisir
                  </span>
                  <span className="text-xs text-gray-500">Excel (.xlsx) ou CSV</span>
                </>
              )}
            </label>

            <details className="mt-2">
              <summary className="text-xs text-gray-500 cursor-pointer select-none">
                …ou colle le tableau à la main
              </summary>
              <textarea
                value={rawText}
                onChange={(e) => {
                  setFileName(null);
                  setFileObj(null);
                  handlePaste(e.target.value);
                }}
                placeholder={"Colle ici le tableau…\nPriorité\tPrénom\tNom\tRôle\tPérimètre\tLocalisation\tStatut\tURL LinkedIn"}
                rows={5}
                className="w-full mt-2 px-3 py-2 rounded-xl border text-xs font-mono focus:outline-none focus:ring-2"
                style={{ borderColor: "#E5E0DA" }}
              />
            </details>

            {parseError && (rawText.trim() || fileName) && (
              <p className="text-xs text-red-600 mt-1">{parseError}</p>
            )}
            {parsed.length > 0 && (
              <div className="mt-2 rounded-xl border overflow-hidden" style={{ borderColor: "#E5E0DA" }}>
                <div className="px-3 py-2 border-b flex items-center justify-between gap-2" style={{ backgroundColor: "#FBF8F4", borderColor: "#F0EBE4" }}>
                  <span className="flex items-center gap-2">
                    <span className="text-xs font-semibold" style={{ color: LICORICE }}>
                      {parsed.length} contact{parsed.length > 1 ? "s" : ""} détecté{parsed.length > 1 ? "s" : ""}
                    </span>
                    {/* Cas exceptionnel (ex. Unilever) : répartir sur plusieurs
                        marques → affiche un champ marque par contact. */}
                    <button
                      type="button"
                      onClick={() => setMultiMarque((v) => !v)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border transition"
                      style={
                        multiMarque
                          ? { borderColor: LICORICE, backgroundColor: LICORICE, color: "white" }
                          : { borderColor: "#E5E0DA", backgroundColor: "white", color: OLD_ROSE }
                      }
                      title="Répartir les contacts sur plusieurs marques (ex. Unilever → Dove, Axe…)"
                    >
                      <Plus className="w-3 h-3" />
                      Plusieurs marques
                    </button>
                  </span>
                  {/* Marché par défaut : appliqué à tous, surchargeable par ligne. */}
                  <span className="flex items-center gap-1.5" title="Marché appliqué à tous les contacts (modifiable client par client ci-dessous)">
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                      Marché · tous
                    </span>
                    <span className="inline-flex rounded-md overflow-hidden border shrink-0" style={{ borderColor: "#E5E0DA" }}>
                      {(["FR", "BENELUX", "BOTH"] as const).map((m) => {
                        const noOverride = Object.keys(rowMarkets).length === 0;
                        const allBoth =
                          parsed.length > 0 &&
                          parsed.every((_, i) => marketForRow(i) === "BOTH");
                        const active =
                          m === "BOTH"
                            ? allBoth
                            : importMarket === m && noOverride;
                        return (
                          <button
                            key={m}
                            type="button"
                            onClick={() => applyMarketToAll(m)}
                            className="px-2 py-0.5 text-[10px] font-bold uppercase transition"
                            style={
                              active
                                ? { backgroundColor: LICORICE, color: "white" }
                                : { backgroundColor: "white", color: "#9CA3AF" }
                            }
                          >
                            {m === "FR" ? "🇫🇷 FR" : m === "BENELUX" ? "🇧🇪 BENELUX" : "🇫🇷🇧🇪 FR+BE"}
                          </button>
                        );
                      })}
                    </span>
                  </span>
                </div>
                <div className="max-h-44 overflow-y-auto divide-y" style={{ borderColor: "#F5F1EB" }}>
                  {parsed.map((row, i) => {
                    const rowLang = rowLangs[i] ?? language;
                    const rowMkt = marketForRow(i);
                    return (
                    <div key={i} className="px-3 py-1.5 text-xs">
                      <div className="flex items-center gap-2">
                      {row.priorite && (
                        <span className="px-1.5 py-0.5 rounded font-bold text-[10px] bg-gray-100 text-gray-600 shrink-0">
                          {row.priorite}
                        </span>
                      )}
                      <span className="font-medium shrink-0" style={{ color: LICORICE }}>
                        {row.prenom} {row.nom}
                      </span>
                      <span className="text-gray-500 truncate">{row.poste}</span>
                      <span className="ml-auto shrink-0 flex items-center gap-2">
                        {row.email ? (
                          <span className="font-medium" style={{ color: "#3D8B40" }} title="Email présent → entre directement dans « À contacter »">
                            {row.email}
                          </span>
                        ) : (
                          <span className="text-gray-400" title="Sans email : restera en attente, à compléter dans /outreach">
                            email à noter
                          </span>
                        )}
                        {row.linkedinUrl && (
                          <span style={{ color: "#2563A8" }}>LinkedIn ✓</span>
                        )}
                        <span
                          className="inline-flex rounded-md overflow-hidden border shrink-0"
                          style={{ borderColor: "#E5E0DA" }}
                          title="Langue de ce contact"
                        >
                          {(["fr", "en"] as const).map((lang) => {
                            const active = rowLang === lang;
                            return (
                              <button
                                key={lang}
                                type="button"
                                onClick={() =>
                                  setRowLangs((prev) => ({ ...prev, [i]: lang }))
                                }
                                className="px-1.5 py-0.5 text-[10px] font-bold uppercase transition"
                                style={
                                  active
                                    ? { backgroundColor: LICORICE, color: "white" }
                                    : { backgroundColor: "white", color: "#9CA3AF" }
                                }
                              >
                                {lang === "fr" ? "🇫🇷" : "🇬🇧"} {lang}
                              </button>
                            );
                          })}
                        </span>
                        <span
                          className="inline-flex rounded-md overflow-hidden border shrink-0"
                          style={{ borderColor: "#E5E0DA" }}
                          title="Marché de ce client : fiche FR, fiche BENELUX, ou les deux"
                        >
                          {(["FR", "BENELUX", "BOTH"] as const).map((m) => {
                            const active = rowMkt === m;
                            return (
                              <button
                                key={m}
                                type="button"
                                onClick={() =>
                                  setRowMarkets((prev) => ({ ...prev, [i]: m }))
                                }
                                className="px-1.5 py-0.5 text-[10px] font-bold uppercase transition"
                                style={
                                  active
                                    ? { backgroundColor: LICORICE, color: "white" }
                                    : { backgroundColor: "white", color: "#9CA3AF" }
                                }
                              >
                                {m === "FR" ? "🇫🇷 FR" : m === "BENELUX" ? "🇧🇪 BE" : "🇫🇷🇧🇪 FR+BE"}
                              </button>
                            );
                          })}
                        </span>
                      </span>
                      </div>
                      {multiMarque && (
                        <div className="mt-1 flex items-center gap-1.5">
                          <span className="text-[10px] font-semibold uppercase tracking-wide text-gray-400 shrink-0">
                            Marque
                          </span>
                          <RowMarqueInput
                            value={marqueForRow(i)}
                            placeholder={defaultBrandName || "Marque par défaut"}
                            apiBase={importMarket === "BENELUX" ? "/api/benelux-outreach" : "/api/outreach"}
                            onChange={(v) => setRowMarques((prev) => ({ ...prev, [i]: v }))}
                          />
                        </div>
                      )}
                    </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* ---------- 2. La marque par défaut ---------- */}
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wide mb-1" style={{ color: OLD_ROSE }}>
              2. {multiMarque ? "La marque par défaut" : "La marque"}
            </label>
            <p className="text-xs text-gray-400 mb-2">
              {multiMarque
                ? "Marque appliquée aux contacts dont la marque n'est pas précisée ci-dessus. Le fichier est archivé sur cette fiche."
                : "Tous les contacts sont rattachés à cette marque. Cas exceptionnel de plusieurs marques (ex. Unilever) : active « Plusieurs marques » ci-dessus."}
            </p>
            {selectedMarque ? (
              <div className="flex items-center justify-between rounded-xl border px-4 py-3" style={{ borderColor: TEA_GREEN, backgroundColor: "#F8FCEF" }}>
                <div>
                  <div className="text-sm font-semibold" style={{ color: LICORICE }}>
                    {selectedMarque.nom}
                  </div>
                  <div className="text-xs text-gray-500 mt-0.5">
                    {[selectedMarque.secteur, selectedMarque.ville].filter(Boolean).join(" · ") || "Fiche CRM existante"}
                  </div>
                </div>
                <button
                  onClick={() => {
                    setSelectedMarque(null);
                    setCreateMode(false);
                  }}
                  className="text-xs text-gray-500 hover:text-gray-800 underline"
                >
                  Changer
                </button>
              </div>
            ) : createMode ? (
              <div className="flex items-center justify-between rounded-xl border px-4 py-3" style={{ borderColor: "#E5E0DA", backgroundColor: "#FBF8F4" }}>
                <div>
                  <div className="text-sm font-semibold" style={{ color: LICORICE }}>
                    {query.trim() || "—"}
                  </div>
                  <div className="text-xs text-gray-500 mt-0.5">Nouvelle marque — sera créée dans le CRM</div>
                </div>
                <button onClick={() => setCreateMode(false)} className="text-xs text-gray-500 hover:text-gray-800 underline">
                  Changer
                </button>
              </div>
            ) : (
              <div className="relative">
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Cherche la marque dans le CRM…"
                  className="w-full px-3 py-2 rounded-xl border text-sm focus:outline-none focus:ring-2"
                  style={{ borderColor: "#E5E0DA" }}
                />
                {searching && (
                  <Loader2 className="w-4 h-4 animate-spin absolute right-3 top-2.5 text-gray-400" />
                )}
                {query.trim().length >= 2 && !searching && (
                  <div className="mt-1.5 rounded-xl border divide-y overflow-hidden" style={{ borderColor: "#E5E0DA" }}>
                    {options.map((m) => (
                      <button
                        key={m.id}
                        onClick={() => setSelectedMarque(m)}
                        className="w-full text-left px-3 py-2 text-sm hover:bg-gray-50 flex items-center justify-between"
                      >
                        <span className="font-medium" style={{ color: LICORICE }}>
                          {m.nom}
                        </span>
                        <span className="text-xs text-gray-400">
                          {[m.secteur, m.ville].filter(Boolean).join(" · ")}
                        </span>
                      </button>
                    ))}
                    <button
                      onClick={() => setCreateMode(true)}
                      className="w-full text-left px-3 py-2 text-sm hover:bg-gray-50 flex items-center gap-2"
                      style={{ color: OLD_ROSE }}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Créer « {query.trim()} »
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* ---------- 3. La langue du client ---------- */}
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wide mb-2" style={{ color: OLD_ROSE }}>
              3. Langue des contacts <span className="text-red-500">*</span>
            </label>
            <div className="flex gap-1.5">
              {(["fr", "en"] as const).map((lang) => {
                const active = language === lang;
                return (
                  <button
                    key={lang}
                    onClick={() => {
                      setLanguage(lang);
                      // « Appliquer à tous » : on efface les choix individuels.
                      setRowLangs({});
                    }}
                    className="px-3 py-1.5 rounded-lg border text-xs font-medium transition"
                    style={
                      active
                        ? { borderColor: LICORICE, backgroundColor: LICORICE, color: "white" }
                        : { borderColor: "#E5E0DA", backgroundColor: "white", color: LICORICE }
                    }
                  >
                    {lang === "fr" ? "Tous en français" : "Tous en anglais"}
                  </button>
                );
              })}
            </div>
            {language === null ? (
              <p className="text-xs mt-1" style={{ color: OLD_ROSE }}>
                Choix obligatoire : applique une langue à tous, puis ajuste contact par
                contact dans la liste ci-dessus si certains parlent l&apos;autre langue.
              </p>
            ) : (
              <p className="text-xs text-gray-400 mt-1">
                Langue appliquée à tous par défaut — modifiable individuellement (boutons
                🇫🇷/🇬🇧 sur chaque contact). Mails et relances auto adaptés.
              </p>
            )}
          </div>
        </div>

        <div className="flex justify-end gap-2 px-5 py-4 border-t sticky bottom-0 bg-white rounded-b-2xl" style={{ borderColor: "#F0EBE4" }}>
          <button onClick={onClose} className="px-4 py-2 rounded-lg text-sm text-gray-600 hover:bg-gray-50">
            Annuler
          </button>
          <button
            onClick={submit}
            disabled={!canSubmit}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold text-white disabled:opacity-50"
            style={{ backgroundColor: LICORICE }}
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            Importer {parsed.length > 0 ? `${parsed.length} contact${parsed.length > 1 ? "s" : ""}` : ""}
          </button>
        </div>
      </div>
    </div>
  );
}
