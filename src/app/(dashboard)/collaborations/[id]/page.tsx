"use client";

import { useState, useEffect } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import Link from "next/link";
import { useNomCampagneGate } from "@/components/nom-campagne-gate-provider";
import { normalizeLabel } from "@/lib/nom-campagne-gate-paths";
import { LISTE_PAYS } from "@/lib/pays";
import { downloadHref } from "@/lib/download";
import {
  ArrowLeft,
  Pencil,
  Trash2,
  Building2,
  Euro,
  Loader2,
  ArrowRight,
  Clock,
  CheckCircle2,
  XCircle,
  Eye,
  FileText,
  ExternalLink,
  AlertTriangle,
  Package,
  Download,
  Receipt,
  Calendar,
  MoreHorizontal,
  Copy,
  Share2,
  Check,
  ChevronRight,
  Upload,
  Search,
  Sparkles,
  MessageSquare,
  FileSignature,
  RefreshCw,
  Languages,
  UserRound,
  UserMinus,
  BarChart3,
} from "lucide-react";
import { MentionTextarea, renderCommentWithMentions, type MentionableUser } from "@/components/MentionTextarea";
import { RichTextEditor } from "@/components/ui/RichTextEditor";
import ContratMarqueBloc from "@/components/collaboration/ContratMarqueBloc";
import ContratUploadModal from "@/components/collaboration/ContratUploadModal";
import { canManageCollabContratTalent } from "@/lib/collab-contrat-access";
import CollabStatsTab from "@/components/collaboration/CollabStatsTab";
import DelegationBanner from "@/components/delegation/DelegationBanner";
import { DEVISES, formatMontant, type DeviseCode } from "@/lib/devises";
import {
  CANONICAL_AGENCE_SIGNATURE_EMAIL,
  resolveAgenceSignatureEmail,
} from "@/lib/agence-signature";

interface Livrable {
  id: string;
  typeContenu: string;
  quantite: number;
  prixUnitaire: number;
  description: string | null;
}

interface DocumentInfo {
  id: string;
  reference: string;
  type: string;
  statut: string;
  montantHT?: number;
  montantTTC: number;
  devise?: string | null;
  dateEmission: string | null;
  avoirRef: string | null;
  factureRef: string | null;
  signatureStatus?: string | null;
  signatureSubmissionId?: string | null;
  signatureSentAt?: string | null;
  signatureSignedAt?: string | null;
  signatureSignerEmail?: string | null;
  signedDocumentUrl?: string | null;
  signaturesCount?: number;
  signaturesTotal?: number;
  events?: { id: string }[];
}

interface CollabDetail {
  id: string;
  reference: string;
  source: string;
  description: string | null;
  livrables: Livrable[];
  montantBrut: number;
  commissionPercent: number;
  commissionEuros: number;
  montantNet: number;
  statut: string;
  raisonPerdu: string | null;
  lienPublication: string | null;
  datePublication: string | null;
  isStory: boolean;
  isLongTerme: boolean;
  createdAt: string;
  factureTalentUrl: string | null;
  factureTalentRecueAt: string | null;
  factureValidee: boolean;
  factureValideeAt: string | null;
  marquePayeeAt: string | null;
  paidAt: string | null;
  cycles?: Array<{
    id: string;
    numero: number;
    description: string | null;
    montantBrut: number | string;
    commissionEuros: number | string;
    montantNet: number | string;
    statut: string;
    factureTalentUrl: string | null;
    factureTalentRecueAt: string | null;
    paidAt: string | null;
  }>;
  contratSubmissionId?: string | null;
  contratStatut?: string;
  contratEnvoyeAt?: string | null;
  contratTalentSigneAt?: string | null;
  contratSigneAt?: string | null;
  contratDocusealTemplateId?: number | null;
  contratFichierUrl?: string | null;
  contratTitre?: string | null;
  contratSignataires?: Array<{ name?: string; email?: string; role?: string }> | null;
  contratMarquePdfUrl?: string | null;
  contratMarqueStatut?: string | null;
  contratMarqueEnvoyeJuristeAt?: string | null;
  contratMarqueApprouveAt?: string | null;
  contratMarqueSigneAt?: string | null;
  contratMarqueMode?: string | null;
  contratMarqueContactNom?: string | null;
  contratMarqueContactEmail?: string | null;
  contratMarqueContactTelephone?: string | null;
  accountManagerId?: string | null;
  dateAssignationAM?: string | null;
  isPrivate?: boolean;
  accountManager?: {
    id?: string;
    prenom?: string | null;
    nom?: string | null;
    role?: string | null;
  } | null;
  contactKind?: string | null;
  contactAgence?: string | null;
  nomMarqueVerifieAt?: string | null;
  negociation?: {
    contactKind?: string | null;
    contactAgence?: string | null;
    contactMarque?: string | null;
    emailContact?: string | null;
  } | null;
  talent: {
    id: string;
    prenom: string;
    nom: string;
    email: string;
    photo: string | null;
    raisonSociale?: string | null;
    siret?: string | null;
    adresse?: string | null;
    codePostal?: string | null;
    ville?: string | null;
    pays?: string | null;
    managerId?: string;
    manager?: { prenom: string; nom: string } | null;
    delegations?: {
      actif: boolean;
      tmRelaiId?: string;
      tmRelai?: { prenom: string; nom: string } | null;
    }[];
  };
  marque: { 
    id: string; 
    nom: string; 
    secteur: string | null;
    raisonSociale?: string;
    adresseRue?: string;
    codePostal?: string;
    ville?: string;
    pays?: string;
    siret?: string;
    numeroTVA?: string;
    devise?: string | null;
    email?: string | null;
    contacts?: Array<{
      id: string;
      email: string | null;
      nom: string;
      prenom: string | null;
      telephone?: string | null;
      poste?: string | null;
      principal: boolean;
    }>;
  };
  documents?: DocumentInfo[];
  comments?: Array<{
    id: string;
    content: string;
    createdAt: string;
    user: { id: string; prenom: string; nom: string };
  }>;
  contratMarqueCommentaires?: Array<{
    id: string;
    auteur: string;
    auteurRole: string;
    contenu: string;
    createdAt: string;
  }>;
}

const STATUTS = [
  { value: "NEGO", label: "En négo", color: "bg-amber-500", bgLight: "bg-amber-50", textColor: "text-amber-600", icon: Clock },
  { value: "GAGNE", label: "Gagné", color: "bg-emerald-500", bgLight: "bg-emerald-50", textColor: "text-emerald-600", icon: CheckCircle2 },
  { value: "PERDU", label: "Perdu", color: "bg-red-500", bgLight: "bg-red-50", textColor: "text-red-600", icon: XCircle },
  { value: "EN_COURS", label: "En cours", color: "bg-blue-500", bgLight: "bg-blue-50", textColor: "text-blue-600", icon: ArrowRight },
  { value: "PUBLIE", label: "Publié", color: "bg-violet-500", bgLight: "bg-violet-50", textColor: "text-violet-600", icon: Eye },
  { value: "FACTURE_RECUE", label: "Facturé", color: "bg-orange-500", bgLight: "bg-orange-50", textColor: "text-orange-600", icon: FileText },
  { value: "PAYE", label: "Payé", color: "bg-green-500", bgLight: "bg-green-50", textColor: "text-green-600", icon: Euro },
];

const WORKFLOW = {
  NEGO: ["GAGNE", "PERDU"],
  GAGNE: ["EN_COURS", "PERDU"],
  EN_COURS: ["PUBLIE", "PERDU"],
  PUBLIE: ["FACTURE_RECUE"],
  FACTURE_RECUE: ["PAYE"],
  PAYE: [],
  PERDU: [],
};

const TYPE_LABELS: Record<string, string> = {
  STORY: "Story", STORY_CONCOURS: "Story Concours", POST: "Post",
  POST_CONCOURS: "Post Concours", POST_COMMUN: "Post Commun",
  POST_CROSSPOST: "IG Post Crosspost", REEL: "Reel", REEL_CROSSPOST: "IG Réel Crosspost", REEL_CONCOURS: "IG Réel Jeu Concours",
  TIKTOK_VIDEO: "Vidéo TikTok", TIKTOK_VIDEO_CONCOURS: "TikTok Jeu Concours",
  YOUTUBE_VIDEO: "Vidéo YouTube", YOUTUBE_SHORT: "YouTube Short",
  SNAPCHAT_STORY: "Snapchat Story", SNAPCHAT_SPOTLIGHT: "Snapchat Spotlight",
  EVENT: "Event", SHOOTING: "Shooting", AMBASSADEUR: "Ambassadeur",
};

const ROLES_ANNULER_DEVIS = new Set(["ADMIN", "HEAD_OF", "HEAD_OF_INFLUENCE", "HEAD_OF_SALES", "BUSINESS_DEVELOPER", "TM", "CM"]);

function devisALieUneFactureActive(doc: DocumentInfo, docs: DocumentInfo[]): boolean {
  return docs.some(
    (d) =>
      d.type === "FACTURE" &&
      d.statut !== "ANNULE" &&
      !d.avoirRef &&
      d.factureRef === doc.reference
  );
}

function canAnnulerDevisPourRefaire(doc: DocumentInfo, docs: DocumentInfo[], role: string): boolean {
  if (doc.type !== "DEVIS" || doc.statut === "ANNULE" || doc.avoirRef) return false;
  if (doc.signatureStatus === "SIGNED") return false;
  if (devisALieUneFactureActive(doc, docs)) return false;
  return ROLES_ANNULER_DEVIS.has(role);
}

function formatContratLivrablesText(livrables: Livrable[]): string {
  return livrables
    .map((l) => {
      const label = TYPE_LABELS[l.typeContenu] || l.typeContenu;
      const line = `${l.quantite}× ${label}`;
      const desc = l.description?.trim();
      return desc ? `${line} — ${desc}` : line;
    })
    .join("\n");
}

function formatContratDateFr(iso: string | null | undefined): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleDateString("fr-FR", {
      day: "numeric",
      month: "long",
      year: "numeric",
    });
  } catch {
    return "";
  }
}

