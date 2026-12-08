"use client";

import { useState, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import Link from "next/link";
import {
  ArrowLeft,
  Save,
  Loader2,
  User,
  Building2,
  Euro,
  ArrowDownLeft,
  ArrowUpRight,
  Plus,
  ChevronDown,
  Trash2,
  Package,
  FileText,
  Calendar,
  Mail,
  Send,
  AlertTriangle,
} from "lucide-react";
interface Talent {
  id: string;
  prenom: string;
  nom: string;
  managerId?: string | null;
  tarifs: Record<string, number | null> | null;
  delegations?: Array<{ actif?: boolean; tmRelaiId?: string | null }>;
}

interface Livrable {
  id: string;
  typeContenu: string;
  quantite: number;
  prixDemande: string;
  prixSouhaite: string;
  description: string;
}

const TYPES_CONTENU = [
  { value: "STORY", label: "Story", tarifKey: "tarifStory" },
  { value: "STORY_CONCOURS", label: "Story Concours", tarifKey: "tarifStoryConcours" },
  { value: "POST", label: "Post", tarifKey: "tarifPost" },
  { value: "POST_CONCOURS", label: "Post Concours", tarifKey: "tarifPostConcours" },
  { value: "POST_COMMUN", label: "Post Commun", tarifKey: "tarifPostCommun" },
  { value: "POST_CROSSPOST", label: "IG Post Crosspost", tarifKey: "tarifPostCrosspost" },
  { value: "REEL", label: "Reel", tarifKey: "tarifReel" },
  { value: "REEL_CROSSPOST", label: "IG Réel Crosspost", tarifKey: "tarifReelCrosspost" },
  { value: "REEL_CONCOURS", label: "IG Réel Jeu Concours", tarifKey: "tarifReelConcours" },
  { value: "TIKTOK_VIDEO", label: "Vidéo TikTok", tarifKey: "tarifTiktokVideo" },
  { value: "TIKTOK_VIDEO_CONCOURS", label: "TikTok Jeu Concours", tarifKey: "tarifTiktokConcours" },
  { value: "YOUTUBE_VIDEO", label: "Vidéo YouTube", tarifKey: "tarifYoutubeVideo" },
  { value: "YOUTUBE_SHORT", label: "YouTube Short", tarifKey: "tarifYoutubeShort" },
  { value: "SNAPCHAT_STORY", label: "Snapchat Story", tarifKey: "tarifSnapchatStory" },
  { value: "SNAPCHAT_SPOTLIGHT", label: "Snapchat Spotlight", tarifKey: "tarifSnapchatSpotlight" },
  { value: "EVENT", label: "Event", tarifKey: "tarifEvent" },
  { value: "SHOOTING", label: "Shooting", tarifKey: "tarifShooting" },
  { value: "AMBASSADEUR", label: "Ambassadeur", tarifKey: "tarifAmbassadeur" },
];

export default function NewNegociationPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { data: session } = useSession();
  const user = session?.user as { id?: string; role?: string } | undefined;
  const [effectiveRole, setEffectiveRole] = useState<string | null>(null);
  const role = effectiveRole ?? user?.role ?? "";
  const isTM = role === "TM" || role === "ASSISTANTE_TM";

  const [loading, setLoading] = useState(false);
  const [talents, setTalents] = useState<Talent[]>([]);
  const [selectedTalent, setSelectedTalent] = useState<Talent | null>(null);
  // Agences existantes : suggérées dans le champ « Nom de l'agence » pour
  // réutiliser la fiche (pas de doublon) ; un nom inconnu crée l'agence.
  const [agencyOptions, setAgencyOptions] = useState<{ id: string; name: string }[]>([]);
  // Marques existantes : suggérées dans « Nom de la marque » pour reprendre
  // la fiche existante (le serveur déduplique par slug/alias de toute façon).
  const [marqueOptions, setMarqueOptions] = useState<{ id: string; nom: string }[]>([]);

  useEffect(() => {
    fetch("/api/partners/options")
      .then((r) => (r.ok ? r.json() : { partners: [] }))
      .then((d) => setAgencyOptions(Array.isArray(d.partners) ? d.partners : []))
      .catch(() => setAgencyOptions([]));
    fetch("/api/marques/options")
      .then((r) => (r.ok ? r.json() : { marques: [] }))
      .then((d) => setMarqueOptions(Array.isArray(d.marques) ? d.marques : []))
      .catch(() => setMarqueOptions([]));
  }, []);

  const [formData, setFormData] = useState({
    talentId: searchParams.get("talent") || "",
    nomMarqueSaisi: searchParams.get("marque") || "", // Nom libre ; fiche marque créée/reliée à la validation
    contactMarque: "",
    emailContact: "",
    // Qualification obligatoire : route le contact vers le bon pipeline
    // outreach à la clôture du deal (agence → Prospection Agences uniquement).
    contactKind: "" as "" | "MARQUE" | "AGENCE",
    contactAgence: "",
    contactLanguage: "fr" as "fr" | "en",
    source: "INBOUND" as "INBOUND" | "OUTBOUND",
    brief: "",
    budgetMarque: "",
    budgetSouhaite: "",
    dateDeadline: "",
  });

  const [livrables, setLivrables] = useState<Livrable[]>([
    { id: "1", typeContenu: "", quantite: 1, prixDemande: "", prixSouhaite: "", description: "" },
  ]);

  // Calcul des totaux
  const totalDemande = livrables.reduce((acc, l) => acc + (parseFloat(l.prixDemande) || 0) * l.quantite, 0);
  const totalSouhaite = livrables.reduce((acc, l) => acc + (parseFloat(l.prixSouhaite) || 0) * l.quantite, 0);

  // Rôle effectif (via /api/auth/me) pour gérer l'impersonation admin → TM
  useEffect(() => {
    const fetchMe = async () => {
      try {
        const r = await fetch("/api/auth/me");
        if (r.ok) {
          const data = await r.json();
          setEffectiveRole(data.role ?? null);
        }
      } catch {
        setEffectiveRole(null);
      }
    };
    fetchMe();
  }, []);

  useEffect(() => {
    if (!role) return;
    fetchTalents();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role, user?.id]);

  // TM ne gère que les entrants → forcer INBOUND
  useEffect(() => {
    if (isTM) setFormData((prev) => ({ ...prev, source: "INBOUND" }));
  }, [isTM]);

  const fetchTalents = async () => {
    const res = await fetch("/api/talents");
    const data = (await res.json()) as Talent[];
    // Assistante TM : uniquement son portefeuille (talents en relai / manager).
    const scoped =
      role === "ASSISTANTE_TM" && user?.id
        ? data.filter(
            (t) =>
              t.managerId === user.id ||
              (t.delegations ?? []).some(
                (d) => d.actif !== false && d.tmRelaiId === user.id
              )
          )
        : data;
    setTalents(scoped);
    const preselectedId = searchParams.get("talent");
    if (preselectedId) {
      const talent = scoped.find((t) => t.id === preselectedId);
      if (talent) setSelectedTalent(talent);
    }
  };

  const handleTalentChange = (talentId: string) => {
    setFormData((prev) => ({ ...prev, talentId }));
    const talent = talents.find((t) => t.id === talentId);
    setSelectedTalent(talent || null);
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  // Gestion des livrables
  const addLivrable = () => {
    setLivrables((prev) => [
      ...prev,
      { id: Date.now().toString(), typeContenu: "", quantite: 1, prixDemande: "", prixSouhaite: "", description: "" },
    ]);
  };

  const removeLivrable = (id: string) => {
    if (livrables.length === 1) return;
    setLivrables((prev) => prev.filter((l) => l.id !== id));
  };

  const updateLivrable = (id: string, field: keyof Livrable, value: string | number) => {
    setLivrables((prev) =>
      prev.map((l) => {
        if (l.id !== id) return l;
        const updated = { ...l, [field]: value };
        // Auto-fill prix souhaité si on change le type et qu'on a les tarifs
        if (field === "typeContenu" && selectedTalent?.tarifs && typeof value === "string") {
          console.log("🔍 Recherche tarif pour:", value);
          console.log("📊 Tarifs disponibles:", selectedTalent.tarifs);
          
          // Normaliser la valeur pour la comparaison
          const normalizeStr = (str: string) => 
            str.toLowerCase()
              .normalize("NFD")
              .replace(/[\u0300-\u036f]/g, "") // Enlever accents
              .replace(/\s+/g, ""); // Enlever espaces
          
          const valueNorm = normalizeStr(value);
          
          // Essayer de trouver une correspondance exacte d'abord
          let typeInfo = TYPES_CONTENU.find((t) => 
            t.value === value || 
            t.label === value ||
            normalizeStr(t.label) === valueNorm
          );
          
          // Si pas de correspondance exacte, essayer une correspondance partielle
          if (!typeInfo) {
            typeInfo = TYPES_CONTENU.find((t) => {
              const labelNorm = normalizeStr(t.label);
              return labelNorm.includes(valueNorm) || valueNorm.includes(labelNorm);
            });
          }
          
          console.log("✅ Type trouvé:", typeInfo?.label || "Aucun");
          
          // Si on a trouvé un type correspondant et que le talent a ce tarif
          if (typeInfo && selectedTalent.tarifs[typeInfo.tarifKey]) {
            const tarifTalent = selectedTalent.tarifs[typeInfo.tarifKey];
            console.log("💰 Tarif trouvé:", tarifTalent);
            // Auto-remplir uniquement si le champ prix souhaité est vide
            if (!l.prixSouhaite && tarifTalent) {
              updated.prixSouhaite = tarifTalent.toString();
              console.log("✨ Prix souhaité auto-rempli:", tarifTalent);
            }
          } else {
            console.log("❌ Aucun tarif trouvé pour ce type");
          }
        }
        return updated;
      })
    );
  };

  // Fonction pour obtenir le tarif recommandé du talent pour un type de contenu
  const getTarifRecommande = (typeContenu: string): number | null => {
    if (!selectedTalent?.tarifs || !typeContenu) return null;
    
    // Normaliser la valeur pour la comparaison
    const normalizeStr = (str: string) => 
      str.toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "") // Enlever accents
        .replace(/\s+/g, ""); // Enlever espaces
    
    const valueNorm = normalizeStr(typeContenu);
    
    // Essayer de trouver une correspondance exacte d'abord
    let typeInfo = TYPES_CONTENU.find((t) => 
      t.value === typeContenu || 
      t.label === typeContenu ||
      normalizeStr(t.label) === valueNorm
    );
    
    // Si pas de correspondance exacte, essayer une correspondance partielle
    if (!typeInfo) {
      typeInfo = TYPES_CONTENU.find((t) => {
        const labelNorm = normalizeStr(t.label);
        return labelNorm.includes(valueNorm) || valueNorm.includes(labelNorm);
      });
    }
    
    if (typeInfo && selectedTalent.tarifs[typeInfo.tarifKey]) {
      return selectedTalent.tarifs[typeInfo.tarifKey] as number;
    }
    
    return null;
  };

  const handleSubmit = async (e: React.FormEvent, shouldSubmit: boolean = false) => {
    e.preventDefault();
    const validLivrables = livrables.filter((l) => l.typeContenu);
    if (validLivrables.length === 0) {
      alert("Ajoutez au moins un livrable");
      return;
    }

    const emailClient = formData.emailContact.trim();
    if (!emailClient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailClient)) {
      alert("L'email du contact client est obligatoire (ex : email@marque.com).");
      return;
    }

    if (!formData.contactMarque.trim()) {
      alert("Le prénom et nom du contact client sont obligatoires.");
      return;
    }

    if (formData.contactKind !== "MARQUE" && formData.contactKind !== "AGENCE") {
      alert("Précisez si le contact est la marque en direct ou une agence.");
      return;
    }
    if (formData.contactKind === "AGENCE" && !formData.contactAgence.trim()) {
      alert("Indiquez le nom de l'agence.");
      return;
    }
    if (!formData.nomMarqueSaisi.trim()) {
      alert(
        "Le nom de la marque est obligatoire : c'est ce que le talent verra. Si le contact est une agence, saisissez le nom de la marque, pas l'agence."
      );
      return;
    }
    if (formData.contactKind === "AGENCE") {
      const norm = (s: string) =>
        s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
      if (norm(formData.nomMarqueSaisi) === norm(formData.contactAgence)) {
        alert(
          "Le nom de la marque doit être différent du nom de l'agence. Le talent voit le nom de la marque, pas celui de l'agence."
        );
        return;
      }
    }

    setLoading(true);
    try {
      // 1. Créer la négociation (BROUILLON)
      const res = await fetch("/api/negociations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...formData,
          budgetMarque: totalDemande || null,
          budgetSouhaite: totalSouhaite || null,
          livrables: validLivrables,
        }),
      });

      if (res.ok) {
        const nego = await res.json();

        // 2. Si "Soumettre", appeler l'endpoint /soumettre
        if (shouldSubmit) {
          const submitRes = await fetch(`/api/negociations/${nego.id}/soumettre`, {
            method: "POST",
          });
          
          if (!submitRes.ok) {
            const error = await submitRes.json();
            alert(error.error || "Erreur lors de la soumission");
          }
        }

        router.push(`/negociations/${nego.id}`);
      } else {
        const error = await res.json();
        alert(error.message || "Erreur");
      }
    } catch (error) {
      alert("Erreur lors de la création");
    } finally {
      setLoading(false);
    }
  };

  const formatMoney = (amount: number) =>
    new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", minimumFractionDigits: 0 }).format(amount);

  return (
    <>
      <div className="max-w-3xl mx-auto">
        {/* Header */}
        <div className="flex items-center gap-4 mb-8">
          <Link href="/negociations" className="p-2 hover:bg-gray-100 rounded-lg transition-colors">
            <ArrowLeft className="w-5 h-5 text-gray-500" />
          </Link>
          <div>
            <h1 className="text-xl font-bold text-glowup-licorice">Nouvelle négociation</h1>
            <p className="text-sm text-gray-500">Déclarer une nouvelle opportunité</p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-6">
          {/* Partenaires */}
          <div className="bg-white rounded-xl border border-gray-200 p-6">
            <h2 className="text-sm font-semibold text-gray-900 uppercase tracking-wider mb-4">Partenaires</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">Talent *</label>
                <div className="relative">
                  <User className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                  <select
                    name="talentId"
                    value={formData.talentId}
                    onChange={(e) => handleTalentChange(e.target.value)}
                    required
                    className="w-full pl-9 pr-8 py-2.5 rounded-lg border border-gray-200 focus:outline-none focus:border-glowup-licorice appearance-none bg-white text-sm"
                  >
                    <option value="">Sélectionner</option>
                    {talents.map((t) => (
                      <option key={t.id} value={t.id}>{t.prenom} {t.nom}</option>
                    ))}
                  </select>
                  <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 pointer-events-none" />
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">Nom de la marque *</label>
                <div className="relative">
                  <Building2 className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                  <input
                    type="text"
                    name="nomMarqueSaisi"
                    value={formData.nomMarqueSaisi}
                    onChange={handleChange}
                    placeholder="Ex: Nike France"
                    required
                    list="marque-options"
                    className="w-full pl-9 pr-4 py-2.5 rounded-lg border border-gray-200 focus:outline-none focus:border-glowup-licorice text-sm"
                  />
                  <datalist id="marque-options">
                    {marqueOptions.map((m) => (
                      <option key={m.id} value={m.nom} />
                    ))}
                  </datalist>
                </div>
                <p className="text-xs text-gray-500 mt-1">
                  Obligatoire — c&apos;est le nom affiché au talent. Si le contact est une agence, ne mettez PAS le nom de l&apos;agence. Si la marque existe déjà, sélectionnez-la dans la liste.
                </p>
              </div>
            </div>

            {/* Contact */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">Contact marque (prénom et nom) *</label>
                <input
                  type="text"
                  name="contactMarque"
                  value={formData.contactMarque}
                  onChange={handleChange}
                  placeholder="Ex: Marie Dupont"
                  required
                  className="w-full px-3 py-2.5 rounded-lg border border-gray-200 focus:outline-none focus:border-glowup-licorice text-sm"
                />
                <p className="text-xs text-gray-500 mt-1">Obligatoire : sert à la fiche contact et aux futurs mails du cycle.</p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">Email contact client *</label>
                <div className="relative">
                  <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                  <input
                    type="email"
                    name="emailContact"
                    value={formData.emailContact}
                    onChange={handleChange}
                    placeholder="email@marque.com"
                    required
                    className="w-full pl-9 pr-4 py-2.5 rounded-lg border border-gray-200 focus:outline-none focus:border-glowup-licorice text-sm"
                  />
                </div>
                <p className="text-xs text-gray-500 mt-1">Obligatoire : email du contact côté marque/client.</p>
              </div>
            </div>

            {/* Qualification du contact : agence vs marque en direct + langue */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">Type de contact *</label>
                <div className="relative">
                  <select
                    name="contactKind"
                    value={formData.contactKind}
                    onChange={handleChange}
                    required
                    className="w-full px-3 pr-8 py-2.5 rounded-lg border border-gray-200 focus:outline-none focus:border-glowup-licorice appearance-none bg-white text-sm"
                  >
                    <option value="">Sélectionner</option>
                    <option value="MARQUE">Marque en direct</option>
                    <option value="AGENCE">Agence</option>
                  </select>
                  <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 pointer-events-none" />
                </div>
                <p className="text-xs text-gray-500 mt-1">
                  Une agence part en Prospection Agences après le deal, jamais dans Outreach Clients.
                </p>
              </div>
              {formData.contactKind === "AGENCE" && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">Nom de l&apos;agence *</label>
                  <input
                    type="text"
                    name="contactAgence"
                    list="agency-options"
                    value={formData.contactAgence}
                    onChange={handleChange}
                    placeholder="Ex: WOO, Influence4You…"
                    required
                    className="w-full px-3 py-2.5 rounded-lg border border-gray-200 focus:outline-none focus:border-glowup-licorice text-sm"
                  />
                  <datalist id="agency-options">
                    {agencyOptions.map((a) => (
                      <option key={a.id} value={a.name} />
                    ))}
                  </datalist>
                  <p className="text-xs text-amber-700 mt-1">
                    L&apos;agence n&apos;est pas ce que le talent voit — le « Nom de la marque » ci-dessus reste obligatoire et distinct.
                  </p>
                </div>
              )}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">Langue du contact *</label>
                <div className="relative">
                  <select
                    name="contactLanguage"
                    value={formData.contactLanguage}
                    onChange={handleChange}
                    className="w-full px-3 pr-8 py-2.5 rounded-lg border border-gray-200 focus:outline-none focus:border-glowup-licorice appearance-none bg-white text-sm"
                  >
                    <option value="fr">Français</option>
                    <option value="en">Anglais</option>
                  </select>
                  <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 pointer-events-none" />
                </div>
              </div>
            </div>
          </div>

          {/* Source */}
          <div className="bg-white rounded-xl border border-gray-200 p-6">
            <h2 className="text-sm font-semibold text-gray-900 uppercase tracking-wider mb-4">Source</h2>
            <div className={`grid gap-3 ${isTM ? "grid-cols-1" : "grid-cols-2"}`}>
              <button
                type="button"
                onClick={() => setFormData((prev) => ({ ...prev, source: "INBOUND" }))}
                className={`p-4 rounded-lg border-2 transition-all text-left ${
                  formData.source === "INBOUND" ? "border-blue-500 bg-blue-50" : "border-gray-200 hover:border-gray-300"
                }`}
              >
                <div className="flex items-center gap-3">
                  <ArrowDownLeft className={`w-5 h-5 ${formData.source === "INBOUND" ? "text-blue-600" : "text-gray-400"}`} />
                  <div>
                    <p className={`font-medium ${formData.source === "INBOUND" ? "text-blue-700" : "text-gray-700"}`}>Inbound</p>
                    <p className="text-xs text-gray-500">La marque nous contacte</p>
                  </div>
                </div>
              </button>
              {!isTM && (
                <button
                  type="button"
                  onClick={() => setFormData((prev) => ({ ...prev, source: "OUTBOUND" }))}
                  className={`p-4 rounded-lg border-2 transition-all text-left ${
                    formData.source === "OUTBOUND" ? "border-green-500 bg-green-50" : "border-gray-200 hover:border-gray-300"
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <ArrowUpRight className={`w-5 h-5 ${formData.source === "OUTBOUND" ? "text-green-600" : "text-gray-400"}`} />
                    <div>
                      <p className={`font-medium ${formData.source === "OUTBOUND" ? "text-green-700" : "text-gray-700"}`}>Outbound</p>
                      <p className="text-xs text-gray-500">On démarche la marque</p>
                    </div>
                  </div>
                </button>
              )}
            </div>
            {isTM && (
              <p className="text-xs text-gray-500 mt-3 flex items-center gap-2">
                <span className="inline-block w-1.5 h-1.5 bg-blue-500 rounded-full" />
                En tant que Talent Manager, vous gérez uniquement les négociations entrantes (Inbound).
              </p>
            )}
          </div>

          {/* Livrables */}
          <div className="bg-white rounded-xl border border-gray-200 p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-semibold text-gray-900 uppercase tracking-wider flex items-center gap-2">
                <Package className="w-4 h-4" /> Livrables demandés
              </h2>
              <button type="button" onClick={addLivrable} className="flex items-center gap-1 text-sm text-glowup-licorice hover:text-glowup-rose">
                <Plus className="w-4 h-4" /> Ajouter
              </button>
            </div>
            <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
              <p className="text-xs font-medium text-slate-700">Votre proposition (TM)</p>
              <p className="text-xs text-slate-600 mt-0.5">
                Vous saisissez la <strong>proposition initiale</strong> : prix marque (ce qu’ils proposent) et prix souhaité (votre cible). La Head of Influence pourra ensuite saisir sa <strong>contre-proposition</strong> (Prix final accordé) avant de valider.
              </p>
            </div>

            <div className="space-y-6">
              {livrables.map((livrable) => (
                <div key={livrable.id} className="flex items-start gap-3 p-4 pb-6 bg-gray-50 rounded-lg">
                  <div className="grid flex-1 grid-cols-1 gap-3 sm:grid-cols-12">
                    <div className="sm:col-span-3">
                      <label className="block text-xs text-gray-500 mb-1">Type *</label>
                      <input
                        type="text"
                        list={`types-contenu-${livrable.id}`}
                        value={livrable.typeContenu}
                        onChange={(e) => updateLivrable(livrable.id, "typeContenu", e.target.value)}
                        placeholder="Choisir ou écrire..."
                        className="w-full px-2 py-2 rounded-lg border border-gray-200 text-sm focus:outline-none focus:border-glowup-rose focus:ring-1 focus:ring-glowup-rose/20"
                      />
                      <datalist id={`types-contenu-${livrable.id}`}>
                        {TYPES_CONTENU.map((type) => (
                          <option key={type.value} value={type.label} />
                        ))}
                      </datalist>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs text-gray-500 mb-1">Qté</label>
                      <input
                        type="number"
                        min="1"
                        value={livrable.quantite}
                        onChange={(e) => updateLivrable(livrable.id, "quantite", parseInt(e.target.value) || 1)}
                        className="w-full px-2 py-2 rounded-lg border border-gray-200 text-sm text-center"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs text-gray-500 mb-1">Notre prix €</label>
                      <div
                        className="w-full px-2 py-2 rounded-lg border border-gray-200 text-sm bg-gray-100 text-gray-700 font-medium"
                        title={livrable.typeContenu && getTarifRecommande(livrable.typeContenu) == null ? "Aucun tarif défini dans la grille pour ce type" : undefined}
                      >
                        {livrable.typeContenu
                          ? (getTarifRecommande(livrable.typeContenu) != null
                              ? formatMoney(getTarifRecommande(livrable.typeContenu)!)
                              : "—")
                          : "—"}
                      </div>
                      <p className="text-[10px] text-gray-400 mt-0.5">Grille DB</p>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs text-gray-500 mb-1">Prix marque € HT</label>
                      <input
                        type="number"
                        min="0"
                        value={livrable.prixDemande}
                        onChange={(e) => updateLivrable(livrable.id, "prixDemande", e.target.value)}
                        placeholder="Proposé"
                        className="w-full px-2 py-2 rounded-lg border border-gray-200 text-sm"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs text-gray-500 mb-1">Prix souhaité € HT</label>
                      {(() => {
                        const notrePrix = getTarifRecommande(livrable.typeContenu);
                        const prixSouhaiteNum = parseFloat(livrable.prixSouhaite) || 0;
                        const sousGrille = notrePrix != null && prixSouhaiteNum > 0 && prixSouhaiteNum < notrePrix;
                        const egalGrille = notrePrix != null && Math.abs(prixSouhaiteNum - notrePrix) < 0.01;
                        const inputBg = sousGrille ? "bg-orange-50 border-orange-300" : egalGrille ? "bg-green-50 border-green-200" : "bg-gray-50 border-gray-200";
                        return (
                          <>
                            <div className="relative">
                              <input
                                type="number"
                                min="0"
                                value={livrable.prixSouhaite}
                                onChange={(e) => updateLivrable(livrable.id, "prixSouhaite", e.target.value)}
                                placeholder="Votre cible de négociation"
                                className={`w-full px-2 py-2 rounded-lg border text-sm ${inputBg} ${sousGrille ? "text-orange-800" : ""}`}
                              />
                              {sousGrille && (
                                <span className="absolute right-2 top-1/2 -translate-y-1/2 text-orange-500" title="Prix inférieur à la grille">
                                  <AlertTriangle className="w-4 h-4" />
                                </span>
                              )}
                            </div>
                            <p className="text-[10px] text-gray-400 mt-0.5">Modifiez si vous acceptez un prix inférieur à la grille</p>
                            {livrable.typeContenu && getTarifRecommande(livrable.typeContenu) != null && (
                              <button
                                type="button"
                                onClick={() =>
                                  updateLivrable(
                                    livrable.id,
                                    "prixSouhaite",
                                    getTarifRecommande(livrable.typeContenu)!.toString()
                                  )
                                }
                                className="text-[10px] text-blue-600 hover:underline mt-0.5"
                              >
                                → Grille
                              </button>
                            )}
                          </>
                        );
                      })()}
                    </div>
                    <div className="col-span-1 flex items-end">
                      <button
                        type="button"
                        onClick={() => removeLivrable(livrable.id)}
                        disabled={livrables.length === 1}
                        className="p-2 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-lg disabled:opacity-30"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* Totaux */}
            {(totalDemande > 0 || totalSouhaite > 0 || livrables.some((l) => getTarifRecommande(l.typeContenu))) && (
              <div className="mt-4 pt-4 border-t border-gray-200 flex justify-end gap-6 flex-wrap">
                {livrables.some((l) => getTarifRecommande(l.typeContenu)) && (
                  <div className="text-right">
                    <p className="text-xs text-gray-500">Total notre prix (grille)</p>
                    <p className="text-lg font-semibold text-gray-600">
                      {formatMoney(
                        livrables.reduce(
                          (acc, l) => acc + (getTarifRecommande(l.typeContenu) || 0) * l.quantite,
                          0
                        )
                      )}
                    </p>
                  </div>
                )}
                <div className="text-right">
                  <p className="text-xs text-gray-500">Total prix marque</p>
                  <p className="text-lg font-semibold text-glowup-licorice">{formatMoney(totalDemande)}</p>
                </div>
                <div className="text-right">
                  <p className="text-xs text-gray-500">Total cible négo</p>
                  <p className="text-lg font-bold text-green-600">{formatMoney(totalSouhaite)}</p>
                </div>
              </div>
            )}
          </div>

          {/* Brief & Deadline */}
          <div className="bg-white rounded-xl border border-gray-200 p-6">
            <h2 className="text-sm font-semibold text-gray-900 uppercase tracking-wider mb-4 flex items-center gap-2">
              <FileText className="w-4 h-4" /> Brief & Deadline
            </h2>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">Brief / Contexte</label>
                <textarea
                  name="brief"
                  value={formData.brief}
                  onChange={handleChange}
                  rows={4}
                  placeholder="Ce que la marque souhaite, contexte de la demande..."
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 focus:outline-none focus:border-glowup-licorice text-sm resize-none"
                />
              </div>
              <div className="max-w-xs">
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  <Calendar className="w-4 h-4 inline mr-1" /> Date limite de réponse
                </label>
                <input
                  type="date"
                  name="dateDeadline"
                  value={formData.dateDeadline}
                  onChange={handleChange}
                  className="w-full px-3 py-2.5 rounded-lg border border-gray-200 focus:outline-none focus:border-glowup-licorice text-sm"
                />
              </div>
            </div>
          </div>

          {/* Actions */}
          <div className="flex items-center justify-end gap-3 pt-4">
            <Link href="/negociations" className="px-4 py-2.5 text-gray-600 hover:text-gray-800">Annuler</Link>
            <button
              type="button"
              onClick={(e) => handleSubmit(e, false)}
              disabled={loading}
              className="flex items-center gap-2 px-5 py-2.5 bg-gray-100 text-gray-700 font-medium rounded-lg hover:bg-gray-200 disabled:opacity-50"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              Enregistrer en brouillon
            </button>
            <button
              type="button"
              onClick={(e) => handleSubmit(e, true)}
              disabled={loading}
              className="flex items-center gap-2 px-5 py-2.5 bg-glowup-licorice text-white font-medium rounded-lg hover:bg-glowup-licorice/90 disabled:opacity-50"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              Soumettre pour validation
            </button>
          </div>
        </form>
      </div>
    </>
  );
}
