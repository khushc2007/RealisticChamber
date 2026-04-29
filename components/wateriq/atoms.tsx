"use client"

import { memo, useMemo, useRef, useEffect, useState } from "react"
import { motion } from "framer-motion"

/* ---------- Section ---------- */
export const Sec = memo(function Sec({
  title,
  children,
  right,
  className = "",
}: {
  title: string
  children: React.ReactNode
  right?: React.ReactNode
  className?: string
}) {
  return (
    <section className={`wiq-panel p-3 ${className}`}>
      <div className="flex items-center justify-between mb-2">
        <h3 className="font-orbitron text-[10px] tracking-[0.18em] uppercase text-wiq-cyan/80">
          {title}
        </h3>
        {right}
      </div>
      <div className="flex flex-col gap-2">{children}</div>
    </section>
  )
})

/* ---------- Sensor row ---------- */
export const SRow = memo(function SRow({
  label,
  value,
  unit,
  bar,
  warn,
  spark,
  history,
}: {
  label: string
  value: string | number
  unit?: string
  bar?: number // 0..1
  warn?: boolean
  spark?: number[]
  history?: number[]
}) {
  return (
    <div
      className={`wiq-sensor-card border border-[var(--wiq-stroke)] rounded-md p-2.5 flex flex-col gap-1.5 ${
        warn ? "wiq-warn-glow" : ""
      }`}
    >
      <div className="flex items-center justify-between">
        <span className="text-[10px] tracking-wider uppercase text-wiq-fg-dim font-orbitron">
          {label}
        </span>
        <span className="font-jetbrains text-sm tabular-nums text-wiq-fg">
          {value}
          {unit && <span className="text-wiq-fg-faint text-[10px] ml-1">{unit}</span>}
        </span>
      </div>
      {typeof bar === "number" && (
        <div className="h-[3px] rounded-full bg-[rgba(0,212,255,0.1)] overflow-hidden">
          <motion.div
            className="h-full rounded-full"
            style={{ background: warn ? "var(--wiq-coral)" : "var(--wiq-cyan)" }}
            animate={{ width: `${Math.min(100, Math.max(0, bar * 100))}%` }}
            transition={{ duration: 0.4, ease: "easeOut" }}
          />
        </div>
      )}
      {history && history.length > 1 && <Sparkline values={history} warn={warn} />}
      {spark && spark.length > 0 && !history && <Sparkline values={spark} warn={warn} />}
    </div>
  )
})

/* ---------- Sparkline ---------- */
export const Sparkline = memo(function Sparkline({
  values,
  warn,
  width = 140,
  height = 28,
}: {
  values: number[]
  warn?: boolean
  width?: number
  height?: number
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [hover, setHover] = useState<{ x: number; v: number } | null>(null)

  useEffect(() => {
    const c = canvasRef.current
    if (!c) return
    const dpr = window.devicePixelRatio || 1
    c.width = width * dpr
    c.height = height * dpr
    c.style.width = `${width}px`
    c.style.height = `${height}px`
    const ctx = c.getContext("2d")!
    ctx.scale(dpr, dpr)
    ctx.clearRect(0, 0, width, height)

    if (values.length < 2) return
    const min = Math.min(...values)
    const max = Math.max(...values)
    const range = Math.max(max - min, 1e-6)
    const stepX = width / (values.length - 1)
    const points = values.map((v, i) => ({
      x: i * stepX,
      y: height - 4 - ((v - min) / range) * (height - 8),
    }))

    // Filled area
    const grad = ctx.createLinearGradient(0, 0, 0, height)
    if (warn) {
      grad.addColorStop(0, "rgba(255,63,90,0.5)")
      grad.addColorStop(1, "rgba(255,63,90,0)")
    } else {
      grad.addColorStop(0, "rgba(0,212,255,0.5)")
      grad.addColorStop(1, "rgba(0,212,255,0)")
    }
    ctx.fillStyle = grad
    ctx.beginPath()
    ctx.moveTo(points[0].x, height)
    points.forEach((p) => ctx.lineTo(p.x, p.y))
    ctx.lineTo(points[points.length - 1].x, height)
    ctx.closePath()
    ctx.fill()

    // Line
    ctx.strokeStyle = warn ? "var(--wiq-coral)" : "rgba(0,212,255,0.95)"
    ctx.lineWidth = 1.4
    ctx.beginPath()
    ctx.moveTo(points[0].x, points[0].y)
    points.forEach((p) => ctx.lineTo(p.x, p.y))
    ctx.stroke()

    // Latest dot (pulse)
    const last = points[points.length - 1]
    ctx.fillStyle = warn ? "#ff3f5a" : "#00d4ff"
    ctx.beginPath()
    ctx.arc(last.x, last.y, 2.5, 0, Math.PI * 2)
    ctx.fill()
  }, [values, warn, width, height])

  const onMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (values.length < 2) return
    const rect = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - rect.left
    const idx = Math.round((x / rect.width) * (values.length - 1))
    setHover({ x, v: values[Math.max(0, Math.min(values.length - 1, idx))] })
  }

  return (
    <div
      className="relative"
      onMouseMove={onMove}
      onMouseLeave={() => setHover(null)}
      style={{ width, height }}
    >
      <canvas ref={canvasRef} style={{ width, height, display: "block" }} />
      {hover && (
        <div
          className="absolute -top-7 wiq-panel-strong px-2 py-0.5 text-[10px] font-jetbrains pointer-events-none"
          style={{ left: Math.min(width - 60, Math.max(0, hover.x - 30)) }}
        >
          {hover.v.toFixed(1)}
        </div>
      )}
    </div>
  )
})

