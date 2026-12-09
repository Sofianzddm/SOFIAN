import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { getLeynaExchangeContext } from "@/lib/leyna-exchange-context";
import { buildDraftPrepBrief } from "@/lib/draft-prep-brief";
import {
  appBaseUrl,
  internalJobHeaders,
  isCastingFitExternalWorker,
} from "@/lib/internal-job-auth";
import { isTalentIndividualProspectingBrief } from "@/lib/project-research-brief";

export type CreateIndivDraftItemInput = {
  missionId: string;
  talentId?: string | null;
  brandName: string;
};

export async function createIndivDraftJob(args: {
  userId: string;
  talentId?: string | null;
  items: CreateIndivDraftItemInput[];
}): Promise<{ jobId: string }> {
  const items = args.items
    .map((it, i) => ({
      missionId: String(it.missionId || "").trim(),
      talentId: it.talentId ? String(it.talentId).trim() : null,
      brandName: String(it.brandName || "").trim() || "Marque",
      sortOrder: i,
    }))
    .filter((it) => it.missionId);

  if (items.length === 0) {
    throw new Error("Aucune mission à traiter.");
  }

  const job = await prisma.castingIndivDraftJob.create({
    data: {
      userId: args.userId,
      talentId: args.talentId ? String(args.talentId).trim() : null,
      status: "pending",
      totalMissions: items.length,
      items: {
        create: items.map((it) => ({
          missionId: it.missionId,
          talentId: it.talentId,
          brandName: it.brandName,
          sortOrder: it.sortOrder,
          status: "pending",
        })),
      },
    },
    select: { id: true },
  });

  return { jobId: job.id };
}

export async function requestCancelIndivDraftJob(jobId: string, userId: string) {
  const job = await prisma.castingIndivDraftJob.findFirst({
    where: { id: jobId, userId },
  });
  if (!job) return null;
  return prisma.castingIndivDraftJob.update({
    where: { id: jobId },
    data: {
      cancelRequested: true,
      status: "cancelled",
      finishedAt: new Date(),
      currentBrandName: null,
    },
  });
}

export async function getIndivDraftJobForUser(jobId: string, userId: string) {
  return prisma.castingIndivDraftJob.findFirst({
    where: { id: jobId, userId },
    include: {
      items: { orderBy: { sortOrder: "asc" } },
    },
  });
}

type BrandResearch = {
  recentCampaigns?: string;
  newProducts?: string;
  availabilityFrEu?: string;
  brandPositioning?: string;
  influenceStrategy?: string;
  error?: string;
};

async function internalPostLocalBrand(
  body: Record<string, unknown>
): Promise<{ ok: boolean; status: number; data: BrandResearch }> {
  try {
    const { researchOneBrand } = await import(
      "@/app/api/casting/brand-research/route"
    );
    const brandName = String(body.brandName || "").trim();
    if (!brandName) {
      return { ok: false, status: 400, data: { error: "brandName requis" } };
    }
    const focusRaw = String(body.availabilityFocus || "FR").toUpperCase();
    const focus = focusRaw === "BE" || focusRaw === "BENELUX" ? "BE" : "FR";
    const parsed = await researchOneBrand(brandName, focus, undefined, undefined, {
      talentProspecting: true,
      forceRefresh: false,
    });
    return { ok: true, status: 200, data: parsed as BrandResearch };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Erreur brand-research locale";
    return { ok: false, status: 502, data: { error: msg } };
  }
}

async function internalPost<T = Record<string, unknown>>(
  path: string,
  body: unknown
): Promise<{ ok: boolean; status: number; data: T }> {
  // Worker Contabo : pas de self-HTTP vers l’app (source des « fetch failed »).
  // Brand research a un export direct — on l’appelle in-process.
  if (
    !process.env.VERCEL &&
    path === "/api/casting/brand-research" &&
    body &&
    typeof body === "object"
  ) {
    return internalPostLocalBrand(body as Record<string, unknown>) as Promise<{
      ok: boolean;
      status: number;
      data: T;
    }>;
  }

  const url = `${appBaseUrl()}${path}`;
  const maxAttempts = 4;
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: internalJobHeaders(),
        body: JSON.stringify(body),
        // DNS Contabo parfois >10s (défaut undici) → timeout connect trop court.
        signal: AbortSignal.timeout(180_000),
      });
      const data = (await res.json().catch(() => ({}))) as T;
      return { ok: res.ok, status: res.status, data };
    } catch (e) {
      lastErr = e;
      const msg = e instanceof Error ? e.message : String(e);
      const cause =
        e && typeof e === "object" && "cause" in e
          ? String((e as { cause?: { code?: string; message?: string } }).cause?.code ||
              (e as { cause?: { message?: string } }).cause?.message ||
              "")
          : "";
      // Self-HTTP Vercel / DNS Contabo : « fetch failed » → retry.
      if (
        attempt < maxAttempts &&
        /fetch failed|ECONNRESET|ECONNREFUSED|socket|UND_ERR|timeout|abort|Connect Timeout/i.test(
          `${msg} ${cause}`
        )
      ) {
        await new Promise((r) => setTimeout(r, 1000 * attempt));
        continue;
      }
      throw new Error(
        `Appel interne ${path} échoué (${msg || "réseau"}${cause ? ` / ${cause}` : ""}) — base ${url.replace(/\/api\/.*$/, "")}`
      );
    }
  }
  throw lastErr instanceof Error
    ? lastErr
    : new Error(`Appel interne ${path} échoué`);
}

type TalentResearchItem = {
  talentId: string;
  name: string;
  whoTheyAre: string;
  whatTheyDo?: string;
  profileAnalysis?: string;
  contentThemes: string;
  whyRelevant: string;
  proofPoints: string;
  sourcesUsed?: string;
};

