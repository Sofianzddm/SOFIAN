"use client";

import { useEffect, useMemo, useState } from "react";
import {
  RhAvatar,
  RhButton,
  RhCard,
  RhPageHero,
} from "@/components/rh/ui/primitives";
import { LIME, type InboxItem } from "@/components/rh/people/people-utils";
import { ApprovalPlanningCompare } from "@/components/rh/people/screens/ApprovalPlanningCompare";
import { TimesheetReviewDetail } from "@/components/rh/people/screens/TimesheetReviewDetail";
import {
  MANAGER_OT_REFUSE_NOTE,
  ManagerOtReviewGate,
  canApproveOtReview,
  timesheetDetailHasOt,
  type ManagerOption,
  type ManagerReviewChoice,
} from "@/components/rh/people/screens/ManagerOtReviewGate";

const REQUEST_TYPE_LABEL: Record<string, string> = {
  LEAVE: "Congés",
  UNPAID_LEAVE: "Sans solde",
  TIMESHEET: "Feuille de temps",
  EXPENSE: "Notes de frais",
  REMOTE_PLAN: "Plan télétravail",
  REMOTE_EXCEPTION: "TT exceptionnel",
  ADDRESS_CHANGE: "Adresse TT",
  CONTACT_CHANGE: "Coordonnées",
  PAUSE_AMEND: "Pause / avenant",
  CANCEL_REQUEST: "Demande d’annulation",
};

type Props = {
  inboxItems: InboxItem[];
  busy: boolean;
  managers: ManagerOption[];
  employees: Array<Record<string, unknown>>;
  onApprove: (
    id: string,
    who: string,
    opts?: { managerReviewed?: boolean; managerReviewedWithId?: string }
  ) => void;
  onRefuse: (
    id: string,
    who: string,
    opts?: { note?: string }
  ) => void;
  onCancel: (id: string, who: string) => void;
  onApproveAll: () => void;
  onOpenFiche: (employeeId: string) => void;
};