/* ---------- Toggle ---------- */
export const Tog = memo(function Tog({
  on,
  onChange,
  label,
}: {
  on: boolean
  onChange: () => void
  label?: string
}) {
  return (
    <button
      type="button"
      onClick={onChange}
      aria-pressed={on}
      className="flex items-center gap-2"
    >
      <span
        className={`relative w-8 h-4 rounded-full transition-colors ${
          on ? "bg-wiq-cyan/60" : "bg-white/10"
        }`}
      >
        <span
          className={`absolute top-0.5 w-3 h-3 rounded-full bg-white transition-transform ${
            on ? "translate-x-4" : "translate-x-0.5"
          }`}
        />
      </span>
      {label && <span className="text-[11px] text-wiq-fg-dim">{label}</span>}
    </button>
  )
})

/* ---------- Phase pill (with progress ring) ---------- */
export const VPill = memo(function VPill({
  phase,
  progress,
}: {
  phase: string
  progress: number // 0..1
}) {
  const r = 9
  const c = 2 * Math.PI * r
  const off = c * (1 - progress)
  return (
    <div className="flex items-center gap-2 wiq-panel px-2.5 py-1.5">
      <svg width={22} height={22} viewBox="0 0 22 22" className="shrink-0">
        <circle cx="11" cy="11" r={r} stroke="rgba(0,212,255,0.15)" strokeWidth="1.5" fill="none" />
        <circle
          cx="11"
          cy="11"
          r={r}
          stroke="var(--wiq-cyan)"
          strokeWidth="1.8"
          fill="none"
          strokeDasharray={c}
          strokeDashoffset={off}
          transform="rotate(-90 11 11)"
          style={{ transition: "stroke-dashoffset 0.3s linear" }}
        />
        <circle cx="11" cy="11" r="2.6" fill="var(--wiq-cyan)" className="wiq-pulse-dot text-wiq-cyan" />
      </svg>
      <span className="font-orbitron text-[10px] tracking-[0.18em] uppercase text-wiq-cyan">
        {phase}
      </span>
    </div>
  )
})

/* ---------- Tank level bar ---------- */
export const TLvl = memo(function TLvl({
  label,
  level,
  color,
  active,
}: {
  label: string
  level: number
  color: string
  active: boolean
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between text-[10px] uppercase tracking-wider font-orbitron">
        <span className={active ? "text-wiq-fg" : "text-wiq-fg-dim"}>{label}</span>
        <span className="font-jetbrains tabular-nums text-wiq-fg">
          {(level * 100).toFixed(0)}%
        </span>
      </div>
      <div className="h-2 rounded bg-[rgba(0,212,255,0.08)] overflow-hidden border border-[var(--wiq-stroke)]">
        <motion.div
          className="h-full"
          style={{ background: color, boxShadow: active ? `0 0 8px ${color}` : "none" }}
          animate={{ width: `${level * 100}%` }}
          transition={{ duration: 0.6, ease: "easeOut" }}
        />
      </div>
    </div>
  )
})

