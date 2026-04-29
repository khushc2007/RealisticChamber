// WATER·IQ shared constants

export type PhaseId =
  | "IDLE"
  | "FILLING"
  | "SWIRLING"
  | "ELECTROCOAGULATING"
  | "GATE_OPEN"
  | "SEPARATING"
  | "CLASSIFYING"
  | "ROUTING"
  | "DRAINING"

export type WaterTypeId = "LIGHT" | "MEDIUM" | "HEAVY"

export type BracketId = "REUSE" | "RECYCLE" | "REJECT"

export interface WaterType {
  id: WaterTypeId
  label: string
  contam: number // 0..1
  ph: number
  tds: number
  turb: number
  conductivity: number // µS/cm baseline
  color: string
}

export const WATER_TYPES: WaterType[] = [
  {
    id: "LIGHT",
    label: "Light Grey",
    contam: 0.22,
    ph: 7.4,
    tds: 380,
    turb: 12,
    conductivity: 220,
    color: "#7fdfff",
  },
  {
    id: "MEDIUM",
    label: "Medium Grey",
    contam: 0.55,
    ph: 7.9,
    tds: 720,
    turb: 48,
    conductivity: 410,
    color: "#ffdb58",
  },
  {
    id: "HEAVY",
    label: "Heavy Grey",
    contam: 0.88,
    ph: 8.4,
    tds: 1240,
    turb: 110,
    conductivity: 720,
    color: "#ff6a3d",
  },
]

export interface ECStage {
  id: string
  label: string
  detail: string
}

export const EC_STAGES: ECStage[] = [
  { id: "fill", label: "1. Fill", detail: "Inlet open · propeller priming" },
  { id: "swirl", label: "2. Vortex", detail: "Rankine swirl · contaminant uplift" },
  { id: "ec", label: "3. Electrocoagulation", detail: "Al³⁺ release · floc nucleation" },
  { id: "gate", label: "4. Gate", detail: "Servo opens · stratified release" },
  { id: "lamella", label: "5. Lamella", detail: "V-strip settling · 55° plates" },
  { id: "classify", label: "6. Classify", detail: "Sensor pod · bracket decision" },
  { id: "route", label: "7. Route", detail: "Tank A clean · Tank B treat" },
  { id: "drain", label: "8. Drain", detail: "Sludge cone · plug release" },
]

export interface TankStage {
  id: string
  label: string
  yNorm: number // 0=bottom, 1=top
  detail: string
}

export const TANK_STRUCTURE: TankStage[] = [
  { id: "lid", label: "Lid · Inlet", yNorm: 1.0, detail: "Aluminium lid · M4 bolts · vent port" },
  { id: "prop", label: "Propeller", yNorm: 0.86, detail: "4-blade · 12° pitch · 120 RPM peak" },
  { id: "ec", label: "EC Stack", yNorm: 0.62, detail: "6 anodised discs · alternating polarity" },
  { id: "gate", label: "Timed Gate", yNorm: 0.4, detail: "Servo disc · 0.45 rad rotation" },
  { id: "sensor", label: "Sensor Pod", yNorm: 0.22, detail: "5 probes · pH · TDS · turbidity" },
  { id: "lamella", label: "V-Lamella", yNorm: 0.05, detail: "Acrylic strips · 55° · 45+10+45" },
  { id: "cone", label: "Collection Cone", yNorm: -0.18, detail: "Sludge ribbon · drain plug" },
]

export interface Bracket {
  id: BracketId
  label: string
  color: string
  glow: string
  description: string
  routeTo: "TANK_A" | "TANK_B" | "DUMP"
}

export const BRACKETS: Record<BracketId, Bracket> = {
  REUSE: {
    id: "REUSE",
    label: "REUSE",
    color: "#00ff9d",
    glow: "rgba(0,255,157,0.4)",
    description: "Clean enough for irrigation · Tank A",
    routeTo: "TANK_A",
  },
  RECYCLE: {
    id: "RECYCLE",
    label: "RECYCLE",
    color: "#ffdb58",
    glow: "rgba(255,219,88,0.4)",
    description: "Needs treatment loop · Tank B",
    routeTo: "TANK_B",
  },
  REJECT: {
    id: "REJECT",
    label: "REJECT",
    color: "#ff3f5a",
    glow: "rgba(255,63,90,0.4)",
    description: "Discharge to municipal · purge",
    routeTo: "DUMP",
  },
}

export interface CameraPreset {
  id: string
  label: string
  position: [number, number, number]
  target: [number, number, number]
  fov: number
}

