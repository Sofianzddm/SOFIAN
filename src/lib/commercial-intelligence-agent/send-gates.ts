/**
 * Gates commerciaux déterministes — indépendants de la recommandation LLM.
 * INDIV Leyna uniquement. Ne modifie pas le raisonnement agent.
 *
 * Dissocie la reco commerciale de l’autorisation rédaction / envoi :
 * - ADAPT + pression élevée → canDraft=true, canSend=false (validation humaine)
 * - BLOCK / opt-out / suspend → non contournables même avec approbation
 */

import { pressureIsHigh } from "./sanitize";

export type CommercialSendGates = {
  canDraft: boolean;
  /**
   * Éligibilité commerciale (politique OK pour envisager un envoi).
   * Distinct de canSend : un dossier peut être éligible sans destinataire.
   */
  commerciallyEligible: boolean;
  canSend: boolean;
  requiresHumanApproval: boolean;
  blockingReasons: string[];
  cooldownUntil: string | null;
  hasSendableRecipient: boolean;
  /** Décision commerciale (informative). */
  decision: string;
  pressureHigh: boolean;
};

export type CommercialApprovalRecord = {
  acknowledgedAt: string;
  acknowledgedBy: string;
  acknowledgedByEmail?: string | null;
  acknowledgedByName?: string | null;
  justification: string;
  decisionAtAck?: string | null;
  pressureAtAck?: string | null;
};

const DEFAULT_COOLDOWN_DAYS = 14;

function parseIso(d: string | null | undefined): number {
  if (!d) return NaN;
  const t = Date.parse(d);
  return Number.isFinite(t) ? t : NaN;
}

/**
 * Calcule les autorisations rédaction / envoi à partir du snapshot CI.
 * Opt-out / BLOCK / suspend → aucun contournement.
 */
