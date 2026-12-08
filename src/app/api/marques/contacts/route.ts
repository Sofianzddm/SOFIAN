import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import {
  loadBrandContactsFrAndBe,
  resolveMarqueIdsForBrand,
  type CrmBrandContact,
} from "@/lib/crm-brand-contacts";
import {
  isForbiddenCastingRecipient,
  loadCastingRecipientBlocklist,
} from "@/lib/casting-recipient-guard";
import prisma from "@/lib/prisma";
import { findAllMarqueIdsByName, findMarqueByName } from "@/lib/marque-resolver";
import {
  loadFuzzyCandidatesCached,
  rankFuzzyCandidates,
} from "@/lib/marque-fuzzy-search";

type SearchedContact = {
  id: string;
  firstname: string;
  lastname: string;
  email: string;
  role: string;
  companyName: string;
  /** Toujours "app" : la recherche HubSpot a été retirée. */
  source: "app";
  /** Langue fiche contact CRM : "fr" | "en" */
  language?: "fr" | "en";
  /** FR, Benelux, ou BOTH (même email sur les 2 fiches / FR+BE). */
  market?: "FR" | "BENELUX" | "BOTH";
  /** true si le contact est exclu outreach sur la fiche (toujours renvoyé si includeExcluded). */
  outreachExcluded?: boolean;
  principal?: boolean;
};

/**
 * Résout une marque à partir d'un nom saisi.
 * 1. Essai exact (slug/alias) via `findMarqueByName`.
 * 2. Repli flou tolérant aux fautes / suffixes.
 */
async function resolveMarqueId(brand: string): Promise<string | null> {
  const exact = await findMarqueByName(brand);
  if (exact) return exact.marqueId;

  const candidates = await loadFuzzyCandidatesCached("marques:all", async () => {
    const rows = await prisma.marque.findMany({
      select: { id: true, nom: true, aliases: { select: { label: true } } },
    });
    return rows.map((r) => ({
      id: r.id,
      labels: [r.nom, ...r.aliases.map((a) => a.label)],
    }));
  });

  const ranked = rankFuzzyCandidates(brand, candidates, { threshold: 0.6, limit: 1 });
  return ranked[0]?.id ?? null;
}

/** YSL Beauty / Yves Saint Laurent sont éclatés en plusieurs fiches CRM. */
async function expandRelatedMarqueIds(
  brand: string,
  marqueIds: string[]
): Promise<string[]> {
  if (!/\bysl\b|yves\s*saint\s*laurent|saint\s*laurent\s*beaut/i.test(brand)) {
    return marqueIds;
  }
  const related = await prisma.marque.findMany({
    where: {
      OR: [
        { nom: { contains: "YSL", mode: "insensitive" } },
        { nom: { contains: "Saint Laurent", mode: "insensitive" } },
      ],
      AND: [
        { NOT: { nom: { contains: "L'Oréal Luxe (Samy", mode: "insensitive" } } },
        { NOT: { nom: { contains: "Rocher", mode: "insensitive" } } },
      ],
    },
    select: { id: true, nom: true },
  });
  return Array.from(
    new Set([
      ...marqueIds,
      ...related
        .filter((m) => !/rocher/i.test(m.nom))
        .filter((m) => /ysl|saint\s*laurent/i.test(m.nom))
        .map((m) => m.id),
    ])
  );
}

