import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { requireBureauPageAccess } from "@/lib/bureau";
import { BureauClient } from "./BureauClient";

export const dynamic = "force-dynamic";

/** Hyper privé : absent du menu, 404 sauf Sofian. */
export const metadata: Metadata = {
  title: "Not Found",
  robots: { index: false, follow: false, nocache: true },
};

export default async function BureauPage() {
  const access = await requireBureauPageAccess();
  if (!access.ok) notFound();
  return <BureauClient />;
}
