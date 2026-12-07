/**
 * Distingue les jobs Chat VPS carto vs outreach (mail / roster) vs brand-sim
 * vs cannes-carto. Même worker / mêmes slots — le lab carto ne doit lister
 * que la carto générique.
 */

import { brandSimPromptLooksLike } from "@/lib/brand-sim-chat/tag";
import {
  cannesBrandsPromptLooksLike,
  cannesCartoPromptLooksLike,
} from "@/lib/cannes-partenaires/tag";

export function isOutreachChatVpsJob(previewOrHint: string): boolean {
  const t = String(previewOrHint || "");
  if (/business developer/i.test(t)) return true;
  if (/rédiges UN mail de prospection/i.test(t)) return true;
  if (/head of casting/i.test(t)) return true;
  if (/analyses le roster/i.test(t)) return true;
  if (/FORMAT DE RÉPONSE \(STRICT\)[\s\S]*SUBJECT\s*:/i.test(t)) return true;
  return false;
}

/** Simulateur marque (BRAND_SIM) — même VPS carto, exclu du lab carto-pipeline2. */
export function isBrandSimChatVpsJob(job: {
  promptPreview?: string | null;
  companyHint?: string | null;
  kind?: string | null;
}): boolean {
  if (job.kind === "outreach") return false;
  const preview = String(job.promptPreview || "");
  const hint = String(job.companyHint || "");
  return brandSimPromptLooksLike(`${preview} ${hint}`);
}

/** Carto Cannes Partenaires (CANNES_CARTO) — exclu du lab carto-pipeline2. */
export function isCannesCartoChatVpsJob(job: {
  promptPreview?: string | null;
  companyHint?: string | null;
  kind?: string | null;
}): boolean {
  if (job.kind === "outreach") return false;
  const preview = String(job.promptPreview || "");
  const hint = String(job.companyHint || "");
  return cannesCartoPromptLooksLike(`${preview} ${hint}`);
}

/** Marques à contacter Cannes (CANNES_BRANDS) — exclu du lab carto-pipeline2. */
export function isCannesBrandsChatVpsJob(job: {
  promptPreview?: string | null;
  companyHint?: string | null;
  kind?: string | null;
}): boolean {
  if (job.kind === "outreach") return false;
  const preview = String(job.promptPreview || "");
  const hint = String(job.companyHint || "");
  return cannesBrandsPromptLooksLike(`${preview} ${hint}`);
}

/** Bureau Patron (chef de cabinet) — même VPS carto, exclu du lab carto-pipeline2. */
export function isBureauChatVpsJob(job: {
  promptPreview?: string | null;
  companyHint?: string | null;
}): boolean {
  const blob = `${job.promptPreview || ""} ${job.companyHint || ""}`;
  return /chef de cabinet/i.test(blob);
}

export function isCartoChatVpsJob(job: {
  promptPreview?: string | null;
  companyHint?: string | null;
  kind?: string | null;
}): boolean {
  if (job.kind === "outreach") return false;
  // Brand-sim / Cannes-carto / Cannes-brands / Bureau tournent en kind=carto mais ne doivent pas polluer le lab.
  if (isBrandSimChatVpsJob(job)) return false;
  if (isCannesCartoChatVpsJob(job)) return false;
  if (isCannesBrandsChatVpsJob(job)) return false;
  if (isBureauChatVpsJob(job)) return false;
  const preview = String(job.promptPreview || "");
  const hint = String(job.companyHint || "");
  const blob = `${preview} ${hint}`;
  if (isOutreachChatVpsJob(blob)) return false;
  if (/Head of Research Influence|MARQUE À ANALYSER/i.test(blob)) return true;
  // kind=carto seul ne suffit plus (Bureau / jobs génériques) — exiger un signal carto.
  if (job.kind === "carto") {
    // Hint marque court (extrait worker) sans « Tu es … »
    if (hint && !/^Tu es /i.test(hint) && hint.length <= 80) return true;
    if (/^Tu es un \*\*Head of Research/i.test(preview)) return true;
    return false;
  }
  if (hint && !/^Tu es /i.test(hint) && hint.length <= 80) return true;
  if (/^Tu es un \*\*Head of Research/i.test(preview)) return true;
  return false;
}
