import type { IndivSenderVoice } from "@/lib/indiv-sales-copy/sender-voice";
import { buildIndivSenderVoiceBlock } from "@/lib/indiv-sales-copy/sender-voice";
import type { SalesWritingLanguage } from "./types";

/** Réutilise les voix INDIV existantes — pas de duplication divergente. */
export function buildSalesWritingVoiceBlock(
  voice: IndivSenderVoice,
  language: SalesWritingLanguage
): string {
  return buildIndivSenderVoiceBlock(voice, language);
}
