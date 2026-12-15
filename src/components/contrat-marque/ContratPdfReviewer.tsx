'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { nanoid } from "nanoid";
import "react-pdf-highlighter/dist/style.css";
import {
  AreaHighlight,
  Highlight,
  PdfHighlighter,
  Popup,
  type IHighlight,
  type LTWH,
  type LTWHP,
  type Scaled,
  type ScaledPosition,
  type ViewportHighlight,
} from "react-pdf-highlighter";
import type { T_ViewportHighlight } from "react-pdf-highlighter/dist/components/PdfHighlighter";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { ContratMarqueVersionClient } from "@/lib/contratMarqueVersions";
import {
  hasStoredContratMarqueClientContact,
  type ContratMarqueClientContact,
} from "@/lib/contratMarqueClientContact";
import { canUploadContratMarque } from "@/lib/contratMarqueAccess";
import { commentairesForVersion } from "@/lib/serializeContratMarqueReview";
import { FixedPdfLoader } from "@/components/contrat-marque/FixedPdfLoader";
import ContratMarqueUploadModal from "@/components/contrat-marque/ContratMarqueUploadModal";
import ContratMarqueSignatureContactModal, {
  type SignatureContactSuggestion,
} from "@/components/contrat-marque/ContratMarqueSignatureContactModal";
import { PDFJS_DIST_WORKER_SRC } from "@/lib/pdfjsWorkerSrc";
import { ChevronDown, ChevronUp, Mail, MessageSquare, Package, Phone } from "lucide-react";
import {
  MentionTextarea,
  renderCommentWithMentions,
  type MentionableUser,
} from "@/components/MentionTextarea";

const COLORS = [
  { label: "Jaune", value: "#FFE28F" },
  { label: "Rouge", value: "#FFB3B3" },
  { label: "Vert", value: "#B3FFB3" },
  { label: "Bleu", value: "#B3D9FF" },
];

type AnnotationRow = {
  id: string;
  auteurId?: string;
  auteurNom: string;
  auteurRole: string;
  content: { text?: string; comment?: string };
  position: object;
  color: string;
  type: string;
  resolved: boolean;
  createdAt: string;
};

type CommentRow = {
  id: string;
  auteur: string;
  auteurRole: string;
  contenu: string;
  createdAt: string;
  versionId?: string | null;
};

type LivrableRow = {
  id: string;
  typeContenu: string;
  label: string;
  quantite: number;
  description: string | null;
  prixUnitaire: string;
};

type CollabShape = {
  id: string;
  reference: string;
  montantNet: unknown;
  accountManagerId: string | null;
  contratMarqueStatut?: string | null;
  contratMarquePdfUrl?: string | null;
  contratSubmissionId?: string | null;
  contratMarqueMode?: string | null;
  contratMarqueSigneAt?: string | Date | null;
  /** Renseigné quand le PDF officiellement signé a été déposé (upload « version finale signée »). */
  contratMarquePdfOfficielSigneDeposeAt?: string | Date | null;
  contratMarqueContactNom?: string | null;
  contratMarqueContactEmail?: string | null;
  contratMarqueContactTelephone?: string | null;
  contratMarqueDocusealTemplateId?: number | null;
  contratMarqueSubmissionId?: string | null;
  isPrivate?: boolean;
  accountManager?: { role?: string | null } | null;
  talent: {
    prenom: string;
    nom: string;
    managerId?: string | null;
    manager?: { prenom: string; nom: string } | null;
    delegations?: {
      tmRelaiId?: string;
      actif?: boolean;
      tmRelai?: { prenom: string; nom: string } | null;
    }[];
  };
  marque: { nom: string };
};

export interface ContratPdfReviewerProps {
  pdfUrl: string;
  collaborationId: string;
  collaboration: CollabShape;
  currentUser: { id: string; nom: string; role: string };
  canAnnotate: boolean;
  readOnly?: boolean;
  initialAnnotations: AnnotationRow[];
  initialCommentaires: CommentRow[];
  /** Livrables négociés sur la collaboration (référence pour la relecture). */
  livrables?: LivrableRow[];
  /** Vide si pas encore de versioning (rétrocompat). */
  versions?: ContratMarqueVersionClient[];
  /** Contact client (négo / CRM) pour échange direct juriste ↔ marque. */
  clientContact?: ContratMarqueClientContact | null;
  /** Suggestions CRM / négo pour choisir le destinataire DocuSeal. */
  contactSuggestions?: SignatureContactSuggestion[];
  showBackToCollab?: boolean;
  isJuristeContext?: boolean;
  onStatutChange?: () => void;
}