export function computeCommercialSendGates(args: {
  decision?: string | null;
  commercialPressure?: string | null;
  suspendProspecting?: boolean | null;
  suspendReason?: string | null;
  optOutSignals?: string[] | null;
  lastOutboundAt?: string | null;
  /** Dernier envoi destinataire prioritaire si dispo. */
  recipientLastOutboundAt?: string | null;
  scanStatus?: string | null;
  cooldownDays?: number;
  /** Au moins un email destinataire hors Glow Up. */
  hasSendableRecipient?: boolean | null;
}): CommercialSendGates {
  const decision = String(args.decision || "").toUpperCase();
  const pressure = String(args.commercialPressure || "");
  const pressureHigh = pressureIsHigh(pressure);
  const optOuts = (args.optOutSignals || [])
    .map((x) => String(x || "").trim())
    .filter(Boolean);
  const blockingReasons: string[] = [];
  const hasSendableRecipient = args.hasSendableRecipient === true;

  // Opt-out CRM d’un contact isolé (« CRM opt-out: email ») = ne plus
  // écrire à CE contact — PAS un BLOCK rédactionnel marque entière.
  // absoluteBlock seulement si interdiction marque / légale / explicite.
  const isContactLevelCrmOptOut = (s: string) =>
    /^CRM opt-out:\s*/i.test(String(s || "").trim());
  const isSoftScopeChange = (s: string) =>
    /pas de formulation|sans conclure à un opt-out|changement de p[eé]rim[eè]tre|plus en charge de l['’]?influence|restriction op[eé]rationnelle/i.test(
      String(s || "")
    );
  const isBrandLevelOptOut = (s: string) => {
    const t = String(s || "").trim();
    if (!t || isContactLevelCrmOptOut(t) || isSoftScopeChange(t)) return false;
    return /ne plus (nous |me )?contact|unsubscribe|stop (all )?emails?|opt[- ]?out (global|marque|l[eé]gal)|blocage (marque|prospection)|retrait (de |des )?liste/i.test(
      t
    );
  };

  const brandOptOutHit = optOuts.some(isBrandLevelOptOut);
  const absoluteBlock =
    decision === "BLOCK" ||
    Boolean(args.suspendProspecting) ||
    brandOptOutHit;

  if (decision === "BLOCK") {
    blockingReasons.push("Décision commerciale BLOCK");
  }
  if (args.suspendProspecting) {
    blockingReasons.push(
      String(args.suspendReason || "Prospection suspendue (opt-out / restriction)")
    );
  }
  for (const s of optOuts.slice(0, 3)) {
    if (isContactLevelCrmOptOut(s) || isSoftScopeChange(s)) {
      blockingReasons.push(
        `Contact CRM opt-out / périmètre (rédaction OK si autre destinataire): ${s.slice(0, 120)}`
      );
    } else if (isBrandLevelOptOut(s) || /opt[- ]?out|ne plus contact|unsubscribe|blocage/i.test(s)) {
      blockingReasons.push(`Opt-out / restriction: ${s.slice(0, 120)}`);
    }
  }

  // Cooldown marque (pression élevée) : max(destinataire, global).
  // Ne peut PAS être contourné en changeant d’interlocuteur — lastOutboundAt
  // marque reste bloquant tant que la fenêtre n’est pas écoulée.
  const lastOutTs = Math.max(
    parseIso(args.recipientLastOutboundAt),
    parseIso(args.lastOutboundAt)
  );
  const days = Math.max(1, args.cooldownDays ?? DEFAULT_COOLDOWN_DAYS);
  let cooldownUntil: string | null = null;
  if (pressureHigh && Number.isFinite(lastOutTs)) {
    const until = new Date(lastOutTs + days * 24 * 3600 * 1000);
    if (until.getTime() > Date.now()) {
      cooldownUntil = until.toISOString();
      blockingReasons.push(
        `Cooldown pression élevée jusqu’au ${until.toLocaleDateString("fr-FR")} (${days}j après dernier envoi)`
      );
    }
  } else if (pressureHigh && !Number.isFinite(lastOutTs)) {
    blockingReasons.push(
      "Pression commerciale élevée — validation humaine requise avant envoi"
    );
  }

  if (decision === "MANUAL_REVIEW") {
    blockingReasons.push("Revue humaine commerciale requise (MANUAL_REVIEW)");
  }
  if (pressureHigh && decision === "ADAPT") {
    if (!blockingReasons.some((b) => /pression|cooldown|validation humaine/i.test(b))) {
      blockingReasons.push(
        "ADAPT + pression élevée — rédaction OK, envoi soumis à validation humaine"
      );
    }
  }
  if (!hasSendableRecipient) {
    blockingReasons.push(
      "Aucun destinataire email — éligible commercialement, envoi non autorisé"
    );
  }

  // FAILED = pas d’analyse utilisable → rédaction cold bloquée
  // partial + MANUAL_REVIEW = canDraft OK, envoi soumis à validation humaine
  const scanFailed = args.scanStatus === "failed";
  if (scanFailed) {
    blockingReasons.push(
      "Scan commercial en échec — rédaction cold bloquée tant que l’analyse n’est pas relancée / revue"
    );
  }

  const canDraft = !absoluteBlock && !scanFailed;
  const commerciallyEligible = !absoluteBlock && !scanFailed;
  const requiresHumanApproval =
    !absoluteBlock &&
    !scanFailed &&
    (decision === "MANUAL_REVIEW" ||
      (pressureHigh &&
        (decision === "ADAPT" || decision === "PROCEED" || !decision)) ||
      Boolean(cooldownUntil));

  const canSend =
    commerciallyEligible &&
    hasSendableRecipient &&
    !requiresHumanApproval &&
    decision !== "MANUAL_REVIEW" &&
    !scanFailed;

  return {
    canDraft,
    commerciallyEligible,
    canSend,
    requiresHumanApproval,
    blockingReasons: [...new Set(blockingReasons)],
    cooldownUntil,
    hasSendableRecipient,
    decision: decision || "UNKNOWN",
    pressureHigh,
  };
}