export default function CollabDetailPage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { data: session } = useSession();
  const { locked: crmLocked, refresh: refreshNomCampagneGate } = useNomCampagneGate();
  const [collab, setCollab] = useState<CollabDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [mainTab, setMainTab] = useState<"overview" | "stats">("overview");
  const [updating, setUpdating] = useState(false);
  const [generatingDoc, setGeneratingDoc] = useState(false);
  const [showPerduModal, setShowPerduModal] = useState(false);
  const [raisonPerdu, setRaisonPerdu] = useState("");
  const [showPublieModal, setShowPublieModal] = useState(false);
  const [lienPublication, setLienPublication] = useState("");
  const [publieIsStory, setPublieIsStory] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showCompleteMarqueModal, setShowCompleteMarqueModal] = useState(false);
  const [pendingDocType, setPendingDocType] = useState<"DEVIS" | "FACTURE" | null>(null);
  const [marqueFormData, setMarqueFormData] = useState({
    raisonSociale: "", adresseRue: "", codePostal: "", ville: "", pays: "France", siret: "", numeroTVA: "",
  });
  // Recherche Pappers (modal compléter marque)
  const [pappersSearchQuery, setPappersSearchQuery] = useState("");
  const [pappersSearching, setPappersSearching] = useState(false);
  const [pappersSearchResults, setPappersSearchResults] = useState<any[]>([]);
  const [pappersShowResults, setPappersShowResults] = useState(false);
  const [savingMarque, setSavingMarque] = useState(false);
  const [selectedFactureTalent, setSelectedFactureTalent] = useState<File | null>(null);
  const [uploadingFactureTalent, setUploadingFactureTalent] = useState(false);
  const [selectedDevisSigne, setSelectedDevisSigne] = useState<File | null>(null);
  const [uploadingDevisSigne, setUploadingDevisSigne] = useState(false);
  const [validatingFacture, setValidatingFacture] = useState(false);
  const [refusingFacture, setRefusingFacture] = useState(false);
  const [showRefusFactureModal, setShowRefusFactureModal] = useState(false);
  const [raisonRefusFacture, setRaisonRefusFacture] = useState("");
  const [facturePreviewUrl, setFacturePreviewUrl] = useState<string | null>(null);
  const [showNotesModal, setShowNotesModal] = useState(false);
  const [notesDevis, setNotesDevis] = useState("");
  const [inclureCgvDevis, setInclureCgvDevis] = useState(true);
  const [langueDevis, setLangueDevis] = useState<"fr" | "en">("fr");
  const [deviseDevis, setDeviseDevis] = useState<DeviseCode>("EUR");
  const [paysDevis, setPaysDevis] = useState("France");
  const [numeroTVADevis, setNumeroTVADevis] = useState("");
  const [delaiPaiementJours, setDelaiPaiementJours] = useState<number>(30);
  const [pendingGenerateType, setPendingGenerateType] = useState<"DEVIS" | "FACTURE" | null>(null);
  const [showEditDocModal, setShowEditDocModal] = useState(false);
  const [editingDoc, setEditingDoc] = useState<DocumentInfo | null>(null);
  const [showSignatureModal, setShowSignatureModal] = useState(false);
  const [showAnnulerDevisModal, setShowAnnulerDevisModal] = useState(false);
  const [devisToAnnuler, setDevisToAnnuler] = useState<DocumentInfo | null>(null);
  const [motifAnnulerDevis, setMotifAnnulerDevis] = useState("");
  const [annulerDevisLoading, setAnnulerDevisLoading] = useState(false);
  const [signatureDoc, setSignatureDoc] = useState<DocumentInfo | null>(null);
  const [signatureEmail, setSignatureEmail] = useState("");
  const [signatureSignerName, setSignatureSignerName] = useState("");
  const [signatureAgenceEmail, setSignatureAgenceEmail] = useState("");
  const [signatureAgenceName, setSignatureAgenceName] = useState("");
  const [signatureSending, setSignatureSending] = useState(false);
  const [checkingSignatureDocId, setCheckingSignatureDocId] = useState<string | null>(null);
  const [editFormData, setEditFormData] = useState<{
    titre: string;
    commentaires: string;
    typeTVA: string;
    clientZone?: string;
    dateEmission: string;
    dateEcheance: string;
    poClient: string;
    modePaiement: string;
    referencePaiement: string;
    inclureCgv: boolean;
    langueDocument: "fr" | "en";
    devise: DeviseCode;
    clientNom: string;
    clientAdresse: string;
    clientCodePostal: string;
    clientVille: string;
    clientPays: string;
    clientSiret: string;
    clientTva: string;
    clientAttention: string;
    lignes: Array<{
      description: string;
      quantite: number;
      prixUnitaire: number;
    }>;
  }>({
    titre: "",
    commentaires: "",
    typeTVA: "FRANCE",
    dateEmission: "",
    dateEcheance: "",
    poClient: "",
    modePaiement: "Virement",
    referencePaiement: "",
    inclureCgv: true,
    langueDocument: "fr",
    devise: "EUR",
    clientNom: "",
    clientAdresse: "",
    clientCodePostal: "",
    clientVille: "",
    clientPays: "",
    clientSiret: "",
    clientTva: "",
    clientAttention: "",
    lignes: [],
  });
  const [editModalTab, setEditModalTab] = useState<"general" | "lignes" | "facturation" | "coordonnees">("general");
  const [savingDoc, setSavingDoc] = useState(false);
  const [commentOpen, setCommentOpen] = useState(false);
  const [commentContent, setCommentContent] = useState("");
  const [commentSubmitting, setCommentSubmitting] = useState(false);
  const [mentionableUsers, setMentionableUsers] = useState<MentionableUser[]>([]);
  const [effectiveRole, setEffectiveRole] = useState<string | null>(null);
  const [effectiveUserId, setEffectiveUserId] = useState<string | null>(null);
  const [effectiveUserName, setEffectiveUserName] = useState<string | null>(null);
  const [contratSending, setContratSending] = useState(false);
  const [showContratPreviewModal, setShowContratPreviewModal] = useState(false);
  const [showContratUploadModal, setShowContratUploadModal] = useState(false);
  const [contratPreviewForm, setContratPreviewForm] = useState({
    talent_nom: "",
    societe_nom: "",
    siret: "",
    adresse_talent: "",
    marque: "",
    livrables: "",
    montant_net_talent: "",
  });
  const [editingCollabDate, setEditingCollabDate] = useState(false);
  const [collabDateDraft, setCollabDateDraft] = useState("");
  const [savingCollabDate, setSavingCollabDate] = useState(false);
  const [editingNomMarque, setEditingNomMarque] = useState(false);
  const [nomMarqueDraft, setNomMarqueDraft] = useState("");
  const [nomMarqueConfirm, setNomMarqueConfirm] = useState("");
  const [savingNomMarque, setSavingNomMarque] = useState(false);
  const [accountManagers, setAccountManagers] = useState<
    Array<{ id: string; prenom: string; nom: string; email: string }>
  >([]);
  const [selectedAmId, setSelectedAmId] = useState("");
  const [assigningAm, setAssigningAm] = useState(false);

  useEffect(() => { if (params.id) fetchCollab(); }, [params.id]);

  // Auto-ouvre la double saisie si le nom de marque n'est pas encore vérifié
  useEffect(() => {
    if (!collab) return;
    if (effectiveRole === "STRATEGY_PLANNER" || effectiveRole === "ASSISTANTE_TM") return;
    const force = searchParams.get("corrigerMarque") === "1";
    const needsVerify = !collab.nomMarqueVerifieAt;
    if (force || (crmLocked && needsVerify) || needsVerify) {
      // Champs vides : elles doivent retaper le nom (pas de préremplissage)
      setNomMarqueDraft("");
      setNomMarqueConfirm("");
      setEditingNomMarque(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collab?.id, crmLocked, collab?.nomMarqueVerifieAt, effectiveRole]);

  useEffect(() => {
    const fetchMe = async () => {
      try {
        const r = await fetch("/api/auth/me");
        if (r.ok) {
          const data = await r.json();
          setEffectiveRole(data.role ?? null);
          setEffectiveUserId(data.id ?? null);
          setEffectiveUserName(data.name ?? null);
        }
      } catch {
        setEffectiveRole(null);
      }
    };
    fetchMe();
  }, []);

  useEffect(() => {
    const fetchMentionable = async () => {
      try {
        const r = await fetch("/api/users/mentionable");
        if (r.ok) {
          const data = await r.json();
          setMentionableUsers(data);
        }
      } catch {
        // ignore
      }
    };
    if (params.id) fetchMentionable();
  }, [params.id]);

  useEffect(() => {
    const canFetchAm =
      effectiveRole === "ADMIN" || (effectiveRole === "HEAD_OF_SALES" || effectiveRole === "BUSINESS_DEVELOPER");
    if (!canFetchAm) return;
    const fetchAms = async () => {
      try {
        const r = await fetch("/api/users?role=CM");
        if (!r.ok) return;
        const data = await r.json();
        if (Array.isArray(data)) {
          setAccountManagers(
            data.map((u: { id: string; prenom: string; nom: string; email: string }) => ({
              id: u.id,
              prenom: u.prenom,
              nom: u.nom,
              email: u.email,
            }))
          );
        }
      } catch {
        // ignore
      }
    };
    fetchAms();
  }, [effectiveRole]);

  useEffect(() => {
    setSelectedAmId(collab?.accountManagerId || "");
  }, [collab?.accountManagerId]);

  const pendingSignatureDocs = (collab?.documents || []).filter(
    (d) => d.type === "DEVIS" && d.signatureStatus === "PENDING"
  );
  const hasPendingSignature = pendingSignatureDocs.length > 0;

  useEffect(() => {
    if (!hasPendingSignature) return;
    const docIds = pendingSignatureDocs.map((d) => d.id);
    const interval = setInterval(async () => {
      for (const docId of docIds) {
        await fetch(`/api/documents/${docId}/check-signature-status`);
      }
      await fetchCollab();
    }, 30000);
    return () => clearInterval(interval);
  }, [hasPendingSignature, pendingSignatureDocs.map((d) => d.id).join(",")]);

  const fetchCollab = async () => {
    try {
      const res = await fetch(`/api/collaborations/${params.id}`);
      if (res.ok) setCollab(await res.json());
    } catch (error) { console.error("Erreur:", error); }
    finally { setLoading(false); }
  };

  const saveNomMarque = async () => {
    if (!collab) return;
    const nom = nomMarqueDraft.trim();
    const confirm = nomMarqueConfirm.trim();
    if (!nom) {
      alert("Indiquez le nom de la marque.");
      return;
    }
    if (!confirm) {
      alert("Confirmez le nom de la marque (2e saisie).");
      return;
    }
    if (normalizeLabel(nom) !== normalizeLabel(confirm)) {
      alert("Les deux saisies ne correspondent pas.");
      return;
    }
    setSavingNomMarque(true);
    try {
      const res = await fetch(`/api/collaborations/${collab.id}/corriger-marque`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nomMarque: nom, nomMarqueConfirm: confirm }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || data.error || "Erreur lors de la correction");
        return;
      }
      const savedNom = String(data?.marque?.nom || "").trim();
      if (!savedNom) {
        alert("La correction n'a pas été enregistrée. Réessaie.");
        return;
      }
      setEditingNomMarque(false);
      await fetchCollab();
      const gate = await refreshNomCampagneGate();
      if (gate.locked || searchParams.get("corrigerMarque") === "1") {
        router.push("/collaborations/rattrapage-marques");
      } else {
        router.push("/dashboard");
      }
    } catch {
      alert("Erreur lors de la correction");
    } finally {
      setSavingNomMarque(false);
    }
  };

  const openContratPreviewModal = () => {
    if (!collab) return;
    const t = collab.talent;
    const adresse = [t.adresse, t.codePostal, t.ville, t.pays].filter(Boolean).join(", ");
    setContratPreviewForm({
      talent_nom: `${t.prenom} ${t.nom}`.trim(),
      societe_nom: t.raisonSociale ?? "",
      siret: t.siret ?? "",
      adresse_talent: adresse,
      marque: collab.marque.nom ?? "",
      livrables: formatContratLivrablesText(collab.livrables),
      montant_net_talent: String(collab.montantNet ?? ""),
    });
    setShowContratPreviewModal(true);
  };

  const confirmContratEnvoi = async () => {
    if (!collab?.id) return;
    setContratSending(true);
    try {
      const res = await fetch(`/api/collaborations/${collab.id}/contrat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          talent_nom: contratPreviewForm.talent_nom,
          societe_nom: contratPreviewForm.societe_nom,
          siret: contratPreviewForm.siret,
          adresse_talent: contratPreviewForm.adresse_talent,
          marque: contratPreviewForm.marque,
          livrables: contratPreviewForm.livrables,
          montant_net_talent: contratPreviewForm.montant_net_talent,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(typeof data.error === "string" ? data.error : "Erreur lors de l'envoi du contrat");
        return;
      }
      setShowContratPreviewModal(false);
      await fetchCollab();
    } catch {
      alert("Erreur réseau");
    } finally {
      setContratSending(false);
    }
  };

  const handleDelete = async () => {
    if (!confirm("Supprimer cette collaboration ?")) return;
    await fetch(`/api/collaborations/${params.id}`, { method: "DELETE" });
    router.push("/collaborations");
  };

  const updateStatut = async (newStatut: string, extraData?: object) => {
    setUpdating(true);
    try {
      const res = await fetch(`/api/collaborations/${params.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ statut: newStatut, ...extraData }),
      });
      if (res.ok) { setCollab(await res.json()); setShowPerduModal(false); setShowPublieModal(false); }
    } finally { setUpdating(false); }
  };

  const toDateInputValue = (iso: string) => {
    const d = new Date(iso);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  };

  const saveCollabDate = async () => {
    if (!collab?.id || !collabDateDraft) return;
    setSavingCollabDate(true);
    try {
      const res = await fetch(`/api/collaborations/${collab.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ createdAt: collabDateDraft }),
      });
      if (res.ok) {
        setCollab(await res.json());
        setEditingCollabDate(false);
      } else {
        const d = await res.json().catch(() => ({}));
        alert(d.error || "Impossible de modifier la date");
      }
    } finally {
      setSavingCollabDate(false);
    }
  };

  const assignAccountManager = async () => {
    if (!collab?.id || !selectedAmId) return;
    setAssigningAm(true);
    try {
      const res = await fetch(`/api/collaborations/${collab.id}/assigner-am`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountManagerId: selectedAmId }),
      });
      if (res.ok) {
        await fetchCollab();
      } else {
        const d = await res.json().catch(() => ({}));
        alert(d.error || "Impossible d'assigner l'Account Manager");
      }
    } catch (e) {
      console.error(e);
      alert("Erreur lors de l'assignation");
    } finally {
      setAssigningAm(false);
    }
  };

  const removeAccountManager = async () => {
    if (!collab?.id || !collab.accountManagerId) return;
    if (!confirm("Retirer l'Account Manager de cette collaboration ?")) return;
    setAssigningAm(true);
    try {
      const res = await fetch(`/api/collaborations/${collab.id}/assigner-am`, {
        method: "DELETE",
      });
      if (res.ok) {
        await fetchCollab();
      } else {
        const d = await res.json().catch(() => ({}));
        alert(d.error || "Impossible de retirer l'Account Manager");
      }
    } catch (e) {
      console.error(e);
      alert("Erreur lors du retrait");
    } finally {
      setAssigningAm(false);
    }
  };

  const handleStatutChange = (newStatut: string) => {
    if (newStatut === "PERDU") setShowPerduModal(true);
    else if (newStatut === "PUBLIE") {
      setLienPublication(collab?.lienPublication || "");
      setPublieIsStory(collab?.isStory || false);
      setShowPublieModal(true);
    }
    else updateStatut(newStatut);
  };

  const marquerMarquePayee = async () => {
    if (!collab?.id) return;
    setUpdating(true);
    try {
      const res = await fetch(`/api/collaborations/${collab.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ marquePayeeAt: new Date().toISOString() }),
      });
      if (res.ok) setCollab(await res.json());
      else { const d = await res.json(); alert(d.error || "Erreur"); }
    } catch (e) { console.error(e); alert("Erreur"); }
    finally { setUpdating(false); }
  };

  const confirmPerdu = () => { if (!raisonPerdu.trim()) return alert("Indiquez la raison"); updateStatut("PERDU", { raisonPerdu }); };
  const confirmPublie = () => {
    const lien = lienPublication.trim();
    if (!publieIsStory && !lien) {
      alert("Ajoutez le lien de publication, ou cochez « Story » s'il n'y a pas de lien.");
      return;
    }
    updateStatut("PUBLIE", {
      lienPublication: publieIsStory ? null : lien,
      isStory: publieIsStory,
      datePublication: new Date().toISOString(),
    });
  };

  const checkMarqueInfos = (type: "DEVIS" | "FACTURE"): boolean => {
    if (!collab) return false;
    const marque = collab.marque as any;
    return !!(marque.adresseRue && marque.codePostal && marque.ville);
  };

  const initMarqueForm = () => {
    if (!collab) return;
    const marque = collab.marque as any;
    setMarqueFormData({
      raisonSociale: marque.raisonSociale || marque.nom || "",
      adresseRue: marque.adresseRue || "", codePostal: marque.codePostal || "",
      ville: marque.ville || "", pays: marque.pays || "France",
      siret: marque.siret || "", numeroTVA: marque.numeroTVA || "",
    });
  };

  const saveMarqueAndGenerate = async () => {
    if (!collab || !pendingDocType) return;
    setSavingMarque(true);
    try {
      const res = await fetch(`/api/marques/${collab.marque.id}`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(marqueFormData),
      });
      if (res.ok) { setShowCompleteMarqueModal(false); setPappersShowResults(false); setPappersSearchQuery(""); await fetchCollab(); await generateDocument(pendingDocType, true, notesDevis || undefined, paysDevis, numeroTVADevis, delaiPaiementJours, inclureCgvDevis, langueDevis, deviseDevis); }
      else {
        const err = await res.json().catch(() => null);
        alert(err?.error || err?.message || "Erreur lors de la mise à jour de la marque");
      }
    } catch (error) { alert("Erreur lors de la mise à jour"); }
    finally { setSavingMarque(false); setPendingDocType(null); }
  };

  const handlePappersSearch = async () => {
    if (!pappersSearchQuery.trim()) return;
    setPappersSearching(true);
    setPappersShowResults(false);
    try {
      const res = await fetch(`/api/recherche-entreprise?query=${encodeURIComponent(pappersSearchQuery)}`);
      if (res.ok) {
        const data = await res.json();
        setPappersSearchResults(data.results || []);
        setPappersShowResults(true);
      } else {
        const err = await res.json();
        alert(err.error || "Erreur lors de la recherche");
      }
    } catch (error) {
      alert("Erreur de connexion");
    } finally {
      setPappersSearching(false);
    }
  };

  const fillMarqueFromPappers = (entreprise: any) => {
    setMarqueFormData((prev) => ({
      ...prev,
      raisonSociale: entreprise.nom_entreprise || entreprise.denomination || prev.raisonSociale,
      adresseRue: entreprise.adresse || "",
      codePostal: entreprise.code_postal || "",
      ville: entreprise.ville || "",
      pays: entreprise.pays || "France",
      siret: entreprise.siret || "",
      numeroTVA: entreprise.numero_tva_intracommunautaire || "",
    }));
    setPappersShowResults(false);
    setPappersSearchQuery("");
  };

  const openNotesModal = (type: "DEVIS" | "FACTURE") => {
    if (!collab) return;
    if (!checkMarqueInfos(type)) { 
      setPendingDocType(type); 
      initMarqueForm(); 
      setShowCompleteMarqueModal(true); 
      return; 
    }
    setPendingGenerateType(type);
    setNotesDevis("");
    setInclureCgvDevis(true);
    setPaysDevis(collab.marque?.pays || "France");
    setNumeroTVADevis(collab.marque?.numeroTVA || "");
    setDeviseDevis(
      (collab.marque?.devise?.toUpperCase() as DeviseCode) || "EUR"
    );
    setShowNotesModal(true);
  };

  const generateDocument = async (
    type: "DEVIS" | "FACTURE",
    skipCheck = false,
    notes?: string,
    pays?: string,
    numeroTVA?: string,
    delai?: number,
    inclureCgv?: boolean,
    langueDocument?: "fr" | "en",
    devise?: string
  ) => {
    if (!collab) return;
    if (!skipCheck && !checkMarqueInfos(type)) { setPendingDocType(type); initMarqueForm(); setShowCompleteMarqueModal(true); return; }
    setGeneratingDoc(true);
    setShowNotesModal(false);
    try {
      const lignes = collab.livrables.map((l) => {
        const baseLabel = TYPE_LABELS[l.typeContenu] || l.typeContenu;
        return {
          description: `${l.quantite}x ${baseLabel}${l.description ? ` - ${l.description}` : ""}`,
          quantite: l.quantite,
          prixUnitaire: l.prixUnitaire,
        };
      });
      const res = await fetch("/api/documents/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type,
          collaborationId: collab.id,
          lignes,
          titre: `${collab.talent.prenom} x ${collab.marque.nom}`,
          // Notes de la modale en priorité, sinon description globale de la collab
          commentaires: notes || collab.description || undefined,
          pays: pays || undefined,
          numeroTVA: numeroTVA?.trim() || undefined,
          delaiPaiementJours: delai,
          langueDocument: langueDocument || "fr",
          devise: devise || "EUR",
          ...(type === "DEVIS" ? { inclureCgv: inclureCgv !== false } : {}),
        }),
      });
      if (res.ok) { const data = await res.json(); window.open(`/api/documents/${data.document.id}/pdf`, "_blank"); fetchCollab(); }
      else { const err = await res.json(); alert(err.error || "Erreur lors de la génération"); }
    } catch (error) { alert("Erreur lors de la génération"); }
    finally { setGeneratingDoc(false); setPendingGenerateType(null); }
  };

  const createAvoir = async (factureId: string) => {
    if (!confirm("Créer un avoir pour annuler cette facture ?")) return;
    setGeneratingDoc(true);
    try {
      const res = await fetch(`/api/documents/${factureId}/avoir`, { method: "POST" });
      if (res.ok) fetchCollab();
      else { const err = await res.json(); alert(err.error || "Erreur"); }
    } catch (error) { console.error(error); }
    finally { setGeneratingDoc(false); }
  };

  const openEditModal = async (doc: DocumentInfo) => {
    // Récupérer les détails du document pour avoir les lignes
    console.log("🔍 Opening edit modal for doc:", doc.id);
    try {
      const res = await fetch(`/api/documents/${doc.id}`);
      console.log("📡 API Response status:", res.status);
      if (res.ok) {
        const docData = await res.json();
        console.log("📄 Document data:", docData);
        setEditingDoc(doc);
        // Déterminer la zone client à partir du régime de TVA existant
        const initialTypeTVA = docData.typeTVA || "FRANCE";
        const initialClientZone =
          initialTypeTVA === "FRANCE"
            ? "FRANCE"
            : initialTypeTVA === "HORS_EU"
            ? "HORS_EU"
            : "UE";

        const marque = docData.collaboration?.marque || collab?.marque;
        const marqueAdresse = [marque?.adresseRue, marque?.adresseComplement]
          .filter(Boolean)
          .join("\n");

        setEditFormData({
          titre: docData.titre || collab?.talent.prenom + " x " + collab?.marque.nom || "",
          commentaires: docData.notes || "",
          typeTVA: initialTypeTVA,
          // Nouvelle info purement UI : zone/pays du client
          clientZone: initialClientZone,
          dateEmission: docData.dateEmission ? new Date(docData.dateEmission).toISOString().split('T')[0] : new Date().toISOString().split('T')[0],
          dateEcheance: docData.dateEcheance ? new Date(docData.dateEcheance).toISOString().split('T')[0] : "",
          poClient: docData.poClient || "",
          modePaiement: docData.modePaiement || "Virement",
          referencePaiement: docData.referencePaiement || "",
          inclureCgv: docData.inclureCgv !== false,
          langueDocument: docData.langueDocument === "en" ? "en" : "fr",
          devise: (docData.devise?.toUpperCase() as DeviseCode) ||
            (collab?.marque?.devise?.toUpperCase() as DeviseCode) ||
            "EUR",
          clientNom: docData.clientNom || marque?.raisonSociale || marque?.nom || "",
          clientAdresse: docData.clientAdresse || marqueAdresse || "",
          clientCodePostal: docData.clientCodePostal || marque?.codePostal || "",
          clientVille: docData.clientVille || marque?.ville || "",
          clientPays: docData.clientPays || marque?.pays || "",
          clientSiret: docData.clientSiret || marque?.siret || "",
          clientTva: docData.clientTva || marque?.numeroTVA || "",
          clientAttention: docData.clientAttention || "",
          lignes: (docData.lignes || []).map((l: any) => ({
            description: l.description,
            quantite: l.quantite,
            prixUnitaire: l.prixUnitaire,
          })),
        });
        setEditModalTab("general");
        setShowEditDocModal(true);
        console.log("✅ Modal opened successfully");
      } else {
        const error = await res.json();
        console.error("❌ API Error:", error);
        alert(`Erreur: ${error.error || "Impossible de charger le document"}`);
      }
    } catch (error) {
      console.error("❌ Erreur:", error);
      alert("Erreur lors du chargement du document");
    }
  };

  const openSignatureModal = (doc: DocumentInfo) => {
    setSignatureDoc(doc);
    const contacts = collab?.marque?.contacts ?? [];
    const contactPrincipal = contacts.find((c) => c.principal);
    const email = (
      contactPrincipal?.email?.trim() ??
      contacts[0]?.email?.trim() ??
      (collab?.marque as { email?: string | null })?.email?.trim() ??
      ""
    );
    const contactPourNom = contactPrincipal ?? contacts[0];
    const name = contactPourNom
      ? `${contactPourNom.prenom ?? ""} ${contactPourNom.nom ?? ""}`.trim()
      : "";
    setSignatureEmail(email);
    setSignatureSignerName(name);
    setSignatureAgenceEmail(CANONICAL_AGENCE_SIGNATURE_EMAIL);
    setSignatureAgenceName(process.env.NEXT_PUBLIC_AGENCE_NOM || "Sofian Zeddam");
    setShowSignatureModal(true);
  };

  const openAnnulerDevisModal = (doc: DocumentInfo) => {
    setDevisToAnnuler(doc);
    setMotifAnnulerDevis("Régénération d'un nouveau devis");
    setShowAnnulerDevisModal(true);
  };

  const closeAnnulerDevisModal = () => {
    setShowAnnulerDevisModal(false);
    setDevisToAnnuler(null);
    setMotifAnnulerDevis("");
  };

  const confirmAnnulerDevis = async () => {
    if (!devisToAnnuler) return;
    const motif = motifAnnulerDevis.trim() || "Régénération d'un nouveau devis";
    setAnnulerDevisLoading(true);
    try {
      const res = await fetch(`/api/documents/${devisToAnnuler.id}/annuler`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ motif }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.error || "Erreur lors de l'annulation");
        return;
      }
      closeAnnulerDevisModal();
      await fetchCollab();
    } catch (e) {
      console.error(e);
      alert("Erreur réseau");
    } finally {
      setAnnulerDevisLoading(false);
    }
  };

  const handleSendSignature = async () => {
    if (!signatureDoc || !signatureEmail.trim() || !signatureAgenceEmail.trim()) return;
    setSignatureSending(true);
    const agenceEmailFixed = resolveAgenceSignatureEmail(signatureAgenceEmail);
    try {
      const res = await fetch(`/api/documents/${signatureDoc.id}/envoyer-signature`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: signatureEmail.trim(),
          signerName: signatureSignerName.trim() || "Signataire",
          agenceEmail: agenceEmailFixed,
          agenceName: signatureAgenceName.trim() || "Agence",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success && data.templateId != null) {
        setShowSignatureModal(false);
        setSignatureDoc(null);
        const q = new URLSearchParams({
          templateId: String(data.templateId),
          email: signatureEmail.trim(),
          name: signatureSignerName.trim() || "Signataire",
          agenceEmail: agenceEmailFixed,
          agenceName: signatureAgenceName.trim() || "Agence",
        });
        router.push(`/documents/${signatureDoc.id}/signature-builder?${q.toString()}`);
      } else {
        alert(data.error || "Erreur lors de la préparation de la signature");
      }
    } catch (e) {
      console.error(e);
      alert("Erreur lors de la préparation de la signature");
    } finally {
      setSignatureSending(false);
    }
  };

  const handleCheckSignatureStatus = async (docId: string) => {
    setCheckingSignatureDocId(docId);
    try {
      const res = await fetch(`/api/documents/${docId}/check-signature-status`);
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        await fetchCollab();
      } else {
        alert(data.error || "Erreur lors de la vérification");
      }
    } catch (e) {
      console.error(e);
      alert("Erreur lors de la vérification");
    } finally {
      setCheckingSignatureDocId(null);
    }
  };

  const saveDocumentEdits = async () => {
    if (!editingDoc) {
      console.error("❌ No document being edited");
      return;
    }
    console.log("💾 Saving document edits:", editFormData);
    setSavingDoc(true);
    try {
      const res = await fetch(`/api/documents/${editingDoc.id}/update`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          titre: editFormData.titre,
          commentaires: editFormData.commentaires,
          typeTVA: editFormData.typeTVA,
          dateEmission: editFormData.dateEmission,
          dateEcheance: editFormData.dateEcheance,
          poClient: editFormData.poClient,
          modePaiement: editFormData.modePaiement,
          referencePaiement: editFormData.referencePaiement,
          lignes: editFormData.lignes,
          langueDocument: editFormData.langueDocument,
          devise: editFormData.devise,
          clientNom: editFormData.clientNom,
          clientAdresse: editFormData.clientAdresse,
          clientCodePostal: editFormData.clientCodePostal,
          clientVille: editFormData.clientVille,
          clientPays: editFormData.clientPays,
          clientSiret: editFormData.clientSiret,
          clientTva: editFormData.clientTva,
          clientAttention: editFormData.clientAttention,
          ...(editingDoc.type === "DEVIS" ? { inclureCgv: editFormData.inclureCgv } : {}),
        }),
      });
      console.log("📡 Update response status:", res.status);
      if (res.ok) {
        const data = await res.json();
        console.log("✅ Document updated:", data);
        alert("✅ Document modifié avec succès !");
        setShowEditDocModal(false);
        fetchCollab();
        // Régénérer le PDF avec timestamp pour éviter le cache navigateur
        const timestamp = Date.now();
        window.open(`/api/documents/${editingDoc.id}/pdf?t=${timestamp}`, "_blank");
      } else {
        const err = await res.json();
        console.error("❌ Update error:", err);
        alert(err.error || "Erreur lors de la modification");
      }
    } catch (error) {
      console.error("❌ Exception:", error);
      alert("Erreur lors de la modification");
    } finally {
      setSavingDoc(false);
    }
  };

  const getActiveDocument = (type: "DEVIS" | "FACTURE") => {
    return (collab?.documents || []).find(d => d.type === type && !["ANNULE"].includes(d.statut) && !d.avoirRef);
  };

  const handleFileSelectTalent = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      setSelectedFactureTalent(e.target.files[0]);
    }
  };

  const uploadFactureTalent = async () => {
    if (!selectedFactureTalent) return;
    
    setUploadingFactureTalent(true);
    try {
      const formData = new FormData();
      formData.append("file", selectedFactureTalent);
      
      const res = await fetch(`/api/collaborations/${collab?.id}/upload-facture-talent`, {
        method: "POST",
        body: formData,
      });
      
      if (res.ok) {
        const data = await res.json();
        alert(data.message || "Facture envoyée avec succès !");
        fetchCollab();
        setSelectedFactureTalent(null);
      } else {
        const error = await res.json();
        alert(error.error || "Erreur lors de l'upload");
      }
    } catch (error) {
      console.error("Erreur:", error);
      alert("Erreur lors de l'upload de la facture");
    } finally {
      setUploadingFactureTalent(false);
    }
  };

  const handleDevisSigneSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      setSelectedDevisSigne(e.target.files[0]);
    }
  };

  const uploadDevisSigne = async () => {
    if (!selectedDevisSigne || !collab?.id) return;

    setUploadingDevisSigne(true);
    try {
      const formData = new FormData();
      formData.append("file", selectedDevisSigne);

      const res = await fetch(`/api/collaborations/${collab.id}/upload-devis-signe`, {
        method: "POST",
        body: formData,
      });

      if (res.ok) {
        const data = await res.json();
        alert(data.message || "Devis signé déposé avec succès !");
        setSelectedDevisSigne(null);
        await fetchCollab();
      } else {
        const error = await res.json();
        alert(error.error || "Erreur lors du dépôt du devis signé");
      }
    } catch (error) {
      console.error("Erreur upload devis signé:", error);
      alert("Erreur lors du dépôt du devis signé");
    } finally {
      setUploadingDevisSigne(false);
    }
  };

  const validerFactureTalent = async () => {
    if (!collab?.id) return;
    setValidatingFacture(true);
    try {
      const res = await fetch(`/api/collaborations/${collab.id}/valider-facture`, { method: "POST" });
      if (res.ok) {
        await fetchCollab();
        alert("Facture validée comme conforme.");
      } else {
        const d = await res.json();
        alert(d.error || "Erreur lors de la validation");
      }
    } catch (e) {
      console.error(e);
      alert("Erreur lors de la validation");
    } finally {
      setValidatingFacture(false);
    }
  };

  const refuserFactureTalent = async () => {
    if (!collab?.id) return;
    const commentaire = raisonRefusFacture.trim();
    if (!commentaire) {
      alert("Un commentaire est obligatoire pour refuser la facture.");
      return;
    }
    setRefusingFacture(true);
    try {
      const res = await fetch(`/api/collaborations/${collab.id}/refuser-facture`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ raisonRefus: commentaire }),
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        setShowRefusFactureModal(false);
        setRaisonRefusFacture("");
        await fetchCollab();
        alert(data.message || "Facture refusée. Le talent a été notifié.");
      } else {
        const d = await res.json();
        alert(d.error || "Erreur lors du refus");
      }
    } catch (e) {
      console.error(e);
      alert("Erreur lors du refus");
    } finally {
      setRefusingFacture(false);
    }
  };

  const copyReference = () => { if (collab) { navigator.clipboard.writeText(collab.reference); setCopied(true); setTimeout(() => setCopied(false), 2000); } };
  const formatMoney = (amount: number) => new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", minimumFractionDigits: 0 }).format(amount);
  const getStatutInfo = (statut: string) => STATUTS.find((s) => s.value === statut) || STATUTS[0];

  const formatRelative = (dateStr: string) => {
    const d = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - d.getTime();
    const diffMin = Math.floor(diffMs / 60000);
    const diffH = Math.floor(diffMs / 3600000);
    const diffJ = Math.floor(diffMs / 86400000);
    if (diffMin < 1) return "à l'instant";
    if (diffMin < 60) return `il y a ${diffMin} min`;
    if (diffH < 24) return `il y a ${diffH} h`;
    if (diffJ < 7) return `il y a ${diffJ} j`;
    return d.toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
  };

  const sanitizeRichContent = (html: string): string => {
    return html
      .replace(/background-color:[^;"']+;?/gi, "")
      .replace(/color:[^;"']+;?/gi, "")
      .replace(/style="(\s*;?\s*)*"/gi, "");
  };

  const handleAddComment = async () => {
    if (!params.id || !commentContent.trim()) return;
    setCommentSubmitting(true);
    try {
      const contentForDb = sanitizeRichContent(
        commentContent
          .trim()
          .replace(
            /<span[^>]*data-id="([^"]+)"[^>]*data-label="([^"]+)"[^>]*>.*?<\/span>/g,
            "@[$1]"
          )
      );
      const r = await fetch(`/api/collaborations/${params.id}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: contentForDb }),
      });
      if (!r.ok) {
        const d = await r.json();
        alert(d.error || "Erreur");
        return;
      }
      setCommentContent("");
      setCommentOpen(false);
      await fetchCollab();
    } finally {
      setCommentSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center bg-gradient-to-b from-gray-50/80 to-white">
        <div className="text-center">
          <div className="w-14 h-14 rounded-2xl bg-white border border-gray-100 shadow-lg shadow-gray-200/50 flex items-center justify-center mx-auto mb-4">
            <Loader2 className="w-7 h-7 animate-spin text-glowup-rose" />
          </div>
          <p className="text-sm font-medium text-gray-500">Chargement de la collaboration...</p>
        </div>
      </div>
    );
  }
  if (!collab) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center bg-gradient-to-b from-gray-50/80 to-white px-4">
        <div className="text-center max-w-sm">
          <div className="w-20 h-20 rounded-2xl bg-red-50 border border-red-100 flex items-center justify-center mx-auto mb-5">
            <XCircle className="w-10 h-10 text-red-400" />
          </div>
          <h2 className="text-lg font-semibold text-gray-800 mb-2">Collaboration introuvable</h2>
          <p className="text-sm text-gray-500 mb-6">Cette collaboration n’existe pas ou a été supprimée.</p>
          <Link href="/collaborations" className="inline-flex items-center gap-2 px-5 py-2.5 bg-glowup-licorice text-white rounded-xl font-medium hover:bg-glowup-licorice/90 transition-colors">
            <ArrowLeft className="w-4 h-4" /> Retour aux collaborations
          </Link>
        </div>
      </div>
    );
  }

  // Rôle effectif (via /api/auth/me) pour cohérence avec le masquage backend — seul ADMIN voit les infos de paiement
  const isAdmin = effectiveRole === "ADMIN";
  const roleForUi = effectiveRole ?? (session?.user as { role?: string })?.role ?? "";
  /** Métier en lecture seule ; ASSISTANTE_TM peut quand même saisir les stats. */
  const isViewOnly =
    roleForUi === "STRATEGY_PLANNER" || roleForUi === "ASSISTANTE_TM";
  const statsViewOnly = roleForUi === "STRATEGY_PLANNER";
  // Pour les non-ADMIN, on affiche "Facturé" au lieu de "Payé" (ils ne voient pas la suite des paiements)
  const displayStatut = isAdmin ? collab.statut : (collab.statut === "PAYE" ? "FACTURE_RECUE" : collab.statut);
  const statutInfo = getStatutInfo(displayStatut);
  const nextStatutsRaw = isViewOnly ? [] : (WORKFLOW[collab.statut as keyof typeof WORKFLOW] || []);
  const nextStatuts = isAdmin ? nextStatutsRaw : nextStatutsRaw.filter((s) => s !== "PAYE");
  const activeDevis = getActiveDocument("DEVIS");
  const activeFacture = getActiveDocument("FACTURE");
  const canGenerateDevis = !isViewOnly && ["NEGO", "GAGNE", "EN_COURS"].includes(collab.statut) && !activeDevis;
  const canGenerateFacture =
    !isViewOnly &&
    ["PUBLIE", "FACTURE_RECUE"].includes(collab.statut) &&
    (collab.isLongTerme || !activeFacture);
  const canUploadSignedDevis = !isViewOnly && ["ADMIN", "TM", "HEAD_OF", "HEAD_OF_INFLUENCE", "HEAD_OF_SALES", "BUSINESS_DEVELOPER", "CM"].includes(roleForUi);
  const canOuvrirDevisPartiel = !isViewOnly && ["ADMIN", "HEAD_OF", "HEAD_OF_INFLUENCE"].includes(roleForUi);
  const activeDevisForManualUpload = (collab.documents || []).find(
    (d) => d.type === "DEVIS" && d.statut !== "ANNULE" && !d.avoirRef
  );
  const hasAnnuledFacture = (collab?.documents || []).some(
    (d: DocumentInfo) => d.type === "FACTURE" && (d.statut === "ANNULE" || d.avoirRef)
  );
  const existingDocs = collab.documents || [];
  const canSeeContratBloc =
    ["ADMIN", "TM", "HEAD_OF_INFLUENCE"].includes(roleForUi) ||
    canManageCollabContratTalent(roleForUi);
  const canGenerateContrat = canManageCollabContratTalent(roleForUi);
  const canEditCollabDate = !isViewOnly && (roleForUi === "ADMIN" || (roleForUi === "HEAD_OF_SALES" || roleForUi === "BUSINESS_DEVELOPER") || roleForUi === "CM");
  const canAssignAm = !isViewOnly && (roleForUi === "ADMIN" || (roleForUi === "HEAD_OF_SALES" || roleForUi === "BUSINESS_DEVELOPER"));
  const canCorrigerMarque = !isViewOnly && ["ADMIN", "TM", "HEAD_OF", "HEAD_OF_INFLUENCE", "HEAD_OF_SALES", "BUSINESS_DEVELOPER", "CM"].includes(roleForUi);
  const contactAgenceAffiche = (
    collab.contactAgence ||
    collab.negociation?.contactAgence ||
    ""
  ).trim();
  const currentUserForContratMarque = {
    id: effectiveUserId || (session?.user as { id?: string })?.id || "",
    nom: effectiveUserName || (session?.user as { name?: string })?.name || "",
    role: roleForUi,
  };

  return (
    <div className="min-h-screen bg-gradient-to-b from-gray-50/80 via-white to-gray-50/50">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8">
        {/* Navigation */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between mb-6">
          <Link href="/collaborations" className="inline-flex items-center gap-2 text-gray-500 hover:text-glowup-licorice transition-colors group">
            <span className="w-8 h-8 rounded-lg bg-white border border-gray-100 flex items-center justify-center group-hover:border-glowup-rose/30 group-hover:bg-glowup-lace/30 transition-colors">
              <ArrowLeft className="w-4 h-4" />
            </span>
            <span className="text-sm font-medium">Collaborations</span>
          </Link>
          <div className="flex items-center gap-1">
            <button onClick={copyReference} className="p-2.5 text-gray-400 hover:text-glowup-licorice hover:bg-white hover:border hover:border-gray-100 rounded-xl transition-all shadow-sm" title="Copier la référence">
              {copied ? <Check className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4" />}
            </button>
            {!isViewOnly && (
              <Link href={`/collaborations/${collab.id}/edit`} className="p-2.5 text-gray-400 hover:text-glowup-licorice hover:bg-white hover:border hover:border-gray-100 rounded-xl transition-all shadow-sm" title="Modifier">
                <Pencil className="w-4 h-4" />
              </Link>
            )}
            {!isViewOnly && (
            <div className="relative">
              <button onClick={() => setShowMenu(!showMenu)} className="p-2.5 text-gray-400 hover:text-glowup-licorice hover:bg-white hover:border hover:border-gray-100 rounded-xl transition-all shadow-sm">
                <MoreHorizontal className="w-4 h-4" />
              </button>
              {showMenu && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setShowMenu(false)} />
                  <div className="absolute right-0 top-full mt-2 w-48 bg-white rounded-xl shadow-xl border border-gray-100 py-1.5 z-50">
                    <button onClick={() => { setShowMenu(false); }} className="w-full px-4 py-2.5 text-left text-sm text-gray-600 hover:bg-gray-50 flex items-center gap-3 rounded-lg mx-1">
                      <Share2 className="w-4 h-4" /> Partager
                    </button>
                    <button onClick={() => { setShowMenu(false); handleDelete(); }} className="w-full px-4 py-2.5 text-left text-sm text-red-600 hover:bg-red-50 flex items-center gap-3 rounded-lg mx-1">
                      <Trash2 className="w-4 h-4" /> Supprimer
                    </button>
                  </div>
                </>
              )}
            </div>
            )}
          </div>
        </div>

        <DelegationBanner
          talent={collab.talent}
          userId={currentUserForContratMarque.id}
          contexte="ce talent"
        />

        {/* Hero */}
        <div className="relative mb-8 rounded-2xl bg-white border border-gray-100 p-6 sm:p-8 shadow-sm overflow-hidden">
          <div className="absolute inset-0 bg-gradient-to-br from-glowup-lace/20 via-transparent to-glowup-rose/5 pointer-events-none" />
          <div className="relative">
            <div className="flex flex-wrap items-center gap-3 mb-2">
              <h1 className="text-2xl sm:text-3xl font-bold text-glowup-licorice tracking-tight">{collab.reference}</h1>
              <span className={`inline-flex items-center gap-2 text-sm px-4 py-2 rounded-full font-semibold shadow-sm ${statutInfo.bgLight} ${statutInfo.textColor}`}>
                <span className={`w-2 h-2 rounded-full ${statutInfo.color}`} />
                {statutInfo.label}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-gray-500">
              <span className="flex items-center gap-1.5">
                <Calendar className="w-4 h-4 text-gray-400" />
                {editingCollabDate ? (
                  <span className="inline-flex items-center gap-2">
                    <input
                      type="date"
                      value={collabDateDraft}
                      onChange={(e) => setCollabDateDraft(e.target.value)}
                      className="rounded-lg border border-gray-200 px-2 py-1 text-sm text-glowup-licorice"
                    />
                    <button
                      type="button"
                      onClick={saveCollabDate}
                      disabled={savingCollabDate || !collabDateDraft}
                      className="text-xs font-semibold text-emerald-700 hover:text-emerald-800 disabled:opacity-50"
                    >
                      {savingCollabDate ? "…" : "OK"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingCollabDate(false)}
                      disabled={savingCollabDate}
                      className="text-xs text-gray-400 hover:text-gray-600"
                    >
                      Annuler
                    </button>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-2">
                    {new Date(collab.createdAt).toLocaleDateString("fr-FR", {
                      day: "numeric",
                      month: "long",
                      year: "numeric",
                      timeZone: "UTC",
                    })}
                    {canEditCollabDate && (
                      <button
                        type="button"
                        onClick={() => {
                          setCollabDateDraft(toDateInputValue(collab.createdAt));
                          setEditingCollabDate(true);
                        }}
                        className="text-xs font-medium text-gray-400 hover:text-glowup-licorice underline underline-offset-2"
                        title="Modifier la date de collaboration"
                      >
                        Modifier
                      </button>
                    )}
                  </span>
                )}
              </span>
              <span className="w-1 h-1 rounded-full bg-gray-300 hidden sm:inline-block" />
              <span className={`font-medium ${collab.source === "INBOUND" ? "text-blue-600" : "text-amber-600"}`}>
                {collab.source === "INBOUND" ? "Inbound" : "Outbound"}
              </span>
              {collab.isLongTerme && (
                <>
                  <span className="w-1 h-1 rounded-full bg-gray-300 hidden sm:inline-block" />
                  <span className="text-violet-600 font-medium">Long terme</span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Onglets Aperçu / Statistiques */}
        <div className="flex gap-1 mb-8 p-1 bg-slate-100/80 rounded-xl w-fit">
          <button
            type="button"
            onClick={() => setMainTab("overview")}
            className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors ${
              mainTab === "overview"
                ? "bg-white text-glowup-licorice shadow-sm"
                : "text-slate-500 hover:text-slate-700"
            }`}
          >
            Aperçu
          </button>
          <button
            type="button"
            onClick={() => setMainTab("stats")}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold transition-colors ${
              mainTab === "stats"
                ? "bg-white text-glowup-licorice shadow-sm"
                : "text-slate-500 hover:text-slate-700"
            }`}
          >
            <BarChart3 className="w-4 h-4" />
            Statistiques
          </button>
        </div>

        {mainTab === "stats" && (
          <div className="mb-8">
            <CollabStatsTab
              collaborationId={collab.id}
              role={roleForUi}
              isViewOnly={statsViewOnly}
              defaultUrlPublication={collab.lienPublication}
              defaultDatePublication={collab.datePublication}
            />
          </div>
        )}

        {mainTab === "overview" && (
        <>
        {/* Alertes */}
        {collab.statut === "PERDU" && collab.raisonPerdu && (
          <div className="bg-white border border-red-100 rounded-2xl p-5 flex items-start gap-4 mb-8 shadow-sm">
            <div className="w-11 h-11 bg-red-50 rounded-xl flex items-center justify-center flex-shrink-0">
              <XCircle className="w-5 h-5 text-red-500" />
            </div>
            <div>
              <p className="font-semibold text-red-800">Collaboration perdue</p>
              <p className="text-sm text-red-600/90 mt-1">{collab.raisonPerdu}</p>
            </div>
          </div>
        )}

        {/* Paiements : visible uniquement par les ADMIN (marque nous a payé / nous avons payé le talent) */}
        {isAdmin && (collab.statut === "FACTURE_RECUE" || collab.statut === "PAYE") && (
          <div className="bg-white border border-slate-200 rounded-2xl p-5 mb-8 shadow-sm">
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 bg-slate-100 rounded-xl flex items-center justify-center">
                  <Euro className="w-5 h-5 text-slate-600" />
                </div>
                <div>
                  <p className="font-semibold text-slate-900">Paiements</p>
                  <div className="flex flex-wrap gap-x-6 gap-y-1 mt-1 text-sm">
                    <span className={collab.marquePayeeAt ? "text-emerald-600" : "text-amber-600"}>
                      {collab.marquePayeeAt
                        ? `✓ Marque nous a payé le ${new Date(collab.marquePayeeAt).toLocaleDateString("fr-FR")}`
                        : "○ En attente paiement marque"}
                    </span>
                    <span className={collab.paidAt ? "text-emerald-600" : "text-amber-600"}>
                      {collab.paidAt
                        ? `✓ Talent payé le ${new Date(collab.paidAt).toLocaleDateString("fr-FR")}`
                        : "○ En attente paiement talent"}
                    </span>
                  </div>
                </div>
              </div>
              {collab.marquePayeeAt && collab.paidAt && (
                <div className="flex items-center gap-2 px-4 py-2 bg-green-50 rounded-xl border border-green-200">
                  <CheckCircle2 className="w-5 h-5 text-green-600" />
                  <span className="font-semibold text-green-800">Collaboration terminée</span>
                </div>
              )}
            </div>
          </div>
        )}

      {/* Section Upload Facture Talent */}
      {session?.user?.role === "TALENT" && collab.datePublication && !collab.factureTalentUrl && (
        <div className="bg-gradient-to-r from-blue-50 to-indigo-50 border border-blue-200 rounded-2xl p-6 mb-8">
          <div className="flex items-start gap-4">
            <div className="w-12 h-12 bg-blue-100 rounded-xl flex items-center justify-center flex-shrink-0">
              <Receipt className="w-6 h-6 text-blue-600" />
            </div>
            <div className="flex-1">
              <h3 className="font-semibold text-blue-900 text-lg mb-2">
                📄 Uploadez votre facture
              </h3>
              <p className="text-sm text-blue-700 mb-4">
                La collaboration est publiée ! Vous pouvez maintenant uploader votre facture.
              </p>
              <div className="bg-blue-100 border border-blue-200 rounded-lg p-3 mb-4">
                <p className="text-sm text-blue-800">
                  <span className="font-medium">Montant net à facturer (HT) :</span>{" "}
                  <span className="text-lg font-bold">{formatMoney(collab.montantNet)}</span>
                </p>
              </div>
              
              <div className="flex items-center gap-3">
                <input
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png"
                  onChange={handleFileSelectTalent}
                  className="hidden"
                  id="facture-upload"
                />
                <label
                  htmlFor="facture-upload"
                  className="px-5 py-3 bg-blue-600 text-white rounded-xl font-semibold hover:bg-blue-700 cursor-pointer transition-colors flex items-center gap-2"
                >
                  <Upload className="w-4 h-4" />
                  Choisir ma facture
                </label>
                {selectedFactureTalent && (
                  <div className="flex items-center gap-3 bg-white rounded-lg px-4 py-2 border border-blue-200">
                    <FileText className="w-4 h-4 text-blue-600" />
                    <span className="text-sm text-blue-700 font-medium">{selectedFactureTalent.name}</span>
                    <button
                      onClick={uploadFactureTalent}
                      disabled={uploadingFactureTalent}
                      className="ml-2 px-4 py-2 bg-green-600 text-white rounded-lg font-medium hover:bg-green-700 disabled:opacity-50 flex items-center gap-2"
                    >
                      {uploadingFactureTalent ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          Envoi...
                        </>
                      ) : (
                        <>
                          <Upload className="w-4 h-4" />
                          Envoyer
                        </>
                      )}
                    </button>
                  </div>
                )}
              </div>
              <p className="text-xs text-blue-600 mt-3">
                Formats acceptés : PDF, JPG, PNG • Taille max : 10MB
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Si la facture est déjà uploadée */}
      {session?.user?.role === "TALENT" && collab.factureTalentUrl && (
        <div className="bg-gradient-to-r from-green-50 to-emerald-50 border border-green-200 rounded-2xl p-6 mb-8">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 bg-green-100 rounded-xl flex items-center justify-center">
                <CheckCircle2 className="w-6 h-6 text-green-600" />
              </div>
              <div>
                <p className="font-semibold text-green-900 text-lg">✅ Facture reçue</p>
                <p className="text-sm text-green-700">
                  Envoyée le {collab.factureTalentRecueAt && new Date(collab.factureTalentRecueAt).toLocaleDateString("fr-FR")}
                </p>
                
                {/* Statut de validation */}
                {collab.factureValidee ? (
                  <div className="mt-2">
                    <p className="text-sm text-emerald-700 font-semibold flex items-center gap-1">
                      <CheckCircle2 className="w-4 h-4" />
                      ✅ Conforme et enregistrée
                    </p>
                    {collab.factureValideeAt && (
                      <p className="text-xs text-green-600 mt-0.5">
                        Validée le {new Date(collab.factureValideeAt).toLocaleDateString("fr-FR")}
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="text-sm text-amber-600 mt-2 flex items-center gap-1">
                    ⏳ En cours de vérification
                  </p>
                )}

                {/* Statut de paiement */}
                {collab.paidAt && (
                  <p className="text-sm text-green-700 font-semibold mt-2">
                    💰 Payé le {new Date(collab.paidAt).toLocaleDateString("fr-FR")}
                  </p>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setFacturePreviewUrl(collab.factureTalentUrl)}
                className="inline-flex items-center gap-2 px-4 py-2 bg-slate-100 text-slate-700 rounded-lg font-medium hover:bg-slate-200 transition-colors"
                title="Voir la facture"
              >
                <Eye className="w-4 h-4" />
                Voir
              </button>
              <a
                href={downloadHref(collab.factureTalentUrl, `facture-${collab.reference || "talent"}.pdf`)}
                className="inline-flex items-center gap-2 px-4 py-2 bg-green-600 text-white rounded-lg font-medium hover:bg-green-700 transition-colors"
              >
                <Download className="w-4 h-4" />
                Télécharger
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Bloc Facture talent pour ADMIN : voir et valider */}
      {(session?.user as { role?: string })?.role === "ADMIN" && collab.factureTalentUrl && (
        <div className="bg-gradient-to-r from-violet-50 to-indigo-50 border border-violet-200 rounded-2xl p-6 mb-8">
          <div className="flex items-center justify-between flex-wrap gap-4">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 bg-violet-100 rounded-xl flex items-center justify-center">
                <FileText className="w-6 h-6 text-violet-600" />
              </div>
              <div>
                <p className="font-semibold text-violet-900 text-lg">Facture talent</p>
                <p className="text-sm text-violet-700">
                  Reçue le {collab.factureTalentRecueAt && new Date(collab.factureTalentRecueAt).toLocaleDateString("fr-FR")}
                </p>
                {collab.factureValidee ? (
                  <p className="text-sm text-emerald-700 font-semibold mt-1 flex items-center gap-1">
                    <CheckCircle2 className="w-4 h-4" />
                    Conforme et enregistrée
                    {collab.factureValideeAt && (
                      <span className="text-xs font-normal text-violet-600">
                        — {new Date(collab.factureValideeAt).toLocaleDateString("fr-FR")}
                      </span>
                    )}
                  </p>
                ) : (
                  <p className="text-sm text-amber-600 mt-1">En attente de validation</p>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setFacturePreviewUrl(collab.factureTalentUrl)}
                className="inline-flex items-center gap-2 px-4 py-2 bg-slate-100 text-slate-700 rounded-lg font-medium hover:bg-slate-200 transition-colors"
                title="Voir la facture"
              >
                <Eye className="w-4 h-4" />
                Voir
              </button>
              <a
                href={downloadHref(collab.factureTalentUrl, `facture-${collab.reference || "talent"}.pdf`)}
                className="inline-flex items-center gap-2 px-4 py-2 bg-violet-600 text-white rounded-lg font-medium hover:bg-violet-700 transition-colors"
              >
                <Download className="w-4 h-4" />
                Télécharger
              </a>
              {!collab.factureValidee && (
                <>
                  <button
                    type="button"
                    onClick={validerFactureTalent}
                    disabled={validatingFacture || refusingFacture}
                    className="px-4 py-2 bg-emerald-600 text-white rounded-lg font-medium hover:bg-emerald-700 flex items-center gap-2 transition-colors disabled:opacity-50"
                  >
                    {validatingFacture ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                    Valider la facture
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRaisonRefusFacture("");
                      setShowRefusFactureModal(true);
                    }}
                    disabled={validatingFacture || refusingFacture}
                    className="px-4 py-2 bg-white text-red-600 border border-red-200 rounded-lg font-medium hover:bg-red-50 flex items-center gap-2 transition-colors disabled:opacity-50"
                  >
                    <XCircle className="w-4 h-4" />
                    Refuser
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Factures talent par cycle (long terme / multi-PDF) */}
      {Array.isArray(collab.cycles) && collab.cycles.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 mb-8">
          <h3 className="font-semibold text-slate-900 text-lg mb-4">
            Factures talent par cycle
          </h3>
          <div className="space-y-3">
            {collab.cycles.map((cy) => {
              const cyDone = !!cy.factureTalentUrl;
              return (
                <div
                  key={cy.id}
                  className={`flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-center sm:justify-between ${
                    cyDone ? "border-emerald-200 bg-emerald-50/50" : "border-amber-200 bg-amber-50/50"
                  }`}
                >
                  <div>
                    <p className="font-medium text-slate-900">
                      {cy.description || `Cycle ${cy.numero}`}
                    </p>
                    <p className="text-sm text-slate-600">
                      {formatMoney(Number(cy.montantNet))} HT net
                      {cyDone
                        ? cy.factureTalentRecueAt
                          ? ` · reçue le ${new Date(cy.factureTalentRecueAt).toLocaleDateString("fr-FR")}`
                          : " · reçue"
                        : " · en attente"}
                    </p>
                  </div>
                  {cyDone && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setFacturePreviewUrl(cy.factureTalentUrl)}
                        className="inline-flex items-center gap-2 px-3 py-2 bg-slate-100 text-slate-700 rounded-lg text-sm font-medium hover:bg-slate-200"
                      >
                        <Eye className="w-4 h-4" />
                        Voir
                      </button>
                      <a
                        href={downloadHref(
                          cy.factureTalentUrl!,
                          `facture-${collab.reference || "talent"}-c${cy.numero}.pdf`
                        )}
                        className="inline-flex items-center gap-2 px-3 py-2 bg-violet-600 text-white rounded-lg text-sm font-medium hover:bg-violet-700"
                      >
                        <Download className="w-4 h-4" />
                        Télécharger
                      </a>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}


        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:gap-8">
          {/* Main Content */}
          <div className="space-y-6 lg:col-span-8">
            {/* Partenaires */}
            <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
              <div className="px-6 py-4 border-b border-gray-100 bg-gradient-to-r from-gray-50/60 to-white">
                <h2 className="font-semibold text-glowup-licorice text-sm uppercase tracking-wider">Partenaires</h2>
              </div>
              <div className="p-6">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Link href={`/talents/${collab.talent.id}`} className="group flex items-center gap-4 p-4 rounded-xl border border-gray-100 hover:border-glowup-rose/30 hover:bg-glowup-lace/20 transition-all">
                    <div className="w-12 h-12 rounded-xl overflow-hidden flex-shrink-0 ring-2 ring-white shadow-sm bg-gradient-to-br from-glowup-rose to-glowup-old">
                      {collab.talent.photo ? (
                        <img src={collab.talent.photo} alt="" className="w-full h-full object-cover" />
                      ) : (
                        <span className="w-full h-full flex items-center justify-center text-base font-bold text-white">{collab.talent.prenom.charAt(0)}{collab.talent.nom.charAt(0)}</span>
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="font-semibold text-glowup-licorice group-hover:text-glowup-rose transition-colors flex flex-wrap items-center gap-2">
                        <span>
                          {collab.talent.prenom} {collab.talent.nom}
                        </span>
                        {collab.talent.delegations?.some((d) => d.actif) &&
                          collab.talent.manager && (
                            <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#F5EBE0] text-[#C08B8B] border border-[#C08B8B] font-medium">
                              Relai · {collab.talent.manager.prenom} {collab.talent.manager.nom}
                            </span>
                          )}
                      </p>
                      <p className="text-xs text-gray-500 font-medium">Talent</p>
                    </div>
                    <ChevronRight className="w-4 h-4 text-gray-300 group-hover:text-glowup-rose transition-colors flex-shrink-0" />
                  </Link>

                  <div className="space-y-2">
                  {isAdmin ? (
                    <Link href={`/marques/${collab.marque.id}`} className="group flex items-center gap-4 p-4 rounded-xl border border-gray-100 hover:border-gray-200 hover:bg-gray-50/50 transition-all">
                      <div className="w-12 h-12 rounded-xl bg-gray-100 flex items-center justify-center border border-gray-100">
                        <Building2 className="w-5 h-5 text-gray-500" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold text-glowup-licorice group-hover:text-gray-700 transition-colors">
                          {collab.marque.nom}
                        </p>
                        <p className="text-xs text-gray-500 font-medium">
                          {contactAgenceAffiche
                            ? `Agence : ${contactAgenceAffiche}`
                            : collab.marque.secteur || "Marque"}
                        </p>
                      </div>
                      <ChevronRight className="w-4 h-4 text-gray-300 group-hover:text-gray-500 transition-colors flex-shrink-0" />
                    </Link>
                  ) : (
                    <div className="flex items-center gap-4 p-4 rounded-xl border border-gray-100 bg-gray-50/30">
                      <div className="w-12 h-12 rounded-xl bg-gray-100 flex items-center justify-center border border-gray-100">
                        <Building2 className="w-5 h-5 text-gray-500" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold text-glowup-licorice">
                          {collab.marque.nom}
                        </p>
                        <p className="text-xs text-gray-500 font-medium">
                          {contactAgenceAffiche
                            ? `Agence : ${contactAgenceAffiche}`
                            : collab.marque.secteur || "Marque"}
                        </p>
                      </div>
                    </div>
                  )}
                  {canCorrigerMarque && (
                    <div>
                      {editingNomMarque ? (
                        <div className="flex flex-col gap-2 p-3 rounded-xl border border-amber-200 bg-amber-50/60">
                          <p className="text-xs font-medium text-amber-900">
                            Saisis le nom de la marque <strong>deux fois</strong>
                            {collab.marque.nom ? (
                              <>
                                {" "}
                                (actuel : <span className="font-semibold">{collab.marque.nom}</span>)
                              </>
                            ) : null}
                          </p>
                          <input
                            type="text"
                            value={nomMarqueDraft}
                            onChange={(e) => setNomMarqueDraft(e.target.value)}
                            placeholder="Nom de la marque"
                            autoComplete="off"
                            className="w-full px-3 py-2 rounded-lg border border-gray-200 text-sm focus:outline-none focus:border-glowup-licorice bg-white"
                            autoFocus
                          />
                          <input
                            type="text"
                            value={nomMarqueConfirm}
                            onChange={(e) => setNomMarqueConfirm(e.target.value)}
                            placeholder="Confirmer le nom de la marque"
                            autoComplete="off"
                            className="w-full px-3 py-2 rounded-lg border border-gray-200 text-sm focus:outline-none focus:border-glowup-licorice bg-white"
                          />
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={saveNomMarque}
                              disabled={savingNomMarque}
                              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-glowup-licorice text-white text-xs font-medium hover:bg-glowup-licorice/90 disabled:opacity-50"
                            >
                              {savingNomMarque ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                              Valider
                            </button>
                            {!crmLocked && !!collab.nomMarqueVerifieAt && (
                              <button
                                type="button"
                                onClick={() => setEditingNomMarque(false)}
                                disabled={savingNomMarque}
                                className="px-3 py-2 rounded-lg border border-gray-200 text-xs font-medium text-gray-600 hover:bg-white disabled:opacity-50"
                              >
                                Annuler
                              </button>
                            )}
                          </div>
                          {contactAgenceAffiche && (
                            <p className="text-[11px] text-amber-800">
                              Agence liée : {contactAgenceAffiche} — le nom de marque doit être différent.
                            </p>
                          )}
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setNomMarqueDraft("");
                            setNomMarqueConfirm("");
                            setEditingNomMarque(true);
                          }}
                          className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-500 hover:text-glowup-licorice transition-colors"
                        >
                          <Pencil className="w-3 h-3" />
                          Corriger le nom de la marque
                        </button>
                      )}
                    </div>
                  )}
                  </div>
                </div>
              </div>
            </div>

            {/* Livrables */}
            <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
              <div className="px-6 py-4 border-b border-gray-100 bg-gradient-to-r from-gray-50/60 to-white flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-lg bg-glowup-lace flex items-center justify-center">
                    <Package className="w-4 h-4 text-glowup-rose" />
                  </div>
                  <h2 className="font-semibold text-glowup-licorice text-sm uppercase tracking-wider">Livrables</h2>
                </div>
                <span className="text-xs text-gray-500 font-semibold bg-gray-100 px-2.5 py-1 rounded-lg">{collab.livrables.length} élément{collab.livrables.length > 1 ? "s" : ""}</span>
              </div>
              <div className="divide-y divide-gray-50">
                {collab.livrables.map((livrable) => (
                  <div key={livrable.id} className="px-4 sm:px-6 py-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between hover:bg-gray-50/50 transition-colors">
                    <div className="flex items-center gap-4">
                      <div className="w-11 h-11 rounded-xl bg-gray-50 flex items-center justify-center border border-gray-100">
                        <span className="text-base font-bold text-glowup-licorice">{livrable.quantite}</span>
                      </div>
                      <div>
                        <p className="font-medium text-glowup-licorice">{TYPE_LABELS[livrable.typeContenu] || livrable.typeContenu}</p>
                        {livrable.description && <p className="text-sm text-gray-500 mt-0.5">{livrable.description}</p>}
                      </div>
                    </div>
                    <div className="text-right">
                      <p className="text-base font-bold text-glowup-licorice">{formatMoney(livrable.prixUnitaire * livrable.quantite)}</p>
                      {livrable.quantite > 1 && <p className="text-xs text-gray-400 mt-0.5">{formatMoney(livrable.prixUnitaire)} / unité</p>}
                    </div>
                  </div>
                ))}
              </div>
            {(collab.description || collab.lienPublication || collab.isStory) && (
              <div className="px-6 py-4 bg-gray-50/50 border-t border-gray-100 space-y-2">
                {collab.description && <p className="text-sm text-gray-600">{collab.description}</p>}
                {collab.lienPublication ? (
                  <a href={collab.lienPublication} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 text-sm text-blue-600 hover:text-blue-700 font-medium">
                    <ExternalLink className="w-4 h-4" /> Voir la publication
                  </a>
                ) : collab.isStory ? (
                  <span className="inline-flex items-center gap-2 text-sm text-gray-500 font-medium">
                    <Eye className="w-4 h-4" /> Story (pas de lien de publication)
                  </span>
                ) : null}
              </div>
            )}
          </div>

            {/* Documents */}
            {existingDocs.length > 0 && (
              <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
                <div className="px-6 py-4 border-b border-gray-100 bg-gradient-to-r from-gray-50/60 to-white flex items-center gap-3">
                  <div className="w-9 h-9 rounded-lg bg-blue-50 flex items-center justify-center">
                    <FileText className="w-4 h-4 text-blue-600" />
                  </div>
                  <h2 className="font-semibold text-glowup-licorice text-sm uppercase tracking-wider">Documents</h2>
                </div>
                <div className="md:hidden divide-y divide-gray-100">
                  {existingDocs.map((doc) => {
                    const isAnnule = doc.statut === "ANNULE" || doc.avoirRef;
                    const isAvoir = doc.type === "AVOIR";
                    return (
                      <article
                        key={doc.id}
                        className={`px-4 py-4 space-y-3 ${isAnnule ? "opacity-40" : ""}`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p
                              className={`font-mono text-sm font-medium truncate ${
                                isAnnule ? "line-through text-gray-400" : "text-glowup-licorice"
                              }`}
                            >
                              {doc.reference}
                            </p>
                            <span
                              className={`mt-1 inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-lg ${
                                isAvoir
                                  ? "bg-orange-50 text-orange-600"
                                  : doc.type === "FACTURE"
                                    ? "bg-emerald-50 text-emerald-600"
                                    : "bg-blue-50 text-blue-600"
                              }`}
                            >
                              {isAvoir ? "Avoir" : doc.type === "FACTURE" ? "Facture" : "Devis"}
                            </span>
                          </div>
                          <span
                            className={`shrink-0 font-semibold text-sm ${
                              isAvoir ? "text-orange-600" : "text-glowup-licorice"
                            }`}
                          >
                            {isAvoir ? "-" : ""}
                            {formatMontant(doc.montantHT ?? doc.montantTTC, doc.devise)}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {isAnnule ? (
                            <span className="text-xs font-medium px-2.5 py-1 rounded-lg bg-red-50 text-red-500">
                              Annulé
                            </span>
                          ) : doc.statut === "PAYE" ? (
                            isAdmin ? (
                              <span className="text-xs font-medium px-2.5 py-1 rounded-lg bg-green-50 text-green-600">
                                Payé
                              </span>
                            ) : (
                              <span className="text-xs font-medium px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-600">
                                Facturé
                              </span>
                            )
                          ) : doc.statut === "FACTURE" || doc.statut === "ENVOYE" ? (
                            <span className="text-xs font-medium px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-600">
                              Facturé
                            </span>
                          ) : doc.statut === "VALIDE" ? (
                            <span className="text-xs font-medium px-2.5 py-1 rounded-lg bg-blue-50 text-blue-600">
                              Enregistré
                            </span>
                          ) : (
                            <span className="text-xs font-medium px-2.5 py-1 rounded-lg bg-gray-100 text-gray-500">
                              Brouillon
                            </span>
                          )}
                          {doc.type === "DEVIS" && doc.signatureStatus === "PENDING" && (
                            <span className="text-xs font-medium px-2.5 py-1 rounded-lg bg-amber-50 text-amber-700">
                              {(doc.signaturesCount ?? 0) > 0
                                ? `${doc.signaturesCount ?? 0}/${doc.signaturesTotal ?? 2} signé`
                                : "En attente de signature"}
                            </span>
                          )}
                          {doc.type === "DEVIS" && doc.signatureStatus === "SIGNED" && (
                            <span className="text-xs font-medium px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700">
                              Signé ✓
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {(doc.statut === "BROUILLON" || doc.statut === "VALIDE" || doc.statut === "ENVOYE") &&
                            (doc.type === "DEVIS" || doc.type === "FACTURE") && (
                              <button
                                onClick={() => openEditModal(doc)}
                                className="inline-flex items-center justify-center w-9 h-9 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-xl transition-all"
                                title="Modifier"
                              >
                                <Pencil className="w-4 h-4" />
                              </button>
                            )}
                          {doc.type === "DEVIS" &&
                            (doc.statut === "VALIDE" || doc.statut === "ENVOYE") &&
                            !doc.signatureSubmissionId &&
                            doc.signatureStatus !== "PENDING" &&
                            doc.signatureStatus !== "SIGNED" && (
                              <button
                                type="button"
                                onClick={() => openSignatureModal(doc)}
                                className="inline-flex items-center justify-center w-9 h-9 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-xl transition-all"
                                title="Envoyer pour signature"
                              >
                                <FileSignature className="w-4 h-4" />
                              </button>
                            )}
                          {doc.type === "DEVIS" && doc.signatureStatus === "PENDING" && doc.signatureSubmissionId && (
                            <button
                              type="button"
                              onClick={() => handleCheckSignatureStatus(doc.id)}
                              disabled={checkingSignatureDocId === doc.id}
                              className="inline-flex items-center justify-center w-9 h-9 text-gray-400 hover:text-amber-600 hover:bg-amber-50 rounded-xl transition-all"
                              title="Vérifier le statut de signature"
                            >
                              {checkingSignatureDocId === doc.id ? (
                                <Loader2 className="w-4 h-4 animate-spin" />
                              ) : (
                                <RefreshCw className="w-4 h-4" />
                              )}
                            </button>
                          )}
                          {doc.type === "DEVIS" &&
                            !isAnnule &&
                            ((doc.signedDocumentUrl && doc.signatureStatus === "SIGNED") || canOuvrirDevisPartiel) && (
                              <a
                                href={
                                  canOuvrirDevisPartiel
                                    ? `/api/documents/${doc.id}/ouvrir`
                                    : doc.signedDocumentUrl!
                                }
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center justify-center w-9 h-9 text-gray-400 hover:text-emerald-600 hover:bg-emerald-50 rounded-xl transition-all"
                                title={
                                  doc.signatureStatus === "SIGNED"
                                    ? "Voir signé"
                                    : "Ouvrir le devis (signature en cours)"
                                }
                              >
                                <Eye className="w-4 h-4" />
                              </a>
                            )}
                          <a
                            href={`/api/documents/${doc.id}/pdf`}
                            target="_blank"
                            className="inline-flex items-center justify-center w-9 h-9 text-gray-400 hover:text-glowup-rose hover:bg-glowup-lace rounded-xl transition-all"
                            title="Télécharger PDF"
                          >
                            <Download className="w-4 h-4" />
                          </a>
                          {!isAnnule && canAnnulerDevisPourRefaire(doc, existingDocs, roleForUi) && (
                            <button
                              type="button"
                              onClick={() => openAnnulerDevisModal(doc)}
                              className="inline-flex items-center justify-center w-9 h-9 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-xl transition-all"
                              title="Annuler le devis pour en générer un nouveau"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
                <div className="hidden md:block overflow-x-auto">
                <table className="w-full">
                <thead>
                  <tr className="text-xs text-gray-400 uppercase tracking-wider">
                    <th className="px-6 py-3 text-left font-medium">Référence</th>
                    <th className="px-6 py-3 text-left font-medium">Type</th>
                    <th className="px-6 py-3 text-left font-medium">Statut</th>
                    <th className="px-6 py-3 text-right font-medium">Montant HT</th>
                    <th className="px-6 py-3 text-right font-medium"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {existingDocs.map((doc) => {
                    const isAnnule = doc.statut === "ANNULE" || doc.avoirRef;
                    const isAvoir = doc.type === "AVOIR";
                    return (
                      <tr key={doc.id} className={`${isAnnule ? "opacity-40" : "hover:bg-gray-50/50"} transition-colors`}>
                        <td className="px-6 py-4">
                          <span className={`font-mono font-medium ${isAnnule ? "line-through text-gray-400" : "text-glowup-licorice"}`}>
                            {doc.reference}
                          </span>
                        </td>
                        <td className="px-6 py-4">
                          <span className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-lg ${
                            isAvoir ? "bg-orange-50 text-orange-600" : doc.type === "FACTURE" ? "bg-emerald-50 text-emerald-600" : "bg-blue-50 text-blue-600"
                          }`}>
                            {isAvoir ? "Avoir" : doc.type === "FACTURE" ? "Facture" : "Devis"}
                          </span>
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {isAnnule ? (
                              <span className="text-xs font-medium px-2.5 py-1 rounded-lg bg-red-50 text-red-500">Annulé</span>
                            ) : doc.statut === "PAYE" ? (
                              isAdmin ? (
                                <span className="text-xs font-medium px-2.5 py-1 rounded-lg bg-green-50 text-green-600">Payé</span>
                              ) : (
                                <span className="text-xs font-medium px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-600">Facturé</span>
                              )
                            ) : doc.statut === "FACTURE" || doc.statut === "ENVOYE" ? (
                              <span className="text-xs font-medium px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-600">Facturé</span>
                            ) : doc.statut === "VALIDE" ? (
                              <span className="text-xs font-medium px-2.5 py-1 rounded-lg bg-blue-50 text-blue-600">Enregistré</span>
                            ) : (
                              <span className="text-xs font-medium px-2.5 py-1 rounded-lg bg-gray-100 text-gray-500">Brouillon</span>
                            )}
                            {doc.type === "DEVIS" && doc.signatureStatus === "PENDING" && (
                              <span className="text-xs font-medium px-2.5 py-1 rounded-lg bg-amber-50 text-amber-700">
                                {(doc.signaturesCount ?? 0) > 0 ? `${doc.signaturesCount ?? 0}/${doc.signaturesTotal ?? 2} signé` : "En attente de signature"}
                              </span>
                            )}
                            {doc.type === "DEVIS" && doc.signatureStatus === "SIGNED" && (
                              <span className="text-xs font-medium px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700">Signé ✓</span>
                            )}
                          </div>
                        </td>
                        <td className="px-6 py-4 text-right">
                          <span className={`font-semibold ${isAvoir ? "text-orange-600" : "text-glowup-licorice"}`}>
                            {isAvoir ? "-" : ""}{formatMontant(doc.montantHT ?? doc.montantTTC, doc.devise)}
                          </span>
                        </td>
                        <td className="px-6 py-4 text-right">
                          <div className="flex items-center justify-end gap-2">
                            {(doc.statut === "BROUILLON" || doc.statut === "VALIDE" || doc.statut === "ENVOYE") && (doc.type === "DEVIS" || doc.type === "FACTURE") && (
                              <button
                                onClick={() => openEditModal(doc)}
                                className="inline-flex items-center justify-center w-9 h-9 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-xl transition-all"
                                title="Modifier"
                              >
                                <Pencil className="w-4 h-4" />
                              </button>
                            )}
                            {doc.type === "DEVIS" && (doc.statut === "VALIDE" || doc.statut === "ENVOYE") && !doc.signatureSubmissionId && doc.signatureStatus !== "PENDING" && doc.signatureStatus !== "SIGNED" && (
                              <button
                                type="button"
                                onClick={() => openSignatureModal(doc)}
                                className="inline-flex items-center justify-center w-9 h-9 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-xl transition-all"
                                title="Envoyer pour signature"
                              >
                                <FileSignature className="w-4 h-4" />
                              </button>
                            )}
                            {doc.type === "DEVIS" && doc.signatureStatus === "PENDING" && doc.signatureSubmissionId && (
                              <button
                                type="button"
                                onClick={() => handleCheckSignatureStatus(doc.id)}
                                disabled={checkingSignatureDocId === doc.id}
                                className="inline-flex items-center justify-center w-9 h-9 text-gray-400 hover:text-amber-600 hover:bg-amber-50 rounded-xl transition-all"
                                title="Vérifier le statut de signature"
                              >
                                {checkingSignatureDocId === doc.id ? (
                                  <Loader2 className="w-4 h-4 animate-spin" />
                                ) : (
                                  <RefreshCw className="w-4 h-4" />
                                )}
                              </button>
                            )}
                            {doc.type === "DEVIS" && !isAnnule && (
                              (doc.signedDocumentUrl && doc.signatureStatus === "SIGNED") ||
                              canOuvrirDevisPartiel
                            ) && (
                              <a
                                href={
                                  canOuvrirDevisPartiel
                                    ? `/api/documents/${doc.id}/ouvrir`
                                    : doc.signedDocumentUrl!
                                }
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center justify-center w-9 h-9 text-gray-400 hover:text-emerald-600 hover:bg-emerald-50 rounded-xl transition-all"
                                title={
                                  doc.signatureStatus === "SIGNED"
                                    ? "Voir signé"
                                    : "Ouvrir le devis (signature en cours)"
                                }
                              >
                                <Eye className="w-4 h-4" />
                              </a>
                            )}
                            <a 
                              href={`/api/documents/${doc.id}/pdf`} 
                              target="_blank" 
                              className="inline-flex items-center justify-center w-9 h-9 text-gray-400 hover:text-glowup-rose hover:bg-glowup-lace rounded-xl transition-all"
                              title="Télécharger PDF"
                            >
                              <Download className="w-4 h-4" />
                            </a>
                            {!isAnnule && canAnnulerDevisPourRefaire(doc, existingDocs, roleForUi) && (
                              <button
                                type="button"
                                onClick={() => openAnnulerDevisModal(doc)}
                                className="inline-flex items-center justify-center w-9 h-9 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-xl transition-all"
                                title="Annuler le devis pour en générer un nouveau"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
                </div>
              </div>
            )}

          {/* Conversation */}
          <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100 bg-gradient-to-r from-gray-50/60 to-white flex items-center justify-between">
              <h2 className="font-semibold text-glowup-licorice text-sm uppercase tracking-wider flex items-center gap-2">
                <MessageSquare className="w-4 h-4" />
                Conversation
              </h2>
              <button
                type="button"
                onClick={() => setCommentOpen(!commentOpen)}
                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-gray-200 text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                Écrire
              </button>
            </div>
            {commentOpen && (
              <div className="px-6 py-4 border-b border-gray-100 bg-gray-50/50">
                <RichTextEditor
                  value={commentContent}
                  onChange={setCommentContent}
                  placeholder="Votre commentaire... (@ pour mentionner, toolbar pour formatage)"
                  users={mentionableUsers.map((u) => ({
                    id: u.id,
                    name: `${u.firstName} ${u.lastName}`,
                  }))}
                />
                <div className="flex justify-end gap-2 mt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setCommentOpen(false);
                      setCommentContent("");
                    }}
                    className="px-4 py-2 rounded-lg border border-gray-200 text-sm font-medium text-gray-700 hover:bg-gray-50"
                  >
                    Annuler
                  </button>
                  <button
                    type="button"
                    onClick={handleAddComment}
                    disabled={!commentContent.trim() || commentSubmitting}
                    className="px-4 py-2 rounded-lg bg-gradient-to-r from-glowup-licorice to-glowup-old text-white text-sm font-medium disabled:opacity-50"
                  >
                    {commentSubmitting ? "Envoi..." : "Envoyer"}
                  </button>
                </div>
              </div>
            )}
            <div className="divide-y divide-gray-50">
              {(collab.comments && collab.comments.length > 0) ? (
                collab.comments.map((c) => (
                  <div key={c.id} className="px-6 py-4 flex gap-3">
                    <div className="w-8 h-8 rounded-full bg-gradient-to-br from-glowup-rose to-glowup-old flex items-center justify-center text-white text-xs font-bold flex-shrink-0">
                      {c.user.prenom?.[0]}{c.user.nom?.[0]}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-glowup-licorice">
                        {c.user.prenom} {c.user.nom}
                        <span className="text-gray-400 font-normal ml-2">
                          {new Date(c.createdAt).toLocaleDateString("fr-FR")} à{" "}
                          {new Date(c.createdAt).toLocaleTimeString("fr-FR", {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                      </p>
                      <div
                        className="message-content text-sm text-gray-600 mt-0.5 prose prose-sm max-w-none"
                        dangerouslySetInnerHTML={{
                          __html: c.content.replace(
                            /@\[([^\]]+)\]/g,
                            (match, userId) => {
                              const user = mentionableUsers.find(
                                (u) => u.id === userId
                              );
                              const name = user
                                ? `${user.firstName} ${user.lastName}`
                                : "quelqu'un";
                              return `<span class="mention-chip">@${name}</span>`;
                            }
                          ),
                        }}
                      />
                    </div>
                  </div>
                ))
              ) : (
                <div className="px-6 py-8 text-center text-gray-500 text-sm">
                  Aucun commentaire
                </div>
              )}
            </div>
          </div>

          {canSeeContratBloc && (
            <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
              <div className="px-6 py-4 border-b border-gray-100 bg-gradient-to-r from-gray-50/60 to-white">
                <h2 className="font-semibold text-glowup-licorice text-sm uppercase tracking-wider flex items-center gap-2">
                  <FileText className="w-4 h-4" />
                  Contrat
                </h2>
              </div>
              <div className="p-6">
                {(() => {
                  const statut = collab.contratStatut ?? "NON_ENVOYE";
                  const docusealPublicBase = (process.env.NEXT_PUBLIC_DOCUSEAL_URL || "https://docuseal.com").replace(
                    /\/$/,
                    ""
                  );
                  const submissionUrl = collab.contratSubmissionId
                    ? `${docusealPublicBase}/submissions/${collab.contratSubmissionId}`
                    : "";
                  const envoyeLabel = formatContratDateFr(collab.contratEnvoyeAt);
                  const talentSigneLabel = formatContratDateFr(collab.contratTalentSigneAt);
                  const signeCompletLabel = formatContratDateFr(collab.contratSigneAt);

                  if (statut === "BROUILLON" && collab.contratDocusealTemplateId) {
                    return (
                      <div className="space-y-4">
                        <div>
                          <p className="text-sm font-medium text-glowup-licorice">
                            {collab.contratTitre || "Contrat uploadé"} — brouillon
                          </p>
                          <p className="text-xs text-gray-500 mt-0.5">
                            Placez les champs de signature puis envoyez aux destinataires.
                          </p>
                        </div>
                        {canGenerateContrat ? (
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                router.push(`/collaborations/${collab.id}/contrat/builder`)
                              }
                              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700"
                            >
                              <FileSignature className="w-4 h-4" />
                              Continuer : placer les champs
                            </button>
                            <button
                              type="button"
                              onClick={() => setShowContratUploadModal(true)}
                              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-gray-200 text-sm font-medium text-gray-700 hover:bg-gray-50"
                            >
                              <Upload className="w-4 h-4" />
                              Remplacer le PDF
                            </button>
                          </div>
                        ) : (
                          <p className="text-sm text-gray-500">
                            L&apos;envoi du contrat est réservé aux TM, à l&apos;assistante TM et aux administrateurs.
                          </p>
                        )}
                      </div>
                    );
                  }

                  if (statut === "NON_ENVOYE") {
                    return (
                      <div className="space-y-4">
                        <p className="text-sm text-gray-500">Aucun contrat envoyé pour le moment.</p>
                        {canGenerateContrat ? (
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={openContratPreviewModal}
                              disabled={contratSending}
                              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-gray-200 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                            >
                              <FileText className="w-4 h-4" />
                              Générer le contrat
                            </button>
                            <button
                              type="button"
                              onClick={() => setShowContratUploadModal(true)}
                              disabled={contratSending}
                              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 text-sm font-medium hover:bg-indigo-100 disabled:opacity-50"
                            >
                              <Upload className="w-4 h-4" />
                              Uploader un contrat
                            </button>
                          </div>
                        ) : (
                          <p className="text-sm text-gray-500">
                            L&apos;envoi du contrat est réservé aux TM, à l&apos;assistante TM et aux administrateurs.
                          </p>
                        )}
                      </div>
                    );
                  }

                  if (statut === "EN_ATTENTE_TALENT") {
                    return (
                      <div className="space-y-5">
                        <div className="space-y-0">
                          <div className="flex gap-3">
                            <div className="flex flex-col items-center pt-0.5">
                              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0 ring-4 ring-emerald-500/15" />
                              <div className="w-px flex-1 min-h-[28px] bg-gray-200" />
                            </div>
                            <div className="pb-4 flex-1 min-w-0">
                              <p className="text-sm font-medium text-glowup-licorice">Envoyé au talent</p>
                              <p className="text-xs text-gray-500 mt-0.5">
                                {envoyeLabel || "—"}
                              </p>
                            </div>
                          </div>
                          <div className="flex gap-3">
                            <div className="flex flex-col items-center pt-0.5">
                              <span className="w-2.5 h-2.5 rounded-full border-2 border-gray-300 bg-white shrink-0" />
                              <div className="w-px flex-1 min-h-[28px] bg-gray-200" />
                            </div>
                            <div className="pb-4 flex-1 min-w-0">
                              <p className="text-sm font-medium text-gray-700">Signé par le talent</p>
                              <p className="text-xs text-gray-500 mt-0.5">En attente de signature</p>
                            </div>
                          </div>
                          <div className="flex gap-3">
                            <div className="flex flex-col items-center pt-0.5">
                              <span className="w-2.5 h-2.5 rounded-full border-2 border-gray-300 bg-white shrink-0" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium text-gray-700">Signé par l&apos;agence</p>
                              <p className="text-xs text-gray-400 mt-0.5">—</p>
                            </div>
                          </div>
                        </div>
                        {canGenerateContrat && (
                          <div className="flex flex-wrap items-center gap-3">
                            <button
                              type="button"
                              onClick={openContratPreviewModal}
                              disabled={contratSending}
                              className="text-xs font-medium text-gray-500 hover:text-glowup-licorice transition-colors disabled:opacity-50"
                            >
                              Renvoyer le lien
                            </button>
                            <button
                              type="button"
                              onClick={() => setShowContratUploadModal(true)}
                              disabled={contratSending}
                              className="text-xs font-medium text-indigo-600 hover:text-indigo-800 transition-colors disabled:opacity-50"
                            >
                              Uploader un autre contrat
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  }

                  if (statut === "EN_ATTENTE_AGENCE") {
                    return (
                      <div className="space-y-4">
                        <div className="space-y-0">
                          <div className="flex gap-3">
                            <div className="flex flex-col items-center pt-0.5">
                              <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                              <div className="w-px flex-1 min-h-[28px] bg-gray-200" />
                            </div>
                            <div className="pb-4 flex-1 min-w-0">
                              <p className="text-sm font-medium text-glowup-licorice">Envoyé au talent</p>
                              <p className="text-xs text-gray-500 mt-0.5">{envoyeLabel || "—"}</p>
                            </div>
                          </div>
                          <div className="flex gap-3">
                            <div className="flex flex-col items-center pt-0.5">
                              <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                              <div className="w-px flex-1 min-h-[28px] bg-gray-200" />
                            </div>
                            <div className="pb-4 flex-1 min-w-0">
                              <p className="text-sm font-medium text-glowup-licorice">Signé par le talent</p>
                              <p className="text-xs text-gray-500 mt-0.5">
                                {talentSigneLabel ? `Signé le ${talentSigneLabel}` : "Signé"}
                              </p>
                            </div>
                          </div>
                          <div className="flex gap-3">
                            <div className="flex flex-col items-center pt-0.5">
                              <span className="w-2.5 h-2.5 rounded-full border-2 border-amber-400 bg-amber-50 shrink-0" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium text-gray-800">Signé par l&apos;agence</p>
                              <p className="text-xs text-amber-700/90 mt-0.5">En attente de votre signature</p>
                            </div>
                          </div>
                        </div>
                        {submissionUrl && (
                          <a
                            href={submissionUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-600 hover:text-blue-700"
                          >
                            Signer maintenant
                            <ArrowRight className="w-4 h-4" />
                          </a>
                        )}
                        {canGenerateContrat && (
                          <div className="flex flex-wrap items-center gap-3">
                            <button
                              type="button"
                              onClick={openContratPreviewModal}
                              disabled={contratSending}
                              className="text-xs font-medium text-gray-500 hover:text-glowup-licorice transition-colors disabled:opacity-50"
                            >
                              Renvoyer le lien
                            </button>
                            <button
                              type="button"
                              onClick={() => setShowContratUploadModal(true)}
                              disabled={contratSending}
                              className="text-xs font-medium text-indigo-600 hover:text-indigo-800 transition-colors disabled:opacity-50"
                            >
                              Uploader un autre contrat
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  }

                  if (statut === "SIGNE" && submissionUrl) {
                    return (
                      <div className="space-y-5">
                        <div className="space-y-0">
                          <div className="flex gap-3">
                            <div className="flex flex-col items-center pt-0.5">
                              <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                              <div className="w-px flex-1 min-h-[28px] bg-gray-200" />
                            </div>
                            <div className="pb-4 flex-1 min-w-0">
                              <p className="text-sm font-medium text-glowup-licorice">Envoyé au talent</p>
                              <p className="text-xs text-gray-500 mt-0.5">{envoyeLabel || "—"}</p>
                            </div>
                          </div>
                          <div className="flex gap-3">
                            <div className="flex flex-col items-center pt-0.5">
                              <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                              <div className="w-px flex-1 min-h-[28px] bg-gray-200" />
                            </div>
                            <div className="pb-4 flex-1 min-w-0">
                              <p className="text-sm font-medium text-glowup-licorice">Signé par le talent</p>
                              <p className="text-xs text-gray-500 mt-0.5">
                                {talentSigneLabel ? `Signé le ${talentSigneLabel}` : "—"}
                              </p>
                            </div>
                          </div>
                          <div className="flex gap-3">
                            <div className="flex flex-col items-center pt-0.5">
                              <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium text-glowup-licorice">Signé par l&apos;agence</p>
                              <p className="text-xs text-gray-500 mt-0.5">
                                {signeCompletLabel ? `Signé le ${signeCompletLabel}` : "—"}
                              </p>
                            </div>
                          </div>
                        </div>
                        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                          <span className="inline-flex items-center rounded-full bg-emerald-100 text-emerald-800 text-xs font-semibold px-3 py-1 w-fit">
                            Contrat signé
                          </span>
                          <a
                            href={submissionUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-gray-200 text-sm font-medium text-gray-700 hover:bg-gray-50 w-fit"
                          >
                            Voir le contrat signé
                            <ArrowRight className="w-4 h-4" />
                          </a>
                        </div>
                      </div>
                    );
                  }

                  return (
                    <p className="text-sm text-gray-500">
                      Statut du contrat : {statut}
                      {collab.contratSubmissionId ? ` (soumission ${collab.contratSubmissionId})` : ""}
                    </p>
                  );
                })()}
              </div>
            </div>
          )}

          <ContratMarqueBloc
            collaboration={collab}
            currentUser={currentUserForContratMarque}
            onRefresh={fetchCollab}
          />
        </div>

        {/* Sidebar */}
        <div className="space-y-6 lg:col-span-4">
          {/* Actions */}
          {(nextStatuts.length > 0 || canGenerateDevis || canGenerateFacture || activeDevis || activeFacture || (canUploadSignedDevis && !!activeDevisForManualUpload)) && (
            <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden border-l-4 border-l-glowup-rose">
              <div className="px-5 py-4 border-b border-gray-100 bg-gradient-to-r from-glowup-lace/30 to-white">
                <h3 className="font-semibold text-glowup-licorice text-sm uppercase tracking-wider">Actions rapides</h3>
              </div>
              <div className="p-4 space-y-3">
                {canGenerateDevis && (
                  <button onClick={() => openNotesModal("DEVIS")} disabled={generatingDoc} className="w-full flex items-center justify-center gap-2 px-4 py-3 bg-blue-50 text-blue-700 rounded-xl text-sm font-semibold hover:bg-blue-100 transition-colors disabled:opacity-50">
                    {generatingDoc ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileText className="w-4 h-4" />} Générer devis
                  </button>
                )}
                {activeDevis && (
                  <a href={`/api/documents/${activeDevis.id}/pdf`} target="_blank" className="w-full flex items-center justify-center gap-2 px-4 py-3 bg-blue-50 text-blue-700 rounded-xl text-sm font-semibold hover:bg-blue-100 transition-colors">
                    <Download className="w-4 h-4" /> Devis {activeDevis.reference}
                  </a>
                )}
                {activeDevis && (
                  <a href={`/api/documents/${activeDevis.id}/pdf?locale=en`} target="_blank" className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-blue-50/60 text-blue-700 rounded-xl text-xs font-semibold hover:bg-blue-100 transition-colors">
                    <Languages className="w-4 h-4" /> Quote {activeDevis.reference} (EN)
                  </a>
                )}
                {canUploadSignedDevis && activeDevisForManualUpload && (
                  <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 space-y-2">
                    <input
                      type="file"
                      accept=".pdf,.jpg,.jpeg,.png"
                      onChange={handleDevisSigneSelect}
                      className="hidden"
                      id="devis-signe-upload"
                    />
                    <label
                      htmlFor="devis-signe-upload"
                      className="w-full inline-flex items-center justify-center gap-2 px-3 py-2.5 bg-emerald-700 text-white rounded-lg text-sm font-semibold hover:bg-emerald-800 cursor-pointer transition-colors"
                    >
                      <FileSignature className="w-4 h-4" />
                      {activeDevisForManualUpload.signedDocumentUrl ? "Remplacer le devis signé" : "Déposer un devis signé"}
                    </label>
                    {selectedDevisSigne && (
                      <>
                        <p className="text-xs text-emerald-800 truncate">{selectedDevisSigne.name}</p>
                        <button
                          type="button"
                          onClick={uploadDevisSigne}
                          disabled={uploadingDevisSigne}
                          className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 bg-green-600 text-white rounded-lg text-sm font-semibold hover:bg-green-700 disabled:opacity-50 transition-colors"
                        >
                          {uploadingDevisSigne ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                          {uploadingDevisSigne ? "Envoi..." : "Envoyer le devis signé"}
                        </button>
                      </>
                    )}
                    <p className="text-[11px] text-emerald-700">
                      Devis {activeDevisForManualUpload.reference} • PDF/JPG/PNG • 10MB max
                    </p>
                  </div>
                )}
                {canGenerateFacture && (
                  <>
                    {hasAnnuledFacture && (
                      <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-2">
                        Facture précédente annulée. La nouvelle facture aura un nouveau numéro.
                      </p>
                    )}
                    <Link href={`/collaborations/${collab.id}/facturer`} className="w-full flex items-center justify-center gap-2 px-4 py-3 bg-emerald-50 text-emerald-700 rounded-xl text-sm font-semibold hover:bg-emerald-100 transition-colors">
                      <Receipt className="w-4 h-4" /> {activeFacture && collab.isLongTerme ? "Créer une nouvelle facture" : "Facturer la collaboration"}
                    </Link>
                  </>
                )}
                {activeFacture && (
                  <>
                    <a href={`/api/documents/${activeFacture.id}/pdf`} target="_blank" className="w-full flex items-center justify-center gap-2 px-4 py-3 bg-emerald-50 text-emerald-700 rounded-xl text-sm font-semibold hover:bg-emerald-100 transition-colors">
                      <Download className="w-4 h-4" /> Facture {activeFacture.reference}
                    </a>
                    <a href={`/api/documents/${activeFacture.id}/pdf?locale=en`} target="_blank" className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-emerald-50/60 text-emerald-700 rounded-xl text-xs font-semibold hover:bg-emerald-100 transition-colors">
                      <Languages className="w-4 h-4" /> Invoice {activeFacture.reference} (EN)
                    </a>
                    {activeFacture.statut !== "PAYE" && !isViewOnly && (
                      <button onClick={() => createAvoir(activeFacture.id)} disabled={generatingDoc} className="w-full flex items-center justify-center gap-2 px-4 py-3 bg-orange-50 text-orange-600 rounded-xl text-sm font-semibold hover:bg-orange-100 transition-colors disabled:opacity-50">
                        <AlertTriangle className="w-4 h-4" /> Créer un avoir
                      </button>
                    )}
                  </>
                )}
                {nextStatuts.map((statut) => {
                  const info = getStatutInfo(statut);
                  const Icon = info.icon;
                  const isPerdu = statut === "PERDU";
                  if (statut === "PAYE" && !isAdmin) return null;
                  // PAYE : on affiche deux boutons séparés (Marque a payé / Talent payé)
                  if (statut === "PAYE" && isAdmin) return null;
                  return (
                    <button key={statut} onClick={() => handleStatutChange(statut)} disabled={updating}
                      className={`w-full flex items-center justify-center gap-2 px-4 py-3.5 rounded-xl text-sm font-semibold transition-all disabled:opacity-50 ${
                        isPerdu ? "bg-red-50 text-red-600 hover:bg-red-100" : "bg-glowup-licorice text-white hover:bg-glowup-licorice/90 shadow-lg shadow-glowup-licorice/20"
                      }`}
                    >
                      {updating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Icon className="w-4 h-4" />}
                      {isPerdu ? "Marquer perdu" : `Passer en ${info.label}`}
                    </button>
                  );
                })}
                {nextStatuts.includes("PAYE") && isAdmin && (
                  <>
                    {!collab.marquePayeeAt && (
                      <button
                        type="button"
                        onClick={marquerMarquePayee}
                        disabled={updating}
                        className="w-full flex items-center justify-center gap-2 px-4 py-3.5 rounded-xl text-sm font-semibold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 transition-all"
                      >
                        {updating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Building2 className="w-4 h-4" />}
                        Marque nous a payé
                      </button>
                    )}
                    {!collab.paidAt && (
                      <button
                        type="button"
                        onClick={() => updateStatut("PAYE")}
                        disabled={updating}
                        className="w-full flex items-center justify-center gap-2 px-4 py-3.5 rounded-xl text-sm font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 transition-all shadow-lg shadow-emerald-900/20"
                      >
                        {updating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Euro className="w-4 h-4" />}
                        Nous avons payé le talent
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          )}

          {/* Account Manager — assignation Sales / Admin */}
          {(canAssignAm || collab.accountManager) && (
            <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden border-l-4 border-l-violet-400/50">
              <div className="px-5 py-4 border-b border-gray-100 bg-gradient-to-r from-violet-50/50 to-white">
                <h3 className="font-semibold text-glowup-licorice text-sm uppercase tracking-wider flex items-center gap-2">
                  <UserRound className="w-4 h-4 text-violet-600" />
                  Account Manager
                </h3>
              </div>
              <div className="p-4 space-y-3">
                {collab.accountManager ? (
                  <div>
                    <p className="font-semibold text-glowup-licorice">
                      {collab.accountManager.prenom} {collab.accountManager.nom}
                    </p>
                    {collab.dateAssignationAM && (
                      <p className="text-xs text-gray-500 mt-1">
                        Assigné le{" "}
                        {new Date(collab.dateAssignationAM).toLocaleDateString("fr-FR")}
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="text-sm text-amber-700 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2">
                    Aucun Account Manager assigné — il ne verra pas cette collab.
                  </p>
                )}

                {canAssignAm && (
                  <div className="space-y-2 pt-1">
                    <select
                      value={selectedAmId}
                      onChange={(e) => setSelectedAmId(e.target.value)}
                      disabled={assigningAm}
                      className="w-full rounded-xl border border-gray-200 px-3 py-2.5 text-sm text-glowup-licorice bg-white focus:outline-none focus:ring-2 focus:ring-violet-200 focus:border-violet-300 disabled:opacity-50"
                    >
                      <option value="">Choisir un AM…</option>
                      {accountManagers.map((am) => (
                        <option key={am.id} value={am.id}>
                          {am.prenom} {am.nom}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={assignAccountManager}
                      disabled={
                        assigningAm ||
                        !selectedAmId ||
                        selectedAmId === collab.accountManagerId
                      }
                      className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-violet-600 text-white rounded-xl text-sm font-semibold hover:bg-violet-700 transition-colors disabled:opacity-50"
                    >
                      {assigningAm ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <UserRound className="w-4 h-4" />
                      )}
                      {collab.accountManagerId ? "Changer l'AM" : "Assigner l'AM"}
                    </button>
                    {collab.accountManagerId && (
                      <button
                        type="button"
                        onClick={removeAccountManager}
                        disabled={assigningAm}
                        className="w-full flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-red-600 hover:bg-red-50 rounded-xl transition-colors disabled:opacity-50"
                      >
                        <UserMinus className="w-4 h-4" />
                        Retirer l'AM
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Montants — recalculés depuis la somme des livrables pour cohérence */}
          {(() => {
            const montantBrut = collab.livrables.reduce((sum, l) => sum + Number(l.prixUnitaire) * Number(l.quantite), 0);
            const commissionEuros = montantBrut * (Number(collab.commissionPercent) / 100);
            const montantNet = montantBrut - commissionEuros;
            return (
              <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden border-l-4 border-l-emerald-500/50">
                <div className="px-5 py-4 border-b border-gray-100 bg-gradient-to-r from-emerald-50/50 to-white">
                  <h3 className="font-semibold text-glowup-licorice text-sm uppercase tracking-wider">
                    {isViewOnly ? "Tarif" : "Répartition"}
                  </h3>
                </div>
                <div className="p-5 space-y-5">
                  <div>
                    <div className="flex justify-between items-baseline mb-2">
                      <span className="text-sm text-gray-500 font-medium">
                        {isViewOnly ? "Tarif collaboration HT" : "Total brut HT"}
                      </span>
                      <span className="text-xl font-bold text-glowup-licorice">{formatMoney(montantBrut)}</span>
                    </div>
                    <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
                      <div className="h-full bg-glowup-licorice rounded-full" style={{ width: "100%" }} />
                    </div>
                  </div>
                  {!isViewOnly && (
                    <>
                      <div>
                        <div className="flex justify-between items-baseline mb-2">
                          <span className="text-sm text-gray-500 font-medium">Commission ({collab.commissionPercent}%)</span>
                          <span className="text-lg font-bold text-glowup-rose">{formatMoney(commissionEuros)}</span>
                        </div>
                        <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
                          <div className="h-full bg-gradient-to-r from-glowup-rose to-glowup-old rounded-full" style={{ width: `${collab.commissionPercent}%` }} />
                        </div>
                      </div>
                      <div className="pt-4 mt-2 border-t border-gray-100">
                        <div className="bg-gradient-to-br from-emerald-50 to-green-50 rounded-xl p-5 text-center border border-emerald-100">
                          <p className="text-xs text-emerald-600 font-semibold uppercase tracking-wider mb-1">Net talent (HT)</p>
                          <p className="text-2xl font-bold text-emerald-700">{formatMoney(montantNet)}</p>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>
            );
          })()}

          {/* Timeline */}
          <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden border-l-4 border-l-blue-400/50">
            <div className="px-5 py-4 border-b border-gray-100 bg-gradient-to-r from-blue-50/50 to-white">
              <h3 className="font-semibold text-glowup-licorice text-sm uppercase tracking-wider">Progression</h3>
            </div>
            <div className="p-5">
              <div className="relative space-y-0">
                {(() => {
                  // Pour les non-ADMIN, la timeline s'arrête à "Facturé" (pas d'étape Payé)
                  const statutsOrder = STATUTS.filter(
                    (s) => s.value !== "PERDU" && (s.value !== "PAYE" || isAdmin)
                  );
                  const steps: Array<{ value: string; label: string; icon: typeof Clock; color: string; kind: "statut" | "signature" }> = [];
                  statutsOrder.forEach((s) => {
                    steps.push({ ...s, kind: "statut" });
                    if (s.value === "GAGNE") {
                      steps.push({ value: "__SIGNATURE__", label: "En cours de signature", icon: FileSignature, color: "bg-indigo-500", kind: "signature" });
                    }
                  });
                  const devisDoc = collab.documents?.find((d) => d.type === "DEVIS");
                  const signatureSent = !!devisDoc?.signatureSubmissionId;
                  const sigCount = devisDoc?.signaturesCount ?? 0;
                  const sigTotal = devisDoc?.signaturesTotal ?? 2;
                  const allSigned = sigTotal > 0 && sigCount >= sigTotal;
                  // displayStatut pour que les non-ADMIN voient "Facturé" comme étape actuelle quand la collab est en PAYE
                  const currentStatutIdx = statutsOrder.findIndex((s) => s.value === displayStatut);

                  return steps.map((step, index, arr) => {
                    const isLast = index === arr.length - 1;
                    const isSignatureStep = step.kind === "signature";
                    const isPast = isSignatureStep
                      ? allSigned
                      : currentStatutIdx >= statutsOrder.findIndex((s) => s.value === step.value);
                    const isCurrent = isSignatureStep
                      ? signatureSent && !allSigned
                      : step.value === displayStatut;
                    const Icon = step.icon;
                    const signatureSubtitle =
                      isSignatureStep && signatureSent
                        ? allSigned
                          ? `${sigTotal}/${sigTotal} signé ✓`
                          : `${sigCount}/${sigTotal} signé`
                        : null;

                    return (
                      <div key={step.value} className="relative flex gap-4">
                        {!isLast && (
                          <div className={`absolute left-[17px] top-11 bottom-0 w-0.5 min-h-[28px] ${isPast ? "bg-emerald-200" : "bg-gray-100"}`} />
                        )}
                        <div
                          className={`relative z-10 w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0 transition-all ${
                            isSignatureStep && !signatureSent
                              ? "bg-gray-100 text-gray-400"
                              : isCurrent
                                ? `${step.color} text-white shadow-md ring-2 ring-white`
                                : isPast
                                  ? "bg-emerald-100 text-emerald-600"
                                  : "bg-gray-100 text-gray-400"
                          }`}
                        >
                          {isPast && !isCurrent ? <Check className="w-4 h-4" /> : <Icon className="w-4 h-4" />}
                        </div>
                        <div className={`pb-8 ${isLast ? "pb-0" : ""}`}>
                          <p
                            className={`text-sm font-medium ${
                              isSignatureStep && !signatureSent
                                ? "text-gray-400"
                                : isCurrent
                                  ? "text-glowup-licorice"
                                  : isPast
                                    ? "text-gray-700"
                                    : "text-gray-400"
                            }`}
                          >
                            {step.label}
                          </p>
                          {isCurrent && !isSignatureStep && <p className="text-xs text-gray-500 mt-0.5">Étape actuelle</p>}
                          {signatureSubtitle && (
                            <p className={`text-xs mt-0.5 ${allSigned ? "text-emerald-600 font-medium" : "text-gray-500"}`}>
                              {signatureSubtitle}
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>
            </div>
          </div>
        </div>
        </div>
        </>
        )}
      </div>

      {/* Modals */}
      {showAnnulerDevisModal && devisToAnnuler && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-gray-100">
            <h3 className="text-lg font-bold text-glowup-licorice">Annuler le devis</h3>
            <p className="text-sm text-gray-500 mt-2">
              Le devis <span className="font-mono font-medium">{devisToAnnuler.reference}</span> sera marqué comme annulé. Vous pourrez ensuite générer un nouveau devis depuis cette page.
            </p>
            <label className="block text-sm font-medium text-gray-700 mt-4 mb-1.5">Motif (optionnel)</label>
            <textarea
              value={motifAnnulerDevis}
              onChange={(e) => setMotifAnnulerDevis(e.target.value)}
              rows={3}
              className="w-full px-3 py-2 rounded-xl border border-gray-200 text-sm focus:outline-none focus:border-glowup-rose focus:ring-2 focus:ring-glowup-rose/20 resize-y"
              placeholder="Ex. erreur de montant, mauvaise TVA…"
            />
            <div className="flex gap-3 mt-6">
              <button
                type="button"
                onClick={closeAnnulerDevisModal}
                disabled={annulerDevisLoading}
                className="flex-1 px-4 py-2.5 text-gray-700 bg-gray-100 rounded-xl text-sm font-semibold hover:bg-gray-200 disabled:opacity-50"
              >
                Retour
              </button>
              <button
                type="button"
                onClick={confirmAnnulerDevis}
                disabled={annulerDevisLoading}
                className="flex-1 px-4 py-2.5 bg-red-600 text-white rounded-xl text-sm font-semibold hover:bg-red-700 disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {annulerDevisLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                Confirmer l&apos;annulation
              </button>
            </div>
          </div>
        </div>
      )}
      {showContratUploadModal && collab && (
        <ContratUploadModal
          key={`${collab.id}-upload-${collab.talent.email}`}
          collaborationId={collab.id}
          open={showContratUploadModal}
          onClose={() => setShowContratUploadModal(false)}
          defaultTitre={
            collab.contratTitre ||
            `Contrat ${collab.talent.prenom} ${collab.talent.nom} x ${collab.marque.nom}`
          }
          defaultSignataires={[
            {
              name: `${collab.talent.prenom} ${collab.talent.nom}`.trim(),
              email: collab.talent.email || "",
            },
            {
              name: "Glow Up Agence",
              email: CANONICAL_AGENCE_SIGNATURE_EMAIL,
            },
          ]}
        />
      )}
      {showContratPreviewModal && collab && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full p-8 shadow-2xl max-h-[90vh] overflow-y-auto">
            <h3 className="text-xl font-bold text-glowup-licorice">Vérifier le contrat avant envoi</h3>
            <p className="text-sm text-gray-500 mt-1 mb-6">
              Ces informations seront intégrées au contrat envoyé au talent.
            </p>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">Nom complet du talent</label>
                <input
                  type="text"
                  value={contratPreviewForm.talent_nom}
                  onChange={(e) => setContratPreviewForm((p) => ({ ...p, talent_nom: e.target.value }))}
                  className="w-full px-4 py-2.5 rounded-xl border border-gray-200 focus:outline-none focus:border-glowup-rose focus:ring-2 focus:ring-glowup-rose/20 text-sm"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">Société / raison sociale</label>
                <input
                  type="text"
                  value={contratPreviewForm.societe_nom}
                  onChange={(e) => setContratPreviewForm((p) => ({ ...p, societe_nom: e.target.value }))}
                  className="w-full px-4 py-2.5 rounded-xl border border-gray-200 focus:outline-none focus:border-glowup-rose focus:ring-2 focus:ring-glowup-rose/20 text-sm"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">SIRET</label>
                <input
                  type="text"
                  value={contratPreviewForm.siret}
                  onChange={(e) => setContratPreviewForm((p) => ({ ...p, siret: e.target.value }))}
                  className="w-full px-4 py-2.5 rounded-xl border border-gray-200 focus:outline-none focus:border-glowup-rose focus:ring-2 focus:ring-glowup-rose/20 text-sm"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">Adresse</label>
                <input
                  type="text"
                  value={contratPreviewForm.adresse_talent}
                  onChange={(e) => setContratPreviewForm((p) => ({ ...p, adresse_talent: e.target.value }))}
                  className="w-full px-4 py-2.5 rounded-xl border border-gray-200 focus:outline-none focus:border-glowup-rose focus:ring-2 focus:ring-glowup-rose/20 text-sm"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">Marque</label>
                <input
                  type="text"
                  value={contratPreviewForm.marque}
                  onChange={(e) => setContratPreviewForm((p) => ({ ...p, marque: e.target.value }))}
                  className="w-full px-4 py-2.5 rounded-xl border border-gray-200 focus:outline-none focus:border-glowup-rose focus:ring-2 focus:ring-glowup-rose/20 text-sm"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">Livrables</label>
                <textarea
                  value={contratPreviewForm.livrables}
                  onChange={(e) => setContratPreviewForm((p) => ({ ...p, livrables: e.target.value }))}
                  rows={5}
                  className="w-full px-4 py-2.5 rounded-xl border border-gray-200 focus:outline-none focus:border-glowup-rose focus:ring-2 focus:ring-glowup-rose/20 text-sm resize-y min-h-[100px]"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">Montant net talent (HT)</label>
                <input
                  type="number"
                  step="0.01"
                  value={contratPreviewForm.montant_net_talent}
                  onChange={(e) => setContratPreviewForm((p) => ({ ...p, montant_net_talent: e.target.value }))}
                  className="w-full px-4 py-2.5 rounded-xl border border-gray-200 focus:outline-none focus:border-glowup-rose focus:ring-2 focus:ring-glowup-rose/20 text-sm"
                />
              </div>
            </div>
            <div className="flex gap-3 mt-8">
              <button
                type="button"
                onClick={() => setShowContratPreviewModal(false)}
                disabled={contratSending}
                className="flex-1 px-5 py-3 text-gray-600 bg-gray-100 rounded-xl font-semibold hover:bg-gray-200 transition-colors disabled:opacity-50"
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={confirmContratEnvoi}
                disabled={contratSending}
                className="flex-1 px-5 py-3 bg-glowup-green text-glowup-licorice rounded-xl font-semibold hover:bg-glowup-green/85 disabled:opacity-50 flex items-center justify-center gap-2 shadow-sm shadow-glowup-green/30"
              >
                {contratSending ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowRight className="w-4 h-4" />}
                Confirmer et envoyer →
              </button>
            </div>
          </div>
        </div>
      )}
      {showCompleteMarqueModal && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full p-8 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center gap-4 mb-6">
              <div className="w-14 h-14 bg-amber-100 rounded-2xl flex items-center justify-center">
                <AlertTriangle className="w-7 h-7 text-amber-600" />
              </div>
              <div>
                <h3 className="text-xl font-bold text-glowup-licorice">Informations manquantes</h3>
                <p className="text-sm text-gray-500">Complétez les infos de {collab?.marque.nom}</p>
              </div>
            </div>

            {/* Recherche API Recherche d'entreprises — à la génération du devis */}
            <div className="bg-gradient-to-br from-purple-50 to-indigo-50 border-2 border-purple-200 rounded-2xl p-4 mb-6">
              <div className="flex items-start gap-3 mb-3">
                <div className="p-2 bg-purple-100 rounded-xl">
                  <Sparkles className="w-5 h-5 text-purple-600" />
                </div>
                <div className="flex-1">
                  <h4 className="font-bold text-purple-900 text-sm">Auto-complétion via API Recherche d'entreprises</h4>
                  <p className="text-xs text-purple-700 mt-0.5">Recherchez par nom ou SIRET pour importer les données légales</p>
                </div>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={pappersSearchQuery}
                  onChange={(e) => setPappersSearchQuery(e.target.value)}
                  onKeyPress={(e) => e.key === "Enter" && (e.preventDefault(), handlePappersSearch())}
                  placeholder={collab?.marque.nom ? `Ex: ${collab.marque.nom} ou SIRET` : "Nom entreprise ou SIRET"}
                  className="flex-1 px-3 py-2.5 rounded-xl border-2 border-purple-200 focus:outline-none focus:border-purple-500 bg-white text-sm"
                />
                <button
                  type="button"
                  onClick={handlePappersSearch}
                  disabled={pappersSearching || !pappersSearchQuery.trim()}
                  className="px-4 py-2.5 bg-purple-600 text-white font-medium rounded-xl hover:bg-purple-700 transition-all disabled:opacity-50 flex items-center gap-1.5 text-sm"
                >
                  {pappersSearching ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                  {pappersSearching ? "..." : "Rechercher"}
                </button>
              </div>
              {pappersShowResults && (
                <div className="mt-3 space-y-2 max-h-[220px] overflow-y-auto">
                  {pappersSearchResults.length === 0 ? (
                    <div className="bg-white rounded-xl p-3 text-center text-gray-500 text-sm">Aucun résultat</div>
                  ) : (
                    pappersSearchResults.map((entreprise, index) => (
                      <button
                        key={index}
                        type="button"
                        onClick={() => fillMarqueFromPappers(entreprise)}
                        className="w-full bg-white rounded-xl p-3 border-2 border-gray-200 hover:border-purple-400 hover:shadow transition-all text-left text-sm"
                      >
                        <div className="font-semibold text-glowup-licorice">{entreprise.nom_entreprise}</div>
                        <div className="text-xs text-gray-600 mt-0.5">
                          {entreprise.forme_juridique} • SIRET: {entreprise.siret}
                        </div>
                        <div className="text-xs text-gray-500 truncate">
                          {entreprise.adresse}, {entreprise.code_postal} {entreprise.ville}
                        </div>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Raison sociale *</label>
                <input type="text" value={marqueFormData.raisonSociale} onChange={(e) => setMarqueFormData(prev => ({ ...prev, raisonSociale: e.target.value }))} placeholder="SOCIÉTÉ SAS" className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:border-glowup-rose focus:ring-2 focus:ring-glowup-rose/20 transition-all" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Pays *</label>
                <select
                  value={marqueFormData.pays}
                  onChange={(e) => setMarqueFormData(prev => ({ ...prev, pays: e.target.value }))}
                  className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:border-glowup-rose focus:ring-2 focus:ring-glowup-rose/20 transition-all bg-white"
                >
                  {LISTE_PAYS.map((p) => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
                <p className="text-xs text-gray-500 mt-1">
                  Régime TVA : France 20% • UE avec n° TVA 0% (autoliquidation) • Hors UE 0%
                </p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Adresse *</label>
                <input type="text" value={marqueFormData.adresseRue} onChange={(e) => setMarqueFormData(prev => ({ ...prev, adresseRue: e.target.value }))} placeholder="123 Rue de la Paix" className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:border-glowup-rose focus:ring-2 focus:ring-glowup-rose/20 transition-all" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Code postal *</label>
                  <input type="text" value={marqueFormData.codePostal} onChange={(e) => setMarqueFormData(prev => ({ ...prev, codePostal: e.target.value }))} placeholder="75001" className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:border-glowup-rose focus:ring-2 focus:ring-glowup-rose/20 transition-all" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Ville *</label>
                  <input type="text" value={marqueFormData.ville} onChange={(e) => setMarqueFormData(prev => ({ ...prev, ville: e.target.value }))} placeholder="Paris" className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:border-glowup-rose focus:ring-2 focus:ring-glowup-rose/20 transition-all" />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">SIRET</label>
                  <input type="text" value={marqueFormData.siret} onChange={(e) => setMarqueFormData(prev => ({ ...prev, siret: e.target.value }))} placeholder="123 456 789 00012" className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:border-glowup-rose focus:ring-2 focus:ring-glowup-rose/20 transition-all" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">N° TVA</label>
                  <input type="text" value={marqueFormData.numeroTVA} onChange={(e) => setMarqueFormData(prev => ({ ...prev, numeroTVA: e.target.value }))} placeholder="FR 12 345678901" className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:border-glowup-rose focus:ring-2 focus:ring-glowup-rose/20 transition-all" />
                </div>
              </div>
            </div>
            <div className="flex gap-4 mt-8">
              <button onClick={() => { setShowCompleteMarqueModal(false); setPendingDocType(null); setPappersShowResults(false); setPappersSearchQuery(""); }} className="flex-1 px-6 py-3.5 text-gray-600 bg-gray-100 rounded-xl font-semibold hover:bg-gray-200 transition-colors">Annuler</button>
              <button onClick={saveMarqueAndGenerate} disabled={savingMarque || !marqueFormData.adresseRue || !marqueFormData.codePostal || !marqueFormData.ville} className="flex-1 px-6 py-3.5 bg-glowup-rose text-white rounded-xl font-semibold hover:bg-glowup-rose/90 disabled:opacity-50 transition-colors flex items-center justify-center gap-2">
                {savingMarque ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />} Enregistrer
              </button>
            </div>
          </div>
        </div>
      )}

      {showPerduModal && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-8 shadow-2xl">
            <div className="w-16 h-16 bg-red-100 rounded-2xl flex items-center justify-center mx-auto mb-6">
              <XCircle className="w-8 h-8 text-red-600" />
            </div>
            <h3 className="text-xl font-bold text-glowup-licorice text-center mb-2">Marquer comme perdu</h3>
            <p className="text-sm text-gray-500 text-center mb-6">Indiquez la raison de cette perte.</p>
            <textarea value={raisonPerdu} onChange={(e) => setRaisonPerdu(e.target.value)} placeholder="Ex: Budget insuffisant, timing..." rows={3} className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-red-500/20 focus:border-red-400 text-sm resize-none mb-6" autoFocus />
            <div className="flex gap-4">
              <button onClick={() => setShowPerduModal(false)} className="flex-1 px-6 py-3.5 text-gray-600 bg-gray-100 rounded-xl font-semibold hover:bg-gray-200 transition-colors">Annuler</button>
              <button onClick={confirmPerdu} disabled={updating} className="flex-1 px-6 py-3.5 bg-red-500 text-white rounded-xl font-semibold hover:bg-red-600 disabled:opacity-50 transition-colors flex items-center justify-center gap-2">
                {updating ? <Loader2 className="w-4 h-4 animate-spin" /> : <XCircle className="w-4 h-4" />} Confirmer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Notes pour Devis/Facture */}
      {showNotesModal && pendingGenerateType && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-3xl max-w-2xl w-full p-8 shadow-2xl">
            <div className="flex items-center gap-4 mb-6">
              <div className={`w-14 h-14 rounded-2xl flex items-center justify-center ${
                pendingGenerateType === "DEVIS" ? "bg-blue-100" : "bg-emerald-100"
              }`}>
                <FileText className={`w-7 h-7 ${
                  pendingGenerateType === "DEVIS" ? "text-blue-600" : "text-emerald-600"
                }`} />
              </div>
              <div>
                <h3 className="text-xl font-bold text-glowup-licorice">
                  Générer {pendingGenerateType === "DEVIS" ? "un devis" : "une facture"}
                </h3>
                <p className="text-sm text-gray-500">
                  Ajoutez des notes ou conditions spécifiques (optionnel)
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-6">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Pays du client *
                </label>
                <select
                  value={paysDevis}
                  onChange={(e) => setPaysDevis(e.target.value)}
                  className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-glowup-rose/20 focus:border-glowup-rose text-sm"
                >
                  {LISTE_PAYS.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
                <p className="text-xs text-gray-400 mt-1">
                  Détermine le régime TVA (France 20%, UE, hors UE)
                </p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  N° TVA intracommunautaire (optionnel)
                </label>
                <input
                  type="text"
                  value={numeroTVADevis}
                  onChange={(e) => setNumeroTVADevis(e.target.value)}
                  placeholder="FR12345678901"
                  className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-glowup-rose/20 focus:border-glowup-rose text-sm"
                />
              </div>
            </div>

              <div className="mb-6">
              <label className="block text-sm font-medium text-gray-700 mb-3">
                Notes / Commentaires
              </label>
              <textarea
                value={notesDevis}
                onChange={(e) => setNotesDevis(e.target.value)}
                placeholder={`Exemples :\n- Paiement à 30 jours\n- Validation des contenus avant publication\n- Budget média non inclus\n- Délai de livraison : 2 semaines`}
                rows={5}
                className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-glowup-rose/20 focus:border-glowup-rose text-sm resize-none font-mono"
              />
              <p className="text-xs text-gray-400 mt-2">
                Ces notes apparaîtront dans la section "Commentaires" du document PDF
              </p>
            </div>

            {pendingGenerateType === "DEVIS" && (
              <label className="flex items-start gap-3 mb-6 cursor-pointer">
                <input
                  type="checkbox"
                  checked={inclureCgvDevis}
                  onChange={(e) => setInclureCgvDevis(e.target.checked)}
                  className="mt-1 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                />
                <span>
                  <span className="block text-sm font-medium text-gray-700">
                    Inclure les CGV au PDF
                  </span>
                  <span className="block text-xs text-gray-500 mt-0.5">
                    Décochez si le client demande un devis sans conditions générales de vente
                  </span>
                </span>
              </label>
            )}

            <div className="bg-blue-50 border border-blue-100 rounded-xl p-4 mb-6">
              <div className="flex gap-3">
                <div className="flex-shrink-0">
                  <AlertTriangle className="w-5 h-5 text-blue-600" />
                </div>
                <div>
                  <p className="text-sm font-medium text-blue-900 mb-1">
                    💡 Astuce
                  </p>
                  <p className="text-xs text-blue-700 leading-relaxed">
                    Vous pouvez laisser ce champ vide. Les conditions générales de paiement seront automatiquement ajoutées.
                  </p>
                </div>
              </div>

              {/* Délai de paiement (en jours) */}
              <div className="mb-6">
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Délai de paiement (en jours)
                </label>
                <div className="flex items-center gap-3">
                  <select
                    value={delaiPaiementJours}
                    onChange={(e) => setDelaiPaiementJours(Number(e.target.value) || 30)}
                    className="px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-glowup-rose/20 focus:border-glowup-rose text-sm"
                  >
                    {[15, 30, 45, 60].map((d) => (
                      <option key={d} value={d}>
                        {d} jours
                      </option>
                    ))}
                  </select>
                  <span className="text-xs text-gray-500">
                    Calculé en J+X à partir de la date du document
                  </span>
                </div>
              </div>

              {/* Langue du document */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Devise du document
                  </label>
                  <select
                    value={deviseDevis}
                    onChange={(e) => setDeviseDevis(e.target.value as DeviseCode)}
                    className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-glowup-rose/20 focus:border-glowup-rose text-sm bg-white"
                  >
                    {DEVISES.map((d) => (
                      <option key={d.code} value={d.code}>
                        {d.code} — {d.name}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-gray-500 mt-1">
                    Les montants et le PDF seront libellés dans cette devise.
                  </p>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Langue du document
                  </label>
                  <select
                    value={langueDevis}
                    onChange={(e) => setLangueDevis(e.target.value as "fr" | "en")}
                    className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-glowup-rose/20 focus:border-glowup-rose text-sm bg-white"
                  >
                    <option value="fr">Français</option>
                    <option value="en">Anglais (English)</option>
                  </select>
                  <p className="text-xs text-gray-500 mt-1">
                    Le PDF (libellés + CGV) sera généré dans cette langue.
                  </p>
                </div>
              </div>
            </div>

            <div className="flex gap-4">
              <button
                onClick={() => {
                  setShowNotesModal(false);
                  setPendingGenerateType(null);
                  setNotesDevis("");
                  setInclureCgvDevis(true);
                  setNumeroTVADevis("");
                  setDeviseDevis("EUR");
                }}
                className="flex-1 px-6 py-3.5 text-gray-600 bg-gray-100 rounded-xl font-semibold hover:bg-gray-200 transition-colors"
              >
                Annuler
              </button>
              <button
                onClick={() =>
                  generateDocument(
                    pendingGenerateType,
                    false,
                    notesDevis || undefined,
                    paysDevis,
                  numeroTVADevis,
                  delaiPaiementJours,
                  inclureCgvDevis,
                  langueDevis,
                  deviseDevis
                )
              }
                disabled={generatingDoc}
                className={`flex-1 px-6 py-3.5 text-white rounded-xl font-semibold transition-colors flex items-center justify-center gap-2 ${
                  pendingGenerateType === "DEVIS"
                    ? "bg-blue-600 hover:bg-blue-700"
                    : "bg-emerald-600 hover:bg-emerald-700"
                } disabled:opacity-50`}
              >
                {generatingDoc ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Génération...
                  </>
                ) : (
                  <>
                    <FileText className="w-4 h-4" />
                    Générer le {pendingGenerateType === "DEVIS" ? "devis" : "facture"}
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Édition Document */}
      {showEditDocModal && editingDoc && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-3xl max-w-4xl w-full p-8 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center gap-4 mb-6">
              <div className="w-14 h-14 bg-blue-100 rounded-2xl flex items-center justify-center">
                <Pencil className="w-7 h-7 text-blue-600" />
              </div>
              <div className="flex-1">
                <h3 className="text-xl font-bold text-glowup-licorice">
                  Modifier {editingDoc.type === "DEVIS" ? "le devis" : "la facture"}
                </h3>
                <p className="text-sm text-gray-500">
                  {editingDoc.reference}
                </p>
              </div>
            </div>

            {/* Tabs */}
            <div className="flex flex-wrap gap-2 mb-6 border-b border-gray-200">
              <button
                type="button"
                onClick={() => setEditModalTab("general")}
                className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${
                  editModalTab === "general"
                    ? "border-blue-600 text-blue-600"
                    : "border-transparent text-gray-500 hover:text-gray-700"
                }`}
              >
                📋 Général
              </button>
              <button
                type="button"
                onClick={() => setEditModalTab("coordonnees")}
                className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${
                  editModalTab === "coordonnees"
                    ? "border-blue-600 text-blue-600"
                    : "border-transparent text-gray-500 hover:text-gray-700"
                }`}
              >
                Coordonnées client
              </button>
              <button
                type="button"
                onClick={() => setEditModalTab("lignes")}
                className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${
                  editModalTab === "lignes"
                    ? "border-blue-600 text-blue-600"
                    : "border-transparent text-gray-500 hover:text-gray-700"
                }`}
              >
                📦 Prestations ({editFormData.lignes.length})
              </button>
              <button
                type="button"
                onClick={() => setEditModalTab("facturation")}
                className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${
                  editModalTab === "facturation"
                    ? "border-blue-600 text-blue-600"
                    : "border-transparent text-gray-500 hover:text-gray-700"
                }`}
              >
                💰 Facturation
              </button>
            </div>

            <div className="space-y-5 mb-6">
              {/* Tab: Général */}
              {editModalTab === "general" && (
                <>
                  {/* Titre */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Titre de la campagne *
                    </label>
                    <input
                      type="text"
                      value={editFormData.titre}
                      onChange={(e) => setEditFormData(prev => ({ ...prev, titre: e.target.value }))}
                      placeholder="Ex: Melissa x Nike - Janvier 2026"
                      className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm"
                    />
                  </div>

                  {/* Dates */}
                  <div className="grid md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        📅 Date d'émission
                      </label>
                      <input
                        type="date"
                        value={editFormData.dateEmission}
                        onChange={(e) => setEditFormData(prev => ({ ...prev, dateEmission: e.target.value }))}
                        className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        ⏰ Date d'échéance
                      </label>
                      <input
                        type="date"
                        value={editFormData.dateEcheance}
                        onChange={(e) => setEditFormData(prev => ({ ...prev, dateEcheance: e.target.value }))}
                        className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm"
                      />
                    </div>
                  </div>

                  {/* PO Client */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      🔖 Bon de commande client (PO)
                    </label>
                    <input
                      type="text"
                      value={editFormData.poClient}
                      onChange={(e) => setEditFormData(prev => ({ ...prev, poClient: e.target.value }))}
                      placeholder="Ex: PO-2026-001"
                      className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm"
                    />
                    <p className="text-xs text-gray-500 mt-1.5">
                      Référence du bon de commande fourni par le client (optionnel)
                    </p>
                  </div>

                  {/* Commentaires */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      📝 Notes / Commentaires
                    </label>
                    <textarea
                      value={editFormData.commentaires}
                      onChange={(e) => setEditFormData(prev => ({ ...prev, commentaires: e.target.value }))}
                      placeholder={`Exemples :\n- Paiement à 30 jours\n- Validation des contenus avant publication\n- Budget média non inclus`}
                      rows={4}
                      className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm resize-none font-mono"
                    />
                  </div>

                  {editingDoc.type === "DEVIS" && (
                    <label className="flex items-start gap-3 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editFormData.inclureCgv}
                        onChange={(e) =>
                          setEditFormData((prev) => ({ ...prev, inclureCgv: e.target.checked }))
                        }
                        className="mt-1 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                      />
                      <span>
                        <span className="block text-sm font-medium text-gray-700">
                          Inclure les CGV au PDF
                        </span>
                        <span className="block text-xs text-gray-500 mt-0.5">
                          Décochez pour générer le devis sans les pages de conditions générales
                        </span>
                      </span>
                    </label>
                  )}

                  <div className="grid md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        Devise du document
                      </label>
                      <select
                        value={editFormData.devise}
                        onChange={(e) =>
                          setEditFormData((prev) => ({
                            ...prev,
                            devise: e.target.value as DeviseCode,
                          }))
                        }
                        className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm bg-white"
                      >
                        {DEVISES.map((d) => (
                          <option key={d.code} value={d.code}>
                            {d.code} — {d.name}
                          </option>
                        ))}
                      </select>
                      <p className="text-xs text-gray-500 mt-1">
                        Les montants et le PDF seront libellés dans cette devise.
                      </p>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        Langue du document
                      </label>
                      <select
                        value={editFormData.langueDocument}
                        onChange={(e) =>
                          setEditFormData((prev) => ({
                            ...prev,
                            langueDocument: e.target.value as "fr" | "en",
                          }))
                        }
                        className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm bg-white"
                      >
                        <option value="fr">Français</option>
                        <option value="en">Anglais (English)</option>
                      </select>
                      <p className="text-xs text-gray-500 mt-1">
                        Le PDF (libellés + CGV) et les emails seront générés dans cette langue.
                      </p>
                    </div>
                  </div>
                </>
              )}

              {/* Tab: Coordonnées client */}
              {editModalTab === "coordonnees" && (
                <>
                  <div className="bg-blue-50 border border-blue-100 rounded-xl p-4">
                    <p className="text-sm text-blue-900 font-medium">Uniquement ce document</p>
                    <p className="text-xs text-blue-700 mt-1 leading-relaxed">
                      Ces coordonnées s&apos;appliquent à ce devis / cette facture seulement.
                      La fiche marque n&apos;est pas modifiée, les autres collaborations restent inchangées.
                    </p>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Raison sociale / nom sur le PDF
                    </label>
                    <input
                      type="text"
                      value={editFormData.clientNom}
                      onChange={(e) => setEditFormData((prev) => ({ ...prev, clientNom: e.target.value }))}
                      placeholder="Ex: L'ORÉAL SA"
                      className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      À l&apos;attention de
                    </label>
                    <input
                      type="text"
                      value={editFormData.clientAttention}
                      onChange={(e) => setEditFormData((prev) => ({ ...prev, clientAttention: e.target.value }))}
                      placeholder="Ex: À l'attention de WOO pour le compte de L'Oréal"
                      className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm"
                    />
                    <p className="text-xs text-gray-500 mt-1.5">
                      Ligne affichée sous le nom sur le PDF (optionnel)
                    </p>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Adresse
                    </label>
                    <textarea
                      value={editFormData.clientAdresse}
                      onChange={(e) => setEditFormData((prev) => ({ ...prev, clientAdresse: e.target.value }))}
                      placeholder="Rue et complément"
                      rows={2}
                      className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm resize-none"
                    />
                  </div>
                  <div className="grid md:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        Code postal
                      </label>
                      <input
                        type="text"
                        value={editFormData.clientCodePostal}
                        onChange={(e) => setEditFormData((prev) => ({ ...prev, clientCodePostal: e.target.value }))}
                        className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        Ville
                      </label>
                      <input
                        type="text"
                        value={editFormData.clientVille}
                        onChange={(e) => setEditFormData((prev) => ({ ...prev, clientVille: e.target.value }))}
                        className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        Pays
                      </label>
                      <input
                        type="text"
                        value={editFormData.clientPays}
                        onChange={(e) => setEditFormData((prev) => ({ ...prev, clientPays: e.target.value }))}
                        className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm"
                      />
                    </div>
                  </div>
                  <div className="grid md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        SIRET
                      </label>
                      <input
                        type="text"
                        value={editFormData.clientSiret}
                        onChange={(e) => setEditFormData((prev) => ({ ...prev, clientSiret: e.target.value }))}
                        className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        N° TVA
                      </label>
                      <input
                        type="text"
                        value={editFormData.clientTva}
                        onChange={(e) => setEditFormData((prev) => ({ ...prev, clientTva: e.target.value }))}
                        className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm"
                      />
                    </div>
                  </div>
                </>
              )}

              {/* Tab: Prestations */}
              {editModalTab === "lignes" && (
                <>
                  <div className="space-y-4">
                    {editFormData.lignes.map((ligne, index) => (
                      <div key={index} className="bg-gray-50 rounded-xl p-5 border border-gray-200">
                        <div className="flex items-start gap-4 mb-4">
                          <div className="w-10 h-10 bg-blue-100 rounded-xl flex items-center justify-center flex-shrink-0">
                            <span className="text-sm font-bold text-blue-600">#{index + 1}</span>
                          </div>
                          <div className="flex-1">
                            <label className="block text-xs font-medium text-gray-500 mb-2">
                              Description de la prestation *
                            </label>
                            <textarea
                              value={ligne.description}
                              onChange={(e) => {
                                const newLignes = [...editFormData.lignes];
                                newLignes[index].description = e.target.value;
                                setEditFormData(prev => ({ ...prev, lignes: newLignes }));
                              }}
                              placeholder="Ex: 1x Post Instagram - Story + Reel"
                              rows={3}
                              className="w-full px-3 py-2.5 rounded-lg border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm resize-none"
                            />
                          </div>
                        </div>
                        <div className="grid grid-cols-1 gap-3 pl-0 sm:grid-cols-3 sm:pl-14">
                          <div>
                            <label className="block text-xs font-medium text-gray-500 mb-1.5">
                              Quantité *
                            </label>
                            <input
                              type="number"
                              min="1"
                              value={ligne.quantite}
                              onChange={(e) => {
                                const newLignes = [...editFormData.lignes];
                                newLignes[index].quantite = parseInt(e.target.value) || 1;
                                setEditFormData(prev => ({ ...prev, lignes: newLignes }));
                              }}
                              className="w-full px-3 py-2 rounded-lg border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-gray-500 mb-1.5">
                              Prix unitaire ({editFormData.devise}) *
                            </label>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              value={ligne.prixUnitaire}
                              onChange={(e) => {
                                const newLignes = [...editFormData.lignes];
                                newLignes[index].prixUnitaire = parseFloat(e.target.value) || 0;
                                setEditFormData(prev => ({ ...prev, lignes: newLignes }));
                              }}
                              className="w-full px-3 py-2 rounded-lg border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-gray-500 mb-1.5">
                              Total HT
                            </label>
                            <div className="w-full px-3 py-2 rounded-lg bg-blue-50 border border-blue-200 text-sm font-bold text-blue-600">
                              {formatMontant(ligne.quantite * ligne.prixUnitaire, editFormData.devise)}
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                  
                  {/* Total */}
                  <div className="bg-gradient-to-br from-blue-600 to-blue-700 rounded-xl p-5 text-white">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium">Total HT</span>
                      <span className="text-2xl font-bold">
                        {formatMontant(editFormData.lignes.reduce((sum, l) => sum + (l.quantite * l.prixUnitaire), 0), editFormData.devise)}
                      </span>
                    </div>
                  </div>
                </>
              )}

              {/* Tab: Facturation */}
              {editModalTab === "facturation" && (
                <>
                  {/* Pays / zone du client */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      🌍 Pays / zone du client
                    </label>
                    <select
                      value={editFormData.clientZone || "FRANCE"}
                      onChange={(e) => {
                        const zone = e.target.value as "FRANCE" | "UE" | "HORS_EU";
                        setEditFormData((prev: any) => {
                          let nextTypeTVA = prev.typeTVA || "FRANCE";
                          if (zone === "FRANCE") {
                            nextTypeTVA = "FRANCE";
                          } else if (zone === "HORS_EU") {
                            nextTypeTVA = "HORS_EU";
                          } else {
                            // Zone UE : conserver le sous-type UE si déjà choisi, sinon par défaut EU_SANS_TVA
                            nextTypeTVA =
                              prev.typeTVA === "EU_INTRACOM" || prev.typeTVA === "EU_SANS_TVA"
                                ? prev.typeTVA
                                : "EU_SANS_TVA";
                          }
                          return {
                            ...prev,
                            clientZone: zone,
                            typeTVA: nextTypeTVA,
                          };
                        });
                      }}
                      className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm bg-white"
                    >
                      <option value="FRANCE">🇫🇷 France</option>
                      <option value="UE">🇪🇺 Union européenne</option>
                      <option value="HORS_EU">🌍 Hors Union européenne</option>
                    </select>
                    <p className="text-xs text-gray-500 mt-1.5">
                      Ce choix ajuste automatiquement le régime de TVA ci‑dessous et les mentions légales du devis / de la facture.
                    </p>
                  </div>

                  {/* Type de TVA */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      🌍 Régime de TVA *
                    </label>
                    <select
                      value={editFormData.typeTVA}
                      onChange={(e) => setEditFormData(prev => ({ ...prev, typeTVA: e.target.value }))}
                      className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm bg-white"
                    >
                      <option value="FRANCE">🇫🇷 France - TVA 20%</option>
                      <option value="EU_INTRACOM">🇪🇺 UE avec n° TVA - Autoliquidation (TVA 0%)</option>
                      <option value="EU_SANS_TVA">🇪🇺 UE sans n° TVA - TVA 20%</option>
                      <option value="HORS_EU">🌍 Hors UE - Exonération (TVA 0%)</option>
                    </select>
                    <p className="text-xs text-gray-500 mt-1.5">
                      {editFormData.typeTVA === "FRANCE" && "TVA française normale (20 %)"}
                      {editFormData.typeTVA === "EU_INTRACOM" && "Autoliquidation – article 44 directive 2006/112/CE (n° TVA client)"}
                      {editFormData.typeTVA === "EU_SANS_TVA" && "Client UE sans n° TVA – TVA française normale"}
                      {editFormData.typeTVA === "HORS_EU" && "TVA non applicable – article 259-1 du CGI"}
                    </p>
                  </div>

                  {/* Mode de paiement */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      💳 Mode de paiement
                    </label>
                    <select
                      value={editFormData.modePaiement}
                      onChange={(e) => setEditFormData(prev => ({ ...prev, modePaiement: e.target.value }))}
                      className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm bg-white"
                    >
                      <option value="Virement">Virement bancaire</option>
                      <option value="Chèque">Chèque</option>
                      <option value="Carte bancaire">Carte bancaire</option>
                      <option value="Prélèvement">Prélèvement automatique</option>
                      <option value="Espèces">Espèces</option>
                      <option value="Autre">Autre</option>
                    </select>
                  </div>

                  {/* Référence de paiement */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      🔢 Référence de paiement
                    </label>
                    <input
                      type="text"
                      value={editFormData.referencePaiement}
                      onChange={(e) => setEditFormData(prev => ({ ...prev, referencePaiement: e.target.value }))}
                      placeholder="Ex: REF-2026-001 ou numéro de transaction"
                      className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm"
                    />
                    <p className="text-xs text-gray-500 mt-1.5">
                      Référence unique du paiement (optionnel)
                    </p>
                  </div>
                </>
              )}

              {/* Info */}
              <div className={`border rounded-xl p-4 ${
                editingDoc?.statut === "ENVOYE" 
                  ? "bg-amber-50 border-amber-100" 
                  : "bg-blue-50 border-blue-100"
              }`}>
                <div className="flex gap-3">
                  <AlertTriangle className={`w-5 h-5 flex-shrink-0 ${
                    editingDoc?.statut === "ENVOYE" ? "text-amber-600" : "text-blue-600"
                  }`} />
                  <div>
                    <p className={`text-sm font-medium mb-1 ${
                      editingDoc?.statut === "ENVOYE" ? "text-amber-900" : "text-blue-900"
                    }`}>
                      {editingDoc?.statut === "ENVOYE" ? "⚠️ Document déjà envoyé" : "💡 Bon à savoir"}
                    </p>
                    <p className={`text-xs leading-relaxed ${
                      editingDoc?.statut === "ENVOYE" ? "text-amber-700" : "text-blue-700"
                    }`}>
                      {editingDoc?.statut === "ENVOYE" 
                        ? "Ce document a déjà été envoyé au client. Les modifications seront prises en compte dans une nouvelle version du PDF."
                        : "Vous pouvez modifier les descriptions, le titre et les commentaires. Les montants et quantités restent fixes pour la cohérence comptable."
                      }
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex gap-4">
              <button
                onClick={() => {
                  setShowEditDocModal(false);
                  setEditingDoc(null);
                }}
                className="flex-1 px-6 py-3.5 text-gray-600 bg-gray-100 rounded-xl font-semibold hover:bg-gray-200 transition-colors"
              >
                Annuler
              </button>
              <button
                onClick={saveDocumentEdits}
                disabled={savingDoc}
                className="flex-1 px-6 py-3.5 bg-blue-600 text-white rounded-xl font-semibold hover:bg-blue-700 disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
              >
                {savingDoc ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Enregistrement...
                  </>
                ) : (
                  <>
                    <Check className="w-4 h-4" />
                    Enregistrer et régénérer
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Envoi signature électronique DocuSeal */}
      {showSignatureModal && signatureDoc && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-8 shadow-2xl">
            <div className="flex items-center gap-4 mb-6">
              <div className="w-14 h-14 bg-blue-100 rounded-2xl flex items-center justify-center">
                <FileSignature className="w-7 h-7 text-blue-600" />
              </div>
              <div>
                <h3 className="text-xl font-bold text-glowup-licorice">Envoyer pour signature électronique</h3>
                <p className="text-sm text-gray-500">{signatureDoc.reference}</p>
              </div>
            </div>
            <p className="text-sm text-slate-600 mb-4">
              En 3 étapes : 1) Ici — Saisissez l’email client et l’email agence. 2) Builder — Placez les champs (signature, date, texte) sur le PDF. 3) Envoyer — DocuSeal envoie le document aux deux emails. Vous pouvez modifier l’email et le nom avant d’envoyer.
            </p>
            <div className="space-y-5 mb-6">
              <div className="space-y-3">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Signataire 1 (Client)</p>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">Email *</label>
                  <input
                    type="email"
                    value={signatureEmail}
                    onChange={(e) => setSignatureEmail(e.target.value)}
                    placeholder="contact@marque.com"
                    className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm bg-white"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">Nom</label>
                  <input
                    type="text"
                    value={signatureSignerName}
                    onChange={(e) => setSignatureSignerName(e.target.value)}
                    placeholder="Jean Dupont"
                    className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm bg-white"
                  />
                </div>
              </div>
              <div className="space-y-3 pt-3 border-t border-slate-100">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Signataire 2 (Agence)</p>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">Email *</label>
                  <input
                    type="email"
                    value={signatureAgenceEmail}
                    onChange={(e) => setSignatureAgenceEmail(e.target.value)}
                    placeholder="patron@agence.com"
                    className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm bg-white"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">Nom</label>
                  <input
                    type="text"
                    value={signatureAgenceName}
                    onChange={(e) => setSignatureAgenceName(e.target.value)}
                    placeholder="Sofian Zeddam"
                    className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 text-sm bg-white"
                  />
                </div>
              </div>
            </div>
            <div className="flex gap-4">
              <button
                type="button"
                onClick={() => { setShowSignatureModal(false); setSignatureDoc(null); }}
                className="flex-1 px-6 py-3.5 text-gray-600 bg-gray-100 rounded-xl font-semibold hover:bg-gray-200 transition-colors"
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={handleSendSignature}
                disabled={!signatureEmail.trim() || !signatureAgenceEmail.trim() || signatureSending}
                className="flex-1 px-6 py-3.5 bg-blue-600 text-white rounded-xl font-semibold hover:bg-blue-700 disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
              >
                {signatureSending ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileSignature className="w-4 h-4" />}
                {signatureSending ? "Ouverture..." : "Placer les champs et continuer"}
              </button>
            </div>
          </div>
        </div>
      )}

      {showPublieModal && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-8 shadow-2xl">
            <div className="w-16 h-16 bg-violet-100 rounded-2xl flex items-center justify-center mx-auto mb-6">
              <Eye className="w-8 h-8 text-violet-600" />
            </div>
            <h3 className="text-xl font-bold text-glowup-licorice text-center mb-2">Marquer comme publié</h3>
            <p className="text-sm text-gray-500 text-center mb-6">Le lien de publication est obligatoire avant facturation. S'il s'agit d'une story (pas de lien permanent), cochez « Story ».</p>
            <input
              type="url"
              value={lienPublication}
              onChange={(e) => setLienPublication(e.target.value)}
              placeholder="https://instagram.com/p/..."
              disabled={publieIsStory}
              className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-violet-500/20 focus:border-violet-400 text-sm mb-4 disabled:bg-gray-100 disabled:text-gray-400 disabled:cursor-not-allowed"
            />
            <label className="flex items-center gap-3 mb-6 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={publieIsStory}
                onChange={(e) => setPublieIsStory(e.target.checked)}
                className="w-4 h-4 rounded border-gray-300 text-violet-600 focus:ring-violet-500/20"
              />
              <span className="text-sm text-gray-700">Story (pas de lien de publication)</span>
            </label>
            <div className="flex gap-4">
              <button onClick={() => setShowPublieModal(false)} className="flex-1 px-6 py-3.5 text-gray-600 bg-gray-100 rounded-xl font-semibold hover:bg-gray-200 transition-colors">Annuler</button>
              <button onClick={confirmPublie} disabled={updating || (!publieIsStory && !lienPublication.trim())} className="flex-1 px-6 py-3.5 bg-violet-600 text-white rounded-xl font-semibold hover:bg-violet-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center justify-center gap-2">
                {updating ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />} Confirmer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal refus facture talent */}
      {showRefusFactureModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold text-slate-900">Refuser la facture</h3>
              <button
                type="button"
                onClick={() => setShowRefusFactureModal(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
                aria-label="Fermer"
              >
                <XCircle className="w-5 h-5" />
              </button>
            </div>
            <p className="text-sm text-slate-500 mb-4">
              La facture sera retirée, un commentaire sera ajouté sur la collab, et un mail sera envoyé au talent.
            </p>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">
              Commentaire <span className="text-red-500">*</span>
            </label>
            <textarea
              value={raisonRefusFacture}
              onChange={(e) => setRaisonRefusFacture(e.target.value)}
              rows={4}
              required
              placeholder="Ex. montant incorrect, mentions manquantes…"
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-red-500/20 focus:border-red-300"
            />
            <div className="mt-5 flex gap-3">
              <button
                type="button"
                onClick={() => setShowRefusFactureModal(false)}
                disabled={refusingFacture}
                className="flex-1 px-4 py-2.5 rounded-xl text-sm font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 disabled:opacity-50"
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={refuserFactureTalent}
                disabled={refusingFacture || !raisonRefusFacture.trim()}
                className="flex-1 px-4 py-2.5 rounded-xl text-sm font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {refusingFacture ? <Loader2 className="w-4 h-4 animate-spin" /> : <XCircle className="w-4 h-4" />}
                Refuser & envoyer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal prévisualisation facture talent */}
      {facturePreviewUrl && (
        <div className="fixed inset-0 z-50 flex flex-col bg-white">
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 bg-slate-50 shrink-0">
            <span className="text-sm font-medium text-slate-700">Aperçu de la facture talent</span>
            <div className="flex items-center gap-2">
              <a
                href={downloadHref(facturePreviewUrl, `facture-${collab?.reference || "talent"}.pdf`)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
              >
                <Download className="w-4 h-4" />
                Télécharger
              </a>
              <button
                type="button"
                onClick={() => setFacturePreviewUrl(null)}
                className="p-2 text-slate-500 hover:text-slate-700 hover:bg-slate-200 rounded-lg transition-colors"
                aria-label="Fermer"
              >
                <XCircle className="w-5 h-5" />
              </button>
            </div>
          </div>
          <div className="flex-1 min-h-0 w-full">
            <iframe
              src={facturePreviewUrl}
              title="Aperçu facture talent"
              className="w-full h-full border-0"
            />
          </div>
        </div>
      )}
    </div>
  );
}