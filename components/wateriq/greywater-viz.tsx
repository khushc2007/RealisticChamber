"use client"

import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react"
import { motion, AnimatePresence } from "framer-motion"
import * as THREE from "three"
import {
  BRACKETS,
  CAMERA_PRESETS,
  EC_STAGES,
  PHASE_DURATION_MS,
  PHASE_LABEL,
  TANK_STRUCTURE,
  WATER_TYPES,
  type BracketId,
  type PhaseId,
  type WaterType,
} from "@/lib/wateriq/constants"
import {
  classifyBracket,
  computeECCurrent,
  computeLamellaEff,
  computeTreatmentScore,
  DEFAULT_THRESHOLDS,
  type Thresholds,
} from "@/lib/wateriq/water-quality"
import { useSoundEngine } from "@/hooks/wateriq/use-sound-engine"
import { useCycleHistory } from "@/hooks/wateriq/use-cycle-history"
import { useKeyboardShortcuts } from "@/hooks/wateriq/use-keyboard-shortcuts"
import { useFluidGrid } from "@/hooks/wateriq/use-fluid-grid"
import { buildScene, type SceneController, type SceneSimState } from "@/lib/wateriq/build-scene"
import {
  BracketBadge,
  CountUp,
  GaugeArc,
  Sec,
  Slider,
  SRow,
  Timeline,
  TLvl,
  Tog,
  VPill,
} from "./atoms"
import {
  ChevronDown,
  Download,
  FileJson,
  Keyboard,
  Play,
  RotateCcw,
  Settings2,
  Sparkles,
  Volume2,
  VolumeX,
  Waves,
  Wrench,
} from "lucide-react"

const TAB_IDS = ["control", "structure", "matrix", "history", "log"] as const
type TabId = (typeof TAB_IDS)[number]
const TAB_LABELS: Record<TabId, string> = {
  control: "Control",
  structure: "Structure",
  matrix: "Matrix",
  history: "History",
  log: "Log",
}

interface SensorState {
  ph: number
  tds: number
  turbidity: number
  conductivity: number
}

const PHASE_ORDER: PhaseId[] = [
  "FILLING",
  "SWIRLING",
  "ELECTROCOAGULATING",
  "GATE_OPEN",
  "SEPARATING",
  "CLASSIFYING",
  "ROUTING",
  "DRAINING",
]

interface RunState {
  phase: PhaseId
  phaseStart: number
  cycleStart: number
  initial: SensorState
  current: SensorState
  bracket: BracketId | null
  efficacy: number
  lamellaEff: number
  polarityCount: number
  driftActive: boolean
}

const initialSim: RunState = {
  phase: "IDLE",
  phaseStart: 0,
  cycleStart: 0,
  initial: { ph: 7.4, tds: 380, turbidity: 12, conductivity: 220 },
  current: { ph: 7.4, tds: 380, turbidity: 12, conductivity: 220 },
  bracket: null,
  efficacy: 0,
  lamellaEff: 0,
  polarityCount: 0,
  driftActive: false,
}

type SimAction =
  | { type: "START_CYCLE"; waterType: WaterType; now: number }
  | { type: "ADVANCE_PHASE"; now: number }
  | { type: "TICK_CURRENT"; current: SensorState; bracket?: BracketId | null; lamellaEff?: number; efficacy?: number }
  | { type: "RESET_TANKS" }
  | { type: "DRIFT" }
  | { type: "INC_POLARITY" }

function reducer(s: RunState, a: SimAction): RunState {
  switch (a.type) {
    case "START_CYCLE": {
      const init: SensorState = {
        ph: a.waterType.ph,
        tds: a.waterType.tds,
        turbidity: a.waterType.turb,
        conductivity: a.waterType.conductivity,
      }
      return {
        ...s,
        phase: "FILLING",
        phaseStart: a.now,
        cycleStart: a.now,
        initial: init,
        current: init,
        bracket: null,
        efficacy: 0,
        lamellaEff: 0,
      }
    }
    case "ADVANCE_PHASE": {
      const idx = PHASE_ORDER.indexOf(s.phase)
      if (idx < 0) return s
      const next = idx === PHASE_ORDER.length - 1 ? "IDLE" : PHASE_ORDER[idx + 1]
      return { ...s, phase: next, phaseStart: a.now }
    }
    case "TICK_CURRENT":
      return {
        ...s,
        current: a.current,
        bracket: a.bracket !== undefined ? a.bracket : s.bracket,
        lamellaEff: a.lamellaEff !== undefined ? a.lamellaEff : s.lamellaEff,
        efficacy: a.efficacy !== undefined ? a.efficacy : s.efficacy,
      }
    case "RESET_TANKS":
      return { ...s, phase: "IDLE" }
    case "DRIFT":
      return { ...s, driftActive: !s.driftActive }
    case "INC_POLARITY":
      return { ...s, polarityCount: s.polarityCount + 1 }
    default:
      return s
  }
}

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * Math.max(0, Math.min(1, t))
}

const HISTORY_BUFFER = 60

export default function GreywaterViz() {
  const containerRef = useRef<HTMLDivElement>(null)
  const sceneRef = useRef<SceneController | null>(null)
  const simRef = useRef<SceneSimState>({
    phase: "IDLE",
    phaseT: 0,
    waterType: WATER_TYPES[1],
    contam: 0.5,
    cleanliness: 0,
    ecActive: false,
    gateOpen: false,
    sludgeLevel: 0,
    oilPresent: false,
    oilThickness: 0,
    routing: "NONE",
    tankAFill: 0.32,
    tankBFill: 0.18,
    drainPlugOpen: false,
    separatingT: 0,
    classifyingT: 0,
  })
  const fluid = useFluidGrid(32)
  const fluidTexRef = useRef<THREE.DataTexture | null>(null)

  const [waterType, setWaterType] = useState<WaterType>(WATER_TYPES[1])
  const [run, dispatch] = useReducer(reducer, initialSim)
  const [tab, setTab] = useState<TabId>("control")
  const [thresholds, setThresholds] = useState<Thresholds>(DEFAULT_THRESHOLDS)
  const [thresholdsOpen, setThresholdsOpen] = useState(false)
  const [showShortcuts, setShowShortcuts] = useState(false)
  const [wireframe, setWireframe] = useState(false)
  const [classificationPopup, setClassificationPopup] = useState<BracketId | null>(null)
  const [saltAlert, setSaltAlert] = useState(false)
  const [historyTrails, setHistoryTrails] = useState<{
    ph: number[]
    tds: number[]
    turbidity: number[]
    conductivity: number[]
  }>({
    ph: [],
    tds: [],
    turbidity: [],
    conductivity: [],
  })
  const [logs, setLogs] = useState<{ t: number; msg: string; tone?: "info" | "warn" | "ok" }[]>([
    { t: Date.now(), msg: "Boot · ESP32 · simulated mode", tone: "info" },
  ])
  const [clock, setClock] = useState(() => formatClock(new Date()))
  const [tankFills, setTankFills] = useState({ a: 0.32, b: 0.18 })
  const [drainHud, setDrainHud] = useState<{ step: 0 | 1 | 2 | 3; t: number } | null>(null)
  const [efficacyAnim, setEfficacyAnim] = useState<number | null>(null)

  const sound = useSoundEngine()
  const history = useCycleHistory()

  const log = useCallback((msg: string, tone: "info" | "warn" | "ok" = "info") => {
    setLogs((prev) => [...prev.slice(-49), { t: Date.now(), msg, tone }])
  }, [])

  // --- Mount Three.js scene ---
  useEffect(() => {
    if (!containerRef.current) return
    const isMobile = window.matchMedia("(max-width: 768px)").matches
    const ctrl = buildScene(containerRef.current, { isMobile })
    sceneRef.current = ctrl

    // Bind fluid grid texture
    const tex = new THREE.DataTexture(fluid.data, fluid.size, fluid.size, THREE.RGBAFormat, THREE.FloatType)
    tex.needsUpdate = true
    fluidTexRef.current = tex
    ;(ctrl as unknown as { bindFluidTexture: (t: THREE.DataTexture) => void }).bindFluidTexture(tex)

    return () => {
      ctrl.dispose()
      tex.dispose()
      sceneRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // --- Live clock ---
  useEffect(() => {
    const id = window.setInterval(() => setClock(formatClock(new Date())), 1000)
    return () => window.clearInterval(id)
  }, [])

  // --- Apply wireframe ---
  useEffect(() => {
    sceneRef.current?.setWireframe(wireframe)
  }, [wireframe])

  // --- Sound layer state machine ---
  useEffect(() => {
    if (!sound.enabled) return
    sound.setLayer("idle", run.phase === "IDLE")
    sound.setLayer("ec", run.phase === "ELECTROCOAGULATING")
    sound.setLayer("swirl", run.phase === "SWIRLING")
    sound.setLayer("drain", run.phase === "DRAINING")
  }, [run.phase, sound])

  // --- Salt alert when Light + cycle starts ---
  useEffect(() => {
    if (run.phase === "FILLING" && waterType.id === "LIGHT") {
      setSaltAlert(true)
      const t = window.setTimeout(() => setSaltAlert(false), 6000)
      return () => window.clearTimeout(t)
    }
  }, [run.phase, waterType.id])

  // --- Drain HUD when DRAINING ---
  useEffect(() => {
    if (run.phase === "DRAINING") {
      setDrainHud({ step: 1, t: Date.now() })
      const t1 = window.setTimeout(() => setDrainHud({ step: 2, t: Date.now() }), 3000)
      const t2 = window.setTimeout(() => setDrainHud({ step: 3, t: Date.now() }), 6000)
      const t3 = window.setTimeout(() => setDrainHud(null), 9000)
      return () => {
        window.clearTimeout(t1)
        window.clearTimeout(t2)
        window.clearTimeout(t3)
      }
    }
  }, [run.phase])

  // --- Cycle commit on completion ---
  useEffect(() => {
    if (run.phase === "DRAINING" && run.bracket && efficacyAnim === null) {
      // Push to history at DRAINING start (post-classification)
      const bracket = run.bracket
      const efficacy = run.efficacy
      const lamellaEff = run.lamellaEff
      const cur = run.current
      const tankA = waterType.id // unused — bracket determines route
      void tankA
      const wt = waterType.id
      window.setTimeout(() => {
        history.push({
          waterType: wt,
          bracket,
          ph: cur.ph,
          tds: cur.tds,
          turbidity: cur.turbidity,
          conductivity: cur.conductivity,
          routedTo: BRACKETS[bracket].routeTo,
          efficiency: efficacy,
          lamellaEff,
          durationMs: Date.now() - run.cycleStart,
        })
      }, 0)
      setEfficacyAnim(efficacy)
    }
    if (run.phase === "IDLE") {
      setEfficacyAnim(null)
    }
  }, [run.phase, run.bracket, run.efficacy, run.lamellaEff, run.current, run.cycleStart, waterType.id, efficacyAnim, history])

  // --- Cycle action ---
  const startCycle = useCallback(() => {
    if (run.phase !== "IDLE") return
    log(`Cycle start · ${waterType.label}`, "info")
    dispatch({ type: "START_CYCLE", waterType, now: performance.now() })
  }, [run.phase, waterType, log])

  const resetTanks = useCallback(() => {
    setTankFills({ a: 0.32, b: 0.18 })
    log("Tanks reset · A=32% · B=18%", "info")
  }, [log])

  const triggerDrift = useCallback(() => {
    dispatch({ type: "DRIFT" })
    log(`Drift sim ${run.driftActive ? "OFF" : "ON"}`, "warn")
  }, [run.driftActive, log])

  const togglePolarity = useCallback(() => {
    dispatch({ type: "INC_POLARITY" })
    log(`EC polarity reversed (#${run.polarityCount + 1})`, "ok")
  }, [run.polarityCount, log])

  // --- Stage click → camera ---
  const focusStage = useCallback((stageId: string) => {
    const map: Record<string, keyof typeof CAMERA_PRESETS> = {
      ec: "EC_CLOSEUP",
      lamella: "LAMELLA_CLOSEUP",
      cone: "COLLECTION_CLOSEUP",
      sensor: "OVERVIEW",
      gate: "OVERVIEW",
      prop: "OVERVIEW",
      lid: "OVERVIEW",
    }
    const preset = map[stageId] ?? "OVERVIEW"
    sceneRef.current?.snapToCamera(preset)
  }, [])

  // --- Keyboard ---
  useKeyboardShortcuts(
    {
      r: () => startCycle(),
      d: () => triggerDrift(),
      t: () => resetTanks(),
      "1": () => setWaterType(WATER_TYPES[0]),
      "2": () => setWaterType(WATER_TYPES[1]),
      "3": () => setWaterType(WATER_TYPES[2]),
      h: () => setTab((t) => (t === "matrix" ? "control" : "matrix")),
      w: () => setWireframe((w) => !w),
      "?": () => setShowShortcuts((s) => !s),
      ArrowLeft: () => sceneRef.current?.orbit(0.05, 0),
      ArrowRight: () => sceneRef.current?.orbit(-0.05, 0),
      ArrowUp: () => sceneRef.current?.orbit(0, -0.04),
      ArrowDown: () => sceneRef.current?.orbit(0, 0.04),
    },
    true,
  )

  // --- Frame loop: phase progression + sim state + scene update ---
  const lastTickRef = useRef<number>(0)
  const startTimeRef = useRef<number>(performance.now())
  useEffect(() => {
    let raf = 0
    const loop = (now: number) => {
      const dt = lastTickRef.current ? (now - lastTickRef.current) / 1000 : 0
      lastTickRef.current = now
      const t = (now - startTimeRef.current) / 1000

      // Phase timing
      const phaseElapsed = run.phase === "IDLE" ? 0 : now - run.phaseStart
      const phaseDur = PHASE_DURATION_MS[run.phase] || 1
      const phaseT = Math.min(1, phaseElapsed / phaseDur)
      if (run.phase !== "IDLE" && phaseElapsed >= phaseDur) {
        // Auto-advance
        const idx = PHASE_ORDER.indexOf(run.phase)
        const next = idx === PHASE_ORDER.length - 1 ? "IDLE" : PHASE_ORDER[idx + 1]
        log(`Phase → ${PHASE_LABEL[next]}`, "info")
        if (next === "IDLE") log("Cycle complete · returning to idle", "ok")
        if (run.phase === "ELECTROCOAGULATING" || run.phase === "GATE_OPEN") {
          // increment polarity at midpoint of EC
        }
        dispatch({ type: "ADVANCE_PHASE", now })
      }

      // Sim physics
      const cyc = computeProgress(run, phaseT)
      const ecActive =
        run.phase === "ELECTROCOAGULATING" ||
        (run.phase === "SWIRLING" && phaseT > 0.6) ||
        (run.phase === "GATE_OPEN" && phaseT < 0.5)

      // Sensor lerp during cycle
      const initial = run.initial
      const targetClean: SensorState = {
        ph: 7.0 + (run.driftActive ? -0.3 : 0),
        tds: Math.max(120, initial.tds * 0.32 + (run.driftActive ? 60 : 0)),
        turbidity: Math.max(2, initial.turbidity * 0.18 + (run.driftActive ? 8 : 0)),
        conductivity: Math.max(120, initial.conductivity * 0.62),
      }
      const cleanProgress =
        run.phase === "FILLING"
          ? 0
          : run.phase === "SWIRLING"
            ? 0.18 * phaseT
            : run.phase === "ELECTROCOAGULATING"
              ? 0.18 + 0.45 * phaseT
              : run.phase === "GATE_OPEN"
                ? 0.63 + 0.05 * phaseT
                : run.phase === "SEPARATING"
                  ? 0.68 + 0.25 * phaseT
                  : run.phase === "CLASSIFYING"
                    ? 0.93
                    : run.phase === "ROUTING" || run.phase === "DRAINING"
                      ? 0.95
                      : 0
      const cur: SensorState = {
        ph: lerp(initial.ph, targetClean.ph, cleanProgress) + Math.sin(t * 1.8) * 0.04,
        tds:
          lerp(initial.tds, targetClean.tds, cleanProgress) +
          Math.sin(t * 0.9) * 6 +
          (run.driftActive ? Math.sin(t * 0.4) * 30 : 0),
        turbidity:
          lerp(initial.turbidity, targetClean.turbidity, cleanProgress) +
          Math.max(0, Math.sin(t * 1.4) * 1.2),
        conductivity:
          lerp(initial.conductivity, targetClean.conductivity, cleanProgress) +
          Math.sin(t * 0.7) * 8,
      }

      // Bracket determination at CLASSIFYING
      let bracket: BracketId | null = run.bracket
      let lamellaEff = run.lamellaEff
      let efficacy = run.efficacy
      if (run.phase === "SEPARATING") {
        const sepSec = phaseElapsed / 1000
        lamellaEff = computeLamellaEff(waterType.contam, sepSec, 95)
      }
      if (run.phase === "CLASSIFYING" && phaseT > 0.5 && bracket === null) {
        bracket = classifyBracket(
          {
            ph: cur.ph,
            tds: cur.tds,
            turbidity: cur.turbidity,
            conductivity: cur.conductivity,
          },
          thresholds,
        )
        efficacy = computeTreatmentScore(
          {
            ph: initial.ph,
            tds: initial.tds,
            turbidity: initial.turbidity,
            conductivity: initial.conductivity,
          },
          {
            ph: cur.ph,
            tds: cur.tds,
            turbidity: cur.turbidity,
            conductivity: cur.conductivity,
          },
        )
        setClassificationPopup(bracket)
        log(`Classification → ${bracket} · ${efficacy}/100`, "ok")
        // Auto-dismiss popup
        window.setTimeout(() => setClassificationPopup(null), 3000)
      }

      // Routing fills tanks
      if (run.phase === "ROUTING" && bracket) {
        const route = BRACKETS[bracket].routeTo
        if (route === "TANK_A") {
          setTankFills((f) => ({ ...f, a: Math.min(1, f.a + 0.0006) }))
        } else if (route === "TANK_B") {
          setTankFills((f) => ({ ...f, b: Math.min(1, f.b + 0.0008) }))
        }
      }

      // Push tick to reducer (throttled)
      if (now - lastTickRef.current < 1 || (now - lastTickRef.current) % 5 < 2) {
        // not used, keep it simple — dispatch every frame
      }
      dispatch({ type: "TICK_CURRENT", current: cur, bracket, lamellaEff, efficacy })

      // Sensor history rolling
      if (run.phase !== "IDLE" && Math.floor(t * 4) !== Math.floor((t - dt) * 4)) {
        setHistoryTrails((h) => ({
          ph: [...h.ph.slice(-HISTORY_BUFFER + 1), cur.ph],
          tds: [...h.tds.slice(-HISTORY_BUFFER + 1), cur.tds],
          turbidity: [...h.turbidity.slice(-HISTORY_BUFFER + 1), cur.turbidity],
          conductivity: [...h.conductivity.slice(-HISTORY_BUFFER + 1), cur.conductivity],
        }))
      }

      // Scene state
      const routing = run.phase === "ROUTING" || run.phase === "DRAINING"
        ? bracket
          ? BRACKETS[bracket].routeTo
          : "NONE"
        : "NONE"

      const sludgeLevel = Math.min(1, 0.05 + cyc.sludge)
      const sim: SceneSimState = {
        phase: run.phase,
        phaseT,
        waterType,
        contam: lerp(waterType.contam, 0.05, cleanProgress),
        cleanliness: cleanProgress,
        ecActive,
        gateOpen: run.phase === "GATE_OPEN" || run.phase === "SEPARATING",
        sludgeLevel,
        oilPresent: waterType.id === "HEAVY" && run.phase !== "IDLE" && run.phase !== "DRAINING",
        oilThickness:
          waterType.id === "HEAVY"
            ? lerp(0.6, 0.05, cleanProgress)
            : waterType.id === "MEDIUM"
              ? lerp(0.25, 0.02, cleanProgress)
              : 0,
        routing,
        tankAFill: tankFills.a,
        tankBFill: tankFills.b,
        drainPlugOpen: run.phase === "DRAINING",
        separatingT: run.phase === "SEPARATING" ? phaseElapsed / 1000 : 0,
        classifyingT: run.phase === "CLASSIFYING" ? phaseElapsed / 1000 : 0,
      }
      simRef.current = sim

      // Fluid grid disturb
      if (run.phase === "FILLING" && Math.floor(t * 3) !== Math.floor((t - dt) * 3)) {
        fluid.disturb(fluid.size * 0.6, fluid.size * 0.5, 0.6)
      }
      if (ecActive && Math.random() < 0.2) {
        fluid.disturb(
          fluid.size * (0.3 + Math.random() * 0.4),
          fluid.size * (0.3 + Math.random() * 0.4),
          0.12,
        )
      }
      fluid.step(dt)
      const tex = fluidTexRef.current
      if (tex) tex.needsUpdate = true

      // Update scene
      sceneRef.current?.update(dt, t, sim)

      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run, waterType, thresholds, tankFills, fluid, log])

  // --- Pointer interaction: click stage to focus ---
  const onCanvasClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const stageId = sceneRef.current?.pickStage(e.clientX, e.clientY)
      if (stageId) focusStage(stageId)
    },
    [focusStage],
  )

  // --- Mobile double-tap camera cycle ---
  const lastTapRef = useRef<number>(0)
  const cameraIndexRef = useRef<number>(0)
  const cameraCycle: (keyof typeof CAMERA_PRESETS)[] = ["OVERVIEW", "EC_CLOSEUP", "COLLECTION_CLOSEUP"]
  const onTouchStart = useCallback(() => {
    const now = performance.now()
    if (now - lastTapRef.current < 350) {
      cameraIndexRef.current = (cameraIndexRef.current + 1) % cameraCycle.length
      sceneRef.current?.snapToCamera(cameraCycle[cameraIndexRef.current])
    }
    lastTapRef.current = now
  }, [cameraCycle])

  // --- Derived UI values ---
  const phaseProgress = useMemo(() => {
    if (run.phase === "IDLE") return 0
    const dur = PHASE_DURATION_MS[run.phase] || 1
    return Math.min(1, (performance.now() - run.phaseStart) / dur)
  }, [run.phase, run.phaseStart])
  // Force re-render of progress ring at ~12 fps via clock tick
  const [, force] = useState(0)
  useEffect(() => {
    if (run.phase === "IDLE") return
    const id = window.setInterval(() => force((v) => v + 1), 80)
    return () => window.clearInterval(id)
  }, [run.phase])
  void phaseProgress

  const progressForRing = useMemo(() => {
    if (run.phase === "IDLE") return 0
    const dur = PHASE_DURATION_MS[run.phase] || 1
    return Math.min(1, (performance.now() - run.phaseStart) / dur)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.phase, run.phaseStart, clock])

  const ecCurrent = useMemo(
    () => computeECCurrent(waterType.contam, run.current.conductivity),
    [waterType.contam, run.current.conductivity],
  )

  const flocPct = useMemo(() => {
    if (run.phase !== "ELECTROCOAGULATING") return 0
    const dur = PHASE_DURATION_MS.ELECTROCOAGULATING || 1
    return Math.min(100, ((performance.now() - run.phaseStart) / dur) * 100)
  }, [run.phase, run.phaseStart, clock])
  void flocPct

  const tdsWarn = run.current.tds > thresholds.tdsWarning
  const phWarn = run.current.ph < thresholds.phMin || run.current.ph > thresholds.phMax
  const turbWarn = run.current.turbidity > thresholds.turbidityAlert
  const condWarn = run.current.conductivity < 200

  const ecStageIndex = useMemo(() => {
    switch (run.phase) {
      case "FILLING":
        return 0
      case "SWIRLING":
        return 1
      case "ELECTROCOAGULATING":
        return 2
      case "GATE_OPEN":
        return 3
      case "SEPARATING":
        return 4
      case "CLASSIFYING":
        return 5
      case "ROUTING":
        return 6
      case "DRAINING":
        return 7
      default:
        return -1
    }
  }, [run.phase])

  // --- Render ---
  return (
    <div className="relative h-screen w-full overflow-hidden wiq-grid-bg">
      {/* 3D canvas */}
      <div
        ref={containerRef}
        onClick={onCanvasClick}
        onTouchStart={onTouchStart}
        className="absolute inset-0"
        aria-label="3D treatment cell"
      />

      {/* Header */}
      <Header
        clock={clock}
        wireframe={wireframe}
        toggleWireframe={() => setWireframe((w) => !w)}
        soundEnabled={sound.enabled}
        toggleSound={sound.toggle}
        onShortcuts={() => setShowShortcuts(true)}
        runPhase={run.phase}
      />

      {/* Phase pill */}
      <div className="absolute top-20 left-4 md:left-6 z-20">
        <VPill phase={PHASE_LABEL[run.phase]} progress={progressForRing} />
      </div>

      {/* Side panel */}
      <SidePanel
        tab={tab}
        setTab={setTab}
        waterType={waterType}
        setWaterType={setWaterType}
        run={run}
        history={history}
        historyTrails={historyTrails}
        thresholds={thresholds}
        setThresholds={setThresholds}
        thresholdsOpen={thresholdsOpen}
        setThresholdsOpen={setThresholdsOpen}
        startCycle={startCycle}
        resetTanks={resetTanks}
        triggerDrift={triggerDrift}
        togglePolarity={togglePolarity}
        focusStage={focusStage}
        ecCurrent={ecCurrent}
        ecStageIndex={ecStageIndex}
        tankFills={tankFills}
        warns={{ ph: phWarn, tds: tdsWarn, turb: turbWarn, cond: condWarn }}
        logs={logs}
        clock={clock}
        flocPct={
          run.phase === "ELECTROCOAGULATING"
            ? Math.min(100, ((performance.now() - run.phaseStart) / PHASE_DURATION_MS.ELECTROCOAGULATING) * 100)
            : run.phase === "IDLE" || run.phase === "FILLING"
              ? 0
              : 100
        }
      />

      {/* Salt notification */}
      <AnimatePresence>
        {saltAlert && (
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 16 }}
            className="absolute bottom-4 left-1/2 -translate-x-1/2 z-30 wiq-panel-strong px-4 py-2.5 flex items-center gap-2.5 max-w-[90%]"
            style={{ borderColor: "rgba(255,219,88,0.4)" }}
          >
            <Sparkles className="w-4 h-4 text-wiq-amber" />
            <div className="flex flex-col">
              <span className="font-orbitron text-[10px] tracking-wider uppercase text-wiq-amber">
                Low Conductivity
              </span>
              <span className="text-[12px] text-wiq-fg">
                Add a pinch of NaCl to speed electrocoagulation
              </span>
            </div>
            <motion.div
              className="absolute bottom-0 left-0 h-0.5 bg-wiq-amber"
              initial={{ width: "100%" }}
              animate={{ width: "0%" }}
              transition={{ duration: 6, ease: "linear" }}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {/* Drain HUD */}
      <AnimatePresence>
        {drainHud && (
          <motion.div
            initial={{ opacity: 0, x: -16 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -16 }}
            className="absolute bottom-4 right-4 md:right-[26rem] z-30 wiq-panel-strong p-3 w-64"
          >
            <div className="flex items-center justify-between mb-2">
              <span className="font-orbitron text-[10px] tracking-wider uppercase text-wiq-cyan">
                Drain Sequence
              </span>
              <span className="text-[10px] font-jetbrains text-wiq-fg-faint">3 / 3</span>
            </div>
            <ol className="flex flex-col gap-2">
              {[
                { label: "Remove plug · gravity drain", duration: 3 },
                { label: "Sludge clearance · turbidity drop", duration: 3 },
                { label: "Open upper outlet · clean drain", duration: 3 },
              ].map((s, i) => {
                const status = i + 1 < drainHud.step ? "done" : i + 1 === drainHud.step ? "active" : "todo"
                return (
                  <li key={i} className="flex items-center gap-2.5">
                    <CountdownDot status={status} duration={s.duration} />
                    <span
                      className={`text-[11px] ${
                        status === "todo" ? "text-wiq-fg-faint" : "text-wiq-fg"
                      }`}
                    >
                      {s.label}
                    </span>
                  </li>
                )
              })}
            </ol>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Classification popup */}
      <AnimatePresence>
        {classificationPopup && (
          <motion.div
            initial={{ opacity: 0, scale: 0.5 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.8 }}
            transition={{ type: "spring", stiffness: 300, damping: 18 }}
            className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-30 wiq-panel-strong p-6 flex flex-col items-center gap-4 pointer-events-none"
            style={{
              boxShadow: `0 0 60px ${BRACKETS[classificationPopup].glow}`,
              borderColor: BRACKETS[classificationPopup].color + "55",
            }}
          >
            <span className="font-orbitron text-[10px] tracking-[0.3em] uppercase text-wiq-fg-dim">
              Classification
            </span>
            <span
              className="font-orbitron text-3xl tracking-[0.2em] uppercase"
              style={{ color: BRACKETS[classificationPopup].color }}
            >
              {BRACKETS[classificationPopup].label}
            </span>
            <span className="text-[12px] text-wiq-fg-dim text-center max-w-[260px]">
              {BRACKETS[classificationPopup].description}
            </span>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] uppercase font-orbitron text-wiq-fg-faint">Score</span>
              <span
                className="font-orbitron text-2xl tabular-nums"
                style={{ color: BRACKETS[classificationPopup].color }}
              >
                <CountUp to={run.efficacy} duration={1500} />
              </span>
              <span className="text-[10px] text-wiq-fg-faint">/100</span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Shortcuts overlay */}
      <AnimatePresence>
        {showShortcuts && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 z-40 bg-[rgba(2,11,20,0.7)] backdrop-blur-sm flex items-center justify-center p-6"
            onClick={() => setShowShortcuts(false)}
          >
            <div className="wiq-panel-strong p-6 max-w-md w-full" onClick={(e) => e.stopPropagation()}>
              <h3 className="font-orbitron text-sm tracking-wider uppercase text-wiq-cyan mb-4">
                Keyboard Shortcuts
              </h3>
              <div className="grid grid-cols-2 gap-2 text-[12px]">
                {[
                  ["R", "Run cycle"],
                  ["D", "Toggle drift sim"],
                  ["T", "Reset tanks"],
                  ["1 / 2 / 3", "Water type"],
                  ["W", "Wireframe"],
                  ["H", "Toggle Matrix tab"],
                  ["← → ↑ ↓", "Orbit camera"],
                  ["?", "This panel"],
                ].map(([k, v]) => (
                  <div key={k} className="flex items-center gap-2">
                    <kbd className="px-1.5 py-0.5 rounded bg-[rgba(0,212,255,0.1)] border border-[var(--wiq-stroke)] font-jetbrains text-[10px] text-wiq-cyan min-w-[3rem] text-center">
                      {k}
                    </kbd>
                    <span className="text-wiq-fg-dim">{v}</span>
                  </div>
                ))}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Scene scale indicator */}
      <div className="absolute bottom-3 left-3 z-10 hidden md:flex items-center gap-1 wiq-panel px-2 py-1">
        <div className="w-10 border-t border-wiq-cyan/60" />
        <span className="font-jetbrains text-[9px] text-wiq-fg-dim">10 cm</span>
      </div>
    </div>
  )
}

/* ---------- Sub-components ---------- */

function Header({
  clock,
  wireframe,
  toggleWireframe,
  soundEnabled,
  toggleSound,
  onShortcuts,
  runPhase,
}: {
  clock: string
  wireframe: boolean
  toggleWireframe: () => void
  soundEnabled: boolean
  toggleSound: () => void
  onShortcuts: () => void
  runPhase: PhaseId
}) {
  return (
    <header className="absolute top-0 left-0 right-0 z-20 flex items-center justify-between px-4 md:px-6 py-3 wiq-panel-strong border-x-0 border-t-0 rounded-none">
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2">
          <Waves className="w-4 h-4 text-wiq-cyan" />
          <span className="font-orbitron tracking-[0.2em] text-sm text-wiq-fg">WATER·IQ</span>
        </div>
        <span className="hidden md:inline text-wiq-fg-faint text-[11px]">/</span>
        <span className="hidden md:inline text-[11px] uppercase tracking-wider text-wiq-fg-dim font-orbitron">
          Greywater Cell · v3
        </span>
      </div>
      <div className="flex items-center gap-2 md:gap-3">
        <div className="hidden md:flex items-center gap-1.5">
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              runPhase === "IDLE" ? "bg-wiq-mint/70" : "bg-wiq-amber"
            } wiq-pulse-dot`}
            style={{ color: runPhase === "IDLE" ? "var(--wiq-mint)" : "var(--wiq-amber)" }}
          />
          <span className="text-[10px] uppercase tracking-wider font-orbitron text-wiq-fg-dim">
            ESP32 · SIM
          </span>
        </div>
        <span className="font-orbitron text-[11px] tracking-wider tabular-nums text-wiq-fg-faint">
          {clock}
        </span>
        <IconBtn label="Wireframe (W)" active={wireframe} onClick={toggleWireframe}>
          <Wrench className="w-3.5 h-3.5" />
        </IconBtn>
        <IconBtn label={soundEnabled ? "Mute" : "Unmute"} active={soundEnabled} onClick={toggleSound}>
          {soundEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
        </IconBtn>
        <IconBtn label="Shortcuts (?)" onClick={onShortcuts}>
          <Keyboard className="w-3.5 h-3.5" />
        </IconBtn>
      </div>
    </header>
  )
}

function IconBtn({
  children,
  onClick,
  active,
  label,
}: {
  children: React.ReactNode
  onClick: () => void
  active?: boolean
  label?: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={`w-7 h-7 inline-flex items-center justify-center rounded-md border transition-colors wiq-shimmer ${
        active
          ? "bg-[rgba(0,212,255,0.16)] border-wiq-cyan/50 text-wiq-cyan"
          : "border-[var(--wiq-stroke)] text-wiq-fg-dim hover:text-wiq-cyan hover:border-wiq-cyan/40"
      }`}
    >
      {children}
    </button>
  )
}

function CountdownDot({
  status,
  duration,
}: {
  status: "todo" | "active" | "done"
  duration: number
}) {
  const r = 7
  const c = 2 * Math.PI * r
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" className="shrink-0">
      <circle cx="9" cy="9" r={r} stroke="rgba(0,212,255,0.15)" strokeWidth="1.4" fill="none" />
      {status === "active" && (
        <motion.circle
          cx="9"
          cy="9"
          r={r}
          stroke="var(--wiq-amber)"
          strokeWidth="1.6"
          fill="none"
          strokeDasharray={c}
          transform="rotate(-90 9 9)"
          initial={{ strokeDashoffset: 0 }}
          animate={{ strokeDashoffset: c }}
          transition={{ duration, ease: "linear" }}
        />
      )}
      <circle
        cx="9"
        cy="9"
        r="2.4"
        fill={
          status === "done" ? "var(--wiq-mint)" : status === "active" ? "var(--wiq-amber)" : "rgba(255,255,255,0.15)"
        }
      />
    </svg>
  )
}

function computeProgress(run: RunState, phaseT: number) {
  const sludge =
    run.phase === "SEPARATING"
      ? phaseT * 0.5
      : run.phase === "CLASSIFYING" || run.phase === "ROUTING"
        ? 0.55
        : run.phase === "DRAINING"
          ? Math.max(0, 0.55 * (1 - phaseT))
          : run.phase === "ELECTROCOAGULATING"
            ? phaseT * 0.2
            : 0
  return { sludge }
}

function formatClock(d: Date) {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/* ---------- Side panel ---------- */

interface SidePanelProps {
  tab: TabId
  setTab: (t: TabId) => void
  waterType: WaterType
  setWaterType: (w: WaterType) => void
  run: RunState
  history: ReturnType<typeof useCycleHistory>
  historyTrails: { ph: number[]; tds: number[]; turbidity: number[]; conductivity: number[] }
  thresholds: Thresholds
  setThresholds: (t: Thresholds) => void
  thresholdsOpen: boolean
  setThresholdsOpen: (o: boolean) => void
  startCycle: () => void
  resetTanks: () => void
  triggerDrift: () => void
  togglePolarity: () => void
  focusStage: (id: string) => void
  ecCurrent: number
  ecStageIndex: number
  tankFills: { a: number; b: number }
  warns: { ph: boolean; tds: boolean; turb: boolean; cond: boolean }
  logs: { t: number; msg: string; tone?: "info" | "warn" | "ok" }[]
  clock: string
  flocPct: number
}

function SidePanel(p: SidePanelProps) {
  return (
    <aside className="absolute top-16 right-2 md:top-16 md:right-4 bottom-2 md:bottom-4 w-[calc(100%-1rem)] md:w-96 z-10 flex flex-col gap-2 wiq-panel-strong p-3 md:p-4 wiq-scroll overflow-y-auto">
      <Tabs tab={p.tab} setTab={p.setTab} />

      {p.tab === "control" && <ControlTab {...p} />}
      {p.tab === "structure" && <StructureTab focusStage={p.focusStage} ecStageIndex={p.ecStageIndex} />}
      {p.tab === "matrix" && <MatrixTab run={p.run} historyTrails={p.historyTrails} flocPct={p.flocPct} ecCurrent={p.ecCurrent} thresholds={p.thresholds} warns={p.warns} />}
      {p.tab === "history" && <HistoryTab history={p.history} />}
      {p.tab === "log" && <LogTab logs={p.logs} />}
    </aside>
  )
}

function Tabs({ tab, setTab }: { tab: TabId; setTab: (t: TabId) => void }) {
  return (
    <div role="tablist" className="flex gap-1 border-b border-[var(--wiq-stroke)] pb-2 overflow-x-auto wiq-scroll">
      {TAB_IDS.map((id) => (
        <button
          key={id}
          role="tab"
          aria-selected={tab === id}
          onClick={() => setTab(id)}
          className={`relative px-2.5 py-1 text-[11px] uppercase tracking-wider font-orbitron transition-colors ${
            tab === id ? "text-wiq-cyan" : "text-wiq-fg-dim hover:text-wiq-fg"
          }`}
        >
          {TAB_LABELS[id]}
          {tab === id && (
            <motion.span
              layoutId="tab-indicator"
              className="absolute -bottom-2 left-0 right-0 h-[2px] bg-wiq-cyan rounded"
              style={{ boxShadow: "0 0 6px var(--wiq-cyan)" }}
            />
          )}
        </button>
      ))}
    </div>
  )
}

function ControlTab(p: SidePanelProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
      className="flex flex-col gap-3"
    >
      <Sec title="Water Profile">
        <div className="grid grid-cols-3 gap-1.5">
          {WATER_TYPES.map((w) => (
            <button
              key={w.id}
              onClick={() => p.setWaterType(w)}
              disabled={p.run.phase !== "IDLE"}
              className={`px-2 py-2 rounded border text-[10px] font-orbitron uppercase tracking-wider transition-all wiq-shimmer ${
                p.waterType.id === w.id
                  ? "bg-[rgba(0,212,255,0.14)] border-wiq-cyan/50 text-wiq-cyan"
                  : "border-[var(--wiq-stroke)] text-wiq-fg-dim hover:text-wiq-fg disabled:opacity-50"
              }`}
            >
              <div className="flex flex-col items-start gap-1">
                <div className="flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full" style={{ background: w.color }} />
                  <span>{w.id}</span>
                </div>
                <span className="text-wiq-fg-faint text-[9px] tracking-normal normal-case">
                  {w.contam < 0.4 ? "Hand wash" : w.contam < 0.7 ? "Laundry" : "Kitchen"}
                </span>
              </div>
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-1.5 mt-1.5">
          <button
            onClick={p.startCycle}
            disabled={p.run.phase !== "IDLE"}
            className="wiq-shimmer flex items-center justify-center gap-1.5 px-3 py-2 rounded bg-[rgba(0,255,157,0.16)] border border-wiq-mint/40 text-wiq-mint font-orbitron text-[11px] tracking-wider uppercase disabled:opacity-50 hover:bg-[rgba(0,255,157,0.24)] transition-colors"
          >
            <Play className="w-3 h-3" /> Run
          </button>
          <button
            onClick={p.resetTanks}
            className="wiq-shimmer flex items-center justify-center gap-1.5 px-3 py-2 rounded border border-[var(--wiq-stroke)] text-wiq-fg-dim font-orbitron text-[11px] tracking-wider uppercase hover:text-wiq-fg hover:border-wiq-cyan/40 transition-colors"
          >
            <RotateCcw className="w-3 h-3" /> Tanks
          </button>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <button
            onClick={p.triggerDrift}
            className="wiq-shimmer text-[10px] py-1.5 rounded border border-[var(--wiq-stroke)] text-wiq-fg-dim hover:text-wiq-amber font-orbitron tracking-wider uppercase"
          >
            Drift Sim {p.run.driftActive ? "ON" : "OFF"}
          </button>
          <button
            onClick={p.togglePolarity}
            className="wiq-shimmer text-[10px] py-1.5 rounded border border-[var(--wiq-stroke)] text-wiq-fg-dim hover:text-wiq-cyan font-orbitron tracking-wider uppercase"
          >
            Polarity ↻ ({p.run.polarityCount})
          </button>
        </div>
      </Sec>

      <Sec title="Storage Tanks">
        <TLvl
          label="Tank A · Clean (Reuse)"
          level={p.tankFills.a}
          color="#00ff9d"
          active={p.run.phase === "ROUTING" && p.run.bracket === "REUSE"}
        />
        <TLvl
          label="Tank B · Treat (Recycle)"
          level={p.tankFills.b}
          color="#ff6040"
          active={p.run.phase === "ROUTING" && p.run.bracket === "RECYCLE"}
        />
      </Sec>

      <Sec
        title="Thresholds"
        right={
          <button
            onClick={() => p.setThresholdsOpen(!p.thresholdsOpen)}
            className="text-[10px] text-wiq-fg-dim hover:text-wiq-cyan inline-flex items-center gap-1"
          >
            <Settings2 className="w-3 h-3" />
            <ChevronDown className={`w-3 h-3 transition-transform ${p.thresholdsOpen ? "rotate-180" : ""}`} />
          </button>
        }
      >
        {p.thresholdsOpen && (
          <div className="flex flex-col gap-2.5">
            <Slider
              label="pH Min"
              value={p.thresholds.phMin}
              min={5}
              max={8}
              step={0.1}
              onChange={(v) => p.setThresholds({ ...p.thresholds, phMin: v })}
            />
            <Slider
              label="pH Max"
              value={p.thresholds.phMax}
              min={7}
              max={10}
              step={0.1}
              onChange={(v) => p.setThresholds({ ...p.thresholds, phMax: v })}
            />
            <Slider
              label="TDS Warning"
              value={p.thresholds.tdsWarning}
              min={200}
              max={1500}
              step={10}
              onChange={(v) => p.setThresholds({ ...p.thresholds, tdsWarning: v })}
              unit="ppm"
            />
            <Slider
              label="Turbidity Alert"
              value={p.thresholds.turbidityAlert}
              min={5}
              max={120}
              step={1}
              onChange={(v) => p.setThresholds({ ...p.thresholds, turbidityAlert: v })}
              unit="NTU"
            />
          </div>
        )}
        {!p.thresholdsOpen && (
          <div className="grid grid-cols-2 gap-1 text-[10px] text-wiq-fg-dim">
            <span>pH {p.thresholds.phMin.toFixed(1)}–{p.thresholds.phMax.toFixed(1)}</span>
            <span>TDS &lt; {p.thresholds.tdsWarning}</span>
            <span>Turb &lt; {p.thresholds.turbidityAlert}</span>
            <span>Cond &gt; 200µS</span>
          </div>
        )}
      </Sec>
    </motion.div>
  )
}

function StructureTab({
  focusStage,
  ecStageIndex,
}: {
  focusStage: (id: string) => void
  ecStageIndex: number
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
      className="flex flex-col gap-3"
    >
      <Sec title="Tank Structure (top → bottom)">
        <ol className="flex flex-col">
          {TANK_STRUCTURE.map((s, i) => (
            <li key={s.id}>
              <button
                onClick={() => focusStage(s.id)}
                className="w-full text-left flex items-start gap-2 py-1.5 px-1 rounded hover:bg-[rgba(0,212,255,0.06)] transition-colors group"
              >
                <span className="text-[9px] font-jetbrains text-wiq-fg-faint w-4 mt-0.5">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <div className="flex-1 min-w-0">
                  <div className="text-[11px] font-orbitron tracking-wider text-wiq-fg group-hover:text-wiq-cyan">
                    {s.label}
                  </div>
                  <div className="text-[10px] text-wiq-fg-dim">{s.detail}</div>
                </div>
              </button>
            </li>
          ))}
        </ol>
      </Sec>

      <Sec title="ESP32 Sequence">
        <Timeline
          steps={EC_STAGES.map((s) => ({ id: s.id, label: s.label, detail: s.detail }))}
          activeIndex={ecStageIndex}
        />
      </Sec>
    </motion.div>
  )
}

function MatrixTab({
  run,
  historyTrails,
  flocPct,
  ecCurrent,
  thresholds,
  warns,
}: {
  run: RunState
  historyTrails: { ph: number[]; tds: number[]; turbidity: number[]; conductivity: number[] }
  flocPct: number
  ecCurrent: number
  thresholds: Thresholds
  warns: { ph: boolean; tds: boolean; turb: boolean; cond: boolean }
}) {
  const lamellaColor =
    run.lamellaEff > 90 ? "#00ff9d" : run.lamellaEff > 70 ? "#ffdb58" : "#ff3f5a"
  return (
    <motion.div
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
      className="flex flex-col gap-3"
    >
      <Sec title="Sensors · Live">
        <SRow
          label="pH"
          value={run.current.ph.toFixed(2)}
          unit=""
          bar={Math.min(1, Math.abs(run.current.ph - 7) / 3)}
          warn={warns.ph}
          history={historyTrails.ph}
        />
        <SRow
          label="TDS"
          value={run.current.tds.toFixed(0)}
          unit="ppm"
          bar={Math.min(1, run.current.tds / thresholds.tdsWarning)}
          warn={warns.tds}
          history={historyTrails.tds}
        />
        <SRow
          label="Turbidity"
          value={run.current.turbidity.toFixed(1)}
          unit="NTU"
          bar={Math.min(1, run.current.turbidity / thresholds.turbidityAlert)}
          warn={warns.turb}
          history={historyTrails.turbidity}
        />
        <SRow
          label="Conductivity"
          value={run.current.conductivity.toFixed(0)}
          unit="µS/cm"
          bar={Math.min(1, run.current.conductivity / 800)}
          warn={warns.cond}
          history={historyTrails.conductivity}
        />
      </Sec>

      <Sec title="Electrocoagulation">
        <div className="grid grid-cols-2 gap-2">
          <div className="flex flex-col items-center wiq-panel p-2">
            <GaugeArc value={ecCurrent * 4} max={10} label="Current · A" color="var(--wiq-cyan)" size={86} />
            <span className="text-[9px] text-wiq-fg-faint mt-1">12V DC bus</span>
          </div>
          <div className="flex flex-col gap-2 wiq-panel p-2">
            <div>
              <div className="flex items-center justify-between text-[10px] uppercase tracking-wider font-orbitron text-wiq-fg-dim">
                <span>Floc Formation</span>
                <span className="font-jetbrains tabular-nums text-wiq-fg">
                  {flocPct.toFixed(0)}%
                </span>
              </div>
              <div className="mt-1 h-1.5 rounded bg-[rgba(0,212,255,0.1)] overflow-hidden">
                <motion.div
                  className="h-full"
                  style={{
                    background:
                      flocPct < 30
                        ? "rgba(220,240,255,0.4)"
                        : flocPct < 70
                          ? "var(--wiq-amber)"
                          : "var(--wiq-mint)",
                  }}
                  animate={{ width: `${flocPct}%` }}
                  transition={{ duration: 0.4 }}
                />
              </div>
              <div className="text-[9px] text-wiq-fg-faint mt-1">Al(OH)₃ nucleation</div>
            </div>
            <div className="text-[10px] text-wiq-fg-dim">
              Reversals: <span className="font-jetbrains text-wiq-fg">{run.polarityCount}</span>
              {run.polarityCount > 0 && run.polarityCount % 3 === 0 && (
                <span className="ml-2 text-wiq-mint">✓ Passivation cleared</span>
              )}
              {run.polarityCount > 20 && (
                <div className="text-wiq-amber mt-1">⚠ Replace electrodes soon</div>
              )}
            </div>
          </div>
        </div>
      </Sec>

      <Sec title="Lamella V-Settler">
        <div className="flex items-center gap-3 p-2">
          <GaugeArc value={run.lamellaEff} max={100} label="η · %" color={lamellaColor} size={86} />
          <div className="flex-1 flex flex-col gap-1 text-[11px]">
            <span className="font-orbitron uppercase tracking-wider text-wiq-fg-dim text-[10px]">
              V-Settler · 45° + 10° + 45°
            </span>
            <span className="text-wiq-fg-dim">
              Stokes settling against {(run.current.turbidity).toFixed(1)} NTU influent.
            </span>
          </div>
        </div>
      </Sec>
    </motion.div>
  )
}

function HistoryTab({ history }: { history: ReturnType<typeof useCycleHistory> }) {
  const [sortKey, setSortKey] = useState<"timestamp" | "efficiency" | "lamellaEff">("timestamp")
  const [sortAsc, setSortAsc] = useState(false)

  const sorted = useMemo(() => {
    const arr = [...history.records]
    arr.sort((a, b) => {
      const k = sortKey
      const va = a[k]
      const vb = b[k]
      const cmp = (va as number) - (vb as number)
      return sortAsc ? cmp : -cmp
    })
    return arr
  }, [history.records, sortKey, sortAsc])

  const summary = useMemo(() => {
    if (history.records.length === 0) return null
    const reuse = history.records.filter((r) => r.bracket === "REUSE").length
    const recycle = history.records.filter((r) => r.bracket === "RECYCLE").length
    const reject = history.records.filter((r) => r.bracket === "REJECT").length
    const avgEff =
      history.records.reduce((s, r) => s + r.efficiency, 0) / history.records.length
    return { reuse, recycle, reject, avgEff }
  }, [history.records])

  const click = (k: typeof sortKey) => {
    if (sortKey === k) setSortAsc((a) => !a)
    else {
      setSortKey(k)
      setSortAsc(false)
    }
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
      className="flex flex-col gap-3"
    >
      <Sec
        title={`Cycle History (${history.records.length})`}
        right={
          <div className="flex items-center gap-1">
            <button
              onClick={history.exportCSV}
              disabled={history.records.length === 0}
              className="text-[10px] inline-flex items-center gap-1 px-1.5 py-1 rounded border border-[var(--wiq-stroke)] text-wiq-fg-dim hover:text-wiq-cyan disabled:opacity-30"
            >
              <Download className="w-3 h-3" /> CSV
            </button>
            <button
              onClick={history.exportJSON}
              disabled={history.records.length === 0}
              className="text-[10px] inline-flex items-center gap-1 px-1.5 py-1 rounded border border-[var(--wiq-stroke)] text-wiq-fg-dim hover:text-wiq-cyan disabled:opacity-30"
            >
              <FileJson className="w-3 h-3" /> JSON
            </button>
          </div>
        }
      >
        {history.records.length === 0 ? (
          <div className="text-[11px] text-wiq-fg-faint italic py-4 text-center">
            No cycles run yet — press R to start the first.
          </div>
        ) : (
          <div className="flex flex-col">
            <div className="grid grid-cols-[auto_1fr_auto_auto] gap-2 text-[9px] uppercase tracking-wider font-orbitron text-wiq-fg-faint pb-1 border-b border-[var(--wiq-stroke)]">
              <button onClick={() => click("timestamp")} className="text-left hover:text-wiq-cyan">
                When
              </button>
              <span>Bracket</span>
              <button onClick={() => click("efficiency")} className="hover:text-wiq-cyan">
                Score
              </button>
              <button onClick={() => click("lamellaEff")} className="hover:text-wiq-cyan">
                η
              </button>
            </div>
            <div className="max-h-[260px] overflow-y-auto wiq-scroll">
              {sorted.map((r, i) => (
                <div
                  key={r.id}
                  className={`grid grid-cols-[auto_1fr_auto_auto] gap-2 items-center py-1.5 text-[11px] ${
                    i % 2 === 0 ? "bg-[rgba(0,212,255,0.025)]" : ""
                  }`}
                >
                  <span className="font-jetbrains tabular-nums text-wiq-fg-dim text-[10px]">
                    {new Date(r.timestamp).toLocaleTimeString()}
                  </span>
                  <BracketBadge bracket={BRACKETS[r.bracket]} small />
                  <span
                    className="font-jetbrains tabular-nums"
                    style={{ color: BRACKETS[r.bracket].color }}
                  >
                    {r.efficiency.toFixed(0)}
                  </span>
                  <span className="font-jetbrains tabular-nums text-wiq-fg-dim">
                    {r.lamellaEff.toFixed(0)}%
                  </span>
                </div>
              ))}
            </div>
            {summary && (
              <div className="mt-2 pt-2 border-t border-[var(--wiq-stroke)] grid grid-cols-4 gap-1 text-[10px]">
                <div>
                  <div className="text-wiq-fg-faint">Reuse</div>
                  <div className="font-jetbrains text-wiq-mint">{summary.reuse}</div>
                </div>
                <div>
                  <div className="text-wiq-fg-faint">Recycle</div>
                  <div className="font-jetbrains text-wiq-amber">{summary.recycle}</div>
                </div>
                <div>
                  <div className="text-wiq-fg-faint">Reject</div>
                  <div className="font-jetbrains text-wiq-coral">{summary.reject}</div>
                </div>
                <div>
                  <div className="text-wiq-fg-faint">Avg η</div>
                  <div className="font-jetbrains text-wiq-fg">{summary.avgEff.toFixed(0)}</div>
                </div>
              </div>
            )}
          </div>
        )}
      </Sec>
    </motion.div>
  )
}

function LogTab({
  logs,
}: {
  logs: { t: number; msg: string; tone?: "info" | "warn" | "ok" }[]
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
      className="flex flex-col gap-3"
    >
      <Sec title="Event Log">
        <div className="flex flex-col gap-1 max-h-[420px] overflow-y-auto wiq-scroll font-jetbrains text-[11px]">
          {logs.slice().reverse().map((l, i) => (
            <div key={i} className="flex items-start gap-2 py-0.5">
              <span className="text-wiq-fg-faint shrink-0 text-[10px]">
                {new Date(l.t).toLocaleTimeString()}
              </span>
              <span
                className={`shrink-0 w-1 h-1 mt-1.5 rounded-full ${
                  l.tone === "warn"
                    ? "bg-wiq-amber"
                    : l.tone === "ok"
                      ? "bg-wiq-mint"
                      : "bg-wiq-cyan"
                }`}
              />
              <span
                className={
                  l.tone === "warn"
                    ? "text-wiq-amber"
                    : l.tone === "ok"
                      ? "text-wiq-mint"
                      : "text-wiq-fg"
                }
              >
                {l.msg}
              </span>
            </div>
          ))}
        </div>
      </Sec>
    </motion.div>
  )
}
