"use client";

/**
 * Workspace premium INDIV — Rédaction.
 * Clients à sélectionner · mail distinct par contact · envoi séparé Leyna/Joey.
 * (Plus d’onglets Research / Commercial Intelligence.)
 */

import { useEffect, useMemo, useState } from "react";
import {
  Check,
  Loader2,
  Mail,
  Pencil,
  Plus,
  Search,
  Trash2,
  User,
  Database,
} from "lucide-react";
import RichEmailEditor from "@/components/email/RichEmailEditor";
import { agencyNameFromEmailDomain } from "@/lib/agency-domains";
import {
  SendSchedulePicker,
  type SendScheduleMode,
} from "@/components/outreach/SendSchedulePicker";

export type IndivCrmHit = {
  firstname: string;
  lastname: string;
  email: string;
  role?: string;
  /** Fiche CRM : FR, BENELUX, ou BOTH (présent sur les 2). */
  market?: "FR" | "BENELUX" | "BOTH";
};

function marketFlag(market?: string | null): string {
  const m = String(market || "").toUpperCase();
  if (m === "BOTH") return "🇫🇷🇧🇪";
  if (m === "BENELUX" || m === "BE") return "🇧🇪";
  if (m === "FR") return "🇫🇷";
  return "";
}

function marketLabel(market?: string | null): string {
  const m = String(market || "").toUpperCase();
  if (m === "BOTH") return "FR+BE";
  if (m === "BENELUX" || m === "BE") return "Benelux";
  if (m === "FR") return "France";
  return "";
}

const LICORICE = "#1A1110";
const OLD_ROSE = "#C08B8B";
const TEA_GREEN = "#C8F285";
const CREAM = "#FBF7F2";
const LINE = "color-mix(in srgb, #C08B8B 28%, transparent)";

export type IndivWizardStep = "research" | "intelligence" | "compose";

