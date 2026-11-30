import type { NextRequest } from "next/server";

/** Auth interne worker/cron (Bearer CRON_SECRET et/ou INTERNAL_JOB_SECRET). */
export function isInternalJobAuth(request: NextRequest): boolean {
  const auth = request.headers.get("authorization") || "";
  const secrets = [
    process.env.CRON_SECRET?.trim(),
    process.env.INTERNAL_JOB_SECRET?.trim(),
  ].filter((s): s is string => Boolean(s));
  // Accepte l’un OU l’autre : le VPS n’a parfois que INTERNAL_JOB_SECRET.
  if (secrets.some((secret) => auth === `Bearer ${secret}`)) return true;
  if (request.headers.get("x-glowup-job-kick") === "1" && secrets.length === 0) {
    return process.env.NODE_ENV !== "production";
  }
  return false;
}

/** True quand le worker Contabo consomme les jobs (Vercel ne doit plus /process). */
export function isCastingFitExternalWorker(): boolean {
  return String(process.env.CASTING_FIT_EXTERNAL_WORKER || "").trim() === "1";
}

export function appBaseUrl(): string {
  const explicit = (
    process.env.APP_URL ||
    process.env.NEXTAUTH_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.NEXT_PUBLIC_BASE_URL ||
    ""
  )
    .trim()
    .replace(/\/$/, "");
  // Domaine custom en priorité : self-HTTP vers VERCEL_URL (*.vercel.app)
  // plante souvent en « fetch failed » depuis une Serverless.
  if (
    explicit &&
    !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(explicit)
  ) {
    return explicit;
  }
  if (process.env.VERCEL_URL?.trim()) {
    return `https://${process.env.VERCEL_URL.replace(/^https?:\/\//, "")}`;
  }
  return explicit || "http://127.0.0.1:3000";
}

export function internalJobHeaders(): Record<string, string> {
  const secret =
    process.env.CRON_SECRET?.trim() ||
    process.env.INTERNAL_JOB_SECRET?.trim() ||
    "";
  return {
    "Content-Type": "application/json",
    ...(secret ? { Authorization: `Bearer ${secret}` } : {}),
    "x-glowup-job-kick": "1",
  };
}
