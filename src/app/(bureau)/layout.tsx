import type { Metadata } from "next";
import "./bureau.css";

/** Shell isolé : pas de Sidebar / Header dashboard. */
export const metadata: Metadata = {
  title: "Not Found",
  robots: { index: false, follow: false, nocache: true },
};

export default function BureauPrivateLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
