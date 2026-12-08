import { NextRequest, NextResponse } from "next/server";
import { Resend } from "resend";
import { prisma } from "@/lib/prisma";
import { getAppSession } from "@/lib/getAppSession";
import { normalizeMissionBrandKey, parseMissionPriority, findTalentBrandLastSend, TALENT_BRAND_RECONTACT_DAYS } from "@/lib/contact-missions";
import {
  INDIV_BRAND_WAVE_DAYS,
  PIPELINE_CASTING_SCOPE,
  evaluateIndivBrandSendGuard,
} from "@/lib/contact-cooldown";
import { EXCLUDE_GIFT_MISSION_WHERE } from "@/lib/resolve-awaiting-enrichissement";
import {
  findAllMarqueIdsByName,
  findMarqueByName,
  linkMarqueFromBrandName,
  marqueSlug,
  syncMissionClientContactsToMarque,
} from "@/lib/marque-resolver";
import { normalizeEditorHtmlForEmail } from "@/lib/email-body-html";
import { PORTFOLIO_FALLBACK_FROM_EMAIL } from "@/lib/marque-portfolio";

const ALLOWED_ROLES = [
  "STRATEGY_PLANNER",
  "CASTING_MANAGER",
  "HEAD_OF_SALES", "BUSINESS_DEVELOPER",
  "HEAD_OF",
  "ADMIN",
] as const;

function isAllowed(role: string | undefined): boolean {
  return role !== undefined && (ALLOWED_ROLES as readonly string[]).includes(role);
}

/** Hint UI : boîte portefeuille (sans vérif token — l’envoi réel fallback Leyna). */
function portfolioFromEmailHint(marque: {
  assignedTo?: {
    prenom?: string | null;
    email?: string | null;
    gmailToken?: { email?: string | null } | null;
  } | null;
} | null | undefined): string {
  const e = (
    marque?.assignedTo?.gmailToken?.email ||
    marque?.assignedTo?.email ||
    ""
  )
    .trim()
    .toLowerCase();
  return e.includes("@") ? e : PORTFOLIO_FALLBACK_FROM_EMAIL;
}

/** Prénom responsable client (badge UI) — Leyna / Joey / fallback. */
function portfolioOwnerNameHint(marque: {
  assignedTo?: {
    prenom?: string | null;
    email?: string | null;
    gmailToken?: { email?: string | null } | null;
  } | null;
} | null | undefined): string {
  const assignee = marque?.assignedTo;
  if (assignee) {
    const prenom = (assignee.prenom || "").trim();
    if (prenom) {
      return prenom.charAt(0).toUpperCase() + prenom.slice(1).toLowerCase();
    }
    const e = (
      assignee.gmailToken?.email ||
      assignee.email ||
      ""
    )
      .trim()
      .toLowerCase();
    if (e.startsWith("joey@")) return "Joey";
    if (e.startsWith("leyna@")) return "Leyna";
    if (e.includes("@")) {
      const local = e.split("@")[0] || "";
      if (local) return local.charAt(0).toUpperCase() + local.slice(1);
    }
  }
  return "Leyna";
}

/**
 * Pour les missions sans `marqueId`, retrouve le nom canonique via slug/alias
 * (ex. targetBrand « MiuMiu » → fiche « Miu Miu »).
 */
async function resolveMarqueNomsBySlug(
  missions: Array<{ marqueId?: string | null; targetBrand?: string | null; marque?: { nom?: string } | null }>
): Promise<Map<string, { marqueId: string; marqueNom: string }>> {
  const out = new Map<string, { marqueId: string; marqueNom: string }>();
  const slugs = new Set<string>();
  for (const m of missions) {
    if (m.marqueId && m.marque?.nom) continue;
    const slug = marqueSlug(m.targetBrand);
    if (slug) slugs.add(slug);
  }
  if (slugs.size === 0) return out;

  const slugList = Array.from(slugs);
  const bySlug = await prisma.marque.findMany({
    where: { slug: { in: slugList } },
    select: { id: true, nom: true, slug: true },
  });
  const resolved = new Map<string, { marqueId: string; marqueNom: string }>();
  for (const row of bySlug) {
    if (row.slug) resolved.set(row.slug, { marqueId: row.id, marqueNom: row.nom });
  }

  const missing = slugList.filter((s) => !resolved.has(s));
  if (missing.length > 0) {
    const aliases = await prisma.marqueAlias.findMany({
      where: { slug: { in: missing } },
      select: { slug: true, marqueId: true, marque: { select: { nom: true } } },
    });
    for (const a of aliases) {
      if (!resolved.has(a.slug)) {
        resolved.set(a.slug, { marqueId: a.marqueId, marqueNom: a.marque.nom });
      }
    }
  }

  for (const m of missions) {
    if (m.marqueId && m.marque?.nom) continue;
    const slug = marqueSlug(m.targetBrand);
    const hit = slug ? resolved.get(slug) : undefined;
    if (hit) out.set(slug, hit);
  }
  return out;
}

const contactMissionModel = (prisma as unknown as { contactMission: any }).contactMission;
const campaignModel = (prisma as unknown as { talentProspectingCampaign: any }).talentProspectingCampaign;
const ADMIN_CONTACT_EMAIL = "S.zeddam@glowupagence.fr";

const VALID_STAGES = [
  "STRATEGY_DEFINED",
  "TO_DRAFT",
  "DRAFTED_FOR_VALIDATION",
  "TO_SEND",
  "SENT",
  "RESPONSE_RECEIVED",
  "IN_NEGOTIATION",
  "WON",
  "LOST",
] as const;

function isValidStage(v: string): v is (typeof VALID_STAGES)[number] {
  return (VALID_STAGES as readonly string[]).includes(v);
}

/** Au moins un contact email utilisable sur la fiche marque interne (plus de HubSpot). */
async function hasInternalContactForBrand(brandName: string): Promise<boolean> {
  const brand = String(brandName || "").trim();
  if (!brand) return false;
  let marqueIds = await findAllMarqueIdsByName(brand);
  if (marqueIds.length === 0) {
    const exact = await findMarqueByName(brand);
    if (exact) marqueIds = [exact.marqueId];
  }
  if (marqueIds.length === 0) return false;
  const count = await prisma.marqueContact.count({
    where: {
      marqueId: { in: marqueIds },
      email: { not: null },
      outreachExcluded: false,
      diffusionOptOut: false,
      OR: [{ source: { not: "AO" } }, { source: null }],
    },
  });
  return count > 0;
}