export function ApprovalsInboxScreen({
  inboxItems,
  busy,
  managers,
  employees,
  onApprove,
  onRefuse,
  onCancel,
  onApproveAll,
  onOpenFiche,
}: Props) {
  const [sel, setSel] = useState(0);
  const [managerReview, setManagerReview] =
    useState<ManagerReviewChoice>(null);
  const [reviewedManagerId, setReviewedManagerId] = useState<string | null>(
    null
  );
  const [pjPreview, setPjPreview] = useState<{
    url: string;
    label: string;
  } | null>(null);
  const selected = inboxItems[sel] ?? inboxItems[0];
  const selectedHasOt =
    !!selected &&
    selected.kind === "TIMESHEET" &&
    timesheetDetailHasOt(selected.detailRaw);
  const selectedDefaultManagerId = useMemo(() => {
    if (!selected?.employeeId) return null;
    const emp = employees.find(
      (e) => String(e.id) === String(selected.employeeId)
    );
    return emp?.managerId ? String(emp.managerId) : null;
  }, [employees, selected?.employeeId]);

  const managersForGate = useMemo(() => {
    const list = [...managers];
    if (
      selectedDefaultManagerId &&
      !list.some((m) => m.id === selectedDefaultManagerId)
    ) {
      const mgr = employees.find(
        (e) => String(e.id) === selectedDefaultManagerId
      );
      if (mgr) {
        list.unshift({
          id: selectedDefaultManagerId,
          name: String(mgr.name || "Manager N+1"),
          role: String(mgr.rhRole || "MANAGER"),
        });
      }
    }
    return list;
  }, [managers, employees, selectedDefaultManagerId]);

  const otReady = canApproveOtReview(managerReview, reviewedManagerId);

  useEffect(() => {
    setManagerReview(null);
    setReviewedManagerId(null);
  }, [sel, selected?.id]);

  const leaveDaysForCompare = useMemo(() => {
    if (!selected) return [];
    if (
      (selected.kind === "LEAVE" || selected.kind === "UNPAID_LEAVE") &&
      Array.isArray(selected.detailRaw.leaveDays)
    ) {
      return (
        selected.detailRaw.leaveDays as Array<{
          date: string;
          halfDay?: boolean;
        }>
      ).map((d) => ({ date: d.date, halfDay: Boolean(d.halfDay) }));
    }
    if (
      (selected.kind === "REMOTE_PLAN" ||
        selected.kind === "REMOTE_EXCEPTION") &&
      Array.isArray(selected.detailRaw.dates)
    ) {
      return (selected.detailRaw.dates as string[]).map((date) => ({ date }));
    }
    if (
      selected.kind === "REMOTE_EXCEPTION" &&
      typeof selected.detailRaw.date === "string"
    ) {
      return [{ date: selected.detailRaw.date }];
    }
    return [];
  }, [selected]);

  const expenseMissingPj = useMemo(() => {
    if (!selected || selected.kind !== "EXPENSE") return false;
    if (!Array.isArray(selected.detailRaw.lines)) return false;
    return (
      selected.detailRaw.lines as Array<Record<string, unknown>>
    ).some((l) => !l.isMileage && (!l.receiptUrl || l.missingReceipt));
  }, [selected]);

  return (
    <div className="rh-screen">
      <RhPageHero
        eyebrow="INBOX"
        title="Validations"
        subtitle="Demandes à valider ou refuser — une confirmation est demandée avant chaque action."
        actions={
          <RhButton
            disabled={busy || !inboxItems.length}
            onClick={() => void onApproveAll()}
          >
            Tout approuver
          </RhButton>
        }
      />
      <div className="rh-layout-inspect-wide">
        <RhCard>
          {inboxItems.length === 0 ? (
            <div className="p-6 text-[12.5px]" style={{ color: "var(--rh-text-muted)" }}>
              File vide
            </div>
          ) : (
            inboxItems.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setSel(r.idx)}
                className="w-full text-left flex items-center gap-3 px-4 py-[11px] border-0 cursor-pointer"
                style={{
                  background:
                    r.idx === sel
                      ? "var(--rh-surface-selected)"
                      : "transparent",
                  borderBottom: "1px solid var(--rh-divider-row)",
                  borderLeft: `2px solid ${
                    r.idx === sel ? "var(--rh-accent)" : "transparent"
                  }`,
                  color: "var(--rh-text)",
                }}
              >
                <RhAvatar
                  initials={r.initials}
                  color={r.color}
                  size={26}
                  src={r.avatarUrl}
                />
                <div className="flex-1 min-w-0">
                  <div className="text-[12.5px] font-medium truncate">
                    {r.who}
                  </div>
                  <div
                    className="rh-mono text-[9.5px]"
                    style={{ color: "var(--rh-text-muted)" }}
                  >
                    {REQUEST_TYPE_LABEL[r.kind] || r.kind} · {r.meta}
                  </div>
                </div>
                <span
                  className="rh-mono text-[10px]"
                  style={{ color: "var(--rh-text-muted)" }}
                >
                  {r.status}
                </span>
              </button>
            ))
          )}
        </RhCard>
        {selected ? (
          <RhCard strong>
            <div
              className="flex flex-wrap items-center gap-3 px-4 py-3"
              style={{ borderBottom: "1px solid var(--rh-border-subtle)" }}
            >
              <RhAvatar
                initials={selected.initials}
                color={selected.color}
                size={34}
                src={selected.avatarUrl}
              />
              <div className="flex-1">
                <div className="text-[14px] font-semibold">{selected.who}</div>
                <div
                  className="rh-mono text-[9.5px]"
                  style={{ color: "var(--rh-text-muted)" }}
                >
                  {selected.meta}
                </div>
              </div>
              {(selected.kind === "LEAVE" ||
                selected.kind === "UNPAID_LEAVE" ||
                selected.kind === "TIMESHEET") && (
                <RhButton
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void onCancel(selected.id, selected.who)}
                >
                  Annuler
                </RhButton>
              )}
              <RhButton
                variant="danger"
                disabled={busy}
                onClick={() =>
                  void onRefuse(
                    selected.id,
                    selected.who,
                    selectedHasOt && managerReview === "no"
                      ? { note: MANAGER_OT_REFUSE_NOTE }
                      : undefined
                  )
                }
              >
                {selected.kind === "CANCEL_REQUEST"
                  ? "Refuser l’annulation"
                  : selectedHasOt && managerReview === "no"
                    ? "Refuser (HS non vues)"
                    : "Refuser"}
              </RhButton>
              <RhButton
                disabled={
                  busy ||
                  expenseMissingPj ||
                  (selectedHasOt && !otReady)
                }
                title={
                  expenseMissingPj
                    ? "Justificatif manquant sur au moins une ligne"
                    : selectedHasOt && managerReview === "no"
                      ? "HS non vues → refuse la feuille"
                      : selectedHasOt && !otReady
                        ? "Atteste « Oui » et choisis le manager"
                        : undefined
                }
                onClick={() =>
                  void onApprove(selected.id, selected.who, {
                    managerReviewed: selectedHasOt ? true : undefined,
                    managerReviewedWithId: selectedHasOt
                      ? reviewedManagerId || undefined
                      : undefined,
                  })
                }
              >
                {selected.kind === "CANCEL_REQUEST"
                  ? "Valider l’annulation"
                  : "Approuver"}
              </RhButton>
            </div>
            {expenseMissingPj ? (
              <div
                className="px-4 py-2 text-[12px]"
                style={{
                  color: "#DC2626",
                  background: "rgba(220,38,38,.08)",
                  borderBottom: "1px solid var(--rh-border-subtle)",
                }}
              >
                Approbation bloquée : au moins une ligne sans pièce
                justificative.
              </div>
            ) : null}
            {selectedHasOt && !otReady ? (
              <div
                className="px-4 py-2 text-[12px]"
                style={{
                  color:
                    managerReview === "no" ? "#DC2626" : "#B45309",
                  background:
                    managerReview === "no"
                      ? "rgba(220,38,38,.08)"
                      : "rgba(180,83,9,.08)",
                  borderBottom: "1px solid var(--rh-border-subtle)",
                }}
              >
                {managerReview === "no"
                  ? "HS non vues — Approuver bloqué, utilise Refuser."
                  : managerReview === "yes"
                    ? "Choisis avec quel manager les HS ont été vues (obligatoire)."
                    : "Feuille avec HS : attestation obligatoire plus bas (Oui + manager, ou Non → refus)."}
              </div>
            ) : null}
            <div
              className="p-4 flex flex-col gap-3 text-[13px]"
              style={{ color: "var(--rh-text-body)" }}
            >
              <div>
                <div
                  className="text-[14px] font-semibold"
                  style={{ color: "var(--rh-text)" }}
                >
                  {selected.title}
                </div>
                {selected.comment ? (
                  <p className="m-0 mt-1.5">{selected.comment}</p>
                ) : null}
              </div>

              {selected.kind === "EXPENSE" &&
              Array.isArray(selected.detailRaw.lines) ? (
                <div
                  className="rounded-[12px] overflow-hidden"
                  style={{ border: "1px solid var(--rh-border-subtle)" }}
                >
                  <div
                    className="px-3 py-2 text-[12px] font-semibold"
                    style={{ background: "var(--rh-surface-inset)" }}
                  >
                    Lignes ·{" "}
                    {selected.detailRaw.totalAmount != null
                      ? `${Number(selected.detailRaw.totalAmount).toFixed(2)} €`
                      : ""}
                  </div>
                  {(
                    selected.detailRaw.lines as Array<Record<string, unknown>>
                  ).map((l, i) => (
                    <div
                      key={i}
                      className="flex flex-col gap-1 px-3 py-2.5 text-[12.5px]"
                      style={{ borderTop: "1px solid var(--rh-divider-row)" }}
                    >
                      <div className="flex gap-2 items-start">
                        <span
                          className="w-[72px] shrink-0"
                          style={{ color: "var(--rh-text-muted)" }}
                        >
                          {String(l.date || "")}
                        </span>
                        <span className="flex-1 min-w-0">
                          {String(l.label || l.category || "")}
                          {!l.isMileage && l.vatRate != null
                            ? ` · TVA ${Number(l.vatRate)} %`
                            : ""}
                          {l.missingReceipt ? " · justificatif manquant" : ""}
                          {!l.isMileage && !l.ocrVerified
                            ? " · scan non vérifié"
                            : ""}
                        </span>
                        <span
                          className="font-semibold shrink-0"
                          style={{ color: LIME }}
                        >
                          {Number(l.amount || 0).toFixed(2)} €
                        </span>
                        {l.receiptUrl ? (
                          <button
                            type="button"
                            className="shrink-0 rounded-[8px] border-0 cursor-pointer px-2.5 py-1 text-[11.5px] font-semibold"
                            style={{
                              background: "rgba(10,10,10,0.097)",
                              color: LIME,
                            }}
                            onClick={() =>
                              setPjPreview({
                                url: String(l.receiptUrl),
                                label: String(l.label || l.category || "PJ"),
                              })
                            }
                          >
                            Voir PJ
                          </button>
                        ) : (
                          <span
                            className="shrink-0 text-[11px]"
                            style={{ color: "#DC2626" }}
                          >
                            Pas de PJ
                          </span>
                        )}
                      </div>
                      {l.justification ? (
                        <p
                          className="m-0 text-[12px] leading-[1.4] pl-[80px]"
                          style={{ color: "var(--rh-text-body)" }}
                        >
                          {String(l.justification)}
                        </p>
                      ) : null}
                      {Array.isArray(l.talentLabels) &&
                      (l.talentLabels as string[]).length > 0 ? (
                        <div
                          className="pl-[80px] flex flex-wrap gap-1"
                          style={{ color: "var(--rh-text-muted)" }}
                        >
                          {(l.talentLabels as string[]).map((name) => (
                            <span
                              key={name}
                              className="rounded-[6px] px-2 py-0.5 text-[11px]"
                              style={{
                                background: "rgba(10,10,10,0.075)",
                                color: LIME,
                              }}
                            >
                              {name}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}

              {selected.kind === "TIMESHEET" ? (
                <TimesheetReviewDetail detail={selected.detailRaw} />
              ) : null}

              {selected.kind === "TIMESHEET" && selectedHasOt ? (
                <ManagerOtReviewGate
                  value={managerReview}
                  onChange={setManagerReview}
                  managers={managersForGate}
                  reviewedManagerId={reviewedManagerId}
                  onReviewedManagerIdChange={setReviewedManagerId}
                  defaultManagerId={selectedDefaultManagerId}
                  ot25Label={
                    typeof selected.detailRaw.ot25Label === "string"
                      ? selected.detailRaw.ot25Label
                      : null
                  }
                  ot50Label={
                    typeof selected.detailRaw.ot50Label === "string"
                      ? selected.detailRaw.ot50Label
                      : null
                  }
                  onRefuseSuggested={() =>
                    void onRefuse(selected.id, selected.who, {
                      note: MANAGER_OT_REFUSE_NOTE,
                    })
                  }
                />
              ) : null}

              {(selected.kind === "LEAVE" ||
                selected.kind === "UNPAID_LEAVE") &&
              Array.isArray(selected.detailRaw.leaveDays) &&
              (
                selected.detailRaw.leaveDays as Array<{
                  accountCode?: string;
                }>
              ).some((d) => d.accountCode === "SS") ? (
                <div
                  className="rounded-[10px] px-3 py-2 text-[12px]"
                  style={{
                    color: "#A16207",
                    background: "rgba(242,194,78,.08)",
                    border: "1px solid rgba(242,194,78,.25)",
                  }}
                >
                  Arrêt maladie — vérifier le justificatif (scan / original)
                  avant validation.
                </div>
              ) : null}

              {(selected.kind === "LEAVE" ||
                selected.kind === "UNPAID_LEAVE") &&
              Array.isArray(selected.detailRaw.leaveDays) ? (
                <div className="text-[12.5px]">
                  <span style={{ color: "var(--rh-text-muted)" }}>
                    {selected.detailRaw.minutes
                      ? "Durée : "
                      : "Jours : "}
                  </span>
                  {selected.detailRaw.minutes ? (
                    <span style={{ color: "var(--rh-text)" }}>
                      {Number(selected.detailRaw.minutes) < 60
                        ? `${selected.detailRaw.minutes} min`
                        : Number(selected.detailRaw.minutes) % 60 === 0
                          ? `${Number(selected.detailRaw.minutes) / 60} h`
                          : `${Math.floor(Number(selected.detailRaw.minutes) / 60)} h ${Number(selected.detailRaw.minutes) % 60}`}
                      {" · "}
                    </span>
                  ) : null}
                  {(
                    selected.detailRaw.leaveDays as Array<{
                      date: string;
                      halfDay: boolean;
                    }>
                  )
                    .map((d) => (d.halfDay ? `${d.date} (½)` : d.date))
                    .join(", ")}
                </div>
              ) : null}

              {(selected.kind === "REMOTE_PLAN" ||
                selected.kind === "REMOTE_EXCEPTION") && (
                <div
                  className="rounded-[12px] p-3"
                  style={{ background: "var(--rh-surface-inset)", border: "1px solid var(--rh-border-subtle)" }}
                >
                  <div className="font-semibold" style={{ color: "var(--rh-text)" }}>
                    {REQUEST_TYPE_LABEL[selected.kind] || selected.kind}
                    {selected.detailRaw.week
                      ? ` · ${String(selected.detailRaw.week)}`
                      : ""}
                  </div>
                  {Array.isArray(selected.detailRaw.dates) &&
                  (selected.detailRaw.dates as string[]).length > 0 ? (
                    <div className="mt-2 text-[12.5px]">
                      <span style={{ color: "var(--rh-text-muted)" }}>Jours TT : </span>
                      {(selected.detailRaw.dates as string[])
                        .map((d) =>
                          new Date(d + "T12:00:00").toLocaleDateString(
                            "fr-FR",
                            { weekday: "short", day: "numeric", month: "short" }
                          )
                        )
                        .join(" · ")}
                    </div>
                  ) : selected.detailRaw.date ? (
                    <div className="mt-2 text-[12.5px]">
                      <span style={{ color: "var(--rh-text-muted)" }}>Date : </span>
                      {String(selected.detailRaw.date)}
                    </div>
                  ) : null}
                  {selected.detailRaw.compensateNextWeek ? (
                    <p className="m-0 mt-2 text-[12px]" style={{ color: "#A16207" }}>
                      Compensation demandée la semaine suivante
                    </p>
                  ) : null}
                  <p
                    className="m-0 mt-2 text-[11.5px]"
                    style={{ color: "var(--rh-text-muted)" }}
                  >
                    Planning équipe ci-dessous — TT validés, en attente, bureau
                    / absents.
                  </p>
                </div>
              )}

              {selected.kind === "CANCEL_REQUEST" ? (
                <div
                  className="rounded-[12px] p-3"
                  style={{
                    background: "var(--rh-surface-inset)",
                    border: "1px solid var(--rh-border-subtle)",
                  }}
                >
                  <div
                    className="font-semibold"
                    style={{ color: "var(--rh-text)" }}
                  >
                    Demande d’annulation
                  </div>
                  <div
                    className="mt-2 grid gap-2 text-[12.5px]"
                    style={{ color: "var(--rh-text-body)" }}
                  >
                    <div>
                      <span style={{ color: "var(--rh-text-muted)" }}>
                        Cible ·{" "}
                      </span>
                      {REQUEST_TYPE_LABEL[
                        String(selected.detailRaw.targetType || "")
                      ] || String(selected.detailRaw.targetType || "—")}{" "}
                      ·{" "}
                      <span className="rh-mono font-semibold">
                        {String(
                          selected.detailRaw.targetReference || "—"
                        )}
                      </span>
                    </div>
                    {selected.detailRaw.targetTitle ? (
                      <div>
                        <span style={{ color: "var(--rh-text-muted)" }}>
                          Intitulé ·{" "}
                        </span>
                        {String(selected.detailRaw.targetTitle)}
                      </div>
                    ) : null}
                    <div>
                      <span style={{ color: "var(--rh-text-muted)" }}>
                        Motif salarié ·{" "}
                      </span>
                      {String(
                        selected.detailRaw.motive ||
                          selected.comment ||
                          "—"
                      )}
                    </div>
                  </div>
                </div>
              ) : null}

              {selected.kind === "PAUSE_AMEND" ? (
                <div
                  className="rounded-[12px] p-3"
                  style={{ background: "var(--rh-surface-inset)", border: "1px solid var(--rh-border-subtle)" }}
                >
                  <div className="font-semibold" style={{ color: "var(--rh-text)" }}>
                    Aménagement horaire
                  </div>
                  <div
                    className="mt-2 grid gap-2 text-[12.5px]"
                    style={{ color: "var(--rh-text-body)" }}
                  >
                    <div>
                      <span style={{ color: "var(--rh-text-muted)" }}>Date · </span>
                      {selected.detailRaw.date
                        ? new Date(
                            String(selected.detailRaw.date) + "T12:00:00"
                          ).toLocaleDateString("fr-FR", {
                            weekday: "long",
                            day: "numeric",
                            month: "long",
                          })
                        : "—"}
                    </div>
                    <div>
                      <span style={{ color: "var(--rh-text-muted)" }}>Pause demandée · </span>
                      <span
                        className="rh-mono font-semibold"
                        style={{ color: LIME }}
                      >
                        {String(selected.detailRaw.fromBreak || "—")} →{" "}
                        {String(selected.detailRaw.toBreak || "—")}
                      </span>
                    </div>
                    {selected.detailRaw.motive || selected.comment ? (
                      <div>
                        <span style={{ color: "var(--rh-text-muted)" }}>Motif · </span>
                        {String(
                          selected.detailRaw.motive || selected.comment || ""
                        )}
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {(selected.kind === "ADDRESS_CHANGE" ||
                selected.kind === "CONTACT_CHANGE") &&
              selected.detailRaw.proposed ? (
                <div
                  className="rounded-[12px] p-3 text-[12.5px]"
                  style={{ background: "var(--rh-surface-inset)", border: "1px solid var(--rh-border-subtle)" }}
                >
                  <div className="font-semibold mb-1" style={{ color: "var(--rh-text)" }}>
                    {REQUEST_TYPE_LABEL[selected.kind]}
                  </div>
                  <pre
                    className="m-0 whitespace-pre-wrap font-sans text-[12px]"
                    style={{ color: "var(--rh-text-body)" }}
                  >
                    {JSON.stringify(selected.detailRaw.proposed, null, 2)}
                  </pre>
                </div>
              ) : null}

              {selected.employeeId ? (
                <button
                  type="button"
                  className="border-0 bg-transparent cursor-pointer text-left text-[12.5px] font-medium p-0"
                  style={{ color: LIME }}
                  onClick={() => onOpenFiche(selected.employeeId)}
                >
                  Voir la fiche collaborateur →
                </button>
              ) : null}
            </div>
          </RhCard>
        ) : null}
      </div>

      {selected && leaveDaysForCompare.length > 0 ? (
        <ApprovalPlanningCompare
          key={`${selected.id}-${leaveDaysForCompare.map((d) => d.date).join(",")}`}
          employeeId={selected.employeeId}
          employeeName={selected.who}
          requestedDays={leaveDaysForCompare}
          onOpenFiche={onOpenFiche}
          variant={
            selected.kind === "REMOTE_PLAN" ||
            selected.kind === "REMOTE_EXCEPTION"
              ? "remote"
              : "leave"
          }
        />
      ) : null}

      {pjPreview ? (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center p-4"
          style={{ background: "rgba(0,0,0,.72)" }}
          onClick={() => setPjPreview(null)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setPjPreview(null);
          }}
          role="presentation"
        >
          <div
            className="relative w-full max-w-[920px] max-h-[90vh] overflow-auto rounded-[14px] p-4"
            style={{ background: "var(--rh-surface-inset)", border: "1px solid var(--rh-border-subtle)" }}
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="Justificatif"
          >
            <div className="mb-3 flex items-center justify-between gap-3">
              <div
                className="text-[13px] font-semibold truncate"
                style={{ color: "var(--rh-text)" }}
              >
                Justificatif · {pjPreview.label}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={pjPreview.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[12px] font-medium"
                  style={{ color: LIME }}
                >
                  Ouvrir
                </a>
                <RhButton
                  variant="secondary"
                  onClick={() => setPjPreview(null)}
                >
                  Fermer
                </RhButton>
              </div>
            </div>
            {/\.pdf($|\?)/i.test(pjPreview.url) ? (
              <iframe
                title="Justificatif"
                src={pjPreview.url}
                className="w-full rounded-[8px] border-0"
                style={{ height: "72vh", background: "#fff" }}
              />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={pjPreview.url}
                alt="Justificatif"
                className="max-w-full mx-auto rounded-[8px]"
                style={{ maxHeight: "72vh" }}
              />
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
