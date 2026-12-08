/**
 * Faux négatif QC : « Je te partage » doit bloquer si tutoiement interdit.
 *   pnpm exec tsx scripts/test-swa-tu-te-partage.ts
 */
import { textHasUnauthorizedTutoiement } from "../src/lib/sales-writing-agent";

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

assert(
  textHasUnauthorizedTutoiement("Bonjour Louise, Je te partage le profil.") ===
    true,
  "Je te partage doit être détecté"
);
assert(
  textHasUnauthorizedTutoiement("Bonjour Louise, Je vous partage le profil.") ===
    false,
  "Je vous partage OK"
);
assert(
  textHasUnauthorizedTutoiement("Un ton très spontané et naturel.") === false,
  "ton stylistique ne doit pas matcher"
);
assert(
  textHasUnauthorizedTutoiement("Hello Clarisse, Tu vas bien ?") === true,
  "Tu détecté"
);

console.log("ALL PASS — te partage QC");
