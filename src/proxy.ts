import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { readSessionToken } from "@/lib/readSessionToken";
import {
  isDecisionCenterEmail,
  isDecisionCenterEnabled,
} from "@/lib/decision-center/constants";
import {
  canAccessCartoAiPipeline,
  isCartoAiPipelineEnabled,
} from "@/lib/carto-ai/constants";
import { isNomCampagneGateEnabled } from "@/lib/nom-campagne-gate-paths";
import { canViewAllTalentCollabs } from "@/lib/collab-viewer-access";
import { isMarqueCrmReadOnly } from "@/lib/marque-crm-access";
import { trackStaffActivityFromProxy } from "@/lib/activity-track-proxy";
import {
  BD_HOME_PATH,
  isBusinessDeveloperPathAllowed,
} from "@/lib/business-developer";
import { CUSTOM_KIT_HTML } from "@/lib/custom-kit-media";

const NOINDEX_HEADER = "noindex, nofollow, noarchive, nosnippet, noimageindex";

const GOOGLE_CRAWLER_UA =
  /\b(?:Googlebot|AdsBot-Google|Mediapartners-Google|Google-InspectionTool|FeedFetcher-Google|GoogleProducer)\b/i;

const SEARCH_ENGINE_CRAWLER_UA =
  /\b(?:Googlebot|AdsBot-Google|Mediapartners-Google|Google-InspectionTool|FeedFetcher-Google|GoogleProducer|bingbot|BingPreview|msnbot|DuckDuckBot|DuckDuckGo-Favicons-Bot|Baiduspider|YandexBot|YandexImages|YandexMobileBot|Sogou|Exabot|Applebot|ia_archiver|SeznamBot|Qwantify|PetalBot|Bytespider)\b/i;

/** Routes publiques sans session (hors middleware auth historique). */
const PUBLIC_NO_AUTH_PATHS = [
  /^\/login$/,
  /^\/$/,
  /^\/book\//,
  /^\/p\//,
  /^\/talentbook(\/|$)/,
  /^\/dinner-client\//,
  /^\/confirmation\//,
  /^\/talent-demo$/,
  /^\/api\/auth\//,
];

function withNoIndex(response: NextResponse): NextResponse {
  response.headers.set("X-Robots-Tag", NOINDEX_HEADER);
  return response;
}

function isPublicNoAuthPath(pathname: string): boolean {
  return PUBLIC_NO_AUTH_PATHS.some((pattern) => pattern.test(pathname));
}

