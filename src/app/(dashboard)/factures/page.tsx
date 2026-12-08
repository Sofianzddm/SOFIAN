"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useSession } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  FileText,
  Download,
  Search,
  ChevronDown,
  ChevronRight,
  Plus,
  X,
  Loader2,
  Send,
  Check,
  Trash2,
  FileCheck,
  AlertTriangle,
  Clock,
  Mail,
  Bell,
  Languages,
  Eye,
  EyeOff,
} from "lucide-react";
import { formatMontant } from "@/lib/devises";

// Types
type TabType = "invoices" | "quotes" | "relances" | "avoirs";
type PeriodType = "3m" | "6m" | "year" | "jan-oct" | "jan-nov" | "all";

/** Statuts masqués par défaut (factures / avoirs) — visibles via le bouton dédié */
const HIDDEN_DOC_STATUTS = new Set(["BROUILLON", "ANNULE"]);
/** Idem pour les devis (Quote status) */
const HIDDEN_QUOTE_STATUSES = new Set(["DRAFT", "CANCELLED"]);

/** Plage de dates pour le filtre période. `to` exclusif (null = pas de borne haute). */
function getPeriodRange(period: PeriodType, now = new Date()): { from: Date | null; to: Date | null } {
  const y = now.getFullYear();
  if (period === "all") return { from: null, to: null };
  if (period === "3m") return { from: new Date(y, now.getMonth() - 3, 1), to: null };
  if (period === "6m") return { from: new Date(y, now.getMonth() - 6, 1), to: null };
  if (period === "jan-oct") return { from: new Date(y, 0, 1), to: new Date(y, 10, 1) }; // 1 jan → 31 oct
  if (period === "jan-nov") return { from: new Date(y, 0, 1), to: new Date(y, 11, 1) }; // 1 jan → 30 nov
  // year
  return { from: new Date(y, 0, 1), to: null };
}

function inPeriodRange(dateValue: string | null | undefined, period: PeriodType, now = new Date()): boolean {
  if (period === "all") return true;
  if (!dateValue) return false;
  const d = new Date(dateValue);
  if (Number.isNaN(d.getTime())) return false;
  const { from, to } = getPeriodRange(period, now);
  if (from && d < from) return false;
  if (to && d >= to) return false;
  return true;
}

function toMonthKey(dateValue: string | null | undefined): string | null {
  if (!dateValue) return null;
  const d = new Date(dateValue);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 7);
}

function formatMonthLabel(monthKey: string): string {
  const [year, month] = monthKey.split("-").map(Number);
  return new Intl.DateTimeFormat("fr-FR", { month: "long", year: "numeric" }).format(new Date(year, month - 1, 1));
}

interface RelanceHistoryEntry {
  level: 1 | 2 | 3;
  sentAt: string;
  sentTo: string | null;
  sentBy: { id: string; prenom: string; nom: string } | null;
}

interface DocumentInfo {
  id: string;
  reference: string;
  type: "DEVIS" | "FACTURE" | "AVOIR";
  statut: string;
  titre?: string | null;
  clientNom?: string | null;
  clientEmail?: string | null;
  montantHT: number;
  montantTTC: number;
  devise?: string;
  dateDocument?: string | null;
  dateEmission: string | null;
  dateEcheance: string | null;
  createdAt: string;
  relance1SentAt?: string | null;
  relance2SentAt?: string | null;
  relance3SentAt?: string | null;
  relanceHistory?: RelanceHistoryEntry[];
  lastRelance?: RelanceHistoryEntry | null;
  relanceDestinataire?: string | null;
  collaboration: {
    id: string;
    reference: string;
    talent: { id: string; prenom: string; nom: string };
    marque: { id: string; nom: string };
    marqueContact: { id: string; prenom: string; nom: string; email?: string | null } | null;
  } | null;
}

interface AvoirInfo {
  id: string;
  reference: string;
  type: string;
  statut: string;
  titre?: string | null;
  clientNom?: string | null;
  montantHT: number;
  montantTTC: number;
  devise?: string;
  dateEmission: string | null;
  dateDocument: string | null;
  createdAt: string;
  collaboration: {
    id: string;
    reference: string;
    talent: { id: string; prenom: string; nom: string };
    marque: { id: string; nom: string } | null;
  } | null;
}

interface QuoteInfo {
  id: string;
  reference: string;
  object: string;
  issueDate: string;
  validUntil: string;
  totalHT: number;
  totalTTC: number;
  currency: string;
  status: string;
  marque: { id: string; nom: string };
  marqueContact: { id: string; prenom: string; nom: string } | null;
  talent: { id: string; prenom: string; nom: string } | null;
  collaboration: { id: string; reference: string } | null;
}

interface Stats {
  facturesEnRetard: number;
  facturesEnAttente: number;
}

interface QuoteStats {
  enAttente: number;
  expire: number;
}