export const CAMERA_PRESETS: Record<string, CameraPreset> = {
  OVERVIEW: { id: "OVERVIEW", label: "Overview", position: [0, 0.3, 2.2], target: [0, 0, 0], fov: 45 },
  EC_CLOSEUP: { id: "EC_CLOSEUP", label: "EC Stack", position: [0.5, 0.15, 0.8], target: [0, 0.1, 0], fov: 35 },
  LAMELLA_CLOSEUP: {
    id: "LAMELLA_CLOSEUP",
    label: "Lamella",
    position: [0.4, -0.15, 0.7],
    target: [0, -0.2, 0],
    fov: 30,
  },
  COLLECTION_CLOSEUP: {
    id: "COLLECTION_CLOSEUP",
    label: "Collection",
    position: [0.3, -0.5, 0.7],
    target: [0, -0.45, 0],
    fov: 32,
  },
  TANK_A: { id: "TANK_A", label: "Tank A", position: [-1.0, 0, 1.0], target: [-0.7, 0, 0], fov: 40 },
  TANK_B: { id: "TANK_B", label: "Tank B", position: [1.0, 0, 1.0], target: [0.7, 0, 0], fov: 40 },
}

export const PHASE_LABEL: Record<PhaseId, string> = {
  IDLE: "Idle",
  FILLING: "Filling",
  SWIRLING: "Swirling",
  ELECTROCOAGULATING: "Electrocoagulating",
  GATE_OPEN: "Gate Opening",
  SEPARATING: "Separating",
  CLASSIFYING: "Classifying",
  ROUTING: "Routing",
  DRAINING: "Draining",
}

export const PHASE_DURATION_MS: Record<PhaseId, number> = {
  IDLE: 0,
  FILLING: 4000,
  SWIRLING: 3000,
  ELECTROCOAGULATING: 6000,
  GATE_OPEN: 1200,
  SEPARATING: 6000,
  CLASSIFYING: 2500,
  ROUTING: 3500,
  DRAINING: 8000,
}

// Tank dimensions (world units, ~meters)
export const TANK = {
  CHAM_R: 0.18,
  H: 1.05,
  HALF_H: 0.525,
} as const

// ─────────────────────────────────────────────────────────────
// CENTRAL WATER / FLOW TUNING — single source of truth.
// All swirl, propeller, vortex, and contamination response
// parameters live here. Do NOT scatter magic numbers in scene.
// ─────────────────────────────────────────────────────────────
export const WATER_CONTROL = {
  // Inertia: smaller = more sluggish ramp (gradual accel/decel).
  swirlLerp: 0.018,
  contamLerp: 0.04,
  cleanLerp: 0.04,

  // Phase target swirl strengths (0..1).
  swirlTargets: {
    IDLE: 0,
    FILLING: 0.18,
    SWIRLING: 1.0,
    ELECTROCOAGULATING: 0.42,
    GATE_OPEN: 0.30,
    SEPARATING: 0.10,
    CLASSIFYING: 0.06,
    ROUTING: 0.04,
    DRAINING: 0.16,
  } as Record<PhaseId, number>,

  // Propeller RPM peaks per phase (deg/s = rpm * 6).
  propellerRPM: {
    IDLE: 0,
    FILLING: 90,
    SWIRLING: 220,
    ELECTROCOAGULATING: 60,
    GATE_OPEN: 40,
    SEPARATING: 0,
    CLASSIFYING: 0,
    ROUTING: 0,
    DRAINING: 80,
  } as Record<PhaseId, number>,

  // Vortex shape.
  vortexCoreRatio: 0.35, // fraction of CHAM_R that acts as solid-body core
  vortexDipDepth: 0.045, // surface dip at center (m) when swirl=1
  vortexHelixAmp: 0.012, // helical surface wave amplitude
  vortexAzimuthRate: 1.6, // rad/s outer rotation at swirl=1
  vortexCoreRate: 2.4, // rad/s inner core (faster, like Rankine)

  // Layered surface motion.
  surfaceWaveAmp: 0.0028,
  depthWaveAmp: 0.0018,

  // Visual restraint (Item 2 — no artificial glow).
  bloomStrength: 0.18,
  bloomThreshold: 0.95,
  bloomRadius: 0.35,
  envMapIntensity: 0.55,
  probeEmissiveMax: 0.08,
  ecDiscEmissiveMax: 0.20,
  fresnelStrength: 0.18,
} as const

export const COLORS = {
  bg: "#020b14",
  bg2: "#071624",
  cyan: "#00d4ff",
  mint: "#00ff9d",
  amber: "#ffdb58",
  coral: "#ff3f5a",
  violet: "#8b5cf6",
} as const