/**
 * Proxy (ex-middleware) de sécurisation : les routes "outils internes" ne sont accessibles qu'aux utilisateurs connectés.
 * Les routes non matchées historiquement (/, /login, /partners/[slug], /book/*, etc.) restent publiques.
 * Les webhooks externes (/api/webhooks/*) sont exclus : pas d'auth requise (DocuSeal, etc.).
 *
 * Anti-indexation : blocage Googlebot site-wide + X-Robots-Tag sur toutes les réponses.
 */
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const ua = request.headers.get("user-agent") ?? "";

  // Blocage Google sur l'ensemble de la plateforme
  if (GOOGLE_CRAWLER_UA.test(ua)) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  /** Page + APIs réservation coiffeur : ouvertes sans session. */
  if (
    pathname === "/r/cannes-coiffeur" ||
    pathname.startsWith("/api/pub/cannes-coiffeur") ||
    pathname === "/r/cannes-villa-tv" ||
    pathname === "/r/cannes-villa-tv/agenda" ||
    pathname.startsWith("/api/pub/cannes-villa-tv") ||
    pathname.startsWith("/r/activations/") ||
    pathname.startsWith("/api/pub/activation-stats/")
  ) {
    return withNoIndex(NextResponse.next());
  }

  /**
   * Pages publiques confidentielles (Kit Media + Grille Tarifaire) :
   *   /kit/[slug]      + /api/kit/[slug]
   *   /tarifs/[slug]   + /api/tarifs/[slug]
   *
   * Accessibles UNIQUEMENT via lien direct, JAMAIS indexables :
   *   - 403 pour les principaux bots de recherche (Google, Bing, Yandex, Baidu, etc.)
   *   - X-Robots-Tag: noindex pour les autres
   * Les bots de preview (Slack, FB, Twitter, LinkedIn, WhatsApp) restent autorisés
   * pour que le partage du lien sur ces canaux affiche bien une vignette.
   */
  if (
    pathname.startsWith("/kit/") ||
    pathname.startsWith("/api/kit/") ||
    pathname.startsWith("/tarifs/") ||
    pathname.startsWith("/api/tarifs/") ||
    pathname.startsWith("/photos/") ||
    pathname.startsWith("/api/photos/")
  ) {
    if (SEARCH_ENGINE_CRAWLER_UA.test(ua)) {
      return new NextResponse("Forbidden", { status: 403 });
    }
    // Kits HTML custom : rewrite vers le fichier statique (document top-level).
    // Évite l’iframe qui bloque le scroll (Roy) / le viewport (decks).
    if (pathname.startsWith("/kit/")) {
      const slug = pathname.slice("/kit/".length).split("/")[0]?.toLowerCase();
      const customSrc = slug ? CUSTOM_KIT_HTML[slug] : undefined;
      if (customSrc) {
        const url = request.nextUrl.clone();
        url.pathname = customSrc;
        url.search = "";
        return withNoIndex(NextResponse.rewrite(url));
      }
    }
    return withNoIndex(NextResponse.next());
  }

  // Webhooks externes : pas d'auth
  if (pathname.startsWith("/api/webhooks")) {
    return withNoIndex(NextResponse.next());
  }

  // Catalogues partenaires publics : /partners/[slug] et /partners/[slug]/selection
  const publicPartnerPage = /^\/partners\/[^/]+(\/selection)?$/.test(pathname);
  if (publicPartnerPage) {
    return withNoIndex(NextResponse.next());
  }

  if (isPublicNoAuthPath(pathname)) {
    return withNoIndex(NextResponse.next());
  }

  // Inbound Apps Script routes: auth Bearer interne dans les handlers.
  if (pathname === "/api/inbound/talents") {
    return withNoIndex(NextResponse.next());
  }
  if (pathname === "/api/inbound/opportunities") {
    return withNoIndex(NextResponse.next());
  }

  // Bureau Patron × Custom GPT Actions : Bearer BUREAU_CHATGPT_TOKEN (pas de session).
  if (pathname.startsWith("/api/bureau/chatgpt")) {
    return withNoIndex(NextResponse.next());
  }
  // Spec OpenAPI / setup (statique public)
  if (pathname.startsWith("/pub/bureau/")) {
    return withNoIndex(NextResponse.next());
  }

  // Essayer les deux noms de cookie (__Secure- / non-secure) : un mismatch
  // NEXTAUTH_URL / https faisait perdre la session à chaque retour.
  const token = await readSessionToken(request);

  if (!token) {
    // Les APIs gèrent leur propre 401 — ne pas renvoyer du HTML /login.
    if (pathname.startsWith("/api/")) {
      return withNoIndex(NextResponse.next());
    }
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set(
      "callbackUrl",
      `${request.nextUrl.pathname}${request.nextUrl.search}`
    );
    return withNoIndex(NextResponse.redirect(loginUrl));
  }

  const t = token as {
    id?: string;
    sub?: string;
    role?: string;
    impersonatedRole?: string;
    impersonatedId?: string;
    email?: string;
  };
  const effectiveRole = t.impersonatedRole ?? t.role;

  // Journal activité salariés (serveur only — invisible onglet Réseau)
  trackStaffActivityFromProxy(request, t);

  if (
    pathname.startsWith("/decision-center") ||
    pathname.startsWith("/api/decision-center")
  ) {
    if (!isDecisionCenterEnabled() || !isDecisionCenterEmail(t.email)) {
      if (pathname.startsWith("/api/")) {
        return withNoIndex(
          NextResponse.json(
            { error: "Accès Decision Center refusé" },
            { status: 403 }
          )
        );
      }
      return withNoIndex(
        NextResponse.redirect(new URL("/dashboard", request.url))
      );
    }
  }

  // Lab carto AI — URL directe + allowlist (pas de lien sidebar)
  if (
    pathname.startsWith("/lab/carto-pipeline") ||
    pathname.startsWith("/api/lab/carto-pipeline")
  ) {
    if (
      !isCartoAiPipelineEnabled() ||
      !canAccessCartoAiPipeline({
        email: t.email,
        role: effectiveRole,
      })
    ) {
      if (pathname.startsWith("/api/")) {
        return withNoIndex(
          NextResponse.json({ error: "Lab non disponible" }, { status: 403 })
        );
      }
      return withNoIndex(
        NextResponse.redirect(new URL("/dashboard", request.url))
      );
    }
  }

  // Rattrapage marques masqué : redirige l’URL directe, retire le cookie de verrou.
  if (
    !isNomCampagneGateEnabled() &&
    pathname === "/collaborations/rattrapage-marques"
  ) {
    const res = withNoIndex(
      NextResponse.redirect(new URL("/dashboard", request.url))
    );
    res.cookies.set("glowup_nm_lock", "", {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 0,
    });
    return res;
  }

  // Verrou CRM « noms de marque » (TM / HoS) : cookie HttpOnly posé par
  // /api/collaborations/pending-nom-campagne. Empêche le bypass par URL directe.
  if (
    isNomCampagneGateEnabled() &&
    (effectiveRole === "TM" ||
      effectiveRole === "HEAD_OF_SALES" ||
      effectiveRole === "BUSINESS_DEVELOPER")
  ) {
    const locked = request.cookies.get("glowup_nm_lock")?.value === "1";
    if (locked) {
      const allowed =
        pathname === "/login" ||
        pathname.startsWith("/api/auth") ||
        pathname === "/collaborations/rattrapage-marques" ||
        pathname === "/api/collaborations/pending-nom-campagne" ||
        /^\/collaborations\/[^/]+$/.test(pathname) ||
        /^\/api\/collaborations\/[^/]+$/.test(pathname) ||
        /^\/api\/collaborations\/[^/]+\/corriger-marque$/.test(pathname);
      // /collaborations/new bloqué même s'il matche le pattern ci-dessus
      const isNewCollab = pathname === "/collaborations/new";
      if (!allowed || isNewCollab) {
        return withNoIndex(
          NextResponse.redirect(
            new URL("/collaborations/rattrapage-marques", request.url)
          )
        );
      }
    }
  }

  // APIs : pas de confinement "espace page" — chaque route API gère ses droits.
  // (Historiquement la plupart des /api/* ne passaient pas par le proxy.)
  if (pathname.startsWith("/api/")) {
    if (
      pathname.startsWith("/api/confirmations") &&
      effectiveRole !== "ADMIN"
    ) {
      return withNoIndex(
        NextResponse.json({ error: "Non autorise" }, { status: 403 })
      );
    }
    // Assistante TM : APIs talents/RH + gifts + lecture collabs + stats/uploads
    // + prospection / négociations (portefeuille propre + relais)
    if (effectiveRole === "ASSISTANTE_TM") {
      const method = request.method.toUpperCase();
      const isCollabListApi = pathname === "/api/collaborations";
      const isCollabDetailApi = /^\/api\/collaborations\/[^/]+$/.test(pathname);
      const isCollabStatsApi =
        /^\/api\/collaborations\/[^/]+\/stats(\/.*)?$/.test(pathname);
      const isCollabContratApi =
        /^\/api\/collaborations\/[^/]+\/contrat(\/.*)?$/.test(pathname) ||
        /^\/api\/collaborations\/[^/]+\/contrat-marque(\/.*)?$/.test(pathname);
      const allowedApi =
        pathname.startsWith("/api/auth") ||
        pathname.startsWith("/api/talents") ||
        pathname.startsWith("/api/upload/") ||
        pathname === "/api/users" ||
        pathname === "/api/users/mentionable" ||
        pathname.startsWith("/api/rh") ||
        pathname.startsWith("/api/gifts") ||
        pathname.startsWith("/api/marques") ||
        pathname.startsWith("/api/partners") ||
        pathname.startsWith("/api/prospection") ||
        pathname.startsWith("/api/negociations") ||
        (isCollabListApi && method === "GET") ||
        (isCollabDetailApi && method === "GET") ||
        isCollabStatsApi ||
        isCollabContratApi;
      if (!allowedApi) {
        return withNoIndex(
          NextResponse.json({ error: "Non autorisé" }, { status: 403 })
        );
      }
    }
    return withNoIndex(NextResponse.next());
  }

  // Compte talent : strictement confiné à son portail /talent/* (+ login + auth).
  // Toute tentative d'accès aux outils internes (négociations, marques, finance…)
  // redirige vers son dashboard. Les APIs du portail gardent leur propre contrôle.
  if (effectiveRole === "TALENT") {
    const allowed =
      pathname === "/login" ||
      pathname.startsWith("/api/auth") ||
      pathname === "/talent" ||
      pathname.startsWith("/talent/");
    if (!allowed) {
      return withNoIndex(
        NextResponse.redirect(new URL("/talent/dashboard", request.url))
      );
    }
  }

  // Assistante TM : Talents + Kit Media + Collaborations (liste/fiche) + Gifts + RH + EMV
  // + Prospection / Négociations (relais TM). Collabs : pas de new / edit / facturer ; contrats OK.
  if (effectiveRole === "ASSISTANTE_TM") {
    const isCollabListPath = pathname === "/collaborations";
    const isCollabDetailPath =
      /^\/collaborations\/[^/]+$/.test(pathname) &&
      pathname !== "/collaborations/new" &&
      pathname !== "/collaborations/rattrapage-marques";
    const isCollabContratPath =
      /^\/collaborations\/[^/]+\/contrat(\/.*)?$/.test(pathname) ||
      /^\/collaborations\/[^/]+\/contrat-marque(\/.*)?$/.test(pathname);
    const allowed =
      pathname === "/login" ||
      pathname.startsWith("/api/auth") ||
      pathname === "/talents" ||
      pathname.startsWith("/talents/") ||
      pathname.startsWith("/api/talents") ||
      pathname.startsWith("/kit/") ||
      pathname.startsWith("/api/kit/") ||
      pathname.startsWith("/api/upload/") ||
      pathname === "/api/users" ||
      pathname === "/api/users/mentionable" ||
      pathname === "/rh" ||
      pathname.startsWith("/rh/") ||
      pathname.startsWith("/api/rh") ||
      pathname.startsWith("/simulateur-emv") ||
      pathname.startsWith("/gifts") ||
      pathname.startsWith("/api/gifts") ||
      pathname.startsWith("/api/marques") ||
      pathname.startsWith("/api/partners") ||
      pathname.startsWith("/prospection") ||
      pathname.startsWith("/api/prospection") ||
      pathname.startsWith("/negociations") ||
      pathname.startsWith("/api/negociations") ||
      isCollabListPath ||
      isCollabDetailPath ||
      isCollabContratPath;
    if (!allowed) {
      return withNoIndex(NextResponse.redirect(new URL("/talents", request.url)));
    }
  }

  // Compte coiffeur : uniquement Cannes 2026 + API coiffeur + liste talents Cannes + auth
  if (effectiveRole === "COIFFEUR") {
    const allowed =
      pathname === "/login" ||
      pathname.startsWith("/api/auth") ||
      pathname.startsWith("/cannes-2026") ||
      pathname.startsWith("/api/cannes/coiffeur/") ||
      pathname === "/api/cannes/talents-list";
    if (!allowed) {
      return withNoIndex(NextResponse.redirect(new URL("/cannes-2026", request.url)));
    }
  }

  // Compte expert-comptable : uniquement l'espace /comptable + API comptable + auth
  // (sauf /comptable/depenses, réservé aux ADMIN)
  if (effectiveRole === "COMPTABLE") {
    const allowed =
      pathname === "/login" ||
      pathname.startsWith("/api/auth") ||
      (pathname.startsWith("/comptable") &&
        !pathname.startsWith("/comptable/depenses")) ||
      pathname.startsWith("/api/comptable");
    if (!allowed) {
      return withNoIndex(NextResponse.redirect(new URL("/comptable", request.url)));
    }
  }

  // L'espace comptable est réservé à COMPTABLE et ADMIN
  if (
    pathname.startsWith("/comptable") &&
    effectiveRole !== "COMPTABLE" &&
    effectiveRole !== "ADMIN"
  ) {
    return withNoIndex(NextResponse.redirect(new URL("/dashboard", request.url)));
  }

  // Assistant Réponses Sales : réservé HEAD_OF_SALES + ADMIN
  if (
    pathname === "/sales-reply" &&
    effectiveRole !== "HEAD_OF_SALES" &&
    effectiveRole !== "ADMIN"
  ) {
    return withNoIndex(NextResponse.redirect(new URL("/dashboard", request.url)));
  }

  // Simulateurs EMV / cessions : internes, hors Casting / Community / Account Manager
  if (
    (pathname.startsWith("/simulateur-emv") ||
      pathname.startsWith("/simulateur-cessions")) &&
    (effectiveRole === "CASTING_MANAGER" ||
      effectiveRole === "COMMUNITY_MANAGER" ||
      effectiveRole === "CM")
  ) {
    return withNoIndex(NextResponse.redirect(new URL("/dashboard", request.url)));
  }

  // Compte community manager : espace /community (lecture seule des collabs
  // publiées + liens) + API community + espace RH salarié + auth.
  // Tout le reste redirige vers /community.
  if (effectiveRole === "COMMUNITY_MANAGER") {
    const allowed =
      pathname === "/login" ||
      pathname.startsWith("/api/auth") ||
      pathname.startsWith("/community") ||
      pathname.startsWith("/api/community") ||
      pathname === "/rh" ||
      pathname.startsWith("/rh/") ||
      pathname.startsWith("/api/rh");
    if (!allowed) {
      return withNoIndex(NextResponse.redirect(new URL("/community", request.url)));
    }
  }

  // L'espace /community est réservé à COMMUNITY_MANAGER et ADMIN
  if (
    pathname.startsWith("/community") &&
    effectiveRole !== "COMMUNITY_MANAGER" &&
    effectiveRole !== "ADMIN"
  ) {
    return withNoIndex(NextResponse.redirect(new URL("/dashboard", request.url)));
  }

  // Module Confirmations : réservé à l'ADMIN pour l'instant (fermé aux autres rôles)
  if (
    (pathname.startsWith("/confirmations") ||
      pathname.startsWith("/api/confirmations")) &&
    effectiveRole !== "ADMIN"
  ) {
    return withNoIndex(NextResponse.redirect(new URL("/dashboard", request.url)));
  }

  // RH : tout utilisateur connecté (l'API exige un profil RH actif)
  if (pathname.startsWith("/juriste") && effectiveRole !== "JURISTE") {
    return withNoIndex(NextResponse.redirect(new URL("/dashboard", request.url)));
  }

  if (effectiveRole === "JURISTE") {
    const isJuristeArea = pathname.startsWith("/juriste");
    const isCollabApi = pathname.startsWith("/api/collaborations/");
    const isAuthApi = pathname.startsWith("/api/auth");
    if (!isJuristeArea && !isCollabApi && !isAuthApi) {
      const url = request.nextUrl.clone();
      url.pathname = "/juriste";
      url.search = "";
      return withNoIndex(NextResponse.redirect(url));
    }
  }

  // STRATEGY_PLANNER : accès limité à /strategy/* + /cannes-2026* + /cannes-partenaires*
  // + /talents* + simulateur cessions + annuaire marques (/marques) + fiche détail
  // en lecture (/marques/{id}, pas new/duplicates/edit) pour ouvrir les marques
  // liées depuis les projets.
  // + collaborations talents en lecture seule (liste + fiche, pas new/edit/facturer)
  //   pour Inès (allowlist email — voir collab-viewer-access).
  // + espace RH salarié (/rh, /api/rh).
  const isCannes2026Path = pathname === "/cannes-2026" || pathname.startsWith("/cannes-2026/");
  const isCannesPartenairesPath =
    pathname === "/cannes-partenaires" ||
    pathname.startsWith("/cannes-partenaires/") ||
    pathname.startsWith("/api/cannes-partenaires");
  const isTalentsPath = pathname === "/talents" || pathname.startsWith("/talents/");
  const isSimulateurCessionsPath =
    pathname === "/simulateur-cessions" || pathname.startsWith("/simulateur-cessions/");
  const isRhPath =
    pathname === "/rh" || pathname.startsWith("/rh/") || pathname.startsWith("/api/rh");
  const isMarquesListPath = pathname === "/marques";
  const isMarqueDetailPath =
    /^\/marques\/[^/]+$/.test(pathname) &&
    pathname !== "/marques/new" &&
    pathname !== "/marques/duplicates";
  // CM / STRATEGY_PLANNER : pas d'édition / création / dédoublonnage marques
  const isMarqueWritePath =
    pathname === "/marques/new" ||
    pathname === "/marques/duplicates" ||
    pathname.startsWith("/marques/duplicates/") ||
    /^\/marques\/[^/]+\/edit$/.test(pathname) ||
    /^\/marques\/benelux\/[^/]+\/edit$/.test(pathname);
  if (isMarqueCrmReadOnly(effectiveRole) && isMarqueWritePath) {
    return withNoIndex(NextResponse.redirect(new URL("/marques", request.url)));
  }
  const isCollabViewer = canViewAllTalentCollabs(
    effectiveRole || "",
    t.email
  );
  const isCollabListPath = pathname === "/collaborations";
  const isCollabDetailPath =
    /^\/collaborations\/[^/]+$/.test(pathname) &&
    pathname !== "/collaborations/new" &&
    pathname !== "/collaborations/rattrapage-marques";
  if (
    effectiveRole === "STRATEGY_PLANNER" &&
    !pathname.startsWith("/strategy") &&
    !isCannes2026Path &&
    !isCannesPartenairesPath &&
    !isTalentsPath &&
    !isSimulateurCessionsPath &&
    !isRhPath &&
    !isMarquesListPath &&
    !isMarqueDetailPath &&
    !pathname.startsWith("/api/scheduled-outbound") &&
    !(isCollabViewer && (isCollabListPath || isCollabDetailPath))
  ) {
    return withNoIndex(
      NextResponse.redirect(new URL("/strategy/projets/villa-cannes", request.url))
    );
  }
  // Exception: pipeline (+ mails envoyés HoS) accessibles à HEAD_OF_SALES / BD / CASTING_MANAGER / HEAD_OF
  const isProspectionPipeline =
    pathname === "/strategy/projet-individuel-talent/pipeline" ||
    pathname.startsWith("/strategy/projet-individuel-talent/pipeline/");
  const isProspectionMailsEnvoyes =
    pathname === "/strategy/projet-individuel-talent/mails-envoyes" ||
    pathname.startsWith("/strategy/projet-individuel-talent/mails-envoyes/");

  // Autres rôles : bloquer /strategy/* (sauf ADMIN et exception pipeline)
  if (
    effectiveRole !== "STRATEGY_PLANNER" &&
    effectiveRole !== "ADMIN" &&
    !(
      (isProspectionPipeline &&
        (effectiveRole === "HEAD_OF_SALES" ||
          effectiveRole === "CASTING_MANAGER" ||
          effectiveRole === "HEAD_OF")) ||
      (isProspectionMailsEnvoyes &&
        (effectiveRole === "HEAD_OF_SALES" ||
          effectiveRole === "CASTING_MANAGER" ||
          effectiveRole === "HEAD_OF"))
    ) &&
    pathname.startsWith("/strategy")
  ) {
    return withNoIndex(NextResponse.redirect(new URL("/dashboard", request.url)));
  }

  // Business Developer : confinement aux modules autorisés (pas de dashboard)
  if (effectiveRole === "BUSINESS_DEVELOPER") {
    if (
      pathname === "/dashboard" ||
      pathname.startsWith("/dashboard/") ||
      !isBusinessDeveloperPathAllowed(pathname)
    ) {
      return withNoIndex(
        NextResponse.redirect(new URL(BD_HOME_PATH, request.url))
      );
    }
  }

  return withNoIndex(NextResponse.next());
}

