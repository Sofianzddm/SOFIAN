/**
 * Fusionne les doublons Partner → fiche avec le plus de contacts, nom canonique.
 *
 * Usage: npx tsx scripts/merge-duplicate-partners.ts
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

type MergeJob = {
  canonName: string;
  /** Keeper = plus de contacts ; losers à absorber. */
  keeperId: string;
  loserIds: string[];
};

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
  let contactsMoved = 0;
  let contactsDropped = 0;
  for (const c of contacts) {
    const email = (c.email || "").trim().toLowerCase() || null;
    if (email) {
      const existing = await prisma.agencyContact.findUnique({
        where: {
          partnerId_email: { partnerId: keeperId, email },
        },
      });
      if (existing) {
        // Rattache les targets du contact loser vers le contact keeper.
        await prisma.agencyOutreachTarget.updateMany({
          where: { agencyContactId: c.id },
          data: { agencyContactId: existing.id },
        });
        await prisma.agencyContact.delete({ where: { id: c.id } });
        contactsDropped += 1;
        continue;
      }
    }
    await prisma.agencyContact.update({
      where: { id: c.id },
      data: {
        partnerId: keeperId,
        ...(email ? { email } : {}),
      },
    });
    contactsMoved += 1;
  }

  const targets = await prisma.agencyOutreachTarget.updateMany({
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
  let linksMoved = 0;
  let linksDropped = 0;
  for (const link of links) {
    const dup = await prisma.marquePartner.findUnique({
      where: {
        marqueId_partnerId: {
          marqueId: link.marqueId,
          partnerId: keeperId,
        },
      },
    });
    if (dup) {
      await prisma.marquePartner.delete({ where: { id: link.id } });
      linksDropped += 1;
    } else {
      await prisma.marquePartner.update({
        where: { id: link.id },
        data: { partnerId: keeperId },
      });
      linksMoved += 1;
    }
  }

  // Talents
  const talents = await prisma.partnerTalent.findMany({
    where: { partnerId: loserId },
  });
  for (const t of talents) {
    const dup = await prisma.partnerTalent.findUnique({
      where: {
        partnerId_talentId: {
          partnerId: keeperId,
          talentId: t.talentId,
        },
      },
    });
    if (dup) await prisma.partnerTalent.delete({ where: { id: t.id } });
    else
      await prisma.partnerTalent.update({
        where: { id: t.id },
        data: { partnerId: keeperId },
      });
  }

  // Tarif overrides
  const tarifs = await prisma.partnerTarifOverride.findMany({
    where: { partnerId: loserId },
  });
  for (const t of tarifs) {
    const dup = await prisma.partnerTarifOverride.findUnique({
      where: {
        partnerId_talentId: {
          partnerId: keeperId,
          talentId: t.talentId,
        },
      },
    });
    if (dup) await prisma.partnerTarifOverride.delete({ where: { id: t.id } });
    else
      await prisma.partnerTarifOverride.update({
        where: { id: t.id },
        data: { partnerId: keeperId },
      });
  }

  // Projects
  const projects = await prisma.partnerProject.findMany({
    where: { partnerId: loserId },
  });
  for (const p of projects) {
    const dup = await prisma.partnerProject.findUnique({
      where: {
        partnerId_projectId: {
          partnerId: keeperId,
          projectId: p.projectId,
        },
      },
    });
    if (dup) await prisma.partnerProject.delete({ where: { id: p.id } });
    else
      await prisma.partnerProject.update({
        where: { id: p.id },
        data: { partnerId: keeperId },
      });
  }

  // Gift demandes
  const gifts = await prisma.demandeGiftPartner.findMany({
    where: { partnerId: loserId },
  });
  for (const g of gifts) {
    const dup = await prisma.demandeGiftPartner.findUnique({
      where: {
        demandeGiftId_partnerId: {
          demandeGiftId: g.demandeGiftId,
          partnerId: keeperId,
        },
      },
    });
    if (dup) {
      await prisma.demandeGiftPartner.delete({
        where: {
          demandeGiftId_partnerId: {
            demandeGiftId: g.demandeGiftId,
            partnerId: loserId,
          },
        },
      });
    } else {
      await prisma.demandeGiftPartner.delete({
        where: {
          demandeGiftId_partnerId: {
            demandeGiftId: g.demandeGiftId,
            partnerId: loserId,
          },
        },
      });
      await prisma.demandeGiftPartner.create({
        data: {
          demandeGiftId: g.demandeGiftId,
          partnerId: keeperId,
        },
      });
    }
  }

  // Views → move
  await prisma.partnerView.updateMany({
    where: { partnerId: loserId },
    data: { partnerId: keeperId },
  });

  // Désactive le loser (garde l'historique slug si besoin)
  await prisma.partner.update({
    where: { id: loserId },
    data: {
      isActive: false,
      name: `${loser.name} [fusionné → ${canonName}]`,
      description: `Fusionné dans ${canonName} (${keeperId}) le ${new Date().toISOString().slice(0, 10)}.`,
    },
  });

  return {
    from: loser.name,
    to: keeper.name,
    contactsMoved,
    contactsDropped,
    targets: targets.count,
    linksMoved,
    linksDropped,
  };
}

async function main() {
  const jobs: MergeJob[] = [
    {
      canonName: "Burson",
      keeperId: "cmr97nuny0004jl0439irwu9n", // 16c
      loserIds: ["cmm0g2u400000jm04p6hsz17y"], // 5c
    },
    {
      canonName: "Allegria Paris",
      keeperId: "cmuwvq9n3000cl406jxn5yvxf", // allegriaparis 2c
      loserIds: ["cmwotuy7t000cl708lsmvr364"],
    },
    {
      canonName: "WE MAJE",
      keeperId: "cmx6exzwd001fle08mu9g2yp8", // We Maje 2c
      loserIds: ["cmxqa976i003rc8vfcr9p3l67"],
    },
    {
      canonName: "Newscreen",
      keeperId: "cmt6ys7k6001vjs0414mxciyd", // 2c
      loserIds: ["cmt6yqzuc001ujs044q2njgkd"],
    },
    {
      canonName: "Marie-Antoinette",
      keeperId: "cmr0m9zpt0000pk103uixof4n", // Marie Antoinette 12c
      loserIds: ["cmwt2tp9b000ole08l5vc7aiz"],
    },
    {
      canonName: "WOÔ",
      keeperId: "cmlumwdaa0000l404pil5fz8y", // WOO Paris 101c
      loserIds: [
        "cmls9imzo000cq85m0f9j56s5", // WOO - Groupe L'oreal
        "cmwukbt89001rjs07n02g8kwo", // WOÔ (groupe Olyn)
      ],
    },
    {
      canonName: "Øconnection",
      keeperId: "cmr0rg8x90002la04rhinawkk", // Oconnection 32c
      loserIds: [
        "cmpwowdsp0005js045foih2l0", // O Connection
        "cmwkv7sba000old0861hlxdo4", // Øconnection
        "cmxoudirm007hjs0880geolqn", // Øconnection / Øcube
      ],
    },
    {
      canonName: "Jack Taylor",
      keeperId: "cmwozn23o000fjx08ird4209n", // 1c
      loserIds: ["cmwys6uf20016jt075w40x3i1"],
    },
    {
      canonName: "Dire Agency",
      keeperId: "cmmc7tegy0000js04x61dgwvw", // 19c
      loserIds: ["cmwnh5tfa0008jj07mbzhi3n8"],
    },
    {
      canonName: "Havas Play France",
      keeperId: "cmwlvy5t7000kld08omuriiw4", // Havas Play 3c
      loserIds: ["cmwktwlkw002fjy08r2o504tn"],
    },
  ];

  const report = [];

  for (const job of jobs) {
    const details = [];
    for (const loserId of job.loserIds) {
      const r = await mergeInto(job.keeperId, loserId, job.canonName);
      details.push(r);
    }
    await prisma.partner.update({
      where: { id: job.keeperId },
      data: { name: job.canonName, isActive: true },
    });
    await prisma.agencyOutreachTarget.updateMany({
      where: { partnerId: job.keeperId },
      data: { company: job.canonName },
    });
    const counts = await prisma.partner.findUnique({
      where: { id: job.keeperId },
      select: {
        name: true,
        _count: {
          select: {
            agencyContacts: true,
            agencyOutreachTargets: true,
            marques: true,
          },
        },
      },
    });
    report.push({ canon: job.canonName, after: counts, merges: details });
    console.log(
      `✓ ${job.canonName} → ${counts?._count.agencyContacts}c / ${counts?._count.agencyOutreachTargets}t / ${counts?._count.marques}m`
    );
  }

  console.log(JSON.stringify(report, null, 2));
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
