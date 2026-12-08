import { z } from "zod";
import type { CommercialIntelAnalysis } from "./types";

const contactSchema = z.object({
  name: z.string(),
  email: z.string().nullable(),
  role: z.string().nullable(),
  proximity: z.string().nullable(),
  notes: z.string().nullable(),
});

const coverageSchema = z.object({
  searchesPerformed: z.number(),
  messagesListed: z.number(),
  messagesRead: z.number(),
  threadsRead: z.number(),
  periodStart: z.string().nullable(),
  periodEnd: z.string().nullable(),
  incomplete: z.boolean(),
});

const collabOutcomeSchema = z.object({
  summary: z.string(),
  status: z.enum([
    "PROPOSED",
    "DISCUSSING",
    "CONFIRMED",
    "DELIVERED",
    "COMPLETED",
    "REJECTED",
    "UNKNOWN",
  ]),
  kind: z.enum(["PAID", "GIFTING", "IN_KIND", "UNKNOWN"]),
  date: z.string().nullable(),
  sourceThreadId: z.string().nullable(),
  sourceMessageId: z.string().nullable(),
});

const intermediarySchema = z.object({
  name: z.string(),
  type: z.enum([
    "AGENCY",
    "DISTRIBUTOR",
    "SUBSIDIARY",
    "PARTNER",
    "UNKNOWN",
  ]),
  market: z.string().nullable(),
  role: z.string().nullable(),
  emails: z.array(z.string()),
  notes: z.string().nullable(),
});

const demandItemSchema = z.object({
  summary: z.string(),
  kind: z.enum([
    "INBOUND_NEEDS_REPLY",
    "OUTBOUND_AWAITING_REPLY",
    "ACTIVE_NEGOTIATION",
    "HISTORICAL_UNRESOLVED",
    "COMPLETED_COLLAB",
    "OUTBOUND_FOLLOWUP",
  ]),
  date: z.string().nullable(),
  sourceThreadId: z.string().nullable(),
});

const evidenceClaimSchema = z.object({
  claim: z.string(),
  topic: z.enum(["budget", "gifting", "paid", "optout", "other"]),
  state: z.enum(["established", "not_established", "contradicted"]),
  sourceThreadIds: z.array(z.string()),
  note: z.string().nullable(),
});

export const commercialIntelAnalysisSchema = z.object({
  brandId: z.string(),
  analyzedAt: z.string(),
  scanStatus: z.enum(["ok", "empty", "partial", "failed"]),
  coverage: coverageSchema,
  relationshipStatus: z.string(),
  contacts: z.array(contactSchema),
  preferredContact: contactSchema.nullable(),
  confirmedPaidCollaborations: z.array(z.string()),
  confirmedGiftingCollaborations: z.array(z.string()),
  previousTalentPitches: z.array(z.string()),
  inboundOpportunities: z.array(z.string()),
  historicalBudgetConstraints: z.array(z.string()),
  activeNegotiations: z.array(z.string()),
  unansweredClientRequests: z.array(z.string()),
  optOutSignals: z.array(z.string()),
  commercialPressure: z.string(),
  lastInboundAt: z.string().nullable(),
  lastOutboundAt: z.string().nullable(),
  talentPreviouslyPitched: z.boolean().nullable(),
  recommendedAngle: z.string(),
  writingInstructions: z.array(z.string()),
  decision: z.enum(["PROCEED", "ADAPT", "MANUAL_REVIEW", "BLOCK"]),
  decisionReason: z.string(),
  sourceMessageIds: z.array(z.string()),
  sourceThreadIds: z.array(z.string()),
  limitations: z.array(z.string()),
  /** V5 optionnels — enrichis aussi côté sanitize si absents. */
  collaborationOutcomes: z.array(collabOutcomeSchema).optional().default([]),
  intermediaries: z.array(intermediarySchema).optional().default([]),
  demandItems: z.array(demandItemSchema).optional().default([]),
  evidenceClaims: z.array(evidenceClaimSchema).optional().default([]),
});

