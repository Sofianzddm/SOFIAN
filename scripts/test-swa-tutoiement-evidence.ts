/**
 * Tests unitaires — tutoiement strict depuis evidenceClaims (pas de LLM).
 *   pnpm exec tsx scripts/test-swa-tutoiement-evidence.ts
 */
import { resolveRecipientTutoiement } from "../src/lib/sales-writing-agent";
import { tutoiementFromEvidenceClaims } from "../src/lib/sales-writing-agent/tutoiement-evidence";

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

const bmwLikeSnap = {
  context: {
    contacts: [
      {
        name: "Clarisse Verger",
        email: "clarisse@ykone.com",
        notes: "Account Director",
      },
      {
        name: "Louise Lesur",
        email: "louise@ykone.com",
        notes: "souvent en copie",
      },
    ],
    evidenceClaims: [
      {
        claim:
          "[vérifié 1a23c2d959884c73 · BMW Motorrad] Clarisse Verger <clarisse@ykone.com> — mécanique prêt / gifting",
        note: "preuves: message 1a23c2d959884c73 — Hello Leyna, J'espère que tu vas bien, Je reviens vers toi car comme tu le sais",
        state: "established",
      },
      {
        claim:
          "[vérifié 1a23c730a4fd1bff · BMW Motorrad] Clarisse Verger <clarisse@ykone.com> — mécanique prêt",
        note: "preuves: message 1a23c730a4fd1bff — Hello Leyna, Tu vas bien ?",
        state: "established",
      },
      {
        claim:
          "[vérifié 1a23bc039a4fb276 · BMW] Clarisse Verger <clarisse@ykone.com> — reco 2027",
        note: "preuves: message 1a23bc039a4fb276 — Hello Leyna, Super et toi ?",
        state: "established",
      },
    ],
  },
};

assert(
  tutoiementFromEvidenceClaims({
    email: "clarisse@ykone.com",
    name: "Clarisse Verger",
    ciSnap: bmwLikeSnap,
  }) === true,
  "Clarisse doit avoir tutoiement (Name <email> + Hello Leyna + tu)"
);

assert(
  resolveRecipientTutoiement({
    email: "clarisse@ykone.com",
    name: "Clarisse Verger",
    ciSnap: bmwLikeSnap,
  }) === true,
  "resolveRecipientTutoiement Clarisse = true"
);

assert(
  resolveRecipientTutoiement({
    email: "louise@ykone.com",
    name: "Louise Lesur",
    ciSnap: bmwLikeSnap,
  }) === false,
  "Louise ne doit PAS hériter du tutoiement Clarisse"
);

// Prénom seul dans un blob ≠ attribution
const weakFirstNameOnly = {
  context: {
    evidenceClaims: [
      {
        claim: "Clarisse a validé un profil",
        note: "Hello Leyna, tu vas bien ?",
      },
    ],
  },
};
assert(
  tutoiementFromEvidenceClaims({
    email: "clarisse@ykone.com",
    name: "Clarisse Verger",
    ciSnap: weakFirstNameOnly,
  }) === false,
  "prénom seul + note tu ≠ preuve d’attribution"
);

// Email présent quelque part sans forme structurée
const weakEmailAnywhere = {
  context: {
    evidenceClaims: [
      {
        claim: "Thread avec plusieurs personnes dont clarisse@ykone.com en copie",
        note: "Hello Leyna, tu vas bien ?",
      },
    ],
  },
};
assert(
  tutoiementFromEvidenceClaims({
    email: "clarisse@ykone.com",
    name: "Clarisse Verger",
    ciSnap: weakEmailAnywhere,
  }) === false,
  "email en copie dans le texte ≠ attribution structurée"
);

assert(
  resolveRecipientTutoiement({
    email: "clarisse@ykone.com",
    name: "Clarisse Verger",
    joeyCold: true,
    ciSnap: bmwLikeSnap,
  }) === false,
  "Joey cold = jamais tutoiement"
);

console.log("ALL PASS — tutoiement evidenceClaims strict");
