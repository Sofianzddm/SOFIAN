/**
 * Faits stratégiques vérifiés (preflight / lectures) — conservation déterministe
 * jusqu’au rapport final. Le LLM peut hiérarchiser, pas effacer silencieusement.
 */

import type { CommercialIntelAnalysis, CommercialIntelEvidenceClaim } from "./types";
import type { PreflightThread } from "./preflight";
import { dedupeTexts } from "./reasoning-v5";

/** Ligne de marque stricte — ne pas mélanger pression / faits. */
export type BrandLine = "BMW" | "BMW_MOTORRAD" | "MINI" | "OTHER";

export type VerifiedStrategicOpportunity = {
  summary: string;
  messageId: string | null;
  threadId: string;
  date: string | null;
  evidence: string;
  brandLine?: BrandLine;
};

const STRATEGIC_RE =
  /opportun|recommandation|2027|2026|visio|vis-à-vis|call|rendez[- ]?vous|pr[eê]t|loan|gift|gifting|f[eé]vrier|janvier|fenêtre|en construction|d[eé]but\s+\w+/i;

/** Signal opportunité stratégique (sujet / corps / snippet). */
export function isStrategicOpportunityText(text: string): boolean {
  return STRATEGIC_RE.test(text);
}

/**
 * Extrait les opportunités stratégiques déjà lues dans le dossier preflight.
 * Ancré sur messageId quand disponible.
 */
