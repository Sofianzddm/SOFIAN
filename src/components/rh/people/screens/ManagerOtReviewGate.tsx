"use client";

/** True si la feuille a des HS 25 % / 50 % (labels inbox). */
export function timesheetDetailHasOt(detail: Record<string, unknown>): boolean {
  const labels = [detail.ot25Label, detail.ot50Label].map((v) =>
    String(v || "")
      .trim()
      .toLowerCase()
  );
  return labels.some((l) => l && l !== "0 h" && l !== "0 h 00" && l !== "0h");
}

export type ManagerReviewChoice = "yes" | "no" | null;

export type ManagerOption = {
  id: string;
  name: string;
  role?: string | null;
};

function isMeaningfulOtLabel(v: unknown): boolean {
  const l = String(v || "")
    .trim()
    .toLowerCase();
  return Boolean(l && l !== "0 h" && l !== "0 h 00" && l !== "0h");
}

/** Approuver HS autorisé seulement si Oui + manager nommé. */
export function canApproveOtReview(
  choice: ManagerReviewChoice,
  reviewedManagerId: string | null | undefined
): boolean {
  return choice === "yes" && Boolean(reviewedManagerId?.trim());
}

/**
 * Attestation HS obligatoire avant validation.
 * Oui → qui a vu (manager nommé). Non → refuse.
 */
