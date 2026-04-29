import type { Metadata } from "next"
import { Orbitron, JetBrains_Mono, Rajdhani } from "next/font/google"
import { Analytics } from "@vercel/analytics/next"
import "./globals.css"

const orbitron = Orbitron({
  subsets: ["latin"],
  variable: "--font-orbitron",
  weight: ["400", "500", "600", "700", "800"],
})
const jetbrains = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains",
  weight: ["400", "500", "600"],
})
const rajdhani = Rajdhani({
  subsets: ["latin"],
  variable: "--font-rajdhani",
  weight: ["300", "400", "500", "600", "700"],
})

export const metadata: Metadata = {
  title: "WATER·IQ — Greywater Visualizer",
  description:
    "Real-time visualization of an electrocoagulation greywater treatment cell with Blender-grade PBR rendering, classification, and sensor telemetry.",
  generator: "v0.app",
}

export const viewport = {
  themeColor: "#020b14",
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="en" className={`${orbitron.variable} ${jetbrains.variable} ${rajdhani.variable} bg-wiq-bg`}>
      <body className="font-rajdhani antialiased text-wiq-fg">
        {children}
        {process.env.NODE_ENV === "production" && <Analytics />}
      </body>
    </html>
  )
}
