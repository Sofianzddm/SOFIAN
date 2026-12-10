"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

export type CartoAwaitingSourceKind = "pipeline" | "projet" | "gift";
type SourceFilter = "all" | CartoAwaitingSourceKind;

type AwaitingContext = {
  missionId?: string;
  kind?: CartoAwaitingSourceKind;
  label?: string;
  talentName?: string;
  creatorName?: string;
  marketNeeded?: "FR" | "BE";
};

export type CartoAwaitingLaunchItem = {
  key: string;
  brandName: string;
  marqueId: string | null;
  fichePath?: string | null;
  marketsNeeded?: Array<"FR" | "BE">;
  sourceLabel?: string;
  sources?: CartoAwaitingSourceKind[];
  emailableCount?: number;
  emailableFr?: number;
  emailableBe?: number;
  contexts?: AwaitingContext[];
};

export type CartoAwaitingLaunchTarget = {
  key: string;
  company: string;
  market: "FR" | "BENELUX" | "BOTH";
  marqueId: string | null;
};

type TalentOption = {
  id: string;
  prenom: string | null;
  nom: string | null;
};

const SOURCE_FILTERS: Array<{
  id: SourceFilter;
  label: string;
}> = [
  { id: "all", label: "Tous" },
  { id: "pipeline", label: "Pipeline indiv" },
  { id: "projet", label: "Projet" },
  { id: "gift", label: "Gift" },
];

function marketFromItem(
  item: CartoAwaitingLaunchItem
): "FR" | "BENELUX" | "BOTH" {
  const markets = Array.isArray(item.marketsNeeded) ? item.marketsNeeded : [];
  const needsFr = markets.includes("FR");
  const needsBe = markets.includes("BE");
  if (needsFr && needsBe) return "BOTH";
  if (needsBe && !needsFr) return "BENELUX";
  return "FR";
}

function marketBadge(item: CartoAwaitingLaunchItem): string {
  const m = marketFromItem(item);
  if (m === "BOTH") return "🇫🇷 + 🇧🇪";
  if (m === "BENELUX") return "🇧🇪 BE";
  return "🇫🇷 FR";
}

function itemSources(item: CartoAwaitingLaunchItem): CartoAwaitingSourceKind[] {
  if (Array.isArray(item.sources) && item.sources.length > 0) {
    return item.sources;
  }
  // Fallback si l’API ne renvoie que sourceLabel
  const label = String(item.sourceLabel || "").toLowerCase();
  const out: CartoAwaitingSourceKind[] = [];
  if (/pipeline/.test(label)) out.push("pipeline");
  if (/projet|outreach|campagne/.test(label)) out.push("projet");
  if (/gift|gifting/.test(label)) out.push("gift");
  return out;
}

function contextTalentName(ctx: AwaitingContext): string {
  return String(ctx.talentName || ctx.creatorName || "").trim();
}

function itemTalentNames(item: CartoAwaitingLaunchItem): string[] {
  const names = new Set<string>();
  for (const ctx of Array.isArray(item.contexts) ? item.contexts : []) {
    const name = contextTalentName(ctx);
    if (name) names.add(name);
  }
  return Array.from(names);
}

function talentDisplayName(t: TalentOption): string {
  return `${t.prenom || ""} ${t.nom || ""}`.trim() || t.id;
}

type Props = {
  launchingKey?: string | null;
  disabled?: boolean;
  onLaunch: (target: CartoAwaitingLaunchTarget) => void | Promise<void>;
};