/* ---------- Gauge arc ---------- */
export function GaugeArc({
  value,
  max = 100,
  label,
  color,
  size = 100,
}: {
  value: number
  max?: number
  label?: string
  color: string
  size?: number
}) {
  const norm = Math.min(1, Math.max(0, value / max))
  const r = size / 2 - 8
  const c = 2 * Math.PI * r * 0.75
  const off = c * (1 - norm)
  return (
    <div className="relative" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke="rgba(0,212,255,0.1)"
          strokeWidth="3"
          fill="none"
          strokeDasharray={`${c} ${2 * Math.PI * r}`}
          transform={`rotate(135 ${size / 2} ${size / 2})`}
          strokeLinecap="round"
        />
        <motion.circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke={color}
          strokeWidth="3"
          fill="none"
          strokeDasharray={`${c} ${2 * Math.PI * r}`}
          strokeDashoffset={off}
          transform={`rotate(135 ${size / 2} ${size / 2})`}
          strokeLinecap="round"
          initial={{ strokeDashoffset: c }}
          animate={{ strokeDashoffset: off }}
          transition={{ duration: 0.6, ease: "easeOut" }}
          style={{ filter: `drop-shadow(0 0 4px ${color})` }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-orbitron text-xl tabular-nums" style={{ color }}>
          {value.toFixed(0)}
        </span>
        {label && (
          <span className="text-[9px] uppercase tracking-wider text-wiq-fg-dim">{label}</span>
        )}
      </div>
    </div>
  )
}

/* ---------- Timeline ---------- */
export function Timeline({
  steps,
  activeIndex,
}: {
  steps: { id: string; label: string; detail?: string }[]
  activeIndex: number
}) {
  return (
    <ol className="flex flex-col gap-1.5">
      {steps.map((s, i) => {
        const status = i < activeIndex ? "done" : i === activeIndex ? "active" : "todo"
        const color =
          status === "done"
            ? "var(--wiq-mint)"
            : status === "active"
              ? "var(--wiq-cyan)"
              : "rgba(220,240,255,0.18)"
        return (
          <li
            key={s.id}
            className="relative pl-3 py-1"
            style={{
              borderLeft: `2px solid ${color}`,
              transition: "border-color 0.3s ease",
            }}
          >
            <div className="flex items-center justify-between">
              <span
                className={`text-[11px] tracking-wide ${
                  status === "todo" ? "text-wiq-fg-faint" : "text-wiq-fg"
                }`}
              >
                {s.label}
              </span>
              {status === "active" && (
                <span className="text-[9px] font-jetbrains text-wiq-cyan animate-pulse">●</span>
              )}
              {status === "done" && (
                <span className="text-[10px] font-jetbrains text-wiq-mint">✓</span>
              )}
            </div>
            {s.detail && (
              <div className="text-[10px] text-wiq-fg-faint mt-0.5">{s.detail}</div>
            )}
          </li>
        )
      })}
    </ol>
  )
}

/* ---------- Bracket badge ---------- */
export function BracketBadge({
  bracket,
  small,
}: {
  bracket: { label: string; color: string }
  small?: boolean
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 ${
        small ? "px-1.5 py-0.5 text-[9px]" : "px-2 py-0.5 text-[10px]"
      } rounded font-orbitron tracking-wider uppercase`}
      style={{
        background: `${bracket.color}1a`,
        border: `1px solid ${bracket.color}55`,
        color: bracket.color,
      }}
    >
      <span
        className="w-1 h-1 rounded-full"
        style={{ background: bracket.color, boxShadow: `0 0 4px ${bracket.color}` }}
      />
      {bracket.label}
    </span>
  )
}

/* ---------- Number count-up ---------- */
export function CountUp({
  to,
  duration = 1500,
  className = "",
}: {
  to: number
  duration?: number
  className?: string
}) {
  const [v, setV] = useState(0)
  useEffect(() => {
    let raf = 0
    const start = performance.now()
    const from = 0
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration)
      const eased = 1 - Math.pow(1 - t, 3)
      setV(from + (to - from) * eased)
      if (t < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [to, duration])
  return <span className={className}>{Math.round(v)}</span>
}

/* ---------- Slider control ---------- */
export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  unit,
}: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  onChange: (v: number) => void
  unit?: string
}) {
  const pct = useMemo(() => ((value - min) / (max - min)) * 100, [value, min, max])
  return (
    <label className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-[10px]">
        <span className="uppercase tracking-wider font-orbitron text-wiq-fg-dim">{label}</span>
        <span className="font-jetbrains tabular-nums text-wiq-fg">
          {value.toFixed(step < 1 ? 1 : 0)}
          {unit && <span className="text-wiq-fg-faint ml-1">{unit}</span>}
        </span>
      </div>
      <input
        type="range"
        className="wiq-slider"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
      />
      <div className="h-px bg-gradient-to-r from-transparent via-wiq-cyan/30 to-transparent" style={{ opacity: pct ? 0.6 : 0.2 }} />
    </label>
  )
}