/** Note sur la carte pipeline pourquoi la rédaction auto a sauté / échoué. */
async function noteMissionDraftFailure(
  missionId: string,
  reason: string
): Promise<void> {
  const mid = String(missionId || "").trim();
  const msg = String(reason || "").trim().slice(0, 600);
  if (!mid || !msg) return;
  try {
    const row = await prisma.contactMission.findUnique({
      where: { id: mid },
      select: { castingResearchSnapshot: true },
    });
    const prev =
      row?.castingResearchSnapshot &&
      typeof row.castingResearchSnapshot === "object" &&
      !Array.isArray(row.castingResearchSnapshot)
        ? (row.castingResearchSnapshot as Record<string, unknown>)
        : {};
    await prisma.contactMission.update({
      where: { id: mid },
      data: {
        castingResearchSnapshot: {
          ...prev,
          draftFailure: {
            reason: msg,
            at: new Date().toISOString(),
          },
        },
      },
    });
  } catch (e) {
    console.warn(`[indiv-draft-job] noteMissionDraftFailure ${mid}:`, e);
  }
}

async function processOneMissionItem(itemId: string): Promise<{
  ok: boolean;
  brandName: string;
  error?: string;
}> {
  const item = await prisma.castingIndivDraftItem.findUnique({
    where: { id: itemId },
  });
  if (!item) return { ok: false, brandName: "?", error: "Item manquant" };

  const mission = await prisma.contactMission.findUnique({
    where: { id: item.missionId },
    include: {
      talent: {
        select: {
          id: true,
          prenom: true,
          nom: true,
          pays: true,
          instagram: true,
          niches: true,
          stats: { select: { igFollowers: true, ttFollowers: true } },
        },
      },
      marque: { select: { id: true, nom: true } },
    },
  });

  if (!mission) {
    return { ok: false, brandName: item.brandName, error: "Mission introuvable" };
  }
  // Déjà envoyée → skip sans appeler Grok.
  if (mission.sentAt || mission.stage === "SENT") {
    return { ok: true, brandName: item.brandName };
  }
  // Snapshot research (réutilisable pour regen prompt sans refaire les recherches).
  const snapExisting =
    mission.castingResearchSnapshot &&
    typeof mission.castingResearchSnapshot === "object"
      ? (mission.castingResearchSnapshot as Record<string, unknown>)
      : null;
  const { isCurrentIndivSalesPromptVersion, INDIV_SALES_PROMPT_VERSION } =
    await import("@/lib/indiv-sales-copy");
  const existingPromptVersion = String(snapExisting?.promptVersion || "").trim();
  const { isIndivDraftManuallyEdited } = await import("@/lib/indiv-sales-copy");
  const manuallyEdited = isIndivDraftManuallyEdited(
    snapExisting,
    mission.draftEmailBody
  );
  const needsPromptRegen =
    mission.stage === "DRAFTED_FOR_VALIDATION" &&
    Boolean(String(mission.draftEmailSubject || "").trim()) &&
    Boolean(String(mission.draftEmailBody || "").trim()) &&
    Boolean(snapExisting?.brandResearch) &&
    Boolean(snapExisting?.talentResearch) &&
    !isCurrentIndivSalesPromptVersion(existingPromptVersion) &&
    !manuallyEdited;

  // Déjà un brouillon prêt avec prompt courant → skip sans Grok.
  if (
    mission.stage === "DRAFTED_FOR_VALIDATION" &&
    String(mission.draftEmailSubject || "").trim() &&
    String(mission.draftEmailBody || "").trim() &&
    !needsPromptRegen
  ) {
    return { ok: true, brandName: item.brandName };
  }
  // Concurrence uniquement : un autre item *en cours* sur la même mission.
  // Ne PAS skipper sur un ancien `done` — un item peut être "done" alors que la
  // mission est encore TO_DRAFT (faux succès / draft reset) et bloquerait à jamais.
  const siblingRunning = await prisma.castingIndivDraftItem.findFirst({
    where: {
      missionId: item.missionId,
      id: { not: item.id },
      status: "running",
      job: { status: { in: ["pending", "running"] } },
    },
    select: { id: true },
  });
  if (siblingRunning) {
    return { ok: true, brandName: item.brandName };
  }
  if (
    mission.recontactHoldUntil &&
    mission.recontactHoldUntil.getTime() > Date.now()
  ) {
    return { ok: true, brandName: item.brandName };
  }

  const brandName =
    (mission.marque?.nom || mission.targetBrand || item.brandName).trim() ||
    item.brandName;
  const talent = mission.talent;
  if (!talent?.id) {
    return { ok: false, brandName, error: "Talent manquant sur la mission" };
  }
  const talentName = `${talent.prenom || ""} ${talent.nom || ""}`.trim() || "Talent";
  const { isBelgianPays } = await import("@/lib/pays");
  const talentBelgian = isBelgianPays(
    (talent as { pays?: string | null }).pays
  );
  const marketFocus = talentBelgian ? "BENELUX" : "FR";
  const availabilityFocus = talentBelgian ? "BE" : "FR";

  // Portefeuille AVANT recherches / scan — branche Joey = cold, zéro Gmail.
  const { resolveIndivAssignedSender } = await import(
    "@/lib/indiv-sales-copy/mission-sender-server"
  );
  const { isJoeySender } = await import("@/lib/outreach-mail-vps/prompt");
  const {
    canRunCommercialIntelAgent,
    isFreshCommercialIntelOnMission,
    isValidCommercialIntelSnapshot,
  } = await import("@/lib/commercial-intelligence-agent");
  // Propagation admin_test : créateur ADMIN du job (flag global off pendant tests).
  const jobMeta = await prisma.castingIndivDraftJob.findUnique({
    where: { id: item.jobId },
    select: { userId: true },
  });
  const jobCreator = jobMeta?.userId
    ? await prisma.user.findUnique({
        where: { id: jobMeta.userId },
        select: { role: true },
      })
    : null;
  const snapAccess = String(
    (snapExisting as { commercialIntelligenceAccess?: string } | null)
      ?.commercialIntelligenceAccess || ""
  );
  const adminTest =
    snapAccess === "admin_test" ||
    String(jobCreator?.role || "").toUpperCase() === "ADMIN";
  const agentAccess = canRunCommercialIntelAgent({
    contactMissionId: mission.id,
    role: jobCreator?.role || null,
    adminTest,
  });
  const agentEnabled = agentAccess.allowed;
  const portfolio = await resolveIndivAssignedSender({
    contactMissionId: mission.id,
    marqueId: mission.marqueId,
    strictNoSilentLeynaFallback: agentEnabled,
  });
  if (agentEnabled && portfolio.invalidAssignment) {
    return {
      ok: false,
      brandName,
      error:
        portfolio.invalidAssignmentReason ||
        "Affectation commerciale incohérente — revue manuelle (pas de bascule Leyna).",
    };
  }
  const fromEmail = (portfolio.fromEmail || "").trim().toLowerCase();
  const joeyCold =
    isJoeySender(fromEmail) || portfolio.voice === "joey";

  const projectBrief = {
    talentId: talent.id,
    projectTitle: null,
    projectDescription: null,
    creatorName: talentName,
    targetBrand: brandName,
    strategyReason: mission.strategyReason,
    recommendedAngle: mission.recommendedAngle,
    objective: mission.objective,
    deliverables: null,
    angles: null,
    timeline: null,
    budgetRange: null,
    dos: mission.dos,
    donts: mission.donts,
    draftContext: mission.draftContext,
  };

  // 1–2) Brand + talent research (réutilise snapshot si regen prompt v2)
  let brandResearch: BrandResearch;
  let talentResearch: TalentResearchItem[];
  if (
    needsPromptRegen &&
    snapExisting?.brandResearch &&
    Array.isArray(snapExisting.talentResearch) &&
    (snapExisting.talentResearch as unknown[]).length > 0
  ) {
    const br = snapExisting.brandResearch as Record<string, unknown>;
    brandResearch = {
      recentCampaigns: String(br.recentCampaigns || ""),
      newProducts: String(br.newProducts || ""),
      availabilityFrEu: String(br.availabilityFrEu || ""),
      brandPositioning: String(br.brandPositioning || ""),
      influenceStrategy: String(br.influenceStrategy || ""),
    };
    talentResearch = snapExisting.talentResearch as TalentResearchItem[];
  } else {
    const brandRes = await internalPost<BrandResearch>(
      "/api/casting/brand-research",
      {
        brandName,
        availabilityFocus,
        projectBrief,
      }
    );
    if (!brandRes.ok || brandRes.data.error) {
      return {
        ok: false,
        brandName,
        error:
          brandRes.data.error ||
          `Analyse marque impossible (HTTP ${brandRes.status})`,
      };
    }
    brandResearch = {
      recentCampaigns: String(brandRes.data.recentCampaigns || ""),
      newProducts: String(brandRes.data.newProducts || ""),
      availabilityFrEu: String(brandRes.data.availabilityFrEu || ""),
      brandPositioning: String(brandRes.data.brandPositioning || ""),
      influenceStrategy: String(brandRes.data.influenceStrategy || ""),
    };

    const talentRes = await internalPost<{
      talents?: TalentResearchItem[];
      error?: string;
    }>("/api/casting/talent-research", {
      brandName,
      talentIds: [talent.id],
      projectBrief,
    });
    if (!talentRes.ok || talentRes.data.error) {
      return {
        ok: false,
        brandName,
        error:
          talentRes.data.error ||
          `Analyse talent impossible (HTTP ${talentRes.status})`,
      };
    }
    talentResearch = Array.isArray(talentRes.data.talents)
      ? talentRes.data.talents
      : [];
    if (talentResearch.length === 0) {
      return { ok: false, brandName, error: "Analyse talent vide" };
    }
  }

  // Contacts mission + CRM : talent belge → uniquement clients BE si dispo.
  const { loadBrandContactsFrAndBe, selectContactsForTalentMarket } =
    await import("@/lib/crm-brand-contacts");
  type DraftContact = {
    id: string;
    firstname: string;
    lastname: string;
    email: string;
    role: string;
    language: "fr" | "en";
    market?: string | null;
  };
  const rawContacts = Array.isArray(mission.clientContacts)
    ? (mission.clientContacts as Array<Record<string, unknown>>)
    : [];
  let contacts: DraftContact[] = rawContacts
    .map((c, i) => {
      const email = String(c.email || "").trim();
      if (!email.includes("@")) return null;
      return {
        id: String(c.id || `${mission.id}-c-${i}`),
        firstname: String(c.firstname || "").trim(),
        lastname: String(c.lastname || "").trim(),
        email,
        role: String(c.role || "").trim(),
        language:
          String(c.language || "").toLowerCase() === "en" ? ("en" as const) : ("fr" as const),
        market: String(c.market || "").trim().toUpperCase() || null,
      };
    })
    .filter((c): c is NonNullable<typeof c> => Boolean(c));

  try {
    const crmRows = await loadBrandContactsFrAndBe({
      marqueIds: mission.marqueId ? [mission.marqueId] : [],
      brandNames: [brandName],
      requireEmail: true,
    });
    const crmMapped: DraftContact[] = crmRows.map((c) => ({
      id: c.id,
      firstname: c.firstname,
      lastname: c.lastname,
      email: c.email,
      role: c.role,
      language: c.language,
      market: c.market,
    }));
    const crmPicked = selectContactsForTalentMarket(crmMapped, {
      talentBelgian,
    });
    const localPicked = selectContactsForTalentMarket(contacts, {
      talentBelgian,
    });
    if (talentBelgian && crmPicked.length > 0) {
      contacts = crmPicked;
    } else if (localPicked.length > 0) {
      contacts = localPicked;
    } else {
      contacts = crmPicked;
    }
  } catch {
    contacts = selectContactsForTalentMarket(contacts, { talentBelgian });
  }

  let recipientEmails = contacts.map((c) => c.email);

  const emptyLeyna: Awaited<ReturnType<typeof getLeynaExchangeContext>> = {
    hasExchange: false,
    hasSentNoReplyOnly: false,
    tone: null,
    bannerLabel: joeyCold
      ? "Compte Joey — cold prospecting · pas de scan Gmail"
      : "Commercial Intelligence Agent — pas de pré-scan Leyna/Grok",
    alerts: [],
    promptBlockFr: "",
    promptBlockEn: "",
    scanStatus: "empty",
    fetchedAt: new Date().toISOString(),
    contacts: [],
  };

  /**
   * Agent path (flag) : remplace getLeynaExchangeContext + Contabo/Grok.
   * Legacy path : inchangé (scan Leyna + commercial history Contabo).
   */
  let leyna: Awaited<ReturnType<typeof getLeynaExchangeContext>> = emptyLeyna;
  let commercialHistorySnap: Record<string, unknown> | null = null;
  let commercialIntelligenceSnap: Record<string, unknown> | null = null;
  let agentPromptVersion: string | null = null;

  if (joeyCold) {
    // Zéro Gmail / zéro agent.
  } else if (agentEnabled) {
    if (!mission.marqueId) {
      return {
        ok: false,
        brandName,
        error:
          "marqueId manquant — Commercial Intelligence Agent impossible (revue manuelle).",
      };
    }
    try {
      const {
        runCommercialIntelligenceAgent,
        commercialIntelToIndivHistory,
        snapshotCommercialIntelligence,
        INDIV_SALES_AGENT_PROMPT_VERSION,
        persistCommercialIntelOnMission,
      } = await import("@/lib/commercial-intelligence-agent");
      agentPromptVersion = INDIV_SALES_AGENT_PROMPT_VERSION;

      const reuseExisting =
        isFreshCommercialIntelOnMission(snapExisting) &&
        isValidCommercialIntelSnapshot(snapExisting?.commercialIntelligence);

      if (reuseExisting) {
        commercialIntelligenceSnap = snapExisting!
          .commercialIntelligence as Record<string, unknown>;
        const ctx = commercialIntelligenceSnap.context as {
          decision?: string;
          decisionReason?: string;
          scanStatus?: string;
          contacts?: Array<{ email?: string | null }>;
        };
        const glo = commercialIntelligenceSnap.global as {
          decision?: string;
          scanStatus?: string;
          lastInboundAt?: string | null;
          contacts?: Array<{ email?: string | null }>;
        };
        const decision = String(ctx?.decision || glo?.decision || "").toUpperCase();
        const scanStatus = String(ctx?.scanStatus || glo?.scanStatus || "ok");
        commercialHistorySnap = {
          analyzedAt: String(
            snapExisting?.commercialIntelligenceSavedAt ||
              new Date().toISOString()
          ),
          fromCache: true,
          source: "commercial-intel-agent-mission-reuse",
          scanStatus,
          synthesis: commercialIntelligenceSnap,
          exchangeRefs: {},
        };
        leyna = {
          ...emptyLeyna,
          hasExchange:
            Boolean(glo?.lastInboundAt) ||
            (glo?.contacts || []).length > 0 ||
            (ctx?.contacts || []).length > 0,
          bannerLabel: `Commercial Intelligence · ${decision} (réutilisé)`,
          scanStatus:
            scanStatus === "failed"
              ? "failed"
              : scanStatus === "empty"
                ? "empty"
                : "ok",
          fetchedAt: new Date().toISOString(),
        };
        {
          const {
            resolveCommercialSendGatesFromSnapshot,
            assertCanDraftCommercial,
          } = await import("@/lib/commercial-intelligence-agent/send-gates");
          const gates = resolveCommercialSendGatesFromSnapshot({
            commercialIntelligence: commercialIntelligenceSnap,
            indivPipeline: true,
          });
          // canDraft est la source de vérité (opt-out contact ≠ block marque).
          const draftOk = assertCanDraftCommercial(gates);
          if (!draftOk.ok) {
            return {
              ok: false,
              brandName,
              error:
                draftOk.error ||
                String(commercialIntelligenceSnap.suspendReason || "") ||
                (decision === "BLOCK"
                  ? String(ctx?.decisionReason || "") ||
                    "Décision BLOCK — rédaction annulée."
                  : "Rédaction bloquée par la politique commerciale."),
            };
          }
        }
        if (decision === "MANUAL_REVIEW" && scanStatus === "failed") {
          return {
            ok: false,
            brandName,
            error:
              String(ctx?.decisionReason || "") ||
              "Analyse Gmail en échec — ne pas traiter en cold (revue manuelle).",
          };
        }
        if (recipientEmails.length === 0) {
          recipientEmails = Array.from(
            new Set(
              [...(ctx?.contacts || []), ...(glo?.contacts || [])]
                .map((c) => String(c.email || "").trim().toLowerCase())
                .filter((e) => e.includes("@"))
            )
          );
        }
      } else {
        let lastProgressWrite = 0;
        const intel = await runCommercialIntelligenceAgent({
          marqueId: mission.marqueId,
          brandName,
          talentId: talent.id,
          talentName,
          recipientEmails,
          contactMissionId: mission.id,
          onProgress: async (p) => {
            const now = Date.now();
            if (now - lastProgressWrite < 800) return;
            lastProgressWrite = now;
            try {
              await prisma.castingIndivDraftJob.update({
                where: { id: item.jobId },
                data: {
                  currentBrandName: brandName,
                  error: JSON.stringify({
                    kind: "commercial_intel_progress",
                    at: new Date().toISOString(),
                    brandName,
                    step: p.step,
                    label: p.label,
                    detail: p.detail ?? null,
                    progressTail: [p],
                  }),
                },
              });
            } catch {
              /* non-bloquant */
            }
          },
        });
        commercialIntelligenceSnap = snapshotCommercialIntelligence(intel, {
          missionRecipientEmails: recipientEmails,
        }) as Record<string, unknown>;
        try {
          await persistCommercialIntelOnMission({
            contactMissionId: mission.id,
            snapshot: commercialIntelligenceSnap,
            accessReason: agentAccess.reason,
          });
        } catch {
          /* snapshot final encore écrit plus bas */
        }
        const hist = commercialIntelToIndivHistory(intel);
        commercialHistorySnap = {
          analyzedAt: hist.analyzedAt,
          fromCache: hist.fromCache,
          source: hist.source,
          scanStatus: hist.scanStatus,
          synthesis: hist.synthesis,
          exchangeRefs: hist.exchangeRefs,
        };
        leyna = {
          ...emptyLeyna,
          hasExchange:
            Boolean(intel.global.lastInboundAt) ||
            intel.global.contacts.length > 0,
          bannerLabel: `Commercial Intelligence · ${intel.context.decision}`,
          scanStatus:
            intel.context.scanStatus === "failed" ||
            intel.global.scanStatus === "failed"
              ? "failed"
              : intel.context.scanStatus === "empty" &&
                  intel.global.scanStatus === "empty"
                ? "empty"
                : "ok",
          fetchedAt: new Date().toISOString(),
        };
        {
          const {
            resolveCommercialSendGatesFromSnapshot,
            assertCanDraftCommercial,
          } = await import("@/lib/commercial-intelligence-agent/send-gates");
          const gates = resolveCommercialSendGatesFromSnapshot({
            commercialIntelligence: commercialIntelligenceSnap,
            indivPipeline: true,
          });
          const draftOk = assertCanDraftCommercial(gates);
          if (!draftOk.ok) {
            return {
              ok: false,
              brandName,
              error:
                draftOk.error ||
                intel.suspendReason ||
                intel.context.decisionReason ||
                "Rédaction bloquée par la politique commerciale.",
            };
          }
        }
        if (
          intel.context.decision === "MANUAL_REVIEW" &&
          (intel.context.scanStatus === "failed" ||
            intel.global.scanStatus === "failed")
        ) {
          return {
            ok: false,
            brandName,
            error:
              intel.context.decisionReason ||
              "Analyse Gmail en échec — ne pas traiter en cold (revue manuelle).",
          };
        }
        if (recipientEmails.length === 0) {
          recipientEmails = Array.from(
            new Set(
              [...intel.context.contacts, ...intel.global.contacts]
                .map((c) => String(c.email || "").trim().toLowerCase())
                .filter((e) => e.includes("@"))
            )
          );
        }
      }
    } catch (e) {
      return {
        ok: false,
        brandName,
        error: `Commercial Intelligence Agent: ${
          e instanceof Error ? e.message : String(e)
        }`,
      };
    }
  } else {
    // Legacy : scan Leyna + synthèse Contabo/API.
    leyna = await getLeynaExchangeContext({
      recipientEmails,
      brandName,
      agencyName: null,
      talentNames: [talentName],
      skipOpsSynthesis: true,
    });

    if (recipientEmails.length === 0) {
      recipientEmails = Array.from(
        new Set(
          (leyna.contacts || [])
            .map((c) => String(c.email || "").trim())
            .filter((e) => e.includes("@"))
        )
      );
    }
    if (leyna.scanStatus === "failed") {
      const detail = String(
        (leyna as { scanError?: string | null }).scanError || ""
      ).trim();
      return {
        ok: false,
        brandName,
        error: detail
          ? `Scan Leyna échoué — historique non vérifié (${detail})`
          : "Scan Leyna échoué — historique non vérifié.",
      };
    }

    try {
      const { getOrRefreshIndivCommercialHistory } = await import(
        "@/lib/indiv-sales-copy/commercial-history-server"
      );
      const hist = await getOrRefreshIndivCommercialHistory({
        marqueId: mission.marqueId,
        brandName,
        talentName,
        recipientEmails,
        preloadedCtx: leyna,
        preferChatGptWeb: true,
        vpsPollTimeoutMs: 480_000,
      });
      commercialHistorySnap = {
        analyzedAt: hist.analyzedAt,
        fromCache: hist.fromCache,
        source: hist.source,
        scanStatus: hist.scanStatus,
        synthesis: hist.synthesis,
        exchangeRefs: hist.exchangeRefs,
      };
      if (hist.synthesis.suspendProspecting) {
        return {
          ok: false,
          brandName,
          error:
            hist.synthesis.suspendReason ||
            "Prospection suspendue — restriction / opt-out historique commercial.",
        };
      }
    } catch (e) {
      console.warn(
        "[indiv-draft-job] commercial history soft-fail:",
        e instanceof Error ? e.message : e
      );
    }
  }

  const niches = Array.isArray(talent.niches)
    ? talent.niches.map((n) => String(n || "").trim()).filter(Boolean)
    : [];
  const ig = Number(talent.stats?.igFollowers ?? 0) || 0;
  const tt = Number(talent.stats?.ttFollowers ?? 0) || 0;

  const genLanguage =
    mission.clientLanguage === "EN" ||
    (contacts.length > 0 &&
      contacts.filter((c) => c.language === "en").length >= contacts.length / 2)
      ? "en"
      : "fr";

  const prepBrief = buildDraftPrepBrief({
    recipients: contacts.map((c) => ({
      firstname: c.firstname,
      lastname: c.lastname,
      email: c.email,
      role: c.role,
    })),
    pitchBrand: brandName,
    agencyName: null,
    talentName,
    strategyAngle: mission.recommendedAngle,
    talentWhyRelevant: talentResearch[0]?.whyRelevant || null,
    leyna: {
      scanStatus: leyna.scanStatus || (leyna.hasExchange ? "ok" : "empty"),
      hasExchange: Boolean(leyna.hasExchange),
      tone: leyna.tone ?? null,
      hits: (leyna.contacts || []).map((c) => ({
        email: String(c.email || ""),
        subject: c.subject ?? null,
        lastExchangeAt: c.lastExchangeAt ?? null,
        status: c.status === "sent_no_reply" ? "sent_no_reply" : "exchange",
        notes: c.notes,
        alerts: c.alerts,
        messageCount: c.messageCount,
        matchedBrand: brandName,
      })),
      alerts: leyna.alerts,
      promptBlockFr: leyna.promptBlockFr,
      promptBlockEn: leyna.promptBlockEn,
      fetchedAt: leyna.fetchedAt,
      bannerLabel: leyna.bannerLabel,
    },
    brandResearchStatus: "ok",
    talentResearchStatus: "ok",
    missionStage: mission.stage,
  });

  if (prepBrief.needsNegotiationReview) {
    return {
      ok: false,
      brandName,
      error: `REVUE NÉGO — ${prepBrief.negotiationReviewReason}`,
    };
  }

  if (!isTalentIndividualProspectingBrief(projectBrief)) {
    // Toujours vrai pour ce payload ; garde-fou typage.
  }

  const genRes = await internalPost<{
    subject?: string;
    body?: string;
    error?: string;
    code?: string;
    needsManualReview?: boolean;
    promptVersion?: string;
    issues?: string[];
    senderVoice?: string;
    fromEmail?: string;
    ownerFirstname?: string;
    historyTier?: string;
    generatedBodyHash?: string;
    writingProvider?: string;
    decision?: string;
    angleUsed?: string;
    writingQc?: unknown;
    writingMetrics?: unknown;
    recipientDrafts?: Array<Record<string, unknown>>;
    activeRecipientEmail?: string;
    writingDebug?: unknown;
    commercialOpportunityChosen?: string;
    commercialOpportunityReason?: string;
    commercialOpportunityFacts?: unknown[];
  }>("/api/casting/generate-email", {
    language: genLanguage,
    market: marketFocus,
    availabilityFocus,
    brandName,
    brandResearch,
    talents: [
      {
        talentId: talent.id,
        name: talentName,
        niche: niches.join(", ") || "—",
        followers: Math.max(ig, tt),
        igFollowers: ig,
        ttFollowers: tt,
        instagram: talent.instagram || null,
      },
    ],
    recipientEmails,
    recipientContacts: contacts.map((c) => ({
      email: c.email,
      firstname: c.firstname,
      lastname: c.lastname,
      name: [c.firstname, c.lastname].filter(Boolean).join(" ") || null,
    })),
    contactMissionId: mission.id,
    marqueId: mission.marqueId || undefined,
    fromEmail: fromEmail || undefined,
    requireLeynaScan: !joeyCold,
    skipLeynaScan: joeyCold || undefined,
    talentResearch,
    draftPrepBrief: prepBrief,
    leynaExchangeCache: leyna,
    missionStage: mission.stage,
    projectBrief,
    negotiationReviewAcknowledged: false,
    // Workers : adminTest autorisé côté serveur (même règle que CI)
    adminTest: adminTest || undefined,
  });

  const subject = String(genRes.data.subject || "").trim();
  const body = String(genRes.data.body || "").trim();
  const qcManualReview =
    genRes.data.code === "INDIV_QUALITY_REJECT" ||
    genRes.data.needsManualReview === true;

  // 200 + needsManualReview OU 422 avec body → on sauve ; sinon échec dur.
  if (!subject || !body) {
    if (!genRes.ok) {
      return {
        ok: false,
        brandName,
        error:
          genRes.data.error ||
          `Rédaction impossible (HTTP ${genRes.status}${
            genRes.data.code ? ` · ${genRes.data.code}` : ""
          })`,
      };
    }
  } else if (!genRes.ok && !qcManualReview) {
    return {
      ok: false,
      brandName,
      error:
        genRes.data.error ||
        `Rédaction impossible (HTTP ${genRes.status}${
          genRes.data.code ? ` · ${genRes.data.code}` : ""
        })`,
    };
  }

  if (!subject || !body) {
    return { ok: false, brandName, error: "Brouillon vide" };
  }

  const castingResearchSnapshot = {
    brandName,
    brandResearch,
    talentResearch,
    leynaExchange: leyna,
    commercialHistory: commercialHistorySnap,
    commercialIntelligence: commercialIntelligenceSnap,
    commercialIntelligenceSavedAt: new Date().toISOString(),
    commercialIntelligenceSource: commercialIntelligenceSnap
      ? "commercial-intel-agent"
      : null,
    commercialIntelligenceAccess: agentAccess?.reason || null,
    pipeline: "indiv",
    indivPipeline: true,
    promptVersion:
      String(genRes.data.promptVersion || "").trim() ||
      agentPromptVersion ||
      INDIV_SALES_PROMPT_VERSION,
    writingProvider:
      String(genRes.data.writingProvider || "").trim() || "grok",
    writingDecision:
      typeof genRes.data.decision === "string" ? genRes.data.decision : null,
    writingAngleUsed:
      typeof genRes.data.angleUsed === "string" ? genRes.data.angleUsed : null,
    commercialOpportunityChosen:
      typeof genRes.data.commercialOpportunityChosen === "string"
        ? genRes.data.commercialOpportunityChosen
        : null,
    commercialOpportunityReason:
      typeof genRes.data.commercialOpportunityReason === "string"
        ? genRes.data.commercialOpportunityReason
        : null,
    commercialOpportunityFacts: Array.isArray(
      genRes.data.commercialOpportunityFacts
    )
      ? genRes.data.commercialOpportunityFacts
      : null,
    writingQc: genRes.data.writingQc || null,
    writingMetrics: genRes.data.writingMetrics || null,
    recipientDrafts: Array.isArray(genRes.data.recipientDrafts)
      ? genRes.data.recipientDrafts
      : null,
    activeRecipientEmail:
      typeof genRes.data.activeRecipientEmail === "string"
        ? genRes.data.activeRecipientEmail
        : null,
    writingDebug: genRes.data.writingDebug || null,
    senderVoice:
      genRes.data.senderVoice || portfolio.voice || (joeyCold ? "joey" : "leyna"),
    fromEmail: genRes.data.fromEmail || fromEmail || null,
    ownerFirstname:
      genRes.data.ownerFirstname || portfolio.ownerFirstname || null,
    historyTier: genRes.data.historyTier || null,
    generatedBodyHash:
      String(genRes.data.generatedBodyHash || "").trim() || null,
    needsManualReview: qcManualReview === true,
    manualReviewAcknowledged: false,
    draftManuallyEdited: false,
    qualityIssues: qcManualReview ? genRes.data.issues || [] : undefined,
    savedAt: new Date().toISOString(),
    // Succès → efface l’éventuel motif d’échec précédent (sauf revue QC).
    draftFailure: qcManualReview
      ? `REVUE QC INDIV — ${Array.isArray(genRes.data.issues) ? genRes.data.issues.join(", ") : "qualité"}`
      : null,
  };

  // ADAPT + pression élevée : brouillon OK, pas « Prêt à envoyer » sans validation humaine.
  let nextStage: "DRAFTED_FOR_VALIDATION" | "TO_DRAFT" =
    "DRAFTED_FOR_VALIDATION";
  try {
    const {
      resolveCommercialSendGatesFromSnapshot,
      assertCanSendCommercial,
    } = await import("@/lib/commercial-intelligence-agent/send-gates");
    const gates = resolveCommercialSendGatesFromSnapshot(
      castingResearchSnapshot as Record<string, unknown>
    );
    const sendOk = assertCanSendCommercial(gates);
    if (!sendOk.ok) {
      nextStage = "TO_DRAFT";
      (castingResearchSnapshot as Record<string, unknown>).commercialSendHold = {
        at: new Date().toISOString(),
        reason:
          sendOk.error ||
          "Validation humaine commerciale requise avant « Prêt à envoyer ».",
        requiresHumanApproval: sendOk.requiresHumanApproval === true,
        blockingReasons: sendOk.blockingReasons || gates.blockingReasons,
        cooldownUntil: sendOk.cooldownUntil ?? gates.cooldownUntil,
      };
    }
  } catch {
    /* soft — défaut DRAFTED_FOR_VALIDATION si gates indisponibles */
  }

  await prisma.contactMission.update({
    where: { id: mission.id },
    data: {
      stage: nextStage,
      status: "EMAIL_DRAFTED",
      draftEmailSubject: subject,
      draftEmailBody: body,
      draftLanguage: genLanguage,
      castingResearchSnapshot:
        castingResearchSnapshot as unknown as Prisma.InputJsonValue,
      // QC KO → pas de planif tant que revue manuelle
      scheduledSendAt: null,
      ...(contacts.length > 0
        ? {
            clientContacts: contacts.map((c) => {
              const em = String(c.email || "").trim().toLowerCase();
              const rd = Array.isArray(genRes.data.recipientDrafts)
                ? genRes.data.recipientDrafts.find(
                    (d) =>
                      String((d as { email?: string }).email || "")
                        .trim()
                        .toLowerCase() === em
                  )
                : null;
              return {
                firstname: c.firstname,
                lastname: c.lastname,
                email: c.email,
                role: c.role,
                draftSubject:
                  rd && typeof (rd as { subject?: string }).subject === "string"
                    ? (rd as { subject: string }).subject
                    : null,
                draftBodyHtml:
                  rd &&
                  typeof (rd as { bodyHtml?: string }).bodyHtml === "string"
                    ? (rd as { bodyHtml: string }).bodyHtml
                    : null,
                draftDecision:
                  rd &&
                  typeof (rd as { decision?: string }).decision === "string"
                    ? (rd as { decision: string }).decision
                    : null,
                canSendCandidate: Boolean(
                  (rd as { canSendCandidate?: boolean } | null)?.canSendCandidate
                ),
                needsManualReview: Boolean(
                  (rd as { needsManualReview?: boolean } | null)
                    ?.needsManualReview
                ),
              };
            }),
          }
        : {}),
    },
  });

  try {
    const { upsertIndivProspectingMetric } = await import(
      "@/lib/indiv-sales-copy"
    );
    await upsertIndivProspectingMetric({
      missionId: mission.id,
      promptVersion: String(castingResearchSnapshot.promptVersion),
      senderEmail: fromEmail || null,
      senderVoice: String(castingResearchSnapshot.senderVoice || ""),
      talentId: talent.id,
      talentName,
      marqueId: mission.marqueId,
      brandName,
      draftedAt: new Date(),
    });
  } catch {
    /* soft */
  }

  // Pas d’auto-file Enrichissement ici : uniquement via clic explicite
  // « Enrichissement » dans le pipeline / wizard Rédiger.

  return { ok: true, brandName };
}

