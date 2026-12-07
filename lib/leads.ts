import type { Resend } from "resend"
import {
  buildAdminAlert,
  buildLeadRecord,
  buildWebhookPayload,
  type LeadInput,
  type LeadRecord,
} from "@/lib/funnel/lead-record"

// Every lead the site collects goes through here. In order:
//
//   1. Route it (sales / self-serve / nurture) from what they told us and
//      where they came from.
//   2. Upsert them as a Resend contact with those properties, so the team can
//      segment and so the sequences can personalise.
//   3. Send the funnel event that starts their email sequence (see
//      lib/funnel/definition.ts; provisioned by scripts/provision-funnel.ts).
//   4. Contact-form leads: email the team an alert that says what to do next.
//   5. Optionally POST the lead to LEAD_WEBHOOK_URL (CRM, Zapier, Slack).
//
// Only the alert is allowed to fail the submission — it's how a person finds
// out a lead exists. The rest is best-effort: a Resend Automations hiccup must
// never cost us the lead. Logs never include the email or name.

export type CaptureResult = { record: LeadRecord }

// The Resend SDK sets no request timeout. A stalled contact or event call
// must not hold the visitor's response past the platform's function limit.
const RESEND_STEP_TIMEOUT_MS = 5000

export async function captureLead(resend: Resend, input: LeadInput): Promise<CaptureResult> {
  const record = buildLeadRecord(input)

  const [alert, ...bestEffort] = await Promise.allSettled([
    input.source === "contact_form" ? sendAdminAlert(resend, input, record) : Promise.resolve(),
    withTimeout(
      upsertContact(resend, input, record).then(() => sendFunnelEvent(resend, input, record)),
      RESEND_STEP_TIMEOUT_MS,
      "contact + funnel event",
    ),
    postWebhook(input, record),
  ])
  for (const r of bestEffort) {
    if (r.status === "rejected") console.error("[leads] best-effort step failed:", describe(r.reason))
  }
  if (alert.status === "rejected") throw alert.reason

  return { record }
}

async function upsertContact(resend: Resend, input: LeadInput, record: LeadRecord) {
  const existing = await resend.contacts.get({ email: input.email })

  if (existing.data) {
    // Keep first-touch history as one visit: if the contact has any first_*
    // value, leave all of them alone rather than mixing in a later visit.
    const hasFirstTouch = Object.keys(record.firstTouchProperties).some((key) => existing.data.properties?.[key]?.value)
    const firstTouch = hasFirstTouch ? {} : record.firstTouchProperties
    // `unsubscribed` is deliberately not sent: a new download is not consent
    // to undo an earlier opt-out.
    const { error } = await resend.contacts.update({
      email: input.email,
      ...(input.firstName && !existing.data.first_name ? { firstName: input.firstName } : {}),
      properties: { ...record.properties, ...firstTouch },
    })
    if (error) throw new Error(`contact update: ${error.name}`)
    return
  }

  if (existing.error && existing.error.name !== "not_found") {
    throw new Error(`contact lookup: ${existing.error.name}`)
  }

  const { error } = await resend.contacts.create({
    email: input.email,
    ...(input.firstName ? { firstName: input.firstName } : {}),
    properties: { ...record.properties, ...record.firstTouchProperties },
  })
  if (error) throw new Error(`contact create: ${error.name}`)
}

async function sendFunnelEvent(resend: Resend, input: LeadInput, record: LeadRecord) {
  const { error } = await resend.events.send({
    event: record.route.event,
    email: input.email,
    payload: record.eventPayload,
  })
  if (error) throw new Error(`event ${record.route.event}: ${error.name}`)
}

async function sendAdminAlert(resend: Resend, input: LeadInput, record: LeadRecord) {
  const from = process.env.SENDER_EMAIL_NOTIFICATIONS
  const to = process.env.ADMIN_EMAIL
  if (!from || !to) throw new Error("Missing email configuration for admin notification")

  const { subject, html } = buildAdminAlert(input, record)
  const { error } = await resend.emails.send({
    from,
    to,
    // Hitting reply answers the lead, not the notification sender.
    replyTo: input.email,
    subject,
    html,
  })
  if (error) throw new Error(`admin alert: ${error.name}`)
}

async function postWebhook(input: LeadInput, record: LeadRecord) {
  const url = process.env.LEAD_WEBHOOK_URL
  if (!url) return

  const { subject } = input.source === "contact_form" ? buildAdminAlert(input, record) : { subject: `[Nurture] ${input.leadMagnet ?? "lead magnet"} download` }
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    // `text` makes the same payload readable in a Slack incoming webhook.
    body: JSON.stringify({ text: subject, ...buildWebhookPayload(input, record) }),
    signal: AbortSignal.timeout(3000),
  })
  if (!response.ok) throw new Error(`webhook: HTTP ${response.status}`)
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}: timed out after ${ms}ms`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

function describe(reason: unknown): string {
  return reason instanceof Error ? reason.message : "unknown error"
}
