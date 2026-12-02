import { Router } from 'express'
import QRCode from 'qrcode'
import crypto from 'node:crypto'
import { Coupon } from '../models/Coupon.js'
import { CouponBatch } from '../models/CouponBatch.js'
import { Participant } from '../models/Participant.js'
import { Winner } from '../models/Winner.js'
import { requireAdminAuth } from '../middleware/auth.js'
import { couponValidateLimiter } from '../middleware/rateLimiter.js'

const router = Router()

// 0. Direct QR image endpoint (returns real PNG image directly in browser)
router.get(['/qr/:id', '/qr/:id.png'], async (req, res) => {
  try {
    const rawId = req.params.id || ''
    const cleanId = rawId.replace(/[^A-Za-z0-9]/g, '').trim().toUpperCase()

    // Determine domain from origin, referer, or default
    const origin = req.get('origin') || req.get('referer')
    let baseUrl = process.env.PUBLIC_SITE_URL || 'https://www.valancheryshoppingfestival.com'
    if (origin) {
      try {
        const u = new URL(origin)
        baseUrl = u.origin
      } catch {}
    }

    const regUrl = `${baseUrl}/?coupon=${cleanId}`

    const qrBuffer = await QRCode.toBuffer(regUrl, {
      width: 600,
      margin: 2,
      color: {
        dark: '#000000',
        light: '#FFFFFF',
      },
    })

    res.setHeader('Content-Type', 'image/png')
    res.setHeader('Cache-Control', 'public, max-age=86400')
    res.send(qrBuffer)
  } catch (error: any) {
    res.status(500).send('Error generating QR image')
  }
})

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const DIGITS = '0123456789'

// Helper to generate guaranteed unique 13-character coupon ID using CSPRNG (5 letters + 8 numbers randomly placed)
function generateRandom13Char(): string {
  const chars: string[] = []
  // 5 letters
  for (let i = 0; i < 5; i++) {
    chars.push(LETTERS[crypto.randomInt(0, LETTERS.length)])
  }
  // 8 digits
  for (let i = 0; i < 8; i++) {
    chars.push(DIGITS[crypto.randomInt(0, DIGITS.length)])
  }
  // Fisher-Yates shuffle using crypto
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1)
    const temp = chars[i]
    chars[i] = chars[j]
    chars[j] = temp
  }
  return chars.join('')
}

// 1. Validate a single coupon token — rate limited: 60/min per IP to prevent code guessing
router.get(['/validate', '/validate/:id'], couponValidateLimiter, async (req, res) => {
  try {
    const rawId = (req.params.id || req.query.code || '') as string
    const cleanId = rawId.replace(/[^A-Za-z0-9]/g, '').trim().toUpperCase()

    // Must be exactly 13 characters
    if (!cleanId || cleanId.length !== 13) {
      return res.json({
        valid: false,
        status: 'Invalid',
        message: 'Please enter a valid 13-character festival coupon code.',
      })
    }

    // 1. Check if already redeemed — search by 13-character code (indexed lean lookup)
    const registeredUser = await Participant.findOne({ couponId: cleanId }).select('registeredAt').lean()
    if (registeredUser) {
      return res.json({
        valid: false,
        status: 'Used',
        usedAt: registeredUser.registeredAt,
        message: 'This coupon has already been used and is no longer valid.',
      })
    }

    // 2. Search coupon by 13-character code (id) ONLY — indexed lean lookup
    const existingCoupon = await Coupon.findOne({ id: cleanId }).select('id status usedAt').lean()

    if (existingCoupon) {
      if (existingCoupon.status === 'Used') {
        return res.json({
          valid: false,
          status: 'Used',
          usedAt: existingCoupon.usedAt,
          message: 'This coupon has already been used and is no longer valid.',
        })
      }
      return res.json({
        valid: true,
        status: 'Unused',
        coupon: { id: existingCoupon.id, status: 'Unused' },
        message: 'Valid Festival Coupon! Ready for registration.',
      })
    }

    // Coupon not found in DB
    return res.json({
      valid: false,
      status: 'Invalid',
      message: 'Coupon not found. Please check the 13-character code and try again.',
    })
  } catch (error: any) {
    res.status(500).json({ valid: false, status: 'Invalid', message: error.message })
  }
})


