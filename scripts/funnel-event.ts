// Send a funnel event for one contact by hand.
//
//   pnpm funnel:event lead.sales_engaged owner@restaurant.com
//   pnpm funnel:event trial.started owner@restaurant.com greeting_name=Maria trial_ends_on="October 12"
//
// The main use is lead.sales_engaged: once someone on the team has actually
// talked to a multi-location lead, this stops the automated sales follow-ups.
// It's also the quickest way to test a sequence end to end with your own
// address before the app sends the trial events itself.

import { Resend } from "resend"
import { EVENT_SCHEMAS, type FunnelEvent } from "../lib/funnel/definition.ts"

const [event, email, ...pairs] = process.argv.slice(2)

if (!event || !email || !(event in EVENT_SCHEMAS)) {
  console.error("Usage: pnpm funnel:event <event> <email> [key=value ...]")
  console.error("Events: " + Object.keys(EVENT_SCHEMAS).join(", "))
  process.exit(1)
}

const schema = EVENT_SCHEMAS[event as FunnelEvent]
const payload: Record<string, string | number> = {}
for (const pair of pairs) {
  const i = pair.indexOf("=")
  if (i < 1) continue
  const key = pair.slice(0, i)
  const raw = pair.slice(i + 1)
  if (!(key in schema)) {
    console.error(`${event} has no field "${key}". Fields: ${Object.keys(schema).join(", ") || "none"}`)
    process.exit(1)
  }
  payload[key] = schema[key] === "number" ? Number(raw) : raw
}

const apiKey = process.env.RESEND_API_KEY
if (!apiKey) {
  console.error("Missing RESEND_API_KEY. See .env.example.")
  process.exit(1)
}

new Resend(apiKey).events.send({ event, email, payload }).then(({ error }) => {
  if (error) {
    console.error(`Failed: ${error.name} ${error.message}`)
    process.exit(1)
  }
  console.log(`Sent ${event}.`)
})
