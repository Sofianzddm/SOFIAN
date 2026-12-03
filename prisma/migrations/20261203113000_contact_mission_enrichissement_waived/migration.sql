-- Validation manuelle enrichissement (< 2 emails) : ne pas refiler auto tant qu’il reste ≥ 1 email.
ALTER TABLE "contact_missions" ADD COLUMN IF NOT EXISTS "enrichissementWaivedAt" TIMESTAMP(3);
