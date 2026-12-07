// The lead funnel, as code.
//
// Everything that decides what happens to a lead after it lands lives here:
// the events the site and the app send, how a lead is routed, the contact
// properties kept on it, every email in every sequence, and the automation
// graphs that send them. `scripts/provision-funnel.ts` pushes this file to
// Resend (templates + automations); `lib/leads.ts` sends the events.
//
// Kept free of runtime imports so `pnpm test` and the provisioning script can
// load it directly with Node's type stripping.
//
// Copy rule: every fact in an email must already be true on the site —
// pricing, POS list, trial terms, prime-cost bands from the blog. No invented
// customers, quotes or statistics.

export const SITE_URL = "https://easyshifthq.com"
export const APP_URL = "https://app.easyshifthq.com"

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

export const FUNNEL_EVENTS = {
  // Sent by this site.
  leadMagnetDownloaded: "lead.magnet_downloaded",
  contactSelfServe: "lead.contact_self_serve",
  contactSales: "lead.contact_sales",
  // Sent by the team (scripts/funnel-event.ts) once a person has talked to a
  // multi-location lead, so the automated follow-ups stop.
  salesEngaged: "lead.sales_engaged",
  // Sent by the app (app.easyshifthq.com). See docs/lead-funnel.md.
  trialStarted: "trial.started",
  trialActivated: "trial.activated",
  subscriptionStarted: "subscription.started",
} as const

export type FunnelEvent = (typeof FUNNEL_EVENTS)[keyof typeof FUNNEL_EVENTS]

type SchemaType = "string" | "number" | "boolean" | "date"

// Registered in Resend so payloads are validated. Every event carries
// greeting_name because templates cannot fall back on a missing event field.
export const EVENT_SCHEMAS: Record<FunnelEvent, Record<string, SchemaType>> = {
  "lead.magnet_downloaded": { greeting_name: "string", tool: "string", channel: "string" },
  "lead.contact_self_serve": { greeting_name: "string", location_count: "number", channel: "string" },
  "lead.contact_sales": { greeting_name: "string", location_count: "number", channel: "string" },
  "lead.sales_engaged": { outcome: "string" },
  "trial.started": { greeting_name: "string", trial_ends_on: "string", plan: "string" },
  "trial.activated": { milestone: "string" },
  "subscription.started": { plan: "string", location_count: "number" },
}

// ---------------------------------------------------------------------------
// Contact properties (what a lead looks like in Resend's contact list)
// ---------------------------------------------------------------------------

export const CONTACT_PROPERTIES = [
  { key: "lead_source", type: "string" }, // lead_magnet | contact_form
  { key: "lead_tier", type: "string" }, // sales | self_serve | nurture
  { key: "lead_priority", type: "string" }, // high | normal
  { key: "restaurant_name", type: "string" },
  { key: "location_count", type: "number" },
  { key: "phone", type: "string" },
  { key: "channel", type: "string" }, // paid_search, organic_search, referral, ...
  { key: "first_utm_source", type: "string" },
  { key: "first_utm_medium", type: "string" },
  { key: "first_utm_campaign", type: "string" },
  { key: "first_landing_page", type: "string" },
  { key: "last_utm_source", type: "string" },
  { key: "last_utm_campaign", type: "string" },
  { key: "lead_magnet", type: "string" },
] as const

export type ContactPropertyKey = (typeof CONTACT_PROPERTIES)[number]["key"]

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

export type LeadSource = "lead_magnet" | "contact_form"
export type LeadTier = "sales" | "self_serve" | "nurture"

export type Route = {
  tier: LeadTier
  priority: "high" | "normal"
  event: FunnelEvent
  // One line a person can act on, shown in the internal alert.
  action: string
}

// Multi-location operators get a person; everyone else gets the self-serve
// trial. This mirrors the market: 7shifts runs a free single-location tier,
// Toast sells multi-unit through sales. Groups of 3+ are where volume
// discounts start, so they are the highest-value conversations.
export const SALES_MIN_LOCATIONS = 2
export const HIGH_PRIORITY_MIN_LOCATIONS = 3

