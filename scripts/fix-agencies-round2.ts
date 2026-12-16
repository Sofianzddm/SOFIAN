/**
 * Round 2 : geo FR→BENELUX + fusion doublons.
 * Usage: npx tsx scripts/fix-agencies-round2.ts
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function setBenelux(id: string) {
  const p = await prisma.partner.update({
    where: { id },
    data: { market: "BENELUX" },
    select: { name: true },
  });
  const t = await prisma.agencyOutreachTarget.updateMany({
    where: {
      partnerId: id,
      status: { in: ["TO_CONTACT", "WAITING", "TO_RECONTACT"] },
    },
    data: { market: "BENELUX" },
  });
  return { name: p.name, targets: t.count };
}

async function mergeInto(keeperId: string, loserId: string, canonName: string) {
  const keeper = await prisma.partner.findUniqueOrThrow({
    where: { id: keeperId },
    select: { id: true, name: true, slug: true, market: true },
  });
  const loser = await prisma.partner.findUniqueOrThrow({
    where: { id: loserId },
    select: { id: true, name: true },
  });

  const contacts = await prisma.agencyContact.findMany({
    where: { partnerId: loserId },
  });
  for (const c of contacts) {
    const email = (c.email || "").trim().toLowerCase() || null;
    if (email) {
      const existing = await prisma.agencyContact.findUnique({
        where: { partnerId_email: { partnerId: keeperId, email } },
      });
      if (existing) {
        await prisma.agencyOutreachTarget.updateMany({
          where: { agencyContactId: c.id },
          data: { agencyContactId: existing.id },
        });
        await prisma.agencyContact.delete({ where: { id: c.id } });
        continue;
      }
    }
    await prisma.agencyContact.update({
      where: { id: c.id },
      data: { partnerId: keeperId, ...(email ? { email } : {}) },
    });
  }

  await prisma.agencyOutreachTarget.updateMany({
    where: { partnerId: loserId },
    data: {
      partnerId: keeperId,
      company: canonName,
      partnerSlug: keeper.slug,
      market: keeper.market,
    },
  });

  const links = await prisma.marquePartner.findMany({
    where: { partnerId: loserId },
  });
  for (const link of links) {
    const dup = await prisma.marquePartner.findUnique({
      where: {
        marqueId_partnerId: { marqueId: link.marqueId, partnerId: keeperId },
      },
    });
    if (dup) await prisma.marquePartner.delete({ where: { id: link.id } });
    else
      await prisma.marquePartner.update({
        where: { id: link.id },
        data: { partnerId: keeperId },
      });
  }

  for (const model of [
    "partnerTalent",
    "partnerTarifOverride",
    "partnerProject",
  ] as const) {
    // handled below individually
  }

  const talents = await prisma.partnerTalent.findMany({
    where: { partnerId: loserId },
  });
  for (const t of talents) {
    const dup = await prisma.partnerTalent.findUnique({
      where: {
        partnerId_talentId: { partnerId: keeperId, talentId: t.talentId },
      },
    });
    if (dup) await prisma.partnerTalent.delete({ where: { id: t.id } });
    else
      await prisma.partnerTalent.update({
        where: { id: t.id },
        data: { partnerId: keeperId },
      });
  }

  const tarifs = await prisma.partnerTarifOverride.findMany({
    where: { partnerId: loserId },
  });
  for (const t of tarifs) {
    const dup = await prisma.partnerTarifOverride.findUnique({
      where: {
        partnerId_talentId: { partnerId: keeperId, talentId: t.talentId },
      },
    });
    if (dup) await prisma.partnerTarifOverride.delete({ where: { id: t.id } });
    else
      await prisma.partnerTarifOverride.update({
        where: { id: t.id },
        data: { partnerId: keeperId },
      });
  }

  const projects = await prisma.partnerProject.findMany({
    where: { partnerId: loserId },
  });
  for (const p of projects) {
    const dup = await prisma.partnerProject.findUnique({
      where: {
        partnerId_projectId: { partnerId: keeperId, projectId: p.projectId },
      },
    });
    if (dup) await prisma.partnerProject.delete({ where: { id: p.id } });
    else
      await prisma.partnerProject.update({
        where: { id: p.id },
        data: { partnerId: keeperId },
      });
  }

  await prisma.partnerView.updateMany({
    where: { partnerId: loserId },
    data: { partnerId: keeperId },
  });

  await prisma.partner.update({
    where: { id: loserId },
    data: {
      isActive: false,
      name: `${loser.name} [fusionné → ${canonName}]`,
      description: `Fusionné dans ${canonName} (${keeperId})`,
    },
  });

  return { from: loser.name, to: keeper.name };
}

async function finalize(keeperId: string, canonName: string, market?: "FR" | "BENELUX") {
  await prisma.partner.update({
    where: { id: keeperId },
    data: {
      name: canonName,
      isActive: true,
      ...(market ? { market } : {}),
    },
  });
  await prisma.agencyOutreachTarget.updateMany({
    where: { partnerId: keeperId },
    data: {
      company: canonName,
      ...(market ? { market } : {}),
    },
  });
  const c = await prisma.partner.findUnique({
    where: { id: keeperId },
    select: {
      name: true,
      market: true,
      _count: {
        select: {
          agencyContacts: true,
          agencyOutreachTargets: true,
        },
      },
    },
  });
  return c;
}

async function main() {
  const geo = [];
  for (const id of [
    "cmxqa9yl8008yc8vfoznh54l7", // PR Related NL & Prins PR
    "cmxqaadsg00cfc8vfjpr6c5u0", // Socialsky
    "cmxqa9wcw0085c8vfgtup1z22", // Progress Communications
  ]) {
    geo.push(await setBenelux(id));
  }
  console.log("GEO", geo);

  const merges = [
    {
      canon: "UPR",
      keeper: "cmvrvm9hj0002ia08autdk9nw",
      losers: ["cmwou0qal000kjq07gtwwl0oc"],
      market: "BENELUX" as const,
    },
    {
      canon: "187 COM",
      keeper: "cmvry7ni5003sil08qrgumumu",
      losers: ["cmwvxefqp0013l20883cnr6et"],
    },
    {
      canon: "DEPT",
      keeper: "cmxqaai0700ddc8vf8yh5k5e5", // DEPT®
      losers: ["cmt6yh431003aia0477lxgsia"],
    },
    {
      canon: "Meet Up Agency",
      keeper: "cmvi5ix160000jw08n1bci488", // meetupagency 1c
      losers: ["cmx7q6us4009kc8idjzdufm0s"],
    },
    {
      canon: "Monet",
      keeper: "cmm0paesf0000lb04jh6l39oo", // Monet RP 37c
      losers: ["cmxostl4u003mjs086rj4l3ir"],
    },
    {
      canon: "MNSTR",
      keeper: "cmwnvqirc001kkw08fhmaevor",
      losers: ["cmxqa6ua60004c8vfr5wd5yoi"],
    },
    {
      canon: "FCINQ",
      keeper: "cmwt3thps000ql107sgc5pdh9", // 1c/1t
      losers: ["cmwt3vtve000gjj08suabzw0a"],
    },
    {
      canon: "Publicis Consultants",
      keeper: "cmrao47ti00biju045senxoqd", // Publicis Consultat 80c
      losers: ["cmwkutevq0008l508lrpbpek8"],
    },
    {
      canon: "Pascale Venot",
      keeper: "cmm0rgji00011jm04rq4tgyp6",
      losers: ["cmwm1zeu80006lh07bt4l3s1j"],
    },
    {
      canon: "BeInfluence France",
      keeper: "cmx3ccpps000ila0800nlya5f", // 4c FR
      losers: ["cmxqa9vxq0080c8vfz3bz0j8o"], // BeInfluence 1c FR
      market: "FR" as const,
    },
    {
      canon: "Progress Communications",
      keeper: "cmxqa9wcw0085c8vfgtup1z22",
      losers: ["cmxqa9xmx008kc8vfjihy67al"], // Belgium
      market: "BENELUX" as const,
    },
  ];

  const report = [];
  for (const m of merges) {
    for (const loser of m.losers) {
      await mergeInto(m.keeper, loser, m.canon);
    }
    const after = await finalize(m.keeper, m.canon, m.market);
    report.push(after);
    console.log(
      `✓ ${after?.name} (${after?.market}) → ${after?._count.agencyContacts}c / ${after?._count.agencyOutreachTargets}t`
    );
  }

  // Rename Socialsky / PR Related already set market; ensure names clean
  await prisma.partner.update({
    where: { id: "cmxqa9yl8008yc8vfoznh54l7" },
    data: { name: "PR Related NL & Prins PR" },
  });

  console.log(JSON.stringify({ geo, report }, null, 2));
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