const PREFIX_SERIES = [
  ['A', 'B', 'C', 'D'],
  ['E', 'F', 'G', 'H'],
  ['I', 'J', 'K', 'L'],
  ['M', 'N', 'O', 'P'],
  ['Q', 'R', 'S', 'T'],
  ['U', 'V', 'W', 'X'],
] as const
const SERIES_ROW_LIMIT = 100000 // 100,000 per prefix × 4 = 400,000 (4 Lakh) coupons per series

function parseMaxGlobalSerial(text: string): number {
  let max = 0
  const prefixedMatches = text.matchAll(/([A-Z])(\d+)/gi)
  let foundPrefixed = false
  for (const m of prefixedMatches) {
    foundPrefixed = true
    const letter = m[1].toUpperCase()
    const num = parseInt(m[2], 10)
    const seriesIdx = PREFIX_SERIES.findIndex((group) => (group as readonly string[]).includes(letter))
    const globalVal = seriesIdx >= 0 ? seriesIdx * SERIES_ROW_LIMIT + num : num
    if (globalVal > max) max = globalVal
  }
  if (!foundPrefixed) {
    const matches = text.match(/\d+/g) || []
    for (const m of matches) {
      const val = parseInt(m, 10)
      if (val > max) max = val
    }
  }
  return max
}

// 2. Generate a new batch of unique coupons
router.post('/generate', requireAdminAuth, async (req, res) => {
  try {
    const count = Math.min(Math.max(1, Number(req.body.count) || 10), 500000)
    const name = req.body.name || `Batch ${new Date().toLocaleDateString('en-GB')} (${count} coupons)`
    const batchId = `BATCH-${Date.now()}`
    const now = new Date().toISOString()

    let startSerial = Number(req.body.startSerial)
    if (!startSerial || startSerial < 1) {
      const existingBatches = await CouponBatch.find({}, { startId: 1, endId: 1 }).lean()
      let maxSerial = 0
      for (const b of existingBatches) {
        const val = parseMaxGlobalSerial(`${b.startId || ''} ${b.endId || ''}`)
        if (val > maxSerial) maxSerial = val
      }
      startSerial = maxSerial + 1
    }

    // Query existing IDs to ensure 100% collision-free batch
    const existingCoupons = await Coupon.find({}, { id: 1 }).lean()
    const existingSet = new Set(existingCoupons.map((c) => c.id))

    const basePerPrefix = Math.floor(count / 4)
    const remainder = count % 4
    const slotCounts = [
      basePerPrefix + (remainder >= 1 ? 1 : 0),
      basePerPrefix + (remainder >= 2 ? 1 : 0),
      basePerPrefix + (remainder >= 3 ? 1 : 0),
      basePerPrefix,
    ]
    const maxRows = Math.max(...slotCounts)

    const newCoupons = []
    for (let offset = 0; offset < maxRows; offset++) {
      const globalRow = startSerial + offset
      const seriesIndex = Math.min(Math.floor((globalRow - 1) / SERIES_ROW_LIMIT), PREFIX_SERIES.length - 1)
      const rowInSeries = ((globalRow - 1) % SERIES_ROW_LIMIT) + 1
      const prefixes = PREFIX_SERIES[seriesIndex]

      for (let slot = 0; slot < 4; slot++) {
        if (offset < slotCounts[slot]) {
          const prefix = prefixes[slot]
          let id = generateRandom13Char()
          while (existingSet.has(id)) {
            id = generateRandom13Char()
          }
          existingSet.add(id)
          newCoupons.push({
            id,
            serialNo: `${prefix}${String(rowInSeries).padStart(5, '0')}`,
            batchId,
            batchName: name,
            status: 'Unused' as const,
            createdAt: now,
          })
        }
      }
    }

    // High-speed chunked insert for large volumes (1 Lakh+)
    const CHUNK_SIZE = 5000
    for (let i = 0; i < newCoupons.length; i += CHUNK_SIZE) {
      const slice = newCoupons.slice(i, i + CHUNK_SIZE)
      await Coupon.insertMany(slice, { ordered: false })
    }

    const firstSerial = newCoupons[0]?.serialNo || newCoupons[0]?.id || ''
    const lastSerial = newCoupons[newCoupons.length - 1]?.serialNo || newCoupons[newCoupons.length - 1]?.id || ''
    const startId = newCoupons.length > 1 ? `${firstSerial} - ${lastSerial}` : firstSerial
    const endId = lastSerial

    const batch = await CouponBatch.create({
      id: batchId,
      name,
      batchName: name,
      count,
      startId,
      endId,
      createdAt: now,
      unusedCount: count,
      usedCount: 0,
    })

    res.status(201).json({ ok: true, batch, coupons: newCoupons })
  } catch (error: any) {
    res.status(500).json({ ok: false, error: error.message })
  }
})

