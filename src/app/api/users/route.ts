import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import prisma from "@/lib/prisma";
import bcrypt from "bcryptjs";
import { Prisma } from "@prisma/client";

// GET - Liste des users (filtrable par rôle)
export async function GET(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const role = searchParams.get("role");
    const showAll = searchParams.get("showAll") === "true";

    // Assistante TM : uniquement la liste des TM (assignation manager à la création)
    if (session.user.role === "ASSISTANTE_TM") {
      if (role !== "TM") {
        return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
      }
    } else if (session.user.role === "BUSINESS_DEVELOPER") {
      // BD : uniquement les CM (assignation Account Manager sur une collab)
      if (role !== "CM") {
        return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
      }
    } else if (!["ADMIN", "HEAD_OF", "HEAD_OF_INFLUENCE", "HEAD_OF_SALES"].includes(session.user.role)) {
      // Seuls ADMIN et HEAD_OF peuvent voir la liste complète
      return NextResponse.json({ error: "Permissions insuffisantes" }, { status: 403 });
    }

    const where: any = {};
    
    // Par défaut, ne montrer que les utilisateurs actifs
    if (!showAll) {
      where.actif = true;
    }
    
    if (role) {
      const roles = role.split(",").map((r) => r.trim()).filter(Boolean);
      where.role = roles.length > 1 ? { in: roles } : role;
    }

    const users = await prisma.user.findMany({
      where,
      select: {
        id: true,
        prenom: true,
        nom: true,
        email: true,
        role: true,
        actif: true,
        createdAt: true,
      },
      orderBy: [
        { actif: "desc" },
        { prenom: "asc" },
      ],
    });

    return NextResponse.json(users);
  } catch (error) {
    console.error("Erreur GET users:", error);
    return NextResponse.json(
      { error: "Erreur lors de la récupération des utilisateurs" },
      { status: 500 }
    );
  }
}

// POST - Créer un nouvel utilisateur
export async function POST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
    }

    // Seuls les ADMIN peuvent créer des utilisateurs
    if (session.user.role !== "ADMIN") {
      return NextResponse.json({ 
        error: "Seuls les administrateurs peuvent créer des utilisateurs" 
      }, { status: 403 });
    }

    const data = await request.json();

    // Validation des champs requis
    if (!data.email || !data.prenom || !data.nom || !data.role || !data.password) {
      return NextResponse.json({ 
        error: "Email, prénom, nom, rôle et mot de passe sont requis" 
      }, { status: 400 });
    }

    // Validation du mot de passe
    if (data.password.length < 8) {
      return NextResponse.json({ 
        error: "Le mot de passe doit contenir au moins 8 caractères" 
      }, { status: 400 });
    }

    // Vérifier si l'email existe déjà
    const existing = await prisma.user.findUnique({
      where: { email: data.email },
    });

    if (existing) {
      return NextResponse.json({ 
        error: "Un utilisateur avec cet email existe déjà" 
      }, { status: 400 });
    }

    // Hasher le mot de passe
    const hashedPassword = await bcrypt.hash(data.password, 10);

    // Créer l'utilisateur avec le mot de passe hashé
    const user = await prisma.user.create({
      data: {
        email: data.email,
        prenom: data.prenom,
        nom: data.nom,
        password: hashedPassword,
        role: data.role,
        actif: true,
      },
      select: {
        id: true,
        prenom: true,
        nom: true,
        email: true,
        role: true,
        actif: true,
        createdAt: true,
      },
    });

    return NextResponse.json(user, { status: 201 });
  } catch (error) {
    console.error("Erreur POST user:", error);

    const isRoleEnumMismatch =
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2004" &&
      String((error.meta as { database_error?: string } | undefined)?.database_error || "").includes(
        "invalid input value for enum \"Role\": \"STRATEGY_PLANNER\""
      );

    const isRoleEnumMismatchUnknown =
      error instanceof Prisma.PrismaClientUnknownRequestError &&
      String(error.message).includes("invalid input value for enum \"Role\": \"STRATEGY_PLANNER\"");

    if (isRoleEnumMismatch || isRoleEnumMismatchUnknown) {
      return NextResponse.json(
        {
          error:
            "Le role STRATEGY_PLANNER n'existe pas dans la base connectee. Execute ALTER TYPE \"Role\" ADD VALUE IF NOT EXISTS 'STRATEGY_PLANNER' sur cette base.",
        },
        { status: 400 }
      );
    }

    return NextResponse.json(
      { error: "Erreur lors de la création de l'utilisateur" },
      { status: 500 }
    );
  }
}
