import { NextResponse } from 'next/server'
import { connectDB } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  try {
    const body = await request.json()
    const { ids, deleteAll } = body || {}

    const db = await connectDB()
    const participantsCol = db.collection('participants')
    const couponsCol = db.collection('coupons')
    const batchesCol = db.collection('couponbatches')
    const winnersCol = db.collection('winners')

    const filter: Record<string, any> = deleteAll
      ? {}
      : Array.isArray(ids) && ids.length > 0
        ? { id: { $in: ids } }
        : { _id: null }

    const targets = await participantsCol.find(filter, { projection: { id: 1, couponId: 1 } }).toArray()
    if (targets.length === 0) {
      return NextResponse.json({ ok: true, deletedCount: 0, restoredCoupons: 0 })
    }

    const targetIds = targets.map((p: any) => p.id).filter(Boolean)
    const couponIds = Array.from(
      new Set(
        targets
          .map((p: any) => (p.couponId ? String(p.couponId).trim().toUpperCase() : ''))
          .filter(Boolean)
      )
    )

    let restoredCoupons = 0
    if (couponIds.length > 0) {
      const affectedCoupons = await couponsCol
        .find({ id: { $in: couponIds } }, { projection: { id: 1, batchId: 1 } })
        .toArray()

      const restoreRes = await couponsCol.updateMany(
        { id: { $in: couponIds } },
        {
          $set: { status: 'Unused' },
          $unset: {
            usedAt: 1,
            usedByParticipantId: 1,
            usedByParticipantName: 1,
            usedByParticipantPhone: 1,
          },
        }
      )
      restoredCoupons = restoreRes.modifiedCount || 0

      const batchCounts = new Map<string, number>()
      for (const c of affectedCoupons as any[]) {
        if (c.batchId) {
          batchCounts.set(c.batchId, (batchCounts.get(c.batchId) || 0) + 1)
        }
      }
      for (const [batchId, qty] of batchCounts.entries()) {
        await batchesCol
          .updateOne({ id: batchId }, { $inc: { usedCount: -qty, unusedCount: qty } })
          .catch(() => {})
      }
    }

    await winnersCol.deleteMany({ participantId: { $in: targetIds } }).catch(() => {})
    const delRes = await participantsCol.deleteMany({ id: { $in: targetIds } })

    return NextResponse.json({
      ok: true,
      deletedCount: delRes.deletedCount || targetIds.length,
      restoredCoupons,
    })
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 })
  }
}