export function ManagerOtReviewGate({
  value,
  onChange,
  managers,
  reviewedManagerId,
  onReviewedManagerIdChange,
  defaultManagerId,
  ot25Label,
  ot50Label,
  onRefuseSuggested,
}: {
  value: ManagerReviewChoice;
  onChange: (next: ManagerReviewChoice) => void;
  managers: ManagerOption[];
  reviewedManagerId: string | null;
  onReviewedManagerIdChange: (id: string | null) => void;
  defaultManagerId?: string | null;
  ot25Label?: string | null;
  ot50Label?: string | null;
  onRefuseSuggested?: () => void;
}) {
  const bits: string[] = [];
  if (isMeaningfulOtLabel(ot25Label)) bits.push(`25 % · ${ot25Label}`);
  if (isMeaningfulOtLabel(ot50Label)) bits.push(`50 % · ${ot50Label}`);

  const options = managers.slice();
  if (
    defaultManagerId &&
    !options.some((m) => m.id === defaultManagerId)
  ) {
    options.unshift({
      id: defaultManagerId,
      name: "Manager N+1 (fiche collab)",
      role: "MANAGER",
    });
  }

  function pickYes() {
    onChange("yes");
    if (!reviewedManagerId) {
      const preferred =
        (defaultManagerId &&
          options.some((m) => m.id === defaultManagerId) &&
          defaultManagerId) ||
        options[0]?.id ||
        null;
      onReviewedManagerIdChange(preferred);
    }
  }

  function pickNo() {
    onChange("no");
    onReviewedManagerIdChange(null);
  }

  return (
    <div
      className="rounded-[14px] px-4 py-3.5"
      role="group"
      aria-labelledby="rh-ot-review-title"
      style={{
        background:
          value === "no"
            ? "rgba(220,38,38,.06)"
            : value === "yes"
              ? "rgba(15,118,110,.07)"
              : "rgba(180,83,9,.08)",
        border: `1.5px solid ${
          value === "no"
            ? "rgba(220,38,38,.35)"
            : value === "yes"
              ? "rgba(15,118,110,.35)"
              : "rgba(180,83,9,.4)"
        }`,
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span
          className="rounded-[6px] px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.06em]"
          style={{
            background: "#0A0A0A",
            color: "#FFFFFF",
          }}
        >
          Obligatoire
        </span>
        <span
          className="text-[11px] font-semibold uppercase tracking-[0.06em]"
          style={{ color: "var(--rh-text-muted)" }}
        >
          Contrôle heures sup
        </span>
      </div>

      <div
        id="rh-ot-review-title"
        className="mt-2 text-[15px] font-semibold"
        style={{ color: "var(--rh-text)" }}
      >
        Ces HS ont-elles été vues avec un manager ?
      </div>

      {bits.length > 0 ? (
        <p
          className="rh-mono m-0 mt-1.5 text-[12px]"
          style={{ color: "var(--rh-text-body)" }}
        >
          {bits.join("  ·  ")}
        </p>
      ) : null}

      <p
        className="m-0 mt-1.5 text-[12.5px] leading-[1.45]"
        style={{ color: "var(--rh-text-muted)" }}
      >
        Sans échange manager / collab, la feuille ne peut pas être validée.
        Si non vues → refuse. Si oui → indique{" "}
        <strong style={{ color: "var(--rh-text)", fontWeight: 650 }}>
          quel manager
        </strong>
        .
      </p>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={pickYes}
          className="border-0 cursor-pointer rounded-[10px] px-3.5 py-2 text-[12.5px] font-semibold"
          style={{
            background: value === "yes" ? "#0A0A0A" : "var(--rh-surface)",
            color: value === "yes" ? "#FFFFFF" : "var(--rh-text)",
            outline:
              value === "yes" ? "none" : "1px solid var(--rh-border-control)",
          }}
        >
          Oui — vues ensemble
        </button>
        <button
          type="button"
          onClick={pickNo}
          className="border-0 cursor-pointer rounded-[10px] px-3.5 py-2 text-[12.5px] font-semibold"
          style={{
            background: value === "no" ? "#DC2626" : "var(--rh-surface)",
            color: value === "no" ? "#FFFFFF" : "var(--rh-text)",
            outline:
              value === "no" ? "none" : "1px solid var(--rh-border-control)",
          }}
        >
          Non — pas vues
        </button>
      </div>

      {value === "yes" ? (
        <div className="mt-3 flex flex-col gap-1.5">
          <label
            htmlFor="rh-ot-reviewed-manager"
            className="text-[12px] font-semibold"
            style={{ color: "var(--rh-text)" }}
          >
            Avec quel manager ? <span style={{ color: "#DC2626" }}>*</span>
          </label>
          <select
            id="rh-ot-reviewed-manager"
            className="rh-input"
            value={reviewedManagerId || ""}
            onChange={(e) =>
              onReviewedManagerIdChange(e.target.value || null)
            }
            required
          >
            <option value="">— Choisir le manager —</option>
            {options.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
                {m.role === "HR"
                  ? " (RH)"
                  : m.role === "MANAGER"
                    ? " (Manager)"
                    : ""}
                {defaultManagerId && m.id === defaultManagerId
                  ? " · N+1"
                  : ""}
              </option>
            ))}
          </select>
          {options.length === 0 ? (
            <p
              className="m-0 text-[12px]"
              style={{ color: "#DC2626" }}
            >
              Aucun manager disponible dans l’annuaire — contacte les RH.
            </p>
          ) : !reviewedManagerId ? (
            <p
              className="m-0 text-[12px] font-medium"
              style={{ color: "#B45309" }}
            >
              Sélectionne le manager pour débloquer Approuver.
            </p>
          ) : (
            <p
              className="m-0 text-[12.5px] font-medium"
              style={{ color: "#0F766E" }}
            >
              OK — tu peux approuver la feuille.
            </p>
          )}
        </div>
      ) : null}

      {value === null ? (
        <p
          className="m-0 mt-2.5 text-[12px] font-medium"
          style={{ color: "#B45309" }}
        >
          Réponse obligatoire : Oui (+ manager) ou Non (refus).
        </p>
      ) : null}

      {value === "no" ? (
        <div className="mt-2.5 flex flex-col gap-2 sm:flex-row sm:items-center">
          <p
            className="m-0 text-[12.5px] font-medium"
            style={{ color: "#DC2626" }}
          >
            Pas vues → refuse la feuille (Approuver reste bloqué).
          </p>
          {onRefuseSuggested ? (
            <button
              type="button"
              onClick={onRefuseSuggested}
              className="border-0 cursor-pointer rounded-[10px] px-3.5 py-2 text-[12.5px] font-semibold shrink-0"
              style={{ background: "#DC2626", color: "#FFFFFF" }}
            >
              Refuser maintenant
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export const MANAGER_OT_REFUSE_NOTE =
  "Heures supplémentaires non vues avec le manager";