export const config = {
  matcher: [
    "/",
    "/login",
    "/book/:path*",
    "/p/:path*",
    "/talentbook",
    "/talentbook/:path*",
    "/dinner-client/:path*",
    "/confirmation/:path*",
    "/talent-demo",
    "/api/auth/:path*",
    // Trace API salariés (auth gérée dans proxy : pas de redirect HTML)
    "/api/:path*",
    "/dashboard",
    "/dashboard/:path*",
    // Page pulse (Sofian) — hors menu
    "/ops/pulse",
    "/ops/pulse/:path*",
    // Bureau Patron (Sofian) — OS stratégique perso, hors menu
    "/bureau",
    "/bureau/:path*",
    "/api/bureau/:path*",
    // Talents & négos internes
    "/talents",
    "/talents/:path*",
    "/negociations",
    "/negociations/:path*",
    // Simulateur EMV (outil interne TM)
    "/simulateur-emv",
    "/simulateur-emv/:path*",
    // Simulateur cessions de droits (outil interne TM)
    "/simulateur-cessions",
    "/simulateur-cessions/:path*",
    // Module Confirmations talent (interne)
    "/confirmations",
    "/confirmations/:path*",
    "/api/confirmations/:path*",
    // Collaborations & dossiers
    "/collaborations",
    "/collaborations/:path*",
    "/juriste",
    "/juriste/:path*",
    // Espace community manager (collabs publiées + liens)
    "/community",
    "/community/:path*",
    "/api/community/:path*",
    // Espace expert-comptable
    "/comptable",
    "/comptable/:path*",
    "/api/comptable/:path*",
    // Espace RH (absences / temps / frais)
    "/rh",
    "/rh/:path*",
    "/api/rh/:path*",
    "/strategy",
    "/strategy/:path*",
    "/dossiers",
    "/dossiers/:path*",
    // Marques & partenaires
    "/marques",
    "/marques/:path*",
    "/partners",
    "/partners/:path*",
    "/partners/manage",
    "/partners/manage/:path*",
    "/partners/new",
    "/partners/projects",
    "/partners/projects/:path*",
    // Documents, devis libres & factures
    "/documents",
    "/documents/:path*",
    "/devis",
    "/devis/:path*",
    "/factures",
    "/factures/:path*",
    // Signatures électroniques (DocuSeal — documents entreprise)
    "/signatures",
    "/signatures/:path*",
    // Finance & réconciliation
    "/finance",
    "/finance/:path*",
    "/reconciliation",
    "/reconciliation/:path*",
    // PWA dépenses (page uniquement : manifest + icônes restent publics)
    "/mobile",
    // Gifts & notifications
    "/gifts",
    "/gifts/:path*",
    "/notifications",
    "/notifications/:path*",
    // Utilisateurs & projets internes
    "/users",
    "/users/:path*",
    "/projects",
    "/projects/:path*",
    // Autres sections internes
    "/account-manager",
    "/account-manager/:path*",
    "/debug",
    "/debug/:path*",
    "/presskit-dashboard",
    "/presskit-dashboard/:path*",
    "/talentbook-stats",
    "/talentbook-stats/:path*",
    "/archives",
    "/archives/:path*",
    // Portail talent
    "/talent",
    "/talent/:path*",
    "/objectifs",
    "/objectifs/:path*",
    "/casting-outreach",
    "/casting-outreach/:path*",
    // Assistant Réponses Sales (Grok)
    "/sales-reply",
    "/demandes-entrantes",
    "/demandes-entrantes/:path*",
    "/cannes-2026",
    "/cannes-2026/:path*",
    "/cannes-partenaires",
    "/cannes-partenaires/:path*",
    "/api/cannes-partenaires/:path*",
    // Prospection (fichiers leads) — même session que le reste du dashboard
    "/prospection",
    "/prospection/:path*",
    // Inbound API: session requise sauf exceptions Bearer (gérées plus haut)
    "/api/inbound/:path*",
    // Réservation coiffeur (public, sans session) — garde robots + header noindex
    "/r/cannes-coiffeur",
    "/api/pub/cannes-coiffeur/:path*",
    "/r/cannes-villa-tv",
    "/r/cannes-villa-tv/agenda",
    "/api/pub/cannes-villa-tv/:path*",
    // Rapports stats activations (portail client public)
    "/r/activations/:path*",
    "/api/pub/activation-stats/:path*",
    // Dashboard interne rapports stats activations
    "/activation-stats",
    "/activation-stats/:path*",
    // Kit Media public (confidentiel : accessible par lien direct, jamais indexé)
    "/kit/:path*",
    "/api/kit/:path*",
    // Grille tarifaire publique (mêmes règles que le Kit Media)
    "/tarifs/:path*",
    "/api/tarifs/:path*",
    // Galerie photos privée par talent (lien direct, jamais indexé)
    "/photos/:path*",
    "/api/photos/:path*",
    // Module admin "Photos d'événements"
    "/evenements-photos",
    "/evenements-photos/:path*",
    "/decision-center",
    "/decision-center/:path*",
    "/api/decision-center/:path*",
  ],
};