async function searchAppContactsFrOnly(
  brand: string,
  opts?: { includeExcluded?: boolean }
): Promise<{
  contacts: SearchedContact[];
  marqueId: string | null;
}> {
  let marqueIds = await findAllMarqueIdsByName(brand);
  if (marqueIds.length === 0) {
    const fallback = await resolveMarqueId(brand);
    if (fallback) marqueIds = [fallback];
  }
  marqueIds = await expandRelatedMarqueIds(brand, marqueIds);
  if (marqueIds.length === 0) {
    return { contacts: [], marqueId: null };
  }

  const includeExcluded = opts?.includeExcluded === true;
  const rows = await prisma.marqueContact.findMany({
    where: {
      marqueId: { in: marqueIds },
      ...(includeExcluded ? {} : { outreachExcluded: false }),
      diffusionOptOut: false,
      OR: [{ source: { not: "AO" } }, { source: null }],
    },
    select: {
      id: true,
      prenom: true,
      nom: true,
      email: true,
      poste: true,
      principal: true,
      language: true,
      outreachExcluded: true,
      marque: { select: { nom: true } },
    },
    orderBy: [{ principal: "desc" }, { nom: "asc" }],
  });

  const primary =
    (await findMarqueByName(brand))?.marqueId ?? marqueIds[0] ?? null;

  const blocklist = await loadCastingRecipientBlocklist();
  const contacts: SearchedContact[] = rows
    .map((c) => ({
      id: c.id,
      firstname: (c.prenom || "").trim(),
      lastname: (c.nom || "").trim(),
      email: (c.email || "").trim(),
      role: (c.poste || "").trim(),
      companyName: c.marque?.nom || brand,
      source: "app" as const,
      language: (String(c.language || "").toLowerCase() === "en" ? "en" : "fr") as
        | "fr"
        | "en",
      market: "FR" as const,
      outreachExcluded: Boolean(c.outreachExcluded),
      principal: Boolean(c.principal),
    }))
    .filter((c) => c.email.includes("@"))
    .filter(
      (c) =>
        !isForbiddenCastingRecipient(
          { email: c.email, firstname: c.firstname, lastname: c.lastname },
          blocklist,
          { brand, market: "FR" }
        )
    );

  return { contacts, marqueId: primary };
}

function mapMerged(c: CrmBrandContact): SearchedContact {
  return {
    id: c.id,
    firstname: c.firstname,
    lastname: c.lastname,
    email: c.email,
    role: c.role,
    companyName: c.companyName,
    source: "app",
    language: c.language,
    market: c.market,
  };
}