// 2.5 Bulk Insert Coupons (from frontend generator)
router.post('/bulk-insert', requireAdminAuth, async (req, res) => {
  try {
    const { batch, coupons } = req.body || {}
    
    if (batch && batch.id) {
      const batchDoc = {
        ...batch,
        name: batch.name || batch.batchName,
        batchName: batch.batchName || batch.name,
      }
      await CouponBatch.updateOne(
        { id: batch.id },
        { $set: batchDoc },
        { upsert: true }
      )
    }

    if (Array.isArray(coupons) && coupons.length > 0) {
      const CHUNK_SIZE = 5000
      for (let i = 0; i < coupons.length; i += CHUNK_SIZE) {
        const slice = coupons.slice(i, i + CHUNK_SIZE)
        try {
          await Coupon.insertMany(slice, { ordered: false })
        } catch (insertErr: any) {
          // If duplicates exist, ignore duplicate key errors (code 11000)
          if (insertErr.code !== 11000 && !insertErr.writeErrors) {
            console.error('Batch insert warning:', insertErr)
          }
        }
      }
    }

    res.json({ ok: true, insertedCount: coupons?.length || 0 })
  } catch (error: any) {
    res.status(500).json({ ok: false, error: error.message })
  }
})


// 3. Get coupons & batches (supports pagination, search, status filter for directory view - ADMIN ONLY)
router.get('/', requireAdminAuth, async (req, res) => {
  try {
    const batchId = req.query.batchId as string

    // ── Batch-specific fetch (for Excel export when no page param is given) ──
    if (batchId && !req.query.page) {
      const limit = Math.min(Math.max(1, Number(req.query.limit) || 50000), 100000)
      const batchCoupons = await Coupon.find({ batchId }).limit(limit).lean()
      return res.json({ ok: true, coupons: batchCoupons })
    }

    // ── Directory / paginated view ──
    const page    = Math.max(1, Number(req.query.page)  || 1)
    const perPage = Math.min(Math.max(1, Number(req.query.limit) || 50), 200)
    const search  = ((req.query.search as string) || '').trim().toUpperCase()
    const status  = (req.query.status as string) || 'all'

    // Build filter
    const filter: Record<string, any> = {}
    if (batchId)             filter.batchId = batchId
    if (status === 'Used')   filter.status = 'Used'
    if (status === 'Unused') filter.status = 'Unused'
    if (search) {
      filter.$or = [
        { id: { $regex: search, $options: 'i' } },
        { serialNo: { $regex: search, $options: 'i' } },
      ]
    }

    const [totalCoupons, filteredCount, coupons, batches] = await Promise.all([
      Coupon.countDocuments({}),
      Coupon.countDocuments(filter),
      Coupon.find(filter, {
        id: 1, serialNo: 1, batchId: 1, status: 1,
        createdAt: 1, usedAt: 1,
        usedByParticipantName: 1, usedByParticipantPhone: 1, usedByParticipantId: 1,
      })
        .sort({ serialNo: 1, createdAt: 1 })
        .skip((page - 1) * perPage)
        .limit(perPage)
        .lean(),
      CouponBatch.find().sort({ createdAt: -1 }).lean(),
    ])

    res.json({ ok: true, coupons, batches, totalCoupons, filteredCount })
  } catch (error: any) {
    res.status(500).json({ ok: false, error: error.message })
  }
})


