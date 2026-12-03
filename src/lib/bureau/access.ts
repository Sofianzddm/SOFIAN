import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getAppSession } from "@/lib/getAppSession";
import { isSofianAdminEmail } from "@/lib/account-access-lock";

/** Accès Bureau Patron : Sofian uniquement (même gate que Ops Pulse). */
export function canAccessBureau(email: string | null | undefined): boolean {
  return isSofianAdminEmail(email);
}

export async function requireBureauPageAccess(): Promise<
  | { ok: true; email: string }
  | { ok: false }
> {
  const session = await getServerSession(authOptions);
  const email = session?.user?.email || null;
  if (!canAccessBureau(email)) return { ok: false };
  return { ok: true, email: email! };
}

export async function requireBureauSessionApi(
  request: NextRequest
): Promise<
  | { ok: true; email: string; userId: string }
  | { ok: false; response: NextResponse }
> {
  const session = await getAppSession(request);
  if (!session?.user?.email || !canAccessBureau(session.user.email)) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Not found" }, { status: 404 }),
    };
  }
  return {
    ok: true,
    email: session.user.email,
    userId: session.user.id,
  };
}

/**
 * Auth Bearer pour Custom GPT Actions.
 * Header: Authorization: Bearer ${BUREAU_CHATGPT_TOKEN}
 */
export function requireBureauChatgptToken(
  request: NextRequest
): { ok: true } | { ok: false; response: NextResponse } {
  const secret = process.env.BUREAU_CHATGPT_TOKEN?.trim();
  if (!secret) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "BUREAU_CHATGPT_TOKEN non configuré" },
        { status: 503 }
      ),
    };
  }
  const auth = request.headers.get("authorization") || "";
  if (auth !== `Bearer ${secret}`) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }
  return { ok: true };
}
