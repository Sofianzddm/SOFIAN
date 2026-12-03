-- CreateTable
CREATE TABLE "carto_chat_batch_jobs" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "totalItems" INTEGER NOT NULL DEFAULT 0,
    "completed" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "awaitingTriage" INTEGER NOT NULL DEFAULT 0,
    "currentBrandName" TEXT,
    "cancelRequested" BOOLEAN NOT NULL DEFAULT false,
    "error" TEXT,
    "defaultMarket" TEXT NOT NULL DEFAULT 'FR',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "carto_chat_batch_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "carto_chat_batch_items" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "company" TEXT NOT NULL,
    "domain" TEXT,
    "market" TEXT NOT NULL DEFAULT 'FR',
    "language" TEXT NOT NULL DEFAULT 'fr',
    "marqueId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "error" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "endMarker" TEXT,
    "chatAnswer" TEXT,
    "structuredContacts" JSONB,
    "agencies" JSONB,
    "committedMarqueId" TEXT,
    "committedMarqueIdBe" TEXT,
    "committedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "carto_chat_batch_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "carto_chat_batch_jobs_userId_status_idx" ON "carto_chat_batch_jobs"("userId", "status");

-- CreateIndex
CREATE INDEX "carto_chat_batch_jobs_status_updatedAt_idx" ON "carto_chat_batch_jobs"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "carto_chat_batch_items_jobId_status_sortOrder_idx" ON "carto_chat_batch_items"("jobId", "status", "sortOrder");

-- CreateIndex
CREATE INDEX "carto_chat_batch_items_status_updatedAt_idx" ON "carto_chat_batch_items"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "carto_chat_batch_items_endMarker_idx" ON "carto_chat_batch_items"("endMarker");

-- AddForeignKey
ALTER TABLE "carto_chat_batch_jobs" ADD CONSTRAINT "carto_chat_batch_jobs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carto_chat_batch_items" ADD CONSTRAINT "carto_chat_batch_items_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "carto_chat_batch_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
