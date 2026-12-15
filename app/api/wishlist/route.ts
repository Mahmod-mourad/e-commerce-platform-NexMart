import { NextResponse, type NextRequest } from "next/server"
import { prisma } from "@/lib/prisma"
import { errorResponse, requireAuth } from "@/lib/api/http"

export async function GET(request: NextRequest) {
  try {
    const authUser = await requireAuth(request)

    const wishlist = await prisma.wishlist.findMany({
      where: { userId: authUser.userId },
      include: { product: true },
      orderBy: { createdAt: "desc" },
    })

    return NextResponse.json(wishlist)
  } catch (error) {
    return errorResponse(error, "GET wishlist error")
  }
}

export async function POST(request: NextRequest) {
  try {
    const authUser = await requireAuth(request)

    const { productId } = await request.json()
    if (!productId) {
      return NextResponse.json({ error: "Product ID is required" }, { status: 400 })
    }

    const item = await prisma.wishlist.upsert({
      where: {
        userId_productId: { userId: authUser.userId, productId },
      },
      create: { userId: authUser.userId, productId },
      update: {},
      include: { product: true },
    })

    return NextResponse.json(item)
  } catch (error) {
    return errorResponse(error, "POST wishlist error")
  }
}
