"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { GlowUpLogo, GlowUpIcon } from "@/components/ui/logo";
import {
  LayoutDashboard,
  Users,
  Building2,
  Handshake,
  FileText,
  Settings,
  TrendingUp,
  ChevronLeft,
  ChevronRight,
  Bell,
  DollarSign,
  Banknote,
  UserCog,
  Gift,
  Lock,
  Target,
  UserCheck,
  Scale,
  Briefcase,
  Mail,
  AlertTriangle,
  BadgeDollarSign,
  BarChart3,
  Calculator,
  Repeat,
  Camera,
  Sparkles,
  Link2,
  Gauge,
  Layers,
  Compass,
  FileSignature,
  ListTodo,
  CalendarDays,
} from "lucide-react";
import { useState, useEffect } from "react";
import { canAccessFashionWeek } from "@/lib/fw-access";
import { canAccessBrandSimulator } from "@/lib/brand-simulator-access";
import {
  isDecisionCenterEmail,
  isDecisionCenterEnabled,
} from "@/lib/decision-center/constants";

// Définition des accès par rôle
const menuItems = [
  {
    label: "Dashboard",
    href: "/dashboard",
    icon: LayoutDashboard,
    roles: [
      "ADMIN",
      "HEAD_OF",
      "HEAD_OF_INFLUENCE",
      "HEAD_OF_SALES",
      "TM",
      "CM",
      "TALENT",
      "CASTING_MANAGER",
    ],
  },
  {
    label: "Rédacteur de mails",
    href: "/admin/mailer",
    icon: Mail,
    roles: [
      "ADMIN",
      "CASTING_MANAGER",
      "HEAD_OF_SALES",
      "HEAD_OF",
      "HEAD_OF_INFLUENCE",
      "TM",
      "CM",
    ],
  },
  {
    label: "Outreach Clients",
    href: "/outreach",
    icon: Repeat,
    roles: ["CASTING_MANAGER", "ADMIN"],
  },
  {
    label: "Enrichissement",
    href: "/enrichissement",
    icon: Mail,
    roles: ["CASTING_MANAGER", "ADMIN"],
  },
  {
    label: "Prospection Agences",
    href: "/agency-outreach",
    icon: Building2,
    roles: ["HEAD_OF_SALES", "ADMIN"],
  },
  {
    label: "CRM Agences",
    href: "/partners",
    icon: Briefcase,
    roles: ["HEAD_OF_SALES", "ADMIN"],
  },
  {
    label: "Réponses IA",
    href: "/sales-reply",
    icon: Sparkles,
    roles: ["HEAD_OF_SALES", "ADMIN"],
  },
  {
    label: "Missions Strategy",
    href: "/casting-outreach/missions",
    icon: Target,
    roles: ["ADMIN"],
  },
  {
    label: "Cannes 2026",
    href: "/cannes-2026",
    icon: Briefcase,
    roles: ["ADMIN", "STRATEGY_PLANNER", "HEAD_OF_INFLUENCE", "HEAD_OF_SALES", "COIFFEUR"],
  },
  {
    label: "Cannes Partenaires",
    href: "/cannes-partenaires",
    icon: Target,
    roles: ["ADMIN", "STRATEGY_PLANNER"],
  },
  // Deux produits distincts — ne pas mélanger :
  // 1) Pipeline Casting = kanban missions / cartes prospection (existant)
  // 2) Projets outreach talent = brief projet → marques → rédaction → Leyna (nouveau)
  {
    label: "Pipeline Casting",
    href: "/strategy/projet-individuel-talent/pipeline",
    icon: Layers,
    roles: [
      "CASTING_MANAGER",
      "HEAD_OF_SALES",
      "STRATEGY_PLANNER",
      "ADMIN",
      "HEAD_OF",
    ],
  },
  {
    label: "Simulateur marque",
    href: "/strategy/projet-individuel-talent/simulateur-marque",
    icon: Sparkles,
    // Visible ADMIN via menu général ; Inès via layout STRATEGY_PLANNER (gate email)
    roles: ["ADMIN"],
  },
  {
    label: "Projets outreach talent",
    href: "/projets-outreach",
    icon: Compass,
    roles: [
      "STRATEGY_PLANNER",
      "CASTING_MANAGER",
      "HEAD_OF_SALES",
      "BUSINESS_DEVELOPER",
      "ADMIN",
      "TM",
      "CM",
    ],
  },
  {
    label: "CRM Hôtels / Prestas",
    href: "/prestataires",
    icon: Briefcase,
    roles: [],
  },
  {
    label: "Inbound 📬",
    href: "/inbound",
    icon: Mail,
    roles: ["CASTING_MANAGER", "HEAD_OF_SALES", "ADMIN"],
  },
  {
    label: "Mails Casting envoyés",
    href: "/casting-mails-sent",
    icon: Mail,
    roles: ["HEAD_OF_SALES", "ADMIN", "CASTING_MANAGER"],
  },
  {
    label: "Demandes Entrantes",
    href: "/demandes-entrantes",
    icon: Mail,
    roles: ["CASTING_MANAGER", "ADMIN"],
  },
  {
    label: "Notifications",
    href: "/notifications",
    icon: Bell,
    roles: [
      "ADMIN",
      "HEAD_OF",
      "HEAD_OF_SALES",
      "BUSINESS_DEVELOPER",
      "TM",
      "CM",
      "TALENT",
    ],
  },
  {
    label: "Talents",
    href: "/talents",
    icon: Users,
    roles: [
      "ADMIN",
      "HEAD_OF",
      "HEAD_OF_INFLUENCE",
      "HEAD_OF_SALES",
      "BUSINESS_DEVELOPER",
      "TM",
      "ASSISTANTE_TM",
      "CM",
      "CASTING_MANAGER",
      "STRATEGY_PLANNER",
    ],
  },
  {
    label: "Utilisateurs",
    href: "/users",
    icon: UserCog,
    roles: ["ADMIN", "HEAD_OF", "HEAD_OF_SALES"],
  },
  {
    label: "Marques",
    href: "/marques",
    icon: Building2,
    roles: [
      "ADMIN",
      "HEAD_OF",
      "HEAD_OF_SALES",
      "BUSINESS_DEVELOPER",
      "CM",
      "STRATEGY_PLANNER",
    ],
  },
  {
    label: "Collaborations",
    href: "/collaborations",
    icon: Handshake,
    roles: [
      "ADMIN",
      "HEAD_OF",
      "HEAD_OF_INFLUENCE",
      "HEAD_OF_SALES",
      "BUSINESS_DEVELOPER",
      "TM",
      "CM",
      "TALENT",
    ],
  },
  {
    label: "Négociations",
    href: "/negociations",
    icon: TrendingUp,
    roles: ["ADMIN", "HEAD_OF", "HEAD_OF_INFLUENCE", "TM"],
  },
  {
    label: "Simulateur EMV",
    href: "/simulateur-emv",
    icon: Gauge,
    roles: [
      "ADMIN",
      "HEAD_OF",
      "HEAD_OF_INFLUENCE",
      "HEAD_OF_SALES",
      "BUSINESS_DEVELOPER",
      "TM",
      "ASSISTANTE_TM",
      "STRATEGY_PLANNER",
      "JURISTE",
    ],
  },
  {
    label: "Cessions (confidentiel)",
    href: "/simulateur-cessions",
    icon: Scale,
    roles: [
      "ADMIN",
      "HEAD_OF",
      "HEAD_OF_INFLUENCE",
      "HEAD_OF_SALES",
      "BUSINESS_DEVELOPER",
      "TM",
      "STRATEGY_PLANNER",
      "JURISTE",
    ],
  },
  {
    label: "Confirmations",
    href: "/confirmations",
    icon: Link2,
    roles: ["ADMIN"],
  },
  {
    label: "Prospection",
    href: "/prospection",
    icon: Target,
    roles: ["ADMIN", "HEAD_OF", "HEAD_OF_INFLUENCE", "TM"],
  },
  {
    label: "Primes",
    href: "/primes",
    icon: BadgeDollarSign,
    roles: ["HEAD_OF_INFLUENCE", "HEAD_OF"],
  },
  {
    label: "Primes mensuels",
    href: "/admin/primes",
    icon: BadgeDollarSign,
    roles: ["ADMIN"],
  },
  {
    label: "Récap salaire",
    href: "/admin/recap-salaire",
    icon: BadgeDollarSign,
    roles: ["ADMIN"],
  },
  {
    label: "Gifts",
    href: "/gifts",
    icon: Gift,
    roles: [
      "ADMIN",
      "HEAD_OF",
      "HEAD_OF_INFLUENCE",
      "HEAD_OF_SALES",
      "BUSINESS_DEVELOPER",
      "TM",
      "CM",
      "ASSISTANTE_TM",
    ],
  },
  {
    label: "Stats activations",
    href: "/activation-stats",
    icon: BarChart3,
    roles: ["ADMIN", "HEAD_OF", "HEAD_OF_INFLUENCE", "HEAD_OF_SALES", "TM", "CM"],
  },
  {
    label: "Photos d'événements",
    href: "/evenements-photos",
    icon: Camera,
    roles: ["ADMIN"],
  },
  {
    label: "Signatures",
    href: "/signatures",
    icon: FileSignature,
    roles: ["ADMIN"],
  },
  {
    label: "Factures & Devis",
    href: "/factures",
    icon: FileText,
    roles: ["ADMIN", "HEAD_OF", "HEAD_OF_SALES", "BUSINESS_DEVELOPER", "CM"],
  },
  {
    label: "Finance",
    href: "/finance",
    icon: DollarSign,
    roles: ["ADMIN"],
  },
  {
    label: "Objectifs",
    href: "/objectifs",
    icon: Target,
    roles: ["ADMIN"],
  },
  {
    label: "Délégations",
    href: "/admin/delegations",
    icon: UserCheck,
    roles: ["ADMIN", "HEAD_OF_INFLUENCE"],
  },
  {
    label: "Réconciliation",
    href: "/reconciliation",
    icon: Banknote,
    roles: ["ADMIN"], // ADMIN uniquement - Qonto
  },
  {
    label: "Comptabilité",
    href: "/comptable",
    icon: Calculator,
    roles: ["ADMIN"], // Espace expert-comptable (ADMIN + COMPTABLE)
  },
  {
    label: "Hub",
    href: "/hub",
    icon: ListTodo,
    roles: ["ADMIN"],
  },
  {
    label: "RH Glow Up",
    href: "/rh/espace",
    icon: CalendarDays,
    // Salariés Glow Up — hors TALENT, JURISTE, COMPTABLE
    roles: [
      "ADMIN",
      "HEAD_OF",
      "HEAD_OF_INFLUENCE",
      "HEAD_OF_SALES",
      "BUSINESS_DEVELOPER",
      "TM",
      "ASSISTANTE_TM",
      "CM",
      "CASTING_MANAGER",
      "COMMUNITY_MANAGER",
      "STRATEGY_PLANNER",
      "COIFFEUR",
    ],
  },
  {
    label: "Dossiers",
    href: "/dossiers",
    icon: FileText,
    roles: ["ADMIN"], // ADMIN uniquement
  },
  {
    label: "HubSpot",
    href: "/presskit-dashboard",
    icon: FileText,
    roles: ["ADMIN", "HEAD_OF", "HEAD_OF_SALES"],
  },
  {
    label: "Paramètres",
    href: "/settings",
    icon: Settings,
    roles: ["ADMIN"],
  },
];

