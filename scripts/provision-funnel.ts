// Push the lead funnel (lib/funnel/definition.ts) to Resend.
//
//   pnpm funnel:provision            # dry run: validate and print the plan
//   pnpm funnel:provision --apply    # create/update events, properties, templates, automations (disabled)
//   pnpm funnel:provision --apply --enable   # ...and switch the automations on
//
// Idempotent: events and contact properties are matched by name/key,
// templates by alias, automations by name. Re-running after editing the
// definition updates everything in place and republishes the templates.
//
// Automations are created *disabled* unless --enable is passed, so the first
// run can be reviewed in the Resend dashboard before any real lead gets mail.
//
// Env (loaded from .env.local by the pnpm script):
//   RESEND_API_KEY          full-access key (a sending-only key can't manage automations)
//   FUNNEL_FROM_EMAIL       e.g. "Jose at EasyShiftHQ <jose@easyshifthq.com>" — a person's name gets replies
//   FUNNEL_REPLY_TO         inbox a person actually reads
//   COMPANY_POSTAL_ADDRESS  physical mailing address (CAN-SPAM requires one in marketing email)
//   DEMO_BOOKING_URL        optional scheduling link; without it emails ask for a reply instead

import { Resend } from "resend"
import type { AutomationStep, AutomationConnection } from "resend"
import {
  buildAutomations,
  buildTemplates,
  CONTACT_PROPERTIES,
  EVENT_SCHEMAS,
  validateAutomation,
  type FunnelConfig,
} from "../lib/funnel/definition.ts"
import { templateProblems } from "../lib/funnel/checks.ts"

const args = new Set(process.argv.slice(2))
const apply = args.has("--apply")
const enable = args.has("--enable")

function requireEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) {
    console.error(`Missing ${name}. See .env.example.`)
    process.exit(1)
  }
  return value
}

const config: FunnelConfig = {
  fromEmail: requireEnv("FUNNEL_FROM_EMAIL"),
  replyTo: requireEnv("FUNNEL_REPLY_TO"),
  postalAddress: requireEnv("COMPANY_POSTAL_ADDRESS"),
  bookingUrl: process.env.DEMO_BOOKING_URL?.trim() || undefined,
}

// ---------------------------------------------------------------------------
// Validate before touching anything
// ---------------------------------------------------------------------------

const templates = buildTemplates(config)
const aliases = new Set(templates.map((t) => t.alias))
const problems: string[] = []

for (const t of templates) {
  for (const p of templateProblems(t, config)) problems.push(`template ${t.alias}: ${p}`)
}
for (const a of buildAutomations((alias) => alias)) {
  for (const p of validateAutomation(a)) problems.push(`automation "${a.name}": ${p}`)
  for (const step of a.steps) {
    if (step.type === "send_email" && !aliases.has(step.config.template.id)) {
      problems.push(`automation "${a.name}": step ${step.key} uses unknown template ${step.config.template.id}`)
    }
  }
}

if (problems.length) {
  console.error("Funnel definition has problems:\n  " + problems.join("\n  "))
  process.exit(1)
}

console.log(`Funnel definition OK: ${Object.keys(EVENT_SCHEMAS).length} events, ${CONTACT_PROPERTIES.length} contact properties, ${templates.length} templates.`)
for (const a of buildAutomations((alias) => alias)) {
  const emails = a.steps.filter((s) => s.type === "send_email").length
  console.log(`  • ${a.name} — ${emails} email steps across its branches. ${a.purpose}`)
}

if (!apply) {
  console.log("\nDry run. Re-run with --apply to push to Resend (automations stay disabled unless --enable).")
  process.exit(0)
}

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

const resend = new Resend(requireEnv("RESEND_API_KEY"))

type Page<T> = { data: { data: T[]; has_more: boolean } | null; error: { name: string; message: string } | null }

async function listAll<T extends { id: string }>(fetchPage: (after?: string) => Promise<Page<T>>): Promise<T[]> {
  const all: T[] = []
  let after: string | undefined
  for (;;) {
    const { data, error } = await fetchPage(after)
    if (error || !data) throw new Error(`list failed: ${error?.name} ${error?.message}`)
    all.push(...data.data)
    if (!data.has_more || data.data.length === 0) return all
    after = data.data[data.data.length - 1].id
  }
}

