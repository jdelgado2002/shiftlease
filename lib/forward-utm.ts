import { trialLinkParams } from "@/lib/attribution"
import { getAttribution } from "@/lib/attribution-store"

// Append the visitor's campaign source to an app link, so a trial started from
// /pricing still credits the ad or article that first brought them here.
export function forwardUtmParams(baseUrl: string): string {
  if (globalThis.window === undefined) return baseUrl

  try {
    const url = new URL(baseUrl)
    const attribution = getAttribution()
    if (!attribution) return baseUrl

    for (const [key, value] of Object.entries(trialLinkParams(attribution, globalThis.location.pathname))) {
      url.searchParams.set(key, value)
    }

    return url.toString()
  } catch {
    return baseUrl
  }
}
