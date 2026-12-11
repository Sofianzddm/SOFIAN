import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import {
  displayName,
  initials,
  requireRhSessionFromRequest,
} from "@/lib/rh/auth";
import { getBalancesForEmployee } from "@/lib/rh/leave";
import { computeTrForMonth } from "@/lib/rh/expenses";
import { minutesToLabel } from "@/lib/rh/calculations";
import { isoWeekInfo } from "@/lib/rh/workflow";

export async function GET(request: NextRequest) {
  const session = await requireRhSessionFromRequest(request);
  if (!session) {
    return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  }
  const emp = session.employee;
  const balances = await getBalancesForEmployee(emp.id, emp.hireDate);
  const bookable = balances.reduce((s, b) => s + b.bookable, 0);
  const cpBalances = balances.filter((b) => b.accountCode === "CP");
  const cpRemaining = cpBalances.reduce((s, b) => s + b.remaining, 0);
  const cpBookable = cpBalances.reduce((s, b) => s + b.bookable, 0);

  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const tsMonth = await prisma.rhTimesheet.findMany({
    where: {
      employeeId: emp.id,
      weekStart: { gte: monthStart },
      status: { in: ["APPROVED", "SIGNED", "SUBMITTED"] },
    },
  });
  const ot25 = tsMonth.reduce((s, t) => s + t.ot25Minutes, 0);
  const ot50 = tsMonth.reduce((s, t) => s + t.ot50Minutes, 0);

  const drafts = await prisma.rhExpenseReport.findMany({
    where: { employeeId: emp.id, status: "DRAFT" },
  });
  const fraisTotal = drafts.reduce((s, r) => s + Number(r.totalAmount), 0);

  const pending = await prisma.rhRequest.findMany({
    where: {
      employeeId: emp.id,
      status: { in: ["PENDING", "PAUSED"] },
    },
    orderBy: { createdAt: "desc" },
    take: 10,
  });

  // Refus récents (30 j) — visibles sur l’accueil avec le motif
  const refusedSince = new Date();
  refusedSince.setDate(refusedSince.getDate() - 30);
  const recentRefused = await prisma.rhRequest.findMany({
    where: {
      employeeId: emp.id,
      status: "REFUSED",
      reviewedAt: { gte: refusedSince },
      type: {
        in: [
          "LEAVE",
          "UNPAID_LEAVE",
          "TIMESHEET",
          "REMOTE_PLAN",
          "REMOTE_EXCEPTION",
          "EXPENSE",
        ],
      },
    },
    orderBy: { reviewedAt: "desc" },
    take: 8,
  });

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);

  const awayToday = await prisma.rhLeaveDay.findMany({
    where: {
      date: today,
      employee: { department: emp.department, actif: true },
      OR: [
        { requestId: null },
        { request: { status: { in: ["APPROVED", "PENDING", "SIGNED"] } } },
      ],
    },
    include: {
      employee: {
        include: { user: { select: { prenom: true, nom: true } } },
      },
    },
  });

  const remoteDecls = await prisma.rhRemoteDeclaration.findMany({
    where: {
      employee: { department: emp.department, actif: true },
      weekStart: { lte: today },
      weekEnd: { gte: today },
    },
    include: {
      employee: {
        include: { user: { select: { prenom: true, nom: true } } },
      },
    },
  });
  const todayKey = today.toISOString().slice(0, 10);
  const remoteToday = remoteDecls.filter((r) =>
    r.declaredDates.some((d) => d.toISOString().slice(0, 10) === todayKey)
  );

  const unlock = new Date(emp.hireDate);
  unlock.setFullYear(unlock.getFullYear() + 1);

  const tr = await computeTrForMonth({
    employeeId: emp.id,
    year: now.getFullYear(),
    month: now.getMonth() + 1,
  });

  const info = isoWeekInfo(today);

  // Rappels pédagogiques (récup qui expire, timesheet non soumise, NDF brouillon)
  const reminders: Array<{
    id: string;
    bar: string;
    tag: string;
    tagBg: string;
    title: string;
    meta: string;
    cta: string;
    target:
      | "leave"
      | "time"
      | "expenses"
      | "requests"
      | "remote"
      | "folder"
      | "tasks";
    urgent?: boolean;
  }> = [];

  const openTasks = await prisma.rhTask.findMany({
    where: {
      archivedAt: null,
      status: { in: ["TODO", "IN_PROGRESS", "BLOCKED"] },
      OR: [
        { assigneeId: emp.id },
        { assignees: { some: { employeeId: emp.id } } },
      ],
    },
    orderBy: [{ priority: "desc" }, { dueAt: "asc" }],
    take: 8,
  });
  const openTasksCount = openTasks.length;
  const overdueTasks = openTasks.filter(
    (t) => t.dueAt && t.dueAt.getTime() < today.getTime()
  );
  if (overdueTasks.length > 0) {
    reminders.push({
      id: "tasks-overdue",
      bar: "#DC2626",
      tag: "Tâches",
      tagBg: "#DC2626",
      title:
        overdueTasks.length === 1
          ? `Tâche en retard : ${overdueTasks[0].title}`
          : `${overdueTasks.length} tâches en retard`,
      meta: overdueTasks
        .slice(0, 2)
        .map((t) => t.title)
        .join(" · "),
      cta: "Voir",
      target: "tasks",
      urgent: true,
    });
  } else if (openTasksCount > 0) {
    reminders.push({
      id: "tasks-open",
      bar: "#4338CA",
      tag: "Tâches",
      tagBg: "#4338CA",
      title:
        openTasksCount === 1
          ? `1 tâche à traiter : ${openTasks[0].title}`
          : `${openTasksCount} tâches à traiter`,
      meta: openTasks
        .slice(0, 2)
        .map((t) => t.title)
        .join(" · "),
      cta: "Ouvrir",
      target: "tasks",
    });
  }

  // Présence / TT de la semaine
  const weekPlaces = await prisma.rhWorkDay.findMany({
    where: {
      employeeId: emp.id,
      date: { gte: info.weekStart, lte: info.weekEnd },
    },
  });
  const remoteApproved = weekPlaces.filter((p) => p.place === "REMOTE").length;
  const pendingTt = await prisma.rhRequest.findFirst({
    where: {
      employeeId: emp.id,
      type: "REMOTE_PLAN",
      status: "PENDING",
      dateFrom: { lte: info.weekEnd },
      dateTo: { gte: info.weekStart },
    },
    orderBy: { createdAt: "desc" },
  });
  const pendingTtDates =
    (pendingTt?.payload as { dates?: string[] } | null)?.dates?.length ?? 0;

  if (pendingTt) {
    reminders.push({
      id: "tt-pending",
      bar: "#4338CA",
      tag: "TT",
      tagBg: "#4338CA",
      title: pendingTt.title,
      meta: `${pendingTt.reference} · en attente de validation manager`,
      cta: "Voir",
      target: "requests",
      urgent: true,
    });
  } else if (
    emp.remoteAgreement > 0 &&
    remoteApproved === 0 &&
    today.getDay() !== 0 &&
    today.getDay() !== 6
  ) {
    reminders.push({
      id: "tt-declare",
      bar: "#4338CA",
      tag: "Présence",
      tagBg: "#4338CA",
      title: "Déclare ta présence de la semaine",
      meta: `Droit ${emp.remoteAgreement} j TT — le TT part en validation`,
      cta: "Déclarer",
      target: "remote",
    });
  }

  const addrPending = await prisma.rhRequest.findFirst({
    where: {
      employeeId: emp.id,
      type: "ADDRESS_CHANGE",
      status: "PENDING",
    },
  });
  if (addrPending) {
    reminders.push({
      id: "addr-pending",
      bar: "#4338CA",
      tag: "Adresse",
      tagBg: "#4338CA",
      title: "Adresse TT en validation",
      meta: addrPending.reference,
      cta: "Voir",
      target: "requests",
    });
  }
  const empRow = await prisma.rhEmployee.findUnique({
    where: { id: emp.id },
    select: { remoteAddressLine1: true },
  });
  if (!empRow?.remoteAddressLine1 && emp.remoteAgreement > 0 && !addrPending) {
    reminders.push({
      id: "addr-missing",
      bar: "#A16207",
      tag: "Adresse",
      tagBg: "#A16207",
      title: "Renseigne ton adresse de télétravail",
      meta: "Validation RH obligatoire",
      cta: "Compléter",
      target: "folder",
    });
  }
  void pendingTtDates;

  const recupBal = balances.find((b) => b.accountCode === "RECUP" && b.bookable > 0);
  if (recupBal?.expiresOn) {
    const daysLeft = Math.ceil(
      (recupBal.expiresOn.getTime() - today.getTime()) / 86400000
    );
    if (daysLeft <= 45) {
      reminders.push({
        id: "recup-expire",
        bar: "#C2410C",
        tag: "Récup",
        tagBg: "#C2410C",
        title: `Récupération à poser (${recupBal.bookable.toFixed(1).replace(".", ",")} j)`,
        meta:
          daysLeft <= 0
            ? "Échéance dépassée — pose-les rapidement"
            : `Expire dans ${daysLeft} jour${daysLeft > 1 ? "s" : ""}`,
        cta: "Poser",
        target: "leave",
        urgent: daysLeft <= 14,
      });
    }
  }

  const openTs = await prisma.rhTimesheet.findFirst({
    where: {
      employeeId: emp.id,
      isoYear: info.isoYear,
      isoWeek: info.isoWeek,
      status: "DRAFT",
    },
  });
  if (openTs && today.getDay() >= 4) {
    reminders.push({
      id: "ts-week",
      bar: "#A16207",
      tag: "Temps",
      tagBg: "#A16207",
      title: `Feuille S${info.isoWeek} non soumise`,
      meta: "Pense à la valider avant la fin de semaine",
      cta: "Saisir",
      target: "time",
    });
  }

  if (drafts.length > 0) {
    reminders.push({
      id: "ndf-draft",
      bar: "#C2410C",
      tag: "Frais",
      tagBg: "#C2410C",
      title:
        drafts.length === 1
          ? "Une note de frais en brouillon"
          : `${drafts.length} notes de frais en brouillon`,
      meta: `${Math.round(fraisTotal)} € à finaliser`,
      cta: "Ouvrir",
      target: "expenses",
    });
  }

  const TYPE_TARGET: Record<
    string,
    "leave" | "time" | "expenses" | "requests" | "remote"
  > = {
    LEAVE: "leave",
    UNPAID_LEAVE: "leave",
    TIMESHEET: "time",
    EXPENSE: "expenses",
    REMOTE_PLAN: "remote",
    REMOTE_EXCEPTION: "remote",
    CANCEL_REQUEST: "requests",
  };

  const refusedTodos = recentRefused.map((r) => ({
    id: `refused-${r.id}`,
    bar: "#DC2626",
    tag: "Refus",
    tagBg: "#DC2626",
    title: r.title,
    meta: r.reviewNote?.trim()
      ? `Motif : ${r.reviewNote.trim()}`
      : `Refusé · ${r.reference}`,
    cta: "Voir",
    target: (TYPE_TARGET[r.type] || "requests") as
      | "leave"
      | "time"
      | "expenses"
      | "requests"
      | "remote",
    urgent: true,
  }));

  const todos = [
    ...refusedTodos,
    ...reminders,
    ...pending.map((p) => ({
      id: p.id,
      bar: p.status === "PAUSED" ? "#DC2626" : "#A16207",
      tag: p.type,
      tagBg: p.status === "PAUSED" ? "#DC2626" : "#A16207",
      title: p.title,
      meta: p.comment || p.reference,
      cta: "Voir",
      target: "requests" as const,
      urgent: p.status === "PAUSED",
    })),
  ];

  return NextResponse.json({
    today: {
      date: today.toISOString(),
      isoWeek: info.isoWeek,
    },
    kpis: [
      {
        id: "posable",
        label: "Jours posables",
        value: bookable.toFixed(1).replace(".", ","),
        unit: "j",
        sub: balances
          .filter((b) => b.bookable > 0)
          .map((b) => `${b.bookable.toFixed(1)} ${b.accountCode}`)
          .join(" · ") || "Aucun",
        tone: "#0A0A0A",
      },
      {
        id: "cp",
        label: "Congés payés",
        value: cpRemaining.toFixed(2).replace(".", ","),
        unit: "j",
        sub:
          cpBookable > 0
            ? "Disponibles"
            : `Disponibles le ${unlock.toLocaleDateString("fr-FR")}`,
        tone: "#0F766E",
        locked: cpBookable === 0,
      },
      {
        id: "hs",
        label: "Heures supp. (mois)",
        value: ((ot25 + ot50) / 60).toFixed(1).replace(".", ","),
        unit: "h",
        sub: `${minutesToLabel(ot25)} à 25 % · ${minutesToLabel(ot50)} à 50 %`,
        tone: "#A16207",
      },
      {
        id: "frais",
        label: "Frais en cours",
        value: String(Math.round(fraisTotal)),
        unit: "€",
        sub: `${drafts.length} brouillon${drafts.length > 1 ? "s" : ""}`,
        tone: "#C2410C",
      },
    ],
    todos,
    openTasksCount,
    awayToday: [
      ...awayToday.map((a) => ({
        name: displayName(a.employee.user),
        initials: initials(a.employee.user),
        color: a.employee.avatarColor,
        kind: a.accountCode,
      })),
      ...remoteToday.map((r) => ({
        name: displayName(r.employee.user),
        initials: initials(r.employee.user),
        color: r.employee.avatarColor,
        kind: "TT",
      })),
    ],
    tr,
    pendingCount: pending.length,
    presence: {
      isoWeek: info.isoWeek,
      weekStart: info.weekStart.toISOString().slice(0, 10),
      places: Object.fromEntries(
        weekPlaces.map((p) => [
          p.date.toISOString().slice(0, 10),
          p.place,
        ])
      ),
      pendingRemote:
        (pendingTt?.payload as { dates?: string[] } | null)?.dates ?? [],
      remoteAgreement: emp.remoteAgreement,
    },
  });
}
