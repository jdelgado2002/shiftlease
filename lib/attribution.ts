// Where a visitor came from, captured on arrival and kept for the whole visit.
//
// Before this, UTMs only reached the trial link or a lead form when they were
// still in the address bar — one click to /pricing and a paid-search visitor
// became "direct". The pure helpers below decide what to keep; the browser
// storage wrapper lives in lib/attribution-store.ts.
//
// Kept free of imports so `pnpm test` can load it with Node's type stripping.

export const CAMPAIGN_PARAMS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "gclid",
  "fbclid",
  "li_fat_id",
] as const

export type CampaignParam = (typeof CAMPAIGN_PARAMS)[number]

export type Touch = Partial<Record<CampaignParam, string>> & {
  // External site that sent the visitor (host only — never the full URL,
  // which can carry a search query or someone else's session parameters).
  referrer_host?: string
  landing_page?: string
  // ISO timestamp of the visit that produced this touch.
  at?: string
}

export type Attribution = {
  first: Touch
  last: Touch
}

const MAX_VALUE = 120
const MAX_PATH = 500

// How long a first touch is honoured. Restaurant owners research for weeks,
// but a visit from last year says nothing about this one.
export const FIRST_TOUCH_TTL_DAYS = 90

function clip(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value
}

/** Read the campaign parameters, external referrer and landing path of one page view. */
export function parseTouch(input: {
  search: string
  referrer: string
  pathname: string
  siteHosts: readonly string[]
  now: Date
}): Touch {
  const touch: Touch = {}
  const params = new URLSearchParams(input.search)

  for (const key of CAMPAIGN_PARAMS) {
    const value = params.get(key)?.trim()
    if (value) touch[key] = clip(value, MAX_VALUE)
  }

  const host = referrerHost(input.referrer)
  if (host && !input.siteHosts.includes(host)) touch.referrer_host = host

  touch.landing_page = clip(input.pathname || "/", MAX_PATH)
  touch.at = input.now.toISOString()
  return touch
}

function referrerHost(referrer: string): string | null {
  if (!referrer) return null
  try {
    return new URL(referrer).hostname.toLowerCase().replace(/^www\./, "")
  } catch {
    return null
  }
}

/** A touch is a real acquisition signal only when it carries a campaign or an outside referrer. */
export function isAcquisitionTouch(touch: Touch): boolean {
  return Boolean(touch.referrer_host) || CAMPAIGN_PARAMS.some((key) => touch[key])
}

/**
 * Fold one page view into what we already know.
 *
 * - First touch is set once and survives internal navigation, until it is
 *   older than FIRST_TOUCH_TTL_DAYS.
 * - Last touch moves only on a new acquisition signal, so browsing from the
 *   homepage to /pricing does not erase the ad click that brought them.
 */
export function mergeAttribution(
  stored: Attribution | null,
  current: Touch,
  now: Date,
): Attribution {
  const fresh = stored && !isExpired(stored.first, now) ? stored : null

  if (!fresh) return { first: current, last: current }
  if (isAcquisitionTouch(current)) return { first: fresh.first, last: current }
  return fresh
}

function isExpired(touch: Touch, now: Date): boolean {
  if (!touch.at) return true
  const age = now.getTime() - new Date(touch.at).getTime()
  return !(age >= 0 && age < FIRST_TOUCH_TTL_DAYS * 86_400_000)
}

/** Parse storage contents defensively; anything unexpected is treated as no history. */
export function decodeAttribution(raw: string | null): Attribution | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as unknown
    if (!value || typeof value !== "object") return null
    const { first, last } = value as Record<string, unknown>
    if (!first || typeof first !== "object" || !last || typeof last !== "object") return null
    return { first: sanitizeTouch(first), last: sanitizeTouch(last) }
  } catch {
    return null
  }
}

const TOUCH_KEYS = [...CAMPAIGN_PARAMS, "referrer_host", "landing_page", "at"] as const

/** Keep only known string keys at bounded length. Used on anything a browser sends us. */
export function sanitizeTouch(value: unknown): Touch {
  const touch: Touch = {}
  if (!value || typeof value !== "object") return touch
  const record = value as Record<string, unknown>
  for (const key of TOUCH_KEYS) {
    const v = record[key]
    if (typeof v === "string" && v.trim()) {
      touch[key] = clip(v.trim(), key === "landing_page" ? MAX_PATH : MAX_VALUE)
    }
  }
  return touch
}

/** The touch that best explains a conversion: the latest campaign if there was one, else the first visit. */
export function creditedTouch(attribution: Attribution | null): Touch {
  if (!attribution) return {}
  return isAcquisitionTouch(attribution.last) ? attribution.last : attribution.first
}

/**
 * The query parameters handed to the app when a visitor starts a trial, so the
 * app can credit the signup to the campaign that earned it. Last-touch
 * campaign values win; the first landing page is kept separately.
 */
export function trialLinkParams(attribution: Attribution, currentPath: string): Record<string, string> {
  const out: Record<string, string> = {}
  const source = creditedTouch(attribution)

  for (const key of CAMPAIGN_PARAMS) {
    const value = source[key]
    if (value) out[key] = value
  }
  if (source.referrer_host && !out.utm_source) out.mkt_referrer = source.referrer_host
  if (attribution.first.landing_page) out.mkt_first_landing_page = attribution.first.landing_page
  out.mkt_landing_page = currentPath
  return out
}

/** Flat channel label for routing, reporting and CRM fields. */
export function channelOf(touch: Touch): string {
  const medium = touch.utm_medium?.toLowerCase() ?? ""
  if (touch.gclid || /^(cpc|ppc|paid|paidsearch|paid_search)$/.test(medium)) return "paid_search"
  if (touch.fbclid || touch.li_fat_id || /paid_?social/.test(medium)) return "paid_social"
  if (medium === "email" || medium === "nurture") return "email"
  if (medium === "referral" || medium === "partner" || medium === "affiliate") return "referral"
  if (touch.utm_source) return medium || "campaign"
  const host = touch.referrer_host ?? ""
  if (/(^|\.)(google|bing|duckduckgo|yahoo|ecosia|brave)\./.test(host)) return "organic_search"
  // Whole domain or a subdomain of it, so box.com is not x.com.
  if (/(^|\.)(chatgpt\.com|openai\.com|perplexity\.ai|claude\.ai|gemini\.google\.com|copilot\.microsoft\.com)$/.test(host)) return "ai_assistant"
  if (/(^|\.)(facebook\.com|fb\.com|instagram\.com|linkedin\.com|lnkd\.in|reddit\.com|youtube\.com|youtu\.be|tiktok\.com|x\.com|twitter\.com|t\.co)$/.test(host)) return "social"
  if (host) return "referral"
  return "direct"
}
