import type { GetOptions, Resend } from "resend"
import {
  buildAdminAlert,
  buildLeadRecord,
  buildWebhookPayload,
  FIRST_TOUCH_KEYS,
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

// The Resend SDK sets no request timeout. A stalled contact or event call must
// not hold the visitor's response past the platform's function limit, so the
// chain gets a deadline: once it passes, the request in flight is aborted and
// no later stage (contact write, funnel event) is started.
const RESEND_STEP_TIMEOUT_MS = 5000

export async function captureLead(resend: Resend, input: LeadInput): Promise<CaptureResult> {
  const record = buildLeadRecord(input)

  const [alert, ...bestEffort] = await Promise.allSettled([
    input.source === "contact_form" ? sendAdminAlert(resend, input, record) : Promise.resolve(),
    withDeadline(RESEND_STEP_TIMEOUT_MS, "contact + funnel event", async (deadline) => {
      await upsertContact(resend, input, record, deadline)
      deadline.throwIfAborted()
      await sendFunnelEvent(resend, input, record, deadline)
    }),
    postWebhook(input, record),
  ])
  for (const r of bestEffort) {
    if (r.status === "rejected") console.error("[leads] best-effort step failed:", describe(r.reason))
  }
  if (alert.status === "rejected") throw alert.reason

  return { record }
}

// The SDK's typed helpers (contacts.get/update/create, events.send) accept no
// options, but its request methods spread their options into fetch, so going
// through them is how a signal reaches the HTTP request. Bodies mirror the
// SDK's own mapping for those helpers (resend 6.30).
type ContactData = {
  first_name?: string | null
  properties?: Record<string, { value?: unknown } | undefined>
}

function abortable(signal: AbortSignal): GetOptions {
  // `signal` isn't in the SDK's option types; it is passed through to fetch.
  const options = { headers: {}, signal }
  return options
}

async function upsertContact(resend: Resend, input: LeadInput, record: LeadRecord, deadline: AbortSignal) {
  const path = `/contacts/${encodeURIComponent(input.email)}`
  const existing = await resend.get<ContactData>(path, abortable(deadline))
  deadline.throwIfAborted()

  if (existing.data) {
    // Keep first-touch history as one visit: if the contact has any first_*
    // value (not only the ones this visit carries), leave all of them alone
    // rather than mixing in a later visit.
    const hasFirstTouch = FIRST_TOUCH_KEYS.some((key) => existing.data.properties?.[key]?.value)
    const firstTouch = hasFirstTouch ? {} : record.firstTouchProperties
    // `unsubscribed` is deliberately not sent: a new download is not consent
    // to undo an earlier opt-out.
    const { error } = await resend.patch(
      path,
      {
        ...(input.firstName && !existing.data.first_name ? { first_name: input.firstName } : {}),
        properties: { ...record.properties, ...firstTouch },
      },
      abortable(deadline),
    )
    if (error) throw new Error(`contact update: ${error.name}`)
    return
  }

  if (existing.error && existing.error.name !== "not_found") {
    throw new Error(`contact lookup: ${existing.error.name}`)
  }

  const { error } = await resend.post(
    "/contacts",
    {
      email: input.email,
      ...(input.firstName ? { first_name: input.firstName } : {}),
      properties: { ...record.properties, ...record.firstTouchProperties },
    },
    abortable(deadline),
  )
  if (error) throw new Error(`contact create: ${error.name}`)
}

async function sendFunnelEvent(resend: Resend, input: LeadInput, record: LeadRecord, deadline: AbortSignal) {
  const { error } = await resend.post(
    "/events/send",
    { event: record.route.event, email: input.email, payload: record.eventPayload },
    abortable(deadline),
  )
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

/** Run `work` with a deadline; past it, reject and tell `work` to stop. */
function withDeadline(ms: number, label: string, work: (deadline: AbortSignal) => Promise<void>): Promise<void> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const reason = new Error(`${label}: timed out after ${ms}ms`)
      controller.abort(reason)
      reject(reason)
    }, ms)
  })
  return Promise.race([work(controller.signal), timeout]).finally(() => clearTimeout(timer))
}

function describe(reason: unknown): string {
  return reason instanceof Error ? reason.message : "unknown error"
}
