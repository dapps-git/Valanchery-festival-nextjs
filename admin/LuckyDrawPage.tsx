import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Confetti } from '@/components/Confetti'
import { Toast } from '@/components/Toast'
import { useApp } from '@/context/AppContext'
import { api } from '@/lib/api'
import { compressImageToWebP } from '@/lib/imageHelper'
import type { Participant, Prize, CompetitionType } from '@/types'
import {
  Sparkles,
  Trophy,
  RotateCcw,
  RotateCw,
  Gift,
  Plus,
  ChevronDown,
  Check,
  CheckCircle2,
  X,
  Upload,
  Loader2,
  Ticket,
  Users,
  ShieldCheck,
  AlertCircle,
  ArrowRight,
  Award,
  Crown,
  User,
} from 'lucide-react'

type Phase = 'ready' | 'spinning' | 'verifying' | 'reveal' | 'done'

export function LuckyDrawPage() {
  const { data, getPrize, confirmWinner, addPrize, refreshData } = useApp()
  const location = useLocation()
  const navigate = useNavigate()

  // 1. Competition selection: 'Mega' | 'Normal' (default to Mega or query param)
  const queryComp = new URLSearchParams(location.search).get('competition') as CompetitionType | null
  const [competitionType, setCompetitionType] = useState<CompetitionType>(
    queryComp === 'Normal' ? 'Normal' : 'Mega'
  )

  // Query gift ID if navigated from gifts page
  const queryGiftId = useMemo(() => {
    return new URLSearchParams(location.search).get('giftId')
  }, [location.search])

  const [selectedPrizeId, setSelectedPrizeId] = useState<string | null>(queryGiftId)
  const [showPrizeSelector, setShowPrizeSelector] = useState(false)
  const [showAddPrizeModal, setShowAddPrizeModal] = useState(false)

  // Dynamic participant pool loaded from DATABASE according to eligibility rules
  const [eligiblePool, setEligiblePool] = useState<Participant[]>([])
  const [isLoadingPool, setIsLoadingPool] = useState(true)
  const [poolError, setPoolError] = useState('')

  // Temporary / Preview Winner (CRITICAL: NEVER saved to DB until admin clicks CONFIRM)
  const [previewWinner, setPreviewWinner] = useState<Participant | null>(null)
  const [confirmedWinnerInfo, setConfirmedWinnerInfo] = useState<{
    winner: Participant
    prize: Prize
    competitionType: CompetitionType
  } | null>(null)

  // Cloudinary state for adding gift on the fly
  const [newGift, setNewGift] = useState({
    name: '',
    value: '',
    description: '',
    image: '',
  })
  const [isUploading, setIsUploading] = useState(false)
  const [uploadSuccess, setUploadSuccess] = useState('')
  const [uploadError, setUploadError] = useState('')

  // Draw Animation State
  const [isSpinningWheel, setIsSpinningWheel] = useState(false)

  // Set of prize IDs that have already been awarded or confirmed in winners
  const wonPrizeIds = useMemo(() => {
    return new Set(
      (data.winners || [])
        .filter((w) => w.status === 'Confirmed' || !w.status)
        .map((w) => w.prizeId)
        .filter(Boolean)
    )
  }, [data.winners])

  // Load Competition-specific gifts from database that have NOT been announced/awarded yet
  const competitionGifts = useMemo(() => {
    return (data.prizes || []).filter((p) => {
      const matchesType =
        competitionType === 'Mega'
          ? p.competitionType === 'Mega'
          : p.competitionType === 'Normal' || !p.competitionType
      if (!matchesType) return false

      // Once a prize is announced / awarded, remove it from the gift listing when taking spinning
      if (p.status === 'Awarded') return false
      if (wonPrizeIds.has(p.id)) return false

      return true
    })
  }, [data.prizes, competitionType, wonPrizeIds])

  // Determine active prize
  const activePrize: Prize = useMemo(() => {
    if (selectedPrizeId) {
      const found = competitionGifts.find((p) => p.id === selectedPrizeId)
      if (found) return found
    }
    // Prefer the first unawarded/available gift
    if (competitionGifts.length > 0) {
      return competitionGifts[0]
    }
    return {
      id: `default-${competitionType.toLowerCase()}-gift`,
      name: `${competitionType} Grand Bumper Prize`,
      value: '',
      description: `All ${competitionType} Competition Gifts have been announced & awarded!`,
      image: '',
      assignedDrawId: null,
      status: 'Available',
      competitionType,
    }
  }, [selectedPrizeId, competitionGifts, competitionType])

  // Fetch dynamic eligible participant pool from DATABASE on competition switch
  const fetchEligibleParticipants = async (comp: CompetitionType) => {
    setIsLoadingPool(true)
    setPoolError('')
    try {
      const res = await api.getEligibleParticipants(comp)
      if (res && res.ok && Array.isArray(res.participants)) {
        // Enforce couponId exclusion against local winners
        const knownWinners = data.winners || []

        const megaWonCoupons = new Set<string>()
        const megaWonPhones = new Set<string>()
        const normalWonCoupons = new Set<string>()
        const normalizePhone = (ph?: string) => (ph || '').replace(/\D/g, '').slice(-10)
        const participantPhoneMap = new Map(
          (data.participants || []).map((p) => [p.id, normalizePhone(p.phone)])
        )

        knownWinners.forEach((w) => {
          const cId = (w.couponId || (w as any).participantCouponId || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()
          const ph = normalizePhone((w as any).phone || (w as any).participantPhone || participantPhoneMap.get(w.participantId))

          if (w.competitionType === 'Mega') {
            if (cId) megaWonCoupons.add(cId)
            if (w.participantId) megaWonCoupons.add(w.participantId)
            if (ph) megaWonPhones.add(ph)
          } else {
            if (cId) normalWonCoupons.add(cId)
            if (w.participantId) normalWonCoupons.add(w.participantId)
          }
        })

        const sanitized = res.participants.filter((p) => {
          const c = (p.couponId || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()
          const ph = normalizePhone(p.phone)
          if (!c) return false

          if (comp === 'Mega') {
            // Mega: Specific coupon cannot win Mega again (same phone numbers CAN participate with other coupons!)
            if (megaWonCoupons.has(c) || (p.id && megaWonCoupons.has(p.id))) return false
          } else {
            // Normal: Coupon that won Mega or Normal cannot win Normal again,
            // AND Mega winner's phone number CANNOT participate in Normal!
            if (megaWonCoupons.has(c) || normalWonCoupons.has(c) || (p.id && normalWonCoupons.has(p.id))) return false
            if (ph && megaWonPhones.has(ph)) return false
          }
          return true
        })
        setEligiblePool(sanitized)
      } else {
        // Fallback to strict frontend matrix calculation using database data
        computeFallbackPool(comp)
      }
    } catch {
      computeFallbackPool(comp)
    } finally {
      setIsLoadingPool(false)
    }
  }

  // Exact Competition Eligibility Matrix:
  // - Never won: Mega ✅, Normal ✅
  // - Won Normal: Mega ✅ (Normal winners can enter Mega with other coupons or same phone), Normal ❌ (That coupon cannot win Normal twice)
  // - Won Mega: Mega ❌ (That coupon cannot win Mega twice), Normal ❌ (Mega winner's coupon AND phone number cannot enter Normal)
  const computeFallbackPool = (comp: CompetitionType) => {
    const winners = data.winners || []
    const prizes = data.prizes || []
    const draws = data.draws || []
    const allParticipants: Participant[] = data.participants || []

    const prizeMap = new Map(prizes.map((p) => [p.id, p]))
    const drawMap = new Map(draws.map((d) => [d.id, d]))
    const normalizePhone = (ph?: string) => (ph || '').replace(/\D/g, '').slice(-10)
    const participantPhoneMap = new Map(
      allParticipants.map((p) => [p.id, normalizePhone(p.phone)])
    )

    const megaWinnerCoupons = new Set<string>()
    const megaWinnerPhones = new Set<string>()
    const normalWinnerCoupons = new Set<string>()

    winners.forEach((w) => {
      const prize = prizeMap.get(w.prizeId)
      const draw = drawMap.get(w.drawId)
      const compType: CompetitionType =
        w.competitionType ||
        (draw as any)?.competitionType ||
        prize?.competitionType ||
        'Normal'

      const cId = (w.couponId || (w as any).participantCouponId || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()
      const ph = normalizePhone((w as any).phone || (w as any).participantPhone || participantPhoneMap.get(w.participantId))

      if (compType === 'Mega') {
        if (w.participantId) megaWinnerCoupons.add(w.participantId)
        if (cId) megaWinnerCoupons.add(cId)
        if (ph) megaWinnerPhones.add(ph)
      } else {
        if (w.participantId) normalWinnerCoupons.add(w.participantId)
        if (cId) normalWinnerCoupons.add(cId)
      }
    })

    const participants = allParticipants.filter(
      (p: Participant) => p.status === 'Active' && p.eligibility !== 'Ineligible'
    )

    let filtered: Participant[] = []
    if (comp === 'Mega') {
      filtered = participants.filter((p) => {
        const c = (p.couponId || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()
        if (megaWinnerCoupons.has(p.id) || (c && megaWinnerCoupons.has(c))) return false
        return true
      })
    } else {
      filtered = participants.filter((p) => {
        const c = (p.couponId || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()
        const ph = normalizePhone(p.phone)
        if (megaWinnerCoupons.has(p.id) || (c && megaWinnerCoupons.has(c))) return false
        if (normalWinnerCoupons.has(p.id) || (c && normalWinnerCoupons.has(c))) return false
        if (ph && megaWinnerPhones.has(ph)) return false
        return true
      })
    }

    setEligiblePool(filtered)
  }

  // Re-fetch pool whenever competitionType changes or app data refreshes
  useEffect(() => {
    fetchEligibleParticipants(competitionType)
    setSelectedPrizeId(null)
    resetSpin()
  }, [competitionType, (data.participants || []).length])

  // Wheel animation states
  const [phase, setPhase] = useState<Phase>('ready')
  const [display, setDisplay] = useState<Participant | null>(null)
  const [progress, setProgress] = useState(0)
  const [showConfirmModal, setShowConfirmModal] = useState(false)
  const [isConfirming, setIsConfirming] = useState(false)
  const [toast, setToast] = useState('')
  const [confirmError, setConfirmError] = useState('')
  const [flash, setFlash] = useState(false)
  const timers = useRef<number[]>([])

  useEffect(() => {
    return () => {
      timers.current.forEach((id) => window.clearTimeout(id))
    }
  }, [])

  useEffect(() => {
    if (phase === 'ready' && eligiblePool.length > 0 && !display) {
      setDisplay(eligiblePool[0])
    }
  }, [eligiblePool, phase, display])

  const pickRandomEligible = () => {
    if (eligiblePool.length === 0) return null
    if (typeof window !== 'undefined' && window.crypto && window.crypto.getRandomValues) {
      const buffer = new Uint32Array(1)
      window.crypto.getRandomValues(buffer)
      const index = buffer[0] % eligiblePool.length
      return eligiblePool[index]
    }
    return eligiblePool[Math.floor(Math.random() * eligiblePool.length)]
  }

  // START DRAW (Preview result only - NOT SAVED TO DATABASE)
  // Mega Competition takes 15 seconds; Normal Competition takes 4.2 seconds
  const startDraw = () => {
    if (!eligiblePool.length || phase === 'spinning' || phase === 'verifying' || isSpinningWheel) return
    if (competitionGifts.length === 0) {
      setToast(`All ${competitionType} gifts have already been announced and awarded!`)
      return
    }
    const chosen = pickRandomEligible()
    if (!chosen) return

    timers.current.forEach((id) => window.clearTimeout(id))
    timers.current = []

    const drawDurationMs = competitionType === 'Mega' ? 15000 : 4200
    const startedAt = Date.now()

    // Shuffle a copy of eligiblePool so names cycle across ALL participants (not just the first few)
    const shuffledPool = [...eligiblePool]
    for (let i = shuffledPool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      const tmp = shuffledPool[i]
      shuffledPool[i] = shuffledPool[j]
      shuffledPool[j] = tmp
    }

    setPreviewWinner(chosen)
    setDisplay(shuffledPool[0] || chosen)
    setPhase('spinning')
    setIsSpinningWheel(true)
    setProgress(0)
    setShowConfirmModal(false)
    setConfirmError('')

    let tickIndex = 0
    const stepCycle = () => {
      const elapsed = Date.now() - startedAt
      const ratio = Math.min(1, elapsed / drawDurationMs)
      setProgress(Math.round(ratio * 100))

      if (elapsed >= drawDurationMs) {
        setDisplay(chosen)
        setProgress(100)
        setIsSpinningWheel(false)
        setPhase('verifying')
        timers.current.push(
          window.setTimeout(() => {
            setFlash(true)
            setPhase('reveal')
            timers.current.push(
              window.setTimeout(() => {
                setFlash(false)
                setPhase('done')
                setShowConfirmModal(true)
              }, 700)
            )
          }, 600)
        )
        return
      }

      tickIndex = (tickIndex + 1) % shuffledPool.length
      setDisplay(shuffledPool[tickIndex])

      // Smoothly slow down cycling near the end
      const nextDelay = Math.round(65 + Math.pow(ratio, 2.2) * 320)
      timers.current.push(window.setTimeout(stepCycle, nextDelay))
    }

    timers.current.push(window.setTimeout(stepCycle, 65))
  }

  // CANCEL / RESTART DRAW: Clears temporary result without writing anything to DB
  const resetSpin = () => {
    timers.current.forEach((id) => window.clearTimeout(id))
    setShowConfirmModal(false)
    setPhase('ready')
    setIsSpinningWheel(false)
    setPreviewWinner(null)
    setDisplay(null)
    setProgress(0)
    setConfirmError('')
  }

  // CONFIRM WINNER: ONLY now does the system validate on backend and persist to DB
  const handleConfirmWinner = async () => {
    if (!previewWinner || !activePrize) return
    setIsConfirming(true)
    setConfirmError('')

    try {
      const matchingDraw = (data.draws || []).find(
        (d) => (d.prizeId === activePrize.id || d.status === 'Upcoming') && d.competitionType === competitionType
      )
      const drawIdToUse = matchingDraw ? matchingDraw.id : `draw-${Date.now()}`

      const res = await confirmWinner(
        previewWinner.id,
        drawIdToUse,
        activePrize.id,
        competitionType
      )

      if (res.ok) {
        setShowConfirmModal(false)
        setToast(`Winner "${previewWinner.name}" permanently confirmed & saved! Prize "${activePrize.name}" is announced and removed from spinning stage.`)
        setSelectedPrizeId(null)
        resetSpin()
        // Refresh pool immediately from database to remove winner
        fetchEligibleParticipants(competitionType)
        await refreshData().catch(() => { })
      } else {
        setConfirmError(res.error || 'Backend validation rejected this winner.')
      }
    } catch (err: any) {
      setConfirmError(err.message || 'Error saving winner to database.')
    } finally {
      setIsConfirming(false)
    }
  }

  // Cloudinary image upload for new gift with in-browser WebP compression
  const handleGiftImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    setIsUploading(true)
    setUploadSuccess('')

    let webpDataUrl = ''
    try {
      const { blob, dataUrl } = await compressImageToWebP(file, 1200, 0.82)
      webpDataUrl = dataUrl

      const formData = new FormData()
      formData.append('file', blob, `${file.name.replace(/\.[^/.]+$/, '')}.webp`)

      const token = typeof localStorage !== 'undefined' ? localStorage.getItem('admin_jwt_token') : ''
      const headers: Record<string, string> = {}
      if (token) headers['Authorization'] = `Bearer ${token}`

      const res = await fetch('/api/upload', {
        method: 'POST',
        headers,
        body: formData,
      })
      const json = await res.json()
      if (json.ok && json.url) {
        setNewGift((prev) => ({ ...prev, image: json.url }))
        setUploadSuccess('Compressed & uploaded to Cloudinary WebP!')
        setTimeout(() => setUploadSuccess(''), 3000)
      } else {
        throw new Error(json.error || 'Upload error')
      }
    } catch (err: any) {
      setUploadError(err.message || 'Image upload failed. Please verify Cloudinary configuration.')
    } finally {
      setIsUploading(false)
    }
  }

  const handleSaveNewGift = (e: React.FormEvent) => {
    e.preventDefault()
    if (!newGift.name.trim()) return

    const newId = addPrize({
      name: newGift.name.trim(),
      value: newGift.value.trim() || '₹0',
      description: newGift.description.trim() || `${competitionType} Competition Prize`,
      image: newGift.image || '',
      assignedDrawId: null,
      status: 'Available',
      competitionType,
    })

    setSelectedPrizeId(newId)
    setShowAddPrizeModal(false)
    setToast(`${competitionType} Gift "${newGift.name}" added to Live Stage!`)
    setNewGift({
      name: '',
      value: '',
      description: '',
      image: '',
    })
  }

  return (
    <div
      className="relative w-full max-w-5xl mx-auto p-5 sm:p-8 font-sans font-normal text-[#292524] space-y-8 sm:space-y-10 rounded-[24px] overflow-hidden"
      style={{
        background: 'radial-gradient(circle at 50% 42%, #FFFDF9 0%, #FBF3E6 58%, #F5E8D3 100%)',
      }}
    >
      {/* Subtle Golden Ambient Wave */}
      <svg
        viewBox="0 0 1200 220"
        preserveAspectRatio="none"
        className="pointer-events-none absolute bottom-0 left-0 w-full h-36 sm:h-44 opacity-55"
      >
        <path
          d="M0,140 C280,210 520,70 840,140 C1020,180 1120,120 1200,100 L1200,220 L0,220 Z"
          fill="url(#stageWaveGrad)"
        />
        <path
          d="M0,140 C280,210 520,70 840,140 C1020,180 1120,120 1200,100"
          fill="none"
          stroke="#E5C78E"
          strokeWidth="2"
        />
        <defs>
          <linearGradient id="stageWaveGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#F4E4C8" stopOpacity="0.4" />
            <stop offset="50%" stopColor="#FFF8EC" stopOpacity="0.7" />
            <stop offset="100%" stopColor="#F0DCBA" stopOpacity="0.4" />
          </linearGradient>
        </defs>
      </svg>

      <Confetti active={phase === 'reveal' || phase === 'done'} />
      {flash && <div className="pointer-events-none absolute inset-0 z-20 bg-white animate-[flash_0.6s_ease]" />}
      {toast && <Toast message={toast} onDone={() => setToast('')} />}

      {/* ─────────────────────────────────────────────────────────────
          1. TOP CONTROLS BAR
      ─────────────────────────────────────────────────────────────── */}
      <div className="relative z-10 w-full flex flex-wrap items-center justify-between gap-3">
        {/* Left: Competition Switchers */}
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => {
              if (phase === 'spinning' || phase === 'verifying') return
              setCompetitionType('Mega')
            }}
            className={`py-2.5 px-5 text-xs font-bold tracking-wider uppercase transition flex items-center gap-2 cursor-pointer rounded-[8px] shadow-[0_4px_14px_rgba(140,90,30,0.12)] ${competitionType === 'Mega'
                ? 'bg-gradient-to-b from-[#B96E21] to-[#8C490A] text-white'
                : 'bg-white border border-[#E8DEC8] text-[#2C1A0E] hover:bg-[#FFFBF4]'
              }`}
          >
            <Trophy size={14} className={competitionType === 'Mega' ? 'text-amber-200' : 'text-[#9A7B4F]'} />
            <span>MEGA COMPETITION</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (phase === 'spinning' || phase === 'verifying') return
              setCompetitionType('Normal')
            }}
            className={`py-2.5 px-5 text-xs font-bold tracking-wider uppercase transition flex items-center gap-2 cursor-pointer rounded-[8px] shadow-[0_4px_14px_rgba(140,90,30,0.12)] ${competitionType === 'Normal'
                ? 'bg-gradient-to-b from-[#B96E21] to-[#8C490A] text-white'
                : 'bg-white border border-[#E8DEC8] text-[#2C1A0E] hover:bg-[#FFFBF4]'
              }`}
          >
            <Gift size={14} className={competitionType === 'Normal' ? 'text-amber-200' : 'text-[#9A7B4F]'} />
            <span>NORMAL COMPETITION</span>
          </button>
        </div>

        {/* Right: Gift Dropdown + New + Eligible Count */}
        <div className="flex items-center gap-2.5">
          <button
            onClick={() => setShowPrizeSelector(true)}
            className="inline-flex items-center gap-2 border border-[#E8DEC8] bg-white hover:bg-[#FFFBF4] py-2.5 px-4 text-xs font-bold text-[#2C1A0E] rounded-[8px] shadow-[0_4px_14px_rgba(140,90,30,0.1)] transition cursor-pointer"
          >
            <Gift size={14} className="text-[#a25912]" />
            <span className="max-w-[140px] truncate">
              {competitionGifts.length > 0 ? activePrize.name : `All ${competitionType} Gifts Awarded`}
            </span>
            <ChevronDown size={13} className="text-stone-400 shrink-0" />
          </button>

          <button
            onClick={() => setShowAddPrizeModal(true)}
            className="inline-flex items-center gap-1 border border-[#E8DEC8] bg-white hover:bg-[#FFFBF4] py-2.5 px-4 text-xs font-bold text-[#2C1A0E] rounded-[8px] shadow-[0_4px_14px_rgba(140,90,30,0.1)] transition cursor-pointer"
            title={`Add a new ${competitionType} gift with photo`}
          >
            <Plus size={14} />
            <span>New</span>
          </button>

          <div className="flex items-center gap-2 text-xs text-[#2C1A0E] px-4 py-2.5 rounded-[8px] bg-white border border-[#E8DEC8] font-bold shadow-[0_4px_14px_rgba(140,90,30,0.1)]">
            <Users size={14} className="text-[#9A7B4F]" />
            {isLoadingPool ? (
              <span className="flex items-center gap-1 text-[11px] text-stone-400 font-normal">
                <Loader2 size={12} className="animate-spin" /> Loading...
              </span>
            ) : (
              <span>
                <strong className="text-[#2C1A0E] font-bold">{eligiblePool.length}</strong> eligible
              </span>
            )}
          </div>
        </div>
      </div>

      {/* ─────────────────────────────────────────────────────────────
          2. LUXURY SQUARE DRAW BOX (Participant Name Only — No Coupon ID)
      ─────────────────────────────────────────────────────────────── */}
      <div className="relative z-10 flex flex-col items-center justify-center my-4 sm:my-6 w-full">
        <div
          className={`relative w-full max-w-[440px] sm:max-w-[480px] min-h-[370px] sm:min-h-[410px] rounded-[24px] border-2 flex flex-col items-center justify-between px-6 py-7 sm:px-9 sm:py-8 text-center transition-all duration-300 overflow-hidden ${
            phase === 'reveal' || phase === 'done'
              ? 'border-[#C99B49] ring-4 ring-[#F5E4BE]'
              : 'border-[#E0C38E]'
          }`}
          style={{
            background: 'radial-gradient(circle at 50% 34%, #FFFFFF 0%, #FFFDF8 58%, #FAF0DF 100%)',
            boxShadow:
              '0 22px 55px -12px rgba(176, 128, 58, 0.34), 0 0 0 6px rgba(255, 253, 248, 0.92), 0 0 0 8px rgba(223, 193, 138, 0.5)',
          }}
        >
          {/* Decorative Gold Confetti Accents */}
          <svg viewBox="0 0 400 180" className="pointer-events-none absolute top-3 left-0 w-full h-36 opacity-80">
            <rect x="64" y="34" width="10" height="5" rx="1" transform="rotate(-28 64 34)" fill="#D9A84E" />
            <rect x="332" y="42" width="12" height="6" rx="1" transform="rotate(32 332 42)" fill="#D9A84E" />
            <rect x="36" y="95" width="8" height="4" rx="1" transform="rotate(20 36 95)" fill="#E6C378" />
            <rect x="355" y="102" width="10" height="5" rx="1" transform="rotate(-35 355 102)" fill="#D9A84E" />
            <circle cx="96" cy="22" r="2.5" fill="#E6C378" />
            <circle cx="308" cy="24" r="2" fill="#D9A84E" />
            <circle cx="52" cy="130" r="2" fill="#D9A84E" />
            <circle cx="344" cy="140" r="2.5" fill="#E6C378" />
          </svg>

          {/* Top: Gift / Trophy Showcase with Soft Pedestal Glow */}
          <div className="relative z-10 flex flex-col items-center justify-center pt-1 pb-2">
            {activePrize.image && activePrize.image !== '/kvves-logo-round.png' ? (
              <img
                src={activePrize.image}
                alt={activePrize.name}
                className="max-w-[180px] max-h-[125px] sm:max-w-[220px] sm:max-h-[145px] w-auto h-auto object-contain drop-shadow-[0_12px_16px_rgba(61,35,20,0.18)]"
              />
            ) : (
              <div className="w-24 h-24 sm:w-28 sm:h-28 rounded-[16px] bg-[#FAF1E3] border border-[#EAD7B7] flex items-center justify-center text-[#9E6F28] shadow-inner">
                {competitionType === 'Mega' ? <Trophy size={46} /> : <Gift size={46} />}
              </div>
            )}
          </div>

          {/* Middle: Gold Ribbon Banner */}
          <div className="relative z-10 my-2 flex items-center justify-center w-full">
            <div className="relative inline-flex items-center justify-center">
              <div
                className="px-8 sm:px-10 py-1.5 text-[11px] sm:text-xs font-bold uppercase tracking-[0.22em] text-white shadow-sm"
                style={{
                  background: 'linear-gradient(90deg, #C7923E 0%, #DFB365 50%, #C7923E 100%)',
                  clipPath: 'polygon(0 0, 100% 0, 95% 50%, 100% 100%, 0 100%, 5% 50%)',
                }}
              >
                {phase === 'spinning'
                  ? 'SELECTING WINNER...'
                  : phase === 'verifying'
                    ? 'FINALIZING...'
                    : phase === 'reveal' || phase === 'done'
                      ? `${competitionType.toUpperCase()} WINNER`
                      : `${competitionType.toUpperCase()} LUCKY DRAW`}
              </div>
            </div>
          </div>

          {/* Center: Participant Name Flanked by Golden Laurel Wreaths (No Coupon ID) */}
          <div className="relative z-10 w-full flex items-center justify-center gap-3 sm:gap-4 py-2 px-1">
            {/* Left Laurel */}
            <svg viewBox="0 0 36 72" className="w-7 h-14 sm:w-8 sm:h-16 shrink-0 text-[#D4A44C]" fill="currentColor">
              <path d="M26 64 C14 54, 10 34, 20 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              <ellipse cx="14" cy="18" rx="4.5" ry="2.4" transform="rotate(-35 14 18)" />
              <ellipse cx="11" cy="28" rx="4.8" ry="2.5" transform="rotate(-25 11 28)" />
              <ellipse cx="11" cy="39" rx="4.8" ry="2.5" transform="rotate(-10 11 39)" />
              <ellipse cx="14" cy="50" rx="4.5" ry="2.4" transform="rotate(15 14 50)" />
              <ellipse cx="22" cy="14" rx="4" ry="2.2" transform="rotate(25 22 14)" />
              <ellipse cx="19" cy="24" rx="4.2" ry="2.2" transform="rotate(30 19 24)" />
              <ellipse cx="19" cy="35" rx="4.2" ry="2.2" transform="rotate(35 19 35)" />
              <ellipse cx="22" cy="46" rx="4" ry="2.2" transform="rotate(45 22 46)" />
            </svg>

            <p className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#3D2314] truncate max-w-[260px] sm:max-w-[310px]">
              {phase === 'ready'
                ? 'Ready to Draw'
                : display?.name || previewWinner?.name || 'Drawing...'}
            </p>

            {/* Right Laurel */}
            <svg viewBox="0 0 36 72" className="w-7 h-14 sm:w-8 sm:h-16 shrink-0 text-[#D4A44C] -scale-x-100" fill="currentColor">
              <path d="M26 64 C14 54, 10 34, 20 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              <ellipse cx="14" cy="18" rx="4.5" ry="2.4" transform="rotate(-35 14 18)" />
              <ellipse cx="11" cy="28" rx="4.8" ry="2.5" transform="rotate(-25 11 28)" />
              <ellipse cx="11" cy="39" rx="4.8" ry="2.5" transform="rotate(-10 11 39)" />
              <ellipse cx="14" cy="50" rx="4.5" ry="2.4" transform="rotate(15 14 50)" />
              <ellipse cx="22" cy="14" rx="4" ry="2.2" transform="rotate(25 22 14)" />
              <ellipse cx="19" cy="24" rx="4.2" ry="2.2" transform="rotate(30 19 24)" />
              <ellipse cx="19" cy="35" rx="4.2" ry="2.2" transform="rotate(35 19 35)" />
              <ellipse cx="22" cy="46" rx="4" ry="2.2" transform="rotate(45 22 46)" />
            </svg>
          </div>

          {/* Bottom: Eligible Count or Spin Progress */}
          <div className="relative z-10 w-full pt-1">
            {isSpinningWheel || phase === 'verifying' ? (
              <div className="w-full max-w-[260px] mx-auto space-y-1.5">
                <div className="w-full h-2 bg-[#EFE2CE] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-[#C7923E] to-[#9B5512] transition-all duration-150 rounded-full"
                    style={{ width: `${progress}%` }}
                  />
                </div>
                <p className="text-[11px] text-[#7D6646] font-semibold">
                  {progress}%
                </p>
              </div>
            ) : (
              <p className="text-xs text-[#7D6E5D] font-medium">
                {eligiblePool.length > 0
                  ? `${eligiblePool.length.toLocaleString()} eligible participants`
                  : isLoadingPool
                    ? 'Loading participants...'
                    : 'No eligible participants'}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* ─────────────────────────────────────────────────────────────
          3. BOTTOM CTA BUTTON
      ─────────────────────────────────────────────────────────────── */}
      <div className="relative z-10 flex flex-col items-center justify-center w-full pb-2">
        {phase === 'reveal' || phase === 'done' ? (
          <div className="flex items-center gap-3 w-full max-w-md">
            <button
              onClick={() => setShowConfirmModal(true)}
              className="flex-1 bg-gradient-to-b from-[#BC6F22] to-[#8C4809] hover:from-[#C7792A] hover:to-[#9A510D] text-white py-3.5 px-8 text-sm font-bold uppercase tracking-wider rounded-[10px] transition cursor-pointer flex items-center justify-center gap-2 shadow-[0_10px_24px_-6px_rgba(140,72,9,0.45)]"
            >
              <Check size={18} className="text-white" />
              <span>CONFIRM WINNER →</span>
            </button>
            <button
              onClick={resetSpin}
              className="border border-[#E8DEC8] bg-white hover:bg-[#FFFBF4] text-[#2C1A0E] px-6 py-3.5 rounded-[10px] text-xs font-semibold cursor-pointer transition flex items-center gap-1.5 shadow-[0_4px_14px_rgba(140,90,30,0.1)]"
              title="Cancel & Restart Draw"
            >
              <RotateCcw size={15} />
              <span>Redraw</span>
            </button>
          </div>
        ) : (
          <button
            onClick={startDraw}
            disabled={eligiblePool.length === 0 || isLoadingPool || competitionGifts.length === 0 || isSpinningWheel}
            className="bg-gradient-to-b from-[#BC6F22] to-[#8C4809] hover:from-[#C7792A] hover:to-[#9A510D] text-white py-3.5 px-10 rounded-[10px] shadow-[0_10px_24px_-6px_rgba(140,72,9,0.45)] transition duration-200 cursor-pointer flex items-center justify-center gap-3 font-bold text-sm tracking-wide active:scale-[0.99] disabled:opacity-40 disabled:cursor-not-allowed mx-auto w-full max-w-xs"
          >
            <RotateCw size={17} className={isSpinningWheel ? 'animate-spin' : ''} />
            <span>
              {competitionGifts.length === 0
                ? `All ${competitionType} Gifts Awarded`
                : isSpinningWheel
                  ? `Drawing ${competitionType} Winner...`
                  : `Start ${competitionType} Spin →`}
            </span>
          </button>
        )}
      </div>

      {/* ─────────────────────────────────────────────────────────────
          CONFIRM WINNER MODAL (LUXURY FLORAL CARD DESIGN)
          IMPORTANT: Winner is ONLY saved to database when CONFIRM is clicked
      ─────────────────────────────────────────────────────────────── */}
      {showConfirmModal && previewWinner && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 overflow-y-auto animate-fade-in">
          <div className="relative w-full max-w-lg my-auto rounded-[28px] overflow-hidden shadow-2xl p-7 sm:p-9 border border-[#e8dfc8] bg-[#fdfbf7] text-center">
            {/* Floral frame background asset */}
            <div
              className="absolute inset-0 bg-cover bg-center pointer-events-none opacity-85"
              style={{ backgroundImage: "url('/floral_winner_frame.jpg')" }}
            />
            {/* Subtle ivory overlay to ensure crystal clear readability */}
            <div className="absolute inset-0 bg-[#fdfbf7]/80 pointer-events-none" />

            {/* Close button */}
            <button
              onClick={resetSpin}
              disabled={isConfirming}
              className="absolute top-5 right-5 z-20 text-stone-400 hover:text-stone-700 p-1.5 rounded-full hover:bg-black/5 transition cursor-pointer"
            >
              <X size={20} />
            </button>

            {/* Modal Body */}
            <div className="relative z-10 space-y-3 pt-2">
              {/* Golden Trophy Icon in Laurel Wreath */}
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-amber-50/90 border border-amber-300/70 text-amber-700 shadow-md">
                <Trophy size={32} className="text-[#c28d28] drop-shadow-xs" />
              </div>

              {/* Provisional Badge */}
              <div className="pt-1">
                <div className="inline-block border border-[#c4a05a]/80 bg-[#faf6ed] text-[#8c6b2d] font-bold text-[10px] sm:text-[11px] tracking-[0.16em] uppercase px-4 py-1 rounded-full shadow-2xs">
                  PROVISIONAL {competitionType.toUpperCase()} WINNER
                </div>
                <p className="text-[11px] text-stone-500 font-normal mt-1.5">
                  Spin result is not saved until you click Confirm Winner below.
                </p>
              </div>

              {/* Big Winner Name in Serif */}
              <h2 className="font-serif text-3xl sm:text-4xl font-bold text-[#143622] tracking-tight pt-1">
                {previewWinner.name}
              </h2>

              {/* Decorative Floral Accent / Leaf Divider */}
              <div className="flex items-center justify-center gap-2 text-[#4a6b52] opacity-75 my-1">
                <span className="h-px w-10 bg-[#4a6b52]/30" />
                <span className="text-xs">🌿</span>
                <span className="h-px w-10 bg-[#4a6b52]/30" />
              </div>

              {/* Winner Phone */}
              <p className="font-mono text-sm text-stone-700 font-medium">
                {previewWinner.phone}
              </p>

              {/* Coupon Pill */}
              {previewWinner.couponId && (
                <div className="inline-flex items-center gap-1.5 border border-[#b2cfb8] bg-[#f0f7f2] px-4 py-1.5 rounded-full font-mono text-xs font-bold text-[#1c4028] shadow-2xs">
                  <Ticket size={14} className="text-[#3b734c]" />
                  <span>Coupon: {previewWinner.couponId}</span>
                </div>
              )}

              {/* Inset Gift Card */}
              <div className="mt-4 border border-[#d2e3d5] bg-[#f2f8f3] p-3 rounded-2xl flex items-center gap-3.5 text-left shadow-2xs">
                {activePrize.image ? (
                  <img
                    src={activePrize.image}
                    alt={activePrize.name}
                    className="w-14 h-14 sm:w-16 sm:h-16 rounded-xl object-cover border border-[#d2e3d5] shrink-0 shadow-2xs"
                  />
                ) : (
                  <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-xl bg-amber-100 border border-amber-300 text-amber-700 flex items-center justify-center shrink-0">
                    <Trophy size={24} />
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-1">
                    <p className="text-[10px] font-semibold text-stone-500 uppercase tracking-wider">
                      {competitionType} GIFT
                    </p>
                  </div>
                  <p className="text-sm sm:text-base font-bold text-stone-900 truncate">
                    {activePrize.name}
                  </p>
                  <p className="text-[11px] text-stone-500 truncate">
                    {activePrize.description || 'Luxury Drive, Bigger Dreams'}
                  </p>
                </div>
              </div>

              {confirmError && (
                <div className="border border-red-200 bg-red-50 p-2.5 rounded-xl text-xs text-red-700 text-left flex items-start gap-1.5">
                  <AlertCircle size={14} className="shrink-0 mt-0.5" />
                  <span>{confirmError}</span>
                </div>
              )}

              {/* Action Buttons */}
              <div className="pt-2 space-y-2">
                <button
                  onClick={handleConfirmWinner}
                  disabled={isConfirming}
                  className="w-full bg-gradient-to-r from-[#1e4a31] to-[#143622] hover:from-[#173d28] hover:to-[#0f2a1a] text-white py-3.5 px-6 rounded-2xl font-bold text-xs sm:text-sm tracking-wide shadow-lg transition active:scale-[0.99] flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {isConfirming ? (
                    <>
                      <Loader2 size={16} className="animate-spin" />
                      <span>Validating & Saving to Database...</span>
                    </>
                  ) : (
                    <>
                      <Check size={18} />
                      <span>CONFIRM WINNER (SAVE TO DB) →</span>
                    </>
                  )}
                </button>

                <button
                  onClick={resetSpin}
                  disabled={isConfirming}
                  className="w-full border border-[#b2cfb8] bg-white/70 hover:bg-[#eef5ee] text-[#1e4a31] py-2.5 px-6 rounded-2xl text-xs font-semibold transition active:scale-[0.99] flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <X size={14} />
                  <span>Cancel / Respin Without Saving</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SELECT GIFT MODAL (Filtered strictly by selected competitionType) */}
      {showPrizeSelector && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4 overflow-y-auto">
          <div className="w-full max-w-md my-auto border border-[#E8E3D8] bg-white p-5 rounded-[6px] shadow-lg space-y-4">
            <div className="flex items-center justify-between border-b border-[#E8E3D8] pb-3">
              <div className="flex items-center gap-2">
                <span
                  className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-[3px] ${competitionType === 'Mega' ? 'bg-amber-100 text-amber-900' : 'bg-cyan-100 text-cyan-900'
                    }`}
                >
                  {competitionType}
                </span>
                <h3 className="text-sm font-normal text-stone-900">
                  Select {competitionType} Gift ({competitionGifts.length} Remaining)
                </h3>
              </div>
              <button
                onClick={() => setShowPrizeSelector(false)}
                className="text-stone-400 hover:text-stone-700 p-1 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <div className="max-h-72 overflow-y-auto divide-y divide-[#F2EFE9] border border-[#E8E3D8] rounded-[4px]">
              {competitionGifts.map((p) => {
                const isSelected = p.id === activePrize.id
                return (
                  <button
                    key={p.id}
                    onClick={() => {
                      setSelectedPrizeId(p.id)
                      setShowPrizeSelector(false)
                      setToast(`Active gift set to "${p.name}"!`)
                    }}
                    className={`w-full p-2.5 flex items-center gap-3 text-left transition cursor-pointer ${isSelected ? 'bg-[#FAF8F5]' : 'hover:bg-stone-50'
                      }`}
                  >
                    {p.image ? (
                      <img
                        src={p.image}
                        alt={p.name}
                        className="w-10 h-10 rounded-[3px] object-cover border border-[#E8E3D8] shrink-0"
                      />
                    ) : (
                      <div
                        className={`w-10 h-10 rounded-[3px] border flex items-center justify-center shrink-0 ${competitionType === 'Mega'
                            ? 'bg-amber-50 border-amber-200 text-amber-700'
                            : 'bg-cyan-50 border-cyan-200 text-cyan-700'
                          }`}
                      >
                        {competitionType === 'Mega' ? <Trophy size={16} /> : <Gift size={16} />}
                      </div>
                    )}
                    <div className="flex-1 truncate">
                      <div className="flex items-center gap-2">
                        <p className="text-xs font-medium text-stone-900 truncate">{p.name}</p>
                        <span className="text-[9px] px-1.5 py-0.2 rounded-[2px] font-bold uppercase bg-emerald-50 text-emerald-800 border border-emerald-200">
                          Available
                        </span>
                      </div>
                      <p className="text-[11px] text-stone-400 font-light">{p.value || 'Festival Prize'}</p>
                    </div>
                    {isSelected && <Check size={14} className="text-[#9A7B4F] shrink-0" />}
                  </button>
                )
              })}

              {competitionGifts.length === 0 && (
                <div className="p-6 text-center text-xs text-stone-500 space-y-1">
                  <p className="font-semibold text-stone-800">All {competitionType} gifts have already been announced and awarded!</p>
                  <p className="text-[11px] text-stone-400">No unawarded gifts remaining for {competitionType} Competition.</p>
                </div>
              )}
            </div>

            <div className="flex justify-between items-center pt-2">
              <button
                onClick={() => {
                  setShowPrizeSelector(false)
                  setShowAddPrizeModal(true)
                }}
                className="text-xs text-[#9A7B4F] hover:underline font-normal"
              >
                + Upload New {competitionType} Gift
              </button>
              <button
                onClick={() => setShowPrizeSelector(false)}
                className="border border-[#E8E3D8] bg-white px-3.5 py-1.5 text-xs text-stone-700 rounded-[4px] cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ADD NEW GIFT MODAL (Saves with exact competitionType) */}
      {showAddPrizeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4 overflow-y-auto">
          <div className="w-full max-w-md my-auto border border-[#E8E3D8] bg-white p-5 rounded-[6px] shadow-lg">
            <div className="flex items-center justify-between border-b border-[#E8E3D8] pb-3">
              <h3 className="text-sm font-normal text-stone-900">
                Add New {competitionType} Gift (Dynamic DB)
              </h3>
              <button
                onClick={() => setShowAddPrizeModal(false)}
                className="text-stone-400 hover:text-stone-700 p-1 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSaveNewGift} className="mt-4 space-y-3.5 text-xs font-light">
              <div>
                <label className="block text-xs font-normal text-stone-600">Gift Name *</label>
                <input
                  required
                  placeholder={
                    competitionType === 'Mega'
                      ? 'e.g. Maruti Suzuki Swift Car, Bumper Gold 10 Sovereign'
                      : 'e.g. Smart 4K TV, Refrigerator, Smartphone'
                  }
                  value={newGift.name}
                  onChange={(e) => setNewGift({ ...newGift, name: e.target.value })}
                  className="mt-1 w-full border border-[#E8E3D8] bg-white px-3 py-1.5 text-xs text-stone-900 outline-none focus:border-[#9A7B4F] rounded-[4px]"
                />
              </div>

              <div>
                <label className="block text-xs font-normal text-stone-600">Description</label>
                <input
                  placeholder="e.g. Official festival gift"
                  value={newGift.description}
                  onChange={(e) => setNewGift({ ...newGift, description: e.target.value })}
                  className="mt-1 w-full border border-[#E8E3D8] bg-white px-3 py-1.5 text-xs text-stone-900 outline-none focus:border-[#9A7B4F] rounded-[4px]"
                />
              </div>

              <div>
                <label className="block text-xs font-normal text-stone-600">Value</label>
                <input
                  placeholder="e.g. ₹50,000"
                  value={newGift.value}
                  onChange={(e) => setNewGift({ ...newGift, value: e.target.value })}
                  className="mt-1 w-full border border-[#E8E3D8] bg-white px-3 py-1.5 text-xs text-stone-900 outline-none focus:border-[#9A7B4F] rounded-[4px]"
                />
              </div>

              {/* Upload image */}
              <div>
                <label className="block text-xs font-normal text-stone-600 mb-1">Prize Photo</label>
                <div className="border border-dashed border-[#E8E3D8] bg-[#FAF8F5] p-3 text-center rounded-[6px]">
                  <input
                    type="file"
                    id="stage-prize-upload"
                    accept="image/*"
                    className="hidden"
                    onChange={handleGiftImageUpload}
                    disabled={isUploading}
                  />

                  {isUploading ? (
                    <div className="flex flex-col items-center justify-center py-2 space-y-1">
                      <Loader2 size={16} className="animate-spin text-[#9A7B4F]" />
                      <p className="text-[11px] text-stone-600">Uploading photo...</p>
                    </div>
                  ) : newGift.image ? (
                    <div className="flex items-center gap-3">
                      <img
                        src={newGift.image}
                        alt="Preview"
                        className="w-16 h-12 rounded-[3px] object-cover border border-[#E8E3D8]"
                      />
                      <div className="flex-1 text-left">
                        {uploadSuccess && (
                          <p className="text-[10px] text-emerald-700 font-normal flex items-center gap-1">
                            <CheckCircle2 size={11} /> {uploadSuccess}
                          </p>
                        )}
                        <label
                          htmlFor="stage-prize-upload"
                          className="inline-block mt-1 text-[11px] text-[#9A7B4F] hover:underline cursor-pointer"
                        >
                          Change Photo
                        </label>
                      </div>
                    </div>
                  ) : (
                    <label htmlFor="stage-prize-upload" className="cursor-pointer block py-2">
                      <Upload size={16} className="mx-auto text-stone-400" />
                      <p className="mt-1 text-[11px] text-stone-700">Click to upload photo</p>
                    </label>
                  )}
                </div>
              </div>

              <div className="pt-2 flex gap-2 border-t border-[#E8E3D8]">
                <button
                  type="button"
                  onClick={() => setShowAddPrizeModal(false)}
                  className="flex-1 border border-[#E8E3D8] py-2 text-xs text-stone-700 rounded-[4px] hover:bg-[#FAF8F5]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!newGift.name.trim() || isUploading}
                  className="flex-1 border border-[#1E1B18] bg-[#1E1B18] hover:bg-stone-800 text-white py-2 text-xs rounded-[4px] disabled:opacity-50"
                >
                  Save {competitionType} Gift
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
