-- % d'audience en Belgique (talents BE) — Instagram & TikTok
ALTER TABLE "talent_stats" ADD COLUMN IF NOT EXISTS "igLocBelgium" DECIMAL;
ALTER TABLE "talent_stats" ADD COLUMN IF NOT EXISTS "ttLocBelgium" DECIMAL;