function check<T>(label: string, result: { data: T | null; error: { name: string; message: string } | null }): T {
  if (result.error || !result.data) throw new Error(`${label}: ${result.error?.name} ${result.error?.message}`)
  return result.data
}

async function main() {
  // Events
  const existingEvents = await listAll((after) => resend.events.list({ limit: 100, ...(after ? { after } : {}) }))
  for (const [name, schema] of Object.entries(EVENT_SCHEMAS)) {
    const found = existingEvents.find((e) => e.name === name)
    if (found) {
      check(`update event ${name}`, await resend.events.update(found.id, { schema }))
      console.log(`event      ${name}: updated`)
    } else {
      check(`create event ${name}`, await resend.events.create({ name, schema }))
      console.log(`event      ${name}: created`)
    }
  }

  // Contact properties (never updated — changing a type would break stored values)
  const existingProps = await listAll((after) => resend.contactProperties.list({ limit: 100, ...(after ? { after } : {}) }))
  for (const prop of CONTACT_PROPERTIES) {
    if (existingProps.some((p) => p.key === prop.key)) {
      console.log(`property   ${prop.key}: exists`)
      continue
    }
    check(`create property ${prop.key}`, await resend.contactProperties.create({ key: prop.key, type: prop.type }))
    console.log(`property   ${prop.key}: created`)
  }

  // Templates
  const templateIds = new Map<string, string>()
  for (const t of templates) {
    const content = {
      name: t.name,
      subject: t.subject,
      html: t.html,
      from: config.fromEmail,
      replyTo: config.replyTo,
      variables: t.variables,
    }
    const existing = await resend.templates.get(t.alias)
    let id: string
    if (existing.data) {
      id = existing.data.id
      check(`update template ${t.alias}`, await resend.templates.update(id, content))
    } else if (existing.error?.name === "not_found") {
      id = check(`create template ${t.alias}`, await resend.templates.create({ ...content, alias: t.alias })).id
    } else {
      throw new Error(`get template ${t.alias}: ${existing.error?.name} ${existing.error?.message}`)
    }
    check(`publish template ${t.alias}`, await resend.templates.publish(id))
    templateIds.set(t.alias, id)
    console.log(`template   ${t.alias}: ${existing.data ? "updated" : "created"} + published`)
  }

  // Automations
  const status = enable ? "enabled" : "disabled"
  const automations = buildAutomations((alias) => {
    const id = templateIds.get(alias)
    if (!id) throw new Error(`no template id for ${alias}`)
    return id
  })
  // Already enabled before this run: left enabled whatever the flags say.
  const liveUntouched: string[] = []
  const existingAutomations = await listAll((after) => resend.automations.list({ limit: 100, ...(after ? { after } : {}) }))
  for (const a of automations) {
    const payload = {
      name: a.name,
      status,
      // The local mirror in definition.ts is a strict subset of the SDK's types.
      steps: a.steps satisfies AutomationStep[],
      connections: a.connections satisfies AutomationConnection[],
    } as const
    const found = existingAutomations.find((x) => x.name === a.name)
    if (found?.status === "enabled") {
      // Resend rejects graph changes on an enabled automation, and disabling
      // one cancels the runs in flight. So a live automation is left exactly
      // as it is (never switched off by a re-run without --enable); changing
      // its graph is a manual step, see "Changing a live sequence" in
      // docs/lead-funnel.md.
      liveUntouched.push(a.name)
      console.log(`automation ${a.name}: live, graph not changed (see docs/lead-funnel.md to change it)`)
    } else if (found) {
      check(`update automation ${a.name}`, await resend.automations.update(found.id, payload))
      console.log(`automation ${a.name}: updated (${status})`)
    } else {
      check(`create automation ${a.name}`, await resend.automations.create(payload))
      console.log(`automation ${a.name}: created (${status})`)
    }
  }

  if (enable) {
    console.log("\nDone. The funnel is live.")
  } else if (liveUntouched.length === 0) {
    console.log("\nDone. Automations are disabled — review them in the Resend dashboard, then re-run with --apply --enable.")
  } else {
    console.log(
      `\nDone. Still ENABLED (test events will start live sequences): ${liveUntouched.join(", ")}.` +
        "\nEvery other automation is disabled — review them, then re-run with --apply --enable.",
    )
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
