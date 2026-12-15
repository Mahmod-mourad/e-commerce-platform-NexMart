import { NextResponse, type NextRequest } from "next/server"
import { prisma } from "@/lib/prisma"
import { errorResponse, requireAdmin } from "@/lib/api/http"

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const product = await prisma.product.findUnique({
      where: { id: (await params).id },
      include: {
        reviews: {
          include: {
            user: {
              select: { id: true, name: true, image: true },
            },
          },
        },
      },
    })

    if (!product) {
      return NextResponse.json({ error: "Product not found" }, { status: 404 })
    }

    return NextResponse.json(product)
  } catch (error) {
    return errorResponse(error, "GET product error")
  }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(request)

    const { name, description, price, category, images, brand, model, stock, featured } = await request.json()
    const product = await prisma.product.update({
      where: { id: (await params).id },
      data: { name, description, price, category, images, brand, model, stock, featured },
    })
    return NextResponse.json(product)
  } catch (error) {
    return errorResponse(error, "PUT product error")
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(request)

    await prisma.product.delete({ where: { id: (await params).id } })
    return NextResponse.json({ success: true })
  } catch (error) {
    return errorResponse(error, "DELETE product error")
  }
}
