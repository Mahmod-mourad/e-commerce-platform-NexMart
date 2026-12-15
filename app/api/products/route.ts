import { NextResponse, type NextRequest } from "next/server"
import { prisma } from "@/lib/prisma"
import { getAuthUser } from "@/lib/auth"
import type { Prisma } from "@prisma/client"
import { ValidationError } from "@/lib/validation"
import { parseJson, parseWith } from "@/lib/api/parse"
import { createProductSchema, listProductsQuerySchema } from "@/lib/schemas"

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const { category, query, featured, page, limit } = parseWith(listProductsQuerySchema, {
      page: searchParams.get("page"),
      limit: searchParams.get("limit"),
      category: searchParams.get("category"),
      query: searchParams.get("query"),
      featured: searchParams.get("featured"),
    })
    const skip = (page - 1) * limit

    const where: Prisma.ProductWhereInput = {}

    if (category) where.category = category
    if (featured === "true") where.featured = true
    if (query) {
      where.OR = [
        { name: { contains: query, mode: "insensitive" } },
        { description: { contains: query, mode: "insensitive" } },
      ]
    }

    const [products, total] = await Promise.all([
      prisma.product.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: "desc" },
      }),
      prisma.product.count({ where }),
    ])

    return NextResponse.json({
      products,
      pagination: {
        total,
        pages: Math.ceil(total / limit),
        page,
        limit,
      },
    })
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }

    console.error("GET products error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const authUser = await getAuthUser(request)
    if (!authUser) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }
    if (authUser.role !== "admin") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }

    const data = await parseJson(request, createProductSchema)
    const product = await prisma.product.create({ data })
    return NextResponse.json(product)
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }

    console.error("POST products error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
