import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAppSession } from "@/lib/getAppSession";
import {
  autoEnsureOpenGiftDemandesNeedingEnrichissement,
  autoPromoteOpenProjetMissionsNeedingEnrichissement,
  autoResolveStaleAwaitingEnrichissement,
  countEmailableByMarketForMarques,
  emailableCountForTalentMarket,
  awaitingSourceKindForMission,
  formatAwaitingSourcesLabel,
  needsEnrichissementContacts,
} from "@/lib/resolve-awaiting-enrichissement";
import { isBelgianPays } from "@/lib/pays";

/**
 * GET — marques en attente d'enrichissement, groupées par fiche CRM.
 * Une marque demandée depuis le pipeline ET un projet = une seule ligne
 * avec sources = Les deux.
 */
const ALLOWED = ["ADMIN", "CASTING_MANAGER"] as const;

type SourceKind = "pipeline" | "projet" | "gift";

const AWAITING_MISSION_SELECT = {
  id: true,
  targetBrand: true,
  creatorName: true,
  strategyReason: true,
  stage: true,
  contactsCompletionRequestedAt: true,
  updatedAt: true,
  marqueId: true,
  campaignId: true,
  marque: {
    select: {
      id: true,
      nom: true,
    },
  },
  campaign: {
    select: {
      id: true,
      title: true,
      status: true,
      talent: { select: { prenom: true, nom: true, pays: true } },
      // Distingue Projet outreach (event CREATED) vs campagne Pipeline Casting.
      events: {
        where: { type: "CREATED" as const },
        select: { type: true },
        take: 1,
      },
    },
  },
  talent: { select: { prenom: true, nom: true, pays: true } },
  createdBy: { select: { prenom: true, nom: true } },
} as const;

const AWAITING_BASE_WHERE = {
  awaitingContactsCompletion: true,
  status: { not: "CANCELLED" as const },
  OR: [
    { campaignId: null },
    {
      campaign: {
        status: { not: "CLOSED" as const },
      },
    },
  ],
};

