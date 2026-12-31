import { NextResponse } from 'next/server'
import { connectDB } from '@/lib/db'

export const dynamic = 'force-dynamic'

// Server-side IP rate limiting: 200 coupons per 30 minutes per IP (supports shared festival Wi-Fi)
const ipRegistrationRecords = new Map<string, { timestamps: number[]; lockoutUntil?: number }>()

function checkIpRateLimit(ip: string): { isBlocked: boolean; message: string } {
  const now = Date.now()
  const windowMs = 30 * 60 * 1000 // 30 minutes
  const maxRegistrations = 200
  const lockoutMs = 2 * 60 * 60 * 1000 // 2 hours

  let rec = ipRegistrationRecords.get(ip)
  if (!rec) {
    rec = { timestamps: [] }
    ipRegistrationRecords.set(ip, rec)
  }

  if (rec.lockoutUntil && now < rec.lockoutUntil) {
    const remainingSec = Math.ceil((rec.lockoutUntil - now) / 1000)
    const hours = Math.floor(remainingSec / 3600)
    const mins = Math.ceil((remainingSec % 3600) / 60)
    const timeStr = hours > 0 ? `${hours}h ${mins}m` : `${mins}m`
    return {
      isBlocked: true,
      message: `You have registered too many coupons from this device. Please take a break and try again after 2 hours (in ${timeStr}).`,
    }
  }

  rec.timestamps = rec.timestamps.filter((ts) => now - ts < windowMs)
  if (rec.timestamps.length >= maxRegistrations) {
    rec.lockoutUntil = now + lockoutMs
    return {
      isBlocked: true,
      message: 'You have registered too many coupons from this device. Please take a break and try again after 2 hours.',
    }
  }

  return { isBlocked: false, message: '' }
}

function recordIpRegistration(ip: string) {
  const now = Date.now()
  const maxRegistrations = 200
  const lockoutMs = 2 * 60 * 60 * 1000
  let rec = ipRegistrationRecords.get(ip)
  if (!rec) {
    rec = { timestamps: [] }
    ipRegistrationRecords.set(ip, rec)
  }
  rec.timestamps.push(now)
  if (rec.timestamps.length >= maxRegistrations) {
    rec.lockoutUntil = now + lockoutMs
  }
}