export function CartoAwaitingLaunchPanel({
  launchingKey = null,
  disabled = false,
  onLaunch,
}: Props) {
  const [items, setItems] = useState<CartoAwaitingLaunchItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [talents, setTalents] = useState<TalentOption[]>([]);
  const [selectedTalentId, setSelectedTalentId] = useState("");
  const [marking, setMarking] = useState(false);
  const [markMessage, setMarkMessage] = useState<string | null>(null);
  const [resolvingKey, setResolvingKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/enrichissement/awaiting-marques");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Impossible de charger la file");
      }
      const list = Array.isArray(data.items)
        ? (data.items as CartoAwaitingLaunchItem[])
        : [];
      setItems(list);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur");
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadTalents = useCallback(async () => {
    try {
      const res = await fetch("/api/talents");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return;
      const list = Array.isArray(data)
        ? data
        : Array.isArray(data.talents)
          ? data.talents
          : [];
      setTalents(
        list
          .map((t: { id?: string; prenom?: string | null; nom?: string | null }) => ({
            id: String(t.id || ""),
            prenom: t.prenom ?? null,
            nom: t.nom ?? null,
          }))
          .filter((t: TalentOption) => t.id)
          .sort((a: TalentOption, b: TalentOption) =>
            talentDisplayName(a).localeCompare(talentDisplayName(b), "fr")
          )
      );
    } catch {
      /* ignore — sélecteur optionnel */
    }
  }, []);

  useEffect(() => {
    void load();
    void loadTalents();
  }, [load, loadTalents]);

  const selectedTalent = useMemo(
    () => talents.find((t) => t.id === selectedTalentId) || null,
    [talents, selectedTalentId]
  );
  const selectedTalentName = selectedTalent
    ? talentDisplayName(selectedTalent)
    : "";

  const sourceCounts = useMemo(() => {
    const counts: Record<CartoAwaitingSourceKind, number> = {
      pipeline: 0,
      projet: 0,
      gift: 0,
    };
    for (const item of items) {
      const sources = itemSources(item);
      if (sources.includes("pipeline")) counts.pipeline += 1;
      if (sources.includes("projet")) counts.projet += 1;
      if (sources.includes("gift")) counts.gift += 1;
    }
    return counts;
  }, [items]);

  const filteredItems = useMemo(() => {
    let list = items;
    if (sourceFilter !== "all") {
      list = list.filter((item) => itemSources(item).includes(sourceFilter));
    }
    if (selectedTalentName) {
      list = list.filter((item) =>
        itemTalentNames(item).some(
          (name) => name.toLowerCase() === selectedTalentName.toLowerCase()
        )
      );
    }
    return list;
  }, [items, sourceFilter, selectedTalentName]);

  const markForTalent = useCallback(async () => {
    if (!selectedTalentId || marking) return;
    setMarking(true);
    setMarkMessage(null);
    setError(null);
    try {
      const res = await fetch(
        "/api/enrichissement/awaiting-marques/mark-for-talent",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ talentId: selectedTalentId }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Impossible de noter les missions");
      }
      setMarkMessage(String(data.message || "OK"));
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur");
    } finally {
      setMarking(false);
    }
  }, [selectedTalentId, marking, load]);

  const ficheHref = (item: CartoAwaitingLaunchItem): string | null => {
    if (item.fichePath) return item.fichePath;
    if (item.marqueId) return `/marques/${item.marqueId}`;
    return null;
  };

  /** Sort de la file dès que tu cliques Prêt (force — ton jugement prime). */
  const markReady = useCallback(
    async (item: CartoAwaitingLaunchItem) => {
      if (resolvingKey || disabled) return;
      setResolvingKey(item.key);
      setError(null);
      setMarkMessage(null);
      try {
        if (item.marqueId) {
          const res = await fetch(
            "/api/enrichissement/awaiting-marques/resolve",
            {
              method: "POST",
              credentials: "include",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ marqueId: item.marqueId, force: true }),
            }
          );
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(data.error || "Impossible de sortir de la file.");
          }
          setMarkMessage(
            data.message || `${item.brandName} sortie de la file.`
          );
        } else {
          const missionIds = (item.contexts || [])
            .map((c) => String(c.missionId || "").trim())
            .filter(Boolean);
          if (missionIds.length === 0) {
            throw new Error("Pas de mission / fiche à valider.");
          }
          for (const id of missionIds) {
            const res = await fetch(
              `/api/strategy/contact-missions/${id}/resolve-enrichissement`,
              {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ force: true }),
              }
            );
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
              throw new Error(data.error || "Impossible de valider.");
            }
          }
          setMarkMessage(`${item.brandName} sortie de la file.`);
        }
        await load();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Erreur");
      } finally {
        setResolvingKey(null);
      }
    },
    [resolvingKey, disabled, load]
  );

  return (
    <div className="space-y-3 rounded-xl border border-sky-200 bg-sky-50/50 p-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-sky-800">
            File d’enrichissement
          </p>
          <p className="mt-0.5 text-sm text-sky-950">
            Marques en attente CRM — clique <strong>Lancer</strong> pour
            démarrer l’analyse Contabo.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="rounded-lg border border-sky-300 bg-white px-3 py-1.5 text-xs font-semibold text-sky-900 disabled:opacity-50"
        >
          {loading ? "Chargement…" : "Rafraîchir"}
        </button>
      </div>

      <div className="flex flex-wrap items-end gap-2 rounded-xl bg-white p-2.5 ring-1 ring-sky-200/80">
        <label className="min-w-[12rem] flex-1 text-xs font-semibold text-sky-900/80">
          Talent
          <select
            value={selectedTalentId}
            onChange={(e) => {
              setSelectedTalentId(e.target.value);
              setMarkMessage(null);
            }}
            className="mt-1 w-full rounded-lg border border-sky-200 bg-white px-2.5 py-2 text-sm font-medium text-gray-900"
          >
            <option value="">Tous les talents</option>
            {talents.map((t) => (
              <option key={t.id} value={t.id}>
                {talentDisplayName(t)}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          disabled={!selectedTalentId || marking || disabled}
          onClick={() => void markForTalent()}
          className="rounded-lg bg-sky-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
          title="Pose en file toutes les missions ouvertes du talent qui ont &lt; 2 emails"
        >
          {marking ? "Notation…" : "Noter tout à enrichir"}
        </button>
        {selectedTalentId ? (
          <button
            type="button"
            onClick={() => {
              setSelectedTalentId("");
              setMarkMessage(null);
            }}
            className="rounded-lg border border-sky-200 bg-white px-3 py-2 text-xs font-semibold text-sky-900"
          >
            Effacer filtre
          </button>
        ) : null}
      </div>
      {markMessage ? (
        <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
          {markMessage}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-1.5 rounded-xl bg-white p-1 ring-1 ring-sky-200/80">
        {SOURCE_FILTERS.map((f) => {
          const active = sourceFilter === f.id;
          const count =
            f.id === "all"
              ? items.length
              : sourceCounts[f.id];
          return (
            <button
              key={f.id}
              type="button"
              onClick={() => setSourceFilter(f.id)}
              className={`min-w-[6.5rem] flex-1 rounded-lg px-3 py-2 text-left text-sm font-semibold transition ${
                active
                  ? "bg-sky-900 text-white shadow-sm"
                  : "text-sky-900/70 hover:bg-sky-50"
              }`}
            >
              {f.label}
              <span
                className={`ml-1.5 text-xs tabular-nums ${
                  active ? "opacity-75" : "opacity-60"
                }`}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {error ? (
        <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      ) : null}

      {loading && items.length === 0 ? (
        <p className="py-6 text-center text-sm text-sky-900/70">Chargement…</p>
      ) : filteredItems.length === 0 ? (
        <p className="rounded-lg border border-dashed border-sky-200 bg-white/70 px-4 py-6 text-center text-sm text-sky-900/80">
          {items.length === 0
            ? selectedTalentId
              ? "Rien en file pour ce talent — utilise « Noter tout à enrichir »."
              : "File vide — rien à lancer pour le moment."
            : selectedTalentName
              ? `Aucune marque pour ${selectedTalentName} (filtre actif).`
              : "Aucune marque pour ce filtre."}
        </p>
      ) : (
        <ul className="max-h-[28rem] space-y-1.5 overflow-y-auto">
          {filteredItems.map((item) => {
            const busy = launchingKey === item.key;
            const resolving = resolvingKey === item.key;
            const talentNames = itemTalentNames(item);
            const href = ficheHref(item);
            return (
              <li
                key={item.key}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-sky-200 bg-white px-3 py-2 text-sm"
              >
                <span className="min-w-0 flex-1 font-medium text-gray-900">
                  {item.brandName}
                  {talentNames.length > 0 ? (
                    <span className="mt-0.5 block text-xs font-normal text-gray-500">
                      {talentNames.join(" · ")}
                    </span>
                  ) : null}
                </span>
                <span className="shrink-0 text-xs text-gray-500">
                  {marketBadge(item)}
                  {item.sourceLabel ? ` · ${item.sourceLabel}` : ""}
                </span>
                {href ? (
                  <a
                    href={href}
                    target="_blank"
                    rel="noreferrer"
                    className="shrink-0 rounded-md border border-sky-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-sky-900 hover:bg-sky-50"
                  >
                    Ouvrir fiche
                  </a>
                ) : null}
                <button
                  type="button"
                  disabled={disabled || busy || resolving}
                  onClick={() => void markReady(item)}
                  className="shrink-0 rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-900 disabled:opacity-50"
                  title="Sort immédiatement de la file (tu décides)"
                >
                  {resolving ? "…" : "Prêt"}
                </button>
                <button
                  type="button"
                  disabled={disabled || busy || resolving}
                  onClick={() =>
                    void onLaunch({
                      key: item.key,
                      company: item.brandName,
                      market: marketFromItem(item),
                      marqueId: item.marqueId,
                    })
                  }
                  className="shrink-0 rounded-md bg-gray-900 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                >
                  {busy ? "Lancement…" : "Lancer"}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {items.length > 0 ? (
        <p className="text-xs text-sky-900/70">
          {selectedTalentName || sourceFilter !== "all"
            ? `${filteredItems.length} / ${items.length} marque${
                items.length > 1 ? "s" : ""
              }`
            : `${items.length} marque${items.length > 1 ? "s" : ""}`}{" "}
          — tu peux en lancer plusieurs (max Contabo).
        </p>
      ) : null}
    </div>
  );
}
