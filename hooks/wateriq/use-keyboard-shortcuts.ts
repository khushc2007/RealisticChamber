"use client"

import { useEffect } from "react"

export type ShortcutMap = Record<string, (e: KeyboardEvent) => void>

export function useKeyboardShortcuts(map: ShortcutMap, enabled = true) {
  useEffect(() => {
    if (!enabled) return
    const handler = (e: KeyboardEvent) => {
      // Don't trigger on form fields
      const t = e.target as HTMLElement | null
      if (
        t &&
        (t.tagName === "INPUT" ||
          t.tagName === "TEXTAREA" ||
          t.tagName === "SELECT" ||
          t.isContentEditable)
      ) {
        return
      }
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
      const fn = map[key] || map[e.key]
      if (fn) {
        fn(e)
      }
    }
    window.addEventListener("keydown", handler)
    return () => window.removeEventListener("keydown", handler)
  }, [map, enabled])
}
