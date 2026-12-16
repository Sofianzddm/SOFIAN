"use client";

/**
 * Même UI que /lab/carto-pipeline.
 * Moteur : session Contabo.
 */

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { canAccessCartoAiPipeline } from "@/lib/carto-ai/constants";
import type { CartoAiContactCandidate } from "@/lib/carto-ai/types";
import {
  buildCartoChatResearchPrompt,
  type CartoChatMarket,
} from "@/lib/carto-chat-vps/chat-prompt";
import { isCartoChatVpsJob } from "@/lib/carto-chat-vps/job-kind";
import type { CartoChatVpsPreviewResult } from "@/lib/carto-chat-vps/types";
import { BrandEnrichPanel } from "@/components/enrichissement/BrandEnrichPanel";
import {
  CartoAwaitingLaunchPanel,
  type CartoAwaitingLaunchTarget,
} from "@/components/lab/CartoAwaitingLaunchPanel";
import { portfolioDisplayName } from "@/lib/marque-portfolio";

type ContactCouche = "marque" | "agence" | "autre";
type FicheMarket = "FR" | "BENELUX" | "BOTH";
/** FR : fiche France uniquement. FR+BE : mirroir. BE seul : pas d’assign FR. */
type PipelinePhase =
  | "carto_fr"
  | "enrich_fr"
  | "carto_be"
  | "enrich_be"
  | "assign";

type CommitResult = {
  marqueId: string;
  company: string;
  market?: FicheMarket;
  fichePath?: string;
  marqueIdBe?: string;
  fichePathBe?: string;
  created: number;
  skipped: number;
  emailsAuto: number;
  queued: number;
  enrolled: number;
  agencyCreated?: number;
  agencyQueued?: number;
  agencyEnrolled?: number;
  agencyNames?: string[];
};

type MarqueHit = {
  id: string;
  nom: string;
  ville?: string;
  contactCount?: number;
};

type PortfolioOwner = {
  id: string;
  prenom: string;
  nom: string;
  email: string;
  role: string;
};

