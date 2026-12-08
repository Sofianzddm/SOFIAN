"use client";

/**
 * Shell UX premium pour CastingComposer en mode projet / INDIV (missionBrief).
 * Présentation uniquement — callbacks métier inchangés.
 */

import { useMemo, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Eye,
  Loader2,
  Mail,
  Pencil,
  Sparkles,
} from "lucide-react";
import type { Editor } from "@tiptap/react";
import {
  CommercialIntelPanel,
  type CommercialIntelLiveProgress,
  type CommercialIntelSnap,
} from "@/components/outreach/CommercialIntelPanel";

type BrandResearch = {
  recentCampaigns: string;
  newProducts: string;
  availabilityFrEu?: string;
  brandPositioning: string;
  influenceStrategy: string;
};

type Talent = {
  id: string;
  prenom?: string;
  nom?: string;
  niches?: string[];
  instagram?: string | null;
};

type TalentResearchItem = {
  talentId?: string;
  name: string;
  whoTheyAre: string;
  whatTheyDo?: string;
  profileAnalysis?: string;
  contentThemes: string;
  whyRelevant: string;
  proofPoints: string;
  sourcesUsed?: string;
};

const LICORICE = "#1A1110";
const OLD_ROSE = "#C08B8B";
const TEA_GREEN = "#C8F285";
const CREAM = "#FBF7F2";
const LINE = "color-mix(in srgb, #C08B8B 28%, transparent)";

type Step = "research" | "intelligence" | "compose";

type LeynaExchange = {
  hasExchange: boolean;
  tone?: "tu" | "vous" | null;
  bannerLabel?: string | null;
  alerts?: string[];
  contacts?: Array<{
    email: string;
    subject?: string | null;
    tone?: "tu" | "vous" | null;
    notes?: string;
    alerts?: string[];
    lastExchangeAt?: string | null;
    clientSnippet?: string | null;
    status?: "exchange" | "sent_no_reply";
    messageCount?: number;
  }>;
} | null;

function SoftCard({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`rounded-2xl border bg-white ${className}`}
      style={{ borderColor: LINE }}
    >
      {children}
    </div>
  );
}

function Fact({ label, value }: { label: string; value?: string | null }) {
  const v = String(value || "").trim();
  if (!v) return null;
  return (
    <div>
      <p
        className="m-0 text-[10px] font-semibold uppercase tracking-[0.08em] opacity-50"
        style={{ color: LICORICE }}
      >
        {label}
      </p>
      <p className="m-0 mt-1 text-[13px] leading-snug" style={{ color: LICORICE }}>
        {v.length > 200 ? `${v.slice(0, 197)}…` : v}
      </p>
    </div>
  );
}