function SoftCard({
  children,
  className = "",
}: {
  children: React.ReactNode;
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

export function IndivWizardWorkspace(props: {
  brandName: string;
  pitchName: string;
  talentName: string;
  ownerName?: string | null;
  brandIndex: number;
  brandTotal: number;
  /** Conservé pour compat wizard — forcé sur compose. */
  step?: IndivWizardStep;
  onStepChange?: (s: IndivWizardStep) => void;
  /** @deprecated analyses retirées */
  brandBrief?: unknown;
  onAnalyzeBrand?: () => void;
  analyzingBrand?: boolean;
  talentCards?: Array<{
    id: string;
    name: string;
    angle?: string | null;
    whyFit?: string | null;
    summary?: string | null;
  }>;
  onAnalyzeTalent?: () => void;
  analyzingTalent?: boolean;
  intel?: unknown;
  liveProgress?: unknown;
  intelLoading?: boolean;
  onRefreshIntel?: () => void;
  onGenerateMail?: () => void;
  draft: { subject: string; bodyHtml: string } | null;
  recipients: Array<{
    name: string;
    email: string;
    market?: "FR" | "BENELUX" | "BOTH" | null;
  }>;
  /** Emails cochés pour rédaction / envoi. */
  selectedEmails?: string[];
  onToggleRecipient?: (email: string) => void;
  senderLabel?: string | null;
  draftContext: string;
  onDraftContextChange: (v: string) => void;
  editing: boolean;
  editSubject: string;
  editBodyHtml: string;
  onEditSubject: (v: string) => void;
  onEditBodyHtml: (v: string) => void;
  onToggleEdit: () => void;
  onSaveEdit: () => void;
  savingEdit?: boolean;
  /**
   * Retire le contact actif : décoche + supprime son brouillon enregistré
   * (après « Enregistrer pour X », si on ne veut plus).
   */
  onRemoveRecipient?: (email: string) => void;
  removingRecipient?: boolean;
  /** Envoi du mail actif (1 destinataire). */
  onSend?: () => void;
  /** Envoi ciblé d’un destinataire (prioritaire si fourni). */
  onSendRecipient?: (email: string) => void;
  sendScheduleMode?: SendScheduleMode;
  sendScheduledAt?: string;
  onSendScheduleModeChange?: (mode: SendScheduleMode) => void;
  onSendScheduledAtChange?: (value: string) => void;
  sending?: boolean;
  sent?: boolean;
  generating?: boolean;
  pitchOptions?: string[];
  onPitchChange?: (name: string) => void;
  joeyCold?: boolean;
  writingMeta?: unknown;
  writingCompare?: unknown;
  onCompareWriting?: () => void;
  compareWritingBusy?: boolean;
  onSaveWritingFeedback?: (payload: {
    initialDraft: string;
    correctedDraft: string;
    note: string;
    correctionComment: string;
  }) => Promise<void> | void;
  recipientDrafts?: Array<{
    email: string;
    name?: string | null;
    subject: string;
    bodyHtml: string;
    decision?: string;
    needsManualReview?: boolean;
    canSendCandidate?: boolean;
    commercialOpportunityChosen?: string;
    commercialOpportunityReason?: string;
    commercialOpportunityFacts?: string[];
    qc?: { passed?: boolean; blocking?: string[]; warnings?: string[] };
  }> | null;
  activeRecipientEmail?: string | null;
  onActiveRecipientChange?: (email: string) => void;
  onRegenerateRecipient?: (email: string) => void;
  regeneratingRecipientEmail?: string | null;
  /** Ajoute un contact (CRM hit ou saisie manuelle) sur la marque courante. */
  onAddContact?: (contact: {
    firstname: string;
    lastname: string;
    email: string;
    role?: string;
    market?: "FR" | "BENELUX";
    kind?: "client" | "agency";
    partnerId?: string | null;
    partnerName?: string | null;
  }) => Promise<void> | void;
  /** Envoie la marque en file enrichissement CRM — rédiger après. */
  onRequestEnrichissement?: () => Promise<void> | void;
  enrichissementBusy?: boolean;
  /** Recherche CRM fiche marque (par défaut : fetch /api/marques/contacts). */
  onSearchCrm?: () => Promise<IndivCrmHit[]>;
  includeBeneluxCrm?: boolean;
  /** Talent belge : panneau CRM / prompt → clients BE only dès qu’ils sont dispo. */
  talentBelgian?: boolean;
  /** Compteurs 30s après « Envoyer à ce contact ». */
  pendingSends?: Array<{
    email: string;
    label?: string;
    scheduledAt: number;
  }>;
  nowTick?: number;
  onCancelPendingSend?: () => void;
  /**
   * Option PJ (ex. doc projet outreach ouvert via « Rédiger temporaire »).
   * Si `presentationPdfUrl` est fourni, affiche une case à cocher.
   */
  presentationPdfUrl?: string | null;
  presentationFileName?: string | null;
  attachPresentationPdf?: boolean;
  onAttachPresentationPdfChange?: (next: boolean) => void;
}) {
  const [previewOpen, setPreviewOpen] = useState(true);
  const [crmOpen, setCrmOpen] = useState(false);
  const [crmSearching, setCrmSearching] = useState(false);
  const [crmHits, setCrmHits] = useState<IndivCrmHit[]>([]);
  const [crmSearched, setCrmSearched] = useState(false);
  /** Requête marque envoyée à l’API CRM. */
  const [crmQuery, setCrmQuery] = useState(
    () => (props.brandName || props.pitchName || "").trim()
  );
  /** Filtre local sur les résultats (nom / email / rôle). */
  const [crmFilter, setCrmFilter] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [addBusy, setAddBusy] = useState(false);
  const [addDraft, setAddDraft] = useState({
    firstname: "",
    lastname: "",
    email: "",
    role: "",
    market: "FR" as "FR" | "BENELUX",
    kind: "client" as "client" | "agency",
    partnerId: null as string | null,
    partnerName: "",
  });
  const [agencyOptions, setAgencyOptions] = useState<
    Array<{ id: string; name: string }>
  >([]);

  useEffect(() => {
    const next = (props.brandName || props.pitchName || "").trim();
    if (next) setCrmQuery(next);
  }, [props.brandName, props.pitchName]);

  useEffect(() => {
    if (props.includeBeneluxCrm) {
      setAddDraft((d) =>
        d.market === "FR" && !d.firstname && !d.email
          ? { ...d, market: "BENELUX" }
          : d
      );
    }
  }, [props.includeBeneluxCrm]);

  useEffect(() => {
    if (!addOpen) return;
    let cancelled = false;
    fetch("/api/partners/options", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : { partners: [] }))
      .then((d) => {
        if (cancelled) return;
        const list = Array.isArray(d.partners) ? d.partners : [];
        setAgencyOptions(
          list
            .map((p: { id?: string; name?: string }) => ({
              id: String(p.id || ""),
              name: String(p.name || "").trim(),
            }))
            .filter((p: { id: string; name: string }) => p.id && p.name)
        );
      })
      .catch(() => {
        if (!cancelled) setAgencyOptions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [addOpen]);

  async function runCrmSearch(overrideQuery?: string) {
    const brand = (
      (overrideQuery ?? crmQuery) ||
      props.brandName ||
      props.pitchName ||
      ""
    ).trim();
    setCrmOpen(true);
    setCrmSearching(true);
    setCrmSearched(false);
    setCrmFilter("");
    try {
      let hits: IndivCrmHit[] = [];
      if (props.onSearchCrm) {
        hits = await props.onSearchCrm();
      } else if (brand.length < 2) {
        hits = [];
      } else {
        // Toujours FR+BE (comme Projet outreach).
        const res = await fetch(
          `/api/marques/contacts?brand=${encodeURIComponent(
            brand
          )}&includeBenelux=1&includeExcluded=1`,
          { credentials: "include" }
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(
            typeof data.error === "string"
              ? data.error
              : "Recherche CRM impossible."
          );
        }
        hits = (Array.isArray(data.contacts) ? data.contacts : []).map(
          (c: Record<string, unknown>) => {
            const marketRaw = String(c.market || "").toUpperCase();
            const market =
              marketRaw === "BOTH" || marketRaw === "BENELUX"
                ? (marketRaw as "BOTH" | "BENELUX")
                : ("FR" as const);
            return {
              firstname: String(c.firstname || "").trim(),
              lastname: String(c.lastname || "").trim(),
              email: String(c.email || "").trim(),
              role: String(c.role || "").trim(),
              market,
            };
          }
        );
        if (props.talentBelgian) {
          const { selectContactsForTalentMarket } = await import(
            "@/lib/crm-contact-market"
          );
          hits = selectContactsForTalentMarket(hits, { talentBelgian: true });
        }
      }
      const already = new Set(
        (props.recipients || [])
          .map((r) => r.email.toLowerCase())
          .filter((e) => e.includes("@"))
      );
      setCrmHits(
        hits.filter((h) => {
          if (!h.email.includes("@")) return true;
          return !already.has(h.email.toLowerCase());
        })
      );
      setCrmSearched(true);
    } catch {
      setCrmHits([]);
      setCrmSearched(true);
    } finally {
      setCrmSearching(false);
    }
  }

  const displayedCrmHits = useMemo(() => {
    const q = crmFilter.trim().toLowerCase();
    if (!q) return crmHits;
    return crmHits.filter((h) => {
      const hay = [
        h.firstname,
        h.lastname,
        h.email,
        h.role || "",
        marketLabel(h.market),
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [crmHits, crmFilter]);

  async function addContact(
    contact: IndivCrmHit & {
      kind?: "client" | "agency";
      partnerId?: string | null;
      partnerName?: string | null;
    }
  ) {
    if (!props.onAddContact) return;
    const email = contact.email.trim().toLowerCase();
    const firstname =
      contact.firstname.trim() || email.split("@")[0] || "Contact";
    if (!email.includes("@")) return;
    // Comme /enrichissement : domaine connu (@monks.com…) → côté agence.
    const domainAgency = agencyNameFromEmailDomain(email);
    const kind =
      contact.kind === "agency" || domainAgency ? "agency" : "client";
    const partnerName =
      String(contact.partnerName || "").trim() || domainAgency || "";
    const partnerId =
      contact.partnerId ||
      agencyOptions.find(
        (o) => o.name.toLowerCase() === partnerName.toLowerCase()
      )?.id ||
      null;
    if (kind === "agency" && !partnerId && !partnerName) {
      window.alert(
        "Choisis une agence existante ou saisis un nom pour en créer une."
      );
      return;
    }
    setAddBusy(true);
    try {
      await props.onAddContact({
        firstname,
        lastname: contact.lastname.trim(),
        email,
        ...(contact.role?.trim() ? { role: contact.role.trim() } : {}),
        market:
          contact.market === "BENELUX" || contact.market === "BOTH"
            ? "BENELUX"
            : "FR",
        kind,
        partnerId,
        partnerName: partnerName || null,
      });
      setCrmHits((prev) =>
        prev.filter((h) => h.email.toLowerCase() !== email)
      );
      setAddDraft({
        firstname: "",
        lastname: "",
        email: "",
        role: "",
        market: props.includeBeneluxCrm ? "BENELUX" : "FR",
        kind: "client",
        partnerId: null,
        partnerName: "",
      });
      setAddOpen(false);
      // Ne pas toggle : le parent / appendContact coche déjà le nouvel email.
      props.onActiveRecipientChange?.(email);
    } catch (e) {
      window.alert(
        e instanceof Error ? e.message : "Ajout du contact impossible."
      );
    } finally {
      setAddBusy(false);
    }
  }

  const allRecipients = useMemo(
    () =>
      (props.recipients || []).filter((r) =>
        String(r.email || "").includes("@")
      ),
    [props.recipients]
  );

  // selectedEmails fourni par le parent = source de vérité (y compris [] vide).
  // Ne jamais réinterpréter [] comme « tous cochés ».
  const selectedSet = useMemo(() => {
    if (Array.isArray(props.selectedEmails)) {
      return new Set(
        props.selectedEmails.map((e) => e.toLowerCase()).filter(Boolean)
      );
    }
    return new Set<string>();
  }, [props.selectedEmails]);

  const selectedRecipients = allRecipients.filter((r) =>
    selectedSet.has(r.email.toLowerCase())
  );

  const draftsByEmail = useMemo(() => {
    const map = new Map<
      string,
      NonNullable<typeof props.recipientDrafts>[number]
    >();
    for (const d of props.recipientDrafts || []) {
      const email = String(d.email || "")
        .trim()
        .toLowerCase();
      if (email.includes("@")) map.set(email, d);
    }
    return map;
  }, [props.recipientDrafts]);

  const clientTabs = selectedRecipients.map((r) => {
    const hit = draftsByEmail.get(r.email.toLowerCase());
    return {
      email: r.email.toLowerCase(),
      name: hit?.name || r.name || r.email.split("@")[0] || r.email,
      subject: hit?.subject || "",
      bodyHtml: hit?.bodyHtml || "",
      hasDraft: Boolean(hit?.subject?.trim() && hit?.bodyHtml?.trim()),
    };
  });

  const activeEmail =
    (props.activeRecipientEmail &&
    selectedSet.has(props.activeRecipientEmail.toLowerCase())
      ? props.activeRecipientEmail.toLowerCase()
      : null) ||
    clientTabs[0]?.email ||
    null;

  const activeTab = clientTabs.find((t) => t.email === activeEmail) || null;

  // Jamais réutiliser le brouillon d’un autre contact quand plusieurs sont cochés.
  const displayDraft =
    activeTab?.hasDraft
      ? { subject: activeTab.subject, bodyHtml: activeTab.bodyHtml }
      : clientTabs.length <= 1 &&
          props.draft?.subject?.trim() &&
          props.draft?.bodyHtml?.trim()
        ? props.draft
        : null;

  const hasSendableDraft = Boolean(
    displayDraft?.subject?.trim() && displayDraft?.bodyHtml?.trim()
  );

  const sender =
    props.senderLabel ||
    (props.joeyCold ? "Joey · Glow Up" : "Leyna · Glow Up");

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 py-4 sm:px-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p
            className="m-0 text-[10px] font-semibold uppercase tracking-[0.14em]"
            style={{ color: OLD_ROSE }}
          >
            Glow Up · INDIV · Rédaction
          </p>
          <h2
            className="m-0 mt-0.5 text-[22px] font-semibold leading-tight"
            style={{ fontFamily: "Spectral, Georgia, serif", color: LICORICE }}
          >
            {props.brandName}
          </h2>
          <p className="m-0 mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] opacity-70">
            <span className="inline-flex items-center gap-1">
              <User className="h-3.5 w-3.5" />
              {props.talentName || "Talent"}
            </span>
            <span>·</span>
            <span>
              {props.ownerName
                ? `Boîte · ${props.ownerName}`
                : props.joeyCold
                  ? "Boîte · Joey"
                  : "Boîte · Leyna"}
            </span>
            <span>·</span>
            <span>
              Marque {props.brandIndex}/{props.brandTotal}
            </span>
          </p>
        </div>
        <span
          className="inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold"
          style={{
            background: hasSendableDraft ? TEA_GREEN : CREAM,
            color: LICORICE,
          }}
          title={
            allRecipients.length === 0
              ? "Aucun contact fiche — panneau Clients à droite"
              : "Coche les clients dans le panneau de droite"
          }
        >
          {hasSendableDraft
            ? activeEmail
              ? "Prêt à envoyer (ce contact)"
              : "Prêt à envoyer"
            : allRecipients.length === 0
              ? "Aucun contact fiche"
              : selectedRecipients.length
                ? "Sélectionne un contact & rédige"
                : "Coche les clients →"}
        </span>
      </div>

      {props.pitchOptions && props.pitchOptions.length > 1 ? (
        <div className="flex flex-wrap gap-1.5">
          {props.pitchOptions.map((name) => {
            const active = props.pitchName === name;
            return (
              <button
                key={name}
                type="button"
                onClick={() => props.onPitchChange?.(name)}
                className="rounded-full border px-2.5 py-1 text-[11px] font-medium"
                style={{
                  borderColor: active ? LICORICE : LINE,
                  background: active ? LICORICE : "white",
                  color: active ? "#fff" : LICORICE,
                }}
              >
                {name}
              </button>
            );
          })}
        </div>
      ) : null}

      {props.presentationPdfUrl ? (
        <label
          className="flex cursor-pointer items-start gap-2.5 rounded-2xl border px-3 py-2.5"
          style={{ borderColor: LINE, background: CREAM }}
          title="Le PDF partira en pièce jointe à l’envoi si la case est cochée"
        >
          <input
            type="checkbox"
            className="mt-0.5 h-3.5 w-3.5 rounded border-gray-300"
            checked={Boolean(props.attachPresentationPdf)}
            onChange={(e) =>
              props.onAttachPresentationPdfChange?.(e.target.checked)
            }
          />
          <span className="min-w-0 flex-1">
            <span
              className="block text-[12px] font-semibold"
              style={{ color: LICORICE }}
            >
              Joindre le doc projet en PJ
            </span>
            <span className="mt-0.5 block truncate text-[11px] opacity-60">
              {props.presentationFileName || "presentation.pdf"}
              {props.attachPresentationPdf
                ? " · mentionnée dans le mail + jointe à l’envoi"
                : " · non jointe"}
            </span>
          </span>
        </label>
      ) : null}

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_300px]">
        <SoftCard className="order-2 p-4 lg:order-1">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3
              className="m-0 text-[15px] font-semibold"
              style={{ fontFamily: "Spectral, Georgia, serif", color: LICORICE }}
            >
              Composition
            </h3>
            <p className="m-0 text-[11px] opacity-60">Expéditeur · {sender}</p>
          </div>

          {clientTabs.length > 0 ? (
            <div className="mb-3 flex flex-wrap gap-1.5">
              {clientTabs.map((d) => {
                const active = d.email === activeEmail;
                return (
                  <button
                    key={d.email}
                    type="button"
                    onClick={() => props.onActiveRecipientChange?.(d.email)}
                    className="rounded-xl border px-2.5 py-1.5 text-[11px] font-semibold"
                    style={{
                      borderColor: active ? OLD_ROSE : LINE,
                      background: active
                        ? "color-mix(in srgb, #C08B8B 18%, white)"
                        : "white",
                      color: LICORICE,
                    }}
                    title={d.email}
                  >
                    {d.name}
                    {d.hasDraft ? " · ✓" : ""}
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="mb-3 text-[13px] opacity-60">
              {allRecipients.length === 0
                ? "Aucun contact à cocher pour l’instant — vérifie la fiche marque."
                : "Coche au moins un client (panneau Clients) pour rédiger son mail."}
            </p>
          )}

          {activeEmail && (displayDraft || props.editing) ? (
            props.editing ? (
              <div className="space-y-2">
                <input
                  type="text"
                  value={props.editSubject}
                  onChange={(e) => props.onEditSubject(e.target.value)}
                  className="w-full rounded-xl border px-3 py-2 text-sm font-semibold"
                  style={{ borderColor: LINE, color: LICORICE }}
                  placeholder="Objet"
                />
                <RichEmailEditor
                  key={`indiv-edit-${props.brandName}-${activeEmail}`}
                  initialHtml={props.editBodyHtml}
                  onChangeHtml={props.onEditBodyHtml}
                  minHeight={280}
                  placeholder="Corps du mail…"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={props.savingEdit}
                    onClick={props.onSaveEdit}
                    className="rounded-xl px-3 py-2 text-[12px] font-semibold text-white disabled:opacity-40"
                    style={{ background: OLD_ROSE }}
                  >
                    {props.savingEdit
                      ? "Enregistrement…"
                      : `Enregistrer pour ${
                          activeTab?.name ||
                          activeEmail?.split("@")[0] ||
                          "ce contact"
                        }`}
                  </button>
                  <button
                    type="button"
                    onClick={props.onToggleEdit}
                    className="rounded-xl border px-3 py-2 text-[12px] font-semibold"
                    style={{ borderColor: LINE, color: LICORICE }}
                  >
                    Annuler
                  </button>
                  <span className="text-[11px] opacity-55">
                    Mail distinct · onglet actif uniquement
                  </span>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {(props.onSendRecipient || props.onSend) &&
                props.onSendScheduleModeChange &&
                props.onSendScheduledAtChange ? (
                  <SendSchedulePicker
                    compact
                    mode={props.sendScheduleMode || "now"}
                    scheduledAt={props.sendScheduledAt || ""}
                    onModeChange={props.onSendScheduleModeChange}
                    onScheduledAtChange={props.onSendScheduledAtChange}
                    disabled={props.sending}
                  />
                ) : null}
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={props.onToggleEdit}
                    className="inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[12px] font-semibold"
                    style={{ borderColor: LINE, color: LICORICE }}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Modifier
                  </button>
                  {(props.onSendRecipient || props.onSend) &&
                  hasSendableDraft ? (
                    <button
                      type="button"
                      disabled={props.sending}
                      onClick={() => {
                        if (props.onSendRecipient && activeEmail) {
                          props.onSendRecipient(activeEmail);
                          return;
                        }
                        props.onSend?.();
                      }}
                      className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-[12px] font-semibold text-white disabled:opacity-40"
                      style={{ background: LICORICE }}
                      title={`Envoi séparé depuis ${sender}`}
                    >
                      {props.sending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Mail className="h-3.5 w-3.5" />
                      )}
                      Envoyer à{" "}
                      {activeTab?.name || activeEmail?.split("@")[0] || "ce contact"}
                    </button>
                  ) : null}
                  {props.onRemoveRecipient && activeEmail ? (
                    <button
                      type="button"
                      disabled={props.removingRecipient}
                      onClick={() => {
                        if (!activeEmail) return;
                        const label =
                          activeTab?.name ||
                          activeEmail.split("@")[0] ||
                          activeEmail;
                        const ok = window.confirm(
                          `Retirer ${label} ?\n\nDécoche + supprime son brouillon enregistré. Tu pourras la recocher plus tard.`
                        );
                        if (!ok) return;
                        props.onRemoveRecipient?.(activeEmail);
                      }}
                      className="inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[12px] font-semibold text-red-700 disabled:opacity-40"
                      style={{ borderColor: "color-mix(in srgb, #b91c1c 35%, white)" }}
                      title="Décoche et supprime le brouillon de ce contact"
                    >
                      {props.removingRecipient ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                      Supprimer
                    </button>
                  ) : null}
                </div>
                <p
                  className="m-0 text-[15px] font-semibold"
                  style={{
                    fontFamily: "Spectral, Georgia, serif",
                    color: LICORICE,
                  }}
                >
                  {displayDraft?.subject || "(sans objet)"}
                </p>
                <button
                  type="button"
                  onClick={() => setPreviewOpen((v) => !v)}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold"
                  style={{ color: OLD_ROSE }}
                >
                  {previewOpen ? "Masquer l’aperçu" : "Aperçu exact"}
                </button>
                {previewOpen ? (
                  <div
                    className="prose prose-sm max-w-none rounded-xl border p-4 text-[13px] leading-relaxed"
                    style={{
                      borderColor: LINE,
                      background: CREAM,
                      color: LICORICE,
                    }}
                    dangerouslySetInnerHTML={{
                      __html: displayDraft?.bodyHtml || "",
                    }}
                  />
                ) : null}
              </div>
            )
          ) : props.generating ? (
            <p className="m-0 inline-flex items-center gap-2 text-[13px] opacity-70">
              <Loader2 className="h-4 w-4 animate-spin" />
              Rédaction en cours…
            </p>
          ) : activeEmail ? (
            <div className="py-6 text-center">
              <p className="m-0 text-[13px] font-semibold" style={{ color: LICORICE }}>
                Mail pour{" "}
                {activeTab?.name || activeEmail.split("@")[0]}
              </p>
              <p className="m-0 mt-1 text-[12px] opacity-60">
                Colle / rédige un mail distinct, puis enregistre pour ce contact.
              </p>
              <div className="mt-3 flex flex-wrap justify-center gap-2">
                {props.onGenerateMail ? (
                  <button
                    type="button"
                    onClick={props.onGenerateMail}
                    className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-[12px] font-semibold"
                    style={{ background: TEA_GREEN, color: LICORICE }}
                  >
                    Générer le mail
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={props.onToggleEdit}
                  className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-[12px] font-semibold text-white"
                  style={{ background: OLD_ROSE }}
                >
                  <Pencil className="h-3.5 w-3.5" />
                  Écrire / coller pour{" "}
                  {activeTab?.name || activeEmail.split("@")[0]}
                </button>
              </div>
            </div>
          ) : (
            <p className="m-0 py-6 text-center text-[13px] opacity-60">
              Sélectionne un ou plusieurs clients pour commencer.
            </p>
          )}
        </SoftCard>

        <div
          id="indiv-clients-panel"
          className="order-1 space-y-3 lg:sticky lg:top-0 lg:order-2 lg:self-start"
        >
          <SoftCard className="p-3">
            <p
              className="m-0 text-[11px] font-semibold uppercase tracking-wide"
              style={{ color: OLD_ROSE }}
            >
              Clients
            </p>
            <p className="mb-2 mt-1 text-[11px] opacity-60">
              Coche les contacts · un mail distinct par personne · envoi séparé
              depuis {sender}.
            </p>

            <div className="mb-2 flex gap-1.5">
              <div className="relative min-w-0 flex-1">
                <Search
                  className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 opacity-45"
                  style={{ color: LICORICE }}
                />
                <input
                  type="search"
                  value={crmQuery}
                  onChange={(e) => setCrmQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void runCrmSearch(e.currentTarget.value);
                    }
                  }}
                  placeholder="Rechercher une marque CRM…"
                  className="w-full rounded-lg border py-1.5 pl-7 pr-2 text-[12px] outline-none focus:ring-1"
                  style={{
                    borderColor: LINE,
                    color: LICORICE,
                    background: "white",
                  }}
                  autoComplete="off"
                />
              </div>
              <button
                type="button"
                disabled={crmSearching || crmQuery.trim().length < 2}
                onClick={() => void runCrmSearch()}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold disabled:opacity-40"
                style={{ borderColor: LINE, color: LICORICE, background: CREAM }}
                title="Chercher les contacts de cette marque (FR + BE)"
              >
                {crmSearching ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Search className="h-3 w-3" />
                )}
                Chercher
              </button>
            </div>

            <div className="mb-2 flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setAddOpen((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold"
                style={{ borderColor: LINE, color: LICORICE }}
              >
                <Plus className="h-3 w-3" />
                Ajouter un contact
              </button>
              {props.onRequestEnrichissement ? (
                <button
                  type="button"
                  disabled={props.enrichissementBusy}
                  onClick={() => {
                    const brand =
                      (props.brandName || props.pitchName || "").trim() ||
                      "cette marque";
                    const ok = window.confirm(
                      `Envoyer ${brand} en enrichissement CRM ?\n\nLa carte sortira d’« À rédiger » jusqu’à « Contacts prêts ».`
                    );
                    if (!ok) return;
                    void props.onRequestEnrichissement?.();
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold disabled:opacity-40"
                  style={{ borderColor: OLD_ROSE, color: OLD_ROSE }}
                  title="Clic explicite uniquement — pas d’auto-file"
                >
                  {props.enrichissementBusy ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Database className="h-3 w-3" />
                  )}
                  Enrichissement
                </button>
              ) : null}
            </div>

            {allRecipients.length === 0 ? (
              <div
                className="mb-2 rounded-xl border px-2.5 py-2 text-[12px]"
                style={{ borderColor: LINE, background: CREAM, color: LICORICE }}
              >
                <p className="m-0 font-semibold">Aucun contact fiche</p>
                <p className="m-0 mt-1 opacity-70">
                  Cherche dans le CRM, ajoute un contact direct, ou envoie en
                  enrichissement (rédiger seulement après).
                </p>
              </div>
            ) : (
              <ul className="m-0 list-none space-y-1.5 p-0">
                {allRecipients.map((r) => {
                  const email = r.email.toLowerCase();
                  const checked = selectedSet.has(email);
                  const draft = draftsByEmail.get(email);
                  const pendingForContact = (props.pendingSends || []).find(
                    (p) => p.email === email
                  );
                  // Fallback mission-level (pas d’email ciblé) : affiche sur le contact actif.
                  const pendingMission =
                    !pendingForContact &&
                    activeEmail?.toLowerCase() === email
                      ? (props.pendingSends || []).find((p) => !p.email)
                      : undefined;
                  const pendingHit = pendingForContact || pendingMission;
                  const tick = props.nowTick ?? Date.now();
                  const remaining = pendingHit
                    ? Math.max(
                        0,
                        Math.ceil((pendingHit.scheduledAt - tick) / 1000)
                      )
                    : null;
                  return (
                    <li key={email}>
                      <div
                        className="flex items-start gap-2 rounded-xl border px-2.5 py-2 transition hover:bg-stone-50"
                        style={{
                          borderColor: checked ? OLD_ROSE : LINE,
                          background: checked
                            ? "color-mix(in srgb, #C08B8B 10%, white)"
                            : "white",
                        }}
                      >
                        <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2">
                        <input
                          type="checkbox"
                          className="mt-1 h-3.5 w-3.5 rounded border-gray-300"
                          checked={checked}
                          onChange={() => {
                            props.onToggleRecipient?.(email);
                            if (!checked) {
                              props.onActiveRecipientChange?.(email);
                            }
                          }}
                        />
                        <span className="min-w-0 flex-1">
                          <span
                            className="block text-[12px] font-semibold"
                            style={{ color: LICORICE }}
                          >
                            {marketFlag(r.market)
                              ? `${marketFlag(r.market)} `
                              : ""}
                            {r.name || email.split("@")[0]}
                            {marketLabel(r.market) ? (
                              <span className="ml-1.5 text-[10px] font-semibold opacity-55">
                                {marketLabel(r.market)}
                              </span>
                            ) : null}
                          </span>
                          <span className="block truncate text-[11px] opacity-55">
                            {r.email}
                          </span>
                          {draft?.subject?.trim() && draft?.bodyHtml?.trim() ? (
                            <span className="mt-0.5 inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700">
                              <Check className="h-3 w-3" />
                              Brouillon prêt
                            </span>
                          ) : checked ? (
                            <span className="mt-0.5 block text-[10px] font-medium opacity-50">
                              Pas encore de mail enregistré
                            </span>
                          ) : null}
                          {remaining !== null ? (
                            <span className="mt-1 flex flex-wrap items-center gap-1.5">
                              <span className="inline-flex items-center rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-blue-800">
                                Envoi auto dans {remaining}s
                              </span>
                              {props.onCancelPendingSend ? (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    props.onCancelPendingSend?.();
                                  }}
                                  className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800"
                                >
                                  Annuler
                                </button>
                              ) : null}
                            </span>
                          ) : null}
                        </span>
                        </label>
                        {props.onRemoveRecipient &&
                        (checked ||
                          Boolean(
                            draft?.subject?.trim() && draft?.bodyHtml?.trim()
                          )) ? (
                          <button
                            type="button"
                            disabled={props.removingRecipient}
                            onClick={() => {
                              const label =
                                r.name || email.split("@")[0] || email;
                              const ok = window.confirm(
                                `Retirer ${label} ?\n\nDécoche + supprime son brouillon enregistré.`
                              );
                              if (!ok) return;
                              props.onRemoveRecipient?.(email);
                            }}
                            className="mt-0.5 shrink-0 rounded-lg border p-1.5 text-red-700 disabled:opacity-40"
                            style={{
                              borderColor:
                                "color-mix(in srgb, #b91c1c 30%, white)",
                            }}
                            title="Supprimer ce contact de la sélection"
                          >
                            {props.removingRecipient ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" />
                            )}
                          </button>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            {crmOpen ? (
              <div className="mt-2 space-y-1.5">
                <p className="m-0 text-[10px] font-semibold uppercase tracking-wide opacity-60">
                  Résultats CRM
                  {crmSearched && !crmSearching
                    ? ` · ${displayedCrmHits.length}${
                        crmFilter.trim() && displayedCrmHits.length !== crmHits.length
                          ? ` / ${crmHits.length}`
                          : ""
                      }`
                    : ""}
                </p>
                {crmHits.length > 0 ? (
                  <input
                    type="search"
                    value={crmFilter}
                    onChange={(e) => setCrmFilter(e.target.value)}
                    placeholder="Filtrer par nom, email, rôle…"
                    className="w-full rounded-lg border px-2 py-1.5 text-[12px] outline-none focus:ring-1"
                    style={{
                      borderColor: LINE,
                      color: LICORICE,
                      background: "white",
                    }}
                    autoComplete="off"
                  />
                ) : null}
                {crmSearching ? (
                  <p className="m-0 text-[11px] opacity-55">Recherche…</p>
                ) : crmSearched && crmHits.length === 0 ? (
                  <p className="m-0 text-[11px] opacity-55">
                    Aucun contact CRM pour « {crmQuery.trim() || "…"} »
                    {props.onRequestEnrichissement
                      ? " — passe par Enrichissement."
                      : "."}
                  </p>
                ) : crmSearched && displayedCrmHits.length === 0 ? (
                  <p className="m-0 text-[11px] opacity-55">
                    Aucun contact ne correspond au filtre « {crmFilter.trim()} ».
                  </p>
                ) : (
                  <ul className="m-0 max-h-40 list-none space-y-1 overflow-y-auto p-0">
                    {displayedCrmHits.map((h, idx) => {
                      const hasEmail = h.email.includes("@");
                      const name =
                        [h.firstname, h.lastname].filter(Boolean).join(" ") ||
                        h.email ||
                        `Contact ${idx + 1}`;
                      return (
                        <li
                          key={
                            hasEmail
                              ? h.email.toLowerCase()
                              : `no-mail-${name}-${idx}`
                          }
                          className="flex items-center justify-between gap-2 rounded-lg border px-2 py-1.5"
                          style={{ borderColor: LINE }}
                        >
                          <span className="min-w-0 flex-1">
                            <span
                              className="block truncate text-[11px] font-semibold"
                              style={{ color: LICORICE }}
                            >
                              {marketFlag(h.market)
                                ? `${marketFlag(h.market)} `
                                : ""}
                              {name}
                              {marketLabel(h.market) ? (
                                <span className="ml-1 text-[10px] font-semibold opacity-55">
                                  {marketLabel(h.market)}
                                </span>
                              ) : null}
                            </span>
                            <span className="block truncate text-[10px] opacity-55">
                              {hasEmail
                                ? h.email
                                : "Sans email — enrichissement requis"}
                              {h.role ? ` · ${h.role}` : ""}
                            </span>
                          </span>
                          {hasEmail ? (
                            <button
                              type="button"
                              disabled={addBusy || !props.onAddContact}
                              onClick={() => void addContact(h)}
                              className="shrink-0 rounded-md px-2 py-1 text-[10px] font-semibold text-white disabled:opacity-40"
                              style={{ background: OLD_ROSE }}
                            >
                              + Ajouter
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                // Pas d’auto-file : ouvre la saisie manuelle.
                                // Enrichissement = uniquement le bouton dédié + confirm.
                                setAddOpen(true);
                                setAddDraft((d) => ({
                                  ...d,
                                  firstname: h.firstname,
                                  lastname: h.lastname,
                                  email: "",
                                  role: h.role || "",
                                  market:
                                    h.market === "BENELUX" ||
                                    h.market === "BOTH"
                                      ? "BENELUX"
                                      : "FR",
                                }));
                              }}
                              className="shrink-0 rounded-md border px-2 py-1 text-[10px] font-semibold"
                              style={{ borderColor: OLD_ROSE, color: OLD_ROSE }}
                              title="Sans email — saisis-le, ou utilise le bouton Enrichissement"
                            >
                              Compléter
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            ) : null}

            {addOpen ? (
              <div
                className="mt-2 space-y-1.5 rounded-xl border p-2"
                style={{ borderColor: LINE }}
              >
                <p className="m-0 text-[10px] font-semibold uppercase tracking-wide opacity-60">
                  Contact direct → fiche CRM
                </p>
                <div className="flex flex-wrap gap-1">
                  {(
                    [
                      ["client", "Marque"],
                      ["agency", "Agence"],
                    ] as const
                  ).map(([k, label]) => {
                    const on = addDraft.kind === k;
                    return (
                      <button
                        key={k}
                        type="button"
                        onClick={() =>
                          setAddDraft((d) => ({
                            ...d,
                            kind: k,
                            ...(k === "client"
                              ? { partnerId: null, partnerName: "" }
                              : {}),
                          }))
                        }
                        className="rounded-md px-2 py-1 text-[10px] font-semibold"
                        style={{
                          background: on ? LICORICE : "white",
                          color: on ? "#fff" : LICORICE,
                          border: `1px solid ${on ? LICORICE : LINE}`,
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                  {(
                    [
                      ["FR", "🇫🇷 FR"],
                      ["BENELUX", "🇧🇪 BE"],
                    ] as const
                  ).map(([m, label]) => {
                    const on = addDraft.market === m;
                    return (
                      <button
                        key={m}
                        type="button"
                        onClick={() =>
                          setAddDraft((d) => ({ ...d, market: m }))
                        }
                        className="rounded-md px-2 py-1 text-[10px] font-semibold"
                        style={{
                          background: on
                            ? "color-mix(in srgb, #C08B8B 22%, white)"
                            : "white",
                          color: LICORICE,
                          border: `1px solid ${on ? OLD_ROSE : LINE}`,
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
                <input
                  type="text"
                  value={addDraft.firstname}
                  onChange={(e) =>
                    setAddDraft((d) => ({ ...d, firstname: e.target.value }))
                  }
                  placeholder="Prénom*"
                  className="w-full rounded-lg border px-2 py-1.5 text-[12px]"
                  style={{ borderColor: LINE, color: LICORICE }}
                />
                <input
                  type="text"
                  value={addDraft.lastname}
                  onChange={(e) =>
                    setAddDraft((d) => ({ ...d, lastname: e.target.value }))
                  }
                  placeholder="Nom"
                  className="w-full rounded-lg border px-2 py-1.5 text-[12px]"
                  style={{ borderColor: LINE, color: LICORICE }}
                />
                <input
                  type="email"
                  value={addDraft.email}
                  onChange={(e) => {
                    const nextEmail = e.target.value;
                    const suggested = agencyNameFromEmailDomain(nextEmail);
                    setAddDraft((d) => {
                      if (!suggested) {
                        return { ...d, email: nextEmail };
                      }
                      const hit = agencyOptions.find(
                        (o) =>
                          o.name.toLowerCase() === suggested.toLowerCase()
                      );
                      return {
                        ...d,
                        email: nextEmail,
                        kind: "agency",
                        partnerName: d.partnerName.trim()
                          ? d.partnerName
                          : suggested,
                        partnerId: d.partnerId || hit?.id || null,
                      };
                    });
                  }}
                  placeholder="Email*"
                  className="w-full rounded-lg border px-2 py-1.5 text-[12px]"
                  style={{ borderColor: LINE, color: LICORICE }}
                />
                <input
                  type="text"
                  value={addDraft.role}
                  onChange={(e) =>
                    setAddDraft((d) => ({ ...d, role: e.target.value }))
                  }
                  placeholder="Poste"
                  className="w-full rounded-lg border px-2 py-1.5 text-[12px]"
                  style={{ borderColor: LINE, color: LICORICE }}
                />
                {addDraft.kind === "agency" ? (
                  <div className="space-y-1">
                    <input
                      list="indiv-agency-options"
                      type="text"
                      value={addDraft.partnerName}
                      onChange={(e) => {
                        const name = e.target.value;
                        const hit = agencyOptions.find(
                          (o) =>
                            o.name.toLowerCase() === name.trim().toLowerCase()
                        );
                        setAddDraft((d) => ({
                          ...d,
                          partnerName: name,
                          partnerId: hit?.id || null,
                        }));
                      }}
                      placeholder="Agence* — choisir ou créer"
                      className="w-full rounded-lg border px-2 py-1.5 text-[12px]"
                      style={{ borderColor: LINE, color: LICORICE }}
                    />
                    <datalist id="indiv-agency-options">
                      {agencyOptions.map((o) => (
                        <option key={o.id} value={o.name} />
                      ))}
                    </datalist>
                    <p className="m-0 text-[10px] opacity-55">
                      {addDraft.partnerId
                        ? "Agence existante — liée à la fiche + contact agence."
                        : addDraft.partnerName.trim()
                          ? `Nouvelle agence « ${addDraft.partnerName.trim()} » à la création.`
                          : "Comme /enrichissement : liste ou nouveau nom."}
                    </p>
                  </div>
                ) : null}
                <button
                  type="button"
                  disabled={
                    addBusy ||
                    !props.onAddContact ||
                    !addDraft.firstname.trim() ||
                    !addDraft.email.includes("@") ||
                    (addDraft.kind === "agency" &&
                      !addDraft.partnerId &&
                      !addDraft.partnerName.trim())
                  }
                  onClick={() => void addContact(addDraft)}
                  className="inline-flex w-full items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-semibold text-white disabled:opacity-40"
                  style={{ background: LICORICE }}
                >
                  {addBusy ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Plus className="h-3 w-3" />
                  )}
                  Enregistrer sur la fiche{" "}
                  {addDraft.kind === "agency" ? "agence" : "marque"}
                </button>
              </div>
            ) : null}
          </SoftCard>

          <SoftCard className="p-3">
            <p
              className="m-0 text-[11px] font-semibold uppercase tracking-wide"
              style={{ color: OLD_ROSE }}
            >
              Envoi
            </p>
            <ul className="mb-0 mt-2 list-none space-y-1.5 p-0 text-[12px]">
              <li className="flex items-center justify-between gap-2">
                <span>Boîte</span>
                <span className="font-semibold opacity-80">
                  {props.joeyCold ? "Joey" : props.ownerName || "Leyna"}
                </span>
              </li>
              <li className="flex items-center justify-between gap-2">
                <span>Clients cochés</span>
                <span className="font-semibold opacity-80">
                  {selectedRecipients.length}
                </span>
              </li>
              <li className="flex items-center justify-between gap-2">
                <span>Contact actif</span>
                <span className="max-w-[9rem] truncate font-semibold opacity-80">
                  {activeTab?.name || "—"}
                </span>
              </li>
            </ul>
            {(props.onSendRecipient || props.onSend) &&
            props.onSendScheduleModeChange &&
            props.onSendScheduledAtChange ? (
              <div className="mt-3">
                <SendSchedulePicker
                  compact
                  mode={props.sendScheduleMode || "now"}
                  scheduledAt={props.sendScheduledAt || ""}
                  onModeChange={props.onSendScheduleModeChange}
                  onScheduledAtChange={props.onSendScheduledAtChange}
                  disabled={props.sending}
                />
              </div>
            ) : null}
            {(props.onSendRecipient || props.onSend) &&
            activeEmail &&
            hasSendableDraft ? (
              <button
                type="button"
                disabled={props.sending}
                onClick={() => {
                  if (props.onSendRecipient && activeEmail) {
                    props.onSendRecipient(activeEmail);
                    return;
                  }
                  props.onSend?.();
                }}
                className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[12px] font-semibold text-white disabled:opacity-40"
                style={{ background: LICORICE }}
              >
                {props.sending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Mail className="h-3.5 w-3.5" />
                )}
                Envoyer à ce contact
              </button>
            ) : null}
          </SoftCard>
        </div>
      </div>
    </div>
  );
}