function formatDateTimeFr(iso: string): string {
  return new Date(iso).toLocaleString("fr-FR", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function positionPage(p: object): number {
  const pos = p as { pageNumber?: number; boundingRect?: { pageNumber?: number } };
  return pos?.pageNumber ?? pos?.boundingRect?.pageNumber ?? 1;
}

/** Assure rects non vide (JSON / vieux enregistrements) pour que le highlighter dessine les zones. */
function normalizeScaledPosition(raw: unknown): ScaledPosition {
  const p = raw as Record<string, unknown> | null;
  if (!p || typeof p !== "object") {
    return {
      pageNumber: 1,
      boundingRect: { x1: 0, y1: 0, x2: 0, y2: 0, width: 0, height: 0 },
      rects: [],
    };
  }
  const pageNumber =
    typeof p.pageNumber === "number"
      ? p.pageNumber
      : typeof (p.boundingRect as Record<string, unknown> | undefined)?.pageNumber === "number"
        ? ((p.boundingRect as Record<string, unknown>).pageNumber as number)
        : 1;
  const br = p.boundingRect as ScaledPosition["boundingRect"];
  let rects = Array.isArray(p.rects) ? ([...p.rects] as ScaledPosition["rects"]) : [];
  if (rects.length === 0 && br && typeof br === "object") {
    rects = [br];
  }
  return {
    pageNumber,
    boundingRect: br,
    rects,
    usePdfCoordinates: typeof p.usePdfCoordinates === "boolean" ? p.usePdfCoordinates : undefined,
  };
}

function annotationToHighlight(a: AnnotationRow): IHighlight & { color?: string } {
  return {
    id: a.id,
    content: { text: a.content?.text ?? "" },
    position: normalizeScaledPosition(a.position),
    comment: { text: a.content?.comment ?? "", emoji: "" },
    color: a.color ?? "#FFE28F",
  };
}

type Meta = {
  comment: string;
  auteurNom: string;
  auteurRole: string;
  auteurId?: string;
  resolved: boolean;
  color: string;
};

function SelectionTip({
  onCancel,
  onConfirm,
}: {
  onCancel: () => void;
  onConfirm: (color: string, comment: string) => void;
}) {
  const [color, setColor] = useState(COLORS[0].value);
  const [comment, setComment] = useState("");
  return (
    <div className="w-[260px] rounded-xl border border-gray-200 bg-white p-3 shadow-xl text-left">
      <p className="text-xs font-medium text-gray-700 mb-2">Nouvelle annotation</p>
      <div className="flex gap-1.5 mb-2">
        {COLORS.map((c) => (
          <button
            key={c.value}
            type="button"
            title={c.label}
            className={`h-7 w-7 rounded-full border-2 ${color === c.value ? "border-gray-900 scale-110" : "border-transparent"}`}
            style={{ backgroundColor: c.value }}
            onClick={() => setColor(c.value)}
          />
        ))}
      </div>
      <textarea
        className="w-full rounded-lg border border-gray-200 px-2 py-1.5 text-xs text-gray-800 min-h-[64px]"
        placeholder="Votre observation sur ce passage…"
        value={comment}
        onChange={(e) => setComment(e.target.value)}
      />
      <div className="mt-2 flex justify-end gap-2">
        <button type="button" className="text-xs text-gray-500 px-2 py-1" onClick={onCancel}>
          Annuler
        </button>
        <button
          type="button"
          className="text-xs font-medium rounded-lg bg-[#1A1110] text-white px-3 py-1.5 disabled:opacity-50"
          disabled={!comment.trim()}
          onClick={() => onConfirm(color, comment.trim())}
        >
          Sauvegarder
        </button>
      </div>
    </div>
  );
}

/**
 * Attend qu’au moins une page PDF soit rendue dans le viewer avant d’autoriser les highlights
 * (sinon getPageView peut être undefined → crash dans scaledPositionToViewport).
 * Ensuite, force le rendu des surlignages (hideTipAndSelection → renderHighlightLayers).
 */
function PdfLoadedHighlightScrollKick({
  pdfDocument,
  highlighterRef,
  pdfPagesReady,
  setPdfPagesReady,
  children,
}: {
  pdfDocument: PDFDocumentProxy;
  highlighterRef: RefObject<PdfHighlighter<IHighlight> | null>;
  pdfPagesReady: boolean;
  setPdfPagesReady: (ready: boolean) => void;
  children: ReactNode;
}) {
  useEffect(() => {
    setPdfPagesReady(false);
    let cancelled = false;
    const poll = () => {
      if (cancelled) return;
      if (document.querySelector(".PdfHighlighter .pdfViewer .page")) {
        setPdfPagesReady(true);
        return;
      }
      requestAnimationFrame(poll);
    };
    requestAnimationFrame(poll);
    return () => {
      cancelled = true;
    };
  }, [pdfDocument, setPdfPagesReady]);

  useEffect(() => {
    if (!pdfPagesReady) return;
    const kick = () => {
      highlighterRef.current?.hideTipAndSelection();
      // Force PDF.js à recalculer le scale / repeindre les pages visibles.
      // Sans ça, un conteneur mal borné laisse un grand blanc sous le 1er tableau.
      const viewer = (
        highlighterRef.current as unknown as {
          viewer?: { currentScaleValue?: string; update?: () => void };
        } | null
      )?.viewer;
      if (viewer) {
        try {
          viewer.currentScaleValue = "page-width";
          viewer.update?.();
        } catch {
          /* viewer pas encore prêt */
        }
      }
      const inner = document.querySelector(".PdfHighlighter .pdfViewer");
      const el = (inner?.parentElement ?? document.querySelector(".PdfHighlighter")) as HTMLElement | null;
      el?.dispatchEvent(new Event("scroll", { bubbles: true }));
    };
    const delays = [50, 200, 500, 1000, 2000];
    const timers = delays.map((ms) => setTimeout(kick, ms));
    return () => timers.forEach(clearTimeout);
  }, [pdfDocument, highlighterRef, pdfPagesReady]);
  return <>{children}</>;
}

export default function ContratPdfReviewer({
  pdfUrl,
  collaborationId,
  collaboration,
  currentUser,
  canAnnotate,
  readOnly = false,
  initialAnnotations,
  initialCommentaires,
  showBackToCollab,
  isJuristeContext,
  onStatutChange,
  versions: versionsProp,
  livrables: livrablesProp,
  clientContact = null,
  contactSuggestions = [],
}: ContratPdfReviewerProps) {
  const versions = versionsProp ?? [];
  const livrables = livrablesProp ?? [];
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [uploadModalFile, setUploadModalFile] = useState<File | null>(null);
  const [signatureContactModalOpen, setSignatureContactModalOpen] = useState(false);
  const [relancing, setRelancing] = useState(false);
  const [importingSignedPdf, setImportingSignedPdf] = useState(false);
  const [selectedVersion, setSelectedVersion] = useState<ContratMarqueVersionClient | null>(() =>
    versions.length > 0 ? versions[versions.length - 1]! : null
  );
  const [annotations, setAnnotations] = useState<AnnotationRow[]>(initialAnnotations);
  const [commentaires, setCommentaires] = useState<CommentRow[]>(initialCommentaires);
  const [commentText, setCommentText] = useState("");
  const [posting, setPosting] = useState(false);
  const [mentionableUsers, setMentionableUsers] = useState<MentionableUser[]>([]);
  const [busy, setBusy] = useState(false);
  const [infoOpen, setInfoOpen] = useState(true);
  const [livrablesOpen, setLivrablesOpen] = useState(true);
  const highlighterRef = useRef<PdfHighlighter<IHighlight> | null>(null);
  const scrollToHighlightRef = useRef<((h: IHighlight) => void) | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const [pdfPagesReady, setPdfPagesReady] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [signedDropActive, setSignedDropActive] = useState(false);
  /** Mise en évidence quand un fichier est glissé au-dessus du viewer PDF (les enfants canvas bloquent souvent le drop sans phase capture). */
  const [pdfViewerDropActive, setPdfViewerDropActive] = useState(false);

  useEffect(() => {
    console.log("ContratPdfReviewer monté côté client, pdfUrl:", pdfUrl);
  }, []);

  /** Sans versioning, les annotations viennent du parent ; avec des versions, le fetch par `versionId` fait foi. */
  useEffect(() => {
    if (versions.length === 0) {
      setAnnotations(initialAnnotations);
    }
  }, [initialAnnotations, versions.length]);

  useEffect(() => {
    if (versions.length === 0) {
      setSelectedVersion(null);
      return;
    }
    setSelectedVersion((prev) => {
      if (prev && versions.some((v) => v.id === prev.id)) return prev;
      return versions[versions.length - 1]!;
    });
  }, [versions]);

  useEffect(() => {
    if (!selectedVersion?.id) return;
    // Affichage immédiat depuis les versions déjà sérialisées (ex. V1 archivée).
    const embedded = versions.find((v) => v.id === selectedVersion.id)?.annotations;
    if (embedded) setAnnotations(embedded);

    let cancelled = false;
    (async () => {
      const res = await fetch(
        `/api/collaborations/${collaborationId}/contrat-marque/annotations?versionId=${encodeURIComponent(selectedVersion.id)}`
      );
      if (!res.ok || cancelled) return;
      const data = (await res.json()) as AnnotationRow[];
      if (!cancelled) setAnnotations(data);
    })();
    return () => {
      cancelled = true;
    };
  }, [collaborationId, selectedVersion?.id, versions]);

  useEffect(() => {
    setCommentaires(initialCommentaires);
  }, [initialCommentaires]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(
          `/api/users/mentionable?contratMarqueCollabId=${encodeURIComponent(collaborationId)}`
        );
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as MentionableUser[];
        if (!cancelled) setMentionableUsers(data);
      } catch {
        // silencieux : la mention reste optionnelle
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [collaborationId]);

  /**
   * Qui est en charge du talent : la TM relai pendant une délégation active,
   * sinon sa TM. C'est la personne à mentionner sur la relecture.
   */
  const responsableTalent = useMemo(() => {
    const relai = (collaboration.talent.delegations ?? []).find(
      (d) => d.actif !== false && d.tmRelai
    );
    if (relai?.tmRelai) {
      const origine = collaboration.talent.manager;
      return {
        nom: `${relai.tmRelai.prenom} ${relai.tmRelai.nom}`,
        detail: origine ? `relai de ${origine.prenom} ${origine.nom}` : "relai",
      };
    }
    const manager = collaboration.talent.manager;
    return manager ? { nom: `${manager.prenom} ${manager.nom}`, detail: "TM du talent" } : null;
  }, [collaboration.talent.delegations, collaboration.talent.manager]);

  const mentionUsersById = useMemo(() => {
    const m = new Map<string, { firstName: string; lastName: string }>();
    for (const u of mentionableUsers) {
      m.set(u.id, { firstName: u.firstName, lastName: u.lastName });
    }
    return m;
  }, [mentionableUsers]);

  const proxyUrl = useMemo(() => {
    const base = `/api/collaborations/${collaborationId}/contrat-marque/proxy-pdf`;
    if (selectedVersion?.id) return `${base}?versionId=${encodeURIComponent(selectedVersion.id)}`;
    return base;
  }, [collaborationId, selectedVersion?.id]);
  const hasDocusealSubmission = Boolean(
    collaboration.contratMarqueSubmissionId?.trim() || collaboration.contratSubmissionId?.trim()
  );
  /** Proxy app (clé API serveur) — ne jamais ouvrir la console DocuSeal (Not authorized sans compte). */
  const signedPdfProxyUrl = hasDocusealSubmission
    ? `/api/collaborations/${collaborationId}/contrat-marque/signed-pdf`
    : "";
  const hasBuilderTemplate = Boolean(collaboration.contratMarqueDocusealTemplateId);

  const latestVersionId = versions.length > 0 ? versions[versions.length - 1]?.id : null;
  const isArchivedVersion =
    Boolean(selectedVersion && latestVersionId && selectedVersion.id !== latestVersionId);
  const effectiveCanAnnotate = canAnnotate && !readOnly && !isArchivedVersion;
  /** Décisions juriste / admin uniquement sur la version courante (ou mode sans versioning). */
  const canActOnCurrentVersion = !isArchivedVersion;

  /** Discussion alignée sur la version affichée (legacy sans versionId → V1). */
  const displayedCommentaires = useMemo(
    () =>
      commentairesForVersion(
        commentaires.map((c) => ({ ...c, versionId: c.versionId ?? null })),
        selectedVersion,
        versions.length > 0
      ),
    [commentaires, selectedVersion, versions.length]
  );

  /** Aligné sur `canUploadContratMarque` côté API upload (TM assigné ou relai). */
  const canShowUploadButton = canUploadContratMarque(
    currentUser.id,
    currentUser.role,
    {
      isPrivate: collaboration.isPrivate ?? false,
      accountManagerId: collaboration.accountManagerId,
      accountManager: collaboration.accountManager ?? null,
      talent: collaboration.talent,
    }
  );
  /** Barre avec sélecteur de versions et/ou upload (upload visible aussi sans lignes `ContratMarqueVersion`). */
  const showViewerToolbar = versions.length > 0 || canShowUploadButton;

  /** PDF sans `ContratMarqueVersion` = V1 implicite ; prochain upload affiché comme V2. */
  const nextUploadNumero = useMemo(() => {
    if (versions.length > 0) return versions[versions.length - 1]!.numero + 1;
    return 2;
  }, [versions]);

  /** Toujours lier une nouvelle annotation à la version affichée (ou la dernière), pour le POST. */
  const versionIdForNewAnnotation = useMemo(
    () => selectedVersion?.id ?? (versions.length > 0 ? versions[versions.length - 1]!.id : undefined),
    [selectedVersion?.id, versions]
  );

  useEffect(() => {
    console.log("pdfUrl source (Cloudinary):", pdfUrl);
    console.log("PdfLoader document (proxyUrl):", typeof proxyUrl, proxyUrl);
    console.log("workerSrc:", PDFJS_DIST_WORKER_SRC);
  }, [pdfUrl, proxyUrl]);

  const metaById = useMemo(() => {
    const m: Record<string, Meta> = {};
    for (const a of annotations) {
      m[a.id] = {
        comment: a.content?.comment ?? "",
        auteurNom: a.auteurNom,
        auteurRole: a.auteurRole,
        auteurId: a.auteurId,
        resolved: a.resolved,
        color: a.color,
      };
    }
    return m;
  }, [annotations]);

  const highlights: IHighlight[] = useMemo(
    () => annotations.map((a) => annotationToHighlight(a) as IHighlight),
    [annotations]
  );

  useEffect(() => {
    console.log("highlights:", JSON.stringify(highlights, null, 2));
  }, [highlights]);

  useEffect(() => {
    const reset = () => setPdfViewerDropActive(false);
    window.addEventListener("dragend", reset);
    return () => window.removeEventListener("dragend", reset);
  }, []);

  const highlightTransform = useCallback(
    (
      highlight: T_ViewportHighlight<IHighlight>,
      index: number,
      setTip: (
        h: T_ViewportHighlight<IHighlight>,
        cb: (h: T_ViewportHighlight<IHighlight>) => ReactElement
      ) => void,
      hideTip: () => void,
      _viewportToScaled: (rect: LTWHP) => Scaled,
      _screenshot: (position: LTWH) => string,
      isScrolledTo: boolean
    ) => {
      console.log(
        "highlightTransform appelé pour:",
        highlight.id,
        "page:",
        highlight.position?.pageNumber,
        "index:",
        index
      );
      const meta = metaById[highlight.id];
      const isTextHighlight = !highlight.content?.image;

      const component = isTextHighlight ? (
        <Highlight
          key={highlight.id}
          position={highlight.position}
          comment={{
            text: meta?.comment ?? highlight.comment?.text ?? "",
            emoji: "",
          }}
          isScrolledTo={isScrolledTo}
        />
      ) : (
        <AreaHighlight
          key={highlight.id}
          highlight={highlight as unknown as ViewportHighlight}
          isScrolledTo={isScrolledTo}
          onChange={() => {}}
        />
      );

      return (
        <Popup
          key={`${highlight.id}-${index}`}
          popupContent={
            <div
              style={{
                background: "white",
                border: "1px solid #eee",
                borderRadius: "8px",
                padding: "8px 12px",
                fontSize: "13px",
                maxWidth: "200px",
              }}
            >
              {meta?.comment ?? highlight.comment?.text ?? ""}
            </div>
          }
          onMouseOver={(popupContent) => setTip(highlight, () => popupContent)}
          onMouseOut={hideTip}
        >
          {component}
        </Popup>
      );
    },
    [metaById]
  );

  const annotationsByPage = useMemo(() => {
    const map = new Map<number, AnnotationRow[]>();
    for (const a of annotations) {
      const p = positionPage(a.position as object);
      if (!map.has(p)) map.set(p, []);
      map.get(p)!.push(a);
    }
    const pages = [...map.keys()].sort((a, b) => a - b);
    return pages.map((page) => ({ page, items: map.get(page)! }));
  }, [annotations]);

  const resolvedCount = annotations.filter((a) => a.resolved).length;
  const statut = collaboration.contratMarqueStatut ?? "AUCUN";
  const isAdmin = currentUser.role === "ADMIN";
  const isJuriste = currentUser.role === "JURISTE";
  const isHeadOfInfluence = currentUser.role === "HEAD_OF_INFLUENCE";
  /** Même droits métier que l’API statut (juriste + admin + HoI). */
  const canUseReviewDecisions = isJuriste || isAdmin || isHeadOfInfluence;
  const showDecisionJuriste =
    canUseReviewDecisions &&
    (statut === "EN_ATTENTE_JURISTE" || statut === "A_MODIFIER") &&
    canActOnCurrentVersion;
  const canLaunchDocuseal = isAdmin || isHeadOfInfluence || isJuriste;
  const showDecisionAdminSign =
    canLaunchDocuseal && statut === "APPROUVE" && canActOnCurrentVersion;
  const showDecisionEnSignature =
    canLaunchDocuseal && statut === "EN_SIGNATURE" && canActOnCurrentVersion;
  const showDecisionSigne = statut === "SIGNE" && Boolean(collaboration.contratMarqueSigneAt) && canActOnCurrentVersion;
  const officielSigneManquant =
    statut === "SIGNE" && !collaboration.contratMarquePdfOfficielSigneDeposeAt;
  const showJuristeSignedDepositHint =
    isJuriste &&
    canActOnCurrentVersion &&
    (statut === "APPROUVE" || statut === "EN_SIGNATURE");
  const showJuristeDocusealAction =
    isJuriste &&
    canActOnCurrentVersion &&
    (statut === "APPROUVE" ||
      statut === "EN_SIGNATURE" ||
      (statut === "SIGNE" && collaboration.contratMarqueMode === "DOCUSEAL"));

  const scrollToAnnotation = useCallback((a: AnnotationRow) => {
    const scrollTo = scrollToHighlightRef.current;
    if (!scrollTo) return;
    scrollTo(annotationToHighlight(a));
  }, []);

  const handleResolve = async (id: string, resolved: boolean) => {
    setBusy(true);
    try {
      const res = await fetch(
        `/api/collaborations/${collaborationId}/contrat-marque/annotations/${id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ resolved }),
        }
      );
      if (!res.ok) {
        alert("Mise à jour impossible.");
        return;
      }
      const updated = (await res.json()) as AnnotationRow;
      setAnnotations((prev) => prev.map((x) => (x.id === id ? { ...x, ...updated } : x)));
      router.refresh();
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteAnnotation = async (id: string) => {
    if (!confirm("Supprimer cette annotation ?")) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/collaborations/${collaborationId}/contrat-marque/annotations/${id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        alert("Suppression impossible.");
        return;
      }
      setAnnotations((prev) => prev.filter((x) => x.id !== id));
      router.refresh();
    } finally {
      setBusy(false);
    }
  };

  const handleStatut = useCallback(
    async (nextStatut: string, mode?: string) => {
      if (nextStatut === "A_MODIFIER") {
        if (annotations.filter((a) => !a.resolved).length === 0) {
          alert("Ajoutez au moins une annotation avant de demander des modifications.");
          return;
        }
      }
      const currentVersion = versions.length > 0 ? versions[versions.length - 1]! : null;
      setBusy(true);
      try {
        const res = await fetch(`/api/collaborations/${collaborationId}/contrat-marque/statut`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            statut: nextStatut,
            mode,
            ...(currentVersion?.id ? { versionId: currentVersion.id } : {}),
          }),
        });
        if (!res.ok) {
          const j = await res.json().catch(() => ({}));
          alert((j as { error?: string }).error || "Erreur");
          return;
        }
        onStatutChange?.();
        window.location.reload();
      } finally {
        setBusy(false);
      }
    },
    [annotations, collaborationId, onStatutChange, versions]
  );

  const signatureContactSuggestions = useMemo((): SignatureContactSuggestion[] => {
    const out: SignatureContactSuggestion[] = [...contactSuggestions];
    const storedNom = collaboration.contratMarqueContactNom?.trim();
    const storedEmail = collaboration.contratMarqueContactEmail?.trim();
    if (storedEmail) {
      out.unshift({
        nom: storedNom || storedEmail,
        email: storedEmail,
        telephone: collaboration.contratMarqueContactTelephone ?? null,
        sourceLabel: "Contact collaboration",
      });
    }
    if (clientContact?.email?.trim()) {
      out.push({
        nom: clientContact.nom?.trim() || clientContact.email.trim(),
        email: clientContact.email.trim(),
        telephone: clientContact.telephone,
        sourceLabel:
          clientContact.source === "COLLAB"
            ? "Contact collaboration"
            : clientContact.source === "NEGOCIATION"
              ? "Négociation"
              : "Fiche marque",
      });
    }
    return out;
  }, [clientContact, collaboration, contactSuggestions]);

  const openSignatureBuilder = useCallback(() => {
    setSignatureContactModalOpen(true);
  }, []);

  const confirmSignatureContact = useCallback(
    async (contact: { nom: string; email: string; telephone: string }) => {
      setBusy(true);
      try {
        const res = await fetch(
          `/api/collaborations/${collaborationId}/contrat-marque/prepare-signature`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              forceNewTemplate: !hasBuilderTemplate,
              contact: {
                nom: contact.nom,
                email: contact.email,
                telephone: contact.telephone || null,
              },
            }),
          }
        );
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          builderPath?: string;
        };
        if (!res.ok) {
          alert(data.error || "Impossible de préparer la signature");
          return;
        }
        setSignatureContactModalOpen(false);
        const path =
          data.builderPath ||
          (isJuristeContext
            ? `/juriste/signature-builder/${collaborationId}`
            : `/collaborations/${collaborationId}/contrat-marque/builder`);
        window.location.href = path;
      } finally {
        setBusy(false);
      }
    },
    [collaborationId, hasBuilderTemplate, isJuristeContext]
  );

  const handleRelancerSignataire = useCallback(async () => {
    if (relancing) return;
    setRelancing(true);
    try {
      const res = await fetch(
        `/api/collaborations/${collaborationId}/contrat-marque/relancer`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        success?: boolean;
        relanceEmail?: string;
      };
      if (!res.ok || !data.success) {
        alert(data.error || "Impossible d’envoyer la relance");
        return;
      }
      alert(`Relance envoyée à ${data.relanceEmail}`);
    } finally {
      setRelancing(false);
    }
  }, [collaborationId, relancing]);

  const postComment = async () => {
    const contenu = commentText.trim();
    if (!contenu) return;
    setPosting(true);
    try {
      const res = await fetch(`/api/collaborations/${collaborationId}/contrat-marque/commentaire`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contenu }),
      });
      if (!res.ok) {
        alert("Envoi impossible.");
        return;
      }
      const c = (await res.json()) as CommentRow;
      setCommentaires((prev) => [
        ...prev,
        {
          ...c,
          versionId: c.versionId ?? selectedVersion?.id ?? null,
          createdAt:
            typeof c.createdAt === "string" ? c.createdAt : new Date(c.createdAt).toISOString(),
        },
      ]);
      setCommentText("");
      router.refresh();
    } finally {
      setPosting(false);
    }
  };

  const importSignedPdfFromDocuseal = useCallback(async () => {
    if (!hasDocusealSubmission) return;
    setImportingSignedPdf(true);
    try {
      const res = await fetch(`/api/collaborations/${collaborationId}/contrat-marque/signed-pdf`, {
        method: "POST",
      });
      const data = (await res.json().catch(() => ({}))) as { success?: boolean; error?: string };
      if (!res.ok) {
        alert(data.error || "Impossible de récupérer le PDF signé depuis DocuSeal");
        return;
      }
      window.location.reload();
    } catch (err) {
      console.error("Import PDF signé DocuSeal:", err);
      alert("Erreur lors de l’import du PDF signé");
    } finally {
      setImportingSignedPdf(false);
    }
  }, [collaborationId, hasDocusealSubmission]);

  const uploadPdfFile = useCallback(
    async (
      file: File,
      options?: {
        signedFinal?: boolean;
        contact?: { nom: string; email: string; telephone: string };
      }
    ) => {
      const isPdfMime = file.type === "application/pdf";
      const isPdfByName = file.name.toLowerCase().endsWith(".pdf");
      if (!isPdfMime && !isPdfByName) {
        alert("Le fichier doit être un PDF.");
        return;
      }
      setIsUploading(true);
      try {
        const formData = new FormData();
        formData.append("file", file);
        if (options?.signedFinal) {
          formData.append("signedFinal", "true");
        }
        if (options?.contact) {
          formData.append("contactNom", options.contact.nom);
          formData.append("contactEmail", options.contact.email);
          if (options.contact.telephone.trim()) {
            formData.append("contactTelephone", options.contact.telephone.trim());
          }
        }
        const res = await fetch(`/api/collaborations/${collaborationId}/contrat-marque/upload`, {
          method: "POST",
          body: formData,
        });
        const data = (await res.json()) as { success?: boolean; error?: string };
        if (!res.ok) {
          alert(data.error || "Erreur lors de l’upload");
          return;
        }
        if (data.success) {
          setUploadModalOpen(false);
          window.location.reload();
        }
      } catch (err) {
        console.error("Upload error:", err);
        alert("Erreur lors de l’upload");
      } finally {
        setIsUploading(false);
        if (uploadRef.current) uploadRef.current.value = "";
      }
    },
    [collaborationId]
  );

  const isSignedFinalUpload =
    statut === "SIGNE" || (Boolean(isJuriste) && statut === "APPROUVE");

  const beginVersionUpload = useCallback(
    (file?: File | null) => {
      if (isSignedFinalUpload) {
        if (file) void uploadPdfFile(file, { signedFinal: true });
        else uploadRef.current?.click();
        return;
      }
      if (hasStoredContratMarqueClientContact(collaboration)) {
        if (file) void uploadPdfFile(file);
        else uploadRef.current?.click();
        return;
      }
      setUploadModalFile(file ?? null);
      setUploadModalOpen(true);
    },
    [collaboration, isSignedFinalUpload, uploadPdfFile]
  );

  const handleUploadNewVersion = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.currentTarget.value = "";
      if (!file) return;
      if (isSignedFinalUpload) {
        void uploadPdfFile(file, { signedFinal: true });
        return;
      }
      void uploadPdfFile(file);
    },
    [isSignedFinalUpload, uploadPdfFile]
  );

  const handleExportPdf = async () => {
    setBusy(true);
    try {
      const res = await fetch(`/api/collaborations/${collaborationId}/contrat-marque/export-pdf`);
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        alert((j as { error?: string }).error || "Export impossible");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "contrat-avec-annotations.pdf";
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setBusy(false);
    }
  };

  const montant =
    typeof collaboration.montantNet === "object" && collaboration.montantNet !== null && "toString" in collaboration.montantNet
      ? String((collaboration.montantNet as { toString(): string }).toString())
      : String(collaboration.montantNet ?? "");

  if (!pdfUrl?.trim()) {
    return (
      <div className="flex h-full min-h-0 flex-col items-center justify-center overflow-hidden bg-[#fafafa] p-6 text-center text-sm text-gray-600">
        Aucun PDF uploadé sur cette collaboration.
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-[#fafafa]">
      <header className="flex shrink-0 flex-col gap-3 border-b border-gray-200 bg-white px-4 py-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          {showBackToCollab ? (
            <Link
              href={`/collaborations/${collaborationId}`}
              className="text-sm font-medium text-gray-600 hover:text-[#1A1110]"
            >
              ← Fiche collaboration
            </Link>
          ) : null}
          <h1 className="text-sm font-semibold text-[#1A1110] truncate">
            {collaboration.talent.prenom} {collaboration.talent.nom} × {collaboration.marque.nom}
          </h1>
          <span className="inline-flex items-center rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-medium text-gray-700">
            {statut}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {pdfUrl?.trim() ? (
            <button
              type="button"
              onClick={handleExportPdf}
              disabled={busy}
              className="text-xs font-medium text-gray-600 hover:text-[#1A1110] disabled:opacity-50"
            >
              Télécharger le PDF (version actuelle) ↓
            </button>
          ) : null}
        </div>
      </header>

      {officielSigneManquant ? (
        <div
          className="shrink-0 border-b border-amber-400/80 bg-amber-50 px-4 py-3"
          role="alert"
        >
          <p className="text-sm font-semibold text-amber-950">PDF officiel signé — manquant</p>
          <p className="mt-1.5 text-sm leading-relaxed text-amber-950/90">
            Le contrat est en statut <strong>signé</strong> dans le workflow, mais le{" "}
            <strong>PDF officiel</strong> n’a <strong>pas encore été déposé</strong>.
            {hasDocusealSubmission
              ? " Récupérez-le depuis DocuSeal en un clic, ou déposez un fichier manuellement."
              : " Déposez-le via la zone « glisser-déposer » ou le bouton d’upload sous les versions."}
          </p>
          {hasDocusealSubmission ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void importSignedPdfFromDocuseal()}
                disabled={busy || importingSignedPdf}
                className="inline-flex items-center rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-xs font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-50"
              >
                {importingSignedPdf ? "Import…" : "Récupérer & déposer depuis DocuSeal"}
              </button>
              {signedPdfProxyUrl ? (
                <a
                  href={signedPdfProxyUrl}
                  className="inline-flex items-center rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                >
                  Télécharger le PDF signé
                </a>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {showJuristeSignedDepositHint ? (
        <div className="shrink-0 border-b border-blue-200 bg-blue-50/90 px-4 py-3">
          <p className="text-sm font-semibold text-blue-950">Dépôt juriste du contrat signé</p>
          <p className="mt-1.5 text-sm leading-relaxed text-blue-950/90">
            Après signature client + agence, déposez ici le PDF signé côté juriste (zone glisser-déposer
            sous les versions, ou bouton d&apos;upload).
          </p>
          {showJuristeDocusealAction ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {statut === "APPROUVE" ? (
                <button
                  type="button"
                  onClick={() => void openSignatureBuilder()}
                  disabled={busy}
                  className="inline-flex items-center rounded-lg border border-blue-300 bg-white px-3 py-1.5 text-xs font-semibold text-blue-900 hover:bg-blue-100 disabled:opacity-50"
                >
                  {hasBuilderTemplate
                    ? "Continuer le placement des champs"
                    : "Placer les champs & envoyer en signature"}
                </button>
              ) : null}
              {signedPdfProxyUrl ? (
                <a
                  href={signedPdfProxyUrl}
                  className="inline-flex items-center rounded-lg border border-blue-300 bg-white px-3 py-1.5 text-xs font-semibold text-blue-900 hover:bg-blue-100"
                >
                  Télécharger le PDF signé
                </a>
              ) : null}
              {statut === "EN_SIGNATURE" ? (
                <button
                  type="button"
                  onClick={() => void handleRelancerSignataire()}
                  disabled={busy || relancing}
                  className="inline-flex items-center rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-50"
                >
                  {relancing ? "Relance…" : "Relancer le signataire en attente"}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => void handleStatut("SIGNE", "EXTERNE")}
                disabled={busy}
                className="inline-flex items-center rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50"
              >
                Marquer signé par les deux parties
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {statut === "SIGNE" && collaboration.contratMarquePdfOfficielSigneDeposeAt ? (
        <div className="shrink-0 border-b border-emerald-200 bg-emerald-50/90 px-4 py-2 text-xs text-emerald-900">
          <span className="font-semibold">PDF officiel signé déposé</span>
          {" — "}
          {new Date(collaboration.contratMarquePdfOfficielSigneDeposeAt as string | Date).toLocaleString("fr-FR", {
            day: "2-digit",
            month: "long",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          })}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col gap-0 lg:flex-row">
        <div className="relative flex min-h-0 min-w-0 flex-[1_1_62%] flex-col p-3 lg:h-full">
          {showViewerToolbar ? (
            <div className="mb-2 flex w-full min-w-0 shrink-0 flex-col gap-2">
            <div
              className="flex w-full min-w-0 flex-wrap items-center gap-1.5 px-1"
              style={{
                padding: "8px 12px",
                borderBottom: "0.5px solid var(--color-border-tertiary, #e8e4df)",
                background: "var(--color-background-secondary, #f3f4f6)",
                borderRadius: "8px",
              }}
            >
              {versions.length > 0 ? (
                <>
              <span
                style={{
                  fontSize: "12px",
                  color: "var(--color-text-secondary, #6b7280)",
                  marginRight: "4px",
                }}
              >
                Version :
              </span>
              {versions.map((v, i) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setSelectedVersion(v)}
                  style={{
                    padding: "3px 10px",
                    borderRadius: "20px",
                    fontSize: "12px",
                    fontWeight: 500,
                    border: "0.5px solid",
                    borderColor:
                      selectedVersion?.id === v.id ? "#1A1110" : "var(--color-border-tertiary, #e8e4df)",
                    background: selectedVersion?.id === v.id ? "#1A1110" : "white",
                    color: selectedVersion?.id === v.id ? "white" : "var(--color-text-secondary, #6b7280)",
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    gap: "4px",
                  }}
                >
                  V{v.numero}
                  {v.annotations.length > 0 ? (
                    <span
                      title={`${v.annotations.length} annotation(s)`}
                      style={{
                        fontSize: "9px",
                        fontWeight: 600,
                        background: selectedVersion?.id === v.id ? "rgba(255,255,255,0.2)" : "#F3F0EB",
                        color: selectedVersion?.id === v.id ? "white" : "#6b7280",
                        padding: "0 4px",
                        borderRadius: "4px",
                        minWidth: "14px",
                        textAlign: "center",
                      }}
                    >
                      {v.annotations.length}
                    </span>
                  ) : null}
                  {v.statut === "APPROUVE" ? (
                    <span
                      style={{
                        color: selectedVersion?.id === v.id ? "#C8F285" : "#3B6D11",
                      }}
                    >
                      ✓
                    </span>
                  ) : null}
                  {v.statut === "A_MODIFIER" ? (
                    <span
                      style={{
                        color: selectedVersion?.id === v.id ? "#FFB3B3" : "#E24B4A",
                      }}
                    >
                      !
                    </span>
                  ) : null}
                  {i === versions.length - 1 ? (
                    <span
                      style={{
                        fontSize: "9px",
                        background: "#C8F285",
                        color: "#1A1110",
                        padding: "0 4px",
                        borderRadius: "4px",
                      }}
                    >
                      actuelle
                    </span>
                  ) : null}
                </button>
              ))}
              {selectedVersion && isArchivedVersion ? (
                <span
                  style={{
                    marginLeft: "8px",
                    fontSize: "11px",
                    background: "var(--color-background-warning, #fef3c7)",
                    color: "var(--color-text-warning, #92400e)",
                    padding: "2px 8px",
                    borderRadius: "4px",
                }}
                >
                  Lecture seule — version archivée
                </span>
              ) : null}
                </>
              ) : null}
              {canShowUploadButton && (
                <>
                  <input
                    type="file"
                    accept=".pdf"
                    ref={uploadRef}
                    style={{ display: "none" }}
                    onChange={handleUploadNewVersion}
                  />
                  <button
                    type="button"
                    onClick={() => beginVersionUpload()}
                    disabled={isUploading}
                    style={{
                      marginLeft: "auto",
                      padding: "4px 12px",
                      borderRadius: "6px",
                      fontSize: "12px",
                      fontWeight: 500,
                      border: "0.5px solid var(--color-border-tertiary)",
                      background: "var(--color-background-primary)",
                      color: "var(--color-text-primary)",
                      cursor: isUploading ? "not-allowed" : "pointer",
                      display: "flex",
                      alignItems: "center",
                      gap: "6px",
                      opacity: isUploading ? 0.6 : 1,
                    }}
                  >
                    {isUploading ? (
                      <>⏳ Upload en cours...</>
                    ) : showJuristeSignedDepositHint ? (
                      <>↑ Déposer le PDF signé</>
                    ) : (
                      <>↑ Uploader V{nextUploadNumero}</>
                    )}
                  </button>
                </>
              )}
            </div>
            {canShowUploadButton ? (
              <div
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    beginVersionUpload();
                  }
                }}
                onDragEnter={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setSignedDropActive(true);
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setSignedDropActive(true);
                }}
                onDragLeave={(e) => {
                  e.preventDefault();
                  if (e.currentTarget === e.target) setSignedDropActive(false);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setSignedDropActive(false);
                  const f = e.dataTransfer.files?.[0];
                  if (f) beginVersionUpload(f);
                }}
                onClick={() => !isUploading && beginVersionUpload()}
                style={{
                  border: `2px dashed ${
                    signedDropActive
                      ? "#1A1110"
                      : officielSigneManquant
                        ? "#d97706"
                        : "var(--color-border-tertiary, #e8e4df)"
                  }`,
                  borderRadius: "10px",
                  padding: "14px 16px",
                  textAlign: "center",
                  fontSize: "12px",
                  fontWeight: 500,
                  lineHeight: 1.45,
                  background: signedDropActive
                    ? "rgba(26, 17, 16, 0.06)"
                    : officielSigneManquant
                      ? "rgba(217, 119, 6, 0.09)"
                      : "var(--color-background-primary, #fff)",
                  color: "var(--color-text-secondary, #4b5563)",
                  cursor: isUploading ? "not-allowed" : "pointer",
                  opacity: isUploading ? 0.65 : 1,
                  transition: "border-color 0.15s, background 0.15s",
                }}
              >
                {statut === "SIGNE" ? (
                  <>
                    <span style={{ color: "var(--color-text-primary, #1A1110)" }}>
                      Glissez-déposez ici le PDF définitif signé
                    </span>
                    <span style={{ display: "block", marginTop: "4px", fontSize: "11px", fontWeight: 400 }}>
                      (scan ou fichier signé électroniquement) — ou cliquez pour choisir un fichier
                    </span>
                  </>
                ) : isJuriste && statut === "APPROUVE" ? (
                  <>
                    <span style={{ color: "var(--color-text-primary, #1A1110)" }}>
                      Déposez ici le PDF signé (côté juriste)
                    </span>
                    <span style={{ display: "block", marginTop: "4px", fontSize: "11px", fontWeight: 400 }}>
                      le dépôt n&apos;envoie pas en statut signé automatiquement
                    </span>
                  </>
                ) : (
                  <>
                    <span style={{ color: "var(--color-text-primary, #1A1110)" }}>
                      Glissez-déposez un PDF pour une nouvelle version
                    </span>
                    <span style={{ display: "block", marginTop: "4px", fontSize: "11px", fontWeight: 400 }}>
                      ou cliquez pour parcourir — V{nextUploadNumero}
                    </span>
                  </>
                )}
              </div>
            ) : null}
            </div>
          ) : null}
          <div
            ref={containerRef}
            className="relative min-h-0 flex-1 overflow-hidden rounded-xl bg-gray-100"
            onDragEnterCapture={(e) => {
              if (!canShowUploadButton || isUploading) return;
              const types = e.dataTransfer?.types;
              if (!types || ![...types].includes("Files")) return;
              setPdfViewerDropActive(true);
            }}
            onDragOverCapture={(e) => {
              if (!canShowUploadButton || isUploading) return;
              const types = e.dataTransfer?.types;
              if (!types || ![...types].includes("Files")) return;
              e.preventDefault();
            }}
            onDropCapture={(e) => {
              if (!canShowUploadButton || isUploading) return;
              const f = e.dataTransfer.files?.[0];
              if (!f) return;
              e.preventDefault();
              e.stopPropagation();
              setPdfViewerDropActive(false);
              beginVersionUpload(f);
            }}
            style={{
              // Un seul scroll : celui de PdfHighlighter (absolu height 100%).
              // overflow:auto ici cassait le lazy-render PDF.js → grand blanc sous le 1er tableau.
              minHeight: 400,
              ...(pdfViewerDropActive
                ? {
                    outline: "2px dashed #1A1110",
                    outlineOffset: "2px",
                  }
                : {}),
            }}
          >
            <FixedPdfLoader
              key={proxyUrl}
              document={proxyUrl}
              workerSrc={PDFJS_DIST_WORKER_SRC}
              beforeLoad={() => (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    height: "100%",
                    minHeight: 400,
                  }}
                >
                  Chargement du PDF...
                </div>
              )}
              onError={(e) => console.error("PdfLoader error:", e)}
            >
              {(pdfDocument) => (
                <PdfLoadedHighlightScrollKick
                  pdfDocument={pdfDocument}
                  highlighterRef={highlighterRef}
                  pdfPagesReady={pdfPagesReady}
                  setPdfPagesReady={setPdfPagesReady}
                >
                  <div
                    className="PdfHighlighter"
                    style={{
                      position: "absolute",
                      inset: 0,
                    }}
                  >
                    <PdfHighlighter
                      ref={highlighterRef}
                      pdfDocument={pdfDocument}
                      highlights={pdfPagesReady ? highlights : []}
                      highlightTransform={highlightTransform}
                      scrollRef={(scrollTo) => {
                        scrollToHighlightRef.current = scrollTo;
                      }}
                      onScrollChange={() => {
                        highlighterRef.current?.hideTipAndSelection();
                      }}
                      pdfScaleValue="page-width"
                      onSelectionFinished={(scaledPosition, content, hideTipAndSelection, _transformSelection) => {
                        if (!effectiveCanAnnotate) {
                          hideTipAndSelection();
                          return null;
                        }
                        return (
                          <SelectionTip
                            onCancel={hideTipAndSelection}
                            onConfirm={async (color, comment) => {
                              const id = nanoid();
                              const res = await fetch(
                                `/api/collaborations/${collaborationId}/contrat-marque/annotations`,
                                {
                                  method: "POST",
                                  headers: { "Content-Type": "application/json" },
                                  body: JSON.stringify({
                                    id,
                                    content: {
                                      text: content.text ?? "",
                                      comment,
                                    },
                                    position: scaledPosition,
                                    color,
                                    type: "text",
                                    ...(versionIdForNewAnnotation
                                      ? { versionId: versionIdForNewAnnotation }
                                      : {}),
                                  }),
                                }
                              );
                              if (!res.ok) {
                                alert("Impossible d’enregistrer l’annotation.");
                                return;
                              }
                              const row = (await res.json()) as AnnotationRow;
                              setAnnotations((prev) => [...prev, row]);
                              hideTipAndSelection();
                              onStatutChange?.();
                              router.refresh();
                            }}
                          />
                        );
                      }}
                      enableAreaSelection={(e: MouseEvent) =>
                        !effectiveCanAnnotate ? false : e.altKey
                      }
                    />
                  </div>
                </PdfLoadedHighlightScrollKick>
              )}
            </FixedPdfLoader>
          </div>
          <p className="mt-2 shrink-0 text-center text-[11px] text-gray-500">
            Astuce : maintenez Alt pour sélectionner une zone rectangulaire.
          </p>
        </div>

        <aside className="flex min-h-0 w-full min-w-[min(100%,320px)] flex-[1_1_38%] flex-col border-t border-gray-200 bg-white lg:max-w-[min(100%,520px)] lg:border-t-0 lg:border-l">
          <div className="min-h-0 w-full flex-1 overflow-y-auto p-4 space-y-4 box-border">
            <section className="rounded-xl border border-gray-100 bg-gray-50/50">
              <button
                type="button"
                className="flex w-full items-center justify-between px-3 py-2 text-left text-sm font-medium text-[#1A1110]"
                onClick={() => setInfoOpen(!infoOpen)}
              >
                Infos collaboration
                {infoOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </button>
              {infoOpen ? (
                <div className="space-y-1 px-3 pb-3 text-xs text-gray-700">
                  <p>
                    <span className="text-gray-500">Talent :</span> {collaboration.talent.prenom}{" "}
                    {collaboration.talent.nom}
                  </p>
                  <p>
                    <span className="text-gray-500">Marque :</span> {collaboration.marque.nom}
                  </p>
                  {responsableTalent ? (
                    <p>
                      <span className="text-gray-500">En charge :</span> {responsableTalent.nom}{" "}
                      <span className="text-gray-500">({responsableTalent.detail})</span>
                    </p>
                  ) : null}
                  <p>
                    <span className="text-gray-500">Montant net :</span> {montant} €
                  </p>
                  <p>
                    <span className="text-gray-500">Réf. :</span> {collaboration.reference}
                  </p>
                </div>
              ) : null}
            </section>

            <section
              className={
                isJuristeContext
                  ? "rounded-xl border border-amber-200 bg-amber-50/70"
                  : "rounded-xl border border-gray-100 bg-gray-50/50"
              }
            >
              <div className="px-3 py-2 text-sm font-medium text-[#1A1110]">
                Contact client
                {clientContact ? (
                  <span className="ml-1.5 text-[11px] font-normal text-gray-500">
                    (
                    {clientContact.source === "COLLAB"
                      ? "confirmé à l’upload"
                      : clientContact.source === "NEGOCIATION"
                        ? "négociation"
                        : "fiche marque"}
                    )
                  </span>
                ) : null}
              </div>
              <div className="space-y-1.5 px-3 pb-3 text-xs text-gray-700">
                {clientContact ? (
                  <>
                    {clientContact.nom ? (
                      <p>
                        <span className="text-gray-500">Nom :</span> {clientContact.nom}
                        {clientContact.poste ? (
                          <span className="text-gray-500"> — {clientContact.poste}</span>
                        ) : null}
                      </p>
                    ) : null}
                    {clientContact.email ? (
                      <p className="flex items-center gap-1.5">
                        <Mail className="h-3.5 w-3.5 shrink-0 text-gray-400" />
                        <a
                          href={`mailto:${clientContact.email}`}
                          className="font-medium text-[#1A1110] underline-offset-2 hover:underline"
                        >
                          {clientContact.email}
                        </a>
                      </p>
                    ) : (
                      <p className="text-gray-500">Email non renseigné</p>
                    )}
                    {clientContact.telephone ? (
                      <p className="flex items-center gap-1.5">
                        <Phone className="h-3.5 w-3.5 shrink-0 text-gray-400" />
                        <a
                          href={`tel:${clientContact.telephone.replace(/\s+/g, "")}`}
                          className="font-medium text-[#1A1110] underline-offset-2 hover:underline"
                        >
                          {clientContact.telephone}
                        </a>
                      </p>
                    ) : null}
                  </>
                ) : (
                  <p className="text-gray-500">
                    Aucun contact client renseigné sur la négociation ni la fiche marque.
                  </p>
                )}
              </div>
            </section>

            <section className="rounded-xl border border-gray-100 bg-gray-50/50">
              <button
                type="button"
                className="flex w-full items-center justify-between px-3 py-2 text-left text-sm font-medium text-[#1A1110]"
                onClick={() => setLivrablesOpen(!livrablesOpen)}
              >
                <span className="flex items-center gap-1.5">
                  <Package className="h-4 w-4" />
                  Livrables négociés
                  <span className="text-[11px] font-normal text-gray-500">
                    ({livrables.length})
                  </span>
                </span>
                {livrablesOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </button>
              {livrablesOpen ? (
                <div className="px-3 pb-3 text-xs text-gray-700">
                  {livrables.length === 0 ? (
                    <p className="text-gray-500">Aucun livrable enregistré sur cette collaboration.</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {livrables.map((l) => (
                        <li
                          key={l.id}
                          className="flex items-start gap-2 rounded-lg border border-gray-100 bg-white px-2.5 py-1.5"
                        >
                          <span className="mt-0.5 inline-flex h-5 min-w-[28px] items-center justify-center rounded-md bg-[#1A1110] px-1.5 text-[11px] font-semibold text-white">
                            {l.quantite}×
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="font-medium text-[#1A1110]">{l.label}</p>
                            {l.description?.trim() ? (
                              <p className="mt-0.5 text-[11px] text-gray-600 whitespace-pre-wrap">
                                {l.description.trim()}
                              </p>
                            ) : null}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="mt-2 text-[10px] italic text-gray-500">
                    Référence négociée : à comparer avec ce qui figure dans le contrat.
                  </p>
                </div>
              ) : null}
            </section>

            <section>
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[#1A1110]">Annotations</h2>
                <span className="text-[11px] text-gray-500">
                  {annotations.length} annotation(s) · {resolvedCount} résolue(s)
                </span>
              </div>
              <div className="space-y-3 max-h-[32vh] overflow-y-auto pr-1">
                {annotationsByPage.length === 0 ? (
                  <p className="text-xs text-gray-500">Aucune annotation.</p>
                ) : (
                  annotationsByPage.map(({ page, items }) => (
                    <div key={page}>
                      <p className="text-[11px] font-semibold text-gray-500 mb-1">Page {page}</p>
                      <div className="space-y-2">
                        {items.map((a) => {
                          const excerpt = (a.content?.text ?? "").slice(0, 120);
                          const excerptTruncated = (a.content?.text ?? "").length > 120;
                          const juristeComment = (a.content?.comment ?? "").trim();
                          return (
                            <div
                              key={a.id}
                              style={{
                                background: "var(--color-background-primary, #ffffff)",
                                border: "0.5px solid var(--color-border-tertiary, #e8e4df)",
                                borderRadius: "8px",
                                padding: "12px",
                                display: "flex",
                                flexDirection: "column",
                                gap: "8px",
                              }}
                            >
                              <div
                                style={{
                                  borderLeft: `3px solid ${a.color ?? "#FFE28F"}`,
                                  paddingLeft: "8px",
                                  fontSize: "12px",
                                  color: "var(--color-text-secondary, #6b7280)",
                                  fontStyle: "italic",
                                  lineHeight: 1.5,
                                }}
                              >
                                « {excerpt}
                                {excerptTruncated ? "..." : ""} »
                              </div>
                              {juristeComment ? (
                                <div
                                  style={{
                                    fontSize: "13px",
                                    color: "var(--color-text-primary, #1A1110)",
                                    lineHeight: 1.5,
                                    fontWeight: 500,
                                    whiteSpace: "pre-wrap",
                                  }}
                                >
                                  {juristeComment}
                                </div>
                              ) : null}
                              <div
                                style={{
                                  fontSize: "11px",
                                  color: "var(--color-text-secondary, #6b7280)",
                                  display: "flex",
                                  alignItems: "center",
                                  gap: "6px",
                                  flexWrap: "wrap",
                                }}
                              >
                                <span
                                  style={{
                                    background: "var(--color-background-secondary, #f3f4f6)",
                                    padding: "1px 6px",
                                    borderRadius: "4px",
                                    fontWeight: 500,
                                  }}
                                >
                                  {a.auteurRole}
                                </span>
                                {a.auteurNom} ·{" "}
                                {new Date(a.createdAt).toLocaleString("fr-FR", {
                                  day: "2-digit",
                                  month: "short",
                                  hour: "2-digit",
                                  minute: "2-digit",
                                })}
                              </div>
                              <div style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
                                <button
                                  type="button"
                                  onClick={() => scrollToAnnotation(a)}
                                  style={{
                                    fontSize: "12px",
                                    color: "var(--color-text-info, #2563eb)",
                                    background: "none",
                                    border: "none",
                                    cursor: "pointer",
                                    padding: 0,
                                  }}
                                >
                                  Voir dans le doc
                                </button>
                                {!a.resolved && effectiveCanAnnotate ? (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => handleResolve(a.id, true)}
                                    style={{
                                      fontSize: "12px",
                                      color: "#3B6D11",
                                      background: "none",
                                      border: "none",
                                      cursor: busy ? "not-allowed" : "pointer",
                                      padding: 0,
                                    }}
                                  >
                                    Résoudre ✓
                                  </button>
                                ) : null}
                                {a.resolved ? (
                                  <span style={{ fontSize: "12px", color: "#3B6D11" }}>Résolu ✓</span>
                                ) : null}
                                {effectiveCanAnnotate &&
                                (isAdmin ||
                                  (["JURISTE", "HEAD_OF_INFLUENCE"].includes(currentUser.role) &&
                                    a.auteurId === currentUser.id)) ? (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => handleDeleteAnnotation(a.id)}
                                    style={{
                                      fontSize: "12px",
                                      color: "var(--color-text-danger, #dc2626)",
                                      background: "none",
                                      border: "none",
                                      cursor: busy ? "not-allowed" : "pointer",
                                      padding: 0,
                                    }}
                                  >
                                    Supprimer
                                  </button>
                                ) : null}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>

            <section>
              <h2 className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-[#1A1110]">
                <MessageSquare className="h-4 w-4" />
                Discussion
                {selectedVersion && versions.length > 1 ? (
                  <span className="text-[11px] font-normal text-gray-500">
                    · V{selectedVersion.numero}
                  </span>
                ) : null}
              </h2>
              <div className="max-h-40 space-y-2 overflow-y-auto mb-2">
                {displayedCommentaires.length === 0 ? (
                  <p className="text-xs text-gray-500">Aucun message.</p>
                ) : (
                  displayedCommentaires.map((c) => (
                    <div key={c.id} className="rounded-lg bg-gray-50 border border-gray-100 p-2 text-xs">
                      <p className="text-[10px] text-gray-500">
                        {c.auteurRole} · {c.auteur} · {formatDateTimeFr(c.createdAt)}
                      </p>
                      <p className="mt-1 text-gray-800 whitespace-pre-wrap">
                        {renderCommentWithMentions(c.contenu, mentionUsersById, currentUser.id, {
                          accentColor: "#C08B8B",
                        })}
                      </p>
                    </div>
                  ))
                )}
              </div>
              {!isArchivedVersion ? (
                <>
                  <MentionTextarea
                    value={commentText}
                    onChange={setCommentText}
                    mentionableUsers={mentionableUsers}
                    rows={3}
                    disabled={posting}
                    className="text-xs !min-h-[64px]"
                    placeholder={
                      readOnly
                        ? "Laissez un message à l'équipe — tapez @ pour mentionner (ex. le juriste)…"
                        : "Message au fil général — tapez @ pour mentionner quelqu'un…"
                    }
                  />
                  <p className="mt-1 text-[10px] text-gray-400">
                    Astuce : tapez @ pour mentionner une personne, elle recevra une notification.
                  </p>
                  <button
                    type="button"
                    onClick={postComment}
                    disabled={posting || !commentText.trim()}
                    className="mt-2 rounded-lg bg-[#1A1110] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                  >
                    {posting ? "Envoi…" : "Envoyer"}
                  </button>
                </>
              ) : null}
            </section>
          </div>

          {(showDecisionJuriste ||
            showDecisionAdminSign ||
            showDecisionEnSignature ||
            showDecisionSigne) && (
            <div className="shrink-0 w-full box-border border-t border-gray-200 bg-[#fafafa] px-4 py-4">
              {showDecisionJuriste ? (
                <div className="flex flex-col gap-2">
                  <div
                    style={{
                      fontSize: "12px",
                      fontWeight: 500,
                      color: "var(--color-text-primary, #1A1110)",
                      marginBottom: "4px",
                    }}
                  >
                    Décision
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleStatut("APPROUVE")}
                    style={{
                      padding: "10px",
                      borderRadius: "8px",
                      border: "none",
                      background: "#1A1110",
                      color: "white",
                      fontSize: "13px",
                      fontWeight: 500,
                      cursor: busy ? "not-allowed" : "pointer",
                      width: "100%",
                      opacity: busy ? 0.6 : 1,
                    }}
                  >
                    ✓ Approuver — prêt pour signature
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleStatut("A_MODIFIER")}
                    style={{
                      padding: "10px",
                      borderRadius: "8px",
                      border: "0.5px solid var(--color-border-tertiary, #e8e4df)",
                      background: "var(--color-background-primary, #fff)",
                      color: "var(--color-text-primary, #1A1110)",
                      fontSize: "13px",
                      fontWeight: 500,
                      cursor: busy ? "not-allowed" : "pointer",
                      width: "100%",
                      opacity: busy ? 0.6 : 1,
                    }}
                  >
                    ⚠ Demander des modifications
                  </button>
                </div>
              ) : null}

              {showDecisionAdminSign ? (
                <div className="flex flex-col gap-2">
                  <div
                    style={{
                      fontSize: "12px",
                      fontWeight: 500,
                      color: "var(--color-text-primary, #1A1110)",
                      marginBottom: "4px",
                    }}
                  >
                    Signature requise
                  </div>
                  <div
                    style={{
                      padding: "8px 12px",
                      background: "var(--color-background-success, #ecfdf5)",
                      borderRadius: "8px",
                      fontSize: "12px",
                      color: "var(--color-text-success, #047857)",
                      marginBottom: "4px",
                    }}
                  >
                    ✓ Approuvé — placez les champs puis envoyez (comme /signatures)
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void openSignatureBuilder()}
                    style={{
                      padding: "10px",
                      borderRadius: "8px",
                      border: "none",
                      background: "#1A1110",
                      color: "white",
                      fontSize: "13px",
                      fontWeight: 500,
                      cursor: busy ? "not-allowed" : "pointer",
                      width: "100%",
                      opacity: busy ? 0.6 : 1,
                    }}
                  >
                    {hasBuilderTemplate
                      ? "Continuer le placement des champs →"
                      : "Placer les champs & envoyer en signature →"}
                  </button>
                  {(isAdmin || isHeadOfInfluence || isJuriste) ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleStatut("SIGNE", "EXTERNE")}
                      style={{
                        padding: "10px",
                        borderRadius: "8px",
                        border: "0.5px solid var(--color-border-tertiary, #e8e4df)",
                        background: "var(--color-background-primary, #fff)",
                        color: "var(--color-text-primary, #1A1110)",
                        fontSize: "13px",
                        fontWeight: 500,
                        cursor: busy ? "not-allowed" : "pointer",
                        width: "100%",
                        opacity: busy ? 0.6 : 1,
                      }}
                    >
                      Marquer comme signé (externe) ✓
                    </button>
                  ) : null}
                </div>
              ) : null}

              {showDecisionEnSignature ? (
                <div className="flex flex-col gap-2">
                  <div
                    style={{
                      padding: "10px 12px",
                      background: "rgba(217, 119, 6, 0.1)",
                      borderRadius: "8px",
                      fontSize: "13px",
                      fontWeight: 500,
                      color: "#92400e",
                      textAlign: "center",
                    }}
                  >
                    Envoyé en signature — en attente des parties
                  </div>
                  <button
                    type="button"
                    disabled={busy || relancing}
                    onClick={() => void handleRelancerSignataire()}
                    style={{
                      padding: "10px",
                      borderRadius: "8px",
                      border: "none",
                      background: "#1A1110",
                      color: "white",
                      fontSize: "13px",
                      fontWeight: 500,
                      cursor: busy || relancing ? "not-allowed" : "pointer",
                      width: "100%",
                      opacity: busy || relancing ? 0.6 : 1,
                    }}
                  >
                    {relancing ? "Envoi de la relance…" : "Relancer le signataire en attente"}
                  </button>
                  {signedPdfProxyUrl ? (
                    <a
                      href={signedPdfProxyUrl}
                      style={{
                        display: "block",
                        padding: "10px",
                        borderRadius: "8px",
                        border: "0.5px solid var(--color-border-tertiary, #e8e4df)",
                        background: "var(--color-background-primary, #fff)",
                        color: "var(--color-text-primary, #1A1110)",
                        fontSize: "13px",
                        fontWeight: 500,
                        textAlign: "center",
                        textDecoration: "none",
                      }}
                    >
                      Télécharger le PDF signé
                    </a>
                  ) : null}
                </div>
              ) : null}

              {showDecisionSigne ? (
                <div
                  style={{
                    padding: "10px 12px",
                    background: "var(--color-background-success, #ecfdf5)",
                    borderRadius: "8px",
                    fontSize: "13px",
                    fontWeight: 500,
                    color: "var(--color-text-success, #047857)",
                    textAlign: "center",
                  }}
                >
                  ✓ Contrat signé le{" "}
                  {new Date(collaboration.contratMarqueSigneAt as string | Date).toLocaleDateString("fr-FR", {
                    day: "2-digit",
                    month: "long",
                    year: "numeric",
                  })}
                </div>
              ) : null}
            </div>
          )}

          <div className="shrink-0 border-t border-gray-200 bg-gray-50/80 p-4">
            {isJuristeContext ? (
              <p className="text-[11px] text-gray-500 text-center">
                Espace juriste — relecture et validation du contrat marque.
              </p>
            ) : null}
          </div>
        </aside>
      </div>

      <ContratMarqueUploadModal
        open={uploadModalOpen}
        uploading={isUploading}
        initialContact={clientContact}
        initialFile={uploadModalFile}
        onClose={() => {
          if (isUploading) return;
          setUploadModalOpen(false);
          setUploadModalFile(null);
        }}
        onConfirm={({ file, contact }) =>
          uploadPdfFile(file, {
            contact: {
              nom: contact.nom,
              email: contact.email,
              telephone: contact.telephone,
            },
          })
        }
      />

      <ContratMarqueSignatureContactModal
        open={signatureContactModalOpen}
        busy={busy}
        initialContact={clientContact}
        suggestions={signatureContactSuggestions}
        onClose={() => {
          if (busy) return;
          setSignatureContactModalOpen(false);
        }}
        onConfirm={confirmSignatureContact}
      />
    </div>
  );
}
