"use client"

import dynamic from "next/dynamic"

const GreywaterViz = dynamic(() => import("@/components/wateriq/greywater-viz"), {
  ssr: false,
  loading: () => (
    <div className="h-screen w-full flex items-center justify-center bg-wiq-bg">
      <div className="flex flex-col items-center gap-3">
        <div className="w-10 h-10 border-2 border-wiq-cyan/30 border-t-wiq-cyan rounded-full animate-spin" />
        <span className="font-orbitron text-[10px] tracking-[0.3em] uppercase text-wiq-fg-muted">
          Initialising · ESP32 · simulated
        </span>
      </div>
    </div>
  ),
})

export default function GreywaterVizClient() {
  return <GreywaterViz />
}