function daysSince(dateStr: string): number {
  const diff = Date.now() - new Date(dateStr).getTime();
  return Math.floor(diff / (1000 * 60 * 60 * 24));
}

export function Sidebar({
  crmLocked = false,
  pendingNomCampagne = 0,
}: {
  crmLocked?: boolean;
  pendingNomCampagne?: number;
}) {
  const pathname = usePathname();
  const { data: session } = useSession();
  const [collapsed, setCollapsed] = useState(false);
  const [effectiveRole, setEffectiveRole] = useState<string | null>(null);
  const [hasAbsence, setHasAbsence] = useState(false);
  const [hasMissingDelegations, setHasMissingDelegations] = useState(false);
  const [delegationsRecues, setDelegationsRecues] = useState<any[]>([]);
  const [inboundNewCount, setInboundNewCount] = useState(0);

  useEffect(() => {
    fetch("/api/auth/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => data?.role && setEffectiveRole(data.role))
      .catch(() => {});
  }, []);

  // Rôle effectif (prise en compte de l'impersonation admin)
  const userRole = effectiveRole ?? (session?.user as { role?: string })?.role ?? "TALENT";
  const userEmail = (session?.user as { email?: string } | undefined)?.email ?? "";
  const showFashionWeek = canAccessFashionWeek(userRole, userEmail);
  const showBrandSimulator = canAccessBrandSimulator(userRole, userEmail);
  const showDecisionCenter =
    isDecisionCenterEnabled() && isDecisionCenterEmail(userEmail);

  const fashionWeekItem = {
    label: "Fashion Week",
    href: "/strategy/projets/fashion-week",
    icon: Sparkles,
    roles: ["STRATEGY_PLANNER", "ADMIN"],
  } as (typeof menuItems)[number];

  // Délégations reçues pour indicateur "Mode Relai"
  useEffect(() => {
    if (userRole !== "TM" && userRole !== "HEAD_OF_INFLUENCE") return;
    const fetchDelegationsRecues = async () => {
      try {
        const res = await fetch("/api/delegations/mes-delegations-recues");
        if (!res.ok) {
          setDelegationsRecues([]);
          return;
        }
        const json = await res.json();
        setDelegationsRecues(json.delegations || []);
      } catch {
        setDelegationsRecues([]);
      }
    };
    fetchDelegationsRecues();
  }, [userRole]);

  useEffect(() => {
    if (!["CASTING_MANAGER", "HEAD_OF_SALES", "ADMIN"].includes(userRole)) return;
    let cancelled = false;
    const loadInboundCount = async () => {
      try {
        const res = await fetch("/api/inbound/opportunities?status=NEW&countOnly=1", {
          credentials: "include",
        });
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled) setInboundNewCount(Number(data.count) || 0);
      } catch {
        if (!cancelled) setInboundNewCount(0);
      }
    };
    void loadInboundCount();
    const interval = setInterval(loadInboundCount, 60000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [userRole]);

  useEffect(() => {
    if (userRole !== "TM" && userRole !== "HEAD_OF_INFLUENCE") return;
    const fetchDelegations = async () => {
      try {
        const [delegRes, talentsRes] = await Promise.all([
          fetch("/api/delegations/mes-delegations-emises"),
          fetch("/api/talents"),
        ]);
        if (!delegRes.ok) {
          setHasAbsence(false);
          setHasMissingDelegations(false);
          return;
        }
        const dJson = await delegRes.json();
        const delegations = (dJson.delegations || []) as any[];
        const hasAny = delegations.some((d: any) => {
          if (d.actif) return true;
          if (!d.updatedAt) return false;
          return daysSince(d.updatedAt) <= 7;
        });
        setHasAbsence(hasAny);

        if (!talentsRes.ok || !session?.user) {
          setHasMissingDelegations(false);
          return;
        }
        const tJson = await talentsRes.json();
        const meId = (session.user as { id?: string }).id;
        const talents = (Array.isArray(tJson) ? tJson : tJson.talents || []) as any[];
        const talentsPropres = talents.filter(
          (t) => t.managerId === meId && !t.isArchived
        );
        // Seules les délégations actives couvrent une absence : une délégation
        // terminée ne doit pas faire croire que le talent est encore relayé.
        const delegTalentIds = new Set(
          delegations.filter((d) => d.actif).map((d) => d.talent.id)
        );
        const nonDelegues = talentsPropres.filter(
          (t: any) => !delegTalentIds.has(t.id)
        );
        setHasMissingDelegations(nonDelegues.length > 0);
      } catch {
        setHasAbsence(false);
        setHasMissingDelegations(false);
      }
    };
    fetchDelegations();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userRole]);

  // Assistante TM : menu réduit — Talents + Collaborations + Gifts + EMV + RH
  if (userRole === "ASSISTANTE_TM") {
    return (
      <aside
        className={`fixed left-0 top-0 h-screen bg-white border-r border-gray-200 transition-all duration-300 z-40 flex flex-col ${
          collapsed ? "w-20" : "w-64"
        }`}
      >
        <div className="h-16 flex-shrink-0 flex items-center justify-between px-4 border-b border-gray-100">
          {collapsed ? (
            <GlowUpIcon className="h-8 w-auto mx-auto" variant="dark" />
          ) : (
            <GlowUpLogo className="h-8 w-auto" variant="dark" />
          )}
        </div>
        <nav className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain p-4 space-y-1">
          <Link
            href="/talents"
            className={`flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all duration-200 group ${
              pathname === "/talents" || pathname?.startsWith("/talents/")
                ? "bg-glowup-rose text-white"
                : "text-gray-600 hover:bg-glowup-lace hover:text-glowup-licorice"
            }`}
          >
            <Users
              className={`w-5 h-5 flex-shrink-0 ${
                pathname === "/talents" || pathname?.startsWith("/talents/")
                  ? "text-white"
                  : "text-gray-400 group-hover:text-glowup-rose"
              }`}
            />
            {!collapsed && <span className="font-medium text-sm">Talents</span>}
          </Link>
          <Link
            href="/collaborations"
            className={`flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all duration-200 group ${
              pathname === "/collaborations" || pathname?.startsWith("/collaborations/")
                ? "bg-glowup-rose text-white"
                : "text-gray-600 hover:bg-glowup-lace hover:text-glowup-licorice"
            }`}
          >
            <Handshake
              className={`w-5 h-5 flex-shrink-0 ${
                pathname === "/collaborations" || pathname?.startsWith("/collaborations/")
                  ? "text-white"
                  : "text-gray-400 group-hover:text-glowup-rose"
              }`}
            />
            {!collapsed && <span className="font-medium text-sm">Collaborations</span>}
          </Link>
          <Link
            href="/gifts"
            className={`flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all duration-200 group ${
              pathname === "/gifts" || pathname?.startsWith("/gifts/")
                ? "bg-glowup-rose text-white"
                : "text-gray-600 hover:bg-glowup-lace hover:text-glowup-licorice"
            }`}
          >
            <Gift
              className={`w-5 h-5 flex-shrink-0 ${
                pathname === "/gifts" || pathname?.startsWith("/gifts/")
                  ? "text-white"
                  : "text-gray-400 group-hover:text-glowup-rose"
              }`}
            />
            {!collapsed && <span className="font-medium text-sm">Gifts</span>}
          </Link>
          <Link
            href="/simulateur-emv"
            className={`flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all duration-200 group ${
              pathname === "/simulateur-emv" || pathname?.startsWith("/simulateur-emv/")
                ? "bg-glowup-rose text-white"
                : "text-gray-600 hover:bg-glowup-lace hover:text-glowup-licorice"
            }`}
          >
            <Gauge
              className={`w-5 h-5 flex-shrink-0 ${
                pathname === "/simulateur-emv" || pathname?.startsWith("/simulateur-emv/")
                  ? "text-white"
                  : "text-gray-400 group-hover:text-glowup-rose"
              }`}
            />
            {!collapsed && <span className="font-medium text-sm">Simulateur EMV</span>}
          </Link>
          <Link
            href="/rh/espace"
            className={`flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all duration-200 group ${
              pathname === "/rh/espace" || pathname?.startsWith("/rh/")
                ? "bg-glowup-rose text-white"
                : "text-gray-600 hover:bg-glowup-lace hover:text-glowup-licorice"
            }`}
          >
            <CalendarDays
              className={`w-5 h-5 flex-shrink-0 ${
                pathname === "/rh/espace" || pathname?.startsWith("/rh/")
                  ? "text-white"
                  : "text-gray-400 group-hover:text-glowup-rose"
              }`}
            />
            {!collapsed && <span className="font-medium text-sm">RH Glow Up</span>}
          </Link>
        </nav>
        <div className="flex-shrink-0 relative border-t border-gray-100 pb-12">
          {!collapsed && (
            <div className="px-4 pt-3">
              <div className="px-3 py-2 bg-gray-50 rounded-lg">
                <p className="text-xs text-gray-500">Connecté en tant que</p>
                <p className="text-sm font-medium text-glowup-licorice">{getRoleName(userRole)}</p>
              </div>
            </div>
          )}
          <button
            onClick={() => setCollapsed(!collapsed)}
            className="absolute bottom-4 right-0 translate-x-1/2 bg-white border border-gray-200 rounded-full p-1.5 shadow-sm hover:bg-glowup-lace transition-colors"
          >
            {collapsed ? (
              <ChevronRight className="w-4 h-4 text-gray-600" />
            ) : (
              <ChevronLeft className="w-4 h-4 text-gray-600" />
            )}
          </button>
        </div>
      </aside>
    );
  }

  // Espace juriste : menu réduit
  if (userRole === "JURISTE") {
    return (
      <aside
        className={`fixed left-0 top-0 h-screen bg-white border-r border-gray-200 transition-all duration-300 z-40 flex flex-col ${
          collapsed ? "w-20" : "w-64"
        }`}
      >
        <div className="h-16 flex-shrink-0 flex items-center justify-between px-4 border-b border-gray-100">
          {collapsed ? (
            <GlowUpIcon className="h-8 w-auto mx-auto" variant="dark" />
          ) : (
            <GlowUpLogo className="h-8 w-auto" variant="dark" />
          )}
        </div>
        <nav className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain p-4 space-y-1">
          <Link
            href="/juriste"
            className={`flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all duration-200 group ${
              pathname === "/juriste" || pathname?.startsWith("/juriste/")
                ? "bg-glowup-rose text-white"
                : "text-gray-600 hover:bg-glowup-lace hover:text-glowup-licorice"
            }`}
          >
            <Scale
              className={`w-5 h-5 flex-shrink-0 ${
                pathname === "/juriste" || pathname?.startsWith("/juriste/")
                  ? "text-white"
                  : "text-gray-400 group-hover:text-glowup-rose"
              }`}
            />
            {!collapsed && <span className="font-medium text-sm">Contrats à relire</span>}
          </Link>
        </nav>
        <div className="flex-shrink-0 relative border-t border-gray-100 pb-12">
          {!collapsed && (
            <div className="px-4 pt-3">
              <div className="px-3 py-2 bg-gray-50 rounded-lg">
                <p className="text-xs text-gray-500">Connecté en tant que</p>
                <p className="text-sm font-medium text-glowup-licorice">{getRoleName(userRole)}</p>
              </div>
            </div>
          )}
          <button
            onClick={() => setCollapsed(!collapsed)}
            className="absolute bottom-4 right-0 translate-x-1/2 bg-white border border-gray-200 rounded-full p-1.5 shadow-sm hover:bg-glowup-lace transition-colors"
          >
            {collapsed ? (
              <ChevronRight className="w-4 h-4 text-gray-600" />
            ) : (
              <ChevronLeft className="w-4 h-4 text-gray-600" />
            )}
          </button>
        </div>
      </aside>
    );
  }

  // Filtrer les menus selon le rôle
  const filteredMenuItems = crmLocked
    ? [
        {
          label: "Rattrapage marques",
          href: "/collaborations/rattrapage-marques",
          icon: AlertTriangle,
          roles: ["TM", "HEAD_OF_SALES"],
        } as (typeof menuItems)[number],
      ]
    : userRole === "STRATEGY_PLANNER"
      ? [
          {
            label: "Talents",
            href: "/talents",
            icon: Users,
            roles: ["STRATEGY_PLANNER", "ADMIN"],
          } as (typeof menuItems)[number],
          {
            label: "Marques",
            href: "/marques",
            icon: Building2,
            roles: ["STRATEGY_PLANNER", "ADMIN"],
          } as (typeof menuItems)[number],
          {
            label: "Collaborations",
            href: "/collaborations",
            icon: Handshake,
            roles: ["STRATEGY_PLANNER", "ADMIN"],
          } as (typeof menuItems)[number],
          {
            label: "Cessions (confidentiel)",
            href: "/simulateur-cessions",
            icon: Scale,
            roles: ["STRATEGY_PLANNER", "ADMIN"],
          } as (typeof menuItems)[number],
          {
            label: "Villa Cannes 2026",
            href: "/strategy/projets/villa-cannes",
            icon: Briefcase,
            roles: ["STRATEGY_PLANNER", "ADMIN"],
          } as (typeof menuItems)[number],
          {
            label: "Ski Trip 2027",
            href: "/strategy/projets/ski-trip",
            icon: Briefcase,
            roles: ["STRATEGY_PLANNER", "ADMIN"],
          } as (typeof menuItems)[number],
          ...(showFashionWeek ? [fashionWeekItem] : []),
          {
            label: "Coachella 2026",
            href: "/strategy/projets/coachella-2026",
            icon: Briefcase,
            roles: ["STRATEGY_PLANNER", "ADMIN"],
          } as (typeof menuItems)[number],
          {
            label: "Ynov Campus",
            href: "/strategy/projets/ynov-campus",
            icon: Briefcase,
            roles: ["STRATEGY_PLANNER", "ADMIN"],
          } as (typeof menuItems)[number],
          {
            label: "Sélection dîner",
            href: "/strategy/projets/villa-cannes/dinner-selection",
            icon: Users,
            roles: ["STRATEGY_PLANNER", "ADMIN"],
          } as (typeof menuItems)[number],
          {
            label: "Pipeline Casting",
            href: "/strategy/projet-individuel-talent/pipeline",
            icon: Layers,
            roles: ["STRATEGY_PLANNER", "ADMIN"],
          } as (typeof menuItems)[number],
          ...(showBrandSimulator
            ? [
                {
                  label: "Simulateur marque",
                  href: "/strategy/projet-individuel-talent/simulateur-marque",
                  icon: Sparkles,
                  roles: ["STRATEGY_PLANNER", "ADMIN"],
                } as (typeof menuItems)[number],
              ]
            : []),
          {
            label: "Missions Casting (création)",
            href: "/strategy/projet-individuel-talent",
            icon: Mail,
            roles: ["STRATEGY_PLANNER", "ADMIN"],
          } as (typeof menuItems)[number],
          {
            label: "Projets outreach talent",
            href: "/projets-outreach",
            icon: Compass,
            roles: ["STRATEGY_PLANNER", "ADMIN"],
          } as (typeof menuItems)[number],
          {
            label: "Cannes 2026",
            href: "/cannes-2026",
            icon: Briefcase,
            roles: ["STRATEGY_PLANNER", "ADMIN"],
          } as (typeof menuItems)[number],
          {
            label: "Cannes Partenaires",
            href: "/cannes-partenaires",
            icon: Target,
            roles: ["STRATEGY_PLANNER", "ADMIN"],
          } as (typeof menuItems)[number],
          {
            label: "RH Glow Up",
            href: "/rh/espace",
            icon: CalendarDays,
            roles: ["STRATEGY_PLANNER", "ADMIN"],
          } as (typeof menuItems)[number],
        ]
      : menuItems
          .filter((item) => item.roles.includes(userRole))
          .flatMap((item) => {
            // Account Manager : dashboard + rédacteur dans leur espace /account-manager
            if (userRole === "CM" && item.href === "/dashboard") {
              return [{ ...item, href: "/account-manager" }];
            }
            if (userRole === "CM" && item.href === "/admin/mailer") {
              return [{ ...item, href: "/account-manager/mailer" }];
            }
            if (showFashionWeek && item.href === "/cannes-2026") {
              return [item, fashionWeekItem];
            }
            return [item];
          })
          .concat(
            (userRole === "TM" || userRole === "HEAD_OF_INFLUENCE") && hasAbsence
              ? [
                  {
                    label: "Mon absence",
                    href: "/mon-absence",
                    icon: UserCog,
                    roles: ["TM", "HEAD_OF_INFLUENCE"],
                  } as (typeof menuItems)[number],
                ]
              : []
          );

  const decisionCenterItem = {
    label: "Decision Center",
    href: "/decision-center",
    icon: Compass,
    roles: ["ADMIN", "HEAD_OF_SALES"],
  } as (typeof menuItems)[number];

  const navItems = showDecisionCenter
    ? [decisionCenterItem, ...filteredMenuItems]
    : filteredMenuItems;

  return (
    <aside
      className={`fixed left-0 top-0 h-screen bg-white border-r border-gray-200 transition-all duration-300 z-40 flex flex-col ${
        collapsed ? "w-20" : "w-64"
      }`}
    >
      {/* Logo */}
      <div className="h-16 flex-shrink-0 flex items-center justify-between px-4 border-b border-gray-100">
        {collapsed ? (
          <GlowUpIcon className="h-8 w-auto mx-auto" variant="dark" />
        ) : (
          <GlowUpLogo className="h-8 w-auto" variant="dark" />
        )}
      </div>

      {/* Indicateur permanent Mode Relai */}
      {(userRole === "TM" || userRole === "HEAD_OF_INFLUENCE") &&
        delegationsRecues.length > 0 && !collapsed && (
          <div
            className="flex-shrink-0 mx-3 mt-3 mb-1 rounded-xl px-3 py-2.5"
            style={{
              background: "rgba(200,242,133,0.1)",
              border: "1px solid rgba(200,242,133,0.2)",
            }}
          >
            <div className="flex items-center gap-2">
              <span className="relative flex h-2 w-2">
                <span
                  className="animate-ping absolute inline-flex h-full w-full rounded-full opacity-75"
                  style={{ background: "#C8F285" }}
                />
                <span
                  className="relative inline-flex rounded-full h-2 w-2"
                  style={{ background: "#C8F285" }}
                />
              </span>
              <span
                className="text-xs font-medium"
                style={{ color: "#C8F285", fontFamily: "Switzer, sans-serif" }}
              >
                Mode Relai · {delegationsRecues.length} talent
                {delegationsRecues.length > 1 ? "s" : ""}
              </span>
            </div>
          </div>
        )}

      {/* Menu — zone scrollable sur petits écrans / nombreux items */}
      <nav className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain p-4 space-y-1">
        {userRole === "STRATEGY_PLANNER" && !collapsed && (
          <div className="px-3 pt-1 pb-2">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
              Projet
            </p>
          </div>
        )}
        {navItems.map((item) => {
          const isActive = pathname === item.href || pathname?.startsWith(item.href + "/");
          const Icon = item.icon;

          return (
            <Link
              key={item.href}
              href={item.href}
              className={`flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all duration-200 group ${
                isActive
                  ? "bg-glowup-rose text-white"
                  : "text-gray-600 hover:bg-glowup-lace hover:text-glowup-licorice"
              } ${userRole === "STRATEGY_PLANNER" && !collapsed ? "ml-3" : ""}`}
            >
              <Icon
                className={`w-5 h-5 flex-shrink-0 ${
                  isActive ? "text-white" : "text-gray-400 group-hover:text-glowup-rose"
                }`}
              />
              {!collapsed && (
                <span className="font-medium text-sm flex items-center gap-2">
                  {item.label}
                  {item.href === "/collaborations/rattrapage-marques" &&
                    pendingNomCampagne > 0 && (
                    <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                      {pendingNomCampagne}
                    </span>
                  )}
                  {item.href === "/inbound" && inboundNewCount > 0 && (
                    <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-[#C08B8B] px-1.5 py-0.5 text-[10px] font-semibold text-white">
                      {inboundNewCount}
                    </span>
                  )}
                  {item.href === "/mon-absence" && hasMissingDelegations && (
                    <span className="inline-flex h-2 w-2 rounded-full bg-orange-400" />
                  )}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      {/* Pied de sidebar : rôle + bouton replier (hors zone scroll) */}
      <div className="flex-shrink-0 relative border-t border-gray-100 pb-12">
        {!collapsed && (
          <div className="px-4 pt-3">
            <div className="px-3 py-2 bg-gray-50 rounded-lg">
              <p className="text-xs text-gray-500">Connecté en tant que</p>
              <p className="text-sm font-medium text-glowup-licorice">{getRoleName(userRole)}</p>
            </div>
          </div>
        )}
        <button
          onClick={() => setCollapsed(!collapsed)}
          className="absolute bottom-4 right-0 translate-x-1/2 bg-white border border-gray-200 rounded-full p-1.5 shadow-sm hover:bg-glowup-lace transition-colors"
          aria-label={collapsed ? "Déplier le menu" : "Replier le menu"}
        >
          {collapsed ? (
            <ChevronRight className="w-4 h-4 text-gray-600" />
          ) : (
            <ChevronLeft className="w-4 h-4 text-gray-600" />
          )}
        </button>
      </div>
    </aside>
  );
}

// Helper pour afficher le nom du rôle
function getRoleName(role: string): string {
  const roleNames: Record<string, string> = {
    ADMIN: "Administrateur",
    HEAD_OF: "Head of Influence",
    HEAD_OF_INFLUENCE: "Head of Influence",
    HEAD_OF_SALES: "Head of Sales",
    BUSINESS_DEVELOPER: "Business Developer",
    TM: "Talent Manager",
    CM: "Account Manager",
    COMMUNITY_MANAGER: "Community Manager",
    TALENT: "Talent",
    JURISTE: "Juriste",
    STRATEGY_PLANNER: "Strategy Planner",
    CASTING_MANAGER: "Casting Manager",
    ASSISTANTE_TM: "Assistante TM",
    COIFFEUR: "Coiffeur",
    COMPTABLE: "Expert-Comptable",
  };
  return roleNames[role] || role;
}