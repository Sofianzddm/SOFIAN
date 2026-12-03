-- Bureau Patron — tables + enums (idempotent). Appliquer via :
--   npx prisma db execute --file scripts/bureau-migrate.sql --schema prisma/schema.prisma

DO $$ BEGIN
  CREATE TYPE "BureauPriority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "BureauStrategyStatus" AS ENUM ('IDEA', 'ACTIVE', 'PAUSED', 'DONE', 'ARCHIVED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "BureauActionStatus" AS ENUM ('TODO', 'DOING', 'DONE', 'SKIPPED', 'ARCHIVED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "bureau_ventures" (
  "id" TEXT PRIMARY KEY,
  "name" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "color" TEXT NOT NULL DEFAULT '#C45B7A',
  "notes" TEXT,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "archivedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "bureau_ventures_slug_key" ON "bureau_ventures"("slug");
CREATE INDEX IF NOT EXISTS "bureau_ventures_archivedAt_sortOrder_idx" ON "bureau_ventures"("archivedAt", "sortOrder");

CREATE TABLE IF NOT EXISTS "bureau_strategies" (
  "id" TEXT PRIMARY KEY,
  "ventureId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "intent" TEXT,
  "deadline" TIMESTAMP(3),
  "priority" "BureauPriority" NOT NULL DEFAULT 'NORMAL',
  "status" "BureauStrategyStatus" NOT NULL DEFAULT 'IDEA',
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "bureau_strategies_ventureId_fkey" FOREIGN KEY ("ventureId") REFERENCES "bureau_ventures"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "bureau_strategies_ventureId_status_idx" ON "bureau_strategies"("ventureId", "status");
CREATE INDEX IF NOT EXISTS "bureau_strategies_deadline_idx" ON "bureau_strategies"("deadline");
CREATE INDEX IF NOT EXISTS "bureau_strategies_status_priority_idx" ON "bureau_strategies"("status", "priority");

CREATE TABLE IF NOT EXISTS "bureau_actions" (
  "id" TEXT PRIMARY KEY,
  "ventureId" TEXT,
  "strategyId" TEXT,
  "title" TEXT NOT NULL,
  "notes" TEXT,
  "dueAt" TIMESTAMP(3),
  "priority" "BureauPriority" NOT NULL DEFAULT 'NORMAL',
  "status" "BureauActionStatus" NOT NULL DEFAULT 'TODO',
  "estimatedMinutes" INTEGER,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "bureau_actions_ventureId_fkey" FOREIGN KEY ("ventureId") REFERENCES "bureau_ventures"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "bureau_actions_strategyId_fkey" FOREIGN KEY ("strategyId") REFERENCES "bureau_strategies"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "bureau_actions_status_dueAt_idx" ON "bureau_actions"("status", "dueAt");
CREATE INDEX IF NOT EXISTS "bureau_actions_ventureId_status_idx" ON "bureau_actions"("ventureId", "status");
CREATE INDEX IF NOT EXISTS "bureau_actions_strategyId_status_idx" ON "bureau_actions"("strategyId", "status");

CREATE TABLE IF NOT EXISTS "bureau_daily_plans" (
  "id" TEXT PRIMARY KEY,
  "dayYmd" TEXT NOT NULL,
  "summary" TEXT,
  "rawJson" JSONB NOT NULL DEFAULT '{}',
  "model" TEXT,
  "source" TEXT NOT NULL DEFAULT 'app',
  "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "bureau_daily_plans_dayYmd_key" ON "bureau_daily_plans"("dayYmd");
CREATE INDEX IF NOT EXISTS "bureau_daily_plans_generatedAt_idx" ON "bureau_daily_plans"("generatedAt");

CREATE TABLE IF NOT EXISTS "bureau_daily_plan_items" (
  "id" TEXT PRIMARY KEY,
  "planId" TEXT NOT NULL,
  "actionId" TEXT,
  "title" TEXT NOT NULL,
  "why" TEXT,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "doneAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "bureau_daily_plan_items_planId_fkey" FOREIGN KEY ("planId") REFERENCES "bureau_daily_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "bureau_daily_plan_items_actionId_fkey" FOREIGN KEY ("actionId") REFERENCES "bureau_actions"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "bureau_daily_plan_items_planId_sortOrder_idx" ON "bureau_daily_plan_items"("planId", "sortOrder");
CREATE INDEX IF NOT EXISTS "bureau_daily_plan_items_actionId_idx" ON "bureau_daily_plan_items"("actionId");
