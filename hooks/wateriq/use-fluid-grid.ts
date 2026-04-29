"use client"

import { useRef } from "react"

export interface FluidGrid {
  size: number
  current: Float32Array
  previous: Float32Array
  data: Float32Array // RGBA-packed for DataTexture (height in R)
  step: (dt: number) => void
  disturb: (x: number, y: number, amount: number) => void
}

/**
 * SPH-lite 2D wave propagation grid for water surface ripples.
 * Each cell propagates height to its neighbours each step with damping.
 */
export function useFluidGrid(size = 32): FluidGrid {
  const ref = useRef<FluidGrid | null>(null)
  if (!ref.current) {
    const current = new Float32Array(size * size)
    const previous = new Float32Array(size * size)
    const data = new Float32Array(size * size * 4)

    const idx = (x: number, y: number) => y * size + x

    const step = (dt: number) => {
      // Clamp dt so the simulation never explodes if the tab was backgrounded.
      const fixed = Math.min(dt, 1 / 30)
      const damping = Math.pow(0.985, fixed * 60)
      const speed = 0.18

      for (let y = 1; y < size - 1; y++) {
        for (let x = 1; x < size - 1; x++) {
          const i = idx(x, y)
          const lap =
            current[idx(x - 1, y)] +
            current[idx(x + 1, y)] +
            current[idx(x, y - 1)] +
            current[idx(x, y + 1)] -
            4 * current[i]
          // Verlet-style update: new = 2*current - previous + speed * lap
          let next = 2 * current[i] - previous[i] + speed * lap
          next *= damping
          previous[i] = current[i]
          current[i] = next
        }
      }
      // Pack into RGBA buffer
      for (let i = 0; i < current.length; i++) {
        const j = i * 4
        const h = current[i]
        data[j] = h
        data[j + 1] = h * 0.5
        data[j + 2] = h * 0.25
        data[j + 3] = 1
      }
    }

    const disturb = (x: number, y: number, amount: number) => {
      const ix = Math.max(1, Math.min(size - 2, Math.floor(x)))
      const iy = Math.max(1, Math.min(size - 2, Math.floor(y)))
      current[idx(ix, iy)] += amount
    }

    ref.current = { size, current, previous, data, step, disturb }
  }
  return ref.current
}