/** Applique une validation humaine explicite → autorise l'envoi si pas de block absolu. */
export function applyCommercialApprovalToGates(
  gates: CommercialSendGates,
  approval: CommercialApprovalRecord | null | undefined
): CommercialSendGates {
  if (!approval?.acknowledgedAt || !approval.acknowledgedBy) return gates;
  if (!String(approval.justification || "").trim()) return gates;
  if (!gates.canDraft) return gates; // opt-out / BLOCK non contournable
  const stillNeedsRecipient = !gates.hasSendableRecipient;
  return {
    ...gates,
    requiresHumanApproval: false,
    canSend: !stillNeedsRecipient,
    blockingReasons: [
      ...gates.blockingReasons.filter(
        (b) =>
          !/validation humaine|cooldown|MANUAL_REVIEW|ADAPT \+|pression élevée|phase de test/i.test(
            b
          )
      ),
      ...(stillNeedsRecipient
        ? [
            "Aucun destinataire email — éligible commercialement, envoi non autorisé",
          ]
        : []),
    ],
  };
}

function normalizeApproval(
  raw: Record<string, unknown>
): CommercialApprovalRecord | null {
  const acknowledgedAt = String(
    raw.acknowledgedAt || raw.at || ""
  ).trim();
  const acknowledgedBy = String(
    raw.acknowledgedBy || raw.userId || ""
  ).trim();
  const justification = String(raw.justification || "").trim();
  if (!acknowledgedAt || !acknowledgedBy || justification.length < 5) return null;
  return {
    acknowledgedAt,
    acknowledgedBy,
    acknowledgedByEmail: raw.acknowledgedByEmail
      ? String(raw.acknowledgedByEmail)
      : raw.userEmail
        ? String(raw.userEmail)
        : null,
    acknowledgedByName: raw.acknowledgedByName
      ? String(raw.acknowledgedByName)
      : raw.userName
        ? String(raw.userName)
        : null,
    justification,
    decisionAtAck: raw.decisionAtAck
      ? String(raw.decisionAtAck)
      : raw.decisionAtApproval
        ? String(raw.decisionAtApproval)
        : null,
    pressureAtAck: raw.pressureAtAck
      ? String(raw.pressureAtAck)
      : raw.pressureAtApproval
        ? String(raw.pressureAtApproval)
        : null,
  };
}

/**
 * Lit l’approbation la plus récente (array audit ou champ unique legacy).
 */
export function readCommercialApprovalFromSnap(
  snap: Record<string, unknown> | null | undefined
): CommercialApprovalRecord | null {
  if (!snap) return null;
  const list = snap.commercialSendApprovals;
  if (Array.isArray(list) && list.length > 0) {
    const sorted = [...list].sort((a, b) => {
      const ta = Date.parse(
        String(
          (a as CommercialApprovalRecord)?.acknowledgedAt ||
            (a as { at?: string })?.at ||
            0
        )
      );
      const tb = Date.parse(
        String(
          (b as CommercialApprovalRecord)?.acknowledgedAt ||
            (b as { at?: string })?.at ||
            0
        )
      );
      return tb - ta;
    });
    const top = sorted[0];
    if (top && typeof top === "object" && !Array.isArray(top)) {
      return normalizeApproval(top as Record<string, unknown>);
    }
  }
  const raw = snap.commercialSendApproval;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return normalizeApproval(raw as Record<string, unknown>);
  }
  return null;
}

