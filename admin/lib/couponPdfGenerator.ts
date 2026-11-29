import type { Coupon, CouponBatch } from '../types'

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const DIGITS = '0123456789'

function getCryptoRandomInt(max: number): number {
  if (typeof window !== 'undefined' && window.crypto && window.crypto.getRandomValues) {
    const buf = new Uint32Array(1)
    window.crypto.getRandomValues(buf)
    return buf[0] % max
  }
  return Math.floor(Math.random() * max)
}

// Helper to generate 13-character ID with 5 letters and 8 numbers randomly mixed in between using CSPRNG
function generateMixed13Char(): string {
  const chars: string[] = []
  // 5 letters
  for (let i = 0; i < 5; i++) {
    chars.push(LETTERS[getCryptoRandomInt(LETTERS.length)])
  }
  // 8 digits
  for (let i = 0; i < 8; i++) {
    chars.push(DIGITS[getCryptoRandomInt(DIGITS.length)])
  }
  // Fisher-Yates shuffle so letters and numbers are randomly placed in between
  for (let i = chars.length - 1; i > 0; i--) {
    const j = getCryptoRandomInt(i + 1)
    const temp = chars[i]
    chars[i] = chars[j]
    chars[j] = temp
  }
  return chars.join('')
}

// Generate guaranteed unique 13-character coupon ID
export function generateUniqueCouponId(existingIds: Set<string>): string {
  while (true) {
    const id = generateMixed13Char()
    if (!existingIds.has(id)) {
      existingIds.add(id)
      return id
    }
  }
}

export const PREFIX_SERIES = [
  ['A', 'B', 'C', 'D'],
  ['E', 'F', 'G', 'H'],
  ['I', 'J', 'K', 'L'],
  ['M', 'N', 'O', 'P'],
  ['Q', 'R', 'S', 'T'],
  ['U', 'V', 'W', 'X'],
] as const
export const SERIES_ROW_LIMIT = 100000 // 100,000 per prefix × 4 = 400,000 (4 Lakh) coupons per series
export const PREFIXES = ['A', 'B', 'C', 'D'] as const
export type CouponPrefix = string

export function getSeriesForGlobalRow(globalRow: number): {
  prefixes: readonly [string, string, string, string]
  rowInSeries: number
} {
  const safeRow = Math.max(1, globalRow)
  const seriesIndex = Math.min(Math.floor((safeRow - 1) / SERIES_ROW_LIMIT), PREFIX_SERIES.length - 1)
  const rowInSeries = ((safeRow - 1) % SERIES_ROW_LIMIT) + 1
  return { prefixes: PREFIX_SERIES[seriesIndex], rowInSeries }
}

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
    const numMatches = text.match(/\d+/g) || []
    for (const m of numMatches) {
      const val = parseInt(m, 10)
      if (val > max) max = val
    }
  }
  return max
}

// Calculate the highest global serial row across all batches and coupons
export function getMaxSerialNumber(
  batches: Array<{ startId?: string; endId?: string }>,
  coupons?: Array<{ serialNo?: string }>
): number {
  let max = 0
  if (Array.isArray(batches)) {
    for (const b of batches) {
      const val = parseMaxGlobalSerial(`${b.startId || ''} ${b.endId || ''}`)
      if (val > max) max = val
    }
  }
  if (Array.isArray(coupons)) {
    for (const c of coupons) {
      if (c && c.serialNo) {
        const val = parseMaxGlobalSerial(c.serialNo)
        if (val > max) max = val
      }
    }
  }
  return max
}

// Generate a batch of unique coupons across 4-prefix series (A-D for first 4 Lakh, E-H after 4 Lakh, etc.)
export function createCouponBatch(
  count: number,
  existingIds: Set<string> = new Set(),
  batchName?: string,
  batchIdOverride?: string,
  startSerial: number = 1
): { coupons: Coupon[]; batch: CouponBatch } {
  const batchId = batchIdOverride || `BATCH-${Date.now()}`
  const now = new Date().toISOString()
  const total = Math.max(1, count)

  // Distribute equally across 4 prefix slots (0, 1, 2, 3)
  const basePerPrefix = Math.floor(total / 4)
  const remainder = total % 4
  const slotCounts = [
    basePerPrefix + (remainder >= 1 ? 1 : 0),
    basePerPrefix + (remainder >= 2 ? 1 : 0),
    basePerPrefix + (remainder >= 3 ? 1 : 0),
    basePerPrefix,
  ]

  const maxRows = Math.max(...slotCounts)
  const coupons: Coupon[] = []
  const startNum = Math.max(1, startSerial || 1)

  // Generate sequentially across 4 prefixes per row; switch ABCD -> EFGH after 4 Lakh (100,000 rows)
  for (let offset = 0; offset < maxRows; offset++) {
    const globalRow = startNum + offset
    const { prefixes, rowInSeries } = getSeriesForGlobalRow(globalRow)
    for (let slot = 0; slot < 4; slot++) {
      if (offset < slotCounts[slot]) {
        const prefix = prefixes[slot]
        const serialNo = `${prefix}${String(rowInSeries).padStart(5, '0')}`
        const regCode = generateUniqueCouponId(existingIds)

        coupons.push({
          id: regCode,       // Unique 13-character security registration code (e.g. SAR6LFPG6LO3I)
          serialNo,          // Formatted serial number (e.g. A00001..D100000, then E00001..H100000)
          prefix,            // 'A'..'D', then 'E'..'H', etc.
          batchId,
          batchName: batchName || `Coupons Batch (${total} pcs)`,
          status: 'Unused',
          createdAt: now,
        })
      }
    }
  }

  const firstSerial = coupons[0]?.serialNo || coupons[0]?.id || ''
  const lastSerial = coupons[coupons.length - 1]?.serialNo || coupons[coupons.length - 1]?.id || ''
  const startId = coupons.length > 1 ? `${firstSerial} - ${lastSerial}` : firstSerial
  const endId = lastSerial

  const resolvedBatchName = batchName || `Coupons Batch (${coupons.length} pcs)`
  const batch: CouponBatch = {
    id: batchId,
    name: resolvedBatchName,
    batchName: resolvedBatchName,
    count: coupons.length,
    startId,
    endId,
    createdAt: now,
    usedCount: 0,
    unusedCount: coupons.length,
  }

  return { coupons, batch }
}
