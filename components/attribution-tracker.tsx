"use client"

import { useEffect } from "react"
import { usePathname } from "next/navigation"
import { recordPageView } from "@/lib/attribution-store"

// Records the source of each visit before the visitor clicks anywhere, so a
// later trial click or form submit on another page still knows it.
export function AttributionTracker() {
  const pathname = usePathname()

  useEffect(() => {
    recordPageView()
  }, [pathname])

  return null
}