// GET - Recherche les contacts d'une marque dans le CRM interne uniquement.
// HubSpot n'est plus interrogé (imports / listes HubSpot désactivés pour le casting).
// ?includeBenelux=1 → ajoute les contacts Benelux liés / homonymes (drapeau market).
export async function GET(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }

    const brand = (request.nextUrl.searchParams.get("brand") || "").trim();
    if (brand.length < 2) {
      return NextResponse.json(
        { error: "Paramètre brand requis (min 2 caractères)." },
        { status: 400 }
      );
    }

    const includeBenelux =
      request.nextUrl.searchParams.get("includeBenelux") === "1" ||
      request.nextUrl.searchParams.get("includeBenelux") === "true";
    // Rédiger / Copier prompt : inclure aussi les contacts « exclus outreach »
    // (sélection manuelle) — toujours hors opt-out diffusion.
    const includeExcluded =
      request.nextUrl.searchParams.get("includeExcluded") === "1" ||
      request.nextUrl.searchParams.get("includeExcluded") === "true";

    if (includeBenelux) {
      const marqueIds = await resolveMarqueIdsForBrand(brand);
      if (includeExcluded) {
        // Chemin Rédiger BE : tous les contacts email hors opt-out (même exclus outreach).
        const rows = await prisma.marqueContact.findMany({
          where: {
            marqueId: { in: marqueIds },
            diffusionOptOut: false,
            OR: [{ source: { not: "AO" } }, { source: null }],
          },
          select: {
            id: true,
            prenom: true,
            nom: true,
            email: true,
            poste: true,
            principal: true,
            language: true,
            outreachExcluded: true,
            marque: { select: { nom: true } },
          },
          orderBy: [{ principal: "desc" }, { nom: "asc" }],
        });
        const blocklist = await loadCastingRecipientBlocklist();
        const byKey = new Map<string, SearchedContact>();
        for (const r of rows) {
          const email = String(r.email || "").trim();
          if (!email.includes("@")) continue;
          const c: SearchedContact = {
            id: r.id,
            firstname: (r.prenom || "").trim(),
            lastname: (r.nom || "").trim(),
            email,
            role: (r.poste || "").trim(),
            companyName: r.marque?.nom || brand,
            source: "app",
            language:
              String(r.language || "").toLowerCase() === "en" ? "en" : "fr",
            market: "FR",
            outreachExcluded: Boolean(r.outreachExcluded),
            principal: Boolean(r.principal),
          };
          if (
            isForbiddenCastingRecipient(
              { email: c.email, firstname: c.firstname, lastname: c.lastname },
              blocklist,
              { brand: c.companyName || brand, market: "FR" }
            )
          ) {
            continue;
          }
          const key = email.toLowerCase();
          if (byKey.has(key)) continue;
          byKey.set(key, c);
        }
        // Fusionne aussi le chemin BE classique (non exclus) pour market BENELUX/BOTH.
        const merged = await loadBrandContactsFrAndBe({
          marqueIds,
          brandNames: [brand],
          requireEmail: true,
        });
        for (const raw of merged) {
          const c = mapMerged(raw);
          const guardMarket =
            c.market === "BENELUX" || c.market === "BOTH" ? "BENELUX" : "FR";
          if (
            isForbiddenCastingRecipient(
              { email: c.email, firstname: c.firstname, lastname: c.lastname },
              blocklist,
              { brand: c.companyName || brand, market: guardMarket }
            )
          ) {
            continue;
          }
          const key = c.email.trim().toLowerCase();
          if (!key.includes("@") || byKey.has(key)) continue;
          byKey.set(key, c);
        }
        return NextResponse.json({
          contacts: Array.from(byKey.values()),
          marqueId: marqueIds[0] ?? null,
        });
      }
      const merged = await loadBrandContactsFrAndBe({
        marqueIds,
        brandNames: [brand],
        // Garder aussi sans email pour complétion manuelle (comportement historique FR).
        requireEmail: false,
      });
      // loadBrandContactsFrAndBe a déjà filtré avec le bon market ;
      // on re-applique le garde-fou en passant FR / BENELUX / BOTH
      // (BOTH → exemption Benelux pour ne pas rebloquer @loreal.com).
      const blocklist = await loadCastingRecipientBlocklist();
      const byKey = new Map<string, SearchedContact>();
      for (const raw of merged) {
        const c = mapMerged(raw);
        const guardMarket =
          c.market === "BENELUX" || c.market === "BOTH" ? "BENELUX" : "FR";
        if (
          isForbiddenCastingRecipient(
            { email: c.email, firstname: c.firstname, lastname: c.lastname },
            blocklist,
            { brand: c.companyName || brand, market: guardMarket }
          )
        ) {
          continue;
        }
        const email = c.email.trim().toLowerCase();
        const key = email || `id:${c.id}`;
        if (byKey.has(key)) continue;
        byKey.set(key, c);
      }
      return NextResponse.json({
        contacts: Array.from(byKey.values()),
        marqueId: marqueIds[0] ?? null,
      });
    }

    const app = await searchAppContactsFrOnly(brand, { includeExcluded });

    const blocklist = await loadCastingRecipientBlocklist();
    const byKey = new Map<string, SearchedContact>();
    for (const c of app.contacts) {
      const email = c.email.trim().toLowerCase();
      if (
        isForbiddenCastingRecipient(
          { email, firstname: c.firstname, lastname: c.lastname },
          blocklist,
          { brand, market: "FR" }
        )
      ) {
        continue;
      }
      const key = email || `id:${c.id}`;
      if (byKey.has(key)) continue;
      byKey.set(key, c);
    }

    return NextResponse.json({
      contacts: Array.from(byKey.values()),
      marqueId: app.marqueId,
    });
  } catch (error) {
    console.error("GET /api/marques/contacts:", error);
    return NextResponse.json(
      { error: "Erreur lors de la recherche des contacts de la marque." },
      { status: 500 }
    );
  }
}
