"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import type { BracketId, WaterTypeId } from "@/lib/wateriq/constants"
import { csvEscape } from "@/lib/wateriq/water-quality"

export interface CycleRecord {
  id: string
  timestamp: number
  waterType: WaterTypeId
  bracket: BracketId
  ph: number
  tds: number
  turbidity: number
  conductivity: number
  routedTo: string
  efficiency: number
  lamellaEff: number
  durationMs: number
}

const STORAGE_KEY = "wateriq.history.v1"

export function useCycleHistory() {
  const [records, setRecords] = useState<CycleRecord[]>([])
  const hydratedRef = useRef(false)

  useEffect(() => {
    if (typeof window === "undefined") return
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as CycleRecord[]
        if (Array.isArray(parsed)) setRecords(parsed)
      }
    } catch {
      /* ignore */
    }
    hydratedRef.current = true
  }, [])

  useEffect(() => {
    if (!hydratedRef.current) return
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(records.slice(-100)))
    } catch {
      /* ignore */
    }
  }, [records])

  const push = useCallback((record: Omit<CycleRecord, "id" | "timestamp">) => {
    setRecords((prev) => [
      ...prev,
      {
        ...record,
        id: `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: Date.now(),
      },
    ])
  }, [])

  const clear = useCallback(() => setRecords([]), [])

  const exportCSV = useCallback(() => {
    const header = [
      "id",
      "timestamp",
      "waterType",
      "bracket",
      "ph",
      "tds",
      "turbidity",
      "conductivity",
      "routedTo",
      "efficiency",
      "lamellaEff",
      "durationMs",
    ]
    const rows = records.map((r) =>
      [
        r.id,
        new Date(r.timestamp).toISOString(),
        r.waterType,
        r.bracket,
        r.ph.toFixed(2),
        r.tds.toFixed(0),
        r.turbidity.toFixed(1),
        r.conductivity.toFixed(0),
        r.routedTo,
        r.efficiency.toFixed(0),
        r.lamellaEff.toFixed(1),
        r.durationMs,
      ]
        .map(csvEscape)
        .join(","),
    )
    const csv = [header.join(","), ...rows].join("\n")
    download(csv, `wateriq-cycles-${stamp()}.csv`, "text/csv")
  }, [records])

  const exportJSON = useCallback(() => {
    download(JSON.stringify(records, null, 2), `wateriq-cycles-${stamp()}.json`, "application/json")
  }, [records])

  return { records, push, clear, exportCSV, exportJSON }
}

function stamp() {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`
}

function download(content: string, filename: string, mime: string) {
  if (typeof window === "undefined") return
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  setTimeout(() => {
    a.remove()
    URL.revokeObjectURL(url)
  }, 100)
}