const PAID_CHANNELS = new Set(["paid_search", "paid_social"])

export function routeLead(input: {
  source: LeadSource
  locationCount?: number | null
  channel?: string
}): Route {
  const locations = input.locationCount ?? 0

  if (input.source === "contact_form" && locations >= SALES_MIN_LOCATIONS) {
    return {
      tier: "sales",
      priority: locations >= HIGH_PRIORITY_MIN_LOCATIONS ? "high" : "normal",
      event: FUNNEL_EVENTS.contactSales,
      action:
        locations >= HIGH_PRIORITY_MIN_LOCATIONS
          ? "Call today — multi-unit group in the volume-discount range."
          : "Reply personally within 1 business hour and offer a walkthrough.",
    }
  }

  if (input.source === "contact_form") {
    return {
      // Someone who asked a question has more intent than a download, and
      // paid clicks cost money — both get a same-day human reply.
      tier: "self_serve",
      priority: input.channel && PAID_CHANNELS.has(input.channel) ? "high" : "normal",
      event: FUNNEL_EVENTS.contactSelfServe,
      action: "Answer their question within 24 hours and point them to the free trial.",
    }
  }

  return {
    tier: "nurture",
    priority: "normal",
    event: FUNNEL_EVENTS.leadMagnetDownloaded,
    action: "No action — the P&L email sequence handles it.",
  }
}

/** The name an email greets someone by. Never empty: templates cannot fall back on a missing event field. */
export function greetingName(firstName?: string | null): string {
  const trimmed = firstName?.trim().split(/\s+/)[0] ?? ""
  return trimmed ? trimmed.slice(0, 40) : "there"
}

// ---------------------------------------------------------------------------
// Email templates
// ---------------------------------------------------------------------------

export type FunnelConfig = {
  fromEmail: string
  replyTo: string
  // CAN-SPAM requires a valid physical postal address in commercial email.
  postalAddress: string
  // Optional scheduling link (Cal.com, Calendly, HubSpot meetings...). Without
  // one, emails ask the reader to reply with times instead.
  bookingUrl?: string
}

export type TemplateVariable = { key: string; type: "string"; fallbackValue: string }

export type TemplateDef = {
  alias: string
  name: string
  subject: string
  html: string
  variables: TemplateVariable[]
}

const GREETING: TemplateVariable = { key: "GREETING_NAME", type: "string", fallbackValue: "there" }
const TRIAL_ENDS_ON: TemplateVariable = { key: "TRIAL_ENDS_ON", type: "string", fallbackValue: "soon" }

/** App link carrying the sequence and step, so trials started from email are credited to it. */
export function trialLink(campaign: string, content: string): string {
  const url = new URL(APP_URL)
  url.searchParams.set("utm_source", "easyshifthq")
  url.searchParams.set("utm_medium", "email")
  url.searchParams.set("utm_campaign", campaign)
  url.searchParams.set("utm_content", content)
  return url.toString()
}