/** Construit un enregistrement d’approbation à tracer sur le snapshot mission. */
export function buildCommercialApprovalRecord(args: {
  userId: string;
  userEmail?: string | null;
  userName?: string | null;
  justification: string;
  decision?: string | null;
  pressure?: string | null;
  at?: string;
}): CommercialApprovalRecord {
  return {
    acknowledgedAt: args.at || new Date().toISOString(),
    acknowledgedBy: args.userId,
    acknowledgedByEmail: args.userEmail || null,
    acknowledgedByName: args.userName || null,
    justification: String(args.justification || "").trim().slice(0, 800),
    decisionAtAck: args.decision ? String(args.decision) : null,
    pressureAtAck: args.pressure ? String(args.pressure) : null,
  };
}

/** Merge une nouvelle approbation dans le snapshot mission (historique conservé). */
export function appendCommercialApprovalToSnap(
  snap: Record<string, unknown>,
  approval: CommercialApprovalRecord
): Record<string, unknown> {
  const prev = Array.isArray(snap.commercialSendApprovals)
    ? [...snap.commercialSendApprovals]
    : [];
  prev.push(approval);
  return {
    ...snap,
    commercialSendApproval: approval,
    commercialSendApprovals: prev.slice(-20),
  };
}

/**
 * Extrait les gates depuis un snapshot mission / CI (avec ack éventuel).
 */
export function resolveCommercialSendGatesFromSnapshot(
  snap: Record<string, unknown> | null | undefined
): CommercialSendGates {
  if (!snap) {
    return computeCommercialSendGates({});
  }
  const ci =
    snap.commercialIntelligence &&
    typeof snap.commercialIntelligence === "object" &&
    !Array.isArray(snap.commercialIntelligence)
      ? (snap.commercialIntelligence as Record<string, unknown>)
      : snap;
  const ctx = (ci.context || {}) as Record<string, unknown>;
  const g = (ci.global || {}) as Record<string, unknown>;
  const vol = (ci.volumeMetrics || snap.volumeMetrics || {}) as Record<
    string,
    unknown
  >;
  const recipients = Array.isArray(vol.recipients) ? vol.recipients : [];
  const recipientLast = recipients
    .map((r) =>
      r && typeof r === "object"
        ? String((r as { lastOutboundAt?: string }).lastOutboundAt || "")
        : ""
    )
    .filter(Boolean)
    .sort()
    .at(-1);

  const embedded = ci.sendGates;
  let gates: CommercialSendGates;
  if (embedded && typeof embedded === "object" && !Array.isArray(embedded)) {
    const e = embedded as CommercialSendGates;
    // Strict : destinataire = flag snapshot (mission/CRM), PAS contacts découverts (Ykone…).
    const hasRecipient = e.hasSendableRecipient === true;
    gates = {
      canDraft: Boolean(e.canDraft),
      commerciallyEligible:
        e.commerciallyEligible !== undefined
          ? Boolean(e.commerciallyEligible)
          : Boolean(e.canDraft),
      canSend: Boolean(e.canSend) && hasRecipient,
      requiresHumanApproval: Boolean(e.requiresHumanApproval),
      blockingReasons: Array.isArray(e.blockingReasons)
        ? e.blockingReasons.map(String)
        : [],
      cooldownUntil: e.cooldownUntil ? String(e.cooldownUntil) : null,
      hasSendableRecipient: hasRecipient,
      decision: String(e.decision || ctx.decision || g.decision || ""),
      pressureHigh: Boolean(e.pressureHigh),
    };
    if (!hasRecipient) {
      gates.canSend = false;
      if (!gates.blockingReasons.some((b) => /destinataire/i.test(b))) {
        gates.blockingReasons = [
          ...gates.blockingReasons,
          "Aucun destinataire email — éligible commercialement, envoi non autorisé",
        ];
      }
    }
  } else {
    // Sans sendGates embarqués : seuls les recipients volume (mission) comptent —
    // jamais preferredContact / contacts d’analyse (intermédiaires ≠ destinataire d’envoi).
    const hasRecipient = recipients.some(
      (r) =>
        r &&
        typeof r === "object" &&
        String((r as { email?: string }).email || "").includes("@") &&
        !/@glowupagence\.fr$/i.test(String((r as { email?: string }).email || ""))
    );
    gates = computeCommercialSendGates({
      decision: String(ctx.decision || g.decision || ""),
      commercialPressure: String(
        ctx.commercialPressure || g.commercialPressure || ""
      ),
      suspendProspecting: Boolean(
        ci.suspendProspecting ?? snap.suspendProspecting
      ),
      suspendReason: String(ci.suspendReason || snap.suspendReason || ""),
      optOutSignals: [
        ...((g.optOutSignals as string[]) || []),
        ...((ctx.optOutSignals as string[]) || []),
      ],
      lastOutboundAt: String(
        g.lastOutboundAt || ctx.lastOutboundAt || ci.lastExchangeAt || ""
      ),
      recipientLastOutboundAt: recipientLast || null,
      scanStatus: String(ctx.scanStatus || g.scanStatus || ""),
      hasSendableRecipient: hasRecipient,
    });
  }

  // Phase de test (admin / allowlist) : validation humaine obligatoire avant envoi.
  const accessReason = String(
    snap.commercialIntelligenceAccess || ci.accessReason || ""
  );
  const testPhase =
    accessReason === "admin_test" || accessReason === "mission_allowlist";
  if (testPhase && gates.canDraft && !gates.requiresHumanApproval) {
    gates = {
      ...gates,
      canSend: false,
      requiresHumanApproval: true,
      blockingReasons: [
        ...gates.blockingReasons,
        "Phase de test CI — validation humaine obligatoire avant envoi",
      ],
    };
  } else if (testPhase && gates.canDraft && gates.requiresHumanApproval) {
    if (
      !gates.blockingReasons.some((b) => /phase de test/i.test(b))
    ) {
      gates = {
        ...gates,
        canSend: false,
        blockingReasons: [
          ...gates.blockingReasons,
          "Phase de test CI — validation humaine obligatoire avant envoi",
        ],
      };
    }
  }

  return applyCommercialApprovalToGates(
    gates,
    readCommercialApprovalFromSnap(snap)
  );
}

