import { test } from "node:test"
import assert from "node:assert/strict"
import {
  buildAutomations,
  buildTemplates,
  CONTACT_PROPERTIES,
  EVENT_SCHEMAS,
  FUNNEL_EVENTS,
  greetingName,
  routeLead,
  trialLink,
  validateAutomation,
} from "./definition.ts"
import { templateProblems } from "./checks.ts"
import { buildAdminAlert, buildLeadRecord, buildWebhookPayload } from "./lead-record.ts"

const cfg = {
  fromEmail: "EasyShiftHQ <hello@easyshifthq.com>",
  replyTo: "hello@easyshifthq.com",
  postalAddress: "123 Main St, Austin, TX 78701",
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

test("single-location contact goes self-serve; paid clicks get priority", () => {
  const organic = routeLead({ source: "contact_form", locationCount: 1, channel: "organic_search" })
  assert.equal(organic.tier, "self_serve")
  assert.equal(organic.priority, "normal")
  assert.equal(organic.event, FUNNEL_EVENTS.contactSelfServe)
  assert.equal(routeLead({ source: "contact_form", locationCount: 1, channel: "paid_search" }).priority, "high")
})

test("multi-location contact goes to sales; 3+ locations is high priority", () => {
  const two = routeLead({ source: "contact_form", locationCount: 2 })
  assert.equal(two.tier, "sales")
  assert.equal(two.priority, "normal")
  assert.equal(two.event, FUNNEL_EVENTS.contactSales)
  assert.equal(routeLead({ source: "contact_form", locationCount: 3 }).priority, "high")
  assert.equal(routeLead({ source: "contact_form", locationCount: 40 }).priority, "high")
})

test("lead magnet downloads go to nurture regardless of size", () => {
  const r = routeLead({ source: "lead_magnet", locationCount: 12, channel: "paid_search" })
  assert.equal(r.tier, "nurture")
  assert.equal(r.event, FUNNEL_EVENTS.leadMagnetDownloaded)
})

test("greetingName is a first name or 'there', never empty", () => {
  assert.equal(greetingName("  Maria José "), "Maria")
  assert.equal(greetingName(""), "there")
  assert.equal(greetingName(undefined), "there")
  assert.equal(greetingName("x".repeat(100)).length, 40)
})

// ---------------------------------------------------------------------------
// Lead record
// ---------------------------------------------------------------------------

const attribution = {
  first: { referrer_host: "google.com", landing_page: "/blog/prime-cost-for-restaurants", at: "2026-09-01T00:00:00.000Z" },
  last: { utm_source: "google", utm_medium: "cpc", utm_campaign: "brand", gclid: "g1", landing_page: "/pricing", at: "2026-09-10T00:00:00.000Z" },
}

test("buildLeadRecord routes on the credited channel and splits first-touch fields", () => {
  const record = buildLeadRecord({
    source: "contact_form",
    email: "owner@example.com",
    restaurantName: "Casa",
    locationCount: 1,
    phone: "555 010 1234",
    attribution,
  })
  assert.equal(record.channel, "paid_search")
  assert.equal(record.route.priority, "high")
  assert.deepEqual(record.properties, {
    lead_source: "contact_form",
    lead_tier: "self_serve",
    lead_priority: "high",
    channel: "paid_search",
    restaurant_name: "Casa",
    location_count: 1,
    phone: "555 010 1234",
    last_utm_source: "google",
    last_utm_campaign: "brand",
  })
  assert.deepEqual(record.firstTouchProperties, {
    first_utm_source: "google.com",
    first_landing_page: "/blog/prime-cost-for-restaurants",
  })
  assert.equal(record.eventPayload.greeting_name, "there")
})

test("every property the site writes is a declared contact property", () => {
  const declared = new Set(CONTACT_PROPERTIES.map((p) => p.key))
  const record = buildLeadRecord({
    source: "lead_magnet",
    email: "a@example.com",
    firstName: "Ana",
    restaurantName: "R",
    locationCount: 2,
    phone: "5550101234",
    leadMagnet: "daily-pl-cheat-sheet",
    attribution: {
      first: { utm_source: "s", utm_medium: "m", utm_campaign: "c", landing_page: "/" },
      last: { utm_source: "s2", utm_campaign: "c2" },
    },
  })
  for (const key of [...Object.keys(record.properties), ...Object.keys(record.firstTouchProperties)]) {
    assert.ok(declared.has(key), `undeclared contact property ${key}`)
  }
})

test("every event payload the site sends matches its declared schema", () => {
  for (const source of ["contact_form", "lead_magnet"]) {
    for (const locationCount of [1, 4]) {
      const record = buildLeadRecord({
        source,
        email: "a@example.com",
        locationCount,
        leadMagnet: source === "lead_magnet" ? "daily-pl-cheat-sheet" : undefined,
        attribution: null,
      })
      const schema = EVENT_SCHEMAS[record.route.event]
      for (const [key, value] of Object.entries(record.eventPayload)) {
        assert.ok(schema[key], `${record.route.event} has no field ${key}`)
        assert.equal(typeof value, schema[key], `${record.route.event}.${key}`)
      }
      // Templates can't fall back on a missing event field.
      assert.ok(record.eventPayload.greeting_name)
    }
  }
})

test("admin alert leads with the action and escapes visitor input", () => {
  const input = {
    source: "contact_form",
    email: "owner@example.com",
    restaurantName: "<b>Taco</b> & Co",
    locationCount: 5,
    attribution,
  }
  const record = buildLeadRecord(input)
  const alert = buildAdminAlert(input, record)
  assert.match(alert.subject, /^\[Sales · call today\] /)
  assert.match(alert.subject, /5 locations$/)
  assert.ok(alert.html.includes("&lt;b&gt;Taco&lt;/b&gt; &amp; Co"))
  assert.ok(!alert.html.includes("<b>Taco"))
  assert.ok(alert.html.includes("Google Ads click"))
})

test("webhook payload carries tier, next step and attribution", () => {
  const input = { source: "contact_form", email: "o@example.com", locationCount: 2, attribution }
  const payload = buildWebhookPayload(input, buildLeadRecord(input))
  assert.equal(payload.tier, "sales")
  assert.equal(payload.contact.email, "o@example.com")
  assert.equal(payload.attribution.last.utm_campaign, "brand")
})

// ---------------------------------------------------------------------------
// Templates and automations
// ---------------------------------------------------------------------------

test("every template passes the compliance and variable checks", () => {
  for (const withBooking of [false, true]) {
    const config = withBooking ? { ...cfg, bookingUrl: "https://cal.com/easyshifthq/setup" } : cfg
    for (const t of buildTemplates(config)) {
      assert.deepEqual(templateProblems(t, config), [], t.alias)
    }
  }
})

test("template aliases are unique", () => {
  const aliases = buildTemplates(cfg).map((t) => t.alias)
  assert.equal(new Set(aliases).size, aliases.length)
})

test("templateProblems catches a missing unsubscribe link and undeclared variables", () => {
  const [t] = buildTemplates(cfg)
  const broken = { ...t, html: t.html.replace("{{{RESEND_UNSUBSCRIBE_URL}}}", "#") + "{{{COMPANY}}}" }
  const problems = templateProblems(broken, cfg)
  assert.ok(problems.includes("missing unsubscribe link"))
  assert.ok(problems.includes("uses undeclared variable COMPANY"))
})

test("trial links are tagged as email traffic", () => {
  const url = new URL(trialLink("nurture", "2-labor"))
  assert.equal(url.origin, "https://app.easyshifthq.com")
  assert.equal(url.searchParams.get("utm_medium"), "email")
  assert.equal(url.searchParams.get("utm_campaign"), "nurture")
  assert.equal(url.searchParams.get("utm_content"), "2-labor")
})

test("each sequence's last email credits its own campaign", () => {
  const html = (alias) => buildTemplates(cfg).find((t) => t.alias === alias).html
  const campaigns = (alias) => [...html(alias).matchAll(/utm_campaign=([\w-]+)/g)].map(([, c]) => c)
  assert.ok(campaigns("nurture-4-last-note").every((c) => c === "nurture"))
  assert.ok(campaigns("self-serve-3-last-note").length > 0)
  assert.ok(campaigns("self-serve-3-last-note").every((c) => c === "self-serve"))
})

test("every automation graph is valid and only uses known templates and events", () => {
  const aliases = new Set(buildTemplates(cfg).map((t) => t.alias))
  const events = new Set(Object.values(FUNNEL_EVENTS))
  const automations = buildAutomations((alias) => alias)
  assert.equal(automations.length, 4)
  for (const a of automations) {
    assert.deepEqual(validateAutomation(a), [], a.name)
    for (const step of a.steps) {
      if (step.type === "send_email") assert.ok(aliases.has(step.config.template.id), step.config.template.id)
      if (step.type === "trigger" || step.type === "wait_for_event") assert.ok(events.has(step.config.eventName))
      if (step.type === "wait_for_event") {
        const [n, unit] = step.config.timeout.split(" ")
        const days = unit.startsWith("day") ? Number(n) : Number(n) / 24
        assert.ok(days > 0 && days <= 30, `${a.name}/${step.key} timeout ${step.config.timeout}`)
      }
    }
  }
})

test("validateAutomation catches dangling connections and waits without a timeout", () => {
  const problems = validateAutomation({
    name: "broken",
    purpose: "",
    steps: [
      { key: "start", type: "trigger", config: { eventName: "x" } },
      { key: "wait", type: "wait_for_event", config: { eventName: "y", timeout: "1 day" } },
      { key: "orphan", type: "delay", config: { duration: "1 day" } },
    ],
    connections: [
      { from: "start", to: "wait" },
      { from: "wait", to: "ghost", type: "event_received" },
    ],
  })
  assert.ok(problems.includes('connection to unknown step "ghost"'))
  assert.ok(problems.includes('step "orphan" is unreachable'))
  assert.ok(problems.includes('wait step "wait" has no timeout branch'))
})

// Walk each sequence the way a contact experiences it: which emails arrive,
// on which day, for a given set of events. Guards the timing design.
function simulate(automation, events) {
  const byKey = new Map(automation.steps.map((s) => [s.key, s]))
  const out = (from, type = "default") => automation.connections.find((c) => c.from === from && (c.type ?? "default") === type)
  const sent = []
  let day = 0
  let step = automation.steps.find((s) => s.type === "trigger")
  while (step) {
    let next
    if (step.type === "send_email") sent.push([day, step.config.template.id])
    if (step.type === "wait_for_event") {
      const timeout = Number(step.config.timeout.split(" ")[0])
      const at = events[step.config.eventName]
      if (at !== undefined && at <= day + timeout) {
        day = Math.max(day, at)
        next = out(step.key, "event_received")
      } else {
        day += timeout
        next = out(step.key, "timeout")
      }
    } else {
      next = out(step.key)
    }
    step = next && byKey.get(next.to)
  }
  return sent
}

const [nurture, selfServe, sales, trial] = buildAutomations((alias) => alias)

test("nurture: 4 emails over 14 days, stopped by a trial", () => {
  assert.deepEqual(simulate(nurture, {}).map(([d]) => d), [1, 4, 8, 14])
  assert.deepEqual(simulate(nurture, { "trial.started": 5 }).map(([d]) => d), [1, 4])
})

test("self-serve: 3 emails over 10 days, stopped by a trial", () => {
  assert.deepEqual(simulate(selfServe, {}).map(([d]) => d), [1, 4, 10])
  assert.deepEqual(simulate(selfServe, { "trial.started": 0 }), [])
})

test("sales: backstop emails on days 2 and 7, stopped once the team engages", () => {
  assert.deepEqual(simulate(sales, {}).map(([d]) => d), [2, 7])
  assert.deepEqual(simulate(sales, { "lead.sales_engaged": 1 }), [])
})

test("trial, never activated: welcome, two nudges, then the ending reminder", () => {
  assert.deepEqual(simulate(trial, {}), [
    [0, "trial-1-welcome"],
    [2, "trial-2-stuck"],
    [5, "trial-3-setup-call"],
    [27, "trial-5-ending"],
  ])
})

test("trial, activated early: plan choice around day 23, ending around day 27", () => {
  assert.deepEqual(simulate(trial, { "trial.activated": 1 }), [
    [0, "trial-1-welcome"],
    [22, "trial-4-choose-plan"],
    [26, "trial-5-ending"],
  ])
})

test("trial, activated after a nudge: no more nudges, then plan choice and ending", () => {
  const sent = simulate(trial, { "trial.activated": 4 })
  assert.deepEqual(sent.map(([, id]) => id), ["trial-1-welcome", "trial-2-stuck", "trial-4-choose-plan", "trial-5-ending"])
  assert.ok(sent.at(-1)[0] <= 27)
})

test("trial, subscribed: nothing more after the subscription", () => {
  const sent = simulate(trial, { "trial.activated": 1, "subscription.started": 3 })
  assert.deepEqual(sent.map(([, id]) => id), ["trial-1-welcome"])
})