/** Traite jusqu’à `limit` missions pending d’un job. */
export async function processIndivDraftJobTick(
  jobId: string,
  limit = 1
): Promise<{
  processed: number;
  done: boolean;
  status: string;
  currentBrandName: string | null;
}> {
  // Filet anti-fetch-failed : sur Vercel, seul le worker Contabo doit tick.
  // (évite un kick/self-HTTP qui marque la carte en échec en ~200ms.)
  if (isCastingFitExternalWorker() && process.env.VERCEL) {
    const job = await prisma.castingIndivDraftJob.findUnique({
      where: { id: jobId },
      select: { status: true, currentBrandName: true },
    });
    const status = job?.status || "missing";
    return {
      processed: 0,
      done: ["completed", "failed", "cancelled", "missing"].includes(status),
      status,
      currentBrandName: job?.currentBrandName || null,
    };
  }

  const job = await prisma.castingIndivDraftJob.findUnique({
    where: { id: jobId },
  });
  if (!job) {
    return { processed: 0, done: true, status: "missing", currentBrandName: null };
  }

  if (job.cancelRequested || job.status === "cancelled") {
    await prisma.castingIndivDraftJob.update({
      where: { id: jobId },
      data: {
        status: "cancelled",
        finishedAt: job.finishedAt || new Date(),
        currentBrandName: null,
      },
    });
    return {
      processed: 0,
      done: true,
      status: "cancelled",
      currentBrandName: null,
    };
  }

  if (["completed", "failed"].includes(job.status)) {
    return {
      processed: 0,
      done: true,
      status: job.status,
      currentBrandName: null,
    };
  }

  if (job.status === "pending") {
    await prisma.castingIndivDraftJob.update({
      where: { id: jobId },
      data: { status: "running", startedAt: job.startedAt || new Date() },
    });
  }

  let processed = 0;
  let lastBrand: string | null = null;

  for (let i = 0; i < limit; i++) {
    const fresh = await prisma.castingIndivDraftJob.findUnique({
      where: { id: jobId },
    });
    if (!fresh || fresh.cancelRequested) {
      await prisma.castingIndivDraftJob.update({
        where: { id: jobId },
        data: {
          status: "cancelled",
          finishedAt: new Date(),
          currentBrandName: null,
        },
      });
      return {
        processed,
        done: true,
        status: "cancelled",
        currentBrandName: null,
      };
    }

    const next = await prisma.castingIndivDraftItem.findFirst({
      where: { jobId, status: "pending" },
      orderBy: { sortOrder: "asc" },
    });
    if (!next) break;

    lastBrand = next.brandName;
    const claimed = await prisma.castingIndivDraftItem.updateMany({
      where: { id: next.id, status: "pending" },
      data: { status: "running", startedAt: new Date(), error: null },
    });
    if (claimed.count === 0) continue;

    const keepAlive = await prisma.castingIndivDraftJob.updateMany({
      where: {
        id: jobId,
        cancelRequested: false,
        status: { not: "cancelled" },
      },
      data: { currentBrandName: next.brandName, status: "running" },
    });
    if (keepAlive.count === 0) {
      await prisma.castingIndivDraftItem.updateMany({
        where: { id: next.id, status: "running" },
        data: { status: "pending", startedAt: null, error: null },
      });
      return {
        processed,
        done: true,
        status: "cancelled",
        currentBrandName: null,
      };
    }

    const isTransientNet = (msg: string) =>
      /fetch failed|ECONNRESET|ECONNREFUSED|socket|UND_ERR|timeout|abort|Connect Timeout|Appel interne/i.test(
        msg
      );

    try {
      const result = await processOneMissionItem(next.id);
      lastBrand = result.brandName;
      if (result.ok) {
        await prisma.castingIndivDraftItem.update({
          where: { id: next.id },
          data: {
            status: "done",
            finishedAt: new Date(),
            brandName: result.brandName,
            error: null,
          },
        });
        await prisma.castingIndivDraftJob.update({
          where: { id: jobId },
          data: {
            completed: { increment: 1 },
            // Efface le payload de progression live
            error: null,
          },
        });
      } else {
        const errMsg = result.error || "Échec";
        // Blip réseau / self-HTTP Vercel → requeue, ne pas griller la carte.
        if (isTransientNet(errMsg)) {
          console.warn(
            `[indiv-draft-job] ${jobId} / ${result.brandName}: transient « ${errMsg.slice(0, 120)} » → pending`
          );
          await prisma.castingIndivDraftItem.update({
            where: { id: next.id },
            data: {
              status: "pending",
              startedAt: null,
              finishedAt: null,
              brandName: result.brandName,
              error: `retry: ${errMsg.slice(0, 400)}`,
            },
          });
          // Pause courte pour laisser le worker Contabo / le réseau reprendre.
          await new Promise((r) => setTimeout(r, 2500));
          processed += 1;
          break;
        }
        await noteMissionDraftFailure(next.missionId, errMsg);
        await prisma.castingIndivDraftItem.update({
          where: { id: next.id },
          data: {
            status: "failed",
            finishedAt: new Date(),
            brandName: result.brandName,
            error: errMsg,
          },
        });
        await prisma.castingIndivDraftJob.update({
          where: { id: jobId },
          data: { failed: { increment: 1 } },
        });
      }
      processed += 1;
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Erreur process";
      console.error(`[indiv-draft-job] ${jobId} / ${next.brandName}:`, e);
      if (isTransientNet(msg)) {
        await prisma.castingIndivDraftItem.update({
          where: { id: next.id },
          data: {
            status: "pending",
            startedAt: null,
            finishedAt: null,
            error: `retry: ${msg.slice(0, 400)}`,
          },
        });
        await new Promise((r) => setTimeout(r, 2500));
        processed += 1;
        break;
      }
      await noteMissionDraftFailure(next.missionId, msg);
      await prisma.castingIndivDraftItem.update({
        where: { id: next.id },
        data: {
          status: "failed",
          finishedAt: new Date(),
          error: msg,
        },
      });
      await prisma.castingIndivDraftJob.update({
        where: { id: jobId },
        data: { failed: { increment: 1 } },
      });
      processed += 1;
    }
  }

  const remaining = await prisma.castingIndivDraftItem.count({
    where: { jobId, status: { in: ["pending", "running"] } },
  });

  if (remaining === 0) {
    const latest = await prisma.castingIndivDraftJob.findUnique({
      where: { id: jobId },
    });
    const failed = latest?.failed || 0;
    const completed = latest?.completed || 0;
    const status =
      completed === 0 && failed > 0
        ? "failed"
        : failed > 0 && completed === 0
          ? "failed"
          : "completed";
    await prisma.castingIndivDraftJob.update({
      where: { id: jobId },
      data: {
        status,
        finishedAt: new Date(),
        currentBrandName: null,
      },
    });
    return {
      processed,
      done: true,
      status,
      currentBrandName: null,
    };
  }

  return {
    processed,
    done: false,
    status: "running",
    currentBrandName: lastBrand,
  };
}

