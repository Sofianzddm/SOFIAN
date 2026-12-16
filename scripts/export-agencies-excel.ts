/**
 * Export Excel : liste complète des agences FR + BENELUX
 * + onglet Contacts.
 *
 * Usage: npx tsx scripts/export-agencies-excel.ts
 */
import fs from "fs";
import path from "path";
import { PrismaClient } from "@prisma/client";
import ExcelJS from "exceljs";

const prisma = new PrismaClient();

function styleHeader(ws: ExcelJS.Worksheet) {
  ws.getRow(1).eachCell((c) => {
    c.font = { bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF1A1110" },
    };
    c.alignment = { vertical: "middle" };
  });
  ws.getRow(1).height = 20;
}

async function main() {
  const partners = await prisma.partner.findMany({
    orderBy: [{ market: "asc" }, { name: "asc" }],
    include: {
      agencyContacts: {
        where: { excluded: false },
        orderBy: [{ principal: "desc" }, { prenom: "asc" }],
        select: {
          prenom: true,
          nom: true,
          email: true,
          poste: true,
          language: true,
          principal: true,
          linkedinUrl: true,
          emailLookupStatus: true,
        },
      },
      agencyOutreachTargets: {
        select: {
          email: true,
          status: true,
        },
      },
      _count: {
        select: {
          agencyContacts: true,
          agencyOutreachTargets: true,
        },
      },
    },
  });

  const wb = new ExcelJS.Workbook();
  wb.creator = "Glow Up";
  wb.created = new Date();

  const wsAg = wb.addWorksheet("Agences");
  wsAg.columns = [
    { header: "Marché", key: "market", width: 12 },
    { header: "Agence", key: "name", width: 36 },
    { header: "Slug", key: "slug", width: 28 },
    { header: "Actif", key: "isActive", width: 8 },
    { header: "Email principal Partner", key: "contactEmail", width: 32 },
    { header: "Contact principal Partner", key: "contactName", width: 24 },
    { header: "Nb contacts", key: "nbContacts", width: 12 },
    { header: "Nb en prospection", key: "nbTargets", width: 16 },
    { header: "Emails contacts", key: "emails", width: 50 },
    { header: "Créé le", key: "createdAt", width: 14 },
  ];
  styleHeader(wsAg);

  for (const p of partners) {
    const emails = [
      ...new Set(p.agencyContacts.map((c) => c.email).filter(Boolean)),
    ].join("; ");
    wsAg.addRow({
      market: p.market || "FR",
      name: p.name,
      slug: p.slug,
      isActive: p.isActive ? "Oui" : "Non",
      contactEmail: p.contactEmail || "",
      contactName: p.contactName || "",
      nbContacts: p._count.agencyContacts,
      nbTargets: p._count.agencyOutreachTargets,
      emails,
      createdAt: p.createdAt ? p.createdAt.toISOString().slice(0, 10) : "",
    });
  }

  const wsCo = wb.addWorksheet("Contacts");
  wsCo.columns = [
    { header: "Marché", key: "market", width: 12 },
    { header: "Agence", key: "agency", width: 36 },
    { header: "Prénom", key: "prenom", width: 16 },
    { header: "Nom", key: "nom", width: 18 },
    { header: "Email", key: "email", width: 36 },
    { header: "Poste", key: "poste", width: 28 },
    { header: "Langue", key: "language", width: 10 },
    { header: "Principal", key: "principal", width: 10 },
    { header: "LinkedIn", key: "linkedin", width: 40 },
    { header: "Enrichissement email", key: "emailLookup", width: 16 },
    { header: "Statut prospection", key: "outreachStatus", width: 18 },
  ];
  styleHeader(wsCo);

  for (const p of partners) {
    const market = p.market || "FR";
    const byEmail = new Map(
      p.agencyOutreachTargets.map((t) => [
        (t.email || "").toLowerCase(),
        t,
      ])
    );
    if (p.agencyContacts.length === 0) {
      wsCo.addRow({
        market,
        agency: p.name,
        prenom: "",
        nom: "",
        email: p.contactEmail || "",
        poste: "",
        language: "",
        principal: "",
        linkedin: "",
        emailLookup: "",
        outreachStatus: "",
      });
      continue;
    }
    for (const c of p.agencyContacts) {
      const t = c.email ? byEmail.get(c.email.toLowerCase()) : undefined;
      wsCo.addRow({
        market,
        agency: p.name,
        prenom: c.prenom || "",
        nom: c.nom || "",
        email: c.email || "",
        poste: c.poste || "",
        language: c.language || "",
        principal: c.principal ? "Oui" : "Non",
        linkedin: c.linkedinUrl || "",
        emailLookup: c.emailLookupStatus || "",
        outreachStatus: t?.status || "",
      });
    }
  }

  for (const m of ["FR", "BENELUX"] as const) {
    const ws = wb.addWorksheet(m === "FR" ? "Agences FR" : "Agences BENELUX");
    ws.columns = [
      { header: "Agence", key: "name", width: 36 },
      { header: "Slug", key: "slug", width: 28 },
      { header: "Actif", key: "isActive", width: 8 },
      { header: "Nb contacts", key: "nbContacts", width: 12 },
      { header: "Nb en prospection", key: "nbTargets", width: 16 },
      { header: "Emails", key: "emails", width: 55 },
    ];
    styleHeader(ws);
    for (const p of partners.filter((x) => (x.market || "FR") === m)) {
      ws.addRow({
        name: p.name,
        slug: p.slug,
        isActive: p.isActive ? "Oui" : "Non",
        nbContacts: p._count.agencyContacts,
        nbTargets: p._count.agencyOutreachTargets,
        emails: [
          ...new Set(p.agencyContacts.map((c) => c.email).filter(Boolean)),
        ].join("; "),
      });
    }
  }

  const outDir = path.join(process.cwd(), "tmp");
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 10);
  const outPath = path.join(outDir, `agences-fr-benelux-${stamp}.xlsx`);
  await wb.xlsx.writeFile(outPath);

  // Copie aussi sur le Bureau pour ouverture rapide.
  const desktop = path.join(
    process.env.HOME || "",
    "Desktop",
    `agences-fr-benelux-${stamp}.xlsx`
  );
  if (process.env.HOME) {
    fs.copyFileSync(outPath, desktop);
  }

  const fr = partners.filter((p) => (p.market || "FR") === "FR").length;
  const be = partners.filter((p) => p.market === "BENELUX").length;
  const contacts = partners.reduce((n, p) => n + p.agencyContacts.length, 0);
  console.log(
    JSON.stringify(
      {
        outPath,
        desktop,
        totalPartners: partners.length,
        FR: fr,
        BENELUX: be,
        contacts,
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