export function assertCanDraftCommercial(gates: CommercialSendGates): {
  ok: boolean;
  error?: string;
  code?: string;
} {
  if (gates.canDraft) return { ok: true };
  return {
    ok: false,
    code: "INDIV_COMMERCIAL_DRAFT_BLOCKED",
    error:
      gates.blockingReasons[0] ||
      "Rédaction bloquée par la politique commerciale (opt-out / BLOCK).",
  };
}

export function assertCanSendCommercial(gates: CommercialSendGates): {
  ok: boolean;
  error?: string;
  code?: string;
  requiresHumanApproval?: boolean;
  blockingReasons?: string[];
  cooldownUntil?: string | null;
} {
  if (gates.canSend) return { ok: true };
  return {
    ok: false,
    code: gates.requiresHumanApproval
      ? "INDIV_COMMERCIAL_APPROVAL_REQUIRED"
      : "INDIV_COMMERCIAL_SEND_BLOCKED",
    error: gates.requiresHumanApproval
      ? "Validation humaine commerciale requise avant « Prêt à envoyer » / planification."
      : gates.blockingReasons[0] ||
        "Envoi bloqué par la politique commerciale.",
    requiresHumanApproval: gates.requiresHumanApproval,
    blockingReasons: gates.blockingReasons,
    cooldownUntil: gates.cooldownUntil,
  };
}

/** True si le snapshot mission est un pipeline INDIV Leyna (gates applicables). */
export function isIndivCommercialMissionSnap(
  snap: Record<string, unknown> | null | undefined
): boolean {
  if (!snap) return false;
  return (
    snap.indivPipeline === true ||
    String(snap.promptVersion || "").startsWith("indiv-sales") ||
    Boolean(snap.senderVoice) ||
    Boolean(snap.commercialIntelligence)
  );
}