// 4. Get all batches (ADMIN ONLY)
router.get('/batches', requireAdminAuth, async (_req, res) => {
  try {
    const batches = await CouponBatch.find().sort({ createdAt: -1 }).lean()
    res.json({ ok: true, batches })
  } catch (error: any) {
    res.status(500).json({ ok: false, error: error.message })
  }
})

// 5. Delete coupon batches (via query params: ?batchId=... or ?all=true)
router.delete('/', requireAdminAuth, async (req, res) => {
  try {
    const batchId = req.query.batchId as string
    const isAll = req.query.all === 'true'

    if (isAll) {
      return res.status(403).json({
        ok: false,
        error: 'Mass deletion of all coupons is disabled to protect printed batches and live festival data.',
      })
    }

    if (batchId) {
      const batchCoupons = await Coupon.find({ batchId }, { id: 1, serialNo: 1 }).lean()
      const couponIdentifiers = new Set<string>()
      batchCoupons.forEach((c: any) => {
        if (c.id) couponIdentifiers.add(String(c.id).toUpperCase())
        if (c.serialNo) couponIdentifiers.add(String(c.serialNo).toUpperCase())
      })
      const couponIdsArray = Array.from(couponIdentifiers)

      if (couponIdsArray.length > 0) {
        // Find participants linked to this batch's coupons
        const participantsToDelete = await Participant.find({ couponId: { $in: couponIdsArray } }, { id: 1 }).lean()
        const participantIds = participantsToDelete.map((p: any) => p.id).filter(Boolean)

        if (participantIds.length > 0) {
          // Delete winners linked to those participants FIRST
          await Winner.deleteMany({ participantId: { $in: participantIds } })
          // Then delete the participants
          await Participant.deleteMany({ id: { $in: participantIds } })
        }
      }

      await Promise.all([
        CouponBatch.deleteOne({ id: batchId }),
        Coupon.deleteMany({ batchId }),
      ])

      // Clean up any orphan coupons whose batch no longer exists
      const allBatches = await CouponBatch.find({}, { id: 1 }).lean()
      const activeIds = allBatches.map((b: any) => b.id)
      await Coupon.deleteMany({ batchId: { $nin: activeIds } })

      return res.json({ ok: true, message: 'Batch, participants, and winners deleted' })
    }

    res.status(400).json({ ok: false, error: 'batchId or all=true required' })
  } catch (error: any) {
    res.status(500).json({ ok: false, error: error.message })
  }
})

// 6. Delete a coupon batch by ID in URL path (/batches/:id)
router.delete('/batches/:id', requireAdminAuth, async (req, res) => {
  try {
    const batchId = req.params.id

    // Find coupons in batch
    const batchCoupons = await Coupon.find({ batchId }, { id: 1, serialNo: 1 }).lean()
    const couponIdentifiers = new Set<string>()
    batchCoupons.forEach((c: any) => {
      if (c.id) couponIdentifiers.add(String(c.id).toUpperCase())
      if (c.serialNo) couponIdentifiers.add(String(c.serialNo).toUpperCase())
    })
    const couponIdsArray = Array.from(couponIdentifiers)

    if (couponIdsArray.length > 0) {
      // Find participants linked to this batch's coupons
      const participantsToDelete = await Participant.find({ couponId: { $in: couponIdsArray } }, { id: 1 }).lean()
      const participantIds = participantsToDelete.map((p: any) => p.id).filter(Boolean)

      if (participantIds.length > 0) {
        // Delete winners linked to those participants FIRST
        await Winner.deleteMany({ participantId: { $in: participantIds } })
        // Then delete the participants
        await Participant.deleteMany({ id: { $in: participantIds } })
      }
    }

    await Promise.all([
      CouponBatch.deleteOne({ id: batchId }),
      Coupon.deleteMany({ batchId }),
    ])

    // Clean up any orphan coupons whose batch no longer exists
    const allBatches = await CouponBatch.find({}, { id: 1 }).lean()
    const activeIds = allBatches.map((b: any) => b.id)
    await Coupon.deleteMany({ batchId: { $nin: activeIds } })

    res.json({ ok: true, message: 'Batch, participants, and winners deleted' })
  } catch (error: any) {
    res.status(500).json({ ok: false, error: error.message })
  }
})

export default router
