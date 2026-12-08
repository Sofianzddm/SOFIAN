import { createRequire } from "module";
import { PrismaClient } from "@prisma/client";

const require = createRequire(import.meta.url);
const XLSX = require("/tmp/xlsx-parse/node_modules/xlsx");
const prisma = new PrismaClient();

const n = (v: unknown) => (v == null || v === "" ? 0 : Number(v));
const r2 = (x: number) => Math.round(x * 100) / 100;
const norm = (s: string | null | undefined) =>
  String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

function parseKey(raw: unknown) {
  const m = String(raw || "")
    .toUpperCase()
    .replace(/\s+/g, "")
    .match(/F-?(20\d{2})[-/]?(\d{1,4})/);
  return m ? `F-${m[1]}-${parseInt(m[2], 10)}` : null;
}

function extractKeys(text: string) {
  const s = String(text || "");
  const keys = new Set<string>();
  const groupRe =
    /F-(20\d{2})-(\d{1,4})((?:\s*\/\s*(?:F-(?:20\d{2})-)?(\d{1,4}))+)/gi;
  let m: RegExpExecArray | null;
  while ((m = groupRe.exec(s))) {
    const year = m[1];
    keys.add(`F-${year}-${parseInt(m[2], 10)}`);
    for (const num of [...m[3].matchAll(/(\d{1,4})/g)].map((x) =>
      parseInt(x[1], 10)
    )) {
      keys.add(`F-${year}-${num}`);
    }
  }
  const singleRe = /\bF-?(20\d{2})[-_/ ]?(\d{1,4})\b/gi;
  while ((m = singleRe.exec(s))) {
    keys.add(`F-${m[1]}-${parseInt(m[2], 10)}`);
  }
  return [...keys];
}

function clientClose(a: string | null | undefined, b: string | null | undefined) {
  const c1 = norm(a);
  const c2 = norm(b);
  if (!c1 || !c2) return false;
  return (
    c1.includes(c2) ||
    c2.includes(c1) ||
    c1.split(" ")[0] === c2.split(" ")[0]
  );
}

type Doc = {
  id: string;
  reference: string;
  titre: string | null;
  notes: string | null;
  montantHT: unknown;
  devise: string | null;
  clientNom: string | null;
  lignes: unknown;
  collaborationId: string | null;
  statut: string;
};