export async function GET(request: NextRequest) {
  try {
    const session = await getAppSession(request);
    if (!session?.user) return NextResponse.json({ error: "Non autorise" }, { status: 401 });
    if (!isAllowed(session.user.role)) {
      return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
    }

    const brandsParam = request.nextUrl.searchParams.get("brands");
    if (!brandsParam) {
      const campaignId = String(request.nextUrl.searchParams.get("campaignId") || "").trim() || null;
      const talentId = String(request.nextUrl.searchParams.get("talentId") || "").trim() || null;
      const mineParam = String(request.nextUrl.searchParams.get("mine") || "").trim().toLowerCase();
      const stageParam = String(request.nextUrl.searchParams.get("stage") || "").trim().toUpperCase();
      const mineOnly = mineParam === "1" || mineParam === "true";

      const where: Record<string, unknown> = {};
      // Pipeline Casting uniquement — exclut Projets outreach talent (event CREATED)
      // et les missions gift (même table, campaignId null, strategyReason Gift…).
      const pipelineScope = PIPELINE_CASTING_SCOPE;
      if (campaignId) {
        // Vue projet explicite : uniquement les missions de cette campagne.
        where.campaignId = campaignId;
      } else if (mineOnly && session.user.role === "STRATEGY_PLANNER") {
        where.AND = [
          pipelineScope,
          EXCLUDE_GIFT_MISSION_WHERE,
          { campaign: { createdById: session.user.id } },
        ];
      } else {
        where.AND = [pipelineScope, EXCLUDE_GIFT_MISSION_WHERE];
      }
      // Filtre talent pour les cartes ouvertes — PAS pour la vague marque
      // (sinon on rate les envois pipeline des autres talents).
      const whereOpen: Record<string, unknown> = { ...where };
      if (talentId) whereOpen.talentId = talentId;
      if (isValidStage(stageParam)) whereOpen.stage = stageParam;

      const missionInclude = {
        talent: { select: { id: true, prenom: true, nom: true } },
        campaign: { select: { id: true, title: true, createdById: true, isActive: true } },
        marque: {
          select: {
            id: true,
            nom: true,
            assignedTo: {
              select: {
                prenom: true,
                email: true,
                gmailToken: { select: { email: true } },
              },
            },
          },
        },
      } as const;

      // Pour le blocage marque (20 j / tous talents) il faut :
      // 1) TOUTES les cartes encore ouvertes (sinon un vieux « Rédigé » échappe au take)
      // 2) TOUS les envois PIPELINE de la fenêtre marque (pas les projets Ibiza)
      // 3) un filet de cartes récentes (SENT / réponses) pour le parcours
      const sinceBrandWave = new Date(
        Date.now() - INDIV_BRAND_WAVE_DAYS * 24 * 60 * 60 * 1000
      );
      const OPEN_STAGES = [
        "STRATEGY_DEFINED",
        "TO_DRAFT",
        "DRAFTED_FOR_VALIDATION",
        "TO_SEND",
      ] as const;

      // Vague marque = pipeline casting, tous talents (ignore filtre talent / mine)
      const brandWaveWhere: Record<string, unknown> = campaignId
        ? { campaignId }
        : { AND: [pipelineScope, EXCLUDE_GIFT_MISSION_WHERE] };

      let missions: any[];
      if (isValidStage(stageParam)) {
        missions = await contactMissionModel.findMany({
          where: whereOpen,
          orderBy: { createdAt: "desc" },
          include: missionInclude,
          take: 800,
        });
      } else {
        const [openMissions, sentLastWave, recentClosed] = await Promise.all([
          contactMissionModel.findMany({
            where: {
              AND: [whereOpen, { stage: { in: [...OPEN_STAGES] } }],
            },
            orderBy: { createdAt: "desc" },
            include: missionInclude,
            take: 2500,
          }),
          contactMissionModel.findMany({
            where: {
              AND: [
                brandWaveWhere,
                { sentAt: { gte: sinceBrandWave, not: null } },
              ],
            },
            orderBy: { sentAt: "desc" },
            include: missionInclude,
            take: 800,
          }),
          contactMissionModel.findMany({
            where: {
              AND: [
                whereOpen,
                {
                  stage: {
                    in: [
                      "SENT",
                      "RESPONSE_RECEIVED",
                      "IN_NEGOTIATION",
                      "WON",
                      "LOST",
                    ],
                  },
                },
              ],
            },
            orderBy: { updatedAt: "desc" },
            include: missionInclude,
            take: 400,
          }),
        ]);

        const byId = new Map<string, (typeof openMissions)[number]>();
        for (const m of openMissions) byId.set(m.id, m);
        for (const m of sentLastWave) {
          if (!byId.has(m.id)) byId.set(m.id, m);
        }
        for (const m of recentClosed) {
          if (!byId.has(m.id)) byId.set(m.id, m);
        }
        missions = [...byId.values()].sort(
          (a, b) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
      }

      const resolvedBySlug = await resolveMarqueNomsBySlug(missions);
      return NextResponse.json({
        missions: missions.map((m: any) => {
          const slugHit = !m.marque?.nom ? resolvedBySlug.get(marqueSlug(m.targetBrand)) : undefined;
          return {
            id: m.id,
            campaignId: m.campaignId,
            campaignTitle: m.campaign?.title ?? null,
            talentId: m.talentId,
            talentName: m.talent ? `${m.talent.prenom} ${m.talent.nom}`.trim() : null,
            creatorName: m.creatorName,
            targetBrand: m.targetBrand,
            marqueId: m.marqueId ?? slugHit?.marqueId ?? null,
            marqueNom: m.marque?.nom ?? slugHit?.marqueNom ?? null,
            portfolioFromEmail: portfolioFromEmailHint(m.marque),
            portfolioOwnerName: portfolioOwnerNameHint(m.marque),
            strategyReason: m.strategyReason,
            recommendedAngle: m.recommendedAngle,
            objective: m.objective,
            dos: m.dos,
            donts: m.donts,
            draftContext: m.draftContext ?? null,
            priority: m.priority,
            status: m.status,
            stage: m.stage,
            draftEmailSubject: m.draftEmailSubject ?? null,
            draftEmailBody: m.draftEmailBody ?? null,
            draftLanguage: m.draftLanguage ?? null,
            castingResearchSnapshot: m.castingResearchSnapshot ?? null,
            clientLanguage: m.clientLanguage ?? null,
            clientContacts: m.clientContacts ?? null,
            deadlineAt: m.deadlineAt,
            scheduledSendAt: m.scheduledSendAt ?? null,
            sentAt: m.sentAt ?? null,
            sendError: m.sendError ?? null,
            relanceSentAt: m.relanceSentAt ?? null,
            relanceError: m.relanceError ?? null,
            relance2SentAt: m.relance2SentAt ?? null,
            relance2Error: m.relance2Error ?? null,
            relanceCancelledAt: m.relanceCancelledAt ?? null,
            replied: m.replied ?? false,
            openCount: m.openCount ?? 0,
            openedAt: m.openedAt ?? null,
            clickCount: m.clickCount ?? 0,
            clickedAt: m.clickedAt ?? null,
            recontactHoldUntil: m.recontactHoldUntil ?? null,
            recontactHoldNote: m.recontactHoldNote ?? null,
            awaitingContactsCompletion: Boolean(m.awaitingContactsCompletion),
            contactsCompletionRequestedAt:
              m.contactsCompletionRequestedAt?.toISOString?.() ??
              m.contactsCompletionRequestedAt ??
              null,
            forceSend: Boolean(m.forceSend),
            createdAt: m.createdAt,
            updatedAt: m.updatedAt,
          };
        }),
      });
    }
    const brandKeys = brandsParam.split(",").map((v) => normalizeMissionBrandKey(v)).filter(Boolean);
    if (brandKeys.length === 0) return NextResponse.json({ missionsByBrand: {} });

    const missions = await contactMissionModel.findMany({
      where: {
        targetBrandKey: { in: brandKeys },
        status: { in: ["READY_FOR_CASTING", "EMAIL_DRAFTED"] },
      },
      orderBy: { createdAt: "desc" },
      include: {
        talent: { select: { id: true, prenom: true, nom: true } },
        campaign: { select: { id: true, title: true } },
        marque: {
          select: {
            id: true,
            nom: true,
            assignedTo: {
              select: {
                prenom: true,
                email: true,
                gmailToken: { select: { email: true } },
              },
            },
          },
        },
      },
      take: 300,
    });

    const resolvedBySlug = await resolveMarqueNomsBySlug(missions);
    const byBrand: Record<string, unknown> = {};
    for (const key of brandKeys) {
      const m = missions.find((mission: any) => mission.targetBrandKey === key);
      if (!m) continue;
      const slugHit = !m.marque?.nom ? resolvedBySlug.get(marqueSlug(m.targetBrand)) : undefined;
      byBrand[key] = {
        id: m.id,
        campaignId: m.campaignId,
        campaignTitle: m.campaign?.title ?? null,
        talentId: m.talentId,
        talentName: m.talent ? `${m.talent.prenom} ${m.talent.nom}`.trim() : null,
        creatorName: m.creatorName,
        targetBrand: m.targetBrand,
        marqueId: m.marqueId ?? slugHit?.marqueId ?? null,
        marqueNom: m.marque?.nom ?? slugHit?.marqueNom ?? null,
        portfolioFromEmail: portfolioFromEmailHint(m.marque),
        portfolioOwnerName: portfolioOwnerNameHint(m.marque),
        strategyReason: m.strategyReason,
        recommendedAngle: m.recommendedAngle,
        objective: m.objective,
        dos: m.dos,
        donts: m.donts,
        draftContext: m.draftContext ?? null,
        priority: m.priority,
        status: m.status,
        stage: m.stage,
        draftEmailSubject: m.draftEmailSubject ?? null,
        draftEmailBody: m.draftEmailBody ?? null,
        clientLanguage: m.clientLanguage ?? null,
        clientContacts: m.clientContacts ?? null,
        deadlineAt: m.deadlineAt,
        createdAt: m.createdAt,
        updatedAt: m.updatedAt,
      };
    }

    return NextResponse.json({ missionsByBrand: byBrand });
  } catch (error) {
    console.error("GET /api/strategy/contact-missions:", error);
    return NextResponse.json({ error: "Erreur lors du chargement des missions" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await getAppSession(request);
    if (!session?.user) return NextResponse.json({ error: "Non autorise" }, { status: 401 });
    if (!isAllowed(session.user.role)) {
      return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
    }

    const body = (await request.json()) as {
      talentId?: string | null;
      campaignId?: string | null;
      creatorName?: string;
      targetBrand?: string;
      marqueId?: string | null;
      strategyReason?: string;
      recommendedAngle?: string | null;
      objective?: string | null;
      dos?: string | null;
      donts?: string | null;
      draftContext?: string | null;
      priority?: unknown;
      deadlineAt?: string | null;
      /** false = pas de mail « ajouter contacts » (ajout direct par un admin). */
      notifyAdmin?: boolean;
      /** Bypass cooldown talent/vague — crée la carte quand même. */
      forceAdd?: boolean | number | string;
    };

    const talentId = String(body.talentId || "").trim() || null;
    const campaignId = String(body.campaignId || "").trim() || null;
    let creatorName = String(body.creatorName || "").trim();
    let talentPays: string | null = null;
    if (talentId) {
      const talent = await prisma.talent.findUnique({
        where: { id: talentId },
        select: { prenom: true, nom: true, pays: true },
      });
      if (!talent) return NextResponse.json({ error: "Talent introuvable." }, { status: 404 });
      creatorName = `${talent.prenom} ${talent.nom}`.trim();
      talentPays = talent.pays || null;
    }

    const requestedMarqueId = String(body.marqueId || "").trim() || null;
    let targetBrand = String(body.targetBrand || "").trim();
    let marqueId: string | null = null;

    if (requestedMarqueId) {
      const marque = await prisma.marque.findUnique({
        where: { id: requestedMarqueId },
        select: { id: true, nom: true },
      });
      if (!marque) {
        return NextResponse.json({ error: "Marque CRM introuvable." }, { status: 404 });
      }
      marqueId = marque.id;
      // Toujours le nom canonique CRM pour éviter fautes / doublons.
      targetBrand = marque.nom;
    } else if (targetBrand) {
      const linkedMarque = await linkMarqueFromBrandName({
        brandName: targetBrand,
        source: "CONTACT_MISSION",
      });
      marqueId = linkedMarque?.marqueId ?? null;
      if (linkedMarque?.marqueId) {
        const canon = await prisma.marque.findUnique({
          where: { id: linkedMarque.marqueId },
          select: { nom: true },
        });
        if (canon?.nom) targetBrand = canon.nom;
      }
    }

    const strategyReason =
      String(body.strategyReason || "").trim() || "À préciser";
    if (!creatorName || !targetBrand) {
      return NextResponse.json(
        { error: "creatorName et targetBrand (ou marqueId) sont requis." },
        { status: 400 }
      );
    }

    if (campaignId) {
      const campaign = await campaignModel.findUnique({
        where: { id: campaignId },
        select: { id: true },
      });
      if (!campaign) {
        return NextResponse.json({ error: "Campagne introuvable." }, { status: 404 });
      }
    }

    const forceAdd =
      body.forceAdd === true ||
      body.forceAdd === 1 ||
      body.forceAdd === "1" ||
      body.forceAdd === "true";

    if (talentId && !forceAdd) {
      const prior = await findTalentBrandLastSend({
        talentId,
        marqueId,
        targetBrand,
      });
      if (prior?.blocked) {
        const sentLabel = new Intl.DateTimeFormat("fr-FR", {
          day: "numeric",
          month: "long",
          year: "numeric",
        }).format(prior.sentAt);
        return NextResponse.json(
          {
            error:
              `« ${prior.targetBrand} » a déjà été envoyée pour ce talent le ${sentLabel}. ` +
              `Bloqué encore ${prior.daysLeft} j (fenêtre ${TALENT_BRAND_RECONTACT_DAYS} j).`,
            code: "TALENT_BRAND_RECONTACT",
            canForce: true,
            prior: {
              targetBrand: prior.targetBrand,
              sentAt: prior.sentAt.toISOString(),
              daysLeft: prior.daysLeft,
              daysAgo: prior.daysAgo,
            },
          },
          { status: 409 }
        );
      }
    }

    // Vague marque indiv (tous talents) — même règle qu'à l'envoi
    if (!forceAdd) {
      const brandWave = await evaluateIndivBrandSendGuard({
        id: "__new__",
        talentId,
        creatorName,
        marqueId,
        targetBrandKey: normalizeMissionBrandKey(targetBrand),
        targetBrand,
      });
      if (!brandWave.allowed) {
        return NextResponse.json(
          {
            error: brandWave.message,
            code: "INDIV_BRAND_WAVE",
            canForce: true,
            prior: {
              targetBrand: brandWave.prior.targetBrand,
              sentAt: brandWave.prior.sentAt.toISOString(),
              creatorName: brandWave.prior.creatorName,
              nextAllowedAt: brandWave.nextAllowedAt?.toISOString() ?? null,
            },
          },
          { status: 409 }
        );
      }
    }

    // ≤ 1 contact emailable sur LE marché du talent → file Enrichissement auto
    // (FR → fiche FR ; BE → contacts Benelux liés — pas le total FR+BE).
    const {
      MIN_EMAILABLE_CONTACTS_TO_RESOLVE,
      countEmailableByMarketForMarque,
      emailableCountForTalentMarket,
    } = await import("@/lib/resolve-awaiting-enrichissement");
    let awaitEnrich = !marqueId;
    if (marqueId) {
      const marketCounts = await countEmailableByMarketForMarque(marqueId);
      const emailable = emailableCountForTalentMarket(marketCounts, talentPays);
      awaitEnrich = emailable < MIN_EMAILABLE_CONTACTS_TO_RESOLVE;
    }

    const mission = await contactMissionModel.create({
      data: {
        campaignId,
        talentId,
        creatorName,
        targetBrand,
        targetBrandKey: normalizeMissionBrandKey(targetBrand),
        marqueId,
        strategyReason,
        recommendedAngle: String(body.recommendedAngle || "").trim() || null,
        objective: String(body.objective || "").trim() || null,
        dos: String(body.dos || "").trim() || null,
        donts: String(body.donts || "").trim() || null,
        draftContext: String(body.draftContext || "").trim() || null,
        priority: parseMissionPriority(body.priority),
        // Règle métier: dès que la stratégie est créée, la carte passe immédiatement en "À rédiger".
        stage: "TO_DRAFT",
        // Ajout forcé malgré cooldown / vague marque → autorise aussi l'envoi plus tard.
        ...(forceAdd ? { forceSend: true } : {}),
        deadlineAt: body.deadlineAt ? new Date(body.deadlineAt) : null,
        createdById: session.user.id,
        ...(awaitEnrich
          ? {
              awaitingContactsCompletion: true,
              contactsCompletionRequestedAt: new Date(),
            }
          : {}),
      },
    });

    const resendKey = process.env.RESEND_API_KEY?.trim();
    const fromEmail = process.env.RESEND_FROM_EMAIL?.trim();
    if (resendKey && fromEmail && body.notifyAdmin !== false) {
      const resend = new Resend(resendKey);
      const baseUrl =
        (process.env.NEXT_PUBLIC_BASE_URL || "https://app.glowupagence.fr")
          .trim()
          .replace(/\/$/, "");
      const pipelineUrl = `${baseUrl}/strategy/projet-individuel-talent/pipeline`;
      const actorName = String((session.user as { name?: string }).name || "Strategy Planner").trim();
      await resend.emails.send({
        from: fromEmail.includes("<") ? fromEmail : `Glow Up Agence <${fromEmail}>`,
        to: ADMIN_CONTACT_EMAIL,
        subject: `Action requise - ajouter contacts marque (${mission.targetBrand})`,
        html: `
          <div style="font-family:Arial,Helvetica,sans-serif;line-height:1.5;color:#1f2937">
            <h2 style="margin:0 0 12px">Nouvelle marque ajoutée</h2>
            <p>Bonjour,</p>
            <p>
              ${actorName} vient d'ajouter la marque <strong>${mission.targetBrand}</strong>
              pour <strong>${mission.creatorName}</strong> via "Créer campagne (carte directe)".
            </p>
            <p>Merci d'ajouter le ou les contacts HubSpot pour permettre l'envoi par Head of Sales.</p>
            <p style="margin-top:16px">
              <a href="${pipelineUrl}" style="display:inline-block;background:#1A1110;color:#fff;padding:10px 14px;border-radius:8px;text-decoration:none">
                Ouvrir le pipeline
              </a>
            </p>
          </div>
        `,
      });
    }

    return NextResponse.json({ mission }, { status: 201 });
  } catch (error) {
    console.error("POST /api/strategy/contact-missions:", error);
    return NextResponse.json({ error: "Erreur lors de la creation de mission" }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const session = await getAppSession(request);
    if (!session?.user) return NextResponse.json({ error: "Non autorise" }, { status: 401 });
    if (!isAllowed(session.user.role)) {
      return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
    }

    const body = (await request.json()) as {
      missionId?: string;
      status?: string;
      stage?: string;
      targetBrand?: string;
      /** Réaffectation CRM explicite (contrôle serveur des rôles). */
      marqueId?: string | null;
      draftEmailSubject?: string | null;
      draftEmailBody?: string | null;
      draftLanguage?: string | null;
      clientLanguage?: string | null;
      clientContacts?: unknown;
      draftPrepBrief?: unknown;
      /** Contexte ops libre (wizard) — le mail doit s'y adapter. */
      draftContext?: string | null;
      /** Motif si rédaction auto bloquée (ex. REVUE NÉGO) — stocké dans castingResearchSnapshot. */
      draftFailureReason?: string | null;
      /** Acquitte la revue QC indiv → autorise planif/envoi. */
      acknowledgeIndivQcReview?: boolean;
      /**
       * Validation humaine commerciale explicite (gates CI).
       * Requis pour « Prêt à envoyer » si requiresHumanApproval.
       */
      acknowledgeCommercialSend?: boolean;
      commercialSendJustification?: string | null;
      /** Snapshot casting (merge / remplacement partiel côté client). */
      castingResearchSnapshot?: Record<string, unknown> | null;
    };
    const missionId = String(body.missionId || "").trim();
    const nextTargetBrand =
      body.targetBrand === undefined ? undefined : String(body.targetBrand || "").trim();
    const marqueIdProvided = body.marqueId !== undefined;
    const requestedMarqueIdPatch =
      body.marqueId === null || body.marqueId === ""
        ? null
        : String(body.marqueId || "").trim() || null;
    const nextStatus = String(body.status || "").trim().toUpperCase();
    const nextStage = String(body.stage || "").trim().toUpperCase();
    const draftEmailSubject =
      body.draftEmailSubject === undefined ? undefined : String(body.draftEmailSubject || "").trim();
    const draftEmailBody =
      body.draftEmailBody === undefined
        ? undefined
        : normalizeEditorHtmlForEmail(String(body.draftEmailBody || ""));
    const clientLanguage =
      body.clientLanguage === undefined ? undefined : String(body.clientLanguage || "").trim().toUpperCase();
    const draftLanguage =
      body.draftLanguage === undefined
        ? undefined
        : String(body.draftLanguage || "").trim().toLowerCase() === "en"
        ? "en"
        : "fr";
    if (!missionId) {
      return NextResponse.json({ error: "missionId requis." }, { status: 400 });
    }
    const statusProvided = nextStatus.length > 0;
    const stageProvided = nextStage.length > 0;
    const draftProvided =
      body.draftEmailSubject !== undefined ||
      body.draftEmailBody !== undefined ||
      body.draftLanguage !== undefined;
    const clientContextProvided = body.clientLanguage !== undefined || body.clientContacts !== undefined;
    const brandProvided = nextTargetBrand !== undefined;
    const draftContextProvided = body.draftContext !== undefined;
    const nextDraftContext = draftContextProvided
      ? String(body.draftContext || "").trim() || null
      : undefined;
    if (
      !statusProvided &&
      !stageProvided &&
      !draftProvided &&
      !clientContextProvided &&
      !brandProvided &&
      !marqueIdProvided &&
      body.draftPrepBrief === undefined &&
      body.draftFailureReason === undefined &&
      !draftContextProvided &&
      body.acknowledgeIndivQcReview !== true &&
      body.acknowledgeCommercialSend !== true &&
      body.castingResearchSnapshot === undefined
    ) {
      return NextResponse.json({ error: "Aucune mise à jour fournie." }, { status: 400 });
    }
    if (brandProvided && !nextTargetBrand) {
      return NextResponse.json({ error: "Le nom de la marque ne peut pas être vide." }, { status: 400 });
    }

    // Réaffectation marque : rôles contrôlés côté serveur (pas seulement UI).
    const BRAND_REAFFIGN_ROLES = [
      "ADMIN",
      "HEAD_OF",
      "STRATEGY_PLANNER",
      "CASTING_MANAGER",
    ] as const;
    if (brandProvided || marqueIdProvided) {
      if (
        !BRAND_REAFFIGN_ROLES.includes(
          session.user.role as (typeof BRAND_REAFFIGN_ROLES)[number]
        )
      ) {
        return NextResponse.json(
          {
            error:
              "Permissions insuffisantes pour réaffecter la marque de cette carte.",
            code: "BRAND_REAFFIGN_FORBIDDEN",
          },
          { status: 403 }
        );
      }
    }
    if (
      statusProvided &&
      nextStatus !== "READY_FOR_CASTING" &&
      nextStatus !== "EMAIL_DRAFTED" &&
      nextStatus !== "APPROVED_BY_SALES" &&
      nextStatus !== "SENT" &&
      nextStatus !== "RELANCED" &&
      nextStatus !== "CANCELLED"
    ) {
      return NextResponse.json({ error: "Statut mission invalide." }, { status: 400 });
    }
    if (stageProvided && !isValidStage(nextStage)) {
      return NextResponse.json({ error: "Etape pipeline invalide." }, { status: 400 });
    }

    const currentMission = await contactMissionModel.findUnique({
      where: { id: missionId },
      select: {
        id: true,
        creatorName: true,
        targetBrand: true,
        marqueId: true,
        castingResearchSnapshot: true,
      },
    });
    if (!currentMission) {
      return NextResponse.json({ error: "Mission introuvable." }, { status: 404 });
    }

    let castingResearchSnapshotPatch:
      | Record<string, unknown>
      | undefined;
    const prevSnap =
      currentMission.castingResearchSnapshot &&
      typeof currentMission.castingResearchSnapshot === "object" &&
      !Array.isArray(currentMission.castingResearchSnapshot)
        ? (currentMission.castingResearchSnapshot as Record<string, unknown>)
        : {};
    if (body.draftFailureReason !== undefined) {
      const reason = String(body.draftFailureReason || "").trim().slice(0, 600);
      castingResearchSnapshotPatch = {
        ...prevSnap,
        ...(castingResearchSnapshotPatch || {}),
        draftFailure: reason
          ? { reason, at: new Date().toISOString() }
          : null,
      };
    }
    if (body.acknowledgeIndivQcReview === true) {
      castingResearchSnapshotPatch = {
        ...prevSnap,
        ...(castingResearchSnapshotPatch || {}),
        needsManualReview: false,
        manualReviewAcknowledged: true,
        manualReviewAcknowledgedAt: new Date().toISOString(),
        manualReviewAcknowledgedBy: session.user.id,
        draftFailure: null,
      };
    }
    if (body.acknowledgeCommercialSend === true) {
      const justification = String(body.commercialSendJustification || "").trim();
      if (justification.length < 5) {
        return NextResponse.json(
          {
            error:
              "Justification obligatoire (min. 5 caractères) pour valider l’envoi commercial.",
            code: "INDIV_COMMERCIAL_JUSTIFICATION_REQUIRED",
          },
          { status: 400 }
        );
      }
      const {
        resolveCommercialSendGatesFromSnapshot,
        buildCommercialApprovalRecord,
        appendCommercialApprovalToSnap,
        assertCanDraftCommercial,
      } = await import("@/lib/commercial-intelligence-agent/send-gates");
      const baseSnap = {
        ...prevSnap,
        ...(castingResearchSnapshotPatch || {}),
      };
      const gatesBefore = resolveCommercialSendGatesFromSnapshot(baseSnap);
      const draftOk = assertCanDraftCommercial(gatesBefore);
      if (!draftOk.ok) {
        return NextResponse.json(
          {
            error:
              draftOk.error ||
              "Validation humaine impossible : blocage commercial absolu (opt-out / BLOCK).",
            code: draftOk.code,
            blockingReasons: gatesBefore.blockingReasons,
          },
          { status: 400 }
        );
      }
      const ci =
        baseSnap.commercialIntelligence &&
        typeof baseSnap.commercialIntelligence === "object"
          ? (baseSnap.commercialIntelligence as Record<string, unknown>)
          : {};
      const ctx = (ci.context || {}) as Record<string, unknown>;
      const glo = (ci.global || {}) as Record<string, unknown>;
      const approval = buildCommercialApprovalRecord({
        userId: session.user.id,
        userEmail: session.user.email || null,
        userName: session.user.name || null,
        justification,
        decision: String(ctx.decision || glo.decision || gatesBefore.decision || ""),
        pressure: String(
          ctx.commercialPressure || glo.commercialPressure || ""
        ),
      });
      castingResearchSnapshotPatch = appendCommercialApprovalToSnap(
        baseSnap,
        approval
      );
    }
    if (body.castingResearchSnapshot !== undefined) {
      const incoming =
        body.castingResearchSnapshot &&
        typeof body.castingResearchSnapshot === "object" &&
        !Array.isArray(body.castingResearchSnapshot)
          ? body.castingResearchSnapshot
          : {};
      castingResearchSnapshotPatch = {
        ...prevSnap,
        ...incoming,
        ...(castingResearchSnapshotPatch || {}),
      };
    }
    // Édition manuelle du corps → préserver lors des regen masse.
    if (body.draftEmailBody !== undefined && draftEmailBody) {
      try {
        const { hashDraftBody } = await import("@/lib/indiv-sales-copy");
        const genHash = String(prevSnap.generatedBodyHash || "").trim();
        const nowHash = hashDraftBody(draftEmailBody);
        if (genHash && nowHash !== genHash) {
          castingResearchSnapshotPatch = {
            ...prevSnap,
            ...(castingResearchSnapshotPatch || {}),
            draftManuallyEdited: true,
            draftManuallyEditedAt: new Date().toISOString(),
            draftManuallyEditedBy: session.user.id,
          };
        }
      } catch {
        /* soft */
      }
    }

    // Gates CI déterministes — Prêt à envoyer / envoi (INDIV Leyna).
    const readyOrSendStage =
      stageProvided &&
      (nextStage === "DRAFTED_FOR_VALIDATION" ||
        nextStage === "TO_SEND" ||
        nextStage === "SENT");
    if (readyOrSendStage || (draftProvided && stageProvided && nextStage === "DRAFTED_FOR_VALIDATION")) {
      const {
        isIndivCommercialMissionSnap,
        resolveCommercialSendGatesFromSnapshot,
        assertCanSendCommercial,
        assertCanDraftCommercial,
      } = await import("@/lib/commercial-intelligence-agent/send-gates");
      const gateSnap = {
        ...prevSnap,
        ...(castingResearchSnapshotPatch || {}),
      };
      if (isIndivCommercialMissionSnap(gateSnap)) {
        const gates = resolveCommercialSendGatesFromSnapshot(gateSnap);
        if (draftProvided) {
          const draftOk = assertCanDraftCommercial(gates);
          if (!draftOk.ok) {
            return NextResponse.json(
              {
                error: draftOk.error,
                code: draftOk.code,
                blockingReasons: gates.blockingReasons,
                canDraft: gates.canDraft,
                canSend: gates.canSend,
                requiresHumanApproval: gates.requiresHumanApproval,
              },
              { status: 400 }
            );
          }
        }
        if (
          nextStage === "DRAFTED_FOR_VALIDATION" ||
          nextStage === "TO_SEND" ||
          nextStage === "SENT"
        ) {
          const sendOk = assertCanSendCommercial(gates);
          if (!sendOk.ok) {
            return NextResponse.json(
              {
                error: sendOk.error,
                code: sendOk.code,
                requiresHumanApproval: sendOk.requiresHumanApproval === true,
                blockingReasons: sendOk.blockingReasons || gates.blockingReasons,
                cooldownUntil: sendOk.cooldownUntil ?? gates.cooldownUntil,
                canDraft: gates.canDraft,
                canSend: gates.canSend,
              },
              { status: 400 }
            );
          }
        }
      }
    } else if (draftProvided) {
      const {
        isIndivCommercialMissionSnap,
        resolveCommercialSendGatesFromSnapshot,
        assertCanDraftCommercial,
      } = await import("@/lib/commercial-intelligence-agent/send-gates");
      const gateSnap = {
        ...prevSnap,
        ...(castingResearchSnapshotPatch || {}),
      };
      if (isIndivCommercialMissionSnap(gateSnap)) {
        const gates = resolveCommercialSendGatesFromSnapshot(gateSnap);
        const draftOk = assertCanDraftCommercial(gates);
        if (!draftOk.ok) {
          return NextResponse.json(
            {
              error: draftOk.error,
              code: draftOk.code,
              blockingReasons: gates.blockingReasons,
              canDraft: false,
              canSend: false,
              requiresHumanApproval: gates.requiresHumanApproval,
            },
            { status: 400 }
          );
        }
      }
    }

    // Vague Strategy en cours → Casting ne peut ni rédiger ni avancer l'envoi.
    const castingMutation =
      draftProvided ||
      (stageProvided &&
        (nextStage === "TO_DRAFT" ||
          nextStage === "DRAFTED_FOR_VALIDATION" ||
          nextStage === "TO_SEND" ||
          nextStage === "SENT")) ||
      (statusProvided &&
        (nextStatus === "EMAIL_DRAFTED" ||
          nextStatus === "APPROVED_BY_SALES" ||
          nextStatus === "SENT" ||
          nextStatus === "RELANCED"));
    if (castingMutation) {
      const { getMissionCastingGate, promoteCondensationSender } = await import(
        "@/lib/brand-condensation"
      );
      const gate = await getMissionCastingGate(missionId, {
        role: session.user.role,
      });
      if (gate.blocked) {
        return NextResponse.json(
          { error: gate.message, code: gate.code, waveId: gate.waveId },
          { status: 400 }
        );
      }
      // Rédaction depuis Alix (MEMBER) → elle devient PRIMARY du groupe.
      if (draftProvided) {
        await promoteCondensationSender(missionId);
      }
    }

    if (
      stageProvided &&
      (nextStage === "TO_SEND" || nextStage === "SENT") &&
      (session.user.role === "HEAD_OF_SALES" || session.user.role === "BUSINESS_DEVELOPER")
    ) {
      const hasContact = await hasInternalContactForBrand(currentMission.targetBrand);
      if (!hasContact) {
        return NextResponse.json(
          {
            error:
              "Aucun contact en base pour cette marque. Ajoute d'abord un contact sur la fiche marque (carto / CRM interne).",
          },
          { status: 400 }
        );
      }
    }

    // Réaffectation : marqueId explicite prioritaire, sinon rename → relink par nom.
    const brandChanged =
      brandProvided && nextTargetBrand !== currentMission.targetBrand;
    let marqueIdForUpdate: string | null | undefined = currentMission.marqueId;
    let effectiveBrand = brandChanged
      ? (nextTargetBrand as string)
      : currentMission.targetBrand;
    let marqueRelinked = false;

    if (marqueIdProvided) {
      if (requestedMarqueIdPatch) {
        const marque = await prisma.marque.findUnique({
          where: { id: requestedMarqueIdPatch },
          select: { id: true, nom: true },
        });
        if (!marque) {
          return NextResponse.json(
            { error: "Marque CRM introuvable.", code: "MARQUE_NOT_FOUND" },
            { status: 404 }
          );
        }
        marqueIdForUpdate = marque.id;
        effectiveBrand = marque.nom;
        marqueRelinked = true;
      } else {
        marqueIdForUpdate = null;
        marqueRelinked = true;
        if (brandProvided && nextTargetBrand) {
          effectiveBrand = nextTargetBrand;
        }
      }
    } else if (brandChanged) {
      const relinked = await linkMarqueFromBrandName({
        brandName: effectiveBrand,
        source: "CONTACT_MISSION",
      });
      marqueIdForUpdate = relinked?.marqueId ?? null;
      marqueRelinked = true;
    }

    // Sync contacts pipeline → fiche marque (onglet Contacts sur /marques/[id])
    let awaitingResolved: {
      resolvedCount: number;
      sourceLabel: string;
      message: string;
    } | null = null;
    if (body.clientContacts !== undefined) {
      marqueIdForUpdate = await syncMissionClientContactsToMarque(
        effectiveBrand,
        marqueIdForUpdate ?? null,
        body.clientContacts
      );
      if (marqueIdForUpdate) {
        const { resolveAwaitingEnrichissementForMarque } = await import(
          "@/lib/resolve-awaiting-enrichissement"
        );
        const resolved = await resolveAwaitingEnrichissementForMarque({
          marqueId: marqueIdForUpdate,
          actorId: session.user.id,
        });
        if (resolved.resolvedCount > 0) {
          awaitingResolved = {
            resolvedCount: resolved.resolvedCount,
            sourceLabel: resolved.sourceLabel,
            message: `Contacts enregistrés — ${resolved.resolvedCount} demande(s) débloquée(s) (${resolved.sourceLabel}).`,
          };
        }
      }
    }

    const mission = await contactMissionModel.update({
      where: { id: missionId },
      data: {
        ...(statusProvided ? { status: nextStatus } : {}),
        ...(stageProvided ? { stage: nextStage } : {}),
        ...(brandChanged || marqueRelinked
          ? {
              targetBrand: effectiveBrand,
              targetBrandKey: normalizeMissionBrandKey(effectiveBrand),
              marqueId: marqueIdForUpdate ?? null,
            }
          : marqueIdForUpdate
            ? { marqueId: marqueIdForUpdate }
            : {}),
        ...(body.draftEmailSubject !== undefined ? { draftEmailSubject: draftEmailSubject || null } : {}),
        ...(body.draftEmailBody !== undefined ? { draftEmailBody: draftEmailBody || null } : {}),
        ...(body.draftLanguage !== undefined ? { draftLanguage } : {}),
        ...(body.clientLanguage !== undefined ? { clientLanguage: clientLanguage || null } : {}),
        ...(body.clientContacts !== undefined ? { clientContacts: body.clientContacts ?? null } : {}),
        ...(draftContextProvided ? { draftContext: nextDraftContext } : {}),
        ...(castingResearchSnapshotPatch
          ? { castingResearchSnapshot: castingResearchSnapshotPatch }
          : {}),
      },
    });

    // Sync langue CRM (Joey lit la fiche). « Client anglais » → pousse EN.
    // Ne JAMAIS écraser en masse vers FR : le défaut pipeline « FR » détruisait
    // l'EN posé en carto étape 2 et les mails Joey repartaient en français.
    if (
      body.clientLanguage !== undefined &&
      clientLanguage === "EN" &&
      mission.marqueId
    ) {
      await prisma.marqueContact.updateMany({
        where: { marqueId: mission.marqueId },
        data: { language: "en" },
      });
      const beCompanies = await prisma.beneluxCompany.findMany({
        where: { linkedMarqueId: mission.marqueId },
        select: { id: true },
      });
      if (beCompanies.length > 0) {
        await prisma.beneluxContact.updateMany({
          where: { companyId: { in: beCompanies.map((c) => c.id) } },
          data: { language: "en" },
        });
      }
    }

    // Journal activité (Sofian only) — fire-and-forget
    try {
      const { logUserActivity, stripHtmlPreview } = await import("@/lib/user-activity-log");
      const label = `${mission.creatorName} × ${mission.targetBrand}`;
      const baseMeta = {
        missionId: mission.id,
        talent: mission.creatorName,
        brand: mission.targetBrand,
        status: mission.status,
        stage: mission.stage,
      };
      if (draftProvided) {
        const bodyLen = draftEmailBody ? draftEmailBody.length : 0;
        logUserActivity({
          userId: session.user.id,
          action: "DRAFT_SAVED",
          module: "casting",
          summary: `Brouillon sauvegardé — ${label}`,
          path: "/api/strategy/contact-missions",
          method: "PATCH",
          meta: {
            ...baseMeta,
            subject: draftEmailSubject || null,
            bodyChars: bodyLen,
            bodyPreview: stripHtmlPreview(draftEmailBody, 160),
            language: draftLanguage || null,
          },
        });
      }
      if (stageProvided) {
        logUserActivity({
          userId: session.user.id,
          action:
            nextStage === "DRAFTED_FOR_VALIDATION"
              ? "SUBMITTED_FOR_VALIDATION"
              : "STAGE_CHANGED",
          module: "casting",
          summary:
            nextStage === "DRAFTED_FOR_VALIDATION"
              ? `Soumis pour validation — ${label}`
              : `Étape → ${nextStage} — ${label}`,
          path: "/api/strategy/contact-missions",
          method: "PATCH",
          meta: { ...baseMeta, stage: nextStage },
        });
      }
      if (statusProvided && !draftProvided) {
        logUserActivity({
          userId: session.user.id,
          action: "STATUS_CHANGED",
          module: "casting",
          summary: `Statut → ${nextStatus} — ${label}`,
          path: "/api/strategy/contact-missions",
          method: "PATCH",
          meta: { ...baseMeta, status: nextStatus },
        });
      }
    } catch {
      /* ignore */
    }

    if (stageProvided && nextStage === "DRAFTED_FOR_VALIDATION") {
      const salesUsers = await prisma.user.findMany({
        where: { role: "HEAD_OF_SALES", actif: true },
        select: { id: true },
      });
      if (salesUsers.length > 0) {
        await prisma.notification.createMany({
          data: salesUsers.map((u) => ({
            userId: u.id,
            type: "GENERAL",
            titre: "Nouveau mail à valider",
            message: `Une carte ${mission.creatorName} × ${mission.targetBrand} est prête pour validation.`,
            lien: "/strategy/projet-individuel-talent/pipeline",
            actorId: session.user.id,
          })),
        });
      }

      const adminContact = await prisma.user.findFirst({
        where: {
          email: { equals: ADMIN_CONTACT_EMAIL, mode: "insensitive" },
          actif: true,
        },
        select: { id: true },
      });
      if (adminContact) {
        await prisma.notification.create({
          data: {
            userId: adminContact.id,
            type: "GENERAL",
            titre: "Ajouter les contacts marque",
            message: `La carte ${mission.creatorName} × ${mission.targetBrand} est rédigée. Merci d'ajouter le ou les contacts HubSpot.`,
            lien: "/strategy/projet-individuel-talent/pipeline",
            actorId: session.user.id,
          },
        });
      }

      const resendKey = process.env.RESEND_API_KEY?.trim();
      const fromEmail = process.env.RESEND_FROM_EMAIL?.trim();
      if (resendKey && fromEmail) {
        const resend = new Resend(resendKey);
        const baseUrl =
          (process.env.NEXT_PUBLIC_BASE_URL || "https://app.glowupagence.fr")
            .trim()
            .replace(/\/$/, "");
        const pipelineUrl = `${baseUrl}/strategy/projet-individuel-talent/pipeline`;
        const actorName = String((session.user as { name?: string }).name || "").trim();

        await resend.emails.send({
          from: fromEmail.includes("<") ? fromEmail : `Glow Up Agence <${fromEmail}>`,
          to: ADMIN_CONTACT_EMAIL,
          subject: `Action requise - ajouter contacts marque (${mission.targetBrand})`,
          html: `
            <div style="font-family:Arial,Helvetica,sans-serif;line-height:1.5;color:#1f2937">
              <h2 style="margin:0 0 12px">Carte prête, contacts à ajouter</h2>
              <p>Bonjour,</p>
              <p>
                La carte <strong>${mission.creatorName} × ${mission.targetBrand}</strong> est passée en
                <strong>mail prêt</strong> par ${actorName || "l'équipe Casting"}.
              </p>
              <p>Merci d'ajouter le ou les contacts HubSpot pour cette marque afin que Head of Sales puisse envoyer.</p>
              <p style="margin-top:16px">
                <a href="${pipelineUrl}" style="display:inline-block;background:#1A1110;color:#fff;padding:10px 14px;border-radius:8px;text-decoration:none">
                  Ouvrir le pipeline
                </a>
              </p>
            </div>
          `,
        });
      }
    }

    return NextResponse.json({ mission, awaitingResolved });
  } catch (error) {
    console.error("PATCH /api/strategy/contact-missions:", error);
    return NextResponse.json({ error: "Erreur lors de la mise a jour de mission" }, { status: 500 });
  }
}
