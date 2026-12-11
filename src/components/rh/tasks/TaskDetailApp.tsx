"use client";

import { Suspense } from "react";
import { useRouter } from "next/navigation";
import { RhDataProvider, useRhData } from "@/components/rh/RhDataContext";
import { TaskDetailPage } from "@/components/rh/tasks/TaskDetailPage";
import { LIME } from "@/components/rh/mock/shared";
import "@/styles/ui-fonts.css";
import "@/components/rh/tokens.css";

function TaskDetailInner({
  taskId,
  mode,
  variant,
}: {
  taskId: string;
  mode: "manage" | "mine";
  variant: "embedded" | "standalone";
}) {
  const router = useRouter();
  const { me, employees, loading, error } = useRhData();

  if (error === "NO_RH_PROFILE") {
    router.replace("/rh/login");
    return null;
  }

  const light = variant === "embedded";
  const shellBg = light ? "transparent" : "var(--rh-bg)";
  const shellFg = light ? "#6b7280" : "var(--rh-text-muted)";
  const backHref = mode === "manage" ? "/hub" : "/rh/espace?tab=tasks";

  if (loading && !me) {
    return (
      <div
        className="grid place-items-center text-[14px] py-16"
        style={{ background: shellBg, color: shellFg }}
      >
        Chargement…
      </div>
    );
  }

  if (!me) {
    return (
      <div
        className="grid place-items-center text-[14px] py-16"
        style={{ background: shellBg, color: shellFg }}
      >
        Session requise
      </div>
    );
  }

  return (
    <div
      className={`rh-root ${light ? "rh-hub-light" : ""}`}
      style={
        {
          "--rh-font":
            "var(--font-rh-sans), 'Space Grotesk', system-ui, sans-serif",
          "--rh-mono":
            "var(--font-rh-mono), 'JetBrains Mono', ui-monospace, monospace",
          fontFamily: "var(--rh-font)",
          minHeight: light ? undefined : "100vh",
          background: light ? "transparent" : "var(--rh-bg)",
        } as React.CSSProperties
      }
    >
      <TaskDetailPage
        taskId={taskId}
        mode={mode}
        meId={me.employee.id}
        backHref={backHref}
        employees={employees.map((e) => ({
          id: String(e.id),
          name: String(e.name || "—"),
          initials: String(e.initials || "??"),
          avatarColor: String(e.avatarColor || LIME),
          avatarUrl: (e.avatarUrl as string | null) || null,
          department: String(e.department || ""),
          jobTitle: String(e.jobTitle || ""),
        }))}
      />
    </div>
  );
}

export function TaskDetailApp({
  taskId,
  mode,
  variant = "embedded",
}: {
  taskId: string;
  mode: "manage" | "mine";
  variant?: "embedded" | "standalone";
}) {
  return (
    <RhDataProvider loadPeople>
      <Suspense
        fallback={
          <div className="py-16 text-center text-sm text-gray-500">
            Chargement…
          </div>
        }
      >
        <TaskDetailInner taskId={taskId} mode={mode} variant={variant} />
      </Suspense>
    </RhDataProvider>
  );
}