export function ProjectPremiumComposerBody(props: {
  brandName: string;
  brandResearch: BrandResearch | null;
  availabilityFocus?: "FR" | "BE";
  onBrandResearch: () => void;
  isResearching: boolean;
  onTalentResearch?: () => void;
  isResearchingTalent?: boolean;
  talentResearch?: TalentResearchItem[] | null;
  enableLeynaExchange?: boolean;
  onLeynaExchangeResearch?: () => void;
  isResearchingLeynaExchange?: boolean;
  leynaExchange?: LeynaExchange;
  leynaExchangeChecked?: boolean;
  /** Nouvel agent CI — jamais confondu avec legacy Leyna. */
  commercialIntel?: CommercialIntelSnap | null;
  commercialIntelLive?: CommercialIntelLiveProgress | null;
  commercialIntelAvailable?: boolean;
  commercialIntelSourceLabel?: string | null;
  talentsSelected: Talent[];
  isGenerating: boolean;
  onGenerate: () => void;
  researchReady: boolean;
  researchBlockedReason: string | null;
  subject: string;
  composeSlot: ReactNode;
  previewSlot?: ReactNode;
  previewMode: "edit" | "preview";
  onPreviewModeChange: (m: "edit" | "preview") => void;
  editor: Editor | null;
  fillHeight?: boolean;
  hasRecipients: boolean;
  /** Destinataires fiche / mission à afficher dans Rédaction. */
  recipients?: Array<{ name?: string; email: string; role?: string | null }>;
}) {
  const [step, setStep] = useState<Step>(() =>
    props.subject.trim() || (props.editor?.getText() || "").trim()
      ? "compose"
      : "intelligence"
  );
  const [brandFull, setBrandFull] = useState(false);
  const [talentFull, setTalentFull] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  const alerts = props.leynaExchange?.alerts || [];
  const contacts = props.leynaExchange?.contacts || [];
  const readyLabel = useMemo(() => {
    if (!props.hasRecipients) return "Destinataire manquant";
    if (alerts.length > 0) return "Alertes commerciales — revue";
    if (props.subject.trim() && (props.editor?.getText() || "").trim())
      return "Brouillon prêt";
    return "Prêt à rédiger";
  }, [props.hasRecipients, alerts.length, props.subject, props.editor, props]);

  const steps: Array<{ id: Step; label: string }> = [
    { id: "research", label: "Research" },
    { id: "intelligence", label: "Commercial Intelligence" },
    { id: "compose", label: "Rédaction" },
  ];

  return (
    <div
      className={`flex flex-col gap-3 ${props.fillHeight ? "h-full min-h-0" : ""}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div
          className="flex flex-1 flex-wrap gap-1 rounded-2xl border p-1"
          style={{ borderColor: LINE, background: "white" }}
        >
          {steps.map((s) => {
            const active = step === s.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setStep(s.id)}
                className="flex-1 rounded-xl px-3 py-2 text-[12px] font-semibold transition"
                style={{
                  background: active ? LICORICE : "transparent",
                  color: active ? "#fff" : LICORICE,
                }}
              >
                {s.label}
              </button>
            );
          })}
        </div>
        <span
          className="rounded-full px-2.5 py-1 text-[11px] font-semibold"
          style={{
            background:
              readyLabel === "Brouillon prêt"
                ? TEA_GREEN
                : readyLabel.includes("manquant") || readyLabel.includes("revue")
                  ? "#FEE2E2"
                  : CREAM,
            color: LICORICE,
          }}
        >
          {readyLabel}
        </span>
      </div>

      {step === "research" ? (
        <div className="space-y-3 shrink-0">
          <SoftCard className="p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3
                className="m-0 text-[15px] font-semibold"
                style={{ fontFamily: "Spectral, Georgia, serif" }}
              >
                Brand Research · {props.brandName}
              </h3>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={props.onBrandResearch}
                  disabled={props.isResearching}
                  className="inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[12px] font-semibold disabled:opacity-50"
                  style={{ borderColor: LINE, color: LICORICE }}
                >
                  {props.isResearching ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  {props.brandResearch ? "Relancer" : "Analyser"}
                </button>
                {props.brandResearch ? (
                  <button
                    type="button"
                    onClick={() => setBrandFull((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold"
                    style={{ color: OLD_ROSE }}
                  >
                    {brandFull ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                    {brandFull ? "Réduire" : "Analyse complète"}
                  </button>
                ) : null}
              </div>
            </div>
            {props.brandResearch ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <Fact label="Nouveautés" value={props.brandResearch.newProducts} />
                <Fact
                  label={
                    props.availabilityFocus === "BE" ? "Dispo BE / EU" : "Dispo FR / EU"
                  }
                  value={props.brandResearch.availabilityFrEu}
                />
                <Fact
                  label="Positionnement"
                  value={props.brandResearch.brandPositioning}
                />
                <Fact
                  label="Influence"
                  value={props.brandResearch.influenceStrategy}
                />
                {brandFull ? (
                  <div className="sm:col-span-2">
                    <Fact
                      label="Campagnes récentes"
                      value={props.brandResearch.recentCampaigns}
                    />
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="m-0 text-[13px] opacity-55">
                Analyse marque non encore lancée.
              </p>
            )}
          </SoftCard>

          <SoftCard className="p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3
                className="m-0 text-[15px] font-semibold"
                style={{ fontFamily: "Spectral, Georgia, serif" }}
              >
                Talent Research
              </h3>
              <div className="flex flex-wrap gap-1.5">
                {props.onTalentResearch ? (
                  <button
                    type="button"
                    onClick={props.onTalentResearch}
                    disabled={
                      props.isResearchingTalent ||
                      !props.brandResearch ||
                      props.talentsSelected.length === 0
                    }
                    className="inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[12px] font-semibold disabled:opacity-50"
                    style={{ borderColor: LINE, color: LICORICE }}
                  >
                    {props.isResearchingTalent ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    {props.talentResearch?.length ? "Relancer" : "Analyser"}
                  </button>
                ) : null}
                {props.talentResearch?.length ? (
                  <button
                    type="button"
                    onClick={() => setTalentFull((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold"
                    style={{ color: OLD_ROSE }}
                  >
                    {talentFull ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                    {talentFull ? "Réduire" : "Détails"}
                  </button>
                ) : null}
              </div>
            </div>
            {!props.talentResearch?.length ? (
              <p className="m-0 text-[13px] opacity-55">
                Fit / recherche talent en attente.
              </p>
            ) : (
              <div className="space-y-2">
                {props.talentResearch.map((t, i) => (
                  <div
                    key={t.talentId || `${t.name}-${i}`}
                    className="rounded-xl px-3 py-2.5"
                    style={{ background: CREAM }}
                  >
                    <p className="m-0 text-[13px] font-semibold">{t.name}</p>
                    {t.whyRelevant ? (
                      <p className="m-0 mt-1 text-[12px] leading-snug opacity-75">
                        {talentFull
                          ? t.whyRelevant
                          : t.whyRelevant.length > 160
                            ? `${t.whyRelevant.slice(0, 157)}…`
                            : t.whyRelevant}
                      </p>
                    ) : null}
                    {talentFull ? (
                      <div className="mt-2 grid gap-2 sm:grid-cols-2">
                        <Fact label="Qui" value={t.whoTheyAre} />
                        <Fact label="Thèmes" value={t.contentThemes} />
                        <Fact label="Preuves" value={t.proofPoints} />
                        <Fact label="Profil" value={t.profileAnalysis} />
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </SoftCard>
        </div>
      ) : null}

      {step === "intelligence" ? (
        <div className="space-y-3 shrink-0">
          {props.commercialIntelAvailable === false ? (
            <SoftCard className="p-4">
              <p
                className="m-0 text-[10px] font-semibold uppercase tracking-[0.12em]"
                style={{ color: OLD_ROSE }}
              >
                Commercial Intelligence Agent
              </p>
              <p className="mb-0 mt-2 text-[13px] leading-snug opacity-80">
                Agent indisponible (feature flag off / hors test admin). Aucun
                fallback silencieux vers l’ancien moteur sur le pipeline INDIV —
                lance l’analyse uniquement si l’agent est activé (ADMIN test ou
                flag).
              </p>
            </SoftCard>
          ) : null}

          {props.commercialIntel ||
          props.commercialIntelLive ||
          props.isResearchingLeynaExchange ? (
            <SoftCard className="p-3">
              {props.commercialIntelSourceLabel ? (
                <p className="mb-2 mt-0 text-[11px] font-semibold opacity-55">
                  Source · {props.commercialIntelSourceLabel}
                </p>
              ) : null}
              <CommercialIntelPanel
                accent={OLD_ROSE}
                variant="compact"
                intel={props.commercialIntel || null}
                liveProgress={props.commercialIntelLive}
                loading={Boolean(props.isResearchingLeynaExchange)}
                onRefresh={props.onLeynaExchangeResearch}
                onGenerateMail={() => {
                  setStep("compose");
                  props.onGenerate();
                }}
                generateDisabled={
                  props.isGenerating ||
                  Boolean(props.commercialIntel?.suspendProspecting)
                }
                generateBlockedReason={
                  props.commercialIntel?.suspendReason || null
                }
                refreshDisabled={props.isResearchingLeynaExchange}
              />
            </SoftCard>
          ) : (
            <SoftCard className="overflow-hidden">
              <div
                className="border-b px-4 py-3"
                style={{
                  borderColor: LINE,
                  background: `linear-gradient(135deg, ${CREAM}, white)`,
                }}
              >
                <p
                  className="m-0 text-[10px] font-semibold uppercase tracking-[0.12em]"
                  style={{ color: OLD_ROSE }}
                >
                  Commercial Intelligence — Glow Up
                </p>
                <p
                  className="m-0 mt-1 text-[15px] font-semibold leading-snug"
                  style={{ fontFamily: "Spectral, Georgia, serif" }}
                >
                  {props.commercialIntelAvailable === false
                    ? "Agent désactivé — tu peux consulter le legacy Leyna ci-dessous."
                    : "Lance l’analyse pour obtenir la recommandation commerciale (sans générer de mail)."}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {props.enableLeynaExchange && props.onLeynaExchangeResearch ? (
                    <button
                      type="button"
                      onClick={props.onLeynaExchangeResearch}
                      disabled={props.isResearchingLeynaExchange}
                      className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-[12px] font-semibold disabled:opacity-50"
                      style={{ background: TEA_GREEN, color: LICORICE }}
                    >
                      {props.isResearchingLeynaExchange ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      {props.commercialIntelAvailable === false
                        ? "Scan legacy Leyna"
                        : "Lancer l’analyse commerciale"}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => setStep("compose")}
                    className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-[12px] font-semibold"
                    style={{ borderColor: LINE, color: LICORICE }}
                  >
                    <Mail className="h-3.5 w-3.5" />
                    Passer à la rédaction
                  </button>
                </div>
              </div>

              {/* Legacy Leyna — uniquement si agent off, clairement étiqueté */}
              {props.commercialIntelAvailable === false &&
              props.leynaExchangeChecked ? (
                <div className="space-y-2 border-t p-3" style={{ borderColor: LINE }}>
                  <p className="m-0 text-[11px] font-semibold uppercase tracking-wide text-amber-800">
                    Legacy · getLeynaExchangeContext (pas l’agent CI)
                  </p>
                  <p className="m-0 text-[12px] opacity-75">
                    {props.leynaExchange?.bannerLabel ||
                      (props.leynaExchange?.hasExchange
                        ? "Échanges trouvés"
                        : "Aucun échange")}
                  </p>
                  {alerts.length > 0 ? (
                    <div
                      className="space-y-1 rounded-xl px-3 py-2"
                      style={{ background: "#FEF2F2" }}
                    >
                      {alerts.map((a) => (
                        <p
                          key={a}
                          className="m-0 flex items-start gap-2 text-[12px] font-semibold text-rose-800"
                        >
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          {a}
                        </p>
                      ))}
                    </div>
                  ) : null}
                  {contacts.length > 0 ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setHistoryOpen((v) => !v)}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold"
                        style={{ color: OLD_ROSE }}
                      >
                        {historyOpen ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                        {historyOpen
                          ? "Masquer le détail legacy"
                          : "Détail legacy Leyna"}
                      </button>
                      {historyOpen
                        ? contacts.slice(0, 8).map((c, idx) => (
                            <div
                              key={`${c.email}-${idx}`}
                              className="rounded-xl px-3 py-2"
                              style={{ background: CREAM }}
                            >
                              <p className="m-0 text-[12px] font-semibold">
                                {c.email}
                              </p>
                              <p className="m-0 mt-0.5 text-[11px] opacity-70">
                                {c.subject || "—"}
                              </p>
                            </div>
                          ))
                        : null}
                    </>
                  ) : null}
                </div>
              ) : null}
            </SoftCard>
          )}
        </div>
      ) : null}

      {step === "compose" ? (
        <div
          className={`flex min-h-0 flex-col gap-3 ${props.fillHeight ? "flex-1" : ""}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
            <h3
              className="m-0 text-[15px] font-semibold"
              style={{ fontFamily: "Spectral, Georgia, serif" }}
            >
              Composition
            </h3>
            <div
              className="inline-flex rounded-xl border p-0.5"
              style={{ borderColor: LINE, background: "white" }}
            >
              <button
                type="button"
                onClick={() => props.onPreviewModeChange("edit")}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold"
                style={{
                  background:
                    props.previewMode === "edit" ? TEA_GREEN : "transparent",
                  color: LICORICE,
                }}
              >
                <Pencil className="h-3 w-3" />
                Éditer
              </button>
              <button
                type="button"
                onClick={() => props.onPreviewModeChange("preview")}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold"
                style={{
                  background:
                    props.previewMode === "preview" ? TEA_GREEN : "transparent",
                  color: LICORICE,
                }}
              >
                <Eye className="h-3 w-3" />
                Aperçu
              </button>
            </div>
          </div>

          <SoftCard className="p-3 shrink-0">
            <p
              className="m-0 text-[11px] font-semibold uppercase tracking-wide"
              style={{ color: OLD_ROSE }}
            >
              Destinataires · fiche
            </p>
            {(props.recipients || []).filter((r) =>
              String(r.email || "").includes("@")
            ).length === 0 ? (
              <p
                className="mb-0 mt-2 rounded-xl px-3 py-2 text-[12px] font-semibold text-rose-800"
                style={{ background: "#FEF2F2" }}
              >
                Aucun destinataire avec email sur la fiche — impossible de
                marquer « Prêt à envoyer ».
              </p>
            ) : (
              <ul className="mb-0 mt-2 list-none space-y-1.5 p-0">
                {(props.recipients || [])
                  .filter((r) => String(r.email || "").includes("@"))
                  .map((r) => (
                    <li
                      key={r.email}
                      className="rounded-xl px-3 py-2 text-[12px]"
                      style={{ background: CREAM, color: LICORICE }}
                    >
                      <span className="font-semibold">
                        {r.name?.trim() || "Contact"}
                      </span>
                      {r.role ? (
                        <span className="opacity-60"> · {r.role}</span>
                      ) : null}
                      <span className="mt-0.5 block opacity-75">{r.email}</span>
                    </li>
                  ))}
              </ul>
            )}
          </SoftCard>

          <div className="flex flex-wrap gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                props.onGenerate();
              }}
              disabled={
                props.isGenerating ||
                !props.researchReady ||
                props.talentsSelected.length === 0
              }
              className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-[12px] font-semibold text-white disabled:opacity-50"
              style={{ background: OLD_ROSE }}
              title={props.researchBlockedReason || undefined}
            >
              {props.isGenerating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              {props.subject.trim() ? "Régénérer" : "Générer le mail"}
            </button>
            {!props.researchReady && props.researchBlockedReason ? (
              <span className="self-center text-[11px] opacity-60">
                {props.researchBlockedReason.replace("historique Leyna", "relation commerciale")}
              </span>
            ) : null}
          </div>

          <div className={props.fillHeight ? "min-h-0 flex-1" : undefined}>
            {props.previewMode === "preview" && props.previewSlot
              ? props.previewSlot
              : props.composeSlot}
          </div>
        </div>
      ) : null}
    </div>
  );
}