/** Paramètres JSON Schema pour le tool submit_analysis (Responses API). */
export const SUBMIT_ANALYSIS_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "brandId",
    "analyzedAt",
    "scanStatus",
    "coverage",
    "relationshipStatus",
    "contacts",
    "preferredContact",
    "confirmedPaidCollaborations",
    "confirmedGiftingCollaborations",
    "previousTalentPitches",
    "inboundOpportunities",
    "historicalBudgetConstraints",
    "activeNegotiations",
    "unansweredClientRequests",
    "optOutSignals",
    "commercialPressure",
    "lastInboundAt",
    "lastOutboundAt",
    "talentPreviouslyPitched",
    "recommendedAngle",
    "writingInstructions",
    "decision",
    "decisionReason",
    "sourceMessageIds",
    "sourceThreadIds",
    "limitations",
  ],
  properties: {
    brandId: { type: "string" },
    analyzedAt: { type: "string" },
    scanStatus: {
      type: "string",
      enum: ["ok", "empty", "partial", "failed"],
    },
    coverage: {
      type: "object",
      additionalProperties: false,
      required: [
        "searchesPerformed",
        "messagesListed",
        "messagesRead",
        "threadsRead",
        "periodStart",
        "periodEnd",
        "incomplete",
      ],
      properties: {
        searchesPerformed: { type: "number" },
        messagesListed: { type: "number" },
        messagesRead: { type: "number" },
        threadsRead: { type: "number" },
        periodStart: { type: ["string", "null"] },
        periodEnd: { type: ["string", "null"] },
        incomplete: { type: "boolean" },
      },
    },
    relationshipStatus: { type: "string" },
    contacts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "email", "role", "proximity", "notes"],
        properties: {
          name: { type: "string" },
          email: { type: ["string", "null"] },
          role: { type: ["string", "null"] },
          proximity: { type: ["string", "null"] },
          notes: { type: ["string", "null"] },
        },
      },
    },
    preferredContact: {
      anyOf: [
        { type: "null" },
        {
          type: "object",
          additionalProperties: false,
          required: ["name", "email", "role", "proximity", "notes"],
          properties: {
            name: { type: "string" },
            email: { type: ["string", "null"] },
            role: { type: ["string", "null"] },
            proximity: { type: ["string", "null"] },
            notes: { type: ["string", "null"] },
          },
        },
      ],
    },
    confirmedPaidCollaborations: { type: "array", items: { type: "string" } },
    confirmedGiftingCollaborations: {
      type: "array",
      items: { type: "string" },
    },
    previousTalentPitches: { type: "array", items: { type: "string" } },
    inboundOpportunities: { type: "array", items: { type: "string" } },
    historicalBudgetConstraints: { type: "array", items: { type: "string" } },
    activeNegotiations: { type: "array", items: { type: "string" } },
    unansweredClientRequests: { type: "array", items: { type: "string" } },
    optOutSignals: { type: "array", items: { type: "string" } },
    commercialPressure: { type: "string" },
    lastInboundAt: { type: ["string", "null"] },
    lastOutboundAt: { type: ["string", "null"] },
    talentPreviouslyPitched: { type: ["boolean", "null"] },
    recommendedAngle: { type: "string" },
    writingInstructions: { type: "array", items: { type: "string" } },
    decision: {
      type: "string",
      enum: ["PROCEED", "ADAPT", "MANUAL_REVIEW", "BLOCK"],
    },
    decisionReason: { type: "string" },
    sourceMessageIds: { type: "array", items: { type: "string" } },
    sourceThreadIds: { type: "array", items: { type: "string" } },
    limitations: { type: "array", items: { type: "string" } },
  },
} as const;

export function parseCommercialIntelAnalysis(
  raw: unknown
): CommercialIntelAnalysis {
  return commercialIntelAnalysisSchema.parse(raw) as CommercialIntelAnalysis;
}

export function emptyFailedAnalysis(
  brandId: string,
  reason: string
): CommercialIntelAnalysis {
  return {
    brandId,
    analyzedAt: new Date().toISOString(),
    scanStatus: "failed",
    coverage: {
      searchesPerformed: 0,
      messagesListed: 0,
      messagesRead: 0,
      threadsRead: 0,
      periodStart: null,
      periodEnd: null,
      incomplete: true,
    },
    relationshipStatus: "Analyse commerciale non disponible",
    contacts: [],
    preferredContact: null,
    confirmedPaidCollaborations: [],
    confirmedGiftingCollaborations: [],
    previousTalentPitches: [],
    inboundOpportunities: [],
    historicalBudgetConstraints: [],
    activeNegotiations: [],
    unansweredClientRequests: [],
    optOutSignals: [],
    commercialPressure: "inconnue",
    lastInboundAt: null,
    lastOutboundAt: null,
    talentPreviouslyPitched: null,
    recommendedAngle: "",
    writingInstructions: [
      "Ne pas inventer d'historique.",
      "Revue manuelle obligatoire avant envoi.",
    ],
    decision: "MANUAL_REVIEW",
    decisionReason: reason,
    sourceMessageIds: [],
    sourceThreadIds: [],
    limitations: [reason],
  };
}
