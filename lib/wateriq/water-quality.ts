import type { BracketId } from "./constants"

export interface SensorReading {
  ph: number
  tds: number
  turbidity: number
  conductivity: number
}

export interface Thresholds {
  phMin: number
  phMax: number
  tdsWarning: number
  turbidityAlert: number
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  phMin: 6.5,
  phMax: 8.5,
  tdsWarning: 600,
  turbidityAlert: 30,
}

export function classifyBracket(r: SensorReading, t: Thresholds = DEFAULT_THRESHOLDS): BracketId {
  const phOk = r.ph >= t.phMin && r.ph <= t.phMax
  const tdsClean = r.tds < t.tdsWarning * 0.7
  const turbClean = r.turbidity < t.turbidityAlert * 0.6

  if (phOk && tdsClean && turbClean) return "REUSE"

  const phDrift = r.ph < t.phMin - 1 || r.ph > t.phMax + 1
  const tdsBad = r.tds > t.tdsWarning * 1.4
  const turbBad = r.turbidity > t.turbidityAlert * 2.5
  if (phDrift || tdsBad || turbBad) return "REJECT"

  return "RECYCLE"
}

/**
 * 0..100 efficacy score weighted across turbidity reduction (40%),
 * TDS reduction (30%), and pH proximity to neutral (30%).
 */
export function computeTreatmentScore(before: SensorReading, after: SensorReading): number {
  const turbReduction = clamp01(1 - after.turbidity / Math.max(before.turbidity, 1))
  const tdsReduction = clamp01(1 - after.tds / Math.max(before.tds, 1))
  const phNeutrality = clamp01(1 - Math.abs(after.ph - 7) / 2)
  const score = turbReduction * 40 + tdsReduction * 30 + phNeutrality * 30
  return Math.round(clamp01(score / 100) * 100)
}

/**
 * Lamella V-strip efficiency 0..100 derived from contamination, time elapsed in
 * separating phase (seconds), and gate quality.
 */
export function computeLamellaEff(contam: number, sepSeconds: number, gateQuality: number): number {
  // Stokes settling efficiency proxy: rises asymptotically to a plateau set by contam.
  const plateau = 96 - contam * 30 // dirtier water -> harder to settle
  const t = clamp01(sepSeconds / 6)
  const eff = plateau * (1 - Math.exp(-3.2 * t))
  return clamp01(eff * gateQuality * 0.01) * 100
}

/**
 * Live EC current in amps. Higher contamination + lower conductivity -> draws more current.
 */
export function computeECCurrent(contam: number, conductivity: number, noise = 0): number {
  const base = contam * 1.6
  const condTerm = (1 - clamp01(conductivity / 500)) * 0.8
  return Math.max(0, base + condTerm + noise)
}

export function clamp01(v: number) {
  return Math.max(0, Math.min(1, v))
}

export function csvEscape(v: unknown): string {
  const s = String(v ?? "")
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`
  }
  return s
}