export default function CartoAiPipelineChatLabPage() {
  const { data: session, status } = useSession();
  const allowed = canAccessCartoAiPipeline({
    email: session?.user?.email,
    role: session?.user?.role,
  });

  const [company, setCompany] = useState("");
  const [domain, setDomain] = useState("");
  const [language, setLanguage] = useState<"fr" | "en">("fr");
  /** FR = France only. BOTH = mirroir FR+BE. BENELUX = fiche BE. */
  const [ficheMarket, setFicheMarket] = useState<FicheMarket>("FR");
  const [ficheQuery, setFicheQuery] = useState("");
  const [marqueId, setMarqueId] = useState<string | null>(null);
  const [marqueNom, setMarqueNom] = useState<string | null>(null);
  /** true = créer / find-or-create au commit (pas de fiche sélectionnée). */
  const [creatingFiche, setCreatingFiche] = useState(false);
  const [marqueHits, setMarqueHits] = useState<MarqueHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingHint, setLoadingHint] = useState<string | null>(null);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Runs VPS parallèles (bandeau) */
  const [vpsRuns, setVpsRuns] = useState<
    {
      endMarker: string;
      companyHint: string;
      state: string;
      answerChars: number;
      error?: string | null;
    }[]
  >([]);
  /** Dernier jeton lancé via Analyse — pour « Analyser l’écran » ciblé. */
  const [lastEndMarker, setLastEndMarker] = useState<string | null>(null);
  /** Clé file enrichissement en cours de lancement (anti double-clic). */
  const [launchingAwaitingKey, setLaunchingAwaitingKey] = useState<
    string | null
  >(null);
  const [preview, setPreview] = useState<CartoChatVpsPreviewResult | null>(
    null
  );
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [commitResult, setCommitResult] = useState<CommitResult | null>(null);
  /** Commit Benelux (étape 3) — séparé pour garder les ids FR du premier commit. */
  const [beCommitResult, setBeCommitResult] = useState<CommitResult | null>(
    null
  );
  const [pipelinePhase, setPipelinePhase] =
    useState<PipelinePhase>("carto_fr");
  const [portfolioOwners, setPortfolioOwners] = useState<PortfolioOwner[]>(
    []
  );
  const [assignPick, setAssignPick] = useState<string>("");
  const [assigning, setAssigning] = useState(false);
  const [assignedLabel, setAssignedLabel] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/marques/portfolio-owners");
        const data = await res.json().catch(() => ({}));
        if (!res.ok || cancelled) return;
        const owners = Array.isArray(data.owners)
          ? (data.owners as PortfolioOwner[])
          : [];
        if (!cancelled) setPortfolioOwners(owners);
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const q = ficheQuery.trim();
    if (q.length < 2 || marqueId) {
      if (q.length < 2) setMarqueHits([]);
      return;
    }
    const t = window.setTimeout(async () => {
      try {
        // FR+BE : on cherche la fiche France (Benelux find-or-create au commit)
    if (ficheMarket === "BENELUX") {
          const res = await fetch(
            `/api/benelux-outreach/companies?q=${encodeURIComponent(q)}`
          );
          const data = await res.json();
          if (!res.ok) return;
          const companies = Array.isArray(data.companies)
            ? data.companies
            : [];
          setMarqueHits(
            companies.map(
              (c: {
                id: string;
                nom: string;
                ville?: string;
                _count?: { contacts?: number };
              }) => ({
                id: c.id,
                nom: c.nom,
                ville: c.ville,
                contactCount: c._count?.contacts,
              })
            )
          );
          return;
        }
        const res = await fetch(
          `/api/marques/search?q=${encodeURIComponent(q)}`
        );
        const data = await res.json();
        if (!res.ok) return;
        setMarqueHits(
          Array.isArray(data.marques) ? (data.marques as MarqueHit[]) : []
        );
      } catch {
        setMarqueHits([]);
      }
    }, 250);
    return () => window.clearTimeout(t);
  }, [ficheQuery, marqueId, ficheMarket]);

  const rows = preview?.contacts || [];
  const primaryAgency =
    preview?.agencies?.find((a) => a.primary)?.name ||
    preview?.agencies?.[0]?.name ||
    null;

  function contactCouche(c: CartoAiContactCandidate): ContactCouche {
    const p = (c.perimetre || "").toLowerCase();
    const autre = p.match(/autre\s*agence\s*(.*)/i);
    if (autre) {
      const name = (autre[1] || "").trim();
      // Une seule agence citée / = primary → colonne Agence, pas "Autres"
      if (
        !primaryAgency ||
        !name ||
        name.includes(primaryAgency.toLowerCase().slice(0, 4)) ||
        primaryAgency.toLowerCase().includes(name.slice(0, 4))
      ) {
        return "agence";
      }
      return "autre";
    }
    if (primaryAgency && p.includes(primaryAgency.toLowerCase())) {
      return "agence";
    }
    if (/^agence\b|\bagence\b/.test(p)) return "agence";
    return "marque";
  }

  /** P1 → P4 (puis sans prio) — pour le classement dans chaque colonne. */
  function priorityRank(p: string | null | undefined): number {
    const s = String(p || "").toUpperCase();
    if (s.includes("P1")) return 0;
    if (s.includes("P2")) return 1;
    if (s.includes("P3")) return 2;
    if (s.includes("P4")) return 3;
    return 4;
  }

  const grouped = useMemo(() => {
    const map: Record<
      ContactCouche,
      Array<{ c: CartoAiContactCandidate; i: number }>
    > = { marque: [], agence: [], autre: [] };
    rows.forEach((c, i) => {
      map[contactCouche(c)].push({ c, i });
    });
    for (const key of Object.keys(map) as ContactCouche[]) {
      map[key].sort((a, b) => {
        const d = priorityRank(a.c.priorite) - priorityRank(b.c.priorite);
        if (d !== 0) return d;
        return a.i - b.i;
      });
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, primaryAgency]);

  const selectedRows = useMemo(
    () => rows.filter((_, i) => selected[String(i)]),
    [rows, selected]
  );

  function rowKey(c: CartoAiContactCandidate, i: number): string {
    return `${i}:${c.marche}:${c.prenom || ""}:${c.nom}:${c.linkedinUrl || ""}`;
  }

  function applyPreview(result: CartoChatVpsPreviewResult) {
    setPreview({
      ...result,
      similarBrands: Array.isArray(result.similarBrands)
        ? result.similarBrands
        : [],
    });
    const next: Record<string, boolean> = {};
    result.contacts.forEach((_, i) => {
      next[String(i)] = true;
    });
    setSelected(next);
  }

  /** File enrichissement → remplit le formulaire solo + lance Analyse. */
  function launchFromAwaiting(target: CartoAwaitingLaunchTarget) {
    const name = target.company.trim();
    if (!name) return;
    setLaunchingAwaitingKey(target.key);
    setError(null);
    setCompany(name);
    setDomain("");
    setFicheMarket(target.market);
    setFicheQuery(name);
    setMarqueHits([]);
    setCommitResult(null);
    setBeCommitResult(null);
    if (target.marqueId) {
      setMarqueId(target.marqueId);
      setMarqueNom(name);
      setCreatingFiche(false);
    } else {
      setMarqueId(null);
      setMarqueNom(name);
      setCreatingFiche(true);
    }
    setPipelinePhase(target.market === "BENELUX" ? "carto_be" : "carto_fr");
    // Ne bloque pas la file : Contabo accepte jusqu’à 15 en parallèle.
    void runPreview({
      company: name,
      ficheMarket: target.market,
      marqueId: target.marqueId,
      marqueNom: name,
      keepFiche: true,
    });
    window.setTimeout(() => {
      setLaunchingAwaitingKey((cur) => (cur === target.key ? null : cur));
    }, 1200);
    requestAnimationFrame(() => {
      document
        .getElementById("carto-solo-classement")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  /** Marque lookalike post-analyse → même flux (préremplit + Analyse). */
  function launchSimilarBrand(nameRaw: string, website?: string | null) {
    const name = nameRaw.trim();
    if (!name || loading) return;
    const market: FicheMarket =
      ficheMarket === "BENELUX" || ficheMarket === "BOTH"
        ? ficheMarket
        : "FR";
    const domainGuess = (() => {
      const w = String(website || "").trim();
      if (!w) return "";
      try {
        const u = new URL(w.startsWith("http") ? w : `https://${w}`);
        return u.hostname.replace(/^www\./i, "");
      } catch {
        return "";
      }
    })();
    setError(null);
    setPreview(null);
    setSelected({});
    setCompany(name);
    setDomain(domainGuess);
    setFicheQuery(name);
    setMarqueHits([]);
    setCommitResult(null);
    setBeCommitResult(null);
    setMarqueId(null);
    setMarqueNom(name);
    setCreatingFiche(true);
    setFicheMarket(market);
    setPipelinePhase(market === "BENELUX" ? "carto_be" : "carto_fr");
    void runPreview({
      company: name,
      ficheMarket: market,
      marqueId: null,
      marqueNom: name,
      keepFiche: true,
    });
    requestAnimationFrame(() => {
      document
        .getElementById("carto-solo-classement")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  /** Libellés UI sans « ChatGPT » / « IA » / « OpenAI ». */
  function sanitizeUiError(msg: string): string {
    const s = String(msg || "").trim();
    if (!s) return "Erreur";
    if (/non connecté|login-wall|session expir/i.test(s)) {
      return "Session d’analyse déconnectée — reconnecte le navigateur Contabo.";
    }
    if (
      /champ prompt.*introuvable|prompt.*introuvable|target page.*closed|browser has been closed|evaluate-failed/i.test(
        s
      )
    ) {
      return "Navigateur Contabo instable (champ de saisie introuvable) — relance Chrome CDP sur Contabo puis réessaie.";
    }
    return s
      .replace(/\bChatGPT\b/gi, "session")
      .replace(/\bOpenAI\b/gi, "service")
      .replace(/\bIA\b/g, "analyse")
      .replace(/\bChat VPS\b/gi, "session d’analyse")
      .replace(/\bVPS\b/g, "Contabo");
  }

  async function runPreview(opts?: {
    company?: string;
    ficheMarket?: FicheMarket;
    marqueId?: string | null;
    marqueNom?: string | null;
    /** Conserve la fiche pré-remplie (file enrichissement). */
    keepFiche?: boolean;
  }) {
    /** Suite FR→BE : on garde commitResult / fiche BE. Sinon reset. */
    const continuingFromFr =
      !opts?.keepFiche &&
      pipelinePhase === "carto_be" &&
      Boolean(commitResult?.marqueIdBe);
    const selectedFiche: FicheMarket =
      opts?.ficheMarket ?? ficheMarket;
    const market: CartoChatMarket =
      continuingFromFr || selectedFiche === "BENELUX" ? "BENELUX" : "FR";
    const companyName = (opts?.company ?? company).trim();
    const domainName = domain.trim();

    setError(null);
    setLoading(true);
    setLoadingHint(
      market === "BENELUX" ? "Analyse Benelux en cours" : "Analyse en cours"
    );
    setPreview(null);
    setSelected({});
    if (continuingFromFr) {
      setPipelinePhase("carto_be");
    } else if (opts?.keepFiche) {
      setPipelinePhase(market === "BENELUX" ? "carto_be" : "carto_fr");
      if (opts.marqueId) {
        setMarqueId(opts.marqueId);
        setMarqueNom(opts.marqueNom || companyName);
        setCreatingFiche(false);
      } else {
        setMarqueId(null);
        setMarqueNom(opts.marqueNom || companyName);
        setCreatingFiche(true);
      }
      setFicheQuery(companyName);
      setMarqueHits([]);
    } else {
      setCommitResult(null);
      setBeCommitResult(null);
      setMarqueId(null);
      setMarqueNom(null);
      setFicheQuery("");
      setMarqueHits([]);
      setCreatingFiche(false);
      setPipelinePhase(market === "BENELUX" ? "carto_be" : "carto_fr");
    }
    try {
      const chatPrompt = buildCartoChatResearchPrompt({
        marque: companyName,
        market,
      });

      // 1) Lance Chat en async (réponse HTTP immédiate — plus de cutoff navigateur)
      const startRes = await fetch("/api/lab/carto-pipeline2/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          company: companyName,
          domain: domainName || undefined,
          language,
          mode: "vps_start",
          chatPrompt,
        }),
      });
      const startData = (await startRes.json().catch(() => ({}))) as {
        error?: string;
        startedAt?: number;
        promptPreview?: string;
        company?: string;
        endMarker?: string;
      };
      if (!startRes.ok && startRes.status !== 202) {
        throw new Error(
          sanitizeUiError(startData.error || "Impossible de lancer l’analyse")
        );
      }

      // 2) Poll jusqu’au jeton Chat (pas de timeout tant que le job tourne)
      let idleDeadline = Date.now() + 30 * 60_000;
      const ourStartedAt = Number(startData.startedAt || Date.now());
      /** Jeton unique de CE lancement (même marque → nouvel id à chaque Analyse). */
      const ourEndMarker = String(startData.endMarker || "").trim();
      if (!ourEndMarker) {
        throw new Error(
          "Marker de fin manquant au lancement — impossible de distinguer l’ancien fil"
        );
      }
      setLastEndMarker(ourEndMarker);
      let sawRunning = false;
      let lastChars = 0;
      let peakChars = 0;
      let lastStructureErr = "";
      /** Chars à l’écran au lancement — pour ignorer l’ancien GLOWUP_CART_DONE. */
      let baselineChars = -1;
      let sawFreshAnswer = false;

      const tryStructure = async (): Promise<boolean> => {
        setLoadingHint("Classement des contacts");
        const rescue = await fetch("/api/lab/carto-pipeline2/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            company: companyName,
            domain: domainName || undefined,
            language,
            market,
            mode: "read_screen",
            // Toujours LE jeton de CE run (jamais un ancien)
            endMarker: ourEndMarker || undefined,
          }),
        });
        const data = await rescue.json().catch(() => ({}));
        if (!rescue.ok) {
          const err = (data as { error?: string }).error || "";
          lastStructureErr = err;
          setLoadingHint("Analyse en cours");
          // Ancien fil / mauvaise marque / mauvais jeton → on continue d'attendre
          if (
            /autre marque|ne mentionne pas|relance|marker manquant|encore ancienne/i.test(
              err
            )
          ) {
            return false;
          }
          // Crédits OpenAI / clé → stop tout de suite (sinon timeout trompeur)
          if (/credit|quota|billing|openai|api key|OPENAI/i.test(err)) {
            throw new Error(err);
          }
          throw new Error(err || "Échec analyse");
        }
        const result = data as CartoChatVpsPreviewResult;
        if (!result.contacts?.length) {
          lastStructureErr = "Réponse lue mais 0 contact extrait (API / parse)";
          setLoadingHint("Analyse en cours");
          return false;
        }
        applyPreview(result);
        return true;
      };

      while (Date.now() < idleDeadline) {
        await new Promise((r) => setTimeout(r, 2000));
        const hRes = await fetch("/api/lab/carto-pipeline2/health", {
          cache: "no-store",
        });
        const h = (await hRes.json().catch(() => ({}))) as {
          busy?: boolean;
          lastAnswerChars?: number;
          hasEndMarker?: boolean;
          endMarker?: string | null;
          slots?: { total?: number; free?: number; busy?: number };
          job?: {
            state?: string;
            error?: string | null;
            answerChars?: number;
            startedAt?: number;
            promptPreview?: string;
            endMarker?: string;
            hasCertifiedAnswer?: boolean;
            companyHint?: string;
          };
          jobs?: {
            state?: string;
            error?: string | null;
            answerChars?: number;
            startedAt?: number;
            promptPreview?: string;
            endMarker?: string;
            hasCertifiedAnswer?: boolean;
            companyHint?: string;
            kind?: string;
          }[];
          error?: string;
        };

        // Bandeau : jobs carto seulement (pas Fil outreach mail / roster)
        if (Array.isArray(h.jobs)) {
          setVpsRuns(
            h.jobs
              .filter(
                (j) =>
                  ["queued", "running", "done", "error"].includes(
                    String(j.state || "")
                  ) &&
                  isCartoChatVpsJob({
                    promptPreview: j.promptPreview,
                    companyHint: j.companyHint,
                    kind: j.kind,
                  })
              )
              .slice(0, 15)
              .map((j) => ({
                endMarker: String(j.endMarker || ""),
                companyHint: String(
                  j.companyHint || j.promptPreview || ""
                ).slice(0, 40),
                state: String(j.state || ""),
                answerChars: Number(j.answerChars || 0),
                error: j.error,
              }))
          );
        }

        // ★ Job de CE run (parallèle) — pas seulement le « primary »
        const ourJob =
          (h.jobs || []).find((j) => j.endMarker === ourEndMarker) ||
          (h.job?.endMarker === ourEndMarker ? h.job : undefined);

        const jobState =
          ourJob?.state ||
          (h.job?.endMarker === ourEndMarker ? h.job.state : undefined) ||
          "idle";
        const markerMatches = Boolean(ourJob);
        const jobIsOurs = markerMatches;

        if (
          (jobState === "running" || jobState === "queued") &&
          jobIsOurs
        ) {
          sawRunning = true;
          // Tant que Chat tourne : pas de timeout lab (suit le VPS jusqu’au jeton)
          idleDeadline = Date.now() + 30 * 60_000;
        }

        const screenChars = Number(h.lastAnswerChars || 0);
        const jobChars = Number(ourJob?.answerChars || 0);
        const chars = Math.max(jobChars, jobIsOurs ? jobChars : 0);

        if (jobState === "error" && jobIsOurs) {
          const certified =
            Boolean(ourJob?.hasCertifiedAnswer) ||
            (h.hasEndMarker && h.endMarker === ourEndMarker);
          // Ancrages trop stricts / faux rejet : si le texte est long, classer quand même
          const recoverable =
            certified ||
            (Number(ourJob?.answerChars || 0) >= 8000 &&
              /ancrages livrable/i.test(String(ourJob?.error || "")));
          if (recoverable && (await tryStructure())) return;
          throw new Error(
            sanitizeUiError(ourJob?.error || "Erreur session d’analyse")
          );
        }
        if (baselineChars < 0) {
          baselineChars = screenChars;
          peakChars = jobChars || screenChars;
          lastChars = jobChars || screenChars;
        }
        // Nouveau fil : job qui génère vraiment (parallèle = ne pas se fier à l'écran global)
        if (
          (jobIsOurs && jobState === "running" && jobChars >= 200) ||
          (jobIsOurs && jobState === "done") ||
          (jobIsOurs && jobState === "queued")
        ) {
          sawFreshAnswer = true;
        }
        if (chars > peakChars + 60) {
          peakChars = chars;
        }
        lastChars = chars;

        if (jobIsOurs && (jobState === "running" || jobState === "queued")) {
          setLoadingHint(
            jobState === "queued"
              ? `En file — ${companyName}`
              : `Analyse ${companyName} · ${jobChars || 0} chars`
          );
        }

        const ourCertified = Boolean(ourJob?.hasCertifiedAnswer);

        // Fin de CE run
        if (
          jobIsOurs &&
          sawFreshAnswer &&
          (ourCertified ||
            (jobState === "done" &&
              !ourJob?.error &&
              (ourCertified ||
                (h.hasEndMarker && h.endMarker === ourEndMarker) ||
                jobChars >= 1200)))
        ) {
          if (await tryStructure()) return;
        }

        void ourStartedAt;
        void lastChars;
      }

      if (await tryStructure()) return;
      throw new Error(
        lastStructureErr
          ? `Timeout: ${lastStructureErr}`
          : "Timeout: pas de contacts — réessaie Analyse (ou Analyser l’écran si la réponse est prête)"
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Erreur";
      setError(
        /failed to fetch|networkerror|load failed/i.test(msg)
          ? "Connexion coupée — souvent plusieurs analyses d’un coup. Relance la marque."
          : sanitizeUiError(msg)
      );
    } finally {
      setLoading(false);
      setLoadingHint(null);
    }
  }

  /** Structure la réponse déjà affichée dans Chrome VPS (sans renvoyer). */
  async function runReadScreen() {
    setError(null);
    setLoading(true);
    setLoadingHint("Analyse en cours");
    try {
      const companyKey = company.trim().toLowerCase();
      const hintMatch = (hintRaw: string) => {
        const hint = hintRaw.toLowerCase().replace(/\*+/g, "").trim();
        if (!hint || !companyKey) return false;
        return hint.includes(companyKey) || companyKey.includes(hint);
      };

      // Santé VPS : retrouver le jeton done de CETTE marque (après reload / parallèle)
      let endMarker = lastEndMarker || undefined;
      if (!endMarker) {
        const hRes = await fetch("/api/lab/carto-pipeline2/health", {
          cache: "no-store",
        });
        const h = (await hRes.json().catch(() => ({}))) as {
          jobs?: {
            endMarker?: string;
            companyHint?: string;
            promptPreview?: string;
            kind?: string;
            state?: string;
            hasCertifiedAnswer?: boolean;
            finishedAt?: number;
            startedAt?: number;
          }[];
        };
        const candidates = (h.jobs || [])
          .filter(
            (j) =>
              j.state === "done" &&
              j.endMarker &&
              isCartoChatVpsJob({
                promptPreview: j.promptPreview,
                companyHint: j.companyHint,
                kind: j.kind,
              }) &&
              hintMatch(String(j.companyHint || ""))
          )
          .sort(
            (a, b) =>
              Number(b.finishedAt || b.startedAt || 0) -
              Number(a.finishedAt || a.startedAt || 0)
          );
        endMarker = candidates[0]?.endMarker || undefined;
      }
      if (!endMarker) {
        const fromRuns = vpsRuns.find(
          (r) => r.state === "done" && r.endMarker && hintMatch(r.companyHint)
        );
        endMarker = fromRuns?.endMarker;
      }
      if (!endMarker) {
        throw new Error(
          "Aucun jeton pour cette marque — relance Analyse (évite de lire une autre marque en parallèle)"
        );
      }
      setLastEndMarker(endMarker);

      const readMarket: CartoChatMarket =
        pipelinePhase === "carto_be" || ficheMarket === "BENELUX"
          ? "BENELUX"
          : "FR";
      const res = await fetch("/api/lab/carto-pipeline2/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          company: company.trim(),
          domain: domain.trim() || undefined,
          language,
          market: readMarket,
          mode: "read_screen",
          endMarker,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Échec lecture écran");
      applyPreview(data as CartoChatVpsPreviewResult);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur");
    } finally {
      setLoading(false);
      setLoadingHint(null);
    }
  }

  async function runCommit() {
    if (!preview || selectedRows.length === 0) return;
    const frBeContinuation =
      pipelinePhase === "carto_be" &&
      Boolean(commitResult?.marqueIdBe);
    const targetName = (
      marqueNom ||
      ficheQuery.trim() ||
      preview.company ||
      company
    ).trim();

    const beId = commitResult?.marqueIdBe || null;
    const commitMarqueId = frBeContinuation
      ? beId
      : creatingFiche
        ? null
        : marqueId;

    if (!commitMarqueId && !creatingFiche && !targetName) {
      setError(
        frBeContinuation
          ? "Étape 3 : fiche Benelux manquante — reviens à l’enrichissement FR"
          : "Étape 1 : sélectionne une fiche, ou crée-en une (FR / Benelux / FR+BE)"
      );
      return;
    }
    if (!targetName) {
      setError("Nom de marque requis");
      return;
    }
    setError(null);
    setCommitting(true);
    try {
      // FR = France uniquement (plus de coquille BE liée en douce).
      // BOTH = mirroir contacts FR+BE. BENELUX = fiche BE.
      const commitMarket: FicheMarket = frBeContinuation
        ? "BENELUX"
        : ficheMarket === "BENELUX" ||
            (pipelinePhase === "carto_be" && !commitResult?.marqueIdBe)
          ? "BENELUX"
          : ficheMarket === "BOTH"
            ? "BOTH"
            : "FR";

      const res = await fetch("/api/lab/carto-pipeline/commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          company: targetName,
          // Pas d’id → find-or-create côté serveur (création)
          marqueId:
            creatingFiche && !frBeContinuation
              ? undefined
              : commitMarqueId || undefined,
          domain: preview.domain || domain.trim() || undefined,
          language,
          market: commitMarket,
          selectedRows,
          skipAutoEnrich: true,
          // Mirroir contacts uniquement si l’utilisateur a choisi FR+BE.
          mirrorBeContacts: commitMarket === "BOTH" ? true : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Échec enregistrement");
      const result = data as CommitResult;
      if (frBeContinuation || commitMarket === "BENELUX") {
        if (frBeContinuation || commitResult) {
          // Garde les ids FR du premier commit
          setBeCommitResult(result);
          if (!commitResult) setCommitResult(result);
        } else {
          setCommitResult(result);
          setBeCommitResult(result);
        }
        setPipelinePhase("enrich_be");
      } else if (commitMarket === "BOTH" && result.marqueIdBe) {
        // FR+BE : contacts déjà sur les 2 fiches — pas de 2ᵉ carto Benelux
        setCommitResult(result);
        setBeCommitResult({
          ...result,
          marqueId: result.marqueIdBe,
          fichePath: result.fichePathBe || result.fichePath,
          market: "BENELUX",
        });
        setPipelinePhase("enrich_fr");
      } else {
        setCommitResult(result);
        setBeCommitResult(null);
        setPipelinePhase("enrich_fr");
      }

    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur");
    } finally {
      setCommitting(false);
    }
  }

  function continueToBeneluxCarto() {
    if (!commitResult?.marqueIdBe) {
      setError("Fiche Benelux non créée — impossible de continuer");
      return;
    }
    setError(null);
    setPreview(null);
    setSelected({});
    setBeCommitResult(null);
    setMarqueId(commitResult.marqueIdBe);
    setMarqueNom(commitResult.company);
    setFicheQuery(commitResult.company);
    setCreatingFiche(false);
    setMarqueHits([]);
    setPipelinePhase("carto_be");
  }

  /** Id marque FR à attribuer (portefeuille = CRM France uniquement). */
  function frMarqueIdForAssign(): string | null {
    if (!commitResult) return null;
    if (ficheMarket === "BENELUX" && !commitResult.marqueIdBe) {
      // Commit BE seul → pas d’assign portefeuille FR
      return null;
    }
    // BOTH / FR : marqueId = FR. Après commit BE, commitResult FR est conservé.
    return commitResult.marqueId || null;
  }

  function goToAssign() {
    const id = frMarqueIdForAssign();
    if (!id) {
      setError(
        "Attribution portefeuille disponible uniquement sur une fiche France"
      );
      return;
    }
    // FR+BE mirroir : pas de 2ᵉ carto. FR seul : pas de passage BE auto.
    // (Ancien parcours « FR → coquille BE » retiré — FR reste sur la fiche France.)
    setError(null);
    setAssignPick("");
    setAssignedLabel(null);
    setPipelinePhase("assign");
  }

  async function runAssign() {
    const id = frMarqueIdForAssign();
    if (!id) {
      setError("Fiche France manquante");
      return;
    }
    if (!assignPick) {
      setError("Choisis Leyna ou Joey");
      return;
    }
    setError(null);
    setAssigning(true);
    try {
      const res = await fetch(`/api/marques/${id}/assign`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          assignedToId: assignPick,
          marqueIdBe: commitResult?.marqueIdBe || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Attribution impossible");
      }
      const owner = data.assignedTo as PortfolioOwner | undefined;
      const name = owner ? portfolioDisplayName(owner) : "Attribué";
      const onBoth =
        ficheMarket === "BOTH" ||
        data.appliedToBenelux === true ||
        Boolean(commitResult?.marqueIdBe);
      setAssignedLabel(
        onBoth ? `${name} · FR + Benelux (lié)` : name
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur");
    } finally {
      setAssigning(false);
    }
  }

  function resetPipeline() {
    setPipelinePhase("carto_fr");
    setCommitResult(null);
    setBeCommitResult(null);
    setPreview(null);
    setSelected({});
    setAssignPick("");
    setAssignedLabel(null);
    setError(null);
    clearMarque();
  }

  function pickMarque(m: MarqueHit) {
    setMarqueId(m.id);
    setMarqueNom(m.nom);
    setFicheQuery(m.nom);
    setCreatingFiche(false);
    setMarqueHits([]);
  }

  function draftCreateFiche() {
    const nom = (
      ficheQuery.trim() ||
      preview?.company ||
      company
    ).trim();
    if (!nom) {
      setError("Indique un nom de marque à créer");
      return;
    }
    setError(null);
    setMarqueId(null);
    setMarqueNom(nom);
    setFicheQuery(nom);
    setCreatingFiche(true);
    setMarqueHits([]);
  }

  function clearMarque() {
    setMarqueId(null);
    setMarqueNom(null);
    setCreatingFiche(false);
    setFicheQuery("");
    setMarqueHits([]);
  }

  function switchFicheMarket(next: FicheMarket) {
    if (next === ficheMarket) return;
    const wasBenelux = ficheMarket === "BENELUX";
    const nextBenelux = next === "BENELUX";
    setFicheMarket(next);
    // FR ↔ BOTH : même cible France — garde preview, sélection et fiche.
    // FR/BOTH ↔ BE : autre type de fiche → reset marque seulement.
    // Ne jamais vider preview/commit : sinon retour « page d'accueil » après Analyse.
    if (wasBenelux !== nextBenelux) {
      clearMarque();
    }
    if (!preview && !commitResult) {
      setPipelinePhase(nextBenelux ? "carto_be" : "carto_fr");
    }
  }

  function ficheMarketLabel(m: FicheMarket = ficheMarket) {
    if (m === "BOTH") return "FR + Benelux";
    if (m === "BENELUX") return "Benelux";
    // fallthrough FR
    return "France";
  }

  if (status === "loading") {
    return <div className="p-8 text-sm text-gray-500">Chargement…</div>;
  }

  if (!allowed) {
    return (
      <div className="mx-auto max-w-lg py-20 text-center">
        <p className="text-lg text-red-600">Lab non disponible</p>
        <p className="mt-2 text-sm text-gray-500">
          Accès restreint (allowlist + rôle).
        </p>
      </div>
    );
  }

  if (pipelinePhase === "assign" && commitResult) {
    const frId = frMarqueIdForAssign();
    const dualFiche = Boolean(commitResult.marqueIdBe);
    const beStillTodo = dualFiche && !beCommitResult;
    return (
      <div className="mx-auto max-w-5xl space-y-6 p-6">
        <div>
          <p className="text-xs uppercase tracking-wide text-amber-700">
            Lab caché · carto ·{" "}
            {beStillTodo
              ? "trop tôt — Benelux pas fait"
              : dualFiche
                ? "étape 5 · attribution"
                : "fin · attribution"}
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-gray-900">
            Attribuer le client · {commitResult.company}
          </h1>
          <p className="mt-1 text-sm text-gray-500">
            {beStillTodo
              ? "L’attribution vient après l’enrichissement Benelux. Reprends l’analyse BE d’abord."
              : dualFiche
                ? "Leyna ou Joey — attribution sur la fiche FR et la fiche Benelux liée."
                : "Portefeuille Leyna ou Joey — les mails sales partiront depuis sa boîte."}
          </p>
        </div>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        )}

        {beStillTodo ? (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
            <p className="flex-1 text-sm text-amber-950">
              Ordre : enrich FR → analyse BE (3) → enrich BE (4) → attribution
              (5).
            </p>
            <button
              type="button"
              onClick={continueToBeneluxCarto}
              className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white"
            >
              Aller à l’étape 3 · analyse Benelux
            </button>
          </div>
        ) : assignedLabel ? (
          <div className="space-y-4 rounded-xl border border-emerald-200 bg-emerald-50 p-5">
            <p className="text-sm font-medium text-emerald-900">
              Attribué à {assignedLabel}
            </p>
            <div className="flex flex-wrap gap-3">
              {commitResult.fichePath ? (
                <Link
                  href={commitResult.fichePath}
                  className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white"
                >
                  Ouvrir fiche FR
                </Link>
              ) : null}
              {commitResult.fichePathBe ? (
                <Link
                  href={commitResult.fichePathBe}
                  className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800"
                >
                  Ouvrir fiche Benelux
                </Link>
              ) : null}
              <button
                type="button"
                onClick={resetPipeline}
                className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800"
              >
                Nouvelle marque
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4 rounded-xl border border-gray-200 bg-white p-5">
            {!frId ? (
              <p className="text-sm text-gray-600">
                Pas de fiche France à attribuer (parcours Benelux seul).
              </p>
            ) : portfolioOwners.length === 0 ? (
              <p className="text-sm text-gray-600">
                Aucun owner portefeuille trouvé (Leyna / Joey).
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {portfolioOwners.map((o) => {
                  const label = portfolioDisplayName(o);
                  const selected = assignPick === o.id;
                  return (
                    <button
                      key={o.id}
                      type="button"
                      onClick={() => setAssignPick(o.id)}
                      className={`rounded-lg px-4 py-2.5 text-sm font-medium ${
                        selected
                          ? "bg-gray-900 text-white"
                          : "border border-gray-300 text-gray-800 hover:bg-gray-50"
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => void runAssign()}
                disabled={assigning || !assignPick || !frId}
                className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                {assigning
                  ? "Attribution…"
                  : dualFiche
                    ? "Confirmer · FR + Benelux"
                    : "Confirmer l’attribution"}
              </button>
              <button
                type="button"
                onClick={() =>
                  setPipelinePhase(
                    dualFiche || ficheMarket === "BENELUX"
                      ? "enrich_be"
                      : "enrich_fr"
                  )
                }
                className="text-sm text-gray-600 underline"
              >
                Retour enrichissement
              </button>
            </div>
          </div>
        )}

        {!beStillTodo && (preview?.similarBrands?.length ?? 0) > 0 ? (
          <div className="overflow-hidden rounded-xl border border-emerald-200 bg-emerald-50/40">
            <div className="border-b border-emerald-200 bg-emerald-50 px-4 py-2.5">
              <p className="text-sm font-semibold text-emerald-950">
                Suite · marques similaires à prospecter
              </p>
              <p className="text-xs text-emerald-900/80">
                Après la carto de <strong>{preview?.company}</strong> — lance la
                suivante en un clic.
              </p>
            </div>
            <ul className="divide-y divide-emerald-100 bg-white">
              {preview!.similarBrands.map((b) => (
                <li
                  key={b.name}
                  className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-sm"
                >
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-gray-900">{b.name}</p>
                    <p className="mt-0.5 text-xs text-gray-500">
                      {b.reason || "—"}
                      {b.website ? (
                        <>
                          {" · "}
                          <a
                            href={b.website}
                            target="_blank"
                            rel="noreferrer"
                            className="text-blue-600 hover:underline"
                          >
                            site
                          </a>
                        </>
                      ) : null}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => launchSimilarBrand(b.name, b.website)}
                    className="shrink-0 rounded-md bg-gray-900 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                  >
                    Lancer la carto
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    );
  }

  const enrichActive =
    (pipelinePhase === "enrich_fr" || pipelinePhase === "enrich_be") &&
    (commitResult || beCommitResult);
  const enrichIsBe = pipelinePhase === "enrich_be";
  const enrichSource = enrichIsBe
    ? beCommitResult ||
      (commitResult?.marqueIdBe
        ? {
            ...commitResult,
            marqueId: commitResult.marqueIdBe,
            fichePath: commitResult.fichePathBe || commitResult.fichePath,
            market: "BENELUX" as FicheMarket,
          }
        : null)
    : commitResult;

  if (enrichActive && enrichSource) {
    // FR → puis BE : après enrich FR, enchaîner analyse BE.
    // FR+BE : contacts déjà mirroirés — on peut attribuer après enrich FR.
    const showContinueBe =
      pipelinePhase === "enrich_fr" &&
      Boolean(commitResult?.marqueIdBe) &&
      ficheMarket !== "BOTH" &&
      !beCommitResult;
    const canAssignFr = Boolean(frMarqueIdForAssign());
    // FR seul, FR+BE mirroir, ou après enrich BE — pas pendant « continuer vers BE ».
    const showFinishAssign = canAssignFr && !showContinueBe;

    return (
      <div className="mx-auto max-w-5xl space-y-6 p-6">
        <div>
          <p className="text-xs uppercase tracking-wide text-amber-700">
            Lab caché · carto · étape {enrichIsBe ? "4" : "2"}
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-gray-900">
            Enrichissement {enrichIsBe ? "Benelux" : "France"} ·{" "}
            {enrichSource.company}
          </h1>
          <p className="mt-1 text-sm text-gray-500">
            {enrichSource.created} ajouté(s) · {enrichSource.skipped} déjà
            présents · fiche{" "}
            {enrichIsBe
              ? "Benelux"
              : ficheMarketLabel(enrichSource.market || ficheMarket)}
            {enrichSource.fichePath ? (
              <>
                {" · "}
                <Link
                  href={enrichSource.fichePath}
                  className="underline hover:text-gray-800"
                >
                  {enrichIsBe ||
                  (enrichSource.market || ficheMarket) === "BENELUX"
                    ? "ouvrir Benelux"
                    : "ouvrir FR"}
                </Link>
              </>
            ) : null}
            {!enrichIsBe && commitResult?.fichePathBe ? (
              <>
                {" · "}
                <Link
                  href={commitResult.fichePathBe}
                  className="underline hover:text-gray-800"
                >
                  ouvrir Benelux
                </Link>
              </>
            ) : null}
          </p>
        </div>

        {(enrichSource.agencyQueued || 0) +
          (enrichSource.agencyCreated || 0) +
          (enrichSource.agencyEnrolled || 0) >
        0 ? (
          <div className="rounded-xl border border-violet-200 bg-violet-50 px-4 py-3 text-sm text-violet-950">
            <p className="font-medium">
              Contacts agence → Prospection Agences
              {enrichIsBe ? " 🇧🇪" : " 🇫🇷"}
              {enrichSource.agencyNames?.length
                ? ` (${enrichSource.agencyNames.join(", ")})`
                : ""}
            </p>
            <p className="mt-1 text-violet-800/90">
              {(enrichSource.agencyQueued || 0) > 0
                ? `${enrichSource.agencyQueued} sans mail → file `
                : null}
              {(enrichSource.agencyQueued || 0) > 0 ? (
                <Link
                  href="/enrichissement?tab=agences"
                  className="font-semibold underline"
                >
                  /enrichissement · Agences
                </Link>
              ) : null}
              {(enrichSource.agencyEnrolled || 0) > 0
                ? `${(enrichSource.agencyQueued || 0) > 0 ? " · " : ""}${enrichSource.agencyEnrolled} déjà en cycle → `
                : null}
              {(enrichSource.agencyEnrolled || 0) > 0 ? (
                <Link
                  href="/agency-outreach"
                  className="font-semibold underline"
                >
                  /agency-outreach
                </Link>
              ) : null}
              . Ils restent aussi ici pour l’enrichissement + sur la fiche
              client ; le cycle part en Prospection Agences (pas clients).
            </p>
          </div>
        ) : null}

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        )}

        {showContinueBe ? (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
            <p className="flex-1 text-sm text-amber-950">
              Enrichissement FR terminé. Suite : analyse Benelux → enrich BE →
              attribution (FR + BE).
            </p>
            <button
              type="button"
              onClick={continueToBeneluxCarto}
              className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white"
            >
              Continuer · analyse Benelux (étape 3)
            </button>
          </div>
        ) : showFinishAssign ? (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3">
            <p className="flex-1 text-sm text-emerald-950">
              {ficheMarket === "BOTH"
                ? "Contacts déjà sur FR + Benelux — valide les mails puis attribue Leyna ou Joey."
                : enrichIsBe
                  ? "Enrichissement Benelux — valide les mails puis attribue Leyna ou Joey (FR + Benelux lié)."
                  : "Valide les mails puis attribue Leyna ou Joey (portefeuille FR)."}
            </p>
            <button
              type="button"
              onClick={goToAssign}
              className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white"
            >
              Terminé · attribuer le client
            </button>
          </div>
        ) : null}

        <BrandEnrichPanel
          marqueId={enrichSource.marqueId}
          market={enrichIsBe ? "BENELUX" : "FR"}
          company={enrichSource.company}
          fichePath={enrichSource.fichePath}
          onBack={() =>
            setPipelinePhase(enrichIsBe ? "carto_be" : "carto_fr")
          }
          onReadyComplete={() => {
            // Dès validation des mails → écran d’attribution (même en FR seul).
            if (showContinueBe || !canAssignFr) return;
            goToAssign();
          }}
        />
      </div>
    );
  }

  /** Étape 3 : fiche BE déjà créée au commit FR (FR ou FR+BE). */
  const isFrBeBeneluxPass =
    pipelinePhase === "carto_be" && Boolean(commitResult?.marqueIdBe);

  const cartoStepLabel = isFrBeBeneluxPass
    ? "étape 3 · analyse Benelux"
    : ficheMarket === "BOTH"
      ? "étape 1 · analyse France"
      : ficheMarket === "BENELUX"
        ? "étape 1 · analyse Benelux"
        : "étape 1 · analyse France";

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-6">
      <div>
        <p className="text-xs uppercase tracking-wide text-amber-700">
          Lab caché · carto · {cartoStepLabel}
        </p>
        <h1 className="mt-1 text-2xl font-semibold text-gray-900">
          {isFrBeBeneluxPass
            ? "Benelux → contacts influence"
            : "Marque → contacts influence"}
        </h1>
        {isFrBeBeneluxPass ? (
          <p className="mt-1 text-sm text-gray-500">
            Fiche Benelux liée · {commitResult?.company}
            {commitResult?.fichePathBe ? (
              <>
                {" · "}
                <Link
                  href={commitResult.fichePathBe}
                  className="underline hover:text-gray-800"
                >
                  ouvrir
                </Link>
              </>
            ) : null}
          </p>
        ) : null}
      </div>

      <div
        id="carto-solo-classement"
        className="space-y-3 rounded-xl border border-gray-200 bg-white p-4"
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block text-sm sm:col-span-1">
            <span className="mb-1 block text-gray-700">Marque</span>
            <input
              value={company}
              onChange={(e) => {
                setCompany(e.target.value);
                if (domain.trim()) setDomain("");
              }}
              placeholder="NYX"
              className="w-full rounded-lg border border-gray-300 px-3 py-2"
            />
          </label>
          <label className="block text-sm sm:col-span-1">
            <span className="mb-1 block text-gray-700">Domaine (optionnel)</span>
            <input
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="nyxcosmetics.fr"
              className="w-full rounded-lg border border-gray-300 px-3 py-2"
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-gray-700">Langue</span>
            <select
              value={language}
              onChange={(e) =>
                setLanguage(e.target.value === "en" ? "en" : "fr")
              }
              className="w-full rounded-lg border border-gray-300 px-3 py-2"
            >
              <option value="fr">FR</option>
              <option value="en">EN</option>
            </select>
          </label>
        </div>
        {!isFrBeBeneluxPass ? (
          <div className="space-y-1.5">
            <span className="block text-sm text-gray-700">Marché à analyser</span>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  ["FR", "🇫🇷 FR seul"],
                  ["BOTH", "FR+BE (les 2)"],
                  ["BENELUX", "🇧🇪 BE seul"],
                ] as const
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => switchFicheMarket(m)}
                  disabled={loading}
                  className={`rounded-lg px-3 py-1.5 text-sm font-medium disabled:opacity-50 ${
                    ficheMarket === m
                      ? "bg-gray-900 text-white"
                      : "border border-gray-300 text-gray-700 hover:bg-gray-50"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {ficheMarket === "BENELUX" ? (
              <p className="text-xs text-amber-800">
                Analyse ciblée Benelux uniquement — pas de passe France.
              </p>
            ) : ficheMarket === "BOTH" ? (
              <p className="text-xs text-emerald-800">
                1 analyse : les contacts sont enregistrés sur FR + fiche BE liée.
              </p>
            ) : (
              <p className="text-xs text-gray-500">
                Analyse France uniquement — rien n’est écrit sur la fiche Benelux.
              </p>
            )}
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void runPreview()}
            disabled={!company.trim()}
            className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            title="Tu peux lancer plusieurs marques en parallèle (max 15)"
          >
            {loading
              ? loadingHint || "Analyse en cours"
              : pipelinePhase === "carto_be" || ficheMarket === "BENELUX"
                ? "Analyse Benelux"
                : "Analyse"}
          </button>
          <button
            type="button"
            onClick={runReadScreen}
            disabled={!company.trim()}
            className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 disabled:opacity-50"
            title="Si la réponse est déjà affichée côté Contabo"
          >
            Analyser l’écran
          </button>
        </div>
        {vpsRuns.some((r) =>
          ["queued", "running"].includes(r.state)
        ) && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
            <div className="font-medium">Runs carto en cours (max 15)</div>
            <ul className="mt-1 space-y-0.5">
              {vpsRuns
                .filter((r) =>
                  ["queued", "running", "done", "error"].includes(r.state)
                )
                .slice(0, 15)
                .map((r) => (
                  <li key={r.endMarker || r.companyHint}>
                    <span className="font-medium">
                      {r.companyHint || r.endMarker.slice(-8) || "—"}
                    </span>
                    {" · "}
                    {r.state}
                    {r.state === "running" || r.state === "done"
                      ? ` · ${r.answerChars} chars`
                      : ""}
                    {r.error ? ` · ${r.error.slice(0, 60)}` : ""}
                  </li>
                ))}
            </ul>
          </div>
        )}
      </div>

      {!isFrBeBeneluxPass ? (
        <CartoAwaitingLaunchPanel
          launchingKey={launchingAwaitingKey}
          onLaunch={(t) => launchFromAwaiting(t)}
        />
      ) : null}

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {preview && (
        <div className="space-y-4">
          {(
            [
              {
                key: "marque" as const,
                title: "1 · Marque (direct)",
                sub: "Contacts internes / groupe",
              },
              {
                key: "agence" as const,
                title: primaryAgency
                  ? `2 · Agence · ${primaryAgency}`
                  : "2 · Agence",
                sub: "Mandat influence / RP",
              },
              {
                key: "autre" as const,
                title: "3 · Autres partenaires",
                sub: "One-shot / mandat annexe",
              },
            ] as const
          ).map(({ key, title, sub }) => {
            const items = grouped[key];
            return (
              <div
                key={key}
                className="overflow-hidden rounded-xl border border-gray-200 bg-white"
              >
                <div className="flex items-center justify-between border-b bg-gray-50 px-4 py-2.5">
                  <div>
                    <p className="text-sm font-semibold text-gray-900">
                      {title}
                    </p>
                    <p className="text-xs text-gray-500">{sub}</p>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-gray-600">
                    <input
                      type="checkbox"
                      checked={
                        items.length > 0 &&
                        items.every(({ i }) => selected[String(i)])
                      }
                      onChange={(e) => {
                        setSelected((prev) => {
                          const next = { ...prev };
                          items.forEach(({ i }) => {
                            next[String(i)] = e.target.checked;
                          });
                          return next;
                        });
                      }}
                      disabled={items.length === 0}
                    />
                    Tout ({items.length})
                  </label>
                </div>

                {items.length === 0 ? (
                  <p className="px-4 py-6 text-center text-sm text-gray-400">
                    Aucun contact dans cette catégorie
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="min-w-full text-left text-sm">
                      <thead className="border-b bg-white text-xs uppercase text-gray-500">
                        <tr>
                          <th className="px-3 py-2" />
                          <th className="px-3 py-2">Prio</th>
                          <th className="px-3 py-2">Prénom</th>
                          <th className="px-3 py-2">Nom</th>
                          <th className="px-3 py-2">Ce qu&apos;ils font</th>
                          <th className="px-3 py-2">LinkedIn</th>
                        </tr>
                      </thead>
                      <tbody>
                        {items.map(({ c, i }) => (
                          <tr
                            key={rowKey(c, i)}
                            className="border-b last:border-0"
                          >
                            <td className="px-3 py-2">
                              <input
                                type="checkbox"
                                checked={Boolean(selected[String(i)])}
                                onChange={(e) =>
                                  setSelected((prev) => ({
                                    ...prev,
                                    [String(i)]: e.target.checked,
                                  }))
                                }
                              />
                            </td>
                            <td className="whitespace-nowrap px-3 py-2">
                              {c.priorite || "—"}
                            </td>
                            <td className="px-3 py-2">{c.prenom || "—"}</td>
                            <td className="px-3 py-2 font-medium">{c.nom}</td>
                            <td className="px-3 py-2">
                              <div>{c.poste || "—"}</div>
                              {c.perimetre && (
                                <div className="mt-0.5 text-xs text-gray-500">
                                  {c.perimetre}
                                </div>
                              )}
                              {c.note && (
                                <div className="mt-0.5 line-clamp-2 text-xs text-gray-400">
                                  {c.note}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2">
                              {c.linkedinUrl ? (
                                <a
                                  href={c.linkedinUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-blue-600 hover:underline"
                                >
                                  Profil
                                </a>
                              ) : (
                                "—"
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}

          <div className="space-y-4 rounded-xl border border-gray-200 bg-white p-4">
            <div className="space-y-3 border-b border-gray-100 pb-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                  {isFrBeBeneluxPass
                    ? "Étape 3 · Fiche Benelux"
                    : "Étape 1 · Fiche client"}
                </p>
                <p className="mt-0.5 text-sm text-gray-900">
                  {isFrBeBeneluxPass
                    ? `Enregistre ${selectedRows.length} contact${selectedRows.length > 1 ? "s" : ""} sur la fiche Benelux`
                    : `Choisis la fiche ${selectedRows.length} contact${selectedRows.length > 1 ? "s" : ""} sélectionné${selectedRows.length > 1 ? "s" : ""}`}
                </p>
              </div>
              {isFrBeBeneluxPass ? (
                <p className="text-sm text-emerald-800">
                  Fiche Benelux · {marqueNom || commitResult?.company || company}
                  {commitResult?.fichePathBe ? (
                    <>
                      {" · "}
                      <Link
                        href={commitResult.fichePathBe}
                        className="underline"
                      >
                        ouvrir
                      </Link>
                    </>
                  ) : null}
                </p>
              ) : (
                <>
                  <div className="flex flex-wrap gap-2">
                    {(
                      [
                        ["FR", "🇫🇷 FR seul"],
                        ["BOTH", "FR+BE (les 2)"],
                        ["BENELUX", "BE seul"],
                      ] as const
                    ).map(([m, label]) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => switchFicheMarket(m)}
                        className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
                          ficheMarket === m
                            ? "bg-gray-900 text-white"
                            : "border border-gray-300 text-gray-700 hover:bg-gray-50"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {ficheMarket === "BOTH" ? (
                    <p className="text-xs text-emerald-800">
                      Les contacts sélectionnés partent sur la fiche FR et la
                      fiche Benelux liée — pas de 2ᵉ analyse.
                    </p>
                  ) : ficheMarket === "FR" ? (
                    <p className="text-xs text-amber-800">
                      Après l’enrichissement FR : analyse BE → enrich BE →
                      attribution Leyna/Joey (les deux fiches).
                    </p>
                  ) : (
                    <p className="text-xs text-amber-800">
                      Parcours Benelux seul — enregistre sur la fiche BE, enrichis,
                      sans attribution portefeuille FR.
                    </p>
                  )}
                  <label className="relative block max-w-md text-sm">
                    <span className="mb-1 block text-gray-700">
                      {ficheMarket === "BENELUX"
                        ? "Rechercher une fiche Benelux"
                        : "Rechercher une fiche France (Benelux lié auto)"}
                    </span>
                    <input
                      value={ficheQuery}
                      onChange={(e) => {
                        setFicheQuery(e.target.value);
                        setMarqueId(null);
                        setMarqueNom(null);
                        setCreatingFiche(false);
                      }}
                      placeholder={preview.company || "Rechercher ou créer…"}
                      className="w-full rounded-lg border border-gray-300 px-3 py-2"
                      autoComplete="off"
                    />
                    {marqueHits.length > 0 && !marqueId && !creatingFiche && (
                      <ul className="absolute z-20 mt-1 max-h-48 w-full overflow-auto rounded-lg border border-gray-200 bg-white shadow-lg">
                        {marqueHits.slice(0, 8).map((m) => (
                          <li key={m.id}>
                            <button
                              type="button"
                              onClick={() => pickMarque(m)}
                              className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-gray-50"
                            >
                              <span className="font-medium text-gray-900">
                                {m.nom}
                              </span>
                              <span className="text-xs text-gray-400">
                                {ficheMarket === "BENELUX" ? "Benelux" : "FR"}
                                {typeof m.contactCount === "number"
                                  ? ` · ${m.contactCount}`
                                  : ""}
                              </span>
                            </button>
                          </li>
                        ))}
                        <li className="border-t border-gray-100">
                          <button
                            type="button"
                            onClick={draftCreateFiche}
                            className="w-full px-3 py-2 text-left text-sm font-medium text-emerald-800 hover:bg-emerald-50"
                          >
                            Créer «{" "}
                            {(
                              ficheQuery.trim() ||
                              preview.company ||
                              company ||
                              "…"
                            ).trim()}{" "}
                            » ({ficheMarketLabel()})
                          </button>
                        </li>
                      </ul>
                    )}
                    {!marqueId &&
                      !creatingFiche &&
                      ficheQuery.trim().length >= 2 && (
                        <button
                          type="button"
                          onClick={draftCreateFiche}
                          className="mt-2 text-xs font-medium text-emerald-800 underline"
                        >
                          Créer « {ficheQuery.trim()} » · {ficheMarketLabel()}
                        </button>
                      )}
                    {(marqueId || creatingFiche) && marqueNom ? (
                      <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-emerald-700">
                        {creatingFiche ? "Création" : "Fiche"}{" "}
                        {ficheMarketLabel()} : {marqueNom}
                        {ficheMarket === "BOTH" && creatingFiche
                          ? " (FR + Benelux)"
                          : ficheMarket === "BOTH" && !creatingFiche
                            ? " (+ Benelux lié auto)"
                            : ""}
                        <button
                          type="button"
                          onClick={clearMarque}
                          className="underline"
                        >
                          changer
                        </button>
                      </p>
                    ) : (
                      <p className="mt-1 text-xs text-gray-500">
                        Sélectionne une fiche existante, ou crée-en une si elle
                        n&apos;existe pas
                      </p>
                    )}
                  </label>
                </>
              )}
            </div>

            <div className="space-y-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                  {isFrBeBeneluxPass
                    ? "Étape 4 · Enrichissement Benelux"
                    : "Étape 2 · Enrichissement"}
                </p>
                <p className="mt-0.5 text-sm text-gray-900">
                  {isFrBeBeneluxPass
                    ? "Enregistre sur la fiche Benelux puis enrichis (emails, langue)"
                    : ficheMarket === "BOTH"
                      ? "Enregistre les contacts sur FR + Benelux, puis enrichis / attribue"
                      : "Enregistre sur la/les fiche(s) puis enrichis ici (emails, FR/BE, langue FR/EN par contact)"}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={runCommit}
                  disabled={
                    committing ||
                    selectedRows.length === 0 ||
                    (isFrBeBeneluxPass
                      ? !(
                          commitResult?.marqueIdBe ||
                          marqueId ||
                          ficheQuery.trim() ||
                          preview.company
                        )
                      : !(
                          marqueId ||
                          creatingFiche ||
                          ficheQuery.trim() ||
                          preview.company
                        ))
                  }
                  className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
                >
                  {committing
                    ? "Enregistrement…"
                    : isFrBeBeneluxPass
                      ? `Passer à l'enrichissement Benelux (${selectedRows.length})`
                      : ficheMarket === "BOTH"
                        ? `Enregistrer sur FR + Benelux (${selectedRows.length})`
                        : `Passer à l'enrichissement (${selectedRows.length})`}
                </button>
                <span className="text-xs text-gray-500">
                  {isFrBeBeneluxPass
                    ? `→ ${marqueNom || commitResult?.company || "Benelux"}`
                    : marqueId || creatingFiche
                      ? `→ ${marqueNom} · ${ficheMarketLabel()}${creatingFiche ? " · création" : ""}`
                      : "Sélectionne ou crée une fiche (étape 1)"}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