export async function GET(request: NextRequest) {
  try {
    const session = await getAppSession(request);
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }
    if (!ALLOWED.includes((session.user.role || "") as (typeof ALLOWED)[number])) {
      return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
    }

    // Promote / ensure / resolve en arrière-plan : ne bloquent plus le GET.
    // Le filtre marché ci-dessous suffit pour l’affichage immédiat.
    void Promise.all([
      autoPromoteOpenProjetMissionsNeedingEnrichissement().catch((err) => {
        console.warn("[awaiting-marques] auto-promote soft:", err);
      }),
      autoEnsureOpenGiftDemandesNeedingEnrichissement().catch((err) => {
        console.warn("[awaiting-marques] auto-ensure-gift soft:", err);
      }),
      autoResolveStaleAwaitingEnrichissement().catch((err) => {
        console.warn("[awaiting-marques] auto-resolve-stale soft:", err);
      }),
    ]);

    // Zéro plafond : toute la file awaiting + gifts (merge dédupliqué).
    // Le filtre talent / source se fait côté UI sur la liste complète.
    const [recentMissions, giftMissions] = await Promise.all([
      prisma.contactMission.findMany({
        where: AWAITING_BASE_WHERE,
        orderBy: [
          { contactsCompletionRequestedAt: "desc" },
          { updatedAt: "desc" },
        ],
        select: AWAITING_MISSION_SELECT,
      }),
      prisma.contactMission.findMany({
        where: {
          awaitingContactsCompletion: true,
          status: { not: "CANCELLED" },
          campaignId: null,
          OR: [
            { strategyReason: { startsWith: "Gift ", mode: "insensitive" } },
            {
              strategyReason: { contains: "Demande Gift", mode: "insensitive" },
            },
            {
              strategyReason: { contains: "demande gift", mode: "insensitive" },
            },
            { strategyReason: { contains: "GIFT-", mode: "insensitive" } },
          ],
        },
        orderBy: [
          { contactsCompletionRequestedAt: "desc" },
          { updatedAt: "desc" },
        ],
        select: AWAITING_MISSION_SELECT,
      }),
    ]);

    const byId = new Map<string, (typeof recentMissions)[number]>();
    for (const m of recentMissions) byId.set(m.id, m);
    for (const m of giftMissions) byId.set(m.id, m);
    const allAwaiting = Array.from(byId.values());

    const marqueIds = Array.from(
      new Set(
        allAwaiting
          .map((m) => m.marqueId || m.marque?.id || null)
          .filter((id): id is string => Boolean(id))
      )
    );

    // 2 requêtes bulk au lieu de N × countEmailableByMarketForMarque.
    const marketCountsByMarque =
      await countEmailableByMarketForMarques(marqueIds);

    // Ne garde que les missions qui manquent encore d'emails sur LEUR marché.
    // (et pose en soft le clear des flags déjà OK — sans bloquer l’UI)
    const staleIds: string[] = [];
    const missions = allAwaiting.filter((m) => {
      const marqueId = m.marqueId || m.marque?.id || null;
      if (!marqueId) return true;
      const counts = marketCountsByMarque.get(marqueId) || { fr: 0, be: 0 };
      const pays = m.talent?.pays || m.campaign?.talent?.pays;
      const stillNeeds = needsEnrichissementContacts(
        emailableCountForTalentMarket(counts, pays)
      );
      if (!stillNeeds) staleIds.push(m.id);
      return stillNeeds;
    });
    if (staleIds.length > 0) {
      void prisma.contactMission
        .updateMany({
          where: { id: { in: staleIds } },
          data: { awaitingContactsCompletion: false },
        })
        .catch((err) => {
          console.warn("[awaiting-marques] clear-stale soft:", err);
        });
    }

    type Group = {
      key: string;
      brandName: string;
      marqueId: string | null;
      emailableCount: number;
      emailableFr: number;
      emailableBe: number;
      contactCount: number;
      marketsNeeded: Array<"FR" | "BE">;
      requestedAt: string | null;
      sources: SourceKind[];
      sourceLabel: string;
      fichePath: string | null;
      contexts: Array<{
        missionId: string;
        kind: SourceKind;
        label: string;
        path: string;
        talentName: string;
        creatorName: string;
        requestedByName: string | null;
        requestedAt: string | null;
        talentBelgian: boolean;
        marketNeeded: "FR" | "BE";
      }>;
    };

    const groups = new Map<string, Group>();

    // Marques aussi liées à une demande gift (même si la mission est projet /
    // pipeline) → source « gift » pour le filtre Gifting.
    const giftsByMarque = new Map<
      string,
      Array<{ id: string; reference: string; talentName: string }>
    >();
    if (marqueIds.length > 0) {
      const [giftLinks, giftPrincipals] = await Promise.all([
        prisma.demandeGiftMarque.findMany({
          where: { marqueId: { in: marqueIds } },
          select: {
            marqueId: true,
            demandeGift: {
              select: {
                id: true,
                reference: true,
                talent: { select: { prenom: true, nom: true } },
              },
            },
          },
          take: 500,
        }),
        prisma.demandeGift.findMany({
          where: { marqueId: { in: marqueIds } },
          select: {
            id: true,
            reference: true,
            marqueId: true,
            talent: { select: { prenom: true, nom: true } },
          },
          take: 500,
        }),
      ]);
      const pushGift = (
        mid: string,
        g: {
          id: string;
          reference: string;
          talent?: { prenom?: string | null; nom?: string | null } | null;
        }
      ) => {
        const list = giftsByMarque.get(mid) || [];
        if (list.some((x) => x.id === g.id)) return;
        list.push({
          id: g.id,
          reference: g.reference,
          talentName: `${g.talent?.prenom || ""} ${g.talent?.nom || ""}`.trim(),
        });
        giftsByMarque.set(mid, list);
      };
      for (const row of giftLinks) {
        if (row.demandeGift?.id) pushGift(row.marqueId, row.demandeGift);
      }
      for (const g of giftPrincipals) {
        if (g.marqueId) pushGift(g.marqueId, g);
      }
    }

    for (const m of missions) {
      const brandName = m.marque?.nom || m.targetBrand;
      const marqueId = m.marqueId || m.marque?.id || null;
      const reason = String(m.strategyReason || "");
      const kind: SourceKind = awaitingSourceKindForMission({
        campaignId: m.campaignId,
        strategyReason: reason,
        campaignHasCreatedEvent: (m.campaign?.events?.length || 0) > 0,
      });
      const key = marqueId || `mission:${m.id}`;
      const campaignTalent = m.campaign?.talent;
      const soloTalent = m.talent;
      const talentPays = soloTalent?.pays || campaignTalent?.pays || null;
      const talentBelgian = isBelgianPays(talentPays);
      const marketNeeded: "FR" | "BE" = talentBelgian ? "BE" : "FR";
      const talentName = campaignTalent
        ? `${campaignTalent.prenom || ""} ${campaignTalent.nom || ""}`.trim()
        : soloTalent
          ? `${soloTalent.prenom || ""} ${soloTalent.nom || ""}`.trim()
          : "";
      const requester = m.createdBy
        ? `${m.createdBy.prenom || ""} ${m.createdBy.nom || ""}`.trim()
        : "";
      const requestedAt = m.contactsCompletionRequestedAt?.toISOString() ?? null;
      const linkedGifts = marqueId ? giftsByMarque.get(marqueId) || [] : [];
      // strategyReason = "Gift GIFT-2026-0195 — contacts…" → ref pour matcher le CRM
      const giftRefFromReason = (() => {
        if (kind !== "gift") return null;
        const head = reason.split("—")[0]?.trim() || "";
        const match = head.match(/^(?:Gift|Gifting|Demande Gift)\s+(.+)$/i);
        return match?.[1]?.trim() || null;
      })();
      const matchedGift =
        (giftRefFromReason &&
          linkedGifts.find((g) => g.reference === giftRefFromReason)) ||
        null;
      const contextLabel =
        kind === "gift"
          ? matchedGift
            ? `Gifting ${matchedGift.reference}`
            : giftRefFromReason
              ? `Gifting ${giftRefFromReason}`
              : "Gifting"
          : kind === "pipeline"
            ? "Pipeline indiv"
            : m.campaign?.title
              ? `Projet outreach « ${m.campaign.title} »`
              : "Projet outreach";
      const contextPath =
        kind === "gift"
          ? matchedGift
            ? `/gifts/${matchedGift.id}`
            : "/gifts"
          : kind === "pipeline"
            ? "/strategy/projet-individuel-talent/pipeline"
            : `/projets-outreach/${m.campaignId}`;

      const marketCounts = marqueId
        ? marketCountsByMarque.get(marqueId) || { fr: 0, be: 0 }
        : { fr: 0, be: 0 };
      const emailableForMission = emailableCountForTalentMarket(
        marketCounts,
        talentPays
      );

      let group = groups.get(key);
      if (!group) {
        group = {
          key,
          brandName,
          marqueId,
          emailableCount: emailableForMission,
          emailableFr: marketCounts.fr,
          emailableBe: marketCounts.be,
          contactCount: marketCounts.fr + marketCounts.be,
          marketsNeeded: [],
          requestedAt,
          sources: [],
          sourceLabel: "",
          fichePath: marqueId ? `/marques/${marqueId}` : null,
          contexts: [],
        };
        groups.set(key, group);
      }

      if (!group.sources.includes(kind)) group.sources.push(kind);
      if (!group.marketsNeeded.includes(marketNeeded)) {
        group.marketsNeeded.push(marketNeeded);
      }
      if (
        requestedAt &&
        (!group.requestedAt || requestedAt > group.requestedAt)
      ) {
        group.requestedAt = requestedAt;
      }
      // Compteur affiché = le marché encore manquant (ex. BE à 0 si seul Laura reste).
      group.emailableCount = Math.min(group.emailableCount, emailableForMission);
      group.emailableFr = marketCounts.fr;
      group.emailableBe = marketCounts.be;
      group.contactCount = marketCounts.fr + marketCounts.be;

      // Un seul contexte gift par référence (évite "Gift …" + "Gifting …" doublon,
      // et n'affiche pas les autres gifts liés à la même marque).
      if (kind === "gift") {
        const giftRef = matchedGift?.reference || giftRefFromReason;
        const already =
          !!giftRef &&
          group.contexts.some(
            (c) =>
              c.kind === "gift" &&
              (c.label === `Gifting ${giftRef}` ||
                c.label === `Gift ${giftRef}` ||
                c.label.endsWith(giftRef))
          );
        if (!already) {
          group.contexts.push({
            missionId: m.id,
            kind,
            label: contextLabel,
            path: contextPath,
            talentName:
              matchedGift?.talentName || talentName || m.creatorName,
            creatorName: m.creatorName,
            requestedByName: requester || null,
            requestedAt,
            talentBelgian,
            marketNeeded,
          });
        }
      } else {
        group.contexts.push({
          missionId: m.id,
          kind,
          label: contextLabel,
          path: contextPath,
          talentName: talentName || m.creatorName,
          creatorName: m.creatorName,
          requestedByName: requester || null,
          requestedAt,
          talentBelgian,
          marketNeeded,
        });
      }
    }

    const items = Array.from(groups.values()).map((g) => {
      const projetTitles = g.contexts
        .filter((c) => c.kind === "projet")
        .map((c) =>
          c.label
            .replace(/^Projet outreach « | »$/g, "")
            .replace(/^Projet « | »$/g, "")
        )
        .filter((t) => t && t !== "Projet outreach");
      return {
        ...g,
        sourceLabel: formatAwaitingSourcesLabel(g.sources, projetTitles),
        both: g.sources.includes("pipeline") && g.sources.includes("projet"),
      };
    });

    items.sort((a, b) => {
      const ta = a.requestedAt ? new Date(a.requestedAt).getTime() : 0;
      const tb = b.requestedAt ? new Date(b.requestedAt).getTime() : 0;
      return tb - ta;
    });

    return NextResponse.json({
      count: items.length,
      missionCount: missions.length,
      items,
    });
  } catch (error) {
    console.error("GET /api/enrichissement/awaiting-marques:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Erreur serveur" },
      { status: 500 }
    );
  }
}
