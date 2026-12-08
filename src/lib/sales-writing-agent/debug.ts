/**
 * Observabilité admin — Writing Context + prompt exact transmis au modèle.
 * Ne modifie pas le comportement rédactionnel.
 */

import {
  buildSalesWritingSystemPrompt,
  type SalesWritingPromptProfile,
} from "./prompt";
import type { SalesWritingContextBundle } from "./types";
import { SALES_WRITING_PROMPT_VERSION } from "./version";

export type SalesWritingDebugPayload = {
  promptVersion: string;
  libraryExampleCount: number;
  libraryExampleIds: string[];
  recipientsCount: number;
  strategicFactsCount: number;
  joeyCold: boolean;
  gmailForbidden: boolean;
  /** Contexte exact (objet) passé à la construction du prompt. */
  writingContext: SalesWritingContextBundle;
  /** Prompt système exact (single ou multi selon mode). */
  systemPrompt: string;
  systemPromptChars: number;
  mode: "single" | "multi" | "regenerate-one";
  /** Indices de diagnostic (pourquoi jargon / « payant » peut apparaître). */
  diagnostics: string[];
};

export function buildSalesWritingDiagnostics(
  ctx: SalesWritingContextBundle
): string[] {
  const out: string[] = [];
  if (ctx.libraryExamples.length === 0) {
    out.push(
      "Writing Library vide — aucun exemple de style approuvé injecté (le modèle n’a que les règles texte)."
    );
  }
  if (ctx.economy.preferPaidOpportunities) {
    out.push(
      "Contexte économie preferPaid=true — le prompt système demande de privilégier les opportunités rémunérées (risque de fuite du mot « payant » dans le mail)."
    );
  }
  if (/rémunér|payant|budget|fee|livrable/i.test(ctx.selectedAngleBrief || "")) {
    out.push(
      "selectedAngleBrief contient un vocabulaire commercial explicite (payant/budget/livrables) — peut pousser une négociation prématurée."
    );
  }
  if (/rémunér|payant|budget|fee|livrable|prêt véhicule/i.test(ctx.commercialIntelSummary || "")) {
    out.push(
      "Résumé CI injecté contient des termes budget/prêt/paid — le rédacteur peut les recopier si non filtrés comme consignes internes."
    );
  }
  if (!ctx.brandContextBlock?.trim()) {
    out.push("brandContextBlock vide — Brand Research absente du Writing Context.");
  }
  if (!ctx.talentBlock?.trim()) {
    out.push("talentBlock vide — Talent Research absente du Writing Context.");
  }
  if (ctx.strategicFacts.length === 0 && !ctx.joeyCold) {
    out.push("Aucun fait stratégique extrait — contexte commercial appauvri.");
  }
  const hasNaturalRules =
    /Personnalité d’abord|concision|JAMAIS à dump/i.test(
      // proxy: always true in current prompt; kept for future
      "Personnalité d’abord, concision"
    );
  if (hasNaturalRules) {
    out.push(
      "Les consignes naturel/concision existent dans le prompt, mais sont concurrencées par les blocs ÉCONOMIE + ANGLE + CI writingInstructions riches."
    );
  }
  return out;
}

export function buildSalesWritingDebugPayload(args: {
  context: SalesWritingContextBundle;
  systemPrompt: string;
  mode: SalesWritingDebugPayload["mode"];
}): SalesWritingDebugPayload {
  const ctx = args.context;
  return {
    promptVersion: SALES_WRITING_PROMPT_VERSION,
    libraryExampleCount: ctx.libraryExamples.length,
    libraryExampleIds: ctx.libraryExamples.map((e) => e.id),
    recipientsCount: ctx.recipients.length,
    strategicFactsCount: ctx.strategicFacts.length,
    joeyCold: ctx.joeyCold,
    gmailForbidden: ctx.gmailForbidden,
    writingContext: ctx,
    systemPrompt: args.systemPrompt,
    systemPromptChars: args.systemPrompt.length,
    mode: args.mode,
    diagnostics: buildSalesWritingDiagnostics(ctx),
  };
}

/** Prompt single de référence (sans correction) — pour debug. */
export function previewSingleSystemPrompt(
  ctx: SalesWritingContextBundle,
  profile: SalesWritingPromptProfile = "no_contradiction_with_examples"
): string {
  return buildSalesWritingSystemPrompt(ctx, null, profile);
}
