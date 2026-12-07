// Turns one form submission into everything the funnel needs: its route, the
// contact properties to store, the event that starts its email sequence, the
// internal alert, and the optional CRM webhook body.
//
// Pure — lib/leads.ts does the sending. Relative `.ts` imports so Node's test
// runner can load it directly.

import { channelOf, creditedTouch, type Attribution, type Touch } from "../attribution.ts"
import { EVENT_SCHEMAS, greetingName, routeLead, type LeadSource, type Route } from "./definition.ts"

export type LeadInput = {
  source: LeadSource
  email: string
  firstName?: string
  restaurantName?: string
  locationCount?: number
  phone?: string
  // Which download, for lead magnets ("daily-pl-cheat-sheet").
  leadMagnet?: string
  attribution: Attribution | null
}

/** Every first-touch contact property. Together they describe one visit. */
export const FIRST_TOUCH_KEYS = ["first_utm_source", "first_utm_medium", "first_utm_campaign", "first_landing_page"] as const

export type LeadRecord = {
  route: Route
  channel: string
  // Written on every submission (latest wins).
  properties: Record<string, string | number>
  // Written only when the contact doesn't have them yet — first touch is history.
  firstTouchProperties: Record<string, string>
  eventPayload: Record<string, string | number>
}

export function buildLeadRecord(input: LeadInput): LeadRecord {
  const credited = creditedTouch(input.attribution)
  const channel = channelOf(credited)
  const route = routeLead({ source: input.source, locationCount: input.locationCount, channel })

  const properties: Record<string, string | number> = {
    lead_source: input.source,
    lead_tier: route.tier,
    lead_priority: route.priority,
    channel,
  }
  if (input.restaurantName) properties.restaurant_name = input.restaurantName
  if (input.locationCount) properties.location_count = input.locationCount
  if (input.phone) properties.phone = input.phone
  if (input.leadMagnet) properties.lead_magnet = input.leadMagnet
  const last = input.attribution?.last
  if (last?.utm_source) properties.last_utm_source = last.utm_source
  if (last?.utm_campaign) properties.last_utm_campaign = last.utm_campaign

  const first = input.attribution?.first
  const firstTouchProperties: Record<string, string> = {}
  if (first?.utm_source) firstTouchProperties.first_utm_source = first.utm_source
  else if (first?.referrer_host) firstTouchProperties.first_utm_source = first.referrer_host
  if (first?.utm_medium) firstTouchProperties.first_utm_medium = first.utm_medium
  if (first?.utm_campaign) firstTouchProperties.first_utm_campaign = first.utm_campaign
  if (first?.landing_page) firstTouchProperties.first_landing_page = first.landing_page

  const candidates: Record<string, string | number | undefined> = {
    greeting_name: greetingName(input.firstName),
    channel,
    location_count: input.locationCount,
    tool: input.leadMagnet,
  }
  // Send only what the event declares: Resend validates payloads against the schema.
  const eventPayload: Record<string, string | number> = {}
  for (const key of Object.keys(EVENT_SCHEMAS[route.event])) {
    const value = candidates[key]
    if (value !== undefined && value !== "") eventPayload[key] = value
  }

  return { route, channel, properties, firstTouchProperties, eventPayload }
}

// ---------------------------------------------------------------------------
// Internal alert
// ---------------------------------------------------------------------------

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function describeTouch(touch: Touch | undefined): string {
  if (!touch) return "unknown"
  const parts = [
    touch.utm_source && `source=${touch.utm_source}`,
    touch.utm_medium && `medium=${touch.utm_medium}`,
    touch.utm_campaign && `campaign=${touch.utm_campaign}`,
    touch.utm_term && `term=${touch.utm_term}`,
    touch.gclid && "Google Ads click",
    touch.fbclid && "Meta ad click",
    touch.li_fat_id && "LinkedIn ad click",
    touch.referrer_host && `from ${touch.referrer_host}`,
    touch.landing_page && `landed on ${touch.landing_page}`,
  ].filter(Boolean)
  return parts.length ? parts.join(", ") : "direct"
}

/** The email the team gets for a contact-form lead. Subject leads with what to do. */
export function buildAdminAlert(input: LeadInput, record: LeadRecord): { subject: string; html: string } {
  const { route } = record
  const tag =
    route.tier === "sales"
      ? route.priority === "high"
        ? "[Sales · call today]"
        : "[Sales · reply within the hour]"
      : route.priority === "high"
        ? "[Self-serve · paid click · reply today]"
        : "[Self-serve]"
  const who = input.restaurantName || input.email
  const locations = input.locationCount ? ` · ${input.locationCount} location${input.locationCount === 1 ? "" : "s"}` : ""
  const subject = `${tag} ${who}${locations}`

  const row = (label: string, value: string | undefined) =>
    value ? `<tr><td style="padding:4px 12px 4px 0;color:#666;vertical-align:top;">${label}</td><td style="padding:4px 0;">${escapeHtml(value)}</td></tr>` : ""

  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:600px;color:#111;">
<h2 style="margin:0 0 4px;">New ${route.tier === "sales" ? "sales" : "contact"} lead</h2>
<p style="margin:0 0 16px;"><strong>Next step:</strong> ${escapeHtml(route.action)}</p>
<table style="border-collapse:collapse;font-size:14px;">
${row("Email", input.email)}
${row("Name", input.firstName)}
${row("Phone", input.phone)}
${row("Restaurant", input.restaurantName)}
${row("Locations", input.locationCount ? String(input.locationCount) : undefined)}
${row("Tier", `${route.tier} (${route.priority} priority)`)}
${row("Channel", record.channel)}
${row("First visit", describeTouch(input.attribution?.first))}
${row("Latest visit", describeTouch(input.attribution?.last))}
</table>
<p style="font-size:13px;color:#666;margin-top:16px;">${
    route.tier === "sales"
      ? "Automated follow-ups start in 2 days unless you mark this lead engaged: <code>pnpm funnel:event lead.sales_engaged &lt;email&gt;</code>."
      : "They'll also get the self-serve trial emails; those stop automatically when a trial starts."
  }</p>
</div>`

  return { subject, html }
}

/** Body for LEAD_WEBHOOK_URL (a CRM, Zapier or Slack workflow the team controls). */
export function buildWebhookPayload(input: LeadInput, record: LeadRecord) {
  return {
    type: "lead.created",
    source: input.source,
    tier: record.route.tier,
    priority: record.route.priority,
    next_step: record.route.action,
    channel: record.channel,
    contact: {
      email: input.email,
      first_name: input.firstName ?? null,
      phone: input.phone ?? null,
      restaurant_name: input.restaurantName ?? null,
      location_count: input.locationCount ?? null,
    },
    lead_magnet: input.leadMagnet ?? null,
    attribution: input.attribution,
  }
}
