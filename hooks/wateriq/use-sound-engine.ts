"use client"

import { useCallback, useEffect, useRef, useState } from "react"

type SoundLayer = "idle" | "ec" | "swirl" | "drain"

interface LayerNodes {
  source: AudioScheduledSourceNode | AudioBufferSourceNode
  gain: GainNode
  extra?: AudioNode[]
}

export function useSoundEngine() {
  const [enabled, setEnabled] = useState(false)
  const ctxRef = useRef<AudioContext | null>(null)
  const masterRef = useRef<GainNode | null>(null)
  const layersRef = useRef<Partial<Record<SoundLayer, LayerNodes>>>({})
  const activeRef = useRef<Set<SoundLayer>>(new Set())

  const ensureCtx = useCallback(() => {
    if (typeof window === "undefined") return null
    if (!ctxRef.current) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      if (!Ctor) return null
      const ctx = new Ctor()
      const master = ctx.createGain()
      master.gain.value = 0.6
      master.connect(ctx.destination)
      ctxRef.current = ctx
      masterRef.current = master
    }
    if (ctxRef.current.state === "suspended") {
      void ctxRef.current.resume()
    }
    return ctxRef.current
  }, [])

  const stopLayer = useCallback((layer: SoundLayer) => {
    const nodes = layersRef.current[layer]
    if (!nodes) return
    try {
      const ctx = ctxRef.current
      if (ctx) {
        nodes.gain.gain.cancelScheduledValues(ctx.currentTime)
        nodes.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.05)
        setTimeout(() => {
          try {
            nodes.source.stop()
          } catch {
            /* already stopped */
          }
          nodes.source.disconnect()
          nodes.gain.disconnect()
          nodes.extra?.forEach((n) => n.disconnect())
        }, 200)
      }
    } catch {
      /* noop */
    }
    delete layersRef.current[layer]
    activeRef.current.delete(layer)
  }, [])

  const startLayer = useCallback(
    (layer: SoundLayer) => {
      if (!enabled) return
      const ctx = ensureCtx()
      if (!ctx || !masterRef.current) return
      if (layersRef.current[layer]) return

      const gain = ctx.createGain()
      gain.gain.value = 0
      gain.connect(masterRef.current)

      let nodes: LayerNodes

      if (layer === "idle") {
        const osc = ctx.createOscillator()
        osc.type = "sawtooth"
        osc.frequency.value = 40
        osc.connect(gain)
        osc.start()
        gain.gain.setTargetAtTime(0.015, ctx.currentTime, 0.4)
        nodes = { source: osc, gain }
      } else if (layer === "ec") {
        const osc = ctx.createOscillator()
        osc.type = "sine"
        osc.frequency.value = 120
        const lfo = ctx.createOscillator()
        lfo.frequency.value = 6
        const lfoGain = ctx.createGain()
        lfoGain.gain.value = 0.02
        lfo.connect(lfoGain).connect(gain.gain)
        osc.connect(gain)
        osc.start()
        lfo.start()
        gain.gain.setTargetAtTime(0.04, ctx.currentTime, 0.3)
        nodes = { source: osc, gain, extra: [lfo, lfoGain] }
      } else if (layer === "swirl") {
        // White noise through lowpass
        const bufferSize = 2 * ctx.sampleRate
        const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate)
        const data = buffer.getChannelData(0)
        for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1
        const noise = ctx.createBufferSource()
        noise.buffer = buffer
        noise.loop = true
        const filter = ctx.createBiquadFilter()
        filter.type = "lowpass"
        filter.frequency.value = 400
        noise.connect(filter).connect(gain)
        noise.start()
        gain.gain.setTargetAtTime(0.025, ctx.currentTime, 0.3)
        nodes = { source: noise, gain, extra: [filter] }
      } else {
        // drain — descending pitch
        const osc = ctx.createOscillator()
        osc.type = "sine"
        osc.frequency.setValueAtTime(180, ctx.currentTime)
        osc.frequency.linearRampToValueAtTime(60, ctx.currentTime + 8)
        osc.connect(gain)
        osc.start()
        gain.gain.setTargetAtTime(0.03, ctx.currentTime, 0.2)
        nodes = { source: osc, gain }
      }

      layersRef.current[layer] = nodes
      activeRef.current.add(layer)
    },
    [enabled, ensureCtx],
  )

  // Toggle handler — silences everything when disabled
  useEffect(() => {
    if (!enabled) {
      ;(["idle", "ec", "swirl", "drain"] as SoundLayer[]).forEach(stopLayer)
    } else {
      ensureCtx()
    }
  }, [enabled, ensureCtx, stopLayer])

  // Cleanup
  useEffect(() => {
    return () => {
      ;(["idle", "ec", "swirl", "drain"] as SoundLayer[]).forEach(stopLayer)
      ctxRef.current?.close().catch(() => {})
      ctxRef.current = null
      masterRef.current = null
    }
  }, [stopLayer])

  const setLayer = useCallback(
    (layer: SoundLayer, on: boolean) => {
      if (on) startLayer(layer)
      else stopLayer(layer)
    },
    [startLayer, stopLayer],
  )

  const toggle = useCallback(() => {
    setEnabled((v) => !v)
  }, [])

  return { enabled, toggle, setLayer, setEnabled }
}