// Accès page Factures : ADMIN, Head of Sales, Account Manager (collabs assignées)
const ROLES_FACTURES = ["ADMIN", "HEAD_OF_SALES", "BUSINESS_DEVELOPER", "CM"];
const QUOTE_STATUS_VALUES = ["DRAFT", "REGISTERED", "SENT", "VIEWED", "ACCEPTED", "DECLINED", "EXPIRED", "INVOICED", "CANCELLED"];
// Mapping StatutDocument (Document DEVIS) → status affiché dans l’onglet Devis
const DOC_STATUT_TO_QUOTE_STATUS: Record<string, string> = {
  BROUILLON: "DRAFT",
  VALIDE: "REGISTERED",
  ENVOYE: "SENT",
  REFUSE: "DECLINED",
  ANNULE: "CANCELLED",
  PAYE: "INVOICED",
};
function documentToQuoteInfo(d: {
  id: string;
  reference: string;
  titre?: string | null;
  statut: string;
  dateEmission: string | null;
  dateEcheance: string | null;
  montantHT: unknown;
  montantTTC: unknown;
  devise?: string | null;
  collaboration?: {
    id: string;
    reference: string;
    talent?: { id: string; prenom: string; nom: string };
    marque?: { id: string; nom: string };
    marqueContact?: { id: string; prenom: string; nom: string } | null;
  } | null;
}): QuoteInfo {
  const issueDate = d.dateEmission ?? new Date().toISOString();
  const issue = new Date(issueDate);
  const validUntil = d.dateEcheance
    ? new Date(d.dateEcheance).toISOString()
    : new Date(issue.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
  return {
    id: d.id,
    reference: d.reference,
    object: d.titre || d.reference,
    issueDate,
    validUntil,
    totalHT: Number(d.montantHT ?? 0),
    totalTTC: Number(d.montantTTC ?? 0),
    currency: (d.devise || "EUR").toUpperCase(),
    status: DOC_STATUT_TO_QUOTE_STATUS[d.statut] ?? "DRAFT",
    marque: d.collaboration?.marque ?? { id: "", nom: "-" },
    marqueContact: d.collaboration?.marqueContact ?? null,
    talent: d.collaboration?.talent ?? null,
    collaboration: d.collaboration ? { id: d.collaboration.id, reference: d.collaboration.reference } : null,
  };
}
const PERIOD_OPTIONS: { value: PeriodType; label: string }[] = [
  { value: "3m", label: "3 mois" },
  { value: "6m", label: "6 mois" },
  { value: "jan-oct", label: "Janvier → Octobre" },
  { value: "jan-nov", label: "Janvier → Novembre" },
  { value: "year", label: "Cette année" },
  { value: "all", label: "Tout" },
];
const PER_PAGE_OPTIONS = [10, 25, 50];

function useDebounce<T>(value: T, delay: number): T {
  const [debouncedValue, setDebouncedValue] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebouncedValue(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return debouncedValue;
}

export default function FacturesPage() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const searchParams = useSearchParams();

  const tabParam = searchParams.get("tab");
  const tab = (tabParam === "quotes"
    ? "quotes"
    : tabParam === "relances"
    ? "relances"
    : tabParam === "avoirs"
    ? "avoirs"
    : "invoices") as TabType;
  const setTab = useCallback(
    (t: TabType) => {
      const u = new URLSearchParams(searchParams.toString());
      u.set("tab", t);
      router.replace(`/factures?${u.toString()}`);
    },
    [router, searchParams]
  );

  const [searchInput, setSearchInput] = useState(searchParams.get("search") || "");
  const debouncedSearch = useDebounce(searchInput, 300);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [period, setPeriod] = useState<PeriodType>((searchParams.get("period") as PeriodType) || "all");
  const [monthFilter, setMonthFilter] = useState(searchParams.get("month") || "all");
  const [statutFilter, setStatutFilter] = useState(searchParams.get("statut") || "all");
  /** false = masque brouillons & annulés (défaut à l'ouverture) */
  const [showBrouillonsAnnules, setShowBrouillonsAnnules] = useState(
    searchParams.get("inactifs") === "1" ||
      searchParams.get("statut") === "BROUILLON" ||
      searchParams.get("statut") === "ANNULE" ||
      searchParams.get("statut") === "DRAFT" ||
      searchParams.get("statut") === "CANCELLED"
  );
  /** false = masque les factures EXT-* (Evoliz / externes) par défaut */
  const [showExternes, setShowExternes] = useState(searchParams.get("ext") === "1");
  const [page, setPage] = useState(Number(searchParams.get("page")) || 1);
  const [perPage, setPerPage] = useState(Number(searchParams.get("perPage")) || 10);
  const [sortBy, setSortBy] = useState<string>("date");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("desc");

  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState<Stats | null>(null);
  const [documents, setDocuments] = useState<DocumentInfo[]>([]);
  const [quotesData, setQuotesData] = useState<{ quotes: QuoteInfo[]; stats: QuoteStats } | null>(null);
  const [avoirs, setAvoirs] = useState<AvoirInfo[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showModal, setShowModal] = useState(false);
  const [modalType, setModalType] = useState<"DEVIS" | "FACTURE">("FACTURE");
  const [bulkActionLoading, setBulkActionLoading] = useState(false);
  const [dropdownNouveauOpen, setDropdownNouveauOpen] = useState(false);
  const dropdownNouveauRef = useRef<HTMLDivElement>(null);
  const [infoBannerClosed, setInfoBannerClosed] = useState(() => {
    if (typeof window === "undefined") return false;
    return localStorage.getItem("factures-info-banner-closed") === "1";
  });
  const role = (session?.user as { role?: string })?.role;

  // Sync URL with filters (build from state only to avoid loop: searchParams changes after replace)
  useEffect(() => {
    const u = new URLSearchParams();
    u.set("tab", tab);
    if (debouncedSearch) u.set("search", debouncedSearch);
    if (period !== "all") u.set("period", period);
    if (monthFilter !== "all") u.set("month", monthFilter);
    if (statutFilter !== "all") u.set("statut", statutFilter);
    if (showBrouillonsAnnules) u.set("inactifs", "1");
    if (showExternes) u.set("ext", "1");
    if (page > 1) u.set("page", String(page));
    if (perPage !== 10) u.set("perPage", String(perPage));
    const queryString = u.toString();
    const next = `/factures${queryString ? `?${queryString}` : ""}`;
    if (typeof window !== "undefined" && window.location.search !== (queryString ? `?${queryString}` : "")) {
      router.replace(next);
    }
  }, [tab, debouncedSearch, period, monthFilter, statutFilter, showBrouillonsAnnules, showExternes, page, perPage, router]);

  useEffect(() => {
    if (status === "loading") return;
    const r = (session?.user as { role?: string })?.role;
    if (r && !ROLES_FACTURES.includes(r)) {
      router.replace("/dashboard");
    }
  }, [session, status, router]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownNouveauRef.current && !dropdownNouveauRef.current.contains(e.target as Node)) {
        setDropdownNouveauOpen(false);
      }
    };
    if (dropdownNouveauOpen) {
      document.addEventListener("click", handleClickOutside);
      return () => document.removeEventListener("click", handleClickOutside);
    }
  }, [dropdownNouveauOpen]);

  const fetchFactures = useCallback(async () => {
    try {
      const res = await fetch("/api/factures", { cache: "no-store" });
      if (!res.ok) {
        setDocuments([]);
        return;
      }
      const data = await res.json();
      setStats({
        facturesEnRetard: data.stats?.facturesEnRetard ?? 0,
        facturesEnAttente: data.stats?.facturesEnAttente ?? 0,
      });
      let docs: DocumentInfo[] = Array.isArray(data.documents) ? data.documents : [];
      if (docs.length === 0 && Array.isArray(data.facturesMarques) && data.facturesMarques.length > 0) {
        docs = data.facturesMarques.map((f: { id: string; reference: string; statut: string; montantHT: number; montantTTC: number; dateEmission: string | null; dateEcheance: string | null; collaboration: { id: string; reference: string; talent: { id: string; prenom: string; nom: string }; marque: { id: string; nom: string } } }) => ({
          id: f.id,
          reference: f.reference,
          type: "FACTURE",
          statut: f.statut,
          montantHT: f.montantHT,
          montantTTC: f.montantTTC,
          dateEmission: f.dateEmission,
          dateEcheance: f.dateEcheance,
          createdAt: f.dateEmission ?? new Date().toISOString(),
          collaboration: f.collaboration ? { ...f.collaboration, marqueContact: null } : null,
        }));
      }
      setDocuments(docs);
    } catch (e) {
      console.error("Erreur chargement factures:", e);
      setDocuments([]);
    }
  }, []);

  const fetchAvoirs = useCallback(async () => {
    try {
      const res = await fetch("/api/factures", { cache: "no-store" });
      if (!res.ok) {
        setAvoirs([]);
        return;
      }
      const data = await res.json();
      setAvoirs(Array.isArray(data.avoirs) ? data.avoirs : []);
    } catch (e) {
      console.error("Erreur chargement avoirs:", e);
      setAvoirs([]);
    }
  }, []);

  const fetchQuotes = useCallback(async () => {
    try {
      const res = await fetch("/api/factures", { cache: "no-store", credentials: "include" });
      if (!res.ok) {
        setQuotesData({ quotes: [], stats: { enAttente: 0, expire: 0 } });
        return;
      }
      const data = await res.json();
      const docs = Array.isArray(data.devis) ? data.devis : [];
      const stats = data.devisStats ?? { enAttente: 0, expire: 0 };
      type DocRow = Parameters<typeof documentToQuoteInfo>[0];
      const list: QuoteInfo[] = docs.map((d: Record<string, unknown>) => {
        const collab = d.collaboration as DocRow["collaboration"];
        return documentToQuoteInfo({
          id: String(d.id ?? ""),
          reference: String(d.reference ?? ""),
          titre: d.titre != null ? String(d.titre) : null,
          statut: String(d.statut ?? "BROUILLON"),
          dateEmission: d.dateEmission ? String(d.dateEmission) : null,
          dateEcheance: d.dateEcheance ? String(d.dateEcheance) : null,
          montantHT: d.montantHT,
          montantTTC: d.montantTTC,
          collaboration: collab ?? null,
        });
      });
      setQuotesData({ quotes: list, stats: { enAttente: Number(stats.enAttente) || 0, expire: Number(stats.expire) || 0 } });
    } catch (e) {
      console.error("fetchQuotes:", e);
      setQuotesData({ quotes: [], stats: { enAttente: 0, expire: 0 } });
    }
  }, []);

  useEffect(() => {
    if (status !== "authenticated") return;
    setLoading(true);
    if (tab === "invoices" || tab === "relances") {
      fetchFactures().finally(() => setLoading(false));
    } else if (tab === "avoirs") {
      fetchAvoirs().finally(() => setLoading(false));
    } else {
      fetchQuotes().finally(() => setLoading(false));
    }
  }, [status, tab, fetchFactures, fetchQuotes, fetchAvoirs]);

  // À l’ouverture de l’onglet Devis, remettre le filtre statut à "Tout" si c’était un statut facture
  useEffect(() => {
    if (tab !== "quotes") return;
    if (statutFilter !== "all" && !QUOTE_STATUS_VALUES.includes(statutFilter)) {
      setStatutFilter("all");
    }
  }, [tab, statutFilter]);

  // À l’ouverture de l’onglet Relances, remettre le filtre statut à "Tout" si pas une valeur relance
  useEffect(() => {
    if (tab !== "relances") return;
    if (statutFilter !== "all" && !["R1", "R2", "R3", "WAITING", "DONE"].includes(statutFilter)) {
      setStatutFilter("all");
    }
  }, [tab, statutFilter]);

  // Lorsque l'on quitte l'onglet relances, on reset un filtre R1/R2/R3/WAITING/DONE
  useEffect(() => {
    if (tab === "relances") return;
    if (["R1", "R2", "R3", "WAITING", "DONE"].includes(statutFilter)) {
      setStatutFilter("all");
    }
  }, [tab, statutFilter]);

  // À l'ouverture de l'onglet Avoirs, remettre le filtre statut à "Tout" si incompatible
  useEffect(() => {
    if (tab !== "avoirs") return;
    if (statutFilter !== "all" && !["VALIDE", "ENVOYE", "ANNULE"].includes(statutFilter)) {
      setStatutFilter("all");
    }
  }, [tab, statutFilter]);

  // Factures: filter by period + search + statut (type FACTURE, insensible à la casse)
  const facturesFiltered = useMemo(() => {
    const docs = Array.isArray(documents) ? documents : [];
    let list = docs.filter((d) => String(d.type).toUpperCase() === "FACTURE");
    const now = new Date();
    if (period !== "all") {
      list = list.filter((d) => inPeriodRange(d.dateEmission || d.dateDocument || d.createdAt, period, now));
    }
    if (monthFilter !== "all") {
      list = list.filter((d) => toMonthKey(d.dateEmission || d.dateDocument || d.createdAt) === monthFilter);
    }
    if (!showBrouillonsAnnules) {
      list = list.filter((d) => !HIDDEN_DOC_STATUTS.has(d.statut));
    }
    if (!showExternes) {
      list = list.filter((d) => !String(d.reference || "").toUpperCase().startsWith("EXT"));
    }
    if (statutFilter !== "all") {
      if (statutFilter === "EN_RETARD") {
        list = list.filter(
          (d) =>
            (d.statut === "ENVOYE" || d.statut === "VALIDE") &&
            d.dateEcheance &&
            new Date(d.dateEcheance) < now
        );
      } else {
        list = list.filter((d) => d.statut === statutFilter);
      }
    }
    if (debouncedSearch) {
      const q = debouncedSearch.toLowerCase();
      list = list.filter(
        (d) =>
          d.reference.toLowerCase().includes(q) ||
          (d.titre ?? "").toLowerCase().includes(q) ||
          (d.clientNom ?? "").toLowerCase().includes(q) ||
          (d.collaboration?.marque?.nom ?? "").toLowerCase().includes(q) ||
          `${d.collaboration?.talent?.prenom ?? ""} ${d.collaboration?.talent?.nom ?? ""}`.toLowerCase().includes(q) ||
          `${d.collaboration?.marqueContact?.prenom ?? ""} ${d.collaboration?.marqueContact?.nom ?? ""}`.toLowerCase().includes(q)
      );
    }
    return list;
  }, [documents, period, monthFilter, statutFilter, showBrouillonsAnnules, showExternes, debouncedSearch]);

  const facturesSorted = useMemo(() => {
    const arr = [...facturesFiltered];
    arr.sort((a, b) => {
      let cmp = 0;
      if (sortBy === "date") cmp = new Date(a.dateDocument || a.dateEmission || a.createdAt).getTime() - new Date(b.dateDocument || b.dateEmission || b.createdAt).getTime();
      else if (sortBy === "reference") cmp = a.reference.localeCompare(b.reference);
      else if (sortBy === "montant") cmp = Number(a.montantTTC) - Number(b.montantTTC);
      return sortOrder === "desc" ? -cmp : cmp;
    });
    return arr;
  }, [facturesFiltered, sortBy, sortOrder]);

  const facturesPaginated = useMemo(() => {
    const start = (page - 1) * perPage;
    return facturesSorted.slice(start, start + perPage);
  }, [facturesSorted, page, perPage]);

  // ============================================
  // Relances : factures en retard non payées, avec niveau de relance disponible
  // On inclut les factures ENVOYE et VALIDE (Enregistré) : tant qu'elles ne sont
  // pas PAYE/ANNULE/REFUSE et que l'échéance est dépassée, on doit pouvoir relancer.
  // ============================================
  const relancesItems = useMemo(() => {
    const now = new Date();
    const docs = Array.isArray(documents) ? documents : [];
    return docs
      .filter((d) => String(d.type).toUpperCase() === "FACTURE")
      .filter((d) => d.statut === "ENVOYE" || d.statut === "VALIDE")
      .map((d) => {
        const echeance = d.dateEcheance ? new Date(d.dateEcheance) : null;
        if (!echeance || echeance >= now) return null;
        const joursRetard = Math.max(1, Math.floor((now.getTime() - echeance.getTime()) / 86400000));
        // Niveau suivant disponible
        let nextLevel: 1 | 2 | 3 | null = null;
        if (!d.relance1SentAt) nextLevel = 1;
        else if (!d.relance2SentAt && joursRetard >= 30) nextLevel = 2;
        else if (!d.relance3SentAt && joursRetard >= 60) nextLevel = 3;
        // Seuils théoriques attendus
        const nextEligibleIn =
          d.relance1SentAt && !d.relance2SentAt
            ? Math.max(0, 30 - joursRetard)
            : d.relance2SentAt && !d.relance3SentAt
              ? Math.max(0, 60 - joursRetard)
              : 0;
        const allDone = !!d.relance3SentAt;
        const waiting = nextLevel === null && !allDone && nextEligibleIn > 0;
        return { doc: d, joursRetard, nextLevel, nextEligibleIn, allDone, waiting };
      })
      .filter(
        (x): x is {
          doc: DocumentInfo;
          joursRetard: number;
          nextLevel: 1 | 2 | 3 | null;
          nextEligibleIn: number;
          allDone: boolean;
          waiting: boolean;
        } => x !== null
      );
  }, [documents]);

  const relancesFiltered = useMemo(() => {
    let list = [...relancesItems];
    if (debouncedSearch) {
      const q = debouncedSearch.toLowerCase();
      list = list.filter(({ doc }) =>
        doc.reference.toLowerCase().includes(q) ||
        (doc.titre ?? "").toLowerCase().includes(q) ||
        (doc.clientNom ?? "").toLowerCase().includes(q) ||
        (doc.clientEmail ?? "").toLowerCase().includes(q) ||
        (doc.relanceDestinataire ?? "").toLowerCase().includes(q) ||
        (doc.lastRelance?.sentTo ?? "").toLowerCase().includes(q) ||
        (doc.collaboration?.marque?.nom ?? "").toLowerCase().includes(q)
      );
    }
    if (statutFilter !== "all") {
      if (statutFilter === "R1") list = list.filter((x) => x.nextLevel === 1);
      else if (statutFilter === "R2") list = list.filter((x) => x.nextLevel === 2);
      else if (statutFilter === "R3") list = list.filter((x) => x.nextLevel === 3);
      else if (statutFilter === "WAITING") list = list.filter((x) => x.waiting);
      else if (statutFilter === "DONE") list = list.filter((x) => x.allDone);
    }
    // Tri : actionnable en premier, puis plus gros retard
    list.sort((a, b) => {
      const aPrio = a.nextLevel !== null ? 0 : a.waiting ? 1 : 2;
      const bPrio = b.nextLevel !== null ? 0 : b.waiting ? 1 : 2;
      if (aPrio !== bPrio) return aPrio - bPrio;
      return b.joursRetard - a.joursRetard;
    });
    return list;
  }, [relancesItems, debouncedSearch, statutFilter]);

  const relancesPaginated = useMemo(() => {
    const start = (page - 1) * perPage;
    return relancesFiltered.slice(start, start + perPage);
  }, [relancesFiltered, page, perPage]);

  const relancesStats = useMemo(() => {
    const aRelancer =
      relancesItems.filter((x) => x.nextLevel === 1).length +
      relancesItems.filter((x) => x.nextLevel === 2).length +
      relancesItems.filter((x) => x.nextLevel === 3).length;
    return {
      total: relancesItems.length,
      aRelancer,
      waiting: relancesItems.filter((x) => x.waiting).length,
      done: relancesItems.filter((x) => x.allDone).length,
      r1: relancesItems.filter((x) => x.nextLevel === 1).length,
      r2: relancesItems.filter((x) => x.nextLevel === 2).length,
      r3: relancesItems.filter((x) => x.nextLevel === 3).length,
    };
  }, [relancesItems]);

  const [relanceLoadingId, setRelanceLoadingId] = useState<string | null>(null);
  const [relanceToast, setRelanceToast] = useState<{ kind: "success" | "error"; message: string } | null>(null);

  const handleSendRelance = useCallback(
    async (docId: string, level: 1 | 2 | 3, clientEmail: string) => {
      const ordinal = level === 1 ? "1ère" : level === 2 ? "2ème" : "3ème";
      const email = clientEmail.trim();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        setRelanceToast({ kind: "error", message: "Indique un mail client valide." });
        setTimeout(() => setRelanceToast(null), 6000);
        return;
      }
      setRelanceLoadingId(docId);
      try {
        const r = await fetch(`/api/documents/${docId}/relance`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ level, clientEmail: email }),
        });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) {
          setRelanceToast({ kind: "error", message: data.error || "Erreur lors de l'envoi de la relance" });
        } else {
          setRelanceToast({
            kind: "success",
            message: `${ordinal} relance envoyée à ${data.sentTo ?? email}`,
          });
          await fetchFactures();
        }
      } catch (e) {
        setRelanceToast({ kind: "error", message: e instanceof Error ? e.message : "Erreur réseau" });
      } finally {
        setRelanceLoadingId(null);
        setTimeout(() => setRelanceToast(null), 6000);
      }
    },
    [fetchFactures]
  );

  const quotesFiltered = useMemo(() => {
    let list = [...(quotesData?.quotes ?? [])];
    const now = new Date();
    if (period !== "all") {
      list = list.filter((q) => inPeriodRange(q.issueDate, period, now));
    }
    if (monthFilter !== "all") {
      list = list.filter((q) => toMonthKey(q.issueDate) === monthFilter);
    }
    if (!showBrouillonsAnnules) {
      list = list.filter((q) => !HIDDEN_QUOTE_STATUSES.has(q.status));
    }
    if (statutFilter !== "all") {
      list = list.filter((q) => q.status === statutFilter);
    }
    if (debouncedSearch) {
      const q = debouncedSearch.toLowerCase();
      list = list.filter(
        (x) =>
          x.reference.toLowerCase().includes(q) ||
          (x.object || "").toLowerCase().includes(q) ||
          (x.marque?.nom ?? "").toLowerCase().includes(q) ||
          (x.talent ? `${x.talent.prenom} ${x.talent.nom}`.toLowerCase().includes(q) : false)
      );
    }
    return list;
  }, [quotesData, period, monthFilter, statutFilter, showBrouillonsAnnules, debouncedSearch]);

  const availableInvoiceMonths = useMemo(() => {
    const docs = Array.isArray(documents) ? documents : [];
    const monthSet = new Set<string>();
    docs
      .filter((d) => String(d.type).toUpperCase() === "FACTURE")
      .forEach((d) => {
        const key = toMonthKey(d.dateDocument || d.dateEmission || d.createdAt);
        if (key) monthSet.add(key);
      });
    return Array.from(monthSet).sort((a, b) => b.localeCompare(a));
  }, [documents]);

  const availableQuoteMonths = useMemo(() => {
    const list = quotesData?.quotes ?? [];
    const monthSet = new Set<string>();
    list.forEach((q) => {
      const key = toMonthKey(q.issueDate);
      if (key) monthSet.add(key);
    });
    return Array.from(monthSet).sort((a, b) => b.localeCompare(a));
  }, [quotesData]);

  const availableAvoirMonths = useMemo(() => {
    const monthSet = new Set<string>();
    (Array.isArray(avoirs) ? avoirs : []).forEach((a) => {
      const key = toMonthKey(a.dateEmission || a.dateDocument || a.createdAt);
      if (key) monthSet.add(key);
    });
    return Array.from(monthSet).sort((a, b) => b.localeCompare(a));
  }, [avoirs]);

  const availableMonths =
    tab === "invoices" || tab === "relances"
      ? availableInvoiceMonths
      : tab === "avoirs"
      ? availableAvoirMonths
      : availableQuoteMonths;

  const quotesSorted = useMemo(() => {
    const arr = [...quotesFiltered];
    arr.sort((a, b) => {
      let cmp = 0;
      if (sortBy === "date") cmp = new Date(a.issueDate).getTime() - new Date(b.issueDate).getTime();
      else if (sortBy === "reference") cmp = a.reference.localeCompare(b.reference);
      else if (sortBy === "montant") cmp = a.totalTTC - b.totalTTC;
      return sortOrder === "desc" ? -cmp : cmp;
    });
    return arr;
  }, [quotesFiltered, sortBy, sortOrder]);

  const quotesPaginated = useMemo(() => {
    const start = (page - 1) * perPage;
    return quotesSorted.slice(start, start + perPage);
  }, [quotesSorted, page, perPage]);

  // Avoirs : filtrage période + mois + recherche + statut
  const avoirsFiltered = useMemo(() => {
    let list = Array.isArray(avoirs) ? [...avoirs] : [];
    const now = new Date();
    const dateOf = (a: AvoirInfo) => a.dateEmission || a.dateDocument || a.createdAt;
    if (period !== "all") {
      list = list.filter((a) => inPeriodRange(dateOf(a), period, now));
    }
    if (monthFilter !== "all") {
      list = list.filter((a) => toMonthKey(dateOf(a)) === monthFilter);
    }
    if (!showBrouillonsAnnules) {
      list = list.filter((a) => !HIDDEN_DOC_STATUTS.has(a.statut));
    }
    if (statutFilter !== "all") {
      list = list.filter((a) => a.statut === statutFilter);
    }
    if (debouncedSearch) {
      const q = debouncedSearch.toLowerCase();
      list = list.filter(
        (a) =>
          a.reference.toLowerCase().includes(q) ||
          (a.titre ?? "").toLowerCase().includes(q) ||
          (a.clientNom ?? "").toLowerCase().includes(q) ||
          (a.collaboration?.marque?.nom ?? "").toLowerCase().includes(q)
      );
    }
    return list;
  }, [avoirs, period, monthFilter, statutFilter, showBrouillonsAnnules, debouncedSearch]);

  const avoirsSorted = useMemo(() => {
    const arr = [...avoirsFiltered];
    const dateOf = (a: AvoirInfo) => a.dateEmission || a.dateDocument || a.createdAt;
    arr.sort((a, b) => {
      let cmp = 0;
      if (sortBy === "date") cmp = new Date(dateOf(a)).getTime() - new Date(dateOf(b)).getTime();
      else if (sortBy === "reference") cmp = a.reference.localeCompare(b.reference);
      else if (sortBy === "montant") cmp = Number(a.montantTTC) - Number(b.montantTTC);
      return sortOrder === "desc" ? -cmp : cmp;
    });
    return arr;
  }, [avoirsFiltered, sortBy, sortOrder]);

  const avoirsPaginated = useMemo(() => {
    const start = (page - 1) * perPage;
    return avoirsSorted.slice(start, start + perPage);
  }, [avoirsSorted, page, perPage]);

  const totalFactures = facturesSorted.length;
  const totalQuotes = quotesSorted.length;
  const totalAvoirs = avoirsSorted.length;
  const totalRelances = relancesFiltered.length;
  const totalPages = Math.max(
    1,
    Math.ceil(
      (tab === "invoices"
        ? totalFactures
        : tab === "relances"
        ? totalRelances
        : tab === "avoirs"
        ? totalAvoirs
        : totalQuotes) / perPage
    )
  );

  const toggleSort = (field: string) => {
    if (sortBy === field) setSortOrder((o) => (o === "asc" ? "desc" : "asc"));
    else {
      setSortBy(field);
      setSortOrder("desc");
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (tab === "invoices") {
      const ids = facturesPaginated.filter((d) => d.statut !== "ANNULE").map((d) => d.id);
      const allSelected = ids.length > 0 && ids.every((id) => selectedIds.has(id));
      if (allSelected) setSelectedIds((prev) => new Set([...prev].filter((id) => !ids.includes(id))));
      else setSelectedIds((prev) => new Set([...prev, ...ids]));
    } else {
      const ids = quotesPaginated.map((q) => q.id);
      const allSelected = ids.every((id) => selectedIds.has(id));
      if (allSelected) setSelectedIds((prev) => new Set([...prev].filter((id) => !ids.includes(id))));
      else setSelectedIds((prev) => new Set([...prev, ...ids]));
    }
  };

  const clearSelection = () => setSelectedIds(new Set());

  const handleBulkEnvoyerFactures = async () => {
    setBulkActionLoading(true);
    for (const id of selectedIds) {
      await fetch(`/api/documents/${id}/envoyer`, { method: "POST" });
    }
    clearSelection();
    await fetchFactures();
    setBulkActionLoading(false);
  };

  const handleBulkMarquerPaye = async () => {
    setBulkActionLoading(true);
    for (const id of selectedIds) {
      await fetch(`/api/documents/${id}/payer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ datePaiement: new Date().toISOString().slice(0, 10) }),
      });
    }
    clearSelection();
    await fetchFactures();
    setBulkActionLoading(false);
  };

  const downloadSelectionZip = async (locale?: "fr" | "en") => {
    if (selectedIds.size === 0 || bulkActionLoading) return;
    setBulkActionLoading(true);
    try {
      const ids = Array.from(selectedIds).join(",");
      const qs = new URLSearchParams({ ids });
      if (locale) qs.set("locale", locale);
      const res = await fetch(`/api/documents/download-all?${qs.toString()}`);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        alert(data.error || "Impossible de générer l'archive");
        return;
      }
      const blob = await res.blob();
      const disposition = res.headers.get("Content-Disposition") || "";
      const match = disposition.match(/filename="?([^"]+)"?/i);
      const filename =
        match?.[1] ||
        (locale === "en" ? "documents-selection-EN.zip" : "documents-selection.zip");
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error("Erreur téléchargement zip:", error);
      alert("Erreur de connexion lors du téléchargement");
    } finally {
      setBulkActionLoading(false);
    }
  };

  const handleBulkDownloadPdf = () => downloadSelectionZip();
  const handleBulkDownloadPdfEn = () => downloadSelectionZip("en");

  const handleBulkConvertirDevis = async () => {
    setBulkActionLoading(true);
    for (const id of selectedIds) {
      await fetch(`/api/documents/${id}/convertir-facture`, { method: "POST" });
    }
    clearSelection();
    await fetchFactures();
    await fetchQuotes();
    setBulkActionLoading(false);
  };

  const canAccess = role && ROLES_FACTURES.includes(role);

  if (status === "loading" || (status === "authenticated" && !canAccess)) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="w-8 h-8 animate-spin text-glowup-rose" />
      </div>
    );
  }

  const isInvoices = tab === "invoices";
  const isRelances = tab === "relances";
  const isAvoirs = tab === "avoirs";
  const title = isRelances
    ? "Relances factures"
    : isInvoices
    ? "Liste des factures"
    : isAvoirs
    ? "Liste des avoirs"
    : "Liste des devis";
  const badgeFacturesEncours = stats?.facturesEnAttente ?? 0;
  const badgeFacturesRetard = stats?.facturesEnRetard ?? 0;
  const badgeDevisAttente = quotesData?.stats.enAttente ?? 0;
  const badgeDevisExpire = quotesData?.stats.expire ?? 0;

  return (
    <div className="space-y-6 pb-24">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-glowup-licorice">{title}</h1>
          <div className="flex flex-wrap items-center gap-2 mt-2">
            {isInvoices && (
              <>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-amber-50 text-amber-700">
                  <Clock className="w-3.5 h-3.5" />
                  Encours client : {badgeFacturesEncours}
                </span>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-red-50 text-red-600">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  En retard : {badgeFacturesRetard}
                </span>
              </>
            )}
            {tab === "quotes" && (
              <>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-amber-50 text-amber-700">
                  En attente : {badgeDevisAttente}
                </span>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-red-50 text-red-600">
                  Expiré : {badgeDevisExpire}
                </span>
              </>
            )}
            {isRelances && (
              <>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-red-50 text-red-700">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  À relancer : {relancesStats.aRelancer}
                </span>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-amber-50 text-amber-700">
                  1ère : {relancesStats.r1}
                </span>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-orange-50 text-orange-700">
                  2ème : {relancesStats.r2}
                </span>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-red-100 text-red-700">
                  3ème : {relancesStats.r3}
                </span>
                {relancesStats.waiting > 0 && (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-gray-100 text-gray-600">
                    En attente délai : {relancesStats.waiting}
                  </span>
                )}
              </>
            )}
          </div>
        </div>
        <div className="flex items-center gap-3">
          {role && ["ADMIN", "HEAD_OF_SALES", "BUSINESS_DEVELOPER"].includes(role) && (
            <Link
              href="/factures/new"
              className="inline-flex items-center gap-2 rounded-lg bg-[#1A1110] px-4 py-2.5 text-sm font-medium text-white shadow-sm hover:bg-black transition-colors"
            >
              <FileText className="w-4 h-4" />
              Nouvelle facture libre
            </Link>
          )}
          {role && ["ADMIN", "HEAD_OF_SALES", "BUSINESS_DEVELOPER"].includes(role) && (
            <Link
              href="/factures/new?type=avoir"
              className="inline-flex items-center gap-2 rounded-lg bg-white border border-gray-200 px-4 py-2.5 text-sm font-medium text-[#1A1110] shadow-sm hover:bg-gray-50 transition-colors"
            >
              <FileText className="w-4 h-4 text-amber-500" />
              Nouvel avoir libre
            </Link>
          )}
          {role && ["ADMIN", "HEAD_OF_SALES", "BUSINESS_DEVELOPER"].includes(role) && (
            <Link
              href="/devis/new"
              className="inline-flex items-center gap-2 rounded-lg bg-white border border-gray-200 px-4 py-2.5 text-sm font-medium text-[#1A1110] shadow-sm hover:bg-gray-50 transition-colors"
            >
              <FileText className="w-4 h-4 text-blue-500" />
              Nouveau devis libre
            </Link>
          )}
          <div className="relative" ref={dropdownNouveauRef}>
          <button
            type="button"
            onClick={() => setDropdownNouveauOpen((o) => !o)}
            className="flex items-center gap-2 px-4 py-2.5 bg-[#1A1110] text-white rounded-lg hover:bg-[#1A1110]/90 transition-colors"
          >
            <Plus className="w-4 h-4" />
            Nouveau
            <ChevronDown className="w-4 h-4" />
          </button>
          {dropdownNouveauOpen && (
            <div className="absolute right-0 mt-2 w-52 bg-white rounded-lg shadow-lg border border-gray-200 z-50">
              <button
                type="button"
                onClick={() => {
                  setModalType("FACTURE");
                  setShowModal(true);
                  setDropdownNouveauOpen(false);
                }}
                className="w-full px-4 py-3 text-left text-sm hover:bg-gray-50 flex items-center gap-2 rounded-t-lg text-[#1A1110]"
              >
                <FileText className="w-4 h-4 text-emerald-500" />
                Nouvelle facture
              </button>
              <button
                type="button"
                onClick={() => {
                  setModalType("DEVIS");
                  setShowModal(true);
                  setDropdownNouveauOpen(false);
                }}
                className="w-full px-4 py-3 text-left text-sm hover:bg-gray-50 flex items-center gap-2 border-t border-gray-100 rounded-b-lg text-[#1A1110]"
              >
                <FileText className="w-4 h-4 text-blue-500" />
                Nouveau devis
              </button>
            </div>
          )}
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="border-b border-gray-200">
        <div className="flex gap-1">
          <button
            onClick={() => setTab("invoices")}
            className="relative px-4 py-3 text-sm font-medium transition-colors"
          >
            <span className={isInvoices ? "text-glowup-licorice" : "text-gray-500 hover:text-gray-700"}>
              Factures
            </span>
            {isInvoices && (
              <span
                className="absolute bottom-0 left-0 right-0 h-0.5 rounded-full bg-gradient-to-r from-[#1A1110] to-[#C08B8B]"
                aria-hidden
              />
            )}
          </button>
          <button
            onClick={() => setTab("quotes")}
            className="relative px-4 py-3 text-sm font-medium transition-colors"
          >
            <span className={tab === "quotes" ? "text-glowup-licorice" : "text-gray-500 hover:text-gray-700"}>
              Devis
            </span>
            {tab === "quotes" && (
              <span
                className="absolute bottom-0 left-0 right-0 h-0.5 rounded-full bg-gradient-to-r from-[#1A1110] to-[#C08B8B]"
                aria-hidden
              />
            )}
          </button>
          <button
            onClick={() => setTab("avoirs")}
            className="relative px-4 py-3 text-sm font-medium transition-colors"
          >
            <span className={isAvoirs ? "text-glowup-licorice" : "text-gray-500 hover:text-gray-700"}>
              Avoirs
            </span>
            {isAvoirs && (
              <span
                className="absolute bottom-0 left-0 right-0 h-0.5 rounded-full bg-gradient-to-r from-[#1A1110] to-[#C08B8B]"
                aria-hidden
              />
            )}
          </button>
          <button
            onClick={() => setTab("relances")}
            className="relative px-4 py-3 text-sm font-medium transition-colors flex items-center gap-2"
          >
            <span className={isRelances ? "text-glowup-licorice" : "text-gray-500 hover:text-gray-700"}>
              Relances
            </span>
            {relancesStats.aRelancer > 0 && (
              <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full text-[10px] font-bold bg-red-500 text-white">
                {relancesStats.aRelancer}
              </span>
            )}
            {isRelances && (
              <span
                className="absolute bottom-0 left-0 right-0 h-0.5 rounded-full bg-gradient-to-r from-[#1A1110] to-[#C08B8B]"
                aria-hidden
              />
            )}
          </button>
        </div>
      </div>

      {/* Filtres */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-4">
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[200px] max-w-md">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
              <input
                type="text"
                placeholder={isInvoices ? "Rechercher (n°, objet, client, talent, contact)..." : "Rechercher (n°, objet, client, talent)..."}
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                className="w-full pl-10 pr-4 py-2.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-glowup-rose"
              />
            </div>
            <select
              value={period}
              onChange={(e) => {
                setPeriod(e.target.value as PeriodType);
                setPage(1);
              }}
              className="px-4 py-2.5 border border-gray-200 rounded-lg text-sm bg-white"
            >
              {PERIOD_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            <select
              value={monthFilter}
              onChange={(e) => {
                setMonthFilter(e.target.value);
                setPage(1);
              }}
              className="px-4 py-2.5 border border-gray-200 rounded-lg text-sm bg-white"
            >
              <option value="all">Tous les mois</option>
              {availableMonths.map((month) => (
                <option key={month} value={month}>
                  {formatMonthLabel(month)}
                </option>
              ))}
            </select>
            {isInvoices && (
              <button
                type="button"
                onClick={() => {
                  setShowExternes((v) => !v);
                  setPage(1);
                }}
                className={`flex items-center gap-1.5 px-3 py-2.5 rounded-lg text-sm border transition-colors ${
                  showExternes
                    ? "border-[#1A1110] bg-[#1A1110] text-white"
                    : "border-gray-200 text-gray-600 hover:bg-gray-50"
                }`}
                title={
                  showExternes
                    ? "Masquer les factures externes (EXT)"
                    : "Afficher aussi les factures externes (EXT / Evoliz)"
                }
              >
                {showExternes ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
                Externes
              </button>
            )}
            {!isRelances && (
              <button
                type="button"
                onClick={() => {
                  const next = !showBrouillonsAnnules;
                  setShowBrouillonsAnnules(next);
                  if (
                    !next &&
                    (HIDDEN_DOC_STATUTS.has(statutFilter) || HIDDEN_QUOTE_STATUSES.has(statutFilter))
                  ) {
                    setStatutFilter("all");
                  }
                  setPage(1);
                }}
                className={`flex items-center gap-1.5 px-3 py-2.5 rounded-lg text-sm border transition-colors ${
                  showBrouillonsAnnules
                    ? "border-[#1A1110] bg-[#1A1110] text-white"
                    : "border-gray-200 text-gray-600 hover:bg-gray-50"
                }`}
                title={
                  showBrouillonsAnnules
                    ? "Masquer brouillons et annulés"
                    : "Afficher aussi les brouillons et annulés"
                }
              >
                {showBrouillonsAnnules ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
                Brouillons & annulés
              </button>
            )}
            <button
              onClick={() => setAdvancedOpen((o) => !o)}
              className="flex items-center gap-1.5 px-3 py-2.5 border border-gray-200 rounded-lg text-sm text-gray-600 hover:bg-gray-50"
            >
              Recherche avancée {advancedOpen ? "∧" : "∨"}
            </button>
          </div>
          {advancedOpen && (
            <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-gray-100">
              <label className="text-sm text-gray-600">Statut</label>
              <select
                value={statutFilter}
                onChange={(e) => {
                  const v = e.target.value;
                  setStatutFilter(v);
                  if (
                    HIDDEN_DOC_STATUTS.has(v) ||
                    HIDDEN_QUOTE_STATUSES.has(v)
                  ) {
                    setShowBrouillonsAnnules(true);
                  }
                  setPage(1);
                }}
                className="px-4 py-2 border border-gray-200 rounded-lg text-sm bg-white"
              >
                {isInvoices ? (
                  <>
                    <option value="all">{showBrouillonsAnnules ? "Tout" : "Actifs (hors brouillon/annulé)"}</option>
                    <option value="VALIDE">Enregistré</option>
                    <option value="ENVOYE">Envoyé</option>
                    {role === "ADMIN" && <option value="PAYE">Payé</option>}
                    <option value="EN_RETARD">En retard</option>
                    {showBrouillonsAnnules && (
                      <>
                        <option value="BROUILLON">Brouillon</option>
                        <option value="ANNULE">Annulé</option>
                      </>
                    )}
                  </>
                ) : isRelances ? (
                  <>
                    <option value="all">Toutes</option>
                    <option value="R1">1ère relance à faire</option>
                    <option value="R2">2ème relance à faire</option>
                    <option value="R3">3ème relance à faire</option>
                    <option value="WAITING">En attente de délai</option>
                    <option value="DONE">3 relances déjà envoyées</option>
                  </>
                ) : isAvoirs ? (
                  <>
                    <option value="all">{showBrouillonsAnnules ? "Tout" : "Actifs (hors brouillon/annulé)"}</option>
                    <option value="VALIDE">Enregistré</option>
                    <option value="ENVOYE">Envoyé</option>
                    {showBrouillonsAnnules && <option value="ANNULE">Annulé</option>}
                  </>
                ) : (
                  <>
                    <option value="all">{showBrouillonsAnnules ? "Tout" : "Actifs (hors brouillon/annulé)"}</option>
                    <option value="REGISTERED">Enregistré</option>
                    <option value="SENT">Envoyé</option>
                    <option value="VIEWED">Vu</option>
                    <option value="ACCEPTED">Accepté</option>
                    <option value="DECLINED">Refusé</option>
                    <option value="EXPIRED">Expiré</option>
                    <option value="INVOICED">Facturé</option>
                    {showBrouillonsAnnules && (
                      <>
                        <option value="DRAFT">Brouillon</option>
                        <option value="CANCELLED">Annulé</option>
                      </>
                    )}
                  </>
                )}
              </select>
            </div>
          )}
        </div>
      </div>

      {/* Toast relance */}
      {relanceToast && (
        <div
          className={`rounded-lg px-4 py-3 flex items-start gap-3 text-sm ${
            relanceToast.kind === "success"
              ? "bg-emerald-50 border border-emerald-200 text-emerald-800"
              : "bg-red-50 border border-red-200 text-red-700"
          }`}
        >
          {relanceToast.kind === "success" ? <Check className="w-4 h-4 mt-0.5" /> : <AlertTriangle className="w-4 h-4 mt-0.5" />}
          <div className="flex-1">{relanceToast.message}</div>
          <button onClick={() => setRelanceToast(null)} className="text-current/70 hover:text-current">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Table + loading */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="w-8 h-8 animate-spin text-glowup-rose" />
          </div>
        ) : isInvoices ? (
          facturesPaginated.length === 0 ? (
            <div className="text-center py-16 px-4">
              <FileText className="w-12 h-12 text-gray-300 mx-auto mb-4" />
              <p className="text-gray-500 font-medium">Aucune facture à afficher</p>
              {documents.length === 0 ? (
                <p className="text-sm text-gray-400 mt-2">
                  Aucun document chargé. Vérifiez votre connexion ou ouvrez la page{" "}
                  <Link href="/documents" className="text-[#1A1110] underline">
                    Documents
                  </Link>{" "}
                  pour voir tous les documents.
                </p>
              ) : (
                <p className="text-sm text-gray-400 mt-2">
                  {documents.length} document(s) chargé(s), dont {documents.filter((d) => String(d.type).toUpperCase() === "FACTURE").length} facture(s). Essayez de changer les filtres (période, statut, recherche).
                </p>
              )}
            </div>
          ) : (
            <>
              <div className="md:hidden space-y-3 p-4">
                {facturesPaginated.map((doc) => {
                  const isLate =
                    (doc.statut === "ENVOYE" || doc.statut === "VALIDE") &&
                    doc.dateEcheance &&
                    new Date(doc.dateEcheance) < new Date();
                  const restantDu = doc.statut === "PAYE" ? 0 : Number(doc.montantTTC ?? 0);
                  const isCancelled = doc.statut === "ANNULE";
                  const marqueId = doc.collaboration?.marque?.id;
                  const contact = doc.collaboration?.marqueContact;
                  const marqueNom = doc.collaboration?.marque?.nom ?? (doc as DocumentInfo & { clientNom?: string }).clientNom ?? "-";
                  const dateLabel =
                    doc.dateDocument || doc.dateEmission
                      ? new Date((doc.dateDocument || doc.dateEmission) as string).toLocaleDateString("fr-FR")
                      : "-";
                  return (
                    <div
                      key={doc.id}
                      className={`rounded-xl border border-gray-200 bg-white p-4 ${isCancelled ? "opacity-60" : ""}`}
                    >
                      <div className="flex items-start gap-2">
                        {!isCancelled && (
                          <input
                            type="checkbox"
                            checked={selectedIds.has(doc.id)}
                            onChange={() => toggleSelect(doc.id)}
                            className="mt-1 rounded border-gray-300 shrink-0"
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          {isCancelled ? (
                            <span className="font-mono text-sm line-through text-gray-400">{doc.reference}</span>
                          ) : (
                            <Link href={`/factures/${doc.id}`} className="font-mono text-sm font-medium text-[#1A1110]">
                              {doc.reference}
                            </Link>
                          )}
                          <p className="text-xs text-gray-500 mt-0.5">{dateLabel}</p>
                          <div className="mt-1">
                            <ClientCell marqueId={marqueId} marqueNom={marqueNom} contact={contact} isCancelled={isCancelled} />
                          </div>
                        </div>
                        <FactureStatutBadge statut={doc.statut} isLate={!!isLate} />
                      </div>
                      <div className="mt-3 flex items-center justify-between text-sm border-t border-gray-100 pt-3">
                        <span className="text-gray-500">Restant dû</span>
                        <span className={`font-semibold ${restantDu > 0 ? "text-red-600" : "text-green-600"}`}>
                          {formatMoney(restantDu, doc.devise)}
                        </span>
                      </div>
                      {!isCancelled && (
                        <Link
                          href={`/factures/${doc.id}`}
                          className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-[#1A1110] hover:underline"
                        >
                          Ouvrir la facture
                          <ChevronRight className="w-4 h-4" />
                        </Link>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full min-w-[720px]">
                  <thead>
                    <tr className="border-b border-gray-100 bg-gray-50/50">
                      <th className="w-10 py-3 px-4">
                        <input
                          type="checkbox"
                          checked={
                            (() => {
                              const selectable = facturesPaginated.filter((d) => d.statut !== "ANNULE");
                              return selectable.length > 0 && selectable.every((d) => selectedIds.has(d.id));
                            })()
                          }
                          onChange={toggleSelectAll}
                          className="rounded border-gray-300"
                        />
                      </th>
                      <th className="text-left py-3 px-4 text-xs font-medium text-gray-500 uppercase">
                        <button type="button" onClick={() => toggleSort("reference")} className="flex items-center gap-1 hover:text-[#1A1110]">
                          Facture n°
                          {sortBy === "reference" && (sortOrder === "asc" ? " ↑" : " ↓")}
                        </button>
                      </th>
                      <th className="text-left py-3 px-4 text-xs font-medium text-gray-500 uppercase hidden md:table-cell">
                        <button type="button" onClick={() => toggleSort("date")} className="flex items-center gap-1 hover:text-[#1A1110]">
                          Date facture
                          {sortBy === "date" && (sortOrder === "asc" ? " ↑" : " ↓")}
                        </button>
                      </th>
                      <th className="text-left py-3 px-4 text-xs font-medium text-gray-500 uppercase">État</th>
                      <th className="text-left py-3 px-4 text-xs font-medium text-gray-500 uppercase">Client</th>
                      <th className="text-right py-3 px-4 text-xs font-medium text-gray-500 uppercase hidden lg:table-cell">Total HT</th>
                      <th className="text-right py-3 px-4 text-xs font-medium text-gray-500 uppercase hidden lg:table-cell">Total TTC</th>
                      <th className="text-right py-3 px-4 text-xs font-medium text-gray-500 uppercase">Restant dû</th>
                    </tr>
                  </thead>
                  <tbody>
                    {facturesPaginated.map((doc) => {
                      const isLate = (doc.statut === "ENVOYE" || doc.statut === "VALIDE") && doc.dateEcheance && new Date(doc.dateEcheance) < new Date();
                      const restantDu = doc.statut === "PAYE" ? 0 : Number(doc.montantTTC ?? 0);
                      const isCancelled = doc.statut === "ANNULE";
                      const marqueId = doc.collaboration?.marque?.id;
                      const contact = doc.collaboration?.marqueContact;
                      const marqueNom = doc.collaboration?.marque?.nom ?? (doc as any).clientNom ?? "-";
                      return (
                        <tr
                          key={doc.id}
                          onClick={() => {
                            if (!isCancelled) router.push(`/factures/${doc.id}`);
                          }}
                          className={`border-b border-gray-100 transition-colors ${isCancelled ? "bg-gray-50/50 text-gray-400" : "cursor-pointer hover:bg-gray-50"}`}
                        >
                          <td className="py-4 px-4" onClick={(e) => e.stopPropagation()}>
                            {!isCancelled && (
                              <input
                                type="checkbox"
                                checked={selectedIds.has(doc.id)}
                                onChange={() => toggleSelect(doc.id)}
                                className="rounded border-gray-300"
                              />
                            )}
                          </td>
                          <td className="py-4 px-4">
                            {isCancelled ? (
                              <span className="font-mono text-sm line-through text-gray-400">{doc.reference}</span>
                            ) : (
                              <Link
                                href={`/factures/${doc.id}`}
                                onClick={(e) => e.stopPropagation()}
                                className="font-mono text-sm font-medium text-[#1A1110] hover:underline"
                              >
                                {doc.reference}
                              </Link>
                            )}
                          </td>
                          <td className="py-4 px-4 text-sm text-gray-600 hidden md:table-cell">
                            {doc.dateDocument || doc.dateEmission
                              ? new Date((doc.dateDocument || doc.dateEmission) as string).toLocaleDateString("fr-FR")
                              : "-"}
                          </td>
                          <td className="py-4 px-4">
                            <FactureStatutBadge statut={doc.statut} isLate={!!isLate} />
                          </td>
                          <td className="py-4 px-4">
                            <ClientCell marqueId={marqueId} marqueNom={marqueNom} contact={contact} isCancelled={isCancelled} />
                          </td>
                          <td className="py-4 px-4 text-right text-sm hidden lg:table-cell">
                            {formatMoney(Number(doc.montantHT), doc.devise)}
                          </td>
                          <td className="py-4 px-4 text-right text-sm hidden lg:table-cell">
                            {formatMoney(Number(doc.montantTTC), doc.devise)}
                          </td>
                          <td className={`py-4 px-4 text-right text-sm font-semibold ${restantDu > 0 ? "text-red-600" : "text-green-600"}`}>
                            {restantDu === 0 ? formatMoney(0, doc.devise) : formatMoney(restantDu, doc.devise)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <FooterTotalsFactures items={facturesFiltered} />
              <Pagination
                page={page}
                totalPages={totalPages}
                total={totalFactures}
                perPage={perPage}
                onPageChange={setPage}
                onPerPageChange={(v) => {
                  setPerPage(v);
                  setPage(1);
                }}
              />
            </>
          )
        ) : isRelances ? (
          <RelancesTab
            items={relancesPaginated}
            totalItems={totalRelances}
            page={page}
            perPage={perPage}
            onPageChange={setPage}
            onPerPageChange={(v) => {
              setPerPage(v);
              setPage(1);
            }}
            onSendRelance={handleSendRelance}
            loadingId={relanceLoadingId}
            statutFilter={statutFilter}
          />
        ) : isAvoirs ? (
          avoirsPaginated.length === 0 ? (
            <div className="text-center py-16 px-4">
              <FileText className="w-12 h-12 text-gray-300 mx-auto mb-4" />
              <p className="text-gray-500 font-medium">Aucun avoir à afficher</p>
              <p className="text-sm text-gray-400 mt-2">
                Crée un avoir libre via le bouton « Nouvel avoir libre ». La numérotation suit la séquence des avoirs (A-AAAA-NNNN).
              </p>
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px]">
                  <thead>
                    <tr className="border-b border-gray-100 bg-gray-50/50">
                      <th className="text-left py-3 px-4 text-xs font-medium text-gray-500 uppercase">
                        <button type="button" onClick={() => toggleSort("reference")} className="flex items-center gap-1 hover:text-[#1A1110]">
                          Avoir n°
                          {sortBy === "reference" && (sortOrder === "asc" ? " ↑" : " ↓")}
                        </button>
                      </th>
                      <th className="text-left py-3 px-4 text-xs font-medium text-gray-500 uppercase hidden md:table-cell">
                        <button type="button" onClick={() => toggleSort("date")} className="flex items-center gap-1 hover:text-[#1A1110]">
                          Date
                          {sortBy === "date" && (sortOrder === "asc" ? " ↑" : " ↓")}
                        </button>
                      </th>
                      <th className="text-left py-3 px-4 text-xs font-medium text-gray-500 uppercase">État</th>
                      <th className="text-left py-3 px-4 text-xs font-medium text-gray-500 uppercase">Client</th>
                      <th className="text-left py-3 px-4 text-xs font-medium text-gray-500 uppercase">Objet</th>
                      <th className="text-right py-3 px-4 text-xs font-medium text-gray-500 uppercase hidden lg:table-cell">Montant HT</th>
                      <th className="text-right py-3 px-4 text-xs font-medium text-gray-500 uppercase">Montant TTC</th>
                    </tr>
                  </thead>
                  <tbody>
                    {avoirsPaginated.map((avoir) => {
                      const clientNom = avoir.collaboration?.marque?.nom ?? avoir.clientNom ?? "—";
                      const dateAvoir = avoir.dateEmission || avoir.dateDocument || avoir.createdAt;
                      return (
                        <tr
                          key={avoir.id}
                          onClick={() => router.push(`/factures/${avoir.id}`)}
                          className="border-b border-gray-100 transition-colors cursor-pointer hover:bg-gray-50"
                        >
                          <td className="py-4 px-4">
                            <Link
                              href={`/factures/${avoir.id}`}
                              onClick={(e) => e.stopPropagation()}
                              className="font-mono text-sm font-medium text-[#1A1110] hover:underline"
                            >
                              {avoir.reference}
                            </Link>
                          </td>
                          <td className="py-4 px-4 text-sm text-gray-600 hidden md:table-cell">
                            {dateAvoir ? new Date(dateAvoir).toLocaleDateString("fr-FR") : "—"}
                          </td>
                          <td className="py-4 px-4">
                            <FactureStatutBadge statut={avoir.statut} />
                          </td>
                          <td className="py-4 px-4 text-sm text-[#1A1110]">{clientNom}</td>
                          <td className="py-4 px-4 text-sm text-gray-600">{avoir.titre ?? "—"}</td>
                          <td className="py-4 px-4 text-right text-sm text-amber-700 hidden lg:table-cell">
                            {formatMoney(Number(avoir.montantHT), avoir.devise)}
                          </td>
                          <td className="py-4 px-4 text-right text-sm font-semibold text-amber-700">
                            {formatMoney(Number(avoir.montantTTC), avoir.devise)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <FooterTotals items={avoirsFiltered} type="invoice" />
              <Pagination
                page={page}
                totalPages={totalPages}
                total={totalAvoirs}
                perPage={perPage}
                onPageChange={setPage}
                onPerPageChange={(v) => {
                  setPerPage(v);
                  setPage(1);
                }}
              />
            </>
          )
        ) : quotesPaginated.length === 0 ? (
          <div className="text-center py-16">
            <FileText className="w-12 h-12 text-gray-300 mx-auto mb-4" />
            <p className="text-gray-500">Aucun devis trouvé</p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px]">
                <thead>
                  <tr className="border-b border-gray-100 bg-gray-50/50">
                    <th className="w-10 py-4 px-4">
                      <input
                        type="checkbox"
                        checked={quotesPaginated.length > 0 && quotesPaginated.every((q) => selectedIds.has(q.id))}
                        onChange={toggleSelectAll}
                        className="rounded border-gray-300"
                      />
                    </th>
                    <th className="text-left py-4 px-4 text-xs font-semibold text-gray-500 uppercase">
                      <button onClick={() => toggleSort("reference")} className="flex items-center gap-1 hover:text-glowup-licorice">
                        Devis n°
                        {sortBy === "reference" && (sortOrder === "asc" ? " ↑" : " ↓")}
                      </button>
                    </th>
                    <th className="text-left py-4 px-4 text-xs font-semibold text-gray-500 uppercase hidden md:table-cell">
                      <button onClick={() => toggleSort("date")} className="flex items-center gap-1 hover:text-glowup-licorice">
                        Date
                        {sortBy === "date" && (sortOrder === "asc" ? " ↑" : " ↓")}
                      </button>
                    </th>
                    <th className="text-left py-4 px-4 text-xs font-semibold text-gray-500 uppercase hidden md:table-cell">Validité</th>
                    <th className="text-left py-4 px-4 text-xs font-semibold text-gray-500 uppercase">État</th>
                    <th className="text-left py-4 px-4 text-xs font-semibold text-gray-500 uppercase">Client</th>
                    <th className="text-left py-4 px-4 text-xs font-semibold text-gray-500 uppercase hidden lg:table-cell">Talent</th>
                    <th className="text-right py-4 px-4 text-xs font-semibold text-gray-500 uppercase hidden lg:table-cell">Total HT</th>
                    <th className="text-right py-4 px-4 text-xs font-semibold text-gray-500 uppercase">Total TTC</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {quotesPaginated.map((q) => {
                    const isExpired = q.status !== "INVOICED" && new Date(q.validUntil) < new Date();
                    return (
                      <tr
                        key={q.id}
                        className={`hover:bg-gray-50/50 cursor-pointer ${q.status === "CANCELLED" ? "opacity-50" : ""}`}
                        onClick={() => q.status !== "CANCELLED" && router.push(`/factures/${q.id}`)}
                      >
                        <td className="py-3 px-4" onClick={(e) => e.stopPropagation()}>
                          {q.status !== "CANCELLED" && (
                            <input
                              type="checkbox"
                              checked={selectedIds.has(q.id)}
                              onChange={() => toggleSelect(q.id)}
                              className="rounded border-gray-300"
                            />
                          )}
                        </td>
                        <td className="py-3 px-4 font-mono text-sm font-medium text-glowup-licorice">
                          <Link href={`/factures/${q.id}`} onClick={(e) => e.stopPropagation()} className="hover:underline">
                            {q.reference}
                          </Link>
                        </td>
                        <td className="py-3 px-4 text-sm text-gray-600 hidden md:table-cell">
                          {new Date(q.issueDate).toLocaleDateString("fr-FR")}
                        </td>
                        <td className="py-3 px-4 hidden md:table-cell">
                          <span className={isExpired ? "text-red-600 text-sm font-medium" : "text-sm text-gray-600"}>
                            {new Date(q.validUntil).toLocaleDateString("fr-FR")}
                          </span>
                        </td>
                        <td className="py-3 px-4">
                          <QuoteStatutBadge status={q.status} />
                        </td>
                        <td className="py-3 px-4 text-sm text-gray-800">{q.marque?.nom ?? "-"}</td>
                        <td className="py-3 px-4 text-sm text-gray-600 hidden lg:table-cell">
                          {q.talent ? `${q.talent.prenom} ${q.talent.nom}` : "-"}
                        </td>
                        <td className="py-3 px-4 text-right text-sm hidden lg:table-cell">{formatMoney(q.totalHT, q.currency)}</td>
                        <td className="py-3 px-4 text-right text-sm font-medium">{formatMoney(q.totalTTC, q.currency)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <FooterTotals items={quotesPaginated} type="quote" />
            <Pagination
              page={page}
              totalPages={totalPages}
              total={totalQuotes}
              perPage={perPage}
              onPageChange={setPage}
              onPerPageChange={(v) => {
                setPerPage(v);
                setPage(1);
              }}
            />
          </>
        )}
      </div>

      {/* Bandeau info (onglet Factures) */}
      {isInvoices && !infoBannerClosed && (
        <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 flex items-start gap-3">
          <span className="text-lg" aria-hidden>ℹ️</span>
          <div className="flex-1 min-w-0 text-sm text-gray-700">
            Créez, envoyez et suivez l&apos;état de vos factures depuis cette page. Les factures peuvent être envoyées par email, par courrier, ou sauvegardées en format PDF.{" "}
            <button
              type="button"
              onClick={() => {
                setModalType("FACTURE");
                setShowModal(true);
              }}
              className="font-medium text-[#1A1110] hover:underline"
            >
              Commencez par créer une nouvelle facture
            </button>
          </div>
          <button
            type="button"
            onClick={() => {
              setInfoBannerClosed(true);
              if (typeof window !== "undefined") localStorage.setItem("factures-info-banner-closed", "1");
            }}
            className="p-1 text-gray-500 hover:text-gray-700 rounded"
            aria-label="Fermer le bandeau"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Bulk actions bar */}
      {selectedIds.size > 0 && (
        <div className="fixed bottom-0 left-0 right-0 bg-glowup-licorice text-white shadow-lg z-40 safe-area-pb">
          <div className="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between gap-4">
            <span className="text-sm font-medium">{selectedIds.size} élément(s) sélectionné(s)</span>
            <div className="flex items-center gap-2 flex-wrap">
              {isInvoices ? (
                <>
                  <button
                    onClick={handleBulkEnvoyerFactures}
                    disabled={bulkActionLoading}
                    className="flex items-center gap-2 px-4 py-2 rounded-lg bg-white/20 hover:bg-white/30 text-sm font-medium disabled:opacity-50"
                  >
                    {bulkActionLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                    Envoyer
                  </button>
                  {role === "ADMIN" && (
                    <button
                      onClick={handleBulkMarquerPaye}
                      disabled={bulkActionLoading}
                      className="flex items-center gap-2 px-4 py-2 rounded-lg bg-white/20 hover:bg-white/30 text-sm font-medium disabled:opacity-50"
                    >
                      {bulkActionLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                      Marquer payé
                    </button>
                  )}
                </>
              ) : (
                <button
                  onClick={handleBulkConvertirDevis}
                  disabled={bulkActionLoading}
                  className="flex items-center gap-2 px-4 py-2 rounded-lg bg-white/20 hover:bg-white/30 text-sm font-medium disabled:opacity-50"
                >
                  {bulkActionLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileCheck className="w-4 h-4" />}
                  Convertir en facture
                </button>
              )}
              <button
                onClick={handleBulkDownloadPdf}
                disabled={bulkActionLoading}
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-white/20 hover:bg-white/30 text-sm font-medium disabled:opacity-50"
              >
                {bulkActionLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                {bulkActionLoading ? "Préparation…" : "Télécharger ZIP"}
              </button>
              <button
                onClick={handleBulkDownloadPdfEn}
                disabled={bulkActionLoading}
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-white/20 hover:bg-white/30 text-sm font-medium disabled:opacity-50"
              >
                {bulkActionLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Languages className="w-4 h-4" />}
                ZIP (EN)
              </button>
              <button
                onClick={clearSelection}
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-white/20 hover:bg-white/30 text-sm font-medium"
              >
                <X className="w-4 h-4" />
                Annuler
              </button>
            </div>
          </div>
        </div>
      )}

      {showModal && (
        <NouvelleFactureModal
          type={modalType}
          onClose={() => setShowModal(false)}
          onSuccess={() => {
            setShowModal(false);
            fetchFactures();
            fetchQuotes();
          }}
        />
      )}
    </div>
  );
}

function FactureStatutBadge({ statut, isLate }: { statut: string; isLate?: boolean }) {
  if (isLate) {
    return (
      <span className="inline-flex rounded-full border border-red-200 bg-red-50 px-3 py-0.5 text-xs font-medium text-red-700">
        En retard
      </span>
    );
  }
  const config: Record<string, { label: string; className: string }> = {
    BROUILLON: {
      label: "Brouillon",
      className: "border border-gray-200 bg-gray-100 text-gray-600",
    },
    VALIDE: {
      label: "Enregistré",
      className: "border border-[#F5D68B] bg-[#FEF3E2] text-[#8B6914]",
    },
    ENVOYE: {
      label: "Envoyé",
      className: "border border-blue-200 bg-blue-50 text-blue-700",
    },
    PAYE: {
      label: "Payé",
      className: "border border-green-200 bg-green-50 text-green-700",
    },
    ANNULE: {
      label: "Annulé",
      className: "border border-gray-200 bg-gray-50 text-gray-400",
    },
    REFUSE: { label: "Refusé", className: "border border-red-200 bg-red-50 text-red-600" },
  };
  const c = config[statut] || { label: statut, className: "border border-gray-200 bg-gray-100 text-gray-600" };
  return <span className={`inline-flex rounded-full px-3 py-0.5 text-xs font-medium ${c.className}`}>{c.label}</span>;
}

function ClientCell({
  marqueId,
  marqueNom,
  contact,
  isCancelled,
}: {
  marqueId?: string;
  marqueNom?: string;
  contact?: { prenom: string; nom: string } | null;
  isCancelled: boolean;
}) {
  const content = (
    <div className="text-sm text-[#1A1110]">
      {contact && marqueNom ? (
        <>
          <div>À l&apos;attention de {[contact.prenom, contact.nom].filter(Boolean).join(" ")}</div>
          <div className="text-gray-600">au nom et pour le compte de {marqueNom}</div>
        </>
      ) : marqueNom && marqueNom !== "-" ? (
        <span className="font-semibold">{marqueNom}</span>
      ) : (
        "-"
      )}
    </div>
  );
  if (isCancelled || !marqueId) return <div className={isCancelled ? "text-gray-400" : ""}>{content}</div>;
  return (
    <Link href={`/marques/${marqueId}`} onClick={(e) => e.stopPropagation()} className="block hover:underline">
      {content}
    </Link>
  );
}

function QuoteStatutBadge({ status }: { status: string }) {
  const config: Record<string, { label: string; className: string }> = {
    DRAFT: { label: "Brouillon", className: "bg-gray-100 text-gray-600" },
    REGISTERED: { label: "Enregistré", className: "bg-blue-50 text-blue-600" },
    SENT: { label: "Envoyé", className: "bg-amber-50 text-amber-600" },
    VIEWED: { label: "Vu", className: "bg-amber-50 text-amber-600" },
    ACCEPTED: { label: "Accepté", className: "bg-emerald-50 text-emerald-600" },
    DECLINED: { label: "Refusé", className: "bg-red-50 text-red-600" },
    EXPIRED: { label: "Expiré", className: "bg-red-50 text-red-600" },
    INVOICED: { label: "Facturé", className: "bg-green-100 text-green-700" },
    CANCELLED: { label: "Annulé", className: "bg-gray-100 text-gray-500" },
  };
  const c = config[status] || { label: status, className: "bg-gray-100 text-gray-600" };
  return <span className={`inline-flex px-2.5 py-1 rounded-lg text-xs font-medium ${c.className}`}>{c.label}</span>;
}

function FooterTotalsFactures({
  items,
}: {
  items: Array<{
    montantHT?: number;
    montantTTC?: number;
    statut?: string;
    devise?: string | null;
  }>;
}) {
  const list = Array.isArray(items) ? items : [];
  const byCurrency: Record<string, { ht: number; ttc: number; restantDu: number }> = {};
  list.forEach((item) => {
    const cur = (item.devise || "EUR").toUpperCase();
    if (!byCurrency[cur]) byCurrency[cur] = { ht: 0, ttc: 0, restantDu: 0 };
    byCurrency[cur].ht += Number(item.montantHT ?? 0);
    byCurrency[cur].ttc += Number(item.montantTTC ?? 0);
    if (item.statut !== "PAYE") byCurrency[cur].restantDu += Number(item.montantTTC ?? 0);
  });
  const entries = Object.entries(byCurrency);
  if (entries.length === 0) return null;
  return (
    <div className="border-t-2 border-gray-200 bg-gray-50 px-4 py-3">
      <div className="text-sm font-bold text-[#1A1110] mb-2">Total des factures</div>
      <div className="flex flex-wrap gap-6 text-sm">
        {entries.map(([cur, { ht, ttc, restantDu }]) => (
          <div key={cur} className="flex items-center gap-4">
            <span className="font-medium text-[#1A1110]">
              {cur} : Total HT {formatMoney(ht, cur)} | Total TTC {formatMoney(ttc, cur)} | Restant dû{" "}
              <span className={restantDu > 0 ? "font-semibold text-red-600" : "text-green-600"}>
                {formatMoney(restantDu, cur)}
              </span>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function FooterTotals({
  items,
  type,
}: {
  items: Array<{ montantHT?: number; montantTTC?: number; totalHT?: number; totalTTC?: number; currency?: string; devise?: string | null }>;
  type: "invoice" | "quote";
}) {
  const byCurrency: Record<string, { ht: number; ttc: number }> = {};
  items.forEach((item) => {
    const currency =
      type === "invoice"
        ? ((item as any).devise || "EUR").toUpperCase()
        : (item.currency || "EUR").toUpperCase();
    if (!byCurrency[currency]) byCurrency[currency] = { ht: 0, ttc: 0 };
    if (type === "invoice") {
      byCurrency[currency].ht += Number((item as any).montantHT ?? 0);
      byCurrency[currency].ttc += Number((item as any).montantTTC ?? 0);
    } else {
      byCurrency[currency].ht += Number((item as any).totalHT ?? 0);
      byCurrency[currency].ttc += Number((item as any).totalTTC ?? 0);
    }
  });
  const entries = Object.entries(byCurrency);
  if (entries.length === 0) return null;
  return (
    <div className="border-t border-gray-100 bg-gray-50/50 px-4 py-3 flex flex-wrap gap-6 text-sm">
      {entries.map(([cur, { ht, ttc }]) => (
        <span key={cur} className="font-medium text-glowup-licorice">
          {cur} : HT {formatMoney(ht, cur)} — TTC {formatMoney(ttc, cur)}
        </span>
      ))}
    </div>
  );
}

function Pagination({
  page,
  totalPages,
  total,
  perPage,
  onPageChange,
  onPerPageChange,
}: {
  page: number;
  totalPages: number;
  total: number;
  perPage: number;
  onPageChange: (p: number) => void;
  onPerPageChange: (p: number) => void;
}) {
  const start = total === 0 ? 0 : (page - 1) * perPage + 1;
  const end = Math.min(page * perPage, total);
  return (
    <div className="border-t border-gray-100 px-4 py-3 flex flex-col sm:flex-row items-center justify-between gap-3">
      <div className="flex items-center gap-3 text-sm text-gray-600">
        <span>
          {total === 0 ? "0" : `${start} à ${end}`} sur {total}
        </span>
        <select
          value={perPage}
          onChange={(e) => onPerPageChange(Number(e.target.value))}
          className="border border-gray-200 rounded-md px-2 py-1.5 text-sm bg-white"
        >
          {PER_PAGE_OPTIONS.map((n) => (
            <option key={n} value={n}>
              {n} / page
            </option>
          ))}
        </select>
        <span className="text-gray-400">▾</span>
      </div>
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => onPageChange(page - 1)}
          disabled={page <= 1}
          className="p-2 rounded border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed text-sm"
        >
          <ChevronRight className="w-4 h-4 rotate-180" />
        </button>
        <span className="px-3 text-sm text-gray-600">
          &lt; Page {page} / {totalPages} &gt;
        </span>
        <button
          type="button"
          onClick={() => onPageChange(page + 1)}
          disabled={page >= totalPages}
          className="p-2 rounded border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed text-sm"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}

function NouvelleFactureModal({
  type,
  onClose,
  onSuccess,
}: {
  type: "DEVIS" | "FACTURE";
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [loadingCollabs, setLoadingCollabs] = useState(true);
  const [collaborations, setCollaborations] = useState<any[]>([]);
  const [selectedCollab, setSelectedCollab] = useState("");
  const [titre, setTitre] = useState("");

  useEffect(() => {
    fetch("/api/collaborations")
      .then((res) => res.json())
      .then((data) => {
        const all = Array.isArray(data) ? data : data.collaborations || [];
        setCollaborations(all.filter((c: any) => ["GAGNE", "EN_COURS", "PUBLIE", "FACTURE_RECUE"].includes(c.statut)));
        setLoadingCollabs(false);
      });
  }, []);

  const handleSubmit = async () => {
    if (!selectedCollab) return;
    setLoading(true);
    const collab = collaborations.find((c) => c.id === selectedCollab);
    const lignes =
      collab?.livrables?.map((l: any) => ({
        description: l.typeContenu,
        quantite: l.quantite,
        prixUnitaire: Number(l.prixUnitaire),
      })) || [];
    const res = await fetch("/api/documents/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type, collaborationId: selectedCollab, lignes, titre }),
    });
    if (res.ok) onSuccess();
    else alert("Erreur");
    setLoading(false);
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl w-full max-w-lg">
        <div className="flex items-center justify-between p-6 border-b">
          <h2 className="text-xl font-bold">{type === "DEVIS" ? "Nouveau devis" : "Nouvelle facture"}</h2>
          <button onClick={onClose} className="p-2 hover:bg-gray-100 rounded-lg">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-6 space-y-4">
          <div>
            <label className="block text-sm font-medium mb-2">Collaboration *</label>
            {loadingCollabs ? (
              <Loader2 className="w-5 h-5 animate-spin" />
            ) : (
              <select
                value={selectedCollab}
                onChange={(e) => {
                  setSelectedCollab(e.target.value);
                  const c = collaborations.find((x) => x.id === e.target.value);
                  if (c) {
                    setTitre(
                      c.campaignTitle ||
                        `${c.talent.prenom} x ${c.marque.nom}`
                    );
                  }
                }}
                className="w-full px-4 py-3 border rounded-xl"
              >
                <option value="">Sélectionner</option>
                {collaborations.map((c) => {
                  const label = c.campaignTitle
                    ? `${c.reference} — ${c.campaignTitle}`
                    : `${c.reference} - ${c.talent.prenom} x ${c.marque.nom}`;
                  return (
                    <option key={c.id} value={c.id}>
                      {label}
                    </option>
                  );
                })}
              </select>
            )}
          </div>
          <div>
            <label className="block text-sm font-medium mb-2">Titre</label>
            <input type="text" value={titre} onChange={(e) => setTitre(e.target.value)} className="w-full px-4 py-3 border rounded-xl" />
          </div>
        </div>
        <div className="flex justify-end gap-3 p-6 border-t">
          <button onClick={onClose} className="px-6 py-2.5 text-gray-600 hover:bg-gray-100 rounded-xl">
            Annuler
          </button>
          <button
            onClick={handleSubmit}
            disabled={loading || !selectedCollab}
            className="px-6 py-2.5 bg-glowup-rose text-white rounded-xl disabled:opacity-50 flex items-center gap-2"
          >
            {loading && <Loader2 className="w-4 h-4 animate-spin" />}
            Créer
          </button>
        </div>
      </div>
    </div>
  );
}

function formatMoney(amount: number, currency: string | null | undefined = "EUR") {
  return formatMontant(amount, currency);
}

// ============================================
// Composant : Onglet Relances
// ============================================
function formatRelanceDate(date: Date | string | null | undefined): string {
  if (!date) return "—";
  const d = typeof date === "string" ? new Date(date) : date;
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "2-digit" });
}

function RelancesTab({
  items,
  totalItems,
  page,
  perPage,
  onPageChange,
  onPerPageChange,
  onSendRelance,
  loadingId,
  statutFilter,
}: {
  items: Array<{
    doc: DocumentInfo;
    joursRetard: number;
    nextLevel: 1 | 2 | 3 | null;
    nextEligibleIn: number;
    allDone: boolean;
    waiting: boolean;
  }>;
  totalItems: number;
  page: number;
  perPage: number;
  onPageChange: (p: number) => void;
  onPerPageChange: (p: number) => void;
  onSendRelance: (id: string, level: 1 | 2 | 3, clientEmail: string) => void;
  loadingId: string | null;
  statutFilter: string;
}) {
  const totalPages = Math.max(1, Math.ceil(totalItems / perPage));
  const [draft, setDraft] = useState<{
    docId: string;
    level: 1 | 2 | 3;
    clientLabel: string;
    email: string;
  } | null>(null);

  if (items.length === 0) {
    return (
      <div className="text-center py-16 px-4">
        <Bell className="w-12 h-12 text-gray-300 mx-auto mb-4" />
        <p className="text-gray-500 font-medium">
          {statutFilter === "all"
            ? "Aucune facture en retard 🎉"
            : "Aucune facture ne correspond à ce filtre"}
        </p>
        <p className="text-sm text-gray-400 mt-2">
          Les factures envoyées dont la date d&apos;échéance est dépassée apparaîtront ici.
        </p>
      </div>
    );
  }

  return (
    <>
      <div className="px-4 py-3 border-b border-gray-100 bg-gray-50/60 text-xs text-gray-600">
        <span className="font-medium text-gray-700">Règles :</span>{" "}
        R1 dès l&apos;échéance dépassée · R2 après 30 j de retard · R3 après 60 j de retard.
        Les dates et destinataires des relances déjà envoyées sont visibles ci-dessous.
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px]">
          <thead>
            <tr className="border-b border-gray-100 bg-gray-50/50">
              <th className="text-left py-3 px-4 text-xs font-medium text-gray-500 uppercase">Facture n°</th>
              <th className="text-left py-3 px-4 text-xs font-medium text-gray-500 uppercase">Client</th>
              <th className="text-left py-3 px-4 text-xs font-medium text-gray-500 uppercase hidden lg:table-cell">Échéance</th>
              <th className="text-left py-3 px-4 text-xs font-medium text-gray-500 uppercase">Retard</th>
              <th className="text-left py-3 px-4 text-xs font-medium text-gray-500 uppercase">Dernière relance</th>
              <th className="text-left py-3 px-4 text-xs font-medium text-gray-500 uppercase hidden md:table-cell">Historique R1–R3</th>
              <th className="text-right py-3 px-4 text-xs font-medium text-gray-500 uppercase">Montant TTC</th>
              <th className="text-right py-3 px-4 text-xs font-medium text-gray-500 uppercase">Action</th>
            </tr>
          </thead>
          <tbody>
            {items.map(({ doc, joursRetard, nextLevel, nextEligibleIn, allDone, waiting }) => {
              const r1 = doc.relance1SentAt ? new Date(doc.relance1SentAt) : null;
              const r2 = doc.relance2SentAt ? new Date(doc.relance2SentAt) : null;
              const r3 = doc.relance3SentAt ? new Date(doc.relance3SentAt) : null;
              const historyByLevel = new Map(
                (doc.relanceHistory ?? []).map((h) => [h.level, h] as const)
              );
              const last = doc.lastRelance ?? null;
              const lastDate = last?.sentAt
                ? new Date(last.sentAt)
                : r3 || r2 || r1;
              const lastLevel = last?.level ?? (r3 ? 3 : r2 ? 2 : r1 ? 1 : null);
              const lastEmail =
                last?.sentTo ||
                doc.relanceDestinataire ||
                doc.clientEmail ||
                doc.collaboration?.marqueContact?.email ||
                null;
              const lastBy = last?.sentBy
                ? `${last.sentBy.prenom} ${last.sentBy.nom}`.trim()
                : null;
              const nextEmail =
                doc.relanceDestinataire ||
                doc.clientEmail ||
                doc.collaboration?.marqueContact?.email ||
                null;
              const marqueNom = doc.collaboration?.marque?.nom ?? doc.clientNom ?? "—";
              const isLoading = loadingId === doc.id;
              return (
                <tr key={doc.id} className="border-b border-gray-100 hover:bg-gray-50">
                  <td className="py-4 px-4">
                    <Link href={`/factures/${doc.id}`} className="font-mono text-sm font-medium text-[#1A1110] hover:underline">
                      {doc.reference}
                    </Link>
                  </td>
                  <td className="py-4 px-4 text-sm text-[#1A1110]">
                    <div className="font-medium">{marqueNom}</div>
                    {nextEmail && (
                      <div className="text-xs text-gray-500 truncate max-w-[220px]" title={nextEmail}>
                        {nextEmail}
                      </div>
                    )}
                  </td>
                  <td className="py-4 px-4 text-sm text-gray-600 hidden lg:table-cell">
                    {doc.dateEcheance ? new Date(doc.dateEcheance).toLocaleDateString("fr-FR") : "—"}
                  </td>
                  <td className="py-4 px-4">
                    <span className="inline-flex items-center gap-1 rounded-full bg-red-50 text-red-700 px-2.5 py-0.5 text-xs font-semibold">
                      <Clock className="w-3 h-3" />
                      {joursRetard} j
                    </span>
                  </td>
                  <td className="py-4 px-4">
                    {lastLevel && lastDate ? (
                      <div className="text-sm text-[#1A1110]">
                        <div className="font-medium">
                          R{lastLevel} · {formatRelanceDate(lastDate)}
                        </div>
                        {lastEmail && (
                          <div className="text-xs text-gray-500 truncate max-w-[200px]" title={lastEmail}>
                            {lastEmail}
                          </div>
                        )}
                        {lastBy && (
                          <div className="text-[11px] text-gray-400 truncate max-w-[200px]">
                            par {lastBy}
                          </div>
                        )}
                      </div>
                    ) : (
                      <span className="text-xs text-gray-400 italic">Jamais relancée</span>
                    )}
                  </td>
                  <td className="py-4 px-4 hidden md:table-cell">
                    <div className="flex flex-col gap-1">
                      {([1, 2, 3] as const).map((level) => {
                        const date = level === 1 ? r1 : level === 2 ? r2 : r3;
                        const hist = historyByLevel.get(level);
                        const email = hist?.sentTo;
                        return (
                          <div key={level} className="flex items-center gap-2 text-xs">
                            <RelanceDot done={!!date} label={String(level)} date={date} />
                            <span className={date ? "text-gray-700" : "text-gray-400"}>
                              {date
                                ? `${formatRelanceDate(date)}${email ? ` · ${email}` : ""}`
                                : `R${level} non envoyée`}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </td>
                  <td className="py-4 px-4 text-right text-sm font-semibold text-red-600">
                    {formatMoney(Number(doc.montantTTC), doc.devise)}
                  </td>
                  <td className="py-4 px-4 text-right">
                    {nextLevel ? (
                      <button
                        type="button"
                        onClick={() =>
                          setDraft({
                            docId: doc.id,
                            level: nextLevel,
                            clientLabel: marqueNom,
                            email: nextEmail || "",
                          })
                        }
                        disabled={isLoading}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors disabled:opacity-50 ${
                          nextLevel === 1
                            ? "bg-amber-500 hover:bg-amber-600 text-white"
                            : nextLevel === 2
                              ? "bg-orange-500 hover:bg-orange-600 text-white"
                              : "bg-red-600 hover:bg-red-700 text-white"
                        }`}
                        title={
                          nextEmail
                            ? `Envoyer à ${nextEmail} depuis comptabilite@glowupagence.fr`
                            : "Indiquer le mail du client puis envoyer"
                        }
                      >
                        {isLoading ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Mail className="w-3.5 h-3.5" />
                        )}
                        {nextLevel === 1 ? "Faire 1ère relance" : nextLevel === 2 ? "Faire 2ème relance" : "Faire 3ème relance"}
                      </button>
                    ) : waiting ? (
                      <span className="text-xs text-gray-500 italic">
                        Prochaine dans {nextEligibleIn} j
                      </span>
                    ) : allDone ? (
                      <span className="text-xs text-gray-500 italic">3 relances envoyées</span>
                    ) : (
                      <span className="text-xs text-gray-500 italic">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="border-t border-gray-100 px-4 py-3 flex flex-col sm:flex-row items-center justify-between gap-3">
        <div className="flex items-center gap-3 text-sm text-gray-600">
          <span>
            {totalItems === 0 ? "0" : `${(page - 1) * perPage + 1} à ${Math.min(page * perPage, totalItems)}`} sur {totalItems}
          </span>
          <select
            value={perPage}
            onChange={(e) => onPerPageChange(Number(e.target.value))}
            className="border border-gray-200 rounded-md px-2 py-1.5 text-sm bg-white"
          >
            {PER_PAGE_OPTIONS.map((n) => (
              <option key={n} value={n}>
                {n} / page
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onPageChange(page - 1)}
            disabled={page <= 1}
            className="p-2 rounded border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed text-sm"
          >
            <ChevronRight className="w-4 h-4 rotate-180" />
          </button>
          <span className="px-3 text-sm text-gray-600">
            Page {page} / {totalPages}
          </span>
          <button
            type="button"
            onClick={() => onPageChange(page + 1)}
            disabled={page >= totalPages}
            className="p-2 rounded border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed text-sm"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {draft && (
        <div
          className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 p-4"
          onClick={() => (loadingId ? null : setDraft(null))}
        >
          <div
            className="w-full max-w-md rounded-xl border border-gray-200 bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-semibold text-[#1A1110]">
              {draft.level === 1 ? "1ère" : draft.level === 2 ? "2ème" : "3ème"} relance —{" "}
              {draft.clientLabel}
            </h3>
            <p className="mt-1 text-xs text-gray-500">Depuis comptabilite@glowupagence.fr</p>
            <label className="mt-4 block text-xs font-medium text-gray-600">
              Mail du client
              <input
                type="email"
                autoFocus
                value={draft.email}
                onChange={(e) =>
                  setDraft((prev) => (prev ? { ...prev, email: e.target.value } : prev))
                }
                placeholder="contact@marque.com"
                disabled={!!loadingId}
                className="mt-1.5 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:opacity-50"
              />
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                disabled={!!loadingId}
                onClick={() => setDraft(null)}
                className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={!!loadingId || !draft.email.trim()}
                onClick={() => {
                  const payload = draft;
                  setDraft(null);
                  void onSendRelance(payload.docId, payload.level, payload.email);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1A1110] px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
              >
                {loadingId === draft.docId ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Mail className="h-3.5 w-3.5" />
                )}
                Envoyer
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function RelanceDot({ done, label, date }: { done: boolean; label: string; date: Date | null }) {
  return (
    <div
      title={done && date ? `Envoyée le ${date.toLocaleDateString("fr-FR")}` : `Relance ${label} non envoyée`}
      className={`flex items-center justify-center w-6 h-6 rounded-full text-[10px] font-bold border shrink-0 ${
        done
          ? "bg-emerald-500 text-white border-emerald-600"
          : "bg-gray-100 text-gray-400 border-gray-200"
      }`}
    >
      {label}
    </div>
  );
}
