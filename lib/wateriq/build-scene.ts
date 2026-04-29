/* eslint-disable @typescript-eslint/no-explicit-any */
import * as THREE from "three"
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js"
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js"
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js"
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js"
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js"
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js"

import { CAMERA_PRESETS, TANK, WATER_CONTROL, type PhaseId, type WaterType } from "./constants"

export interface SceneSimState {
  phase: PhaseId
  phaseT: number // 0..1 in current phase
  waterType: WaterType
  contam: number // 0..1 (effective contamination, lerps as treatment progresses)
  cleanliness: number // 0..1 (rises during EC + lamella)
  ecActive: boolean
  gateOpen: boolean
  sludgeLevel: number // 0..1
  oilPresent: boolean
  oilThickness: number
  routing: "NONE" | "TANK_A" | "TANK_B" | "DUMP"
  tankAFill: number
  tankBFill: number
  drainPlugOpen: boolean
  separatingT: number // seconds inside SEPARATING phase
  classifyingT: number
}

export interface SceneController {
  dispose(): void
  resize(w: number, h: number): void
  update(dt: number, t: number, sim: SceneSimState): void
  snapToCamera(presetId: keyof typeof CAMERA_PRESETS): void
  setWireframe(on: boolean): void
  orbit(deltaAz: number, deltaPolar: number): void
  ripple(strength: number): void
  pickStage(clientX: number, clientY: number): string | null
  domElement: HTMLCanvasElement
}

const POSITIVE_DISC = [0, 2, 4]
const DISC_COUNT = 6

interface BuildOpts {
  isMobile: boolean
}

