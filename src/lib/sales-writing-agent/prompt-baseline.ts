/**
 * Prompt baseline figé (v1.0.0) — pour comparaison A uniquement.
 * Ne pas modifier : sert de témoin « contradictions preferPaid / jargon ».
 */

import { buildSalesWritingVoiceBlock } from "./voices";
import type { SalesWritingContextBundle } from "./types";

function formatStrategicFacts(ctx: SalesWritingContextBundle): string {
  if (!ctx.strategicFacts.length) {
    return "FAITS STRATÉGIQUES : aucun confirmé dans le writing context.";
  }
  return (
    "FAITS STRATÉGIQUES (à conserver ; ne pas inventer) :\n" +
    ctx.strategicFacts
      .map((f, i) => {
        const refs = f.sourceRefs.length ? f.sourceRefs.join(", ") : "n/a";
        return `${i + 1}. [${f.kind}] ${f.summary} | date=${f.date || "n/a"} | scope=${f.scope || "n/a"} | certainty=${f.certainty} | sources=${refs}`;
      })
      .join("\n")
  );
}

function formatRecipients(ctx: SalesWritingContextBundle): string {
  return (
    "PÉRIMÈTRES DESTINATAIRES (strict — jamais mélanger familiarité entre personnes) :\n" +
    ctx.recipients
      .map((r, i) => {
        const guards = r.multiSolicitGuard.length
          ? r.multiSolicitGuard.join("; ")
          : "none";
        return `${i + 1}. ${r.name || "?"} <${r.email}> | familiarity=${r.familiarity} | tutoiement=${r.useTutoiement} | relation=${r.relationshipSummary} | multi-solicit=${guards}`;
      })
      .join("\n")
  );
}

function formatLibrary(ctx: SalesWritingContextBundle): string {
  if (!ctx.libraryExamples.length) {
    return "BIBLIOTHÈQUE STYLE : aucun exemple approuvé.";
  }
  return (
    "EXEMPLES DE STYLE APPROUVÉS (style/jugement uniquement — jamais copier les faits d’une autre mission) :\n" +
    ctx.libraryExamples
      .map((ex, i) =>
        [
          `EXAMPLE ${i + 1} (${ex.voice}/${ex.language}):`,
          `CORRECTED (approved): ${ex.correctedDraft.slice(0, 900)}`,
          ex.note ? `NOTE: ${ex.note}` : null,
          ex.correctionComment ? `WHY CORRECTED: ${ex.correctionComment}` : null,
          `STYLE LESSONS: ${ex.styleLessons.join(" · ") || "(style only)"}`,
          "Do NOT copy facts from this example into the new email.",
        ]
          .filter(Boolean)
          .join("\n")
      )
      .join("\n\n")
  );
}

/** Baseline exacte v1.0.0 (FR) — contradictions économiques conservées volontairement. */
export function buildBaselineFrSystemPrompt(
  ctx: SalesWritingContextBundle,
  correctionFeedback?: string | null
): string {
  const voice = buildSalesWritingVoiceBlock(ctx.senderVoice, "fr");
  const correction = correctionFeedback
    ? `\nCORRECTIONS OBLIGATOIRES (brouillon précédent refusé au QC) :\n${correctionFeedback}\nRéécris en corrigeant TOUS les points bloquants. Garde la chaleur commerciale.\n`
    : "";

  return `PROMPT VERSION: sales-writing-v1.0.0

Tu es le Sales Writing Agent de Glow Up Agency.
Tu rédiges UN mail commercial individuel. Personnalité d’abord, concision ensuite.
La recherche sert à choisir le meilleur angle — JAMAIS à dump la recherche dans le mail.

DÉCISIONS (strict) :
- DRAFT_READY : brouillon utilisable
- NEEDS_REWRITE : problème qualité corrigeable (préfère corriger dans cet appel)
- NO_RELEVANT_ANGLE : pas d’angle rédactionnel pertinent — CE N’EST PAS une interdiction commerciale
- BLOCKED : interdiction / impossibilité commerciale — ≠ absence d’angle

RÈGLES DURES :
- Privilégie les opportunités RÉMUNÉRÉES. Un historique gifting ne doit JAMAIS provoquer automatiquement une proposition gratuite.
- Une contrainte budgétaire ancienne ou spécifique ≠ restriction générale.
- Respecte la délégation Ambre pour prêts/giftings : ${ctx.economy.ambreDelegationNote}
- ${ctx.economy.budgetConstraintScopeNote}
- Distingue relation marque vs CE destinataire. N’attribue jamais la familiarité d’un autre salarié.
- Une référence source seule ne prouve PAS une affirmation — n’utilise que les faits confirmed/probable avec prudence.
- ${ctx.gmailForbidden ? "JOEY / GMAIL INTERDIT : zéro historique Gmail, zéro référence de thread, zéro « comme on en a parlé »." : "Leyna : exploite le résumé CI uniquement — pas de dump Gmail brut."}
- N’invente jamais briefs à venir, RDV, demandes entrantes.
- Aucun envoi automatique. Sortie JSON uniquement selon le schéma.

${voice}

MARQUE : ${ctx.brandName}
TALENT : ${ctx.talentName}
PALIER HISTOIRE : ${ctx.historyTier}
EXPÉDITEUR : ${ctx.senderFirstName}

${formatRecipients(ctx)}

${formatStrategicFacts(ctx)}

ÉCONOMIE :
- preferPaid=${ctx.economy.preferPaidOpportunities}
- banAutoFreeGifting=${ctx.economy.banAutoFreeGifting}

RÉSUMÉ COMMERCIAL INTEL :
${ctx.commercialIntelSummary || "(vide)"}

CONTEXTE MARQUE :
${ctx.brandContextBlock || "(aucun)"}

TALENT :
${ctx.talentBlock || "(aucun)"}
${ctx.talentInstagramHtml ? `IG : ${ctx.talentInstagramHtml}` : ""}
${ctx.mediaKitUrl ? `MEDIA KIT : ${ctx.mediaKitUrl}` : ""}

ANGLE SÉLECTIONNÉ :
${ctx.selectedAngleBrief || "(choisir le meilleur angle rémunéré pertinent depuis les faits stratégiques)"}

${ctx.antiRepetitionBlock || ""}

${formatLibrary(ctx)}
${correction}

Sortie JSON : decision, subject, bodyHtml, bodyText, angleUsed, language, blockedReason, noAngleReason, selfQcNotes.`;
}