export async function POST(request: Request) {
  try {
    const clientIp =
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      request.headers.get('x-real-ip') ||
      'unknown'

    const rateCheck = checkIpRateLimit(clientIp)
    if (rateCheck.isBlocked) {
      return NextResponse.json({ ok: false, error: rateCheck.message }, { status: 429 })
    }

    const body = await request.json()
    const { name, phone, address, location, couponId } = body || {}

    const cleanName = (name || '').trim()
    if (!cleanName) {
      return NextResponse.json({ ok: false, error: 'Full name is required' }, { status: 400 })
    }
    if (!/^[A-Za-z\s]+$/.test(cleanName)) {
      return NextResponse.json({ ok: false, error: 'Name must contain letters only' }, { status: 400 })
    }
    if (cleanName.replace(/[^A-Za-z]/g, '').length < 2) {
      return NextResponse.json({ ok: false, error: 'Name must be at least 2 letters' }, { status: 400 })
    }

    if (!phone) {
      return NextResponse.json({ ok: false, error: 'Phone number is required' }, { status: 400 })
    }

    const cleanPhone = phone.replace(/\D/g, '').slice(-10)
    const cleanCouponId = couponId ? couponId.replace(/[^A-Za-z0-9]/g, '').toUpperCase() : ''
    const db = await connectDB()
    const participantsCol = db.collection<any>('participants')
    const couponsCol = db.collection<any>('coupons')
    const countersCol = db.collection<any>('counters')

    // 1. Check if the exact same participant (same phone + coupon) already registered
    const existingSameUser = await participantsCol.findOne({
      phone: cleanPhone,
      couponId: cleanCouponId,
    })
    if (existingSameUser) {
      return NextResponse.json({ ok: true, id: existingSameUser.id, participant: existingSameUser })
    }

    // 2. Check if this coupon has already been used by someone else
    if (cleanCouponId) {
      if (cleanCouponId.length !== 13) {
        return NextResponse.json(
          { ok: false, error: 'Please enter a valid 13-character coupon code.' },
          { status: 400 }
        )
      }

      const couponAlreadyUsed = await participantsCol.findOne({
        couponId: cleanCouponId,
      })
      if (couponAlreadyUsed) {
        return NextResponse.json(
          { ok: false, error: 'This coupon has already been used and is no longer valid.' },
          { status: 400 }
        )
      }

      // 3. Check if coupon exists and is marked Used in coupons collection
      const existingCouponDoc = await couponsCol.findOne({ id: cleanCouponId })
      if (!existingCouponDoc) {
        return NextResponse.json(
          { ok: false, error: 'Coupon not found. Please check the 13-character code.' },
          { status: 400 }
        )
      }
      if (existingCouponDoc.status === 'Used') {
        return NextResponse.json(
          { ok: false, error: 'This coupon has already been used and is no longer valid.' },
          { status: 400 }
        )
      }
    }

    // Atomic sequential participant ID (eliminates collection scanning and avoids race conditions)
    let counterDoc: any = await countersCol.findOneAndUpdate(
      { _id: 'participant_id' },
      { $inc: { seq: 1 } },
      { upsert: true, returnDocument: 'after' }
    )

    // Calibration if counter was uninitialized or below 100
    if (!counterDoc || counterDoc.seq <= 1) {
      const highestDoc = await participantsCol
        .find({}, { projection: { id: 1 } })
        .sort({ id: -1 })
        .limit(1)
        .toArray()
      let maxNum = 100
      if (highestDoc.length > 0 && highestDoc[0].id) {
        const match = highestDoc[0].id.match(/\d+$/)
        if (match) {
          const parsed = parseInt(match[0], 10)
          if (!isNaN(parsed) && parsed > maxNum) maxNum = parsed
        }
      }
      counterDoc = await countersCol.findOneAndUpdate(
        { _id: 'participant_id' },
        { $set: { seq: maxNum + 1 } },
        { returnDocument: 'after' }
      )
    }

    const seq = counterDoc?.seq || 101
    const participantId = `VF2026-${String(seq).padStart(5, '0')}`
    const now = new Date().toISOString()

    const newParticipant = {
      id: participantId,
      name: cleanName,
      phone: cleanPhone,
      address: address || '',
      location: location || '',
      couponId: cleanCouponId,
      registeredAt: now,
      createdAt: now,
      eligibility: 'Eligible',
      status: 'Active',
    }

    try {
      await participantsCol.insertOne(newParticipant)
    } catch (insertErr: any) {
      if (insertErr?.code === 11000) {
        if (insertErr.keyPattern?.couponId || insertErr.message?.includes('couponId')) {
          return NextResponse.json(
            { ok: false, error: 'This coupon has already been registered.' },
            { status: 400 }
          )
        }
        // Fallback retry with next seq
        const retryDoc: any = await countersCol.findOneAndUpdate(
          { _id: 'participant_id' },
          { $inc: { seq: 1 } },
          { returnDocument: 'after' }
        )
        const retryId = `VF2026-${String(retryDoc?.seq || seq + 1).padStart(5, '0')}`
        newParticipant.id = retryId
        await participantsCol.insertOne(newParticipant)
      } else {
        throw insertErr
      }
    }

    // Mark coupon as used in MongoDB atomically with double-spend guard
    if (cleanCouponId) {
      const updatedCoupon = await couponsCol.findOneAndUpdate(
        { id: cleanCouponId, status: { $ne: 'Used' } },
        {
          $set: {
            status: 'Used',
            usedAt: now,
            usedByParticipantId: participantId,
            usedByParticipantName: name || 'Festival Participant',
            usedByParticipantPhone: cleanPhone,
          },
        },
        { returnDocument: 'after' }
      )

      if (!updatedCoupon) {
        // Rollback inserted participant to prevent double-spending
        await participantsCol.deleteOne({ id: participantId })
        return NextResponse.json(
          { ok: false, error: 'This coupon was already redeemed or is no longer available.' },
          { status: 400 }
        )
      }

      const batchesCol = db.collection('couponbatches')
      if (updatedCoupon.batchId) {
        await batchesCol.updateOne(
          { id: updatedCoupon.batchId },
          { $inc: { usedCount: 1, unusedCount: -1 } }
        )
      }
    }

    recordIpRegistration(clientIp)

    return NextResponse.json({
      ok: true,
      id: participantId,
      participant: newParticipant,
    })
  } catch (err: any) {
    console.error('App Router /api/participants/register error:', err)
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 })
  }
}

