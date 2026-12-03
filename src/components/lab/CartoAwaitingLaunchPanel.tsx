"use client";

import { useCallback, useEffect, useState } from "react";

export type CartoAwaitingLaunchItem = {
  key: string;
  brandName: string;
  marqueId: string | null;
  marketsNeeded?: Array<"FR" | "BE">;
  sourceLabel?: string;
  emailableCount?: number;
  emailableFr?: number;
  emailableBe?: number;
};

export type CartoAwaitingLaunchTarget = {
  key: string;
  company: string;
  market: "FR" | "BENELUX" | "BOTH";
  marqueId: string | null;
};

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

  useEffect(() => {
    void load();
  }, [load]);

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

      {error ? (
        <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      ) : null}

      {loading && items.length === 0 ? (
        <p className="py-6 text-center text-sm text-sky-900/70">Chargement…</p>
      ) : items.length === 0 ? (
        <p className="rounded-lg border border-dashed border-sky-200 bg-white/70 px-4 py-6 text-center text-sm text-sky-900/80">
          File vide — rien à lancer pour le moment.
        </p>
      ) : (
        <ul className="max-h-[28rem] space-y-1.5 overflow-y-auto">
          {items.map((item) => {
            const busy = launchingKey === item.key;
            return (
              <li
                key={item.key}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-sky-200 bg-white px-3 py-2 text-sm"
              >
                <span className="min-w-0 flex-1 font-medium text-gray-900">
                  {item.brandName}
                </span>
                <span className="shrink-0 text-xs text-gray-500">
                  {marketBadge(item)}
                  {item.sourceLabel ? ` · ${item.sourceLabel}` : ""}
                </span>
                <button
                  type="button"
                  disabled={disabled || busy}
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
          {items.length} marque{items.length > 1 ? "s" : ""} — tu peux en
          lancer plusieurs (max 15 Contabo).
        </p>
      ) : null}
    </div>
  );
}