export function buildScene(container: HTMLDivElement, opts: BuildOpts): SceneController {
  const width = container.clientWidth
  const height = container.clientHeight

  // ---------- Renderer ----------
  const renderer = new THREE.WebGLRenderer({
    antialias: !opts.isMobile,
    powerPreference: "high-performance",
    logarithmicDepthBuffer: true,
    alpha: true,
  })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, opts.isMobile ? 1.5 : 2))
  renderer.setSize(width, height)
  renderer.setClearColor(0x020b14, 1)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.2
  renderer.shadowMap.enabled = !opts.isMobile
  renderer.shadowMap.type = THREE.PCFSoftShadowMap
  renderer.outputColorSpace = THREE.SRGBColorSpace
  container.appendChild(renderer.domElement)

  // ---------- Scene + Camera ----------
  const scene = new THREE.Scene()
  scene.background = null

  const camera = new THREE.PerspectiveCamera(45, width / height, 0.05, 50)
  const op = CAMERA_PRESETS.OVERVIEW
  camera.position.set(...op.position)

  const controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = true
  controls.dampingFactor = 0.08
  controls.enablePan = false
  controls.minDistance = 0.6
  controls.maxDistance = 4
  controls.target.set(...op.target)
  controls.update()

  // ---------- IBL via PMREM ----------
  const pmrem = new THREE.PMREMGenerator(renderer)
  pmrem.compileEquirectangularShader()
  const envTex = createStudioEnv(pmrem)
  scene.environment = envTex
  scene.environmentIntensity = 0.4

  // ---------- Lighting ----------
  const keyLight = new THREE.DirectionalLight(0xfff5e8, 1.8)
  keyLight.position.set(3, 5, 4)
  keyLight.castShadow = !opts.isMobile
  keyLight.shadow.mapSize.set(opts.isMobile ? 1024 : 2048, opts.isMobile ? 1024 : 2048)
  keyLight.shadow.camera.near = 0.1
  keyLight.shadow.camera.far = 12
  keyLight.shadow.camera.left = -1.2
  keyLight.shadow.camera.right = 1.2
  keyLight.shadow.camera.top = 1.5
  keyLight.shadow.camera.bottom = -1.5
  keyLight.shadow.bias = -0.0008
  scene.add(keyLight)

  const fillLight = new THREE.DirectionalLight(0xa8c8e8, 0.45)
  fillLight.position.set(-2, 2, -3)
  scene.add(fillLight)

  const rimLight = new THREE.DirectionalLight(0xe8f8ff, 0.18)
  rimLight.position.set(0, -1, -4)
  scene.add(rimLight)

  const ecLight = new THREE.PointLight(0xffdb58, 0, 1.6, 2)
  ecLight.position.set(0, 0.05, 0)
  scene.add(ecLight)

  const lamellaLight = new THREE.PointLight(0x00ffcc, 0, 1.0, 2)
  lamellaLight.position.set(0, -0.25, 0)
  scene.add(lamellaLight)

  const sensorLight = new THREE.PointLight(0xffffff, 0.3, 0.4, 2)
  sensorLight.position.set(0.04, -0.15, 0.06)
  scene.add(sensorLight)

  const tankALight = new THREE.PointLight(0x40ff80, 0, 0.8, 2)
  tankALight.position.set(-0.7, 0, 0)
  scene.add(tankALight)

  const tankBLight = new THREE.PointLight(0xff6040, 0, 0.8, 2)
  tankBLight.position.set(0.7, 0, 0)
  scene.add(tankBLight)

  // ---------- Studio floor + backdrop ----------
  const floorGeo = new THREE.CircleGeometry(6, 64)
  const floorMat = new THREE.MeshStandardMaterial({
    color: 0x06121e,
    roughness: 0.85,
    metalness: 0.1,
  })
  const floor = new THREE.Mesh(floorGeo, floorMat)
  floor.rotation.x = -Math.PI / 2
  floor.position.y = -TANK.HALF_H - 0.18
  floor.receiveShadow = !opts.isMobile
  scene.add(floor)

  // Subtle floor grid lines
  const grid = new THREE.GridHelper(4, 32, 0x113344, 0x0a1f33)
  grid.position.y = -TANK.HALF_H - 0.179
  ;(grid.material as THREE.Material).transparent = true
  ;(grid.material as THREE.Material).opacity = 0.35
  scene.add(grid)

  // ── Realistic low-poly utility building beside the system (Item 3) ──
  // Neutral concrete + steel tones, no glow, real proportions.
  // Reuses one wall material and one window material.
  const buildingGroup = new THREE.Group()
  buildingGroup.position.set(-1.45, -TANK.HALF_H, -0.6)
  scene.add(buildingGroup)

  const concreteMat = new THREE.MeshStandardMaterial({
    color: 0x394149,
    roughness: 0.92,
    metalness: 0.04,
  })
  const trimMat = new THREE.MeshStandardMaterial({
    color: 0x2a2f35,
    roughness: 0.78,
    metalness: 0.18,
  })
  const windowMat = new THREE.MeshStandardMaterial({
    color: 0x6e8290,
    roughness: 0.32,
    metalness: 0.6,
    envMapIntensity: 0.5,
  })

  // Main block (3 storeys, narrow footprint).
  const mainBlock = new THREE.Mesh(new THREE.BoxGeometry(0.78, 0.95, 0.46), concreteMat)
  mainBlock.position.set(0, 0.475, 0)
  mainBlock.castShadow = !opts.isMobile
  mainBlock.receiveShadow = !opts.isMobile
  buildingGroup.add(mainBlock)

  // Slimmer service tower.
  const tower = new THREE.Mesh(new THREE.BoxGeometry(0.30, 1.18, 0.30), concreteMat)
  tower.position.set(-0.36, 0.59, -0.05)
  tower.castShadow = !opts.isMobile
  buildingGroup.add(tower)

  // Roof slab.
  const roof = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.04, 0.50), trimMat)
  roof.position.set(0, 0.97, 0)
  buildingGroup.add(roof)

  // Window grid on the front face — 3 rows × 3 columns, low-poly.
  const winGeo = new THREE.PlaneGeometry(0.14, 0.18)
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      const win = new THREE.Mesh(winGeo, windowMat)
      win.position.set(-0.26 + col * 0.26, 0.18 + row * 0.28, 0.231)
      buildingGroup.add(win)
    }
  }
  // Tower window strip.
  for (let row = 0; row < 4; row++) {
    const win = new THREE.Mesh(new THREE.PlaneGeometry(0.14, 0.10), windowMat)
    win.position.set(-0.36, 0.18 + row * 0.24, 0.101)
    buildingGroup.add(win)
  }
  // Door.
  const door = new THREE.Mesh(new THREE.PlaneGeometry(0.12, 0.20), trimMat)
  door.position.set(0.20, 0.10, 0.231)
  buildingGroup.add(door)

  // Rooftop AC unit + railing posts (silhouette detail).
  const ac = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.07, 0.14), trimMat)
  ac.position.set(0.18, 1.025, 0.05)
  buildingGroup.add(ac)
  for (let i = 0; i < 5; i++) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.06, 0.012), trimMat)
    post.position.set(-0.36 + i * 0.18, 1.02, 0.22)
    buildingGroup.add(post)
  }
  // Drain pipe linking building to chamber (visual context only).
  const pipeCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.40, 0.10, 0.10),
    new THREE.Vector3(0.65, 0.04, 0.05),
    new THREE.Vector3(0.95, 0.06, 0.18),
    new THREE.Vector3(1.20, TANK.HALF_H * 0.5, 0.40),
  ])
  const drainPipe = new THREE.Mesh(
    new THREE.TubeGeometry(pipeCurve, 24, 0.014, 8, false),
    new THREE.MeshStandardMaterial({ color: 0x6a727a, metalness: 0.7, roughness: 0.4 }),
  )
  buildingGroup.add(drainPipe)
  // ── End building ─────────────────────────────────────────────

  // ---------- Tank assembly ----------
  const tankGroup = new THREE.Group()
  scene.add(tankGroup)

  const glassMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0xeaf4ff),
    transmission: 0.92,
    thickness: 0.008,
    roughness: 0.04,
    metalness: 0,
    ior: 1.49,
    attenuationColor: new THREE.Color(0.82, 0.95, 1.0),
    attenuationDistance: 0.3,
    side: THREE.DoubleSide,
    transparent: true,
    envMapIntensity: WATER_CONTROL.envMapIntensity,
  })

  const innerGlassMat = glassMat.clone()
  innerGlassMat.attenuationDistance = 0.15

  const outerShell = new THREE.Mesh(
    new THREE.CylinderGeometry(TANK.CHAM_R, TANK.CHAM_R, TANK.H, 64, 1, true),
    glassMat,
  )
  tankGroup.add(outerShell)

  const innerShell = new THREE.Mesh(
    new THREE.CylinderGeometry(TANK.CHAM_R * 0.97, TANK.CHAM_R * 0.97, TANK.H, 64, 1, true),
    innerGlassMat,
  )
  tankGroup.add(innerShell)

  // Top + bottom rims (brushed aluminum)
  const rimMat = new THREE.MeshStandardMaterial({
    color: 0xa8b8c8,
    metalness: 0.95,
    roughness: 0.2,
  })
  const topRim = new THREE.Mesh(new THREE.TorusGeometry(TANK.CHAM_R, 0.006, 8, 64), rimMat)
  topRim.rotation.x = Math.PI / 2
  topRim.position.y = TANK.HALF_H
  tankGroup.add(topRim)

  const bottomRim = topRim.clone()
  bottomRim.position.y = -TANK.HALF_H
  tankGroup.add(bottomRim)

  // Conical bottom
  const coneGeo = new THREE.CylinderGeometry(0.12, TANK.CHAM_R * 0.97, 0.18, 64, 1, true)
  const cone = new THREE.Mesh(coneGeo, glassMat)
  cone.position.y = -TANK.HALF_H - 0.09
  tankGroup.add(cone)

  // Drain nozzle
  const drainNozzle = new THREE.Mesh(
    new THREE.CylinderGeometry(0.015, 0.025, 0.04, 16),
    new THREE.MeshStandardMaterial({ color: 0x9aa4ae, metalness: 0.9, roughness: 0.25 }),
  )
  drainNozzle.position.y = -TANK.HALF_H - 0.2
  tankGroup.add(drainNozzle)

  // Drain plug (rubber)
  const drainPlug = new THREE.Mesh(
    new THREE.CylinderGeometry(0.014, 0.014, 0.012, 16),
    new THREE.MeshStandardMaterial({ color: 0x101418, roughness: 0.95, metalness: 0 }),
  )
  drainPlug.position.y = -TANK.HALF_H - 0.21
  tankGroup.add(drainPlug)

  // Lid
  const lidMat = new THREE.MeshStandardMaterial({ color: 0xc0c8d2, metalness: 0.9, roughness: 0.25 })
  const lid = new THREE.Mesh(
    new THREE.CylinderGeometry(TANK.CHAM_R + 0.005, TANK.CHAM_R + 0.005, 0.012, 64),
    lidMat,
  )
  lid.position.y = TANK.HALF_H + 0.006
  tankGroup.add(lid)

  // Inlet port
  const inletMat = new THREE.MeshStandardMaterial({ color: 0x8a929a, metalness: 0.95, roughness: 0.18 })
  const inlet = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.06, 16), inletMat)
  inlet.position.set(TANK.CHAM_R * 0.4, TANK.HALF_H + 0.04, 0)
  tankGroup.add(inlet)
  const inletRing = new THREE.Mesh(new THREE.TorusGeometry(0.025, 0.004, 8, 24), inletMat)
  inletRing.position.set(TANK.CHAM_R * 0.4, TANK.HALF_H + 0.07, 0)
  inletRing.rotation.x = Math.PI / 2
  tankGroup.add(inletRing)

  // Vent
  const vent = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.04, 12), inletMat)
  vent.position.set(-TANK.CHAM_R * 0.4, TANK.HALF_H + 0.03, 0)
  tankGroup.add(vent)

  // Lid bolts
  const boltMat = new THREE.MeshStandardMaterial({ color: 0x2a3340, metalness: 0.85, roughness: 0.45 })
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2
    const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.006, 6), boltMat)
    bolt.position.set(Math.cos(a) * (TANK.CHAM_R - 0.012), TANK.HALF_H + 0.013, Math.sin(a) * (TANK.CHAM_R - 0.012))
    tankGroup.add(bolt)
  }

  // 6 structural rings
  const structRingMat = new THREE.MeshStandardMaterial({
    color: 0x3a4a5a,
    metalness: 0.85,
    roughness: 0.3,
  })
  for (let i = 0; i < 6; i++) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(TANK.CHAM_R + 0.006, 0.007, 8, 64), structRingMat)
    ring.rotation.x = Math.PI / 2
    ring.position.y = THREE.MathUtils.lerp(-TANK.HALF_H + 0.04, TANK.HALF_H - 0.04, i / 5)
    ring.castShadow = !opts.isMobile
    tankGroup.add(ring)
  }

  // ---------- Internal stages ----------
  const stagesGroup = new THREE.Group()
  scene.add(stagesGroup)

  // Propeller zone (top)
  const propY = TANK.HALF_H * 0.86
  const propMat = new THREE.MeshStandardMaterial({ color: 0xd4dce4, metalness: 0.95, roughness: 0.08 })
  const motorMat = new THREE.MeshStandardMaterial({ color: 0xa8b0b8, metalness: 0.9, roughness: 0.35 })

  const motorHousing = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.05, 16), motorMat)
  motorHousing.rotation.z = Math.PI / 2
  motorHousing.position.set(TANK.CHAM_R + 0.005, propY, 0)
  stagesGroup.add(motorHousing)

  const motorShaft = new THREE.Mesh(
    new THREE.CylinderGeometry(0.005, 0.005, TANK.CHAM_R * 1.9, 8),
    new THREE.MeshStandardMaterial({ color: 0xe0e6ec, metalness: 1.0, roughness: 0.05 }),
  )
  motorShaft.rotation.z = Math.PI / 2
  motorShaft.position.y = propY
  stagesGroup.add(motorShaft)

  const propGroup = new THREE.Group()
  propGroup.position.y = propY
  stagesGroup.add(propGroup)
  for (let b = 0; b < 4; b++) {
    const blade = new THREE.Mesh(new THREE.PlaneGeometry(0.06, 0.025, 4, 2), propMat)
    const a = (b / 4) * Math.PI * 2
    blade.position.set(Math.cos(a) * 0.02, 0, Math.sin(a) * 0.02)
    blade.rotation.y = a
    blade.rotation.x = THREE.MathUtils.degToRad(12)
    propGroup.add(blade)
  }
  // Hub
  const hub = new THREE.Mesh(
    new THREE.CylinderGeometry(0.012, 0.012, 0.012, 12),
    new THREE.MeshStandardMaterial({ color: 0xb8c0c8, metalness: 0.9, roughness: 0.2 }),
  )
  hub.rotation.x = Math.PI / 2
  propGroup.add(hub)

  // Perforated flow disc
  const flowDisc = new THREE.Mesh(
    new THREE.CylinderGeometry(TANK.CHAM_R * 0.94, TANK.CHAM_R * 0.94, 0.003, 64),
    new THREE.MeshStandardMaterial({ color: 0x6a7a8a, metalness: 0.7, roughness: 0.35 }),
  )
  flowDisc.position.y = propY - 0.04
  stagesGroup.add(flowDisc)

  // EC discs
  const ecDiscs: { mesh: THREE.Mesh; light: THREE.PointLight; positive: boolean; index: number }[] = []
  const ecBaseY = TANK.HALF_H * 0.62
  const ecSpacing = 0.04
  for (let i = 0; i < DISC_COUNT; i++) {
    const positive = POSITIVE_DISC.includes(i)
    const mat = new THREE.MeshPhysicalMaterial({
      color: 0xc8d8e8,
      metalness: 0.92,
      roughness: 0.18,
      envMapIntensity: 1.4,
      emissive: positive ? 0x1a6fff : 0xff6a1a,
      emissiveIntensity: 0,
    })
    const disc = new THREE.Mesh(
      new THREE.CylinderGeometry(TANK.CHAM_R * 0.94, TANK.CHAM_R * 0.94, 0.003, 64),
      mat,
    )
    disc.position.y = ecBaseY - i * ecSpacing
    stagesGroup.add(disc)

    // Polarity rim ring
    const stripeColor = positive ? 0x1a6fff : 0xff6a1a
    const stripe = new THREE.Mesh(
      new THREE.TorusGeometry(TANK.CHAM_R * 0.94, 0.0015, 4, 48),
      new THREE.MeshBasicMaterial({ color: stripeColor }),
    )
    stripe.rotation.x = Math.PI / 2
    stripe.position.y = disc.position.y
    stagesGroup.add(stripe)

    // Subsurface scatter point light
    const light = new THREE.PointLight(stripeColor, 0, 0.08, 2)
    light.position.set(0, disc.position.y, 0)
    scene.add(light)

    ecDiscs.push({ mesh: disc, light, positive, index: i })
  }

  // Timed gate (two discs)
  const gateBaseY = -TANK.HALF_H * 0.05
  const gateMat = new THREE.MeshStandardMaterial({
    color: 0xd0d8e0,
    metalness: 0.92,
    roughness: 0.22,
  })
  const gateFixed = new THREE.Mesh(
    new THREE.CylinderGeometry(TANK.CHAM_R * 0.94, TANK.CHAM_R * 0.94, 0.003, 64),
    gateMat,
  )
  gateFixed.position.y = gateBaseY
  stagesGroup.add(gateFixed)

  // 3 sector cutouts simulated via dark wedges that rotate with the servo disc
  const gateServo = new THREE.Group()
  gateServo.position.y = gateBaseY - 0.005
  stagesGroup.add(gateServo)
  const servoBase = new THREE.Mesh(
    new THREE.CylinderGeometry(TANK.CHAM_R * 0.94, TANK.CHAM_R * 0.94, 0.003, 64),
    gateMat.clone(),
  )
  gateServo.add(servoBase)
  // 3 cutout markers (dark sectors)
  for (let i = 0; i < 3; i++) {
    const wedge = new THREE.Mesh(
      new THREE.CircleGeometry(TANK.CHAM_R * 0.5, 8, ((i * 2 * Math.PI) / 3), Math.PI / 6),
      new THREE.MeshBasicMaterial({ color: 0x031018, side: THREE.DoubleSide }),
    )
    wedge.rotation.x = -Math.PI / 2
    wedge.position.y = 0.0017
    gateServo.add(wedge)
  }

  // Servo motor housing on outer wall
  const servoHousing = new THREE.Mesh(
    new THREE.BoxGeometry(0.015, 0.01, 0.008),
    new THREE.MeshStandardMaterial({ color: 0x2a3a2a, metalness: 0.1, roughness: 0.8 }),
  )
  servoHousing.position.set(TANK.CHAM_R + 0.012, gateBaseY, 0)
  stagesGroup.add(servoHousing)

  // Sensor pod (hex housing + PCB face + probes)
  const sensorPod = new THREE.Group()
  sensorPod.position.set(TANK.CHAM_R * 0.65, -TANK.HALF_H * 0.42, 0)
  stagesGroup.add(sensorPod)
  const podHousing = new THREE.Mesh(
    new THREE.CylinderGeometry(0.025, 0.025, 0.04, 6),
    new THREE.MeshStandardMaterial({ color: 0x1a2a3a, metalness: 0.05, roughness: 0.65 }),
  )
  sensorPod.add(podHousing)

  // PCB face (procedural texture)
  const pcbTex = createPCBTexture()
  const pcbFace = new THREE.Mesh(
    new THREE.PlaneGeometry(0.04, 0.03),
    new THREE.MeshBasicMaterial({ map: pcbTex }),
  )
  pcbFace.position.set(0, 0, 0.0145)
  sensorPod.add(pcbFace)

  // Probe tips
  const probeTipColors = [0x00ffff, 0xffdb58, 0x00ff9d, 0x00d4ff, 0xff6a3d]
  const probeMeshes: THREE.Mesh[] = []
  for (let p = 0; p < 5; p++) {
    const tip = new THREE.Mesh(
      new THREE.CylinderGeometry(0.002, 0.0015, 0.018, 8),
      new THREE.MeshStandardMaterial({
        color: 0xc8d4e0,
        metalness: 0.95,
        roughness: 0.15,
        emissive: probeTipColors[p],
        emissiveIntensity: WATER_CONTROL.probeEmissiveMax,
      }),
    )
    const offX = (p - 2) * 0.006
    tip.position.set(offX, -0.025, 0.005)
    sensorPod.add(tip)
    probeMeshes.push(tip)
  }

  // Lamella V-strips
  const lamellaGroup = new THREE.Group()
  lamellaGroup.position.y = -TANK.HALF_H * 0.78
  stagesGroup.add(lamellaGroup)
  const lamellaMat = new THREE.MeshPhysicalMaterial({
    color: 0xa8e8ff,
    transmission: 0.72,
    thickness: 0.003,
    roughness: 0.06,
    ior: 1.49,
    side: THREE.DoubleSide,
    transparent: true,
    metalness: 0,
  })
  const lamellaStrips: THREE.Mesh[] = []
  for (let i = 0; i < 5; i++) {
    const strip = new THREE.Mesh(new THREE.PlaneGeometry(TANK.CHAM_R * 1.6, 0.06, 4, 2), lamellaMat)
    strip.position.y = i * 0.018 - 0.04
    strip.rotation.z = THREE.MathUtils.degToRad(55) * (i % 2 === 0 ? 1 : -1)
    lamellaGroup.add(strip)
    lamellaStrips.push(strip)
  }
  // Mounting rods
  const rodMat = new THREE.MeshStandardMaterial({ color: 0xb8c0c8, metalness: 0.9, roughness: 0.25 })
  for (let r = 0; r < 2; r++) {
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, TANK.CHAM_R * 2.05, 8), rodMat)
    rod.rotation.z = Math.PI / 2
    rod.position.set(0, -TANK.HALF_H * 0.78 + (r === 0 ? -0.04 : 0.04), 0)
    stagesGroup.add(rod)
  }

  // Sludge volume (cone interior)
  const sludgeMat = new THREE.MeshStandardMaterial({ color: 0x3a2a1a, roughness: 0.95, metalness: 0 })
  const sludge = new THREE.Mesh(new THREE.CylinderGeometry(TANK.CHAM_R * 0.85, 0.11, 0.08, 32), sludgeMat)
  sludge.position.y = -TANK.HALF_H - 0.05
  sludge.scale.y = 0
  scene.add(sludge)

  // ---------- Water volume (custom shader) ----------
  const waterUniforms = {
    uTime: { value: 0 },
    uCleanliness: { value: 0.5 },
    uContam: { value: 0.5 },
    uStratBandY: { value: 1.2 },
    uSeparating: { value: 0 },
    uClassifying: { value: 0 },
    uEcActive: { value: 0 },
    uFilling: { value: 0 },
    uChamR: { value: TANK.CHAM_R },
    uHalfH: { value: TANK.HALF_H },
    uFullH: { value: TANK.H },
    uWaterOpacity: { value: 0.85 },
    uWaterLevel: { value: 0.6 },
    // Smoothed swirl strength (driven via WATER_CONTROL.swirlLerp).
    uVortex: { value: 0 },
    // Vortex shape (centralized in WATER_CONTROL).
    uVortexCoreR: { value: TANK.CHAM_R * WATER_CONTROL.vortexCoreRatio },
    uVortexDip: { value: WATER_CONTROL.vortexDipDepth },
    uVortexHelix: { value: WATER_CONTROL.vortexHelixAmp },
    uVortexOuter: { value: WATER_CONTROL.vortexAzimuthRate },
    uVortexCore: { value: WATER_CONTROL.vortexCoreRate },
    uSurfWaveAmp: { value: WATER_CONTROL.surfaceWaveAmp },
    uDepthWaveAmp: { value: WATER_CONTROL.depthWaveAmp },
    uFresnel: { value: WATER_CONTROL.fresnelStrength },
  }

  const waterMat = new THREE.ShaderMaterial({
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
    uniforms: waterUniforms,
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying float vHeight;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      varying float vSwirlMix;
      uniform float uTime;
      uniform float uHalfH;
      uniform float uFullH;
      uniform float uVortex;
      uniform float uVortexCoreR;
      uniform float uVortexDip;
      uniform float uVortexHelix;
      uniform float uVortexOuter;
      uniform float uVortexCore;
      uniform float uSurfWaveAmp;
      uniform float uDepthWaveAmp;
      uniform float uChamR;
      uniform float uWaterLevel;
      void main() {
        vec3 pos = position;

        // ── Rankine vortex: solid-body core + 1/r outer field ──
        // omega(r) = wMax              for r <= core
        //          = wMax * (core/r)^2 for r >  core
        float r = length(pos.xz);
        float ang = atan(pos.z, pos.x);
        float coreR = max(uVortexCoreR, 1e-4);
        float omega = (r < coreR)
          ? uVortexCore
          : uVortexOuter * (coreR * coreR) / max(r * r, 1e-4);

        // Visible azimuthal advection — water VISIBLY rotates.
        // Multiplied by uVortex (smoothed swirl strength).
        float spin = ang + omega * uTime * uVortex;
        float swirlR = r;

        // Center suction: gentle inward pull near surface (top 25 % only).
        float topMask = smoothstep(uWaterLevel - 0.18, uWaterLevel, (pos.y + uHalfH) / uFullH);
        swirlR -= uVortex * topMask * 0.012 * (1.0 - r / max(uChamR, 1e-4));

        if (uVortex > 0.001) {
          pos.x = cos(spin) * swirlR;
          pos.z = sin(spin) * swirlR;
        }

        // ── Layered motion: subtle depth wave + helical surface ──
        float surfMask = topMask;
        float depthMask = 1.0 - surfMask;

        // Depth wave (shallow vertical breathing — feels like flow inertia).
        pos.y += sin(pos.x * 6.5 + uTime * 0.9) * uDepthWaveAmp * depthMask;
        pos.y += cos(pos.z * 5.5 - uTime * 0.7) * uDepthWaveAmp * depthMask;

        // Surface wave (small chop near the top).
        pos.y += sin(pos.x * 14.0 + uTime * 1.4) * uSurfWaveAmp * surfMask;
        pos.y += cos(pos.z * 11.0 - uTime * 1.1) * uSurfWaveAmp * surfMask;

        // Helical band — visible spiraling ridge driven by swirl.
        float helix = sin(ang * 5.0 + uTime * (1.4 + uVortex * 2.2) - r * 9.0)
                    * uVortexHelix * uVortex * surfMask;
        pos.y += helix;

        // Center suction dip — a real geometric depression.
        float centerNorm = clamp(1.0 - r / max(uChamR, 1e-4), 0.0, 1.0);
        float dip = pow(centerNorm, 2.2) * uVortexDip * uVortex * surfMask;
        pos.y -= dip;

        vSwirlMix = uVortex;

        vec4 wp = modelMatrix * vec4(pos, 1.0);
        vWorldPos = wp.xyz;
        vHeight = (pos.y + uHalfH) / uFullH;
        vNormal = normalize(normalMatrix * normal);
        vViewDir = normalize(cameraPosition - wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec3 vWorldPos;
      varying float vHeight;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      varying float vSwirlMix;
      uniform float uTime;
      uniform float uCleanliness;
      uniform float uContam;
      uniform float uStratBandY;
      uniform float uSeparating;
      uniform float uClassifying;
      uniform float uEcActive;
      uniform float uFilling;
      uniform float uChamR;
      uniform float uWaterOpacity;
      uniform float uWaterLevel;
      uniform float uVortex;
      uniform float uFresnel;

      float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

      void main() {
        // 1. Vertical contamination gradient
        vec3 cleanColor = vec3(0.4, 0.78, 0.92);
        vec3 dirtyColor = vec3(0.28, 0.22, 0.14);
        float vClamped = clamp(vHeight, 0.0, 1.0);
        float dirtFactor = mix(uContam, max(uContam - 0.6, 0.0), pow(vClamped, 0.6) * uCleanliness);
        vec3 baseWater = mix(dirtyColor, cleanColor, 1.0 - dirtFactor);

        // 2. Stratification band
        float bandY = uStratBandY;
        float bandEdge = smoothstep(bandY - 0.04, bandY, vClamped) - smoothstep(bandY, bandY + 0.04, vClamped);
        baseWater = mix(baseWater, vec3(0.75, 0.88, 0.95), bandEdge * uSeparating * 0.6);

        // 3. Classifying scan ring
        float scanY = abs(fract(uTime * 0.4) - 0.5) * 2.0;
        float scanRing = exp(-abs(vClamped - scanY) * 80.0);
        baseWater += vec3(0.2, 0.9, 1.0) * scanRing * uClassifying * 0.5;

        // 4. EC bubble columns at 3 angular positions
        float bubbleContrib = 0.0;
        for (int i = 0; i < 3; i++) {
          float angle = float(i) * 2.094395;
          vec2 colPos = vec2(cos(angle), sin(angle)) * uChamR * 0.6;
          float colDist = length(vWorldPos.xz - colPos);
          float bubble = exp(-colDist * colDist * 120.0);
          float rise = fract(vClamped * 8.0 - uTime * 0.8 + float(i) * 0.33);
          bubbleContrib += bubble * exp(-rise * 4.0);
        }
        baseWater += vec3(0.8, 0.9, 1.0) * bubbleContrib * 0.3 * uEcActive;

        // 5. Rankine streaks — rotation rate matches vertex omega.
        float r = length(vWorldPos.xz);
        float angle = atan(vWorldPos.z, vWorldPos.x);
        float vortexCore = uChamR * 0.35;
        float omega = (r < vortexCore ? 1.0 : (vortexCore * vortexCore) / max(r * r, 1e-4));
        // Subtract uTime * omega * uVortex so streaks visibly co-rotate with water.
        float streak = sin(angle * 7.0 - uTime * omega * 6.0 * uVortex - vClamped * 3.0) * 0.5 + 0.5;
        baseWater += vec3(0.05, 0.14, 0.22) * streak * uVortex * 0.32;

        // 6. Subsurface foam near top (filling)
        float foamY = smoothstep(uWaterLevel - 0.04, uWaterLevel + 0.02, vClamped) * uFilling;
        baseWater = mix(baseWater, vec3(0.95, 0.97, 1.0), foamY * 0.5);

        // 7. Fresnel rim — restrained, no artificial glow.
        float fres = pow(1.0 - max(dot(vNormal, vViewDir), 0.0), 3.5);
        vec3 rim = vec3(0.42, 0.72, 0.86) * fres * uFresnel;

        // Soft cull above water level
        float aboveLevel = step(uWaterLevel, vClamped);
        float opacity = uWaterOpacity * (1.0 - aboveLevel);

        gl_FragColor = vec4(baseWater + rim, opacity);
      }
    `,
  })

  const waterGeo = new THREE.CylinderGeometry(TANK.CHAM_R * 0.935, TANK.CHAM_R * 0.935, TANK.H, 64, 24)
  const water = new THREE.Mesh(waterGeo, waterMat)
  scene.add(water)

  // Water surface (top)
  const surfaceUniforms = {
    uTime: { value: 0 },
    uHasOil: { value: 0 },
    uFilling: { value: 0 },
    uHeights: { value: null as THREE.DataTexture | null },
    uHeightStrength: { value: 0.04 },
    uVortex: { value: 0 },
    uChamR: { value: TANK.CHAM_R },
    uVortexDip: { value: WATER_CONTROL.vortexDipDepth },
    uVortexHelix: { value: WATER_CONTROL.vortexHelixAmp },
  }
  const surfaceMat = new THREE.ShaderMaterial({
    transparent: true,
    side: THREE.DoubleSide,
    uniforms: surfaceUniforms,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vNormal;
      uniform float uTime;
      uniform sampler2D uHeights;
      uniform float uHeightStrength;
      uniform float uVortex;
      uniform float uChamR;
      uniform float uVortexDip;
      uniform float uVortexHelix;
      void main() {
        vUv = uv;
        vec3 pos = position;
        float r = length(pos.xy); // surface mesh is a CircleGeometry in XY before rotation
        float ang = atan(pos.y, pos.x);

        // Procedural surface chop.
        float w = sin(pos.x * 24.0 + uTime * 1.6) * 0.0015
                + cos(pos.y * 18.0 - uTime * 1.1) * 0.0012;

        // Fluid-grid ripples.
        vec4 h = texture2D(uHeights, uv);

        // Helical surface ridge — visible spiral when swirl > 0.
        float helix = sin(ang * 5.0 + uTime * 1.6 - r * 9.0) * uVortexHelix * uVortex;

        // Center suction dip — geometric depression at vortex eye.
        float centerNorm = clamp(1.0 - r / max(uChamR, 1e-4), 0.0, 1.0);
        float dip = pow(centerNorm, 2.2) * uVortexDip * uVortex;

        pos.z += w + h.r * uHeightStrength + helix - dip;

        vec4 wp = modelMatrix * vec4(pos, 1.0);
        vWorldPos = wp.xyz;
        vNormal = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vNormal;
      uniform float uTime;
      uniform float uHasOil;
      uniform float uFilling;
      void main() {
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float fres = pow(1.0 - max(dot(vNormal, viewDir), 0.0), 2.5);

        vec3 base = vec3(0.45, 0.78, 0.92);
        // Iridescent thin-film when oil present
        if (uHasOil > 0.5) {
          float hue = fract(dot(vNormal, viewDir) * 2.1 + uTime * 0.05);
          // crude HSL->RGB
          vec3 irid = 0.5 + 0.5 * cos(6.283 * (hue + vec3(0.0, 0.33, 0.66)));
          base = mix(base, irid, 0.55 * uHasOil);
          fres *= 0.7;
        }

        // Foam ring near filling
        float dCenter = length(vUv - 0.5) * 2.0;
        float foamRing = smoothstep(0.92, 1.0, dCenter) * uFilling;
        base = mix(base, vec3(0.95, 0.97, 1.0), foamRing * 0.7);

        gl_FragColor = vec4(base + vec3(fres) * 0.3, 0.78);
      }
    `,
  })

  const surfaceGeo = new THREE.CircleGeometry(TANK.CHAM_R * 0.93, 64)
  const surface = new THREE.Mesh(surfaceGeo, surfaceMat)
  surface.rotation.x = -Math.PI / 2
  scene.add(surface)

  // Meniscus ring
  const meniscus = new THREE.Mesh(
    new THREE.TorusGeometry(TANK.CHAM_R * 0.93, 0.005, 8, 64),
    new THREE.MeshPhysicalMaterial({
      color: 0x9bd5e8,
      transmission: 0.65,
      thickness: 0.001,
      roughness: 0.1,
      ior: 1.33,
      transparent: true,
    }),
  )
  meniscus.rotation.x = Math.PI / 2
  scene.add(meniscus)

  // Oil disc
  const oilUniforms = {
    uTime: { value: 0 },
    uOilThickness: { value: 0 },
  }
  const oilMat = new THREE.ShaderMaterial({
    transparent: true,
    uniforms: oilUniforms,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      uniform float uTime;
      uniform float uOilThickness;
      void main() {
        vUv = uv;
        vec3 pos = position;
        float r = length(pos.xy);
        pos.z += uOilThickness * sin(r * 12.0 + uTime * 0.4) * 0.002;
        vec4 wp = modelMatrix * vec4(pos, 1.0);
        vWorldPos = wp.xyz;
        vNormal = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      uniform float uOilThickness;
      uniform float uTime;
      void main() {
        if (uOilThickness < 0.001) discard;
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float ndotv = max(dot(vNormal, viewDir), 0.0);
        float hue = fract(ndotv * 2.1 + uOilThickness * 8.0 + uTime * 0.04);
        vec3 col = 0.5 + 0.5 * cos(6.283 * (hue + vec3(0.0, 0.33, 0.66)));
        gl_FragColor = vec4(col, uOilThickness * 0.85);
      }
    `,
  })
  const oilDisc = new THREE.Mesh(new THREE.CircleGeometry(TANK.CHAM_R * 0.6, 48), oilMat)
  oilDisc.rotation.x = -Math.PI / 2
  scene.add(oilDisc)

  // ---------- Storage tanks ----------
  const storageA = buildStorageTank({ tint: 0xa8eea8, x: -0.7, label: "TANK A · CLEAN" })
  const storageB = buildStorageTank({ tint: 0xffb8a8, x: 0.7, label: "TANK B · DIRTY" })
  scene.add(storageA.group, storageB.group)

  // Connecting pipes (curves)
  const pipeMat = new THREE.MeshStandardMaterial({ color: 0xa8b0b8, metalness: 0.85, roughness: 0.3 })
  const pipeAGeo = new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3([
      new THREE.Vector3(-TANK.CHAM_R, -TANK.HALF_H * 0.4, 0),
      new THREE.Vector3(-0.4, -TANK.HALF_H * 0.6, 0),
      new THREE.Vector3(-0.7, -TANK.HALF_H * 0.4, 0),
    ]),
    24,
    0.012,
    12,
    false,
  )
  const pipeA = new THREE.Mesh(pipeAGeo, pipeMat)
  scene.add(pipeA)

  const pipeBGeo = new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3([
      new THREE.Vector3(TANK.CHAM_R, -TANK.HALF_H * 0.4, 0),
      new THREE.Vector3(0.4, -TANK.HALF_H * 0.6, 0),
      new THREE.Vector3(0.7, -TANK.HALF_H * 0.4, 0),
    ]),
    24,
    0.012,
    12,
    false,
  )
  const pipeB = new THREE.Mesh(pipeBGeo, pipeMat)
  scene.add(pipeB)

  // ---------- Particle systems ----------
  const sludgeCount = opts.isMobile ? 120 : 600
  const sludgeAttrs = createBufferPoints(sludgeCount, 0x6a4a2a, 0.005)
  scene.add(sludgeAttrs.points)
  initSludge(sludgeAttrs.positions, sludgeAttrs.velocities, sludgeCount)
  sludgeAttrs.points.geometry.attributes.position.needsUpdate = true

  const ecBubbleCount = opts.isMobile ? 120 : 600
  const ecBubbles = createBufferPoints(ecBubbleCount, 0xeaf6ff, 0.004)
  scene.add(ecBubbles.points)

  // Routing particles (along pipes)
  const routeACurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-TANK.CHAM_R, -TANK.HALF_H * 0.4, 0),
    new THREE.Vector3(-0.4, -TANK.HALF_H * 0.6, 0),
    new THREE.Vector3(-0.7, -TANK.HALF_H * 0.4, 0),
  ])
  const routeBCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(TANK.CHAM_R, -TANK.HALF_H * 0.4, 0),
    new THREE.Vector3(0.4, -TANK.HALF_H * 0.6, 0),
    new THREE.Vector3(0.7, -TANK.HALF_H * 0.4, 0),
  ])
  const routeCount = 24
  const routeA = createBufferPoints(routeCount, 0x40ff80, 0.008)
  const routeB = createBufferPoints(routeCount, 0xff6040, 0.008)
  scene.add(routeA.points, routeB.points)
  routeA.points.visible = false
  routeB.points.visible = false

  // ---------- Post-processing ----------
  const composer = new EffectComposer(renderer)
  composer.setSize(width, height)
  composer.addPass(new RenderPass(scene, camera))

  const bloom = new UnrealBloomPass(
    new THREE.Vector2(width, height),
    WATER_CONTROL.bloomStrength,
    WATER_CONTROL.bloomRadius,
    WATER_CONTROL.bloomThreshold,
  )
  composer.addPass(bloom)

  const chromaticPass = new ShaderPass({
    uniforms: {
      tDiffuse: { value: null },
      uOffset: { value: 0.0015 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDiffuse;
      uniform float uOffset;
      varying vec2 vUv;
      void main() {
        vec2 dir = vUv - 0.5;
        float r = texture2D(tDiffuse, vUv + dir * uOffset).r;
        float g = texture2D(tDiffuse, vUv).g;
        float b = texture2D(tDiffuse, vUv - dir * uOffset).b;
        gl_FragColor = vec4(r, g, b, 1.0);
      }
    `,
  })
  composer.addPass(chromaticPass)

  const grainVignettePass = new ShaderPass({
    uniforms: {
      tDiffuse: { value: null },
      uTime: { value: 0 },
      uGrain: { value: 0.05 },
      uVignette: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDiffuse;
      uniform float uTime;
      uniform float uGrain;
      uniform float uVignette;
      varying vec2 vUv;
      float rand(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      void main() {
        vec4 col = texture2D(tDiffuse, vUv);
        float n = rand(vUv + uTime) - 0.5;
        col.rgb += n * uGrain;
        // Vignette
        vec2 d = vUv - 0.5;
        float v = 1.0 - dot(d, d) * 1.6 * uVignette;
        col.rgb *= clamp(v, 0.0, 1.0);
        gl_FragColor = col;
      }
    `,
  })
  composer.addPass(grainVignettePass)

  composer.addPass(new OutputPass())

  // ---------- Wireframe handling ----------
  const wireframeTargets: THREE.MeshStandardMaterial[] = []
  scene.traverse((o) => {
    if ((o as any).isMesh) {
      const m = (o as any).material
      if (m && (m.isMeshStandardMaterial || m.isMeshPhysicalMaterial)) {
        wireframeTargets.push(m)
      }
    }
  })

  // ---------- Picking (stage hover/click) ----------
  const raycaster = new THREE.Raycaster()
  const ndc = new THREE.Vector2()

  // ---------- Handlers ----------
  let cameraTarget = new THREE.Vector3(...op.target)
  let cameraDest = new THREE.Vector3(...op.position)
  let cameraTargetDest = new THREE.Vector3(...op.target)
  let fovDest = op.fov
  let snapping = false

  const ctrl: SceneController = {
    domElement: renderer.domElement,
    dispose() {
      renderer.dispose()
      composer.dispose()
      controls.dispose()
      pmrem.dispose()
      envTex.dispose()
      scene.traverse((o) => {
        if ((o as any).isMesh) {
          const m = (o as any).material
          if (Array.isArray(m)) m.forEach((mm) => mm.dispose?.())
          else m?.dispose?.()
          ;(o as any).geometry?.dispose?.()
        }
      })
      if (renderer.domElement.parentElement === container) container.removeChild(renderer.domElement)
    },
    resize(w: number, h: number) {
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      renderer.setSize(w, h)
      composer.setSize(w, h)
      bloom.setSize(w, h)
    },
    snapToCamera(presetId) {
      const p = CAMERA_PRESETS[presetId as string]
      if (!p) return
      cameraDest = new THREE.Vector3(...p.position)
      cameraTargetDest = new THREE.Vector3(...p.target)
      fovDest = p.fov
      snapping = true
    },
    setWireframe(on) {
      wireframeTargets.forEach((m) => {
        m.wireframe = on
      })
    },
    orbit(deltaAz, deltaPolar) {
      const offset = new THREE.Vector3().copy(camera.position).sub(controls.target)
      const sph = new THREE.Spherical().setFromVector3(offset)
      sph.theta += deltaAz
      sph.phi = THREE.MathUtils.clamp(sph.phi + deltaPolar, 0.1, Math.PI - 0.1)
      offset.setFromSpherical(sph)
      camera.position.copy(controls.target).add(offset)
      controls.update()
    },
    ripple(strength) {
      // Used by the React-side fluid grid
      void strength
    },
    pickStage(clientX, clientY) {
      const rect = renderer.domElement.getBoundingClientRect()
      ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1
      ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1
      raycaster.setFromCamera(ndc, camera)
      const hits = raycaster.intersectObjects([flowDisc, ...ecDiscs.map((d) => d.mesh), gateFixed, sensorPod, lamellaGroup, sludge], true)
      if (!hits.length) return null
      const obj = hits[0].object
      if (ecDiscs.some((d) => d.mesh === obj)) return "ec"
      if (obj === gateFixed) return "gate"
      if (lamellaGroup.children.includes(obj)) return "lamella"
      if (sensorPod.children.includes(obj as any) || obj.parent === sensorPod) return "sensor"
      if (obj === flowDisc) return "prop"
      if (obj === sludge) return "cone"
      return null
    },

    update(dt, t, sim) {
      // Camera snap
      if (snapping) {
        camera.position.lerp(cameraDest, 0.06)
        controls.target.lerp(cameraTargetDest, 0.06)
        camera.fov = THREE.MathUtils.lerp(camera.fov, fovDest, 0.06)
        camera.updateProjectionMatrix()
        if (camera.position.distanceTo(cameraDest) < 0.005) {
          snapping = false
        }
      }
      controls.update()

      // Water shader uniforms — centralized targets, smoothed for inertia.
      waterUniforms.uTime.value = t
      waterUniforms.uContam.value = sim.contam
      waterUniforms.uCleanliness.value = sim.cleanliness
      waterUniforms.uEcActive.value = sim.ecActive ? 1 : 0
      waterUniforms.uFilling.value = sim.phase === "FILLING" ? 1 : 0
      waterUniforms.uSeparating.value = sim.phase === "SEPARATING" ? 1 : 0
      waterUniforms.uClassifying.value = sim.phase === "CLASSIFYING" ? 1 : 0

      // Smoothed swirl — gradual accel/decel, no jitter (Items 1, 4, 6).
      const swirlTarget = WATER_CONTROL.swirlTargets[sim.phase] ?? 0
      waterUniforms.uVortex.value = THREE.MathUtils.lerp(
        waterUniforms.uVortex.value,
        swirlTarget,
        WATER_CONTROL.swirlLerp,
      )
      waterUniforms.uStratBandY.value = sim.phase === "SEPARATING" ? 1 - sim.phaseT : 1.2
      // Water level: rises during filling, slowly drains during draining
      const targetLevel =
        sim.phase === "IDLE" ? 0
          : sim.phase === "FILLING" ? sim.phaseT * 0.92
          : sim.phase === "DRAINING" ? Math.max(0, 0.92 * (1 - sim.phaseT))
          : 0.92
      waterUniforms.uWaterLevel.value = THREE.MathUtils.lerp(
        waterUniforms.uWaterLevel.value,
        targetLevel,
        0.04,
      )

      // Surface — same smoothed vortex as volume so dip/helix stay in sync.
      surfaceUniforms.uTime.value = t
      surfaceUniforms.uHasOil.value = sim.oilPresent ? sim.oilThickness : 0
      surfaceUniforms.uFilling.value = sim.phase === "FILLING" ? 1 : 0
      surfaceUniforms.uVortex.value = waterUniforms.uVortex.value
      const wlevel = waterUniforms.uWaterLevel.value
      surface.position.y = -TANK.HALF_H + wlevel * TANK.H
      surface.visible = wlevel > 0.02
      meniscus.position.y = surface.position.y
      meniscus.visible = surface.visible

      // Oil disc
      oilUniforms.uTime.value = t
      oilUniforms.uOilThickness.value = sim.oilPresent ? sim.oilThickness : 0
      oilDisc.position.y = surface.position.y + 0.001
      oilDisc.visible = sim.oilPresent

      // Propeller spin — phase-driven RPM with inertia (Item 4, 6).
      const targetRPM = WATER_CONTROL.propellerRPM[sim.phase] ?? 0
      const currentRPM = (propGroup.userData.rpm as number | undefined) ?? 0
      const newRPM = THREE.MathUtils.lerp(currentRPM, targetRPM, WATER_CONTROL.swirlLerp * 1.5)
      propGroup.userData.rpm = newRPM
      propGroup.rotation.y += (newRPM / 60) * Math.PI * 2 * dt

      // EC disc emissive pulse
      ecDiscs.forEach((d, i) => {
        const mat = d.mesh.material as THREE.MeshPhysicalMaterial
        const peak = WATER_CONTROL.ecDiscEmissiveMax
        const target = sim.ecActive ? peak * (0.6 + 0.4 * Math.sin(t * 3 + i)) : 0
        mat.emissiveIntensity = THREE.MathUtils.lerp(mat.emissiveIntensity, target, 0.12)
        d.light.intensity = mat.emissiveIntensity * 0.4
      })

      // Gate servo rotation
      const gateTarget = sim.gateOpen ? Math.PI * 0.42 : 0
      gateServo.rotation.y = THREE.MathUtils.lerp(gateServo.rotation.y, gateTarget, 0.08)

      // Lamella scratch — animate roughness slightly
      lamellaStrips.forEach((s, i) => {
        const m = s.material as THREE.MeshPhysicalMaterial
        m.roughness = 0.06 + 0.02 * Math.sin(t * 0.3 + i * 0.8)
      })

      // Sludge level
      const targetSludgeY = THREE.MathUtils.clamp(sim.sludgeLevel, 0, 1)
      sludge.scale.y = THREE.MathUtils.lerp(sludge.scale.y, targetSludgeY, 0.04)

      // Drain plug visibility
      drainPlug.visible = !sim.drainPlugOpen

      // Lights
      ecLight.intensity = sim.ecActive ? 1.0 + 0.4 * Math.sin(t * 6) : 0
      lamellaLight.intensity = sim.phase === "SEPARATING" ? 0.8 : 0
      tankALight.intensity = sim.routing === "TANK_A" ? 0.6 : 0.05
      tankBLight.intensity = sim.routing === "TANK_B" ? 0.6 : 0.05

      // Sludge particles physics
      updateSludgeParticles(sludgeAttrs, dt, sim)
      sludgeAttrs.points.geometry.attributes.position.needsUpdate = true

      // EC bubbles
      updateEcBubbles(ecBubbles, t, sim, opts.isMobile)
      ecBubbles.points.geometry.attributes.position.needsUpdate = true
      ecBubbles.points.visible = sim.ecActive

      // Routing particles
      const routeActive =
        sim.phase === "ROUTING" || sim.phase === "DRAINING"
          ? sim.routing
          : "NONE"
      routeA.points.visible = routeActive === "TANK_A"
      routeB.points.visible = routeActive === "TANK_B"
      if (routeA.points.visible) updateRouteParticles(routeA, routeACurve, t)
      if (routeB.points.visible) updateRouteParticles(routeB, routeBCurve, t)

      // Storage tanks fill
      storageA.update(sim.tankAFill, t, sim.routing === "TANK_A")
      storageB.update(sim.tankBFill, t, sim.routing === "TANK_B")

      // Post-process — bloom kept restrained (Item 2: no artificial glow).
      grainVignettePass.uniforms.uTime.value = t
      bloom.strength = sim.ecActive
        ? WATER_CONTROL.bloomStrength * 1.4
        : WATER_CONTROL.bloomStrength

      composer.render()
    },
  }

  // Resize observer
  const ro = new ResizeObserver(() => {
    const w = container.clientWidth
    const h = container.clientHeight
    if (w > 0 && h > 0) ctrl.resize(w, h)
  })
  ro.observe(container)

  // Override dispose to also disconnect observer
  const baseDispose = ctrl.dispose
  ctrl.dispose = () => {
    ro.disconnect()
    baseDispose()
  }

  // Expose surface uniforms for fluid grid binding
  ;(ctrl as any).bindFluidTexture = (tex: THREE.DataTexture) => {
    surfaceUniforms.uHeights.value = tex
  }

  return ctrl
}

// ---------- Helpers ----------

function createStudioEnv(pmrem: THREE.PMREMGenerator): THREE.Texture {
  // Procedural equirectangular gradient
  const w = 512
  const h = 256
  const canvas = document.createElement("canvas")
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext("2d")!
  const grad = ctx.createLinearGradient(0, 0, 0, h)
  grad.addColorStop(0, "#3a4a5a")
  grad.addColorStop(0.45, "#1a2330")
  grad.addColorStop(0.55, "#0a1018")
  grad.addColorStop(1, "#020608")
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, w, h)
  // Top studio softbox blur
  const softbox = ctx.createRadialGradient(w * 0.5, h * 0.18, 5, w * 0.5, h * 0.18, h * 0.5)
  softbox.addColorStop(0, "rgba(255,245,232,0.95)")
  softbox.addColorStop(1, "rgba(255,245,232,0)")
  ctx.fillStyle = softbox
  ctx.fillRect(0, 0, w, h)
  // Side accents
  const left = ctx.createRadialGradient(w * 0.15, h * 0.4, 5, w * 0.15, h * 0.4, h * 0.6)
  left.addColorStop(0, "rgba(0,212,255,0.35)")
  left.addColorStop(1, "rgba(0,212,255,0)")
  ctx.fillStyle = left
  ctx.fillRect(0, 0, w, h)
  const right = ctx.createRadialGradient(w * 0.85, h * 0.55, 5, w * 0.85, h * 0.55, h * 0.6)
  right.addColorStop(0, "rgba(255,106,61,0.25)")
  right.addColorStop(1, "rgba(255,106,61,0)")
  ctx.fillStyle = right
  ctx.fillRect(0, 0, w, h)

  const tex = new THREE.CanvasTexture(canvas)
  tex.mapping = THREE.EquirectangularReflectionMapping
  tex.colorSpace = THREE.SRGBColorSpace
  const env = pmrem.fromEquirectangular(tex).texture
  tex.dispose()
  return env
}

function createPCBTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas")
  c.width = 256
  c.height = 192
  const ctx = c.getContext("2d")!
  ctx.fillStyle = "#0a1a0a"
  ctx.fillRect(0, 0, c.width, c.height)
  ctx.strokeStyle = "#1a5a1a"
  ctx.lineWidth = 1.4
  for (let i = 0; i < 14; i++) {
    ctx.beginPath()
    const y = (i / 14) * c.height
    ctx.moveTo(0, y)
    let x = 0
    while (x < c.width) {
      const seg = 20 + Math.random() * 40
      ctx.lineTo(x + seg, y + (Math.random() - 0.5) * 6)
      x += seg
    }
    ctx.stroke()
  }
  // Vias
  ctx.fillStyle = "#d4a017"
  for (let i = 0; i < 24; i++) {
    const x = Math.random() * c.width
    const y = Math.random() * c.height
    ctx.beginPath()
    ctx.arc(x, y, 2 + Math.random() * 2, 0, Math.PI * 2)
    ctx.fill()
  }
  // Chip silhouette
  ctx.fillStyle = "#040a04"
  ctx.fillRect(c.width * 0.32, c.height * 0.3, c.width * 0.36, c.height * 0.25)
  ctx.strokeStyle = "#3aaa3a"
  ctx.strokeRect(c.width * 0.32, c.height * 0.3, c.width * 0.36, c.height * 0.25)
  return new THREE.CanvasTexture(c)
}

interface BufferPoints {
  points: THREE.Points
  positions: Float32Array
  velocities: Float32Array
  ages: Float32Array
}

function createBufferPoints(count: number, color: number, size: number): BufferPoints {
  const positions = new Float32Array(count * 3)
  const velocities = new Float32Array(count * 3)
  const ages = new Float32Array(count)
  const geo = new THREE.BufferGeometry()
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3))
  const mat = new THREE.PointsMaterial({
    color,
    size,
    transparent: true,
    opacity: 0.85,
    sizeAttenuation: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  })
  const points = new THREE.Points(geo, mat)
  return { points, positions, velocities, ages }
}

function initSludge(positions: Float32Array, velocities: Float32Array, count: number) {
  for (let i = 0; i < count; i++) {
    const r = Math.random() * TANK.CHAM_R * 0.85
    const a = Math.random() * Math.PI * 2
    positions[i * 3] = Math.cos(a) * r
    positions[i * 3 + 1] = -TANK.HALF_H * 0.6 + Math.random() * 0.3
    positions[i * 3 + 2] = Math.sin(a) * r
    velocities[i * 3] = (Math.random() - 0.5) * 0.001
    velocities[i * 3 + 1] = -0.0005
    velocities[i * 3 + 2] = (Math.random() - 0.5) * 0.001
  }
}

function updateSludgeParticles(b: BufferPoints, dt: number, sim: SceneSimState) {
  const drainMode = sim.phase === "DRAINING"
  const settling = sim.phase === "SEPARATING" || sim.phase === "ELECTROCOAGULATING"
  const dirtyBoost = 0.5 + sim.contam * 0.5
  for (let i = 0; i < b.positions.length / 3; i++) {
    const i3 = i * 3
    let x = b.positions[i3]
    let y = b.positions[i3 + 1]
    let z = b.positions[i3 + 2]
    let vx = b.velocities[i3]
    let vy = b.velocities[i3 + 1]
    let vz = b.velocities[i3 + 2]

    // Gravity / settling
    vy -= 0.0008 * dirtyBoost * (settling ? 1.4 : 1)

    // Inward pull during draining
    if (drainMode) {
      const r = Math.sqrt(x * x + z * z)
      if (r > 0.001) {
        vx -= (x / r) * 0.003
        vz -= (z / r) * 0.003
        vy -= 0.003
      }
    }

    // Light damping
    vx *= 0.98
    vy *= 0.98
    vz *= 0.98

    x += vx * dt * 60
    y += vy * dt * 60
    z += vz * dt * 60

    // Constrain to tank
    const rad = Math.sqrt(x * x + z * z)
    const maxR = TANK.CHAM_R * 0.92
    if (rad > maxR) {
      const k = maxR / rad
      x *= k
      z *= k
      vx *= -0.4
      vz *= -0.4
    }

    if (y < -TANK.HALF_H + 0.04) {
      if (drainMode) {
        // recycle: respawn at top
        const a = Math.random() * Math.PI * 2
        const rr = Math.random() * TANK.CHAM_R * 0.85
        x = Math.cos(a) * rr
        y = TANK.HALF_H * 0.4 + Math.random() * 0.2
        z = Math.sin(a) * rr
        vx = vy = vz = 0
      } else {
        y = -TANK.HALF_H + 0.04
        vy = 0
      }
    }
    if (y > TANK.HALF_H - 0.04) {
      y = TANK.HALF_H - 0.04
      vy = -Math.abs(vy)
    }

    b.positions[i3] = x
    b.positions[i3 + 1] = y
    b.positions[i3 + 2] = z
    b.velocities[i3] = vx
    b.velocities[i3 + 1] = vy
    b.velocities[i3 + 2] = vz
  }
}

function updateEcBubbles(b: BufferPoints, t: number, sim: SceneSimState, isMobile: boolean) {
  void isMobile
  const count = b.positions.length / 3
  const colCount = 3
  // Spiral columns — angle advances with the smoothed swirl (Item 1).
  const swirlTarget = WATER_CONTROL.swirlTargets[sim.phase] ?? 0
  const spinRate = WATER_CONTROL.vortexAzimuthRate * swirlTarget * 0.5
  const radius = TANK.CHAM_R * 0.6
  for (let i = 0; i < count; i++) {
    const i3 = i * 3
    const col = i % colCount
    const baseAngle = (col / colCount) * Math.PI * 2
    const angle = baseAngle + t * spinRate
    const colX = Math.cos(angle) * radius
    const colZ = Math.sin(angle) * radius
    const phase = (i / count + t * 0.3) % 1
    const y = -TANK.HALF_H * 0.3 + phase * (TANK.HALF_H * 1.2)
    // Tiny lateral wobble (no per-frame allocation).
    b.positions[i3] = colX + Math.sin(t * 8 + i * 0.6) * 0.004
    b.positions[i3 + 1] = y
    b.positions[i3 + 2] = colZ + Math.cos(t * 7 + i * 0.5) * 0.004
  }
}

function updateRouteParticles(b: BufferPoints, curve: THREE.CatmullRomCurve3, t: number) {
  const count = b.positions.length / 3
  for (let i = 0; i < count; i++) {
    const i3 = i * 3
    const u = ((i / count + t * 0.4) % 1)
    const p = curve.getPoint(u)
    b.positions[i3] = p.x
    b.positions[i3 + 1] = p.y
    b.positions[i3 + 2] = p.z
  }
  b.points.geometry.attributes.position.needsUpdate = true
}

interface StorageHandle {
  group: THREE.Group
  update(target: number, t: number, breathing: boolean): void
}

function buildStorageTank(opts: { tint: number; x: number; label: string }): StorageHandle {
  void opts.label
  const group = new THREE.Group()
  group.position.set(opts.x, -TANK.HALF_H * 0.1, 0)

  const tankH = 0.5
  const tankR = 0.075
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: opts.tint,
    transmission: 0.88,
    thickness: 0.006,
    roughness: 0.06,
    ior: 1.49,
    transparent: true,
    side: THREE.DoubleSide,
    metalness: 0,
    attenuationDistance: 0.25,
    attenuationColor: new THREE.Color(opts.tint),
  })
  const body = new THREE.Mesh(new THREE.CylinderGeometry(tankR, tankR, tankH, 48, 1, true), glassMat)
  group.add(body)

  // Caps
  const capMat = new THREE.MeshStandardMaterial({ color: 0xa8b0b8, metalness: 0.9, roughness: 0.25 })
  const topCap = new THREE.Mesh(new THREE.CylinderGeometry(tankR + 0.003, tankR + 0.003, 0.008, 48), capMat)
  topCap.position.y = tankH / 2
  group.add(topCap)
  const botCap = topCap.clone()
  botCap.position.y = -tankH / 2
  group.add(botCap)

  // Sight glass strip
  const sightMat = new THREE.MeshPhysicalMaterial({
    color: 0xcfeaff,
    transmission: 0.85,
    thickness: 0.002,
    roughness: 0.05,
    transparent: true,
  })
  const sight = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, tankH * 0.85, 16), sightMat)
  sight.position.set(0, 0, tankR + 0.005)
  group.add(sight)

  // Inner fluid level mesh
  const fluidMat = new THREE.MeshStandardMaterial({
    color: opts.tint,
    transparent: true,
    opacity: 0.8,
    emissive: opts.tint,
    emissiveIntensity: 0.1,
  })
  const fluid = new THREE.Mesh(new THREE.CylinderGeometry(tankR * 0.93, tankR * 0.93, tankH * 0.95, 32), fluidMat)
  fluid.scale.y = 0.001
  fluid.position.y = -tankH / 2
  group.add(fluid)

  // Level marker line
  return {
    group,
    update(target: number, t: number, breathing: boolean) {
      const targetScale = Math.max(0.001, target)
      fluid.scale.y = THREE.MathUtils.lerp(fluid.scale.y, targetScale, 0.04)
      fluid.position.y = -tankH / 2 + (tankH * 0.95 * fluid.scale.y) / 2
      const breath = breathing ? 1 + 0.005 * Math.sin(t * 2.2) : 1
      group.scale.set(breath, breath, breath)
    },
  }
}
