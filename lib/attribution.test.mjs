import { test } from "node:test"
import assert from "node:assert/strict"
import {
  channelOf,
  creditedTouch,
  decodeAttribution,
  isAcquisitionTouch,
  mergeAttribution,
  parseTouch,
  sanitizeTouch,
  trialLinkParams,
} from "./attribution.ts"

const SITE = ["easyshifthq.com", "app.easyshifthq.com"]
const DAY = 86_400_000
const t0 = new Date("2026-09-01T12:00:00Z")

function touch(search, referrer = "", pathname = "/", now = t0) {
  return parseTouch({ search, referrer, pathname, siteHosts: SITE, now })
}

test("parseTouch keeps campaign params, external referrer host and landing page", () => {
  const t = touch("?utm_source=google&utm_medium=cpc&gclid=abc&other=x", "https://www.google.com/search?q=secret", "/pricing")
  assert.equal(t.utm_source, "google")
  assert.equal(t.utm_medium, "cpc")
  assert.equal(t.gclid, "abc")
  assert.equal(t.other, undefined)
  // Host only: the search query in the referrer must not be kept.
  assert.equal(t.referrer_host, "google.com")
  assert.equal(t.landing_page, "/pricing")
  assert.equal(t.at, t0.toISOString())
})

test("parseTouch ignores our own hosts as referrers and clips long values", () => {
  assert.equal(touch("", "https://easyshifthq.com/blog").referrer_host, undefined)
  assert.equal(touch("", "https://app.easyshifthq.com/").referrer_host, undefined)
  assert.equal(touch("", "not a url").referrer_host, undefined)
  assert.equal(touch(`?utm_campaign=${"x".repeat(500)}`).utm_campaign.length, 120)
})

test("a direct visit is not an acquisition touch; a campaign or referrer is", () => {
  assert.equal(isAcquisitionTouch(touch("")), false)
  assert.equal(isAcquisitionTouch(touch("?utm_source=newsletter")), true)
  assert.equal(isAcquisitionTouch(touch("", "https://reddit.com/r/restaurateur")), true)
})

test("internal navigation keeps first and last touch", () => {
  const ad = touch("?utm_source=google&utm_medium=cpc", "", "/")
  const stored = mergeAttribution(null, ad, t0)
  const later = new Date(t0.getTime() + 60_000)
  const next = mergeAttribution(stored, touch("", "", "/pricing", later), later)
  assert.deepEqual(next, stored)
})

test("a new campaign moves last touch but not first touch", () => {
  const first = touch("", "https://www.google.com/", "/blog/prime-cost-for-restaurants")
  const stored = mergeAttribution(null, first, t0)
  const later = new Date(t0.getTime() + 5 * DAY)
  const email = touch("?utm_source=easyshifthq&utm_medium=email", "", "/pricing", later)
  const next = mergeAttribution(stored, email, later)
  assert.equal(next.first.referrer_host, "google.com")
  assert.equal(next.last.utm_medium, "email")
})

test("first touch expires after 90 days", () => {
  const stored = mergeAttribution(null, touch("?utm_source=old"), t0)
  const later = new Date(t0.getTime() + 91 * DAY)
  const next = mergeAttribution(stored, touch("", "", "/", later), later)
  assert.equal(next.first.utm_source, undefined)
  assert.equal(next.first.at, later.toISOString())
})

test("decodeAttribution survives garbage and strips unknown keys", () => {
  assert.equal(decodeAttribution(null), null)
  assert.equal(decodeAttribution("{"), null)
  assert.equal(decodeAttribution("[]"), null)
  assert.equal(decodeAttribution('{"first":1,"last":{}}'), null)
  const decoded = decodeAttribution(JSON.stringify({ first: { utm_source: "a", evil: "<script>" }, last: { utm_source: 5 } }))
  assert.deepEqual(decoded, { first: { utm_source: "a" }, last: {} })
  assert.deepEqual(sanitizeTouch("nope"), {})
})

test("trialLinkParams credits the latest campaign and keeps the first landing page", () => {
  const attribution = {
    first: touch("", "https://www.google.com/", "/blog/prime-cost-for-restaurants"),
    last: touch("?utm_source=linkedin&utm_medium=paid_social&utm_campaign=q4", "", "/pricing"),
  }
  const params = trialLinkParams(attribution, "/features/scheduling-payroll")
  assert.equal(params.utm_source, "linkedin")
  assert.equal(params.utm_campaign, "q4")
  assert.equal(params.mkt_first_landing_page, "/blog/prime-cost-for-restaurants")
  assert.equal(params.mkt_landing_page, "/features/scheduling-payroll")
  assert.equal(params.mkt_referrer, undefined)
})

test("trialLinkParams falls back to the first touch and passes a referrer when there's no UTM", () => {
  const first = touch("", "https://chatgpt.com/", "/")
  const params = trialLinkParams({ first, last: first }, "/pricing")
  assert.equal(params.mkt_referrer, "chatgpt.com")
  assert.equal(params.utm_source, undefined)
})

test("creditedTouch prefers a campaign last touch, else first, else empty", () => {
  const first = touch("?utm_source=first")
  const direct = touch("")
  assert.equal(creditedTouch({ first, last: direct }).utm_source, "first")
  assert.equal(creditedTouch({ first, last: touch("?utm_source=second") }).utm_source, "second")
  assert.deepEqual(creditedTouch(null), {})
})

test("channelOf classifies common sources", () => {
  const cases = [
    [touch("?gclid=1"), "paid_search"],
    [touch("?utm_source=google&utm_medium=cpc"), "paid_search"],
    [touch("?fbclid=1"), "paid_social"],
    [touch("?utm_source=easyshifthq&utm_medium=email"), "email"],
    [touch("?utm_source=partner-x&utm_medium=partner"), "referral"],
    [touch("?utm_source=podcast&utm_medium=audio"), "audio"],
    [touch("?utm_source=podcast"), "campaign"],
    [touch("", "https://www.google.com/"), "organic_search"],
    [touch("", "https://chatgpt.com/"), "ai_assistant"],
    [touch("", "https://www.perplexity.ai/"), "ai_assistant"],
    [touch("", "https://www.linkedin.com/"), "social"],
    [touch("", "https://toasttab.com/community"), "referral"],
    [touch("", "https://l.facebook.com/"), "social"],
    [touch("", "https://t.co/abc"), "social"],
    // Lookalike hosts are not the service.
    [touch("", "https://www.box.com/"), "referral"],
    [touch("", "https://notchatgpt.com/"), "referral"],
    [touch(""), "direct"],
  ]
  for (const [t, expected] of cases) assert.equal(channelOf(t), expected, JSON.stringify(t))
})
