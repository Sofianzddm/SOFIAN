import type { Metadata } from "next";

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
  return (
    <div className="min-h-screen bg-[#f6f4f1] text-glowup-licorice">
      <main className="px-4 py-8 sm:px-6 lg:px-8">{children}</main>
    </div>
  );
}
