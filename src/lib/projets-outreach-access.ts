import { getTalentIdsAccessibles } from "@/lib/delegations";
import {
  canAccessProjetsOutreach,
  campaignTouchesTalentIds,
  isProjetsOutreachRole,
} from "@/lib/projets-outreach";

/**
 * Accès lecture d'une campagne (server-only : charge les talents via Prisma) :
 * - rôles core : tout
 * - TM : uniquement projets de ses talents (propres + délégations)
 * - CM / HEAD_OF… : owner, manager, créateur, responsable presta, ou talent accessible
 */
export async function canViewOutreachCampaign(
  role: string | undefined | null,
  userId: string,
  campaign: {
    talentId: string;
    createdById: string;
    ownerTmId: string | null;
    talent?: { managerId: string | null } | null;
    campaignTalents?: Array<{ talentId: string }>;
    prestataires?: Array<{ responsableId: string | null }>;
  },
  accessibleTalentIds?: string[]
): Promise<boolean> {
  if (!canAccessProjetsOutreach(role)) return false;
  if (isProjetsOutreachRole(role)) return true;

  if (role === "TM") {
    const ids = accessibleTalentIds ?? (await getTalentIdsAccessibles(userId));
    return campaignTouchesTalentIds(campaign, ids);
  }

  if (campaign.ownerTmId === userId) return true;
  if (campaign.talent?.managerId === userId) return true;
  if (campaign.createdById === userId) return true;
  if (campaign.prestataires?.some((p) => p.responsableId === userId)) return true;

  const ids = accessibleTalentIds ?? (await getTalentIdsAccessibles(userId));
  return campaignTouchesTalentIds(campaign, ids);
}
