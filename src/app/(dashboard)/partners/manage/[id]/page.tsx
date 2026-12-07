"use client";

import { useState, useEffect } from "react";
import { useParams, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import Link from "next/link";
import {
  ArrowLeft,
  Pencil,
  Copy,
  Eye,
  Loader2,
  Building2,
  Users,
  Mail,
  MousePointerClick,
  Reply,
  Crown,
  FileSpreadsheet,
  Send,
  Link2,
  Plus,
  X,
  Search,
  ExternalLink,
} from "lucide-react";

interface LinkedMarque {
  linkId: string;
  source: string;
  createdAt: string;
  id: string;
  nom: string;
  slug: string | null;
  secteur: string | null;
  ville: string | null;
  siteWeb: string | null;
}

interface AgencyContact {
  id: string;
  prenom: string;
  nom: string | null;
  email: string | null;
  poste: string | null;
  language: string;
  linkedinUrl: string | null;
  principal: boolean;
  excluded: boolean;
  createdAt: string;
  inProspection: boolean;
  status: "TO_CONTACT" | "WAITING" | "TO_RECONTACT" | "STOPPED" | null;
  bouncedAt: string | null;
  cycleCount: number;
  lastSentAt: string | null;
  lastRepliedAt: string | null;
  nextRecontactAt: string | null;
  openCount: number;
  clickCount: number;
  replied: boolean;
  relanceSent: boolean;
}

const STATUS_LABELS: Record<string, { label: string; className: string }> = {
  TO_CONTACT: { label: "À contacter", className: "bg-gray-100 text-gray-700" },
  WAITING: { label: "En attente", className: "bg-blue-100 text-blue-700" },
  TO_RECONTACT: { label: "À recontacter", className: "bg-amber-100 text-amber-700" },
  STOPPED: { label: "Stoppé", className: "bg-red-100 text-red-700" },
};

interface PartnerStats {
  period: string;
  totalViews: number;
  uniqueVisitors: number;
  talentClicks: number;
  ctaClicks: number;
  lastVisit: string | null;
  avgDurationSeconds: number | null;
}

interface TopTalent {
  talentId: string | null;
  talentName: string | null;
  clicks: number;
}

export default function PartnerDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { data: session } = useSession();
  const role = session?.user?.role || "";
  const canAgencyOutreach = ["ADMIN", "HEAD_OF_SALES"].includes(role);
  const canLinkMarques = [
    "ADMIN",
    "HEAD_OF",
    "HEAD_OF_INFLUENCE",
    "HEAD_OF_SALES",
    "BUSINESS_DEVELOPER",
    "CASTING_MANAGER",
  ].includes(role);
  const [loading, setLoading] = useState(true);
  const [partner, setPartner] = useState<any>(null);
  const [stats, setStats] = useState<PartnerStats | null>(null);
  const [topTalents, setTopTalents] = useState<TopTalent[]>([]);
  const [recentActivity, setRecentActivity] = useState<any[]>([]);
  const [period, setPeriod] = useState("7d");
  const [editingContact, setEditingContact] = useState<AgencyContact | null>(null);
  const [editForm, setEditForm] = useState({
    prenom: "",
    nom: "",
    email: "",
    poste: "",
    language: "fr",
  });
  const [savingContact, setSavingContact] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [downloadingExcel, setDownloadingExcel] = useState(false);
  const [enrollingId, setEnrollingId] = useState<string | null>(null);
  const [enrollingAll, setEnrollingAll] = useState(false);
  const [enrollFlash, setEnrollFlash] = useState<string | null>(null);
  const [marqueQuery, setMarqueQuery] = useState("");
  const [marqueHits, setMarqueHits] = useState<
    { id: string; nom: string; ville?: string }[]
  >([]);
  const [searchingMarques, setSearchingMarques] = useState(false);
  const [linkingMarque, setLinkingMarque] = useState(false);
  const [unlinkingMarqueId, setUnlinkingMarqueId] = useState<string | null>(null);
  const [marqueFlash, setMarqueFlash] = useState<string | null>(null);

  useEffect(() => {
    if (params.id) {
      fetchData();
    }
  }, [params.id, period]);

  async function fetchData() {
    try {
      const res = await fetch(`/api/partners/${params.id}?period=${period}`);
      if (res.ok) {
        const data = await res.json();
        setPartner(data.partner);
        setStats(data.stats);
        setTopTalents(data.topTalents || []);
        setRecentActivity(data.recentActivity || []);
      }
    } catch (error) {
      console.error("Erreur:", error);
    } finally {
      setLoading(false);
    }
  }

  function openEditContact(c: AgencyContact) {
    setEditingContact(c);
    setEditForm({
      prenom: c.prenom || "",
      nom: c.nom || "",
      email: c.email || "",
      poste: c.poste || "",
      language: c.language || "fr",
    });
    setEditError(null);
  }

  async function saveContact() {
    if (!editingContact || !partner) return;
    setSavingContact(true);
    setEditError(null);
    try {
      const res = await fetch(
        `/api/partners/${partner.id}/agency-contacts/${editingContact.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prenom: editForm.prenom,
            nom: editForm.nom,
            email: editForm.email,
            poste: editForm.poste,
            language: editForm.language,
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setEditError(data.error || "Erreur lors de l'enregistrement.");
        return;
      }
      setEditingContact(null);
      await fetchData();
    } catch (error) {
      console.error("Erreur:", error);
      setEditError("Erreur réseau, réessaie.");
    } finally {
      setSavingContact(false);
    }
  }

  function copyLink() {
    if (!partner) return;
    const url = `${window.location.origin}/partners/${partner.slug}`;
    navigator.clipboard.writeText(url);
    alert("Lien copié !");
  }

  function canEnrollContact(c: AgencyContact): boolean {
    return (
      canAgencyOutreach &&
      !c.excluded &&
      !c.inProspection &&
      Boolean(c.email && c.email.includes("@"))
    );
  }

  /** Ajoute un contact agence au cycle Prospection Agences (À contacter). */
  async function enrollContact(c: AgencyContact) {
    if (!canEnrollContact(c) || enrollingId) return;
    setEnrollFlash(null);
    setEnrollingId(c.id);
    try {
      const res = await fetch("/api/agency-outreach/targets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agencyContactId: c.id,
          language: c.language === "en" ? "en" : "fr",
          market: "FR",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Impossible d'ajouter au cycle.");
      setEnrollFlash(
        `${c.prenom}${c.nom ? ` ${c.nom}` : ""} ajouté(e) à la Prospection Agences.`
      );
      await fetchData();
    } catch (e) {
      alert(e instanceof Error ? e.message : "Erreur");
    } finally {
      setEnrollingId(null);
    }
  }

  /** Enrôle tous les contacts éligibles de l'agence. */
  async function enrollAllEligible() {
    const contacts = ((partner?.agencyContacts || []) as AgencyContact[]).filter(
      canEnrollContact
    );
    if (contacts.length === 0 || enrollingAll) return;
    if (
      !confirm(
        `Mettre ${contacts.length} contact${contacts.length > 1 ? "s" : ""} en Prospection Agences ?`
      )
    ) {
      return;
    }
    setEnrollFlash(null);
    setEnrollingAll(true);
    let ok = 0;
    let failed = 0;
    for (const c of contacts) {
      try {
        const res = await fetch("/api/agency-outreach/targets", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            agencyContactId: c.id,
            language: c.language === "en" ? "en" : "fr",
            market: "FR",
          }),
        });
        if (res.ok) ok += 1;
        else failed += 1;
      } catch {
        failed += 1;
      }
    }
    setEnrollingAll(false);
    const parts: string[] = [];
    if (ok > 0) parts.push(`${ok} ajouté${ok > 1 ? "s" : ""} au cycle`);
    if (failed > 0) parts.push(`${failed} ignoré${failed > 1 ? "s" : ""}`);
    setEnrollFlash(parts.join(" · ") || "Aucun contact ajouté.");
    await fetchData();
  }

  async function searchMarques(q: string) {
    setMarqueQuery(q);
    if (q.trim().length < 2) {
      setMarqueHits([]);
      return;
    }
    setSearchingMarques(true);
    try {
      const res = await fetch(
        `/api/marques/search?q=${encodeURIComponent(q.trim())}`
      );
      const data = await res.json().catch(() => ({}));
      const linkedIds = new Set(
        ((partner?.marques || []) as LinkedMarque[]).map((m) => m.id)
      );
      setMarqueHits(
        (Array.isArray(data.marques) ? data.marques : [])
          .filter((m: { id: string }) => !linkedIds.has(m.id))
          .slice(0, 8)
      );
    } catch {
      setMarqueHits([]);
    } finally {
      setSearchingMarques(false);
    }
  }

  async function linkMarque(marqueId: string, nom: string) {
    if (!params.id || linkingMarque) return;
    setLinkingMarque(true);
    setMarqueFlash(null);
    try {
      const res = await fetch(`/api/partners/${params.id}/marques`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ marqueId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Lien impossible");
      setMarqueFlash(data.message || `${nom} liée`);
      setMarqueQuery("");
      setMarqueHits([]);
      await fetchData();
    } catch (e) {
      alert(e instanceof Error ? e.message : "Erreur");
    } finally {
      setLinkingMarque(false);
    }
  }

  async function unlinkMarque(marqueId: string, nom: string) {
    if (!params.id || unlinkingMarqueId) return;
    if (!confirm(`Retirer ${nom} des marques accompagnées par cette agence ?`)) {
      return;
    }
    setUnlinkingMarqueId(marqueId);
    setMarqueFlash(null);
    try {
      const res = await fetch(
        `/api/partners/${params.id}/marques?marqueId=${encodeURIComponent(marqueId)}`,
        { method: "DELETE" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Retrait impossible");
      setMarqueFlash(data.message || `${nom} retirée`);
      await fetchData();
    } catch (e) {
      alert(e instanceof Error ? e.message : "Erreur");
    } finally {
      setUnlinkingMarqueId(null);
    }
  }

  /** Régénère l'Excel des contacts (même colonnes que l'import Prospection Agences). */
  async function exportContactsExcel() {
    const contacts = (partner?.agencyContacts || []) as AgencyContact[];
    if (!partner || contacts.length === 0 || downloadingExcel) return;
    setDownloadingExcel(true);
    try {
      const ExcelJS = (await import("exceljs")).default;
      const workbook = new ExcelJS.Workbook();
      const ws = workbook.addWorksheet("Contacts");

      ws.columns = [
        { width: 16 },
        { width: 18 },
        { width: 42 },
        { width: 32 },
        { width: 10 },
        { width: 48 },
        { width: 18 },
      ];

      ws.mergeCells("A1:G1");
      const title = ws.getCell("A1");
      title.value = `${partner.name} — Contacts agence`;
      title.font = { bold: true, size: 14 };

      ws.addRow([]);
      const headerRow = ws.addRow([
        "Prénom",
        "Nom",
        "Poste",
        "Email",
        "Langue",
        "URL LinkedIn",
        "Statut",
      ]);
      headerRow.font = { bold: true, color: { argb: "FFFFFFFF" } };
      headerRow.eachCell((cell) => {
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FF16110F" },
        };
        cell.alignment = { vertical: "middle" };
      });

      for (const c of contacts) {
        let statut = "Hors prospection";
        if (c.excluded) statut = "Exclu";
        else if (c.bouncedAt) statut = "Email incorrect";
        else if (c.inProspection && c.status) {
          statut = STATUS_LABELS[c.status]?.label || c.status;
        }

        const row = ws.addRow([
          c.prenom || "",
          c.nom || "",
          c.poste || "",
          c.email || "",
          (c.language || "fr").toUpperCase(),
          c.linkedinUrl || "",
          statut,
        ]);
        if (c.email) {
          row.getCell(4).value = {
            text: c.email,
            hyperlink: `mailto:${c.email}`,
          };
        }
        if (c.linkedinUrl) {
          row.getCell(6).value = {
            text: c.linkedinUrl,
            hyperlink: c.linkedinUrl,
          };
          row.getCell(6).font = {
            color: { argb: "FF2563A8" },
            underline: true,
          };
        }
      }

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${String(partner.name).replace(/[^\w\-]+/g, "_")}-contacts.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      console.error("Export contacts agence:", e);
      alert("Impossible de générer le fichier Excel.");
    } finally {
      setDownloadingExcel(false);
    }
  }

  function formatDate(dateStr: string | null) {
    if (!dateStr) return "Jamais";
    return new Date(dateStr).toLocaleDateString("fr-FR", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  if (loading) {
    return (
      <div className="p-8 flex items-center justify-center min-h-screen">
        <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
      </div>
    );
  }

  if (!partner) {
    return (
      <div className="p-8">
        <p className="text-red-600">Partenaire introuvable</p>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-8 max-w-7xl mx-auto">
      <Link href="/partners" className="inline-flex items-center gap-2 text-gray-600 hover:text-gray-900 mb-6">
        <ArrowLeft className="w-4 h-4" />
        Retour à la liste
      </Link>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between mb-8">
        <div className="flex items-center gap-4">
          {partner.logo ? (
            <div className="w-20 h-20 rounded-xl border border-gray-200 bg-gray-50 flex items-center justify-center overflow-hidden shrink-0 p-1">
              <img src={partner.logo} alt={partner.name} className="max-w-full max-h-full object-contain" />
            </div>
          ) : (
            <div className="w-20 h-20 rounded-xl bg-gray-100 flex items-center justify-center shrink-0">
              <Building2 className="w-10 h-10 text-gray-400" />
            </div>
          )}
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-1">
              Fiche CRM agence
            </p>
            <h1 className="text-3xl font-bold">{partner.name}</h1>
            <p className="text-gray-600">
              /{partner.slug}
              {partner.market ? ` · ${partner.market}` : ""}
              {(partner.marques || []).length > 0
                ? ` · ${(partner.marques as LinkedMarque[]).length} marque${
                    (partner.marques as LinkedMarque[]).length > 1 ? "s" : ""
                  }`
                : ""}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={copyLink}
            className="flex items-center gap-2 px-4 py-2 border rounded-lg hover:bg-gray-50"
          >
            <Copy className="w-4 h-4" />
            Copier le lien
          </button>
          <Link
            href={`/partners/manage/${partner.id}/edit`}
            className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700"
          >
            <Pencil className="w-4 h-4" />
            Éditer
          </Link>
        </div>
      </div>

      {/* Marques CRM accompagnées */}
      <div className="bg-white rounded-xl border mb-8 overflow-hidden">
        <div className="flex flex-wrap items-start justify-between gap-3 px-5 py-4 border-b border-gray-100">
          <div>
            <div className="flex items-center gap-2">
              <Link2 className="w-4 h-4 text-gray-500" />
              <h2 className="text-lg font-semibold">Marques accompagnées</h2>
            </div>
            <p className="text-sm text-gray-500 mt-0.5">
              Liens vers les fiches CRM marque — note ici les annonceurs que
              cette agence représente.
            </p>
          </div>
          <span className="text-xs font-medium text-gray-500 bg-gray-50 px-2 py-1 rounded-md">
            {(partner.marques || []).length} liée
            {(partner.marques || []).length > 1 ? "s" : ""}
          </span>
        </div>

        {marqueFlash && (
          <div className="mx-5 mt-4 px-3 py-2 rounded-lg text-sm bg-emerald-50 text-emerald-800 ring-1 ring-inset ring-emerald-100">
            {marqueFlash}
          </div>
        )}

        {canLinkMarques && (
          <div className="px-5 pt-4 pb-2 relative">
            <div className="flex items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2">
              <Search className="w-4 h-4 text-gray-400 shrink-0" />
              <input
                type="text"
                value={marqueQuery}
                onChange={(e) => void searchMarques(e.target.value)}
                placeholder="Rechercher une fiche marque CRM à lier…"
                className="flex-1 bg-transparent text-sm outline-none placeholder:text-gray-400"
              />
              {searchingMarques && (
                <Loader2 className="w-4 h-4 animate-spin text-gray-400" />
              )}
            </div>
            {marqueHits.length > 0 && (
              <ul className="absolute z-20 left-5 right-5 mt-1 rounded-lg border border-gray-200 bg-white shadow-lg overflow-hidden">
                {marqueHits.map((m) => (
                  <li key={m.id}>
                    <button
                      type="button"
                      disabled={linkingMarque}
                      onClick={() => void linkMarque(m.id, m.nom)}
                      className="w-full flex items-center justify-between gap-3 px-3 py-2.5 text-left text-sm hover:bg-gray-50 disabled:opacity-50"
                    >
                      <span>
                        <span className="font-medium text-gray-900">{m.nom}</span>
                        {m.ville ? (
                          <span className="text-gray-400 ml-2">{m.ville}</span>
                        ) : null}
                      </span>
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700">
                        <Plus className="w-3.5 h-3.5" />
                        Lier
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {(partner.marques || []).length === 0 ? (
          <div className="text-center py-10 px-5">
            <p className="text-gray-500 text-sm">Aucune marque liée pour l’instant.</p>
            <p className="text-xs text-gray-400 mt-1">
              Cherche une fiche CRM marque ci-dessus pour noter qu’elle accompagne
              cet annonceur.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-gray-50">
            {(partner.marques as LinkedMarque[]).map((m) => (
              <li
                key={m.linkId}
                className="flex flex-wrap items-center gap-3 px-5 py-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={`/marques/${m.id}`}
                      className="font-semibold text-gray-900 hover:underline"
                    >
                      {m.nom}
                    </Link>
                    <span className="text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded bg-gray-100 text-gray-500">
                      {m.source === "CARTO"
                        ? "Carto"
                        : m.source === "INBOUND"
                          ? "Inbound"
                          : m.source === "MANUAL"
                            ? "Manuel"
                            : m.source}
                    </span>
                  </div>
                  <p className="text-xs text-gray-400 mt-0.5 truncate">
                    {[m.secteur, m.ville, m.siteWeb].filter(Boolean).join(" · ") ||
                      "Fiche CRM marque"}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Link
                    href={`/marques/${m.id}`}
                    className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline"
                  >
                    Ouvrir
                    <ExternalLink className="w-3 h-3" />
                  </Link>
                  {canLinkMarques && (
                    <button
                      type="button"
                      disabled={unlinkingMarqueId === m.id}
                      onClick={() => void unlinkMarque(m.id, m.nom)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-gray-500 hover:text-red-600 disabled:opacity-50"
                      title="Retirer le lien"
                    >
                      {unlinkingMarqueId === m.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <X className="w-3.5 h-3.5" />
                      )}
                      Retirer
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Période */}
      <div className="flex flex-wrap gap-2 mb-6">
        {[
          { value: "24h", label: "24h" },
          { value: "7d", label: "7 jours" },
          { value: "30d", label: "30 jours" },
          { value: "all", label: "Tout" },
        ].map((p) => (
          <button
            key={p.value}
            onClick={() => setPeriod(p.value)}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              period === p.value
                ? "bg-blue-600 text-white"
                : "bg-white text-gray-600 hover:bg-gray-100 border"
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>

      {/* KPIs */}
      {stats && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-6 mb-8">
          <div className="bg-white rounded-lg border p-6">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 bg-blue-100 rounded-xl flex items-center justify-center">
                <Eye className="w-6 h-6 text-blue-600" />
              </div>
              <div>
                <p className="text-3xl font-bold">{stats.totalViews}</p>
                <p className="text-sm text-gray-500">Vues (entrées site)</p>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-lg border p-6">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 bg-slate-100 rounded-xl flex items-center justify-center">
                <span className="text-2xl">⏱</span>
              </div>
              <div>
                <p className="text-3xl font-bold">
                  {stats.avgDurationSeconds != null
                    ? (() => {
                        const m = Math.floor(stats.avgDurationSeconds / 60);
                        const s = stats.avgDurationSeconds % 60;
                        return s > 0 ? `${m} min ${s} s` : `${m} min`;
                      })()
                    : "—"}
                </p>
                <p className="text-sm text-gray-500">Temps moyen sur le site</p>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-lg border p-6">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 bg-emerald-100 rounded-xl flex items-center justify-center">
                <span className="text-2xl">👥</span>
              </div>
              <div>
                <p className="text-3xl font-bold">{stats.uniqueVisitors}</p>
                <p className="text-sm text-gray-500">Visiteurs uniques</p>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-lg border p-6">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 bg-amber-100 rounded-xl flex items-center justify-center">
                <span className="text-2xl">👆</span>
              </div>
              <div>
                <p className="text-3xl font-bold">{stats.talentClicks}</p>
                <p className="text-sm text-gray-500">Clics sur talents</p>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-lg border p-6">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 bg-purple-100 rounded-xl flex items-center justify-center">
                <span className="text-2xl">🔥</span>
              </div>
              <div>
                <p className="text-3xl font-bold">{stats.ctaClicks}</p>
                <p className="text-sm text-gray-500">Clics CTA</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Fiche client : contacts de l'agence (Prospection Agences) */}
      <div className="bg-white rounded-lg border p-6 mb-8">
        <div className="flex items-center justify-between mb-6 gap-3 flex-wrap">
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <Users className="w-5 h-5 text-gray-500" />
            Contacts de l&apos;agence
            <span className="text-sm font-normal text-gray-400">
              ({(partner.agencyContacts || []).length})
            </span>
          </h2>
          <div className="flex items-center gap-3 flex-wrap">
            <button
              type="button"
              onClick={() => void exportContactsExcel()}
              disabled={
                downloadingExcel || (partner.agencyContacts || []).length === 0
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium border rounded-lg hover:bg-gray-50 disabled:opacity-50"
              title="Télécharger les contacts au format Excel (réimportable)"
            >
              {downloadingExcel ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <FileSpreadsheet className="w-4 h-4" />
              )}
              Exporter Excel
            </button>
            {canAgencyOutreach && (
              <>
                {((partner.agencyContacts || []) as AgencyContact[]).some(canEnrollContact) ? (
                  <button
                    type="button"
                    onClick={() => void enrollAllEligible()}
                    disabled={enrollingAll}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-semibold text-white rounded-lg hover:opacity-90 disabled:opacity-50"
                    style={{ backgroundColor: "#16110F" }}
                    title="Ajoute tous les contacts avec email (hors cycle) à la Prospection Agences"
                  >
                    {enrollingAll ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Send className="w-4 h-4" />
                    )}
                    Mettre en Outreach agence
                  </button>
                ) : (
                  ((partner.agencyContacts || []) as AgencyContact[]).some(
                    (c) => c.inProspection && !c.excluded
                  ) && (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium rounded-lg bg-emerald-50 text-emerald-800 ring-1 ring-inset ring-emerald-100">
                      <Send className="w-3.5 h-3.5" />
                      Déjà en Prospection Agences
                    </span>
                  )
                )}
              </>
            )}
            <Link
              href="/agency-outreach"
              className="text-sm text-blue-600 hover:underline"
            >
              Gérer la prospection →
            </Link>
          </div>
        </div>

        {enrollFlash && (
          <div className="mb-4 px-3 py-2 rounded-lg text-sm bg-emerald-50 text-emerald-800 ring-1 ring-inset ring-emerald-100">
            {enrollFlash}
          </div>
        )}

        {(partner.agencyContacts || []).length === 0 ? (
          <div className="text-center py-10">
            <p className="text-gray-500 mb-2">Aucun contact pour cette agence.</p>
            <p className="text-sm text-gray-400">
              Ajoute des contacts ou importe un Excel depuis la{" "}
              <Link href="/agency-outreach" className="text-blue-600 hover:underline">
                Prospection Agences
              </Link>
              .
            </p>
          </div>
        ) : (
          <>
          <div className="md:hidden space-y-3">
            {(partner.agencyContacts as AgencyContact[]).map((c) => (
              <div
                key={c.id}
                className={`rounded-xl border border-gray-200 bg-white p-4 ${c.excluded ? "opacity-50" : ""}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="font-medium">
                        {c.prenom} {c.nom || ""}
                      </p>
                      {c.principal && (
                        <span className="inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded bg-yellow-100 text-yellow-700">
                          <Crown className="w-3 h-3" /> Principal
                        </span>
                      )}
                      {c.excluded && (
                        <span className="text-xs px-1.5 py-0.5 rounded bg-gray-100 text-gray-500">
                          Exclu
                        </span>
                      )}
                    </div>
                    <a
                      href={c.email ? `mailto:${c.email}` : undefined}
                      className="mt-0.5 block text-xs text-gray-500 hover:text-blue-600 truncate"
                    >
                      {c.email || "—"}
                    </a>
                  </div>
                  {c.bouncedAt ? (
                    <span className="shrink-0 text-xs px-2 py-0.5 rounded-full bg-red-100 text-red-700">
                      Email incorrect
                    </span>
                  ) : c.inProspection && c.status ? (
                    <span
                      className={`shrink-0 text-xs px-2 py-0.5 rounded-full ${
                        STATUS_LABELS[c.status]?.className || "bg-gray-100 text-gray-700"
                      }`}
                    >
                      {STATUS_LABELS[c.status]?.label || c.status}
                    </span>
                  ) : (
                    <span className="shrink-0 text-xs text-gray-400">Hors prospection</span>
                  )}
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2 text-xs text-gray-600">
                  <div>
                    <span className="block text-[10px] uppercase tracking-wide text-gray-400">Poste</span>
                    {c.poste || "—"}
                  </div>
                  <div>
                    <span className="block text-[10px] uppercase tracking-wide text-gray-400">Langue</span>
                    <span className="uppercase">{c.language}</span>
                  </div>
                  <div>
                    <span className="block text-[10px] uppercase tracking-wide text-gray-400">Dernier envoi</span>
                    {formatDate(c.lastSentAt)}
                  </div>
                  <div>
                    <span className="block text-[10px] uppercase tracking-wide text-gray-400">Engagement</span>
                    {c.inProspection ? (
                      <span className="inline-flex items-center gap-2">
                        <span className="inline-flex items-center gap-0.5" title="Ouvertures">
                          <Eye className="w-3 h-3" /> {c.openCount}
                        </span>
                        <span className="inline-flex items-center gap-0.5" title="Clics">
                          <MousePointerClick className="w-3 h-3" /> {c.clickCount}
                        </span>
                        {c.replied && <Reply className="w-3 h-3 text-green-600" />}
                      </span>
                    ) : (
                      "—"
                    )}
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-gray-100 pt-3">
                  {canEnrollContact(c) ? (
                    <button
                      type="button"
                      onClick={() => void enrollContact(c)}
                      disabled={enrollingId === c.id || enrollingAll}
                      className="inline-flex flex-1 items-center justify-center gap-1 px-3 py-2 text-xs font-semibold border rounded-lg hover:bg-gray-50 text-gray-800 disabled:opacity-50"
                    >
                      {enrollingId === c.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Send className="w-3.5 h-3.5" />
                      )}
                      Outreach
                    </button>
                  ) : c.inProspection && !c.excluded ? (
                    <Link
                      href="/agency-outreach"
                      className="inline-flex flex-1 items-center justify-center gap-1 px-3 py-2 text-xs font-medium text-blue-600 border rounded-lg"
                    >
                      Voir le cycle
                    </Link>
                  ) : null}
                  <button
                    onClick={() => openEditContact(c)}
                    className="inline-flex items-center gap-1 px-3 py-2 text-xs border rounded-lg hover:bg-gray-50 text-gray-600"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    Modifier
                  </button>
                </div>
              </div>
            ))}
          </div>
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-gray-500 border-b">
                  <th className="py-2 pr-4 font-medium">Contact</th>
                  <th className="py-2 pr-4 font-medium">Poste</th>
                  <th className="py-2 pr-4 font-medium">Langue</th>
                  <th className="py-2 pr-4 font-medium">Statut</th>
                  <th className="py-2 pr-4 font-medium">Engagement</th>
                  <th className="py-2 pr-4 font-medium">Dernier envoi</th>
                  <th className="py-2 pr-2 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {(partner.agencyContacts as AgencyContact[]).map((c) => (
                  <tr
                    key={c.id}
                    className={`border-b last:border-0 ${c.excluded ? "opacity-50" : ""}`}
                  >
                    <td className="py-3 pr-4">
                      <div className="flex items-center gap-2">
                        <span className="font-medium">
                          {c.prenom} {c.nom || ""}
                        </span>
                        {c.principal && (
                          <span
                            title="Contact principal"
                            className="inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded bg-yellow-100 text-yellow-700"
                          >
                            <Crown className="w-3 h-3" /> Principal
                          </span>
                        )}
                        {c.excluded && (
                          <span className="text-xs px-1.5 py-0.5 rounded bg-gray-100 text-gray-500">
                            Exclu
                          </span>
                        )}
                      </div>
                      <a
                        href={c.email ? `mailto:${c.email}` : undefined}
                        className="text-xs text-gray-500 hover:text-blue-600"
                      >
                        {c.email || "—"}
                      </a>
                    </td>
                    <td className="py-3 pr-4 text-gray-600">{c.poste || "—"}</td>
                    <td className="py-3 pr-4 text-gray-600 uppercase">{c.language}</td>
                    <td className="py-3 pr-4">
                      {c.bouncedAt ? (
                        <span className="inline-block text-xs px-2 py-0.5 rounded-full bg-red-100 text-red-700">
                          Email incorrect
                        </span>
                      ) : c.inProspection && c.status ? (
                        <span
                          className={`inline-block text-xs px-2 py-0.5 rounded-full ${
                            STATUS_LABELS[c.status]?.className || "bg-gray-100 text-gray-700"
                          }`}
                        >
                          {STATUS_LABELS[c.status]?.label || c.status}
                          {c.cycleCount > 0 ? ` · ${c.cycleCount} cycle(s)` : ""}
                        </span>
                      ) : (
                        <span className="text-xs text-gray-400">Hors prospection</span>
                      )}
                    </td>
                    <td className="py-3 pr-4">
                      {c.inProspection ? (
                        <div className="flex items-center gap-3 text-xs text-gray-600">
                          <span className="inline-flex items-center gap-1" title="Ouvertures">
                            <Eye className="w-3.5 h-3.5" /> {c.openCount}
                          </span>
                          <span className="inline-flex items-center gap-1" title="Clics">
                            <MousePointerClick className="w-3.5 h-3.5" /> {c.clickCount}
                          </span>
                          {c.replied && (
                            <span
                              className="inline-flex items-center gap-1 text-green-600"
                              title="A répondu"
                            >
                              <Reply className="w-3.5 h-3.5" /> Répondu
                            </span>
                          )}
                          {c.relanceSent && (
                            <span
                              className="inline-flex items-center gap-1 text-amber-600"
                              title="Relance envoyée"
                            >
                              <Mail className="w-3.5 h-3.5" /> Relancé
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-xs text-gray-400">—</span>
                      )}
                    </td>
                    <td className="py-3 pr-4 text-xs text-gray-500">
                      {formatDate(c.lastSentAt)}
                    </td>
                    <td className="py-3 pr-2 text-right">
                      <div className="inline-flex items-center gap-1.5 justify-end">
                        {canEnrollContact(c) ? (
                          <button
                            type="button"
                            onClick={() => void enrollContact(c)}
                            disabled={enrollingId === c.id || enrollingAll}
                            title="Ajouter ce contact au cycle Prospection Agences"
                            className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold border rounded-lg hover:bg-gray-50 text-gray-800 disabled:opacity-50"
                          >
                            {enrollingId === c.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Send className="w-3.5 h-3.5" />
                            )}
                            Outreach
                          </button>
                        ) : c.inProspection && !c.excluded ? (
                          <Link
                            href="/agency-outreach"
                            className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-blue-600 hover:underline"
                            title="Déjà dans le cycle — ouvrir la Prospection Agences"
                          >
                            Voir le cycle
                          </Link>
                        ) : null}
                        <button
                          onClick={() => openEditContact(c)}
                          title="Modifier le contact (email, nom…)"
                          className="inline-flex items-center gap-1 px-2 py-1 text-xs border rounded-lg hover:bg-gray-50 text-gray-600"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          Modifier
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        {/* Top talents */}
        <div className="bg-white rounded-lg border p-6">
          <h2 className="text-lg font-semibold mb-6">🔥 Top talents consultés</h2>
          {topTalents.length === 0 ? (
            <p className="text-gray-500 text-center py-8">Aucune donnée</p>
          ) : (
            <div className="space-y-4">
              {topTalents.map((talent, index) => (
                <div key={talent.talentId || index} className="flex items-center gap-4">
                  <div className="w-8 h-8 flex items-center justify-center">
                    {index === 0 && <span className="text-2xl">🥇</span>}
                    {index === 1 && <span className="text-2xl">🥈</span>}
                    {index === 2 && <span className="text-2xl">🥉</span>}
                    {index > 2 && <span className="text-lg text-gray-400">{index + 1}</span>}
                  </div>
                  <div className="flex-1">
                    <p className="font-medium">{talent.talentName || "Inconnu"}</p>
                  </div>
                  <div className="text-right">
                    <p className="text-lg font-semibold">{talent.clicks}</p>
                    <p className="text-xs text-gray-500">clics</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Activité récente */}
        <div className="bg-white rounded-lg border p-6">
          <h2 className="text-lg font-semibold mb-6">⚡ Activité récente</h2>
          {recentActivity.length === 0 ? (
            <p className="text-gray-500 text-center py-8">Aucune activité</p>
          ) : (
            <div className="space-y-3 max-h-[400px] overflow-y-auto">
              {recentActivity.map((event) => (
                <div key={event.id} className="flex items-center gap-3 py-2 border-b border-gray-100 last:border-0">
                  <span className="text-xl">
                    {event.action === "view" && "👁️"}
                    {event.action === "talent_click" && "👆"}
                    {event.action === "cta_click" && "🔥"}
                    {event.action === "session_end" && "⏱"}
                  </span>
                  <div className="flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-700">
                        {event.action}
                      </span>
                      {event.talentName && (
                        <span className="text-sm font-medium">{event.talentName}</span>
                      )}
                      {event.action === "session_end" && event.duration != null && (
                        <span className="text-xs text-gray-500">
                          {event.duration >= 60
                            ? `${Math.floor(event.duration / 60)} min ${event.duration % 60} s`
                            : `${event.duration} s`}
                        </span>
                      )}
                    </div>
                  </div>
                  <span className="text-xs text-gray-400">{formatDate(event.createdAt)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {editingContact && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-md p-6">
            <h3 className="text-lg font-semibold mb-1">Modifier le contact</h3>
            <p className="text-sm text-gray-500 mb-4">
              La correction est propagée automatiquement à la Prospection Agences.
            </p>

            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium mb-1">Prénom</label>
                  <input
                    type="text"
                    value={editForm.prenom}
                    onChange={(e) =>
                      setEditForm((f) => ({ ...f, prenom: e.target.value }))
                    }
                    className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1">Nom</label>
                  <input
                    type="text"
                    value={editForm.nom}
                    onChange={(e) =>
                      setEditForm((f) => ({ ...f, nom: e.target.value }))
                    }
                    className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium mb-1">Email</label>
                <input
                  type="email"
                  value={editForm.email}
                  onChange={(e) =>
                    setEditForm((f) => ({ ...f, email: e.target.value }))
                  }
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium mb-1">Poste</label>
                  <input
                    type="text"
                    value={editForm.poste}
                    onChange={(e) =>
                      setEditForm((f) => ({ ...f, poste: e.target.value }))
                    }
                    className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1">Langue</label>
                  <select
                    value={editForm.language}
                    onChange={(e) =>
                      setEditForm((f) => ({ ...f, language: e.target.value }))
                    }
                    className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="fr">FR</option>
                    <option value="en">EN</option>
                  </select>
                </div>
              </div>

              {editError && (
                <p className="text-sm text-red-600">{editError}</p>
              )}
            </div>

            <div className="flex justify-end gap-2 mt-6">
              <button
                onClick={() => setEditingContact(null)}
                disabled={savingContact}
                className="px-4 py-2 border rounded-lg hover:bg-gray-50 disabled:opacity-50"
              >
                Annuler
              </button>
              <button
                onClick={saveContact}
                disabled={savingContact}
                className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
              >
                {savingContact && <Loader2 className="w-4 h-4 animate-spin" />}
                Enregistrer
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
