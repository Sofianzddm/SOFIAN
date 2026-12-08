# Glow Up Platform — Documentation complète

> Document de référence de la plateforme interne **Glow Up Agence** (`app.glowupagence.fr`).  
> Couvre l’architecture technique, les rôles, le modèle de données, tous les domaines métier et les flux Frontend ↔ Backend ↔ intégrations.

---

## Table des matières

1. [Vue d’ensemble](#1-vue-densemble)
2. [Stack technique](#2-stack-technique)
3. [Architecture générale](#3-architecture-générale)
4. [Authentification, rôles et cloisonnement](#4-authentification-rôles-et-cloisonnement)
5. [Organisation du code](#5-organisation-du-code)
6. [Modèle de données (Prisma)](#6-modèle-de-données-prisma)
7. [Catalogue Frontend (pages)](#7-catalogue-frontend-pages)
8. [Catalogue Backend (API)](#8-catalogue-backend-api)
9. [Domaines métier & flux E2E](#9-domaines-métier--flux-e2e)
10. [Intégrations externes](#10-intégrations-externes)
11. [Jobs, crons et scripts](#11-jobs-crons-et-scripts)
12. [Emails et notifications](#12-emails-et-notifications)
13. [Variables d’environnement](#13-variables-denvironnement)
14. [Patterns de développement](#14-patterns-de-développement)
15. [Carte des flux transverses](#15-carte-des-flux-transverses)

---

## 1. Vue d’ensemble

**Glow Up Platform** est le système d’information de l’agence d’influence Glow Up. C’est un **monolithe Next.js** (App Router) qui embarque :

- le **CRM opérationnel** (talents, marques, négociations, collaborations, devis/factures) ;
- les **pipelines commerciaux** (outreach FR / agences / Benelux, casting, inbound) ;
- le **pôle Strategy** (missions de contact, campagnes, projets Villa Cannes / Fashion Week / etc.) ;
- la **finance** (Qonto, réconciliation, espace comptable) ;
- des modules satellites : **RH**, **Decision Center**, **press kits**, **gifts**, **Cannes 2026**, **portail talent**, etc.

| Métrique | Ordre de grandeur |
|----------|-------------------|
| Pages (`page.tsx`) | ~163 |
| Routes API (`route.ts`) | ~486 |
| Modèles Prisma | 138 |
| Enums Prisma | 59 |
| Crons Vercel | 12 |

**Principe de fonctionnement dominant :**

```
Browser (souvent Client Component)
  → middleware (JWT + rôles + noindex)
  → page App Router
       → fetch('/api/...')
            → getAppSession() / require*
            → Prisma / HubSpot / Gmail / S3 / Resend / Qonto / Claude / OpenAI
```

Certaines pages (Strategy, Cannes, RH, liens token) font du **Prisma côté Server Component** sans passer par une API.

---

## 2. Stack technique

| Couche | Technologie |
|--------|-------------|
| Runtime FE + BE | **Next.js 16** (App Router), **React 19**, TypeScript 5.7 |
| Package manager | **pnpm** |
| Styles | **Tailwind CSS 3.4**, `clsx` / `tailwind-merge`, Lucide |
| Auth | **next-auth 4** (Credentials + Google optionnel), session **JWT** |
| ORM / DB | **Prisma 6** → **PostgreSQL** |
| Validation | **Zod** (côté API) |
| Emails | **Resend** + `@react-email` |
| Stockage | **AWS S3** (principal), Cloudinary (legacy), `@vercel/blob` |
| IA | **Anthropic Claude**, **OpenAI**, xAI (Grok) via `src/lib/xai.ts` |
| CRM | **HubSpot** |
| Banque | **Qonto** |
| Signature | **DocuSeal** |
| Envoi outreach | **Gmail API** (OAuth multi-boîtes) |
| Stats sociales | **Apify** (Instagram / TikTok) |
| Logos marques | **Brandfetch** |
| PDF | `@react-pdf/renderer`, `pdf-lib`, `pdfjs-dist`, TipTap |
| Charts / UX | Recharts, dnd-kit, react-day-picker, Sonner |
| Hébergement | **Vercel** (+ Cron) |

Scripts utiles (`package.json`) :

| Script | Rôle |
|--------|------|
| `pnpm dev` | Serveur de développement |
| `pnpm build` | `prisma generate` + build Next |
| `pnpm db:migrate` / `db:push` / `db:studio` | Prisma |
| `pnpm seed:rh` / `seed:decision-center` | Seeds métier |
| `pnpm migrate:cloudinary-to-s3` | Migration médias |

---

## 3. Architecture générale

```
┌─────────────────────────────────────────────────────────────────┐
│                         CLIENTS                                  │
│  Dashboard interne · Portail Talent · Comptable · Juriste · RH  │
│  Surfaces publiques token (/kit, /tarifs, /dinner-client, …)    │
└────────────────────────────┬────────────────────────────────────┘
                             │ HTTPS
┌────────────────────────────▼────────────────────────────────────┐
│                    Next.js (Vercel)                              │
│  middleware.ts  →  App Router pages  →  Route Handlers /api/*   │
│                         │                                        │
│         ┌───────────────┼────────────────┐                       │
│         ▼               ▼                ▼                       │
│      Prisma          Intégrations     Libs métier                │
│   (PostgreSQL)    HubSpot Gmail      src/lib/*                   │
│                   Qonto Resend                                   │
│                   DocuSeal S3                                    │
│                   Claude OpenAI Apify                            │
└─────────────────────────────────────────────────────────────────┘
         ▲
         │ Webhooks / Apps Script / Cron
┌────────┴────────────────────────────────────────────────────────┐
│  Google Apps Script (inbound + casting inbox)                    │
│  HubSpot webhook · Qonto webhook · DocuSeal webhook              │
│  Vercel Cron (12 jobs)                                           │
└─────────────────────────────────────────────────────────────────┘
```

### Groupes de routes App Router

Les **route groups** `(…)` n’apparaissent pas dans l’URL.

| Groupe | URL typiques | Public cible |
|--------|--------------|--------------|
| `(auth)` | `/login` | Connexion |
| `(dashboard)` | `/dashboard`, `/collaborations`, `/casting-outreach`, `/strategy/…` | Équipe interne |
| `(talent)` | `/talent/dashboard`, `/collaborations`, `/factures`, `/profil` | Talents |
| `(comptable)` | `/comptable`, `/banque`, `/grand-livre`, … | Comptables |
| `(juriste)` | `/juriste` | Juriste (contrats marque) |
| `(community)` | `/community` | Community managers |
| `(rh)` | `/rh/espace`, `/rh/people` | SIRH |
| Hors groupe | `/kit/[slug]`, `/talentbook`, `/partners/[slug]`, `/r/cannes-*`, … | Public / token |

---

## 4. Authentification, rôles et cloisonnement

### 4.1 Mécanisme

| Élément | Emplacement |
|---------|-------------|
| Config NextAuth | `src/lib/auth.ts` (`authOptions`) |
| Route handler | `src/app/api/auth/[...nextauth]/route.ts` |
| Providers | **Credentials** (bcrypt) + **Google** (uniquement si le compte existe déjà et est actif en DB) |
| Session | JWT + cookies HttpOnly ; durée variable via `rememberMe` (`nextAuthCookies.ts`) |
| Session côté API | `getAppSession()` (`src/lib/getAppSession.ts`) — gère aussi l’**impersonation** admin |
| Client | `SessionProvider` dans `src/components/providers.tsx` |
| Middleware | `src/middleware.ts` — lit le JWT via `readSessionToken`, redirige vers `/login?callbackUrl=…` |

**Impersonation admin :**

- `POST /api/auth/impersonate` → cookie `impersonate_user_id`
- `POST /api/auth/stop-impersonate`

### 4.2 Rôles Prisma (`enum Role`)

```
ADMIN
HEAD_OF
HEAD_OF_INFLUENCE
HEAD_OF_SALES
TM                    # Talent Manager
CM
TALENT
JURISTE
STRATEGY_PLANNER
CASTING_MANAGER
COIFFEUR
COMPTABLE
COMMUNITY_MANAGER
```

Rôles secondaires (hors enum `Role`) :

- **RH** : `RhRole` = `COLLAB` | `MANAGER` | `HR` (`src/lib/rh/auth.ts`)
- **Decision Center** : `DcRole` + allowlist emails (`src/lib/decision-center/constants.ts`)

### 4.3 Destinations post-login

Fichier : `src/lib/auth-redirect.ts`

| Rôle | Destination par défaut |
|------|------------------------|
| `TALENT` | `/talent/dashboard` |
| `COMMUNITY_MANAGER` | `/community` |
| `COMPTABLE` | `/comptable` |
| `JURISTE` | `/juriste` |
| `COIFFEUR` | `/cannes-2026` |
| `STRATEGY_PLANNER` | `/strategy/projets/villa-cannes` |
| Autres | `/dashboard` |

### 4.4 Cloisonnement middleware (extrait)

- **TALENT** → confiné à `/talent/*`
- **COIFFEUR** → `/cannes-2026` + APIs coiffeur
- **COMPTABLE** → `/comptable` + `/api/comptable`
- **COMMUNITY_MANAGER** → `/community` + `/api/community`
- **JURISTE** → `/juriste` + APIs collabs/contrats
- **STRATEGY_PLANNER** → `/strategy/*`, Cannes, lecture talents/marques, simulateur cessions
- **Decision Center** → email allowlist + feature flag
- Confirmations internes → ADMIN only
- `/sales-reply` → HEAD_OF_SALES + ADMIN
- Anti-indexation site-wide (`X-Robots-Tag`) + blocage Googlebot
- Webhooks `/api/webhooks/*` : pas d’auth session (secrets dédiés)

### 4.5 Surfaces publiques (sans session)

| Path | Usage |
|------|-------|
| `/login`, `/` | Auth / redirect |
| `/book/[slug]`, `/p/[id]` | Books publics |
| `/talentbook`, `/partners/[slug]` | Catalogues |
| `/kit/[slug]`, `/tarifs/[slug]` | Kit média / grille (noindex, anti-bots) |
| `/photos/[slug]` | Galeries |
| `/confirmation/[token]` | Confirmation talent |
| `/proposition/[token]` | Proposition partenaire |
| `/dinner-client/[token]` | Sélection dinner client |
| `/r/activations/[token]` | Rapport activations |
| `/r/cannes-coiffeur`, `/r/cannes-villa-tv` | Résa coiffeur / villa TV |
| `/talent-demo` | Démo portail talent |

---

## 5. Organisation du code

```
glowup-platform/
├── prisma/
│   ├── schema.prisma          # Source de vérité données (~5000 lignes)
│   ├── migrations/
│   └── seed.ts
├── scripts/
│   ├── apps-script/           # Scanners Gmail → API
│   └── *.ts                   # Backfills, migrations, seeds
├── src/
│   ├── app/                   # Pages + API (App Router)
│   ├── components/            # UI partagée (layout, rh, outreach…)
│   ├── lib/                   # Logique métier + intégrations
│   ├── emails/                # Templates React Email (gifts, Cannes…)
│   └── types/
├── public/
├── vercel.json                # Crons
├── package.json
└── .env.example
```

### `src/lib/` — libs métier importantes

| Zone | Fichiers / dossiers | Rôle |
|------|---------------------|------|
| Auth | `auth.ts`, `getAppSession.ts`, `readSessionToken.ts`, `requireAdmin.ts` | Session & gardes |
| DB | `prisma.ts` | Client Prisma singleton |
| Outreach | `outreach-send.ts`, `agency-outreach-send.ts`, `benelux-outreach-*`, `outreach-bridge.ts` | Envois + pont 45j |
| Casting | `casting-auto-send.ts`, `casting-tracking.ts`, `hubspot.ts` | Casting HubSpot |
| Strategy | `contact-missions.ts`, `projets-outreach.ts`, `fw-*` | Missions & FW |
| Documents | `lib/documents/` | PDF devis/factures, numérotation |
| Finance | `lib/qonto/`, `lib/finance/`, `lib/comptable/` | Banque & compta |
| Cannes | `lib/cannes/`, `lib/cannes-coiffeur/` | Festival |
| RH | `lib/rh/` | SIRH |
| Decision Center | `lib/decision-center/` | Demandes / policies |
| Emails | `lib/emails/` | Templates Resend |
| Pricing | `emv.ts`, `cessions.ts`, `snapchat-pricing.ts` | Simulateurs |
| Médias | `s3.ts`, `social-stats.ts` | S3 + Apify |
| IA | `claude.ts`, `xai.ts` | LLM |

### `src/components/`

```
layout/          # Sidebar, Header, TalentSidebar
auth/            # GlowUpLogin
ui/              # Composants génériques
rh/              # App RH
decision-center/
comptable/
outreach/        # Import carto, badges
agency-outreach/
fw/              # Fashion Week
marques/
talent/
talentbook/
partners/
email/           # RichEmailEditor TipTap
contrat-marque/
collaboration/
juriste/
cannes-coiffeur/
delegation/
```

Beaucoup d’UI métier est aussi **colocalisée** sous `src/app/(dashboard)/…` (ex. `CastingComposer.tsx`, `CannesClient.tsx`).

---

## 6. Modèle de données (Prisma)

Fichier : `prisma/schema.prisma` — **138 modèles**, **59 enums**.

### 6.1 Identité & organisation

| Modèle | Rôle |
|--------|------|
| `User` | Compte interne (role, département) — hub de relations |
| `AgenceSettings` | Paramètres agence |
| `Objectif` | Objectifs assignés |
| `Notification` | Notifications in-app |
| `GmailToken` | OAuth Gmail par user |
| `CastingListConfig` | Mapping listes HubSpot casting |
| `Compteur` | Numérotation devis / factures |

### 6.2 Talents

| Modèle | Rôle |
|--------|------|
| `Talent` | Fiche talent (lié optionnellement à un `User` portail) |
| `TalentStats` | Stats IG / TT / YT |
| `TalentTarifs` | Grille par `TypeContenu` |
| `TalentContrat` | Contrats DocuSeal hors collab |
| `TalentbookEvent` | Tracking Talentbook |

### 6.3 Marques & CRM

| Modèle | Rôle |
|--------|------|
| `Marque` | Fiche CRM (hiérarchie mère/filles, SIRET, TVA, devise) |
| `MarqueAlias` | Alias de noms |
| `MarqueContact` / `MarqueContactSousMarque` | Contacts multi-sous-marques |
| `MarqueCartoFile` | Excel carto (CARTO / AO) |
| `MarqueDedupeSuggestion` / `MarqueDedupeDecision` | Dédoublonnage IA |

### 6.4 Pipeline commercial (cœur)

```
Negociation  ──valider──►  Collaboration  ──►  Document (DEVIS / FACTURE / …)
     │                           │
     │                           ├── CollabLivrable / CollabCycle
     │                           ├── ContratMarqueVersion (+ annotations)
     │                           └── facture talent (upload)
     └── TalentConfirmation (token public)
```

| Modèle | Rôle |
|--------|------|
| `Negociation` + `NegoLivrable` + `NegoCommentaire` | Deal en discussion |
| `TalentConfirmation` | Anti faux-go talent |
| `Collaboration` | Deal gagné talent ↔ marque |
| `Document` / `Quote` / `QuoteItem` | Devis, BDC, factures, avoirs |
| `DocumentEvent` / `DocumentComment` | Audit & mentions |

**Statuts clé :**

| Entité | Machine d’état |
|--------|----------------|
| Négociation | `BROUILLON → EN_ATTENTE → EN_DISCUSSION → VALIDEE \| REFUSEE \| ANNULEE` |
| Collaboration | `NEGO \| PERDU \| GAGNE → EN_COURS → PUBLIE → FACTURE_RECUE → PAYE` |
| Document | `BROUILLON → ENVOYE → VALIDE → PAYE` (+ `REFUSE` / `ANNULE`) |
| Confirmation | `EN_ATTENTE → REFUSE \| SOUS_CONDITIONS \| OPTION \| CONFIRME` |

### 6.5 Prospection classique

`Prospection`, `FichierProspection`, `DossierProspection`, `ProspectionContact`, `ProspectionCommentaire`, `ProspectionHistorique`

Statuts contact fichier : `EN_ATTENTE → CONTACTE → EN_NEGOC → GAGNE \| PERDU`

### 6.6 Inbound

| Modèle | Rôle |
|--------|------|
| `InboundOpportunity` | Opportunité détectée sur boîte talent (pipeline moderne) |
| `DemandeEntrante` | File casting@ legacy (Apps Script) |

Statuts inbound : `NEW → READY → IN_REVIEW → CONVERTED \| ARCHIVED`

### 6.7 Outreach (3 pipelines)

| Pipeline | Modèles |
|----------|---------|
| Clients FR | `OutreachTarget`, `OutreachTouch`, `OutreachClick` |
| Agences | `AgencyContact`, `AgencyOutreachTarget/Touch/Click` |
| Benelux | `BeneluxCompany`, `BeneluxContact`, `BeneluxOutreachTarget/Touch/Click` |

Cycle typique : `TO_CONTACT → WAITING → TO_RECONTACT \| STOPPED` (relances J+3 approx. via cron).

### 6.8 Strategy

| Modèle | Rôle |
|--------|------|
| `ContactMission` | Mission casting / projet individuel |
| `TalentProspectingCampaign` (+ talents, events) | Campagnes SOLO / MULTI |
| `OutreachWave` / `OutreachWaveBrandCluster` | Condensation multi-marques |
| `DinnerCampaign` / `DinnerCreatorCandidate` | Sélection dinner Villa |
| `FwClient` / `FwContact` / `FwCartoFile` | Fashion Week |
| `OpportuniteMarque` | Opportunités strategy |
| `PartnershipProposal` | Propositions partenaires |
| `ParticipantVilla` | Participants villa |

**ContactMission — double machine :**

| Champ | Valeurs |
|-------|---------|
| `status` | `READY_FOR_CASTING → EMAIL_DRAFTED → APPROVED_BY_SALES → SENT \| RELANCED \| CANCELLED` |
| `stage` | `STRATEGY_DEFINED → TO_DRAFT → DRAFTED_FOR_VALIDATION → TO_SEND → SENT → RESPONSE_RECEIVED → IN_NEGOTIATION → WON \| LOST` |

**Campagne :** `BRIEF → BRANDS → DRAFTING → SENDING → ACTIVE → CLOSED`  
**Vague :** `COLLECTING → REVIEWING_CONDENSATIONS → OPEN_FOR_DRAFTING → CLOSED`

### 6.9 Finance / banque / dépenses / gifts

`TransactionQonto`, `TransactionDocumentMatch`, `Depense`, `DemandeGift`, `CommentaireGift`

Gift : `BROUILLON → EN_ATTENTE → EN_COURS → ATTENTE_MARQUE → ACCEPTE\|REFUSE → ENVOYE → RECU`

### 6.10 Cannes 2026

`CannesEvent`, `CannesContact`, `CannesPresence`, `CannesTeamPlanningSlot`, `CannesTeamUnavailability`, `CannesEventAttendee`, `CannesSharedSetting`, `CannesVillaTvBoardItem`, `CannesCoiffeurPrestation/Availability/Slot/Booking`

### 6.11 Press kit

`Brand`, `PressKitTalent`, `CaseStudy`, `PageView`, `Batch`, `BatchBrand`

### 6.12 RH

`RhEmployee`, `RhLeaveBalance`, `RhRequest`, `RhLeaveDay`, `RhRemoteDeclaration`, `RhWorkDay`, `RhTimesheet` (+ Day), `RhExpenseReport` (+ Line), `RhVehicle`, `RhDocument`, `RhContactChange`, `RhAuditLog`

### 6.13 Decision Center

`DcMembership`, `DcPolicy` (+ Version), `DcRequest` (+ Comment), `DcAuditLog`, `DcSubscription`, `DcSettings`

### 6.14 Autres

Partners (`Partner`, `PartnerTalent`, …), délégations TM, projets agence, activation stats, photo events, admin mailer (`AdminMail`, `MailTemplate`).

---

## 7. Catalogue Frontend (pages)

### 7.1 Dashboard interne `(dashboard)`

Layout : `Sidebar` + `Header` (`src/app/(dashboard)/layout.tsx`).

**CRM / ops**

| Path | Description |
|------|-------------|
| `/dashboard` | Home ops |
| `/talents`, `/talents/[id]`, `/edit`, `/stats`, contrats builder | Gestion talents |
| `/users`, `/users/new`, `/users/[id]/edit` | Utilisateurs |
| `/marques`, `/marques/[id]`, `/duplicates`, Benelux | CRM marques |
| `/negociations`, `/negociations/[id]` | Négociations |
| `/collaborations`, `/[id]`, `/facturer`, `/contrat-marque` | Collaborations |
| `/prospection`, `/prospection/[id]` | Fichiers prospection TM |
| `/dossiers`, `/dossiers/[id]` | Archives ADMIN par talent |
| `/gifts` | Demandes gifts |
| `/notifications` | Centre de notifs |
| `/projects`, `/partners` | Projets agence / partenaires |

**Casting / outreach / inbound**

| Path | Description |
|------|-------------|
| `/casting-outreach` | Board HubSpot + composers |
| `/casting-outreach/missions` | File missions Strategy |
| `/casting-mails-sent` | Historique + relances |
| `/outreach`, `/outreach/emails-a-trouver` | Outreach clients 45j |
| `/agency-outreach` | Outreach agences |
| `/enrichissement` | Enrichissement emails |
| `/inbound`, `/inbound/[id]` | Opportunités inbound |
| `/demandes-entrantes` | Board casting@ legacy |
| `/projets-outreach`, `/[id]` | Vagues multi-talents |
| `/sales-reply` | Aide réponse Sales IA |
| `/settings/gmail`, `/settings/casting-lists` | Config |

**Strategy**

| Path | Description |
|------|-------------|
| `/strategy/contact-missions` | Missions de contact |
| `/strategy/projet-individuel-talent` (+ pipeline, mails) | Campagnes SOLO |
| `/strategy/projets/villa-cannes` (+ dinner, contact-missions) | Villa Cannes |
| `/strategy/projets/{ski-trip,coachella-2026,fashion-week,ynov-campus}` | Autres projets |
| `/strategy/propositions/[id]` | Propositions |
| `/cannes-2026` | Ops festival |
| `/cannes-partenaires` (+ `/carto`) | Prospection partenaires Cannes |

**Finance / docs**

| Path | Description |
|------|-------------|
| `/factures`, `/devis/new`, `/documents` | Documents |
| `/finance`, `/reconciliation` | Pilotage & rapprochement |
| `/objectifs`, `/archives` | Objectifs / archives |
| `/simulateur-emv`, `/simulateur-cessions` | Pricing |

**Admin / divers**

`/admin/mailer`, `/admin/primes`, `/admin/recap-salaire`, `/admin/delegations`, `/primes`, `/account-manager`, `/assistante`, `/mon-absence`, `/confirmations`, `/activation-stats`, `/evenements-photos`, `/presskit-dashboard`, `/talentbook-stats`, `/decision-center/*`, `/debug`

### 7.2 Autres espaces authentifiés

| Espace | Paths |
|--------|-------|
| Talent | `/talent/dashboard`, `/collaborations`, `/factures`, `/profil`, `/demo` |
| Comptable | `/comptable`, `/balance`, `/banque`, `/controles`, `/depenses`, `/exports`, `/grand-livre`, `/ventes` |
| Juriste | `/juriste`, `/juriste/[id]` |
| Community | `/community`, `/community/talents/[id]` |
| RH | `/rh/login`, `/rh/espace`, `/rh/people` |

---

## 8. Catalogue Backend (API)

Préfixe : `/api/…` — **~486 route handlers**.

### 8.1 Auth & users

| Méthodes | Endpoint |
|----------|----------|
| GET/POST | `/api/auth/[...nextauth]` |
| GET | `/api/auth/me` |
| GET/POST | `/api/auth/gmail`, `/callback`, `/test` |
| POST | `/api/auth/impersonate`, `/stop-impersonate` |
| CRUD | `/api/users`, `/api/users/[id]` |
| GET | `/api/users/mentionable` |
| GET/PATCH/DELETE | `/api/gmail/accounts` |

### 8.2 Domaines métier (groupes)

| Groupe API | Contenu typique |
|------------|-----------------|
| `/api/talents/*` | CRUD, contrats DocuSeal, kit photos, stats IG, portail `me/*` |
| `/api/marques/*` | CRUD, contacts, merge, carto, dedupe, transfer Benelux, outreach |
| `/api/negociations/*` | CRUD, soumettre, valider, commentaires |
| `/api/collaborations/*` | CRUD, AM, facture talent, contrat marque, générer facture |
| `/api/documents/*` | generate, envoyer, PDF, DocuSeal, accepter, payer, relance, avoir |
| `/api/devis/*`, `/api/factures/*`, `/api/quotes/*`, `/api/avoirs/*` | Documents standalone |
| `/api/prospection/*` | Fichiers, contacts, convert, rappels, dossiers |
| `/api/inbound/*` | Opportunities, qualify, send, talents |
| `/api/demandes-entrantes/*` | Legacy casting inbox |
| `/api/outreach/*` | Targets, send, bulk, import carto, bounces |
| `/api/agency-outreach/*` | Pipeline agences |
| `/api/benelux-outreach/*` | Pipeline Benelux |
| `/api/casting/*` | analyze-brief, generate-email, translate, rewrite, brand-research |
| `/api/hubspot/*` | Casting lists, brand-contacts |
| `/api/strategy/*` | contact-missions, prospecting-campaigns, dinner, FW, KPIs |
| `/api/projets-outreach/*` | Waves, clusters, condensation |
| `/api/casting-mails-sent/*` | Historique + run-relances |
| `/api/gifts/*` | Demandes gifts |
| `/api/presskit/*` | Generate, pitches, batches, analytics |
| `/api/partners/*` | Catalogues partenaires |
| `/api/finance/*`, `/api/qonto/*`, `/api/comptable/*`, `/api/depenses/*` | Finance |
| `/api/cannes/*` | Events, présences, planning, coiffeur, villa TV |
| `/api/rh/*` | Congés, timesheets, frais, payroll |
| `/api/decision-center/*` | Requests, policies, digest |
| `/api/mailer/*` | Campagnes admin |
| `/api/notifications/*` | In-app |
| `/api/email/track/*` | Pixels open/click (casting, outreach, FW, mailer…) |
| `/api/cron/*` | Jobs planifiés (Bearer `CRON_SECRET`) |
| `/api/pub/*` | Surfaces publiques token |
| `/api/upload`, `/api/download`, `/api/search`, `/api/translate` | Utilitaires |

### 8.3 Webhooks

| Endpoint | Source | Auth |
|----------|--------|------|
| `POST /api/webhooks/qonto` | Qonto transactions | HMAC `QONTO_WEBHOOK_SECRET` |
| `POST /api/webhooks/docuseal` | Signature completed | DocuSeal |
| `POST /api/webhook/hubspot` | Company/contact → press kit | HubSpot |
| `POST /api/webhook/inbound-email` | Apps Script casting@ | Secret dédié |
| `POST /api/inbound/opportunities` | Apps Script talents | Bearer `INBOUND_API_SECRET` |

---

## 9. Domaines métier & flux E2E

### 9.1 Négociations → Collaborations → Documents → Paiement

**Purpose :** cœur d’exécution commerciale talent ↔ marque.

**Qui :** TM crée / suit ; HEAD_OF* valide ; AM suit post-deal ; ADMIN facture / marque payé ; JURISTE revue contrat marque ; TALENT uploade facture.

```
┌──────────┐   soumettre    ┌────────────┐   valider    ┌────────────────┐
│   TM     │ ─────────────► │  Head Of   │ ───────────► │ Collaboration  │
│  Négo    │                │            │              │   (GAGNE)      │
└──────────┘                └────────────┘              └───────┬────────┘
                                                                │
                    ┌───────────────────────────────────────────┼──────────┐
                    ▼                                           ▼          ▼
             Production                              Contrat marque   Devis/Facture
             EN_COURS → PUBLIE                       (Juriste)       (Document)
                    │                                              │
                    ▼                                              ▼
             Talent upload facture                          DocuSeal / email
             → FACTURE_RECUE                                → ENVOYE → VALIDE
                    │                                              │
                    └──────────────────┬───────────────────────────┘
                                       ▼
                              Qonto sync / webhook
                              → TransactionDocumentMatch
                              → Collab PAYE / Document PAYE
```

**FE :** `/negociations`, `/collaborations`, `/documents`, `/factures`, `/confirmations`, `/confirmation/[token]`, `/(juriste)/juriste`

**API clés :**

- `POST /api/negociations` → `POST …/soumettre` → `POST …/valider` (crée `Collaboration`)
- `/api/collaborations/[id]/*` (statut, facture talent, contrat marque, générer-facture)
- `/api/documents/*` (generate, envoyer, signature, accepter, payer)
- `/api/confirmations/*` + `/api/pub/confirmation/[token]`

**Confirmations talent (anti faux-go) :** avant / pendant un deal, un token public permet au talent de confirmer / refuser / poser des conditions. Cron `/api/cron/confirmation-reminders` (10h).

---

### 9.2 Casting Outreach (HubSpot) + missions Casting

**Purpose :** envoyer des mails de casting aux marques, souvent à partir de listes HubSpot, avec aide IA.

**Qui :** `CASTING_MANAGER`, `HEAD_OF_SALES`, `ADMIN`.

**Deux entrées :**

1. **Board HubSpot** (`/casting-outreach`) — état stocké dans les propriétés HubSpot (`casting_email_subject/body/status` : à traiter / en cours / prêt).
2. **Missions Strategy** (`/casting-outreach/missions`) — modèle `ContactMission`.

**Flux board HubSpot :**

```
FE /casting-outreach
  → GET /api/hubspot/casting/lists
  → GET /api/hubspot/casting/brand-contacts?brand=…
  → POST /api/casting/analyze-brief | generate-email | translate-email (Claude)
  → PATCH propriétés HubSpot (status pret / en_cours)
  → Envoi Gmail (compte Leyna via GmailToken)
  → Tracking pixels /api/email/track/casting/*
  → Pont outreach 45j (enrollIfMissingAfterPipelineSend)
  → Crons: send-scheduled-casting (*/5), casting-relances (*/15)
```

**Flux mission Strategy → Casting → Sales → Envoi :**

```
Strategy crée ContactMission (READY_FOR_CASTING / TO_DRAFT)
  → Casting rédige draft (EMAIL_DRAFTED / DRAFTED_FOR_VALIDATION)
  → Sales approve (APPROVED_BY_SALES / TO_SEND)
  → schedule-send ou send-now (Gmail)
  → SENT → relances auto J+3 / J+10 ouvrés → RELANCED
```

**API :** `/api/hubspot/casting/*`, `/api/casting/*`, `/api/strategy/contact-missions/*`, `/api/casting-mails-sent/*`, `/api/cron/send-scheduled-casting`, `/api/cron/casting-relances`

---

### 9.3 Strategy — Contact missions, campagnes, projets outreach

**Purpose :** Strategy définit **qui contacter pour quel talent / projet** ; Casting exécute ; Sales valide.

**FE :**

- `/strategy/contact-missions`
- `/strategy/projet-individuel-talent` (+ `/pipeline`, `/mails-envoyes`)
- `/projets-outreach/[id]` (condensation multi-marques)
- Projets : Villa Cannes, Fashion Week, Ski Trip, Coachella, Ynov…

**Flux projet outreach (vague MULTI) :**

```
1. Strategy crée OutreachWave (COLLECTING)
2. Crée campagnes + ContactMissions (briefs, dos/donts, marques)
   Campagne: BRIEF → BRANDS → DRAFTING
3. Fin collecte → REVIEWING_CONDENSATIONS
   (clusters marque pour éviter les doublons d’approche)
4. Validation → OPEN_FOR_DRAFTING
5. Casting draft → Sales approve → TO_SEND
6. Envoi Gmail (+30s ou cron) → SENT
7. Relances + tracking → éventuel pont négo / collab / outreach 45j
```

**API :** `/api/strategy/contact-missions/*`, `/api/strategy/prospecting-campaigns/*`, `/api/projets-outreach/*`, `/api/strategy/fw/*`, `/api/strategy/dinner/*`, `/api/strategy/propositions/*`

---

### 9.4 Inbound opportunities

**Purpose :** détecter les mails marques entrants sur les boîtes talents, classifier, draft réponse Casting, convertir.

**Flux :**

```
Google Apps Script (service account Gmail + Claude)
  → POST /api/inbound/opportunities  (Bearer INBOUND_API_SECRET)
  → InboundOpportunity status NEW
FE /inbound/[id]
  → review / draft
  → POST /api/inbound/opportunities/[id]/send  (Gmail)
  → qualify / convert → Prospection ou pont Outreach
  → ARCHIVED si non pertinent
```

**Parallèle legacy :** Apps Script casting@ → `POST /api/webhook/inbound-email` → `DemandeEntrante` → board `/demandes-entrantes`.

---

### 9.5 Outreach 45 jours (FR / Agences / Benelux)

**Purpose :** cycle commercial récurrent sur contacts déjà touchés (ou à toucher), distinct du casting Strategy.

| Pipeline | FE | Modèles | Cron |
|----------|----|---------|------|
| Clients FR | `/outreach` | `OutreachTarget` | `/api/cron/outreach` |
| Agences | `/agency-outreach` | `AgencyOutreachTarget` | `/api/cron/agency-outreach` |
| Benelux | `/marques/benelux/*` | `BeneluxOutreachTarget` | `/api/cron/benelux-outreach` |

**Pont métier (`outreach-bridge`) :** après un envoi casting / inbound / clôture négo, le contact peut être **ré-enrôlé** dans le cycle 45j (`outreachBridgedAt`, `outreachTargetRef`) — sans mélanger agences et clients FR.

**Enrichissement :** `/enrichissement` + notifs Resend (`ENRICHISSEMENT_NOTIFY_EMAIL`) quand une carto nécessite des emails.

---

### 9.6 Portail Talent

**Purpose :** espace post-publication pour le talent (collabs, factures, profil).

```
ADMIN active portail → User role TALENT lié au Talent
  → Login → /talent/dashboard
  → GET /api/talents/me/dashboard|collaborations|factures|profile
  → Collabs PUBLIE+ depuis date seuil (TALENT_PORTAL_DATE_DEBUT)
  → Upload facture → Collaboration FACTURE_RECUE → notifs équipe
```

**Demo sans DB :** `/talent-demo` / `/talent/demo` (`src/lib/talent-demo.ts`).

---

### 9.7 Gifts

```
TM crée DemandeGift (EN_ATTENTE)
  → Email Resend → Account Manager
  → AM prendre-en-charge → EN_COURS → ATTENTE_MARQUE
  → ACCEPTE | REFUSE → ENVOYE → RECU
```

**FE :** `/gifts` — **API :** `/api/gifts/*`

---

### 9.8 Press kits

```
Admin crée Batch marques (+ hubspotContactIds)
  → génération pitches IA (OpenAI / Claude)
  → Brandfetch logos
  → Lien public /kit/[slug]?ref=…
  → PageView tracking (scroll, talents vus, CTA)
  → Analytics /presskit-dashboard
```

Webhook HubSpot peut déclencher / alimenter le flux press kit.

---

### 9.9 Villa Cannes / Dinner / Ops Cannes

**Dinner (sélection créateurs) :**

```
STRATEGY_PLANNER crée DinnerCampaign + token client
  → Ajoute DinnerCreatorCandidate (PROPOSED)
  → Client déplace via /dinner-client/[token]
  → PROPOSED → APPROVED → CONTACTED → CREATOR_APPROVED | REJECTED
  → Campagne DRAFT → IN_REVIEW → FINALIZED
```

**Ops Cannes 2026** (`/cannes-2026`) : événements, présences, planning équipe (PDF), villa TV board, réservations coiffeur publiques (`/r/cannes-coiffeur`).

**Cannes Partenaires** (`/cannes-partenaires`) — module commercial dédié (séparé de Villa Cannes et des ops) :

```
Carto CANNES_CARTO (VPS, même worker que carto-pipeline2, prompt distinct)
  → Commit contacts fiche Marque + OpportuniteMarque (slug cannes-partenaires)
  → Board pipeline (À qualifier → … → Signée)
  → Envoi Gmail séquence + relance auto J+3 (projet-prospection)
  → Vue « Contactés » (envoi / relance / réponse)
```

APIs : `/api/cannes-partenaires/carto/*`, `/api/cannes-partenaires/opportunites/*`.  
Jobs tagués `CANNES_CARTO` exclus du lab `/lab/carto-pipeline2` (comme `BRAND_SIM`).

**Isolation CRM :** commit `cannesIsolated` → contacts `outreachExcluded=true`, hors file `/enrichissement` et hors cycle outreach FR. Enrichissement via `/api/cannes-partenaires/carto/enrich*` uniquement → sync `OpportuniteMarque` cannes-partenaires.

---

### 9.10 Finance / Qonto / Comptable

```
Cron qonto-sync (9h) + webhook Qonto
  → TransactionQonto (credit / debit)
  → FE /reconciliation : associe tx ↔ Document(s)
  → TransactionDocumentMatch N↔N
  → Document PAYE si montant couvert
Débits → Depense + justificatif
Espace COMPTABLE → balance, grand-livre, journaux, exports
```

**Relances factures :** cron `/api/cron/relances` toutes les 15 min (emails Resend + pont outreach).

---

### 9.11 Prospection TM (fichiers) & Dossiers admin

**A. Fichiers prospection** (`/prospection`) — style NoCRM :

```
DossierProspection → FichierProspection → ProspectionContact
  → CONTACTE → EN_NEGOC → convert → Negociation
```

**B. Dossiers admin** (`/dossiers`) — vue archive par talent (agrégation Prisma, pas de modèle dédié) : ADMIN only.

---

### 9.12 RH

SIRH : congés, remote, timesheets, notes de frais, dossier salarié, export paie Lucca.

```
Employé /rh/espace → RhRequest PENDING
  → Manager / HR approve|refuse
  → Soldes CP/RTT
Expenses: DRAFT → SUBMITTED → APPROVED → PAID
Cron rh-accrual : 1er du mois 06:15
```

---

### 9.13 Decision Center

Espace allowlisté pour demandes budget / abonnements / décisions CEO.

**FE :** `/decision-center/*` (queue, digest, matrice, droits, historique…)  
**API :** `/api/decision-center/*`  
**Modèles :** `DcRequest`, `DcPolicy`, `DcMembership`, …

---

### 9.14 Autres modules

| Module | Rôle | Entrées |
|--------|------|---------|
| Partners / Talentbook | Catalogues partenaires + tracking | `/partners`, `/talentbook` |
| Community | Suivi collabs publiées | `/(community)/community` |
| Activation stats | Reporting client | `/activation-stats`, `/r/activations/[token]` |
| Photos events | Galeries | `/evenements-photos`, `/photos` |
| Primes / objectifs | Commissions TM | `/primes`, `/objectifs` |
| Délégations TM | Relais absences | `/admin/delegations`, `/mon-absence` |
| Admin mailer | Campagnes email internes | `/admin/mailer` + cron `/api/cron/mailer` |
| Sales reply | Aide réponses IA | `/sales-reply` |
| Mobile dépenses | PWA notes de frais | `/mobile` + `/api/mobile/*` |

---

## 10. Intégrations externes

| Service | Usage | Points d’entrée |
|---------|-------|-----------------|
| **PostgreSQL** | Source de vérité | `DATABASE_URL`, Prisma |
| **NextAuth + Google** | Login plateforme | `/api/auth/[...nextauth]` |
| **Gmail API** | Envois outreach / casting / FW / inbound | OAuth `/api/auth/gmail*`, `GmailToken` |
| **Resend** | Emails branded (contrats, gifts, factures, Cannes…) | `RESEND_API_KEY` |
| **HubSpot** | Listes casting, contacts, webhook press kit | `HUBSPOT_API_KEY`, `/api/hubspot/*` |
| **Qonto** | Sync + webhook bancaire | `QONTO_*`, `/api/qonto/*`, `/api/webhooks/qonto` |
| **DocuSeal** | Signature devis / contrats | `DOCUSEAL_*`, `/api/webhooks/docuseal` |
| **Anthropic Claude** | Briefs casting, classif inbound, analyse | `ANTHROPIC_API_KEY` |
| **OpenAI** | Pitchs press kit, dédup marques, recherche talents | `OPENAI_API_KEY` |
| **AWS S3** | Photos, PDF, logos | `AWS_*`, `src/lib/s3.ts` |
| **Cloudinary** | Legacy (migration vers S3) | `CLOUDINARY_*` |
| **Brandfetch** | Logos / couleurs marques | `BRANDFETCH_API_KEY` |
| **Apify** | Stats + photos Instagram | `APIFY_TOKEN` |
| **data.gouv** | Recherche entreprise SIRET | `/api/recherche-entreprise` |
| **Google Apps Script** | Scanners boîtes talents + casting@ | `scripts/apps-script/*.js` |
| **Vercel Cron** | 12 jobs | `vercel.json` + `CRON_SECRET` |

**Absents du stack :** Stripe, Slack, SendGrid.

---

## 11. Jobs, crons et scripts

### 11.1 Crons Vercel (`vercel.json`)

Tous authentifiés via Bearer `CRON_SECRET`.

| Schedule | Path | Rôle |
|----------|------|------|
| `*/15 * * * *` | `/api/cron/relances` | Relances factures + pont outreach |
| `0 9 * * *` | `/api/cron/qonto-sync?daysBack=7` | Sync bancaire |
| `0 3 * * *` | `/api/cron/refresh-social-stats` | Stats Apify |
| `*/5 * * * *` | `/api/cron/send-scheduled-casting` | Envois casting planifiés |
| `*/15 * * * *` | `/api/cron/casting-relances` | Relances casting J+3 / J+10 |
| `0 3 * * *` | `/api/cron/marque-dedupe-ai` | Doublons marques (GPT) |
| `*/15 * * * *` | `/api/cron/outreach` | Outreach FR + FW + OpportuniteMarque |
| `*/15 * * * *` | `/api/cron/agency-outreach` | Prospection agences |
| `*/15 * * * *` | `/api/cron/benelux-outreach` | Prospection Benelux |
| `*/5 * * * *` | `/api/cron/mailer` | Mailer admin + follow-ups |
| `0 10 * * *` | `/api/cron/confirmation-reminders` | Rappels confirmations talent |
| `15 6 1 * *` | `/api/cron/rh-accrual` | Accrual congés RH mensuel |

### 11.2 Apps Script

| Fichier | Destination |
|---------|-------------|
| `scripts/apps-script/glowup-inbound-opportunity-scanner.js` | `POST /api/inbound/opportunities` |
| `scripts/apps-script/glowup-casting-inbox-scanner.js` | `POST /api/webhook/inbound-email` |
| `scripts/apps-script/glowup-inbound-catchup-chunks.js` | Rattrapage |

### 11.3 Scripts ops

Backfills outreach / marques / RH / inbound, cleanup doublons, enroll pipelines, exports Excel, seed RH / Decision Center, `register-qonto-webhook.sh`, migrate Cloudinary → S3, etc. sous `scripts/` et `prisma/scripts/`.

---

## 12. Emails et notifications

### 12.1 Canaux d’envoi

| Canal | Cas d’usage |
|-------|-------------|
| **Gmail API** | Outreach, casting, FW, inbound replies (depuis boîtes connectées) |
| **Resend** | Emails transactionnels branded (contrats, signatures, gifts, primes, Cannes coiffeur, relances facture) |

### 12.2 Templates principaux

**`src/lib/emails/`** — contrats, signatures, négociations, mentions, primes, facture talent refusée, inbound notification, talent confirmation, enrichissement…

**`src/emails/`** — gifts, Cannes coiffeur (confirmation / annulation / ops styliste)

**PDF :** `src/lib/documents/templates/DevisTemplate.tsx`, `FactureTemplate.tsx`

### 12.3 Tracking email

Pixels / redirects sous `/api/email/track/{casting|outreach|agency-outreach|benelux-outreach|fw|projet|mailer}/{open|click}` → tables `*Click` / champs open sur les targets / missions.

### 12.4 Notifications in-app

Modèle `Notification` + enum `TypeNotification`.  
API : `/api/notifications`, unread-count, read-all.  
Créées depuis collabs, gifts, inbound, decision center, contrats marque, mentions…

---

## 13. Variables d’environnement

Référence : `.env.example`. Principales catégories :

| Catégorie | Variables |
|-----------|-----------|
| DB | `DATABASE_URL` |
| Auth | `NEXTAUTH_URL`, `NEXTAUTH_SECRET`, `GOOGLE_CLIENT_ID/SECRET` |
| App URL | `NEXT_PUBLIC_BASE_URL`, `NEXT_PUBLIC_APP_URL` |
| IA | `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` |
| CRM | `HUBSPOT_API_KEY` |
| Stockage | `AWS_*`, `CLOUDINARY_*` (legacy) |
| Stats | `APIFY_TOKEN` |
| Banque | `QONTO_*`, `QONTO_WEBHOOK_SECRET` |
| Cron | `CRON_SECRET` |
| Signature | `DOCUSEAL_*`, emails agence / juriste |
| Email | `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `ENRICHISSEMENT_NOTIFY_EMAIL` |
| Inbound | `INBOUND_API_SECRET` |
| Cannes | `CANNES_COIFFEUR_*`, `NEXT_PUBLIC_CANNES_COIFFEUR_*` |
| Logos | `BRANDFETCH_API_KEY` |

> En prod, `NEXTAUTH_URL` doit être en `https://…` pour que les cookies Secure / `__Secure-` restent cohérents.

---

## 14. Patterns de développement

### 14.1 Frontend

- ~80 % des pages sont `"use client"` et chargent les données via `fetch('/api/…')` dans `useEffect`.
- Pattern fréquent : **page Server mince** → **Client Component lourd** (ex. Cannes).
- Auth UI : `useSession()` dans les layouts.
- Toasts : Sonner.
- Éditeur email riche : TipTap (`RichEmailEditor`).

### 14.2 Backend

- Route Handlers REST dans `src/app/api/**/route.ts`.
- Auth : `getAppSession()` puis gardes métier (`requireAdmin`, helpers RH / Cannes / collab-viewer…).
- Validation : Zod.
- Mutations = HTTP ; peu de Server Actions (flag experimental possible dans `next.config.ts`).

### 14.3 Sécurité

- Middleware JWT + cloisonnement par rôle.
- Surfaces sensibles (`/kit`, `/tarifs`) : noindex + blocage crawlers.
- Webhooks : secrets HMAC / Bearer, pas de session cookie.
- Impersonation réservée ADMIN.
- Callback URLs post-login sanitizées (anti open-redirect).

### 14.4 Comment ajouter un flux typique

1. Modèle / enum Prisma + migration.
2. Route API sous `src/app/api/…` avec session + Zod.
3. Lib métier dans `src/lib/…` si logique réutilisable.
4. Page sous le bon route group + entrée sidebar filtrée par `roles[]`.
5. Si envoi email : Resend template **ou** Gmail selon le canal.
6. Si job récurrent : handler `/api/cron/…` + entrée `vercel.json`.

---

## 15. Carte des flux transverses

```
┌─────────────┐   ┌──────────────┐   ┌─────────────────┐
│   Inbound   │   │   Casting    │   │ Outreach 45j ×3 │
│  (talents)  │   │ + Missions   │   │ FR/Agence/BNL   │
└──────┬──────┘   └──────┬───────┘   └────────┬────────┘
       │                 │                     │
       └────────────┬────┴─────────────────────┘
                    ▼
            ┌───────────────┐
            │  Négociation  │◄──── Prospection TM / Strategy
            └───────┬───────┘
                    │ valider
                    ▼
            ┌───────────────┐
            │ Collaboration │
            └───────┬───────┘
       ┌────────────┼────────────┬──────────────┐
       ▼            ▼            ▼              ▼
   Documents    Contrat      Portail        Qonto
   Devis/Fact.  marque       Talent         réconciliation
       │        (Juriste)    (facture)           │
       └────────────────────┬────────────────────┘
                            ▼
                         PAYÉ / clos
```

**Modules parallèles (peu branchés sur le pipeline collab) :**

- Press kits, Partners / Talentbook  
- Gifts, RH, Decision Center  
- Cannes 2026 (dinner, coiffeur, villa TV, planning)  
- Activation stats, Photos events, Admin mailer, Primes  

**Rôles × domaines (synthèse) :**

| Domaine | Qui |
|---------|-----|
| Négos / collabs | TM, HEAD_OF*, ADMIN (+ AM post-deal) |
| Casting / inbound | CASTING_MANAGER, HEAD_OF_SALES, ADMIN |
| Contact missions / projets | STRATEGY_PLANNER → Casting → Sales |
| Dinner Villa | STRATEGY_PLANNER + client token |
| Gifts | TM → Account Manager |
| Press kits | ADMIN / HEAD_OF_SALES |
| Finance / Qonto | ADMIN, COMPTABLE |
| RH | employés via `/rh/espace` |
| Talent portal | role `TALENT` |
| Dossiers admin | ADMIN only |
| Juriste | contrats marque |
| Community | collabs publiées |
| Coiffeur | Cannes uniquement |

---

## Annexes

### A. Commandes de démarrage

```bash
pnpm install
# Configurer .env à partir de .env.example
pnpm db:generate
pnpm db:migrate   # ou db:push en local
pnpm dev
```

### B. Fichiers pivots à connaître

| Fichier | Pourquoi |
|---------|----------|
| `prisma/schema.prisma` | Tout le modèle métier |
| `src/middleware.ts` | Auth + cloisonnement rôles |
| `src/lib/auth.ts` | NextAuth |
| `src/lib/getAppSession.ts` | Session API (+ impersonation) |
| `src/components/layout/sidebar.tsx` | Navigation filtrée par rôle |
| `src/lib/outreach-bridge.ts` | Pont casting/inbound → outreach 45j |
| `src/lib/contact-missions.ts` | Logique missions Strategy |
| `src/lib/hubspot.ts` | Client HubSpot casting |
| `src/lib/gmail.ts` | Envois Gmail |
| `vercel.json` | Planning des crons |
| `.env.example` | Contrat d’intégration |

### C. Glossaire rapide

| Terme | Sens |
|-------|------|
| **TM** | Talent Manager |
| **AM** | Account Manager (suivi post-deal) |
| **Carto** | Fichier Excel de contacts marques |
| **AO** | Appel d’offres (type de carto) |
| **Casting** | Prospection marques pour placer des talents |
| **Outreach 45j** | Cycle de relance commerciale récurrent |
| **Contact mission** | Unité de travail Strategy → Casting (1 talent × 1 marque) |
| **Condensation** | Regroupement de missions multi-talents sur une même marque |
| **Pont outreach** | Ré-enrôlement d’un contact dans le cycle 45j après un autre pipeline |
| **Kit** | Press kit / kit média public par marque |
| **EMV** | Estimated Media Value (simulateur) |

---

*Document généré à partir de l’état du dépôt `glowup-platform`. À mettre à jour quand un nouveau domaine, cron ou intégration majeure est ajouté.*