function kickIndivDraftJobHttp(jobId: string): void {
  const base = appBaseUrl();
  const url = `${base}/api/casting/indiv-draft-jobs/${jobId}/process`;
  void fetch(url, {
    method: "POST",
    headers: internalJobHeaders(),
    body: JSON.stringify({}),
  }).catch((e) => {
    console.warn(`[indiv-draft-job] kick HTTP failed ${jobId}:`, e);
  });
}

async function runInProcessChain(jobId: string): Promise<void> {
  try {
    const tick = await processIndivDraftJobTick(jobId, 1);
    if (!tick.done) {
      setTimeout(() => {
        void runInProcessChain(jobId);
      }, 200);
    }
  } catch (e) {
    console.warn(`[indiv-draft-job] in-process chain ${jobId}:`, e);
    kickIndivDraftJobHttp(jobId);
  }
}

export function kickIndivDraftJobProcess(jobId: string): void {
  if (isCastingFitExternalWorker()) {
    return;
  }
  if (process.env.VERCEL) {
    // `after()` survit à la réponse HTTP ; un `void fetch` est souvent tué
    // avant d’atteindre /process → jobs coincés en pending 0/N.
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { after } = require("next/server") as typeof import("next/server");
      after(() => {
        kickIndivDraftJobHttp(jobId);
      });
    } catch {
      kickIndivDraftJobHttp(jobId);
    }
    return;
  }
  setTimeout(() => {
    void runInProcessChain(jobId);
  }, 50);
}