async function main() {
  const wb = XLSX.readFile("/Users/sofian/Downloads/evoliz_Facture (3).xls");
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], {
    defval: null,
  }) as Record<string, unknown>[];

  const evoliz = new Map<
    string,
    { key: string; client: string | null; ht: number; ttc: number; objet: string }
  >();
  for (const r of rows) {
    const key = parseKey(r["Facture n°"]);
    if (!key || evoliz.has(key)) continue;
    if (String(r["Annulé"] || "").toLowerCase() === "oui") continue;
    evoliz.set(key, {
      key,
      client: (r["Client"] as string) || null,
      ht: n(r["Total HT"]),
      ttc: n(r["Total TTC"]),
      objet: String(r["Objet"] || ""),
    });
  }
  const evolizList = [...evoliz.values()];

  const docs = (await prisma.document.findMany({
    where: { type: "FACTURE", statut: { not: "ANNULE" } },
    select: {
      id: true,
      reference: true,
      titre: true,
      notes: true,
      montantHT: true,
      devise: true,
      clientNom: true,
      lignes: true,
      collaborationId: true,
      statut: true,
    },
  })) as Doc[];

  const eurDocs = docs.filter((d) => (d.devise || "EUR").toUpperCase() === "EUR");
  const baseHt = r2(eurDocs.reduce((a, d) => a + n(d.montantHT), 0));

  // --- Map each Evoliz to platform docs (EXT + F) ---
  type Link = {
    evolizKey: string;
    evolizHt: number;
    docId: string;
    docRef: string;
    docHt: number;
    how: string;
  };
  const links: Link[] = [];

  for (const d of eurDocs) {
    const blob = [
      d.titre,
      d.notes,
      Array.isArray(d.lignes)
        ? (d.lignes as any[]).map((l) => l?.description || "").join(" ")
        : "",
    ].join(" ");
    for (const k of extractKeys(blob)) {
      const e = evoliz.get(k);
      if (!e) continue;
      // ignore self-ref of platform F- to its own number (different sequence)
      if (
        !d.reference.startsWith("EXT-") &&
        !/externe|evoliz/i.test(blob) &&
        parseKey(d.reference) === k
      ) {
        continue;
      }
      links.push({
        evolizKey: k,
        evolizHt: e.ht,
        docId: d.id,
        docRef: d.reference,
        docHt: r2(n(d.montantHT)),
        how: "citation",
      });
    }
  }

  for (const e of evolizList) {
    const already = new Set(links.filter((l) => l.evolizKey === e.key).map((l) => l.docId));
    for (const d of eurDocs) {
      if (already.has(d.id)) continue;
      const ht = n(d.montantHT);
      const matchHt = Math.abs(ht - e.ht) < 0.05;
      const matchTtc = Math.abs(ht - e.ttc) < 0.05;
      if (!matchHt && !matchTtc) continue;
      if (!clientClose(d.clientNom, e.client) && !clientClose(d.titre, e.objet)) {
        // allow EXT without strict client if unique amount among unused? keep strict
        if (!d.reference.startsWith("EXT-")) continue;
        if (!clientClose(d.clientNom, e.client)) continue;
      }
      links.push({
        evolizKey: e.key,
        evolizHt: e.ht,
        docId: d.id,
        docRef: d.reference,
        docHt: r2(ht),
        how: matchHt ? "ht+client" : "ttc_as_ht+client",
      });
    }
  }

  // Group by evoliz key
  const byEvoliz = new Map<string, Link[]>();
  for (const l of links) {
    if (!byEvoliz.has(l.evolizKey)) byEvoliz.set(l.evolizKey, []);
    byEvoliz.get(l.evolizKey)!.push(l);
  }

  // Doublons = same Evoliz mapped to 2+ platform docs
  const doublonsEvoliz: Array<{
    key: string;
    ht: number;
    docs: Array<{ ref: string; ht: number; how: string }>;
    extraHt: number;
  }> = [];

  const docsToZero = new Set<string>(); // platform docs to remove from CA (keep one)
  const docsToCorrect = new Map<string, number>(); // docId -> evoliz HT to use

  for (const [key, ls] of byEvoliz) {
    const e = evoliz.get(key)!;
    // unique docs
    const uniq = new Map<string, Link>();
    for (const l of ls) uniq.set(l.docId, l);
    const arr = [...uniq.values()];

    if (arr.length >= 2) {
      // Prefer keep: EXT if any, else first F. Zero the others.
      arr.sort((a, b) => {
        const ae = a.docRef.startsWith("EXT-") ? 0 : 1;
        const be = b.docRef.startsWith("EXT-") ? 0 : 1;
        return ae - be;
      });
      const keep = arr[0];
      docsToCorrect.set(keep.docId, e.ht);
      let extra = 0;
      for (const d of arr.slice(1)) {
        docsToZero.add(d.docId);
        extra += d.docHt;
      }
      doublonsEvoliz.push({
        key,
        ht: e.ht,
        docs: arr.map((x) => ({ ref: x.docRef, ht: x.docHt, how: x.how })),
        extraHt: r2(extra),
      });
    } else if (arr.length === 1) {
      docsToCorrect.set(arr[0].docId, e.ht);
    }
  }

  // Also: platform docs that share exact same HT+client (non-Evoliz internal dupes)
  // Only flag EXT vs F with same HT+client
  const internalDupes: Array<{
    a: string;
    b: string;
    ht: number;
    client: string;
  }> = [];
  const byAmountClient = new Map<string, Doc[]>();
  for (const d of eurDocs) {
    if (docsToZero.has(d.id)) continue;
    const key = `${r2(n(d.montantHT))}|${norm(d.clientNom)}`;
    if (!byAmountClient.has(key)) byAmountClient.set(key, []);
    byAmountClient.get(key)!.push(d);
  }
  for (const [, group] of byAmountClient) {
    if (group.length < 2) continue;
    const exts = group.filter((d) => d.reference.startsWith("EXT-"));
    const normals = group.filter((d) => !d.reference.startsWith("EXT-"));
    if (exts.length && normals.length) {
      // likely same invoice entered twice: keep normal F if linked to collab, else keep one
      for (const e of exts) {
        // if this EXT was corrected via Evoliz, still can be dupe of a F-
        if (!docsToZero.has(e.id)) {
          docsToZero.add(e.id);
          internalDupes.push({
            a: e.reference,
            b: normals[0].reference,
            ht: r2(n(e.montantHT)),
            client: e.clientNom || "",
          });
        }
      }
    }
  }

  // Compute CA sans doublon
  let ca = 0;
  let removedDupeHt = 0;
  let correctionHt = 0;
  const kept: Array<{ ref: string; avant: number; apres: number }> = [];

  for (const d of eurDocs) {
    if (docsToZero.has(d.id)) {
      removedDupeHt += n(d.montantHT);
      continue;
    }
    const avant = n(d.montantHT);
    const apres = docsToCorrect.has(d.id) ? docsToCorrect.get(d.id)! : avant;
    correctionHt += apres - avant;
    ca += apres;
    if (apres !== avant) {
      kept.push({ ref: d.reference, avant: r2(avant), apres: r2(apres) });
    }
  }
  ca = r2(ca);
  removedDupeHt = r2(removedDupeHt);
  correctionHt = r2(correctionHt);

  // Absentes Evoliz (not linked to any remaining platform doc)
  const matchedKeys = new Set(
    [...byEvoliz.entries()]
      .filter(([, ls]) => ls.some((l) => !docsToZero.has(l.docId)))
      .map(([k]) => k)
  );
  // Also keys only linked to zeroed docs still "present" historically - count as covered
  for (const [k] of byEvoliz) matchedKeys.add(k);

  const absentes = evolizList.filter((e) => !matchedKeys.has(e.key));
  // Check absentes not already covered by a non-linked F with same ht+client
  const vraimentAbsentes: typeof absentes = [];
  const absentesDejaEnF: typeof absentes = [];
  for (const e of absentes) {
    const hit = eurDocs.find(
      (d) =>
        !docsToZero.has(d.id) &&
        !d.reference.startsWith("EXT-") &&
        (Math.abs(n(d.montantHT) - e.ht) < 0.05 ||
          Math.abs(n(d.montantHT) - e.ttc) < 0.05) &&
        clientClose(d.clientNom, e.client)
    );
    if (hit) absentesDejaEnF.push(e);
    else vraimentAbsentes.push(e);
  }

  const htAbsentes = r2(vraimentAbsentes.reduce((a, e) => a + e.ht, 0));
  const caAvecAbsentes = r2(ca + htAbsentes);

  const collabs = await prisma.collaboration.findMany({
    where: { statut: { notIn: ["PERDU", "NEGO"] } },
    select: { montantBrut: true },
  });
  const caCollab = r2(collabs.reduce((a, c) => a + n(c.montantBrut), 0));

  console.log(
    JSON.stringify(
      {
        baseFactures: baseHt,
        caCollab,
        sansDoublon: {
          caFactures: ca,
          correctionEvolizHT: correctionHt,
          htDoublonsRetires: removedDupeHt,
          nbDoublonsEvoliz: doublonsEvoliz.length,
          htExtraDoublonsEvoliz: r2(
            doublonsEvoliz.reduce((a, d) => a + d.extraHt, 0)
          ),
          nbDoublonsInternesEXTvsF: internalDupes.length,
        },
        avecEvolizAbsentesSansDoublon: {
          nbAbsentes: vraimentAbsentes.length,
          htAbsentes,
          nbAbsentesDejaEnF: absentesDejaEnF.length,
          htAbsentesDejaEnF: r2(absentesDejaEnF.reduce((a, e) => a + e.ht, 0)),
          ca: caAvecAbsentes,
        },
        vsCollab: {
          sansDoublon: r2(ca - caCollab),
          avecAbsentes: r2(caAvecAbsentes - caCollab),
        },
        doublonsEvoliz: doublonsEvoliz.slice(0, 20),
        internalDupes: internalDupes.slice(0, 20),
        corrections: kept
          .filter((k) => k.avant !== k.apres)
          .sort((a, b) => a.apres - a.avant - (b.apres - b.avant))
          .slice(0, 15),
      },
      null,
      2
    )
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
