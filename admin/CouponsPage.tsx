import { useState, useMemo } from 'react'
import { Link } from 'react-router-dom'
import {
  Loader2,
  FileSpreadsheet,
  ListFilter,
  Download,
  Layers,
  Trash2,
  AlertTriangle,
  X,
  Tag,
} from 'lucide-react'
import { useApp } from '@/context/AppContext'
import { api } from '@/lib/api'
import { exportCouponsToXlsx } from '@/lib/exportCsv'
import { getMaxSerialNumber, getSeriesForGlobalRow } from '@/lib/couponPdfGenerator'
import { formatShortDate } from '@/lib/format'
import { DeleteConfirmModal } from '@/components/DeleteConfirmModal'

type DeleteTarget = { id: string; name: string }

export function CouponsPage() {
  const { generateCouponBatch, deleteCouponBatch, data, coupons, refreshData } = useApp()

  const [count, setCount] = useState<number>(100)
  const [batchName, setBatchName] = useState<string>('')
  const [isGeneratingCsv, setIsGeneratingCsv] = useState(false)
  const [deletingBatchId, setDeletingBatchId] = useState<string | null>(null)
  const [downloadingBatchId, setDownloadingBatchId] = useState<string | null>(null)
  const [progressMsg, setProgressMsg] = useState<string>('')

  // Confirmation modal state
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null)

  // Calculate highest existing serial number across all batches and coupons for automatic continuation
  const maxExistingSerial = useMemo(() => {
    return getMaxSerialNumber(data.batches || [], coupons || [])
  }, [data.batches, coupons])

  const nextRecommendedSerial = maxExistingSerial + 1
  const perPrefix = Math.ceil(count / 4)

  const openDeleteModal = (id: string, name: string) => {
    setDeleteTarget({ id, name })
  }

  const closeDeleteModal = () => {
    setDeleteTarget(null)
  }

  const handleDeleteBatch = async () => {
    if (!deleteTarget) return
    const { id } = deleteTarget
    closeDeleteModal()
    setDeletingBatchId(id)
    try {
      await deleteCouponBatch(id)
      await refreshData()
    } catch (err: any) {
      alert('Failed to delete batch: ' + (err.message || err))
    } finally {
      setDeletingBatchId(null)
    }
  }

  // Generate & Stream directly to MongoDB, then Export Excel
  const handleGenerateAndDownloadCsv = async () => {
    if (count <= 0) return
    setIsGeneratingCsv(true)
    setProgressMsg('Checking existing batches in database...')

    try {
      // Always fetch latest batches & totalCoupons from DB so we never reset to A00001
      const latest = await api.getDirectoryCoupons(new URLSearchParams({ limit: '1' }))
      const latestBatches = (latest.ok && Array.isArray(latest.batches) && latest.batches.length > 0)
        ? latest.batches
        : (data.batches || [])

      let resolvedMax = getMaxSerialNumber(latestBatches, coupons || [])
      if (resolvedMax === 0) {
        const totalExisting =
          latest.totalCoupons ||
          data.totalCouponsCount ||
          latestBatches.reduce((sum, b) => sum + (b.count || 0), 0)
        if (totalExisting > 0) {
          resolvedMax = Math.floor(totalExisting / 4)
        }
      }

      const startSerialToUse = resolvedMax + 1
      const { prefixes: startPrefixes, rowInSeries: startRowInSeries } = getSeriesForGlobalRow(startSerialToUse)
      setProgressMsg(`Generating ${count.toLocaleString()} coupons (${perPrefix.toLocaleString()} each for ${startPrefixes.join(', ')} starting from #${startRowInSeries})...`)

      const finalBatchName = batchName.trim() || `Batch #${latestBatches.length + 1} (${count.toLocaleString()} pcs)`
      const { coupons: newCoupons } = await generateCouponBatch(
        count,
        finalBatchName,
        (saved, total) => {
          const pct = Math.round((saved / total) * 100)
          setProgressMsg(`Saving to database... ${saved.toLocaleString()} / ${total.toLocaleString()} (${pct}%)`)
        },
        startSerialToUse
      )

      const safeName = finalBatchName.replace(/[\\/:*?"<>|]+/g, '_').trim()
      const firstPrefix = newCoupons[0]?.prefix || startPrefixes[0]
      const lastPrefix = newCoupons[newCoupons.length - 1]?.prefix || startPrefixes[3]
      const seriesLabel = firstPrefix === lastPrefix ? firstPrefix : `${firstPrefix}-${lastPrefix}`
      const fileName = `${safeName}_(${seriesLabel}).xlsx`
      exportCouponsToXlsx(newCoupons, fileName)
      setProgressMsg('Completed. Saved to database and exported as Excel.')
      setBatchName('')
      setTimeout(() => setProgressMsg(''), 4000)
    } catch (err: any) {
      console.error('Excel generation error:', err)
      alert(`Error generating batch: ${err.message || 'Please check MongoDB connection'}`)
      setProgressMsg('')
    } finally {
      setIsGeneratingCsv(false)
    }
  }

  const handleDownloadBatch = async (batchId: string, batchName: string, batchCount: number) => {
    setDownloadingBatchId(batchId)
    try {
      let batchCoupons: any[] = []
      const d = await api.getBatchCoupons(batchId, Math.min(batchCount || 10000, 50000))
      if (d.ok && Array.isArray(d.coupons) && d.coupons.length > 0) {
        batchCoupons = d.coupons
      } else {
        batchCoupons = (coupons || []).filter((c) => c.batchId === batchId)
      }

      if (batchCoupons.length === 0) {
        alert('No coupons found for this batch in the database.')
        return
      }

      exportCouponsToXlsx(batchCoupons, `${batchName.replace(/\s+/g, '_')}.xlsx`)
    } catch (err: any) {
      alert('Failed to download batch: ' + (err.message || err))
    } finally {
      setDownloadingBatchId(null)
    }
  }

  const batches = data.batches || []

  return (
    <div className="mx-auto max-w-3xl space-y-6 font-sans font-light text-[#292524]">
      {/* Title & Navigation */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-[#E8E3D8] pb-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-normal tracking-tight text-stone-900">
            Generate Coupons
          </h1>
          <p className="mt-0.5 text-xs text-stone-500 font-light">
            Generate continuous serial-numbered batches, save to MongoDB, and export directly as Excel.
          </p>
        </div>

        <Link
          to="/admin/coupons-directory"
          className="inline-flex items-center justify-center gap-1.5 border border-[#E8E3D8] bg-white px-3.5 py-1.5 text-xs font-normal text-stone-700 hover:text-stone-900 hover:border-stone-400 transition rounded-[6px] shadow-2xs shrink-0"
        >
          <ListFilter size={13} />
          <span>Coupons Directory</span>
        </Link>
      </div>

      {/* Main Generator Card */}
      <div className="border border-[#E8E3D8] bg-white p-5 sm:p-6 rounded-[6px] shadow-2xs space-y-5">
        {/* 1. Batch Name Input */}
        <div className="space-y-1.5">
          <label className="flex items-center justify-between text-xs font-normal text-stone-700">
            <span className="flex items-center gap-1.5">
              <Tag size={13} className="text-[#9A7B4F]" />
              <span>Batch Name</span>
            </span>
            <span className="text-[11px] text-stone-400 font-light">
              Saved in MongoDB & used for Excel file name
            </span>
          </label>
          <input
            type="text"
            value={batchName}
            onChange={(e) => setBatchName(e.target.value)}
            placeholder={`e.g. Festival Lot #${(batches.length || 0) + 1} or Main Street Book A`}
            className="w-full border border-[#E8E3D8] bg-white px-3.5 py-2 text-sm font-light text-stone-900 outline-none focus:border-[#9A7B4F] rounded-[6px]"
          />
        </div>

        {/* 2. Quantity Selection */}
        <div className="space-y-3">
          <label className="block text-xs font-normal text-stone-700">
            Quantity
          </label>

          {/* Preset Buttons */}
          <div className="grid grid-cols-4 sm:grid-cols-7 gap-2">
            {[100, 500, 1000, 5000, 10000, 50000, 100000].map((num) => (
              <button
                key={num}
                type="button"
                onClick={() => setCount(num)}
                className={`py-2 text-xs transition rounded-[6px] cursor-pointer ${
                  count === num
                    ? 'border border-[#1E1B18] bg-[#1E1B18] text-white font-medium shadow-2xs'
                    : 'border border-[#E8E3D8] bg-white text-stone-700 hover:bg-[#FAF8F5] font-light'
                }`}
              >
                {num >= 100000 ? '1 Lakh' : num >= 1000 ? `${num / 1000}k` : num}
              </button>
            ))}
          </div>

          {/* Custom Input */}
          <div className="flex items-center gap-2">
            <input
              type="number"
              min={4}
              step={4}
              max={500000}
              value={count}
              onChange={(e) => setCount(Math.max(1, parseInt(e.target.value) || 1))}
              className="w-full border border-[#E8E3D8] bg-white px-3.5 py-2 text-sm font-light text-stone-900 outline-none focus:border-[#9A7B4F] rounded-[6px]"
              placeholder="Quantity..."
            />
            <span className="text-xs text-stone-500 font-light shrink-0">coupons</span>
          </div>
        </div>

        {/* Progress message */}
        {progressMsg && (
          <div className="border border-[#E8E3D8] bg-[#FAF8F5] p-3 text-xs text-stone-700 font-normal rounded-[6px] flex items-center gap-2">
            <Loader2 size={14} className="animate-spin text-[#9A7B4F]" />
            <span>{progressMsg}</span>
          </div>
        )}

        {/* Action Button */}
        <div className="pt-2">
          <button
            onClick={handleGenerateAndDownloadCsv}
            disabled={isGeneratingCsv || count <= 0}
            className="w-full flex items-center justify-center gap-2 border border-[#1E1B18] bg-[#1E1B18] hover:bg-stone-800 py-3 px-5 text-xs sm:text-sm font-normal text-white transition rounded-[6px] shadow-2xs disabled:opacity-50 cursor-pointer"
          >
            {isGeneratingCsv ? (
              <>
                <Loader2 size={15} className="animate-spin" />
                <span>Processing & Saving to MongoDB...</span>
              </>
            ) : (
              <>
                <FileSpreadsheet size={15} className="text-[#C2A676]" />
                <span>
                  Generate & Export Excel ({count.toLocaleString()} Coupons)
                </span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Prepared Batches List */}
      <div className="border border-[#E8E3D8] bg-white rounded-[6px] shadow-2xs overflow-hidden">
        <div className="border-b border-[#E8E3D8] bg-[#FAF8F5] px-5 py-3 flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-medium text-stone-700">
            <Layers size={13} className="text-[#9A7B4F]" />
            <span>Generated Batches</span>
            <span className="text-[11px] text-stone-400 font-light">({batches.length})</span>
          </div>
        </div>

        {batches.length > 0 ? (
          <div className="divide-y divide-[#F2EFE9]">
            {batches.map((b, idx) => {
              const totalCount = b.count || 0
              const usedInBatch = b.usedCount || 0
              const unusedInBatch = b.unusedCount ?? Math.max(0, totalCount - usedInBatch)

              return (
                <div
                  key={b.id || idx}
                  className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[#FAF8F5] transition"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="font-normal text-xs text-stone-900">{b.name || `Batch #${idx + 1}`}</span>
                      <span className="font-mono text-[10px] text-stone-500 bg-[#F5F2EB] px-1.5 py-0.5 rounded-[3px] border border-[#E8E3D8]">
                        {b.id}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-xs text-stone-500 font-light">
                      <span>{formatShortDate(b.createdAt)}</span>
                      <span>·</span>
                      <span>Total: <strong className="font-normal text-stone-800">{totalCount.toLocaleString()}</strong></span>
                      <span>·</span>
                      <span>{usedInBatch} registered</span>
                      <span>·</span>
                      <span>{unusedInBatch.toLocaleString()} available</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      onClick={() => handleDownloadBatch(b.id, b.name || `Batch_${idx + 1}`, totalCount)}
                      disabled={downloadingBatchId === b.id}
                      className="inline-flex items-center gap-1 border border-[#E8E3D8] bg-white hover:bg-stone-50 px-2.5 py-1.5 text-xs font-normal text-stone-700 transition rounded-[6px] shadow-2xs cursor-pointer disabled:opacity-50"
                    >
                      {downloadingBatchId === b.id ? (
                        <Loader2 size={12} className="animate-spin text-stone-600" />
                      ) : (
                        <Download size={12} className="text-stone-500" />
                      )}
                      <span>Excel</span>
                    </button>

                    <button
                      onClick={() => openDeleteModal(b.id, b.name || `Batch #${idx + 1}`)}
                      disabled={deletingBatchId === b.id}
                      className="inline-flex items-center gap-1 border border-stone-200 bg-white hover:bg-red-50 hover:text-red-700 px-2 py-1.5 text-xs font-normal text-stone-400 transition rounded-[6px] shadow-2xs cursor-pointer disabled:opacity-50"
                    >
                      {deletingBatchId === b.id ? (
                        <Loader2 size={12} className="animate-spin text-red-600" />
                      ) : (
                        <Trash2 size={12} />
                      )}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="p-8 text-center text-xs text-stone-400 font-light">
            No batches generated yet.
          </div>
        )}
      </div>

      {/* ── Double Confirmation Delete Modal (Type DELETE + Confirm) ── */}
      <DeleteConfirmModal
        isOpen={Boolean(deleteTarget)}
        title="Delete Coupon Batch"
        itemName={deleteTarget?.name || ''}
        itemType="Coupon Batch"
        warningDetails={
          deleteTarget ? (
            <>
              You are about to permanently delete{' '}
              <strong className="font-semibold text-red-950">"{deleteTarget.name}"</strong>.
              If this batch has gone to printing, <strong>all printed physical coupons will become invalid</strong>, and shoppers scanning their QR codes will see an "Invalid Coupon" error!
            </>
          ) : undefined
        }
        isDeleting={Boolean(deletingBatchId)}
        onClose={closeDeleteModal}
        onConfirm={handleDeleteBatch}
      />
    </div>
  )
}