function siteLink(path: string, campaign: string, content: string): string {
  const url = new URL(path, SITE_URL)
  url.searchParams.set("utm_source", "easyshifthq")
  url.searchParams.set("utm_medium", "email")
  url.searchParams.set("utm_campaign", campaign)
  url.searchParams.set("utm_content", content)
  return url.toString()
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function button(href: string, label: string): string {
  return `<p style="margin:24px 0;"><a href="${escapeHtml(href)}" style="background:#111;color:#fff;padding:12px 20px;border-radius:999px;text-decoration:none;font-weight:600;display:inline-block;">${label}</a></p>`
}

function layout(cfg: FunnelConfig, body: string): string {
  return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;color:#111;font-size:15px;line-height:1.55;">
${body}
<hr style="border:none;border-top:1px solid #e5e5e5;margin:32px 0 16px;" />
<p style="font-size:12px;color:#666;line-height:1.5;">You're getting this because you signed up on easyshifthq.com. Reply any time — a person reads every reply.<br />
<a href="{{{RESEND_UNSUBSCRIBE_URL}}}" style="color:#666;">Unsubscribe</a> · EasyShiftHQ · ${escapeHtml(cfg.postalAddress)}</p>
</div>`
}

function talkToUs(cfg: FunnelConfig, campaign: string, content: string): string {
  if (!cfg.bookingUrl) return "reply with two times that work and we'll call you"
  const url = new URL(cfg.bookingUrl)
  url.searchParams.set("utm_source", "easyshifthq")
  url.searchParams.set("utm_medium", "email")
  url.searchParams.set("utm_campaign", campaign)
  url.searchParams.set("utm_content", content)
  return `<a href="${escapeHtml(url.toString())}">pick a time here</a>`
}

const POS_LIST = "Square, Toast, Clover, Shift4, Focus POS and Revel"

// The "should I stop sending these?" email ends both the nurture and the
// self-serve sequences. Each gets its own copy so its links credit its own
// campaign and step.
function lastNote(cfg: FunnelConfig, alias: string, name: string, campaign: string, step: string): TemplateDef {
  return {
    alias,
    name,
    subject: "Should I stop sending these?",
    variables: [GREETING],
    html: layout(
      cfg,
      `<p>Hi {{{GREETING_NAME}}},</p>
<p>This is the last email in this series. If the timing is wrong, no problem — you'll only hear from us occasionally from here.</p>
<p>Three ways I can help, if they're useful:</p>
<ul>
<li>Want to see it on your own numbers? <a href="${trialLink(campaign, `${step}-trial`)}">Start your free first month</a> — no card.</li>
<li>Run more than one location? ${talkToUs(cfg, campaign, `${step}-call`)} — we'll walk through it together.</li>
<li>Stuck on something specific — a food cost that won't come down, a schedule that won't balance? Hit reply. A person answers.</li>
</ul>
<p>— The EasyShiftHQ team</p>`,
    ),
  }
}

export function buildTemplates(cfg: FunnelConfig): TemplateDef[] {
  const n = "nurture"
  const s = "self-serve"
  const sales = "sales"
  const t = "trial-onboarding"

  return [
    // --- Lead magnet → trial nurture ------------------------------------
    {
      alias: "nurture-1-read-your-numbers",
      name: "Nurture 1 — Read last night's numbers",
      subject: "Did last night's numbers make sense?",
      variables: [GREETING],
      html: layout(
        cfg,
        `<p>Hi {{{GREETING_NAME}}},</p>
<p>Quick follow-up on the Daily P&amp;L cheat sheet. The one number worth checking every morning is <strong>prime cost</strong> — food plus labor, as a share of sales:</p>
<ul>
<li><strong>Under 55%</strong> — healthy</li>
<li><strong>55–60%</strong> — okay, watch it</li>
<li><strong>Over 60%</strong> — you're bleeding</li>
</ul>
<p>If yesterday came in over 60%, the cause is usually one of three things: a slow night you were staffed for as a busy one, a manager stuck on the line, or product you paid for that never got sold.</p>
<p>The worked example is here: <a href="${siteLink("/blog/prime-cost-for-restaurants", n, "1-article")}">Prime cost for restaurants</a>.</p>
<p>— The EasyShiftHQ team</p>`,
      ),
    },
    {
      alias: "nurture-2-labor",
      name: "Nurture 2 — Labor is the lever you control",
      subject: "The number you can change before tonight",
      variables: [GREETING],
      html: layout(
        cfg,
        `<p>Hi {{{GREETING_NAME}}},</p>
<p>Food cost moves slowly — it takes a menu change or a new supplier. Labor moves by the shift. That makes it the part of prime cost you can fix before tonight's service.</p>
<p>The catch: most schedules are written against last week's sales, and labor % is only known after payroll. By then it's two weeks too late.</p>
<p>EasyShiftHQ tracks labor from your team's actual time-clock punches, so yesterday's labor % is on your daily P&amp;L this morning. On the Growth plan, scheduling shows you the labor cost of the week <em>before you commit</em>.</p>
${button(trialLink(n, "2-labor"), "Try your first month free")}
<p>No credit card. Or read the long version first: <a href="${siteLink("/blog/restaurant-labor-cost-percentage", n, "2-article")}">Restaurant labor cost percentage</a>.</p>
<p>— The EasyShiftHQ team</p>`,
      ),
    },
    {
      alias: "nurture-3-automatic",
      name: "Nurture 3 — The cheat sheet, without the spreadsheet",
      subject: "Your daily P&L, without the spreadsheet",
      variables: [GREETING],
      html: layout(
        cfg,
        `<p>Hi {{{GREETING_NAME}}},</p>
<p>The cheat sheet works — if someone fills it in every night. Most weeks, nobody does.</p>
<p>EasyShiftHQ fills it in for you. It reads your POS (${POS_LIST}), your team's actual clocked labor and your inventory, and every morning your P&amp;L for yesterday is waiting.</p>
<p>Setup is connecting your POS and adding your team. Pricing starts at $99 per location per month, with no contracts and no setup fees — and the first month is free, no card.</p>
${button(trialLink(n, "3-automatic"), "Start your free trial")}
<p>— The EasyShiftHQ team</p>`,
      ),
    },
    lastNote(cfg, "nurture-4-last-note", "Nurture 4 — Last note", n, "4"),

    // --- Contact form, single location → self-serve trial ----------------
    {
      alias: "self-serve-1-try-it",
      name: "Self-serve 1 — Try it on your own numbers",
      subject: "The fastest way to see if EasyShiftHQ fits",
      variables: [GREETING],
      html: layout(
        cfg,
        `<p>Hi {{{GREETING_NAME}}},</p>
<p>Thanks again for reaching out — if we haven't answered your question yet, we will shortly.</p>
<p>In the meantime, the fastest way to know whether EasyShiftHQ fits your restaurant is to see it with your own sales and labor. The first month is free, and you need no credit card, and it connects to ${POS_LIST}.</p>
${button(trialLink(s, "1-trial"), "Start your free trial")}
<p>— The EasyShiftHQ team</p>`,
      ),
    },
    {
      alias: "self-serve-2-first-step",
      name: "Self-serve 2 — The first step",
      subject: "Where to start in your first 10 minutes",
      variables: [GREETING],
      html: layout(
        cfg,
        `<p>Hi {{{GREETING_NAME}}},</p>
<p>If you do try EasyShiftHQ, start by connecting your POS. Everything else — the daily P&amp;L, labor %, food cost — is built from those sales, so it's the step that makes the rest light up.</p>
<p>If your POS isn't on our list (${POS_LIST}), reply and tell us which one you use.</p>
${button(trialLink(s, "2-trial"), "Start your free trial")}
<p>— The EasyShiftHQ team</p>`,
      ),
    },
    lastNote(cfg, "self-serve-3-last-note", "Self-serve 3 — Last note", s, "3"),

    // --- Contact form, multi-location → sales-assisted -------------------
    {
      alias: "sales-1-multi-location",
      name: "Sales 1 — Multi-location follow-up",
      subject: "Running EasyShiftHQ across your locations",
      variables: [GREETING],
      html: layout(
        cfg,
        `<p>Hi {{{GREETING_NAME}}},</p>
<p>Following up on your note. With more than one location, the question usually isn't "what's my labor %" — it's "which location is dragging the group down, and why". EasyShiftHQ gives each location its own daily P&amp;L, built from its POS and its team's actual clocked hours.</p>
<p>Pricing is per location, with automatic volume discounts: 5% off at 3–5 locations, 10% at 6–10, 15% at 11+.</p>
<p>Two ways forward, whichever suits you:</p>
<ul>
<li>A 20-minute walkthrough on your numbers — ${talkToUs(cfg, sales, "1-call")}.</li>
<li>Or start with one location yourself: <a href="${trialLink(sales, "1-trial")}">first month free</a>, no card.</li>
</ul>
<p>— The EasyShiftHQ team</p>`,
      ),
    },
    {
      alias: "sales-2-last-note",
      name: "Sales 2 — Last note",
      subject: "Closing the loop",
      variables: [GREETING],
      html: layout(
        cfg,
        `<p>Hi {{{GREETING_NAME}}},</p>
<p>I haven't heard back, so I'll assume the timing isn't right and stop following up.</p>
<p>If that changes — a new location opening, a labor number that won't come down, a POS switch — ${talkToUs(cfg, sales, "2-call")}, or just reply to this email.</p>
<p>— The EasyShiftHQ team</p>`,
      ),
    },

    // --- Trial onboarding (triggered by the app) -------------------------
    {
      alias: "trial-1-welcome",
      name: "Trial 1 — Welcome, connect your POS",
      subject: "Your trial is live — start with your POS",
      variables: [GREETING, TRIAL_ENDS_ON],
      html: layout(
        cfg,
        `<p>Hi {{{GREETING_NAME}}},</p>
<p>Your EasyShiftHQ trial is live and runs until {{{TRIAL_ENDS_ON}}}.</p>
<p>One step matters more than the rest: <strong>connect your POS</strong>. Your daily P&amp;L, labor % and food cost are all built from those sales — until it's connected, the dashboards have nothing to show you.</p>
${button(trialLink(t, "1-connect-pos"), "Connect your POS")}
<p>Stuck, or your POS isn't listed? Reply to this email — we'll help you get set up.</p>
<p>— The EasyShiftHQ team</p>`,
      ),
    },
    {
      alias: "trial-2-stuck",
      name: "Trial 2 — Not activated after 2 days",
      subject: "Want us to set it up with you?",
      variables: [GREETING],
      html: layout(
        cfg,
        `<p>Hi {{{GREETING_NAME}}},</p>
<p>It looks like your POS isn't connected yet, so EasyShiftHQ can't show you your numbers.</p>
<p>That's usually a login you don't have handy, or a POS setting only the owner can change. Either way, reply with which POS you use and we'll walk you through it — or do it together on a short call: ${talkToUs(cfg, t, "2-call")}.</p>
${button(trialLink(t, "2-connect-pos"), "Connect your POS")}
<p>— The EasyShiftHQ team</p>`,
      ),
    },
    {
      alias: "trial-3-setup-call",
      name: "Trial 3 — Offer a setup call",
      subject: "15 minutes and your P&L is running",
      variables: [GREETING],
      html: layout(
        cfg,
        `<p>Hi {{{GREETING_NAME}}},</p>
<p>You're five days into your trial and your POS still isn't connected. Rather than another email, let's just do it together — ${talkToUs(cfg, t, "3-call")}. Bring your POS login.</p>
<p>If EasyShiftHQ isn't a fit, reply and tell us why. It genuinely helps.</p>
<p>— The EasyShiftHQ team</p>`,
      ),
    },
    {
      alias: "trial-4-choose-plan",
      name: "Trial 4 — Activated, choose a plan",
      subject: "Keep your daily P&L running",
      variables: [GREETING, TRIAL_ENDS_ON],
      html: layout(
        cfg,
        `<p>Hi {{{GREETING_NAME}}},</p>
<p>Your numbers are flowing — you've seen what a daily P&amp;L looks like with real sales and real clocked labor.</p>
<p>Your trial ends {{{TRIAL_ENDS_ON}}}. To keep it running, pick the plan that matches how you use it:</p>
<ul>
<li><strong>Starter — $99/location/month:</strong> daily P&amp;L, labor cost tracking, basic inventory and your POS integration.</li>
<li><strong>Growth — $199/location/month:</strong> adds employee scheduling, invoice scanning for inventory and AI alerts.</li>
<li><strong>Pro — $299/location/month:</strong> adds bank connections, auto-reconciliation, check printing and payroll reports.</li>
</ul>
<p>Annual billing saves 17%. <a href="${siteLink("/pricing", t, "4-pricing")}">Compare every feature</a>.</p>
${button(trialLink(t, "4-choose-plan"), "Choose your plan")}
<p>No contracts, no setup fees. Questions about which plan? Reply.</p>
<p>— The EasyShiftHQ team</p>`,
      ),
    },
    {
      alias: "trial-5-ending",
      name: "Trial 5 — Trial ending",
      subject: "Your trial ends {{{TRIAL_ENDS_ON}}}",
      variables: [GREETING, TRIAL_ENDS_ON],
      html: layout(
        cfg,
        `<p>Hi {{{GREETING_NAME}}},</p>
<p>Your EasyShiftHQ trial ends {{{TRIAL_ENDS_ON}}}. Choose a plan to keep your daily P&amp;L, schedules and inventory running without a gap.</p>
${button(trialLink(t, "5-choose-plan"), "Choose your plan")}
<p>Need a few more days to decide, or didn't get to set it up properly? Reply and ask — we'd rather extend your trial than have you decide on an empty dashboard.</p>
<p>— The EasyShiftHQ team</p>`,
      ),
    },
  ]
}

// ---------------------------------------------------------------------------
// Automations
// ---------------------------------------------------------------------------

// Local mirror of Resend's automation graph types, so this file needs no
// runtime import. The provisioning script type-checks it against the SDK.
export type Step =
  | { key: string; type: "trigger"; config: { eventName: string } }
  | { key: string; type: "delay"; config: { duration: string } }
  | { key: string; type: "wait_for_event"; config: { eventName: string; timeout?: string } }
  | {
      key: string
      type: "send_email"
      config: { template: { id: string; variables?: Record<string, string | { var: string }> } }
    }

export type Connection = {
  from: string
  to: string
  type?: "default" | "timeout" | "event_received"
}

export type AutomationDef = {
  name: string
  // What this sequence is for, in one sentence (shown by the provisioning dry run).
  purpose: string
  steps: Step[]
  connections: Connection[]
}

// Every template reads GREETING_NAME and TRIAL_ENDS_ON from the trigger event.
// A template ignores variables it doesn't declare, so one mapping serves all.
const EVENT_VARS = {
  GREETING_NAME: { var: "event.greeting_name" },
}
const TRIAL_VARS = {
  GREETING_NAME: { var: "event.greeting_name" },
  TRIAL_ENDS_ON: { var: "event.trial_ends_on" },
}

class Graph {
  steps: Step[] = []
  connections: Connection[] = []

  private templateId: (alias: string) => string

  constructor(templateId: (alias: string) => string) {
    this.templateId = templateId
  }

  trigger(key: string, eventName: string) {
    this.steps.push({ key, type: "trigger", config: { eventName } })
    return this
  }

  send(key: string, alias: string, variables: Record<string, { var: string }>) {
    this.steps.push({
      key,
      type: "send_email",
      config: { template: { id: this.templateId(alias), variables } },
    })
    return this
  }

  // Waits for `eventName`; on timeout the sequence continues, on the event it
  // stops (no outgoing event_received connection) unless `onEvent` is given.
  waitFor(key: string, eventName: string, timeout: string) {
    this.steps.push({ key, type: "wait_for_event", config: { eventName, timeout } })
    return this
  }

  link(from: string, to: string, type: Connection["type"] = "default") {
    this.connections.push({ from, to, type })
    return this
  }
}

export function buildAutomations(templateId: (alias: string) => string): AutomationDef[] {
  const E = FUNNEL_EVENTS

  // Lead magnet → trial. Every wait exits the moment a trial starts.
  // Timeline: day 1, 4, 8, 14.
  const nurture = new Graph(templateId)
    .trigger("start", E.leadMagnetDownloaded)
    .waitFor("wait_d1", E.trialStarted, "1 day")
    .send("email_1", "nurture-1-read-your-numbers", EVENT_VARS)
    .waitFor("wait_d4", E.trialStarted, "3 days")
    .send("email_2", "nurture-2-labor", EVENT_VARS)
    .waitFor("wait_d8", E.trialStarted, "4 days")
    .send("email_3", "nurture-3-automatic", EVENT_VARS)
    .waitFor("wait_d14", E.trialStarted, "6 days")
    .send("email_4", "nurture-4-last-note", EVENT_VARS)
    .link("start", "wait_d1")
    .link("wait_d1", "email_1", "timeout")
    .link("email_1", "wait_d4")
    .link("wait_d4", "email_2", "timeout")
    .link("email_2", "wait_d8")
    .link("wait_d8", "email_3", "timeout")
    .link("email_3", "wait_d14")
    .link("wait_d14", "email_4", "timeout")

  // Single-location contact → self-serve trial. A person answers the
  // question itself; these emails only push toward the trial.
  // Timeline: day 1, 4, 10.
  const selfServe = new Graph(templateId)
    .trigger("start", E.contactSelfServe)
    .waitFor("wait_d1", E.trialStarted, "1 day")
    .send("email_1", "self-serve-1-try-it", EVENT_VARS)
    .waitFor("wait_d4", E.trialStarted, "3 days")
    .send("email_2", "self-serve-2-first-step", EVENT_VARS)
    .waitFor("wait_d10", E.trialStarted, "6 days")
    .send("email_3", "self-serve-3-last-note", EVENT_VARS)
    .link("start", "wait_d1")
    .link("wait_d1", "email_1", "timeout")
    .link("email_1", "wait_d4")
    .link("wait_d4", "email_2", "timeout")
    .link("email_2", "wait_d10")
    .link("wait_d10", "email_3", "timeout")

  // Multi-location contact → sales. The site sends a personal reply at once
  // and alerts the team; these are the backstop if nobody connects. The team
  // stops them with `pnpm funnel:event lead.sales_engaged <email>`.
  // Timeline: day 2, 7.
  const sales = new Graph(templateId)
    .trigger("start", E.contactSales)
    .waitFor("wait_d2", E.salesEngaged, "2 days")
    .send("email_1", "sales-1-multi-location", EVENT_VARS)
    .waitFor("wait_d7", E.salesEngaged, "5 days")
    .send("email_2", "sales-2-last-note", EVENT_VARS)
    .link("start", "wait_d2")
    .link("wait_d2", "email_1", "timeout")
    .link("email_1", "wait_d7")
    .link("wait_d7", "email_2", "timeout")

  // Trial onboarding, triggered by the app. Two tracks:
  //   not activated → nudges and a setup-call offer (sales assist);
  //   activated     → a plan-choice email, then the ending reminder.
  // Branches are duplicated rather than merged so each one lands its
  // "choose a plan" and "trial ending" emails near day 23 and day 27 of the
  // 30-day (first month free) trial.
  const trial = new Graph(templateId)
    .trigger("start", E.trialStarted)
    .send("welcome", "trial-1-welcome", TRIAL_VARS)
    .waitFor("act_d2", E.trialActivated, "2 days")
    .send("stuck", "trial-2-stuck", TRIAL_VARS)
    .waitFor("act_d5", E.trialActivated, "3 days")
    .send("setup_call", "trial-3-setup-call", TRIAL_VARS)
    .waitFor("act_d9", E.trialActivated, "4 days")
    // Never activated by day 9: straight to the ending reminder on day 27.
    .waitFor("never_sub_d27", E.subscriptionStarted, "18 days")
    .send("never_ending", "trial-5-ending", TRIAL_VARS)
    .link("start", "welcome")
    .link("welcome", "act_d2")
    .link("act_d2", "stuck", "timeout")
    .link("stuck", "act_d5")
    .link("act_d5", "setup_call", "timeout")
    .link("setup_call", "act_d9")
    .link("act_d9", "never_sub_d27", "timeout")
    .link("never_sub_d27", "never_ending", "timeout")

  // Activated tracks, one per window, each timed to ~day 23 and ~day 27.
  // A wait starts when the activation arrives, so later windows wait less.
  const activatedTracks: Array<[from: string, prefix: string, toPlan: string, toEnd: string]> = [
    ["act_d2", "a", "21 days", "4 days"], // activated within 2 days
    ["act_d5", "b", "18 days", "4 days"], // activated day 2–5
    ["act_d9", "c", "14 days", "4 days"], // activated day 5–9
  ]
  for (const [from, p, toPlan, toEnd] of activatedTracks) {
    trial
      .waitFor(`${p}_sub_plan`, E.subscriptionStarted, toPlan)
      .send(`${p}_choose_plan`, "trial-4-choose-plan", TRIAL_VARS)
      .waitFor(`${p}_sub_end`, E.subscriptionStarted, toEnd)
      .send(`${p}_ending`, "trial-5-ending", TRIAL_VARS)
      .link(from, `${p}_sub_plan`, "event_received")
      .link(`${p}_sub_plan`, `${p}_choose_plan`, "timeout")
      .link(`${p}_choose_plan`, `${p}_sub_end`)
      .link(`${p}_sub_end`, `${p}_ending`, "timeout")
  }

  return [
    {
      name: "EasyShiftHQ · Lead magnet → trial",
      purpose: "Turn cheat-sheet downloads into trials; stops when a trial starts.",
      ...pick(nurture),
    },
    {
      name: "EasyShiftHQ · Contact (1 location) → self-serve trial",
      purpose: "Push single-location enquiries to the free trial; stops when a trial starts.",
      ...pick(selfServe),
    },
    {
      name: "EasyShiftHQ · Contact (multi-location) → sales follow-up",
      purpose: "Back up the team's personal reply to groups; stops on lead.sales_engaged.",
      ...pick(sales),
    },
    {
      name: "EasyShiftHQ · Trial onboarding",
      purpose: "Get trials to connect their POS, then to choose a plan; stops on activation/subscription.",
      ...pick(trial),
    },
  ]
}

function pick(graph: Graph) {
  return { steps: graph.steps, connections: graph.connections }
}

/**
 * Structural check for an automation graph: one trigger, every connection
 * points at real steps, every non-trigger step is reachable, and branch types
 * are only used on wait steps. Run by the tests and before provisioning.
 */
export function validateAutomation(def: AutomationDef): string[] {
  const problems: string[] = []
  const keys = new Set<string>()
  for (const step of def.steps) {
    if (keys.has(step.key)) problems.push(`duplicate step key "${step.key}"`)
    keys.add(step.key)
  }

  const triggers = def.steps.filter((s) => s.type === "trigger")
  if (triggers.length !== 1) problems.push(`expected 1 trigger, found ${triggers.length}`)

  const byKey = new Map(def.steps.map((s) => [s.key, s]))
  const incoming = new Map<string, number>()
  for (const c of def.connections) {
    const from = byKey.get(c.from)
    if (!from) problems.push(`connection from unknown step "${c.from}"`)
    if (!byKey.has(c.to)) problems.push(`connection to unknown step "${c.to}"`)
    if ((c.type === "timeout" || c.type === "event_received") && from?.type !== "wait_for_event") {
      problems.push(`"${c.type}" connection from non-wait step "${c.from}"`)
    }
    incoming.set(c.to, (incoming.get(c.to) ?? 0) + 1)
  }

  for (const step of def.steps) {
    if (step.type !== "trigger" && !incoming.get(step.key)) problems.push(`step "${step.key}" is unreachable`)
  }

  // A wait step with no timeout branch would silently end the sequence.
  for (const step of def.steps) {
    if (step.type !== "wait_for_event") continue
    const hasTimeout = def.connections.some((c) => c.from === step.key && c.type === "timeout")
    if (!hasTimeout) problems.push(`wait step "${step.key}" has no timeout branch`)
  }

  return problems
}
