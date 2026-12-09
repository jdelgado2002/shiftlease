// Browser side of lib/attribution.ts: remember where this visitor came from.
//
// localStorage is a convenience here, not a source of truth. It can be empty,
// blocked or throw (private windows, cleared site data), so every access is
// wrapped and the fallback is simply "what the current URL says".

import {
  decodeAttribution,
  mergeAttribution,
  parseTouch,
  type Attribution,
} from "@/lib/attribution"

const STORAGE_KEY = "esh_attribution_v1"
const SITE_HOSTS = ["easyshifthq.com", "app.easyshifthq.com"] as const

// document.referrer does not change on client-side navigation, so after the
// first page view it would make every internal click look like a fresh visit
// from Google. Only the page view that loaded the document gets to use it.
let documentRecorded = false
// Survives client-side navigation when localStorage is unavailable.
let memory: Attribution | null = null
// Set when the last write failed: storage then holds an older record than
// `memory`, and reading it back would credit the wrong campaign.
let storageBehind = false

function currentTouch() {
  return parseTouch({
    search: globalThis.location.search,
    referrer: documentRecorded ? "" : document.referrer,
    pathname: globalThis.location.pathname,
    siteHosts: SITE_HOSTS,
    now: new Date(),
  })
}

function readStored(): Attribution | null {
  if (storageBehind) return memory
  try {
    return decodeAttribution(globalThis.localStorage.getItem(STORAGE_KEY)) ?? memory
  } catch {
    return memory
  }
}

/** Record this page view. Called once per navigation by <AttributionTracker />. */
export function recordPageView(): Attribution | null {
  if (globalThis.window === undefined) return null
  const merged = mergeAttribution(readStored(), currentTouch(), new Date())
  documentRecorded = true
  memory = merged
  try {
    globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(merged))
    storageBehind = false
  } catch {
    storageBehind = true
    // Storage blocked — `memory` carries it for the rest of this visit.
  }
  return merged
}

/** Everything known about this visitor's source, including the current page view. */
export function getAttribution(): Attribution | null {
  if (globalThis.window === undefined) return null
  return mergeAttribution(readStored(), currentTouch(), new Date())
}
