import { NextResponse, type NextRequest } from "next/server"
import { prisma } from "@/lib/prisma"
import { errorResponse, requireAuth } from "@/lib/api/http"

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ productId: string }> }
) {
  try {
    const authUser = await requireAuth(request)

    await prisma.wishlist.deleteMany({
      where: { userId: authUser.userId, productId: (await params).productId },
    })

    return NextResponse.json({ success: true })
  } catch (error) {
    return errorResponse(error, "DELETE wishlist error")
  }
}