export function extractVerifiedStrategicOpportunities(
  threads: PreflightThread[],
  brandName: string
): VerifiedStrategicOpportunity[] {
  const out: VerifiedStrategicOpportunity[] = [];
  const seen = new Set<string>();
  const brandRe = brandName.trim()
    ? new RegExp(brandName.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")
    : null;

  for (const th of threads) {
    const payload = th.payload as
      | {
          messages?: Array<{
            id?: string;
            from?: string;
            date?: string | null;
            subject?: string;
            body?: string;
            isOwn?: boolean;
            isAutoReply?: boolean;
          }>;
        }
      | undefined;
    const msgs = payload?.messages || [];
    for (const m of msgs) {
      if (m.isOwn || m.isAutoReply) continue;
      const body = String(m.body || "");
      const subject = String(m.subject || th.subject || "");
      // Faits clés = corps du message (le sujet du fil peut « contaminer » les replies)
      if (!isStrategicOpportunityText(body) && !isStrategicOpportunityText(subject)) {
        continue;
      }
      if (
        brandRe &&
        !brandRe.test(body) &&
        !brandRe.test(subject) &&
        !brandRe.test(th.subject)
      ) {
        if (!/^inbound/i.test(th.bucket || "")) continue;
      }

      const keyFacts: string[] = [];
      if (/recommandation/i.test(body) && /2027|2026/i.test(body)) {
        keyFacts.push("recommandation stratégique en construction (horizon 2027)");
      } else if (/2027/i.test(body) && /recommandation|perspective|besoin|projet/i.test(body)) {
        keyFacts.push("fenêtre / horizon 2027 mentionné");
      }
      if (
        /visio|rendez[- ]?vous/i.test(body) &&
        /janvier|f[eé]vrier|d[eé]but/i.test(body)
      ) {
        keyFacts.push("visio / RDV accepté ou proposé (début janvier)");
      } else if (/visio|rendez[- ]?vous/i.test(body)) {
        keyFacts.push("visio / RDV mentionné");
      }
      if (
        /pr[eê]t|loan|gift|gifting/i.test(body) &&
        /f[eé]vrier|janvier/i.test(body)
      ) {
        keyFacts.push("prêts / giftings possibles jusqu’à début février");
      } else if (
        /pr[eê]t|loan|gift|gifting/i.test(body) &&
        brandRe?.test(body)
      ) {
        keyFacts.push("mécanique prêt / gifting évoquée");
      }
      // Ignore replies sans fait stratégique dans le corps (sujet « 2027 » seul)
      if (keyFacts.length === 0) continue;

      const line = classifyBrandLine(`${subject}\n${body}\n${th.subject}`);
      const fromShort = String(m.from || "").slice(0, 60);
      const summary = `[vérifié ${m.id || th.threadId} · ${brandLineLabel(line)}] ${fromShort} — ${keyFacts.join(" ; ")} (fil « ${subject.slice(0, 80)} »)`;
      const dedupeKey = m.id || `${th.threadId}:${keyFacts.join("|")}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      out.push({
        summary,
        messageId: m.id || null,
        threadId: th.threadId,
        date: m.date || null,
        evidence: body.replace(/\s+/g, " ").slice(0, 320),
        brandLine: line,
      });
    }
  }
  return out.slice(0, 12);
}

function alreadyCovered(haystack: string[], fact: VerifiedStrategicOpportunity): boolean {
  const blob = haystack.join("\n").toLowerCase();
  if (fact.messageId && blob.includes(fact.messageId.toLowerCase())) return true;
  // Couverture par faits clés (pas seulement le mot « 2027 » isolé dans un angle spéculatif)
  const needles = [
    /recommandation/.test(fact.summary) ? /recommandation.{0,40}(2027|construction)/i : null,
    /visio|rdv/i.test(fact.summary) ? /visio|rendez[- ]?vous|janvier/i : null,
    /pr[eê]t|gift/i.test(fact.summary) ? /pr[eê]t|gift|f[eé]vrier/i : null,
  ].filter(Boolean) as RegExp[];
  if (needles.length === 0) return false;
  return needles.every((re) => re.test(blob));
}

/**
 * Fusionne les faits stratégiques vérifiés dans l’analyse soumise.
 * N’écrase pas les formulations LLM ; réinjecte ce qui a disparu.
 */
export function mergeVerifiedStrategicOpportunities(
  analysis: CommercialIntelAnalysis,
  facts: VerifiedStrategicOpportunity[]
): CommercialIntelAnalysis {
  if (!facts.length) return analysis;

  const inbound = [...(analysis.inboundOpportunities || [])];
  const writing = [...(analysis.writingInstructions || [])];
  const claims: CommercialIntelEvidenceClaim[] = [
    ...(Array.isArray(analysis.evidenceClaims) ? analysis.evidenceClaims : []),
  ];
  const limitations = [...(analysis.limitations || [])];
  const sourceMessageIds = [...(analysis.sourceMessageIds || [])];
  const sourceThreadIds = [...(analysis.sourceThreadIds || [])];

  const missing: VerifiedStrategicOpportunity[] = [];
  for (const f of facts) {
    if (!alreadyCovered(inbound, f)) {
      missing.push(f);
      inbound.push(f.summary);
    }
    if (f.messageId && !sourceMessageIds.includes(f.messageId)) {
      sourceMessageIds.push(f.messageId);
    }
    if (f.threadId && !sourceThreadIds.includes(f.threadId)) {
      sourceThreadIds.push(f.threadId);
    }
    const claimExists = claims.some(
      (c) =>
        (f.messageId && c.sourceThreadIds.includes(f.threadId) && c.claim.includes(f.messageId)) ||
        c.claim === f.summary
    );
    if (!claimExists) {
      claims.push({
        claim: f.summary,
        topic: "other",
        state: "established",
        sourceThreadIds: [f.threadId],
        note: f.messageId
          ? `preuves: message ${f.messageId} — ${f.evidence.slice(0, 160)}`
          : f.evidence.slice(0, 160),
      });
    }
  }

  if (missing.length > 0) {
    writing.push(
      `Conserver et transmettre au rédacteur les opportunités stratégiques vérifiées (ne pas les omettre) : ${missing
        .map((m) => m.summary)
        .join(" | ")}`
    );
    limitations.push(
      `verified_strategic_merged:${missing.length} opportunité(s) réinjectée(s) après submit (non effaçables)`
    );
  }

  return {
    ...analysis,
    inboundOpportunities: dedupeTexts(inbound).slice(0, 16),
    writingInstructions: dedupeTexts(writing).slice(0, 16),
    evidenceClaims: claims.slice(0, 24),
    sourceMessageIds: sourceMessageIds.slice(0, 60),
    sourceThreadIds: sourceThreadIds.slice(0, 40),
    limitations: dedupeTexts(limitations),
  };
}

export function classifyBrandLine(text: string): BrandLine {
  const t = String(text || "");
  if (/\bmini\b|untamed|countryman/i.test(t) && !/motorrad/i.test(t)) {
    return "MINI";
  }
  // Reco / perspectives BMW corporate dans le même mail qu’un prêt Motorrad → BMW
  // (les prêts Motorrad restent dans les keyFacts, la ligne principale = reco marque)
  const bmwCorporateSignal =
    /recommandation.{0,80}\bbmw\b|\bbmw\b.{0,80}recommandation|perspectives?\s+2027|besoins?\s+pour\s+2027/i.test(
      t
    );
  if (bmwCorporateSignal) return "BMW";
  if (/motorrad|\bmoto\b|scooter|ce\s*04|prêt de moto/i.test(t)) {
    return "BMW_MOTORRAD";
  }
  if (/\bbmw\b/i.test(t)) return "BMW";
  return "OTHER";
}

export function brandLineLabel(line: BrandLine): string {
  switch (line) {
    case "BMW_MOTORRAD":
      return "BMW Motorrad";
    case "MINI":
      return "MINI";
    case "BMW":
      return "BMW";
    default:
      return "autre";
  }
}

/**
 * Exclusions Gmail pour filiales / sous-marques partageant le même domaine.
 * BMW @bmw.com ≠ MINI ; BMW Motorrad (souvent via Ykone) ≠ volumes @bmw.com MINI.
 */
export function siblingBrandQueryExclusion(brandName: string): string {
  const n = String(brandName || "").trim();
  if (!n) return "";
  // BMW (hors libellé MINI / Motorrad) → exclure MINI du scope volume @bmw.com
  if (/\bbmw\b/i.test(n) && !/\bmini\b/i.test(n) && !/motorrad/i.test(n)) {
    return "-subject:(MINI OR Mini OR Untamed OR Countryman)";
  }
  if (/\bmini\b/i.test(n)) {
    return "-subject:(Motorrad OR \"BMW Motorrad\")";
  }
  if (/motorrad/i.test(n)) {
    return "-subject:(MINI OR Mini OR Untamed OR Countryman)";
  }
  return "";
}

/** Note de scope à coller aux volumes / limitations. */
export function brandLineScopeNote(brandName: string): string {
  const n = String(brandName || "").trim();
  if (/\bbmw\b/i.test(n) && !/\bmini\b/i.test(n) && !/motorrad/i.test(n)) {
    return "Scope volumes = @bmw.com hors sujets MINI. Distinguer strictement : BMW corporate ≠ BMW Motorrad (souvent Ykone) ≠ MINI.";
  }
  return "";
}
