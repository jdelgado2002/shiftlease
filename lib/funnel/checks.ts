// Checks every funnel email must pass before it can be provisioned. Run by the
// tests and by scripts/provision-funnel.ts.

import type { FunnelConfig, TemplateDef } from "./definition.ts"

// Injected by Resend itself, so templates may use them without declaring them.
const BUILT_IN_VARIABLES = new Set(["RESEND_UNSUBSCRIBE_URL"])
// Resend reserves these names for contact fields.
const RESERVED_VARIABLES = new Set(["FIRST_NAME", "LAST_NAME", "EMAIL", "UNSUBSCRIBE_URL", "CONTACT", "THIS"])

export function templateProblems(t: TemplateDef, cfg: FunnelConfig): string[] {
  const problems: string[] = []
  const declared = new Set(t.variables.map((v) => v.key))
  const used = new Set([...`${t.subject}\n${t.html}`.matchAll(/\{\{\{\s*([A-Za-z0-9_]+)\s*\}\}\}/g)].map((m) => m[1]))

  // Marketing email law (CAN-SPAM / CASL / GDPR): a working opt-out and the
  // sender's postal address in every message.
  if (!t.html.includes("{{{RESEND_UNSUBSCRIBE_URL}}}")) problems.push("missing unsubscribe link")
  if (!t.html.includes(escapeForCheck(cfg.postalAddress))) problems.push("missing postal address")

  for (const key of used) {
    if (!declared.has(key) && !BUILT_IN_VARIABLES.has(key)) problems.push(`uses undeclared variable ${key}`)
  }
  for (const v of t.variables) {
    if (RESERVED_VARIABLES.has(v.key.toUpperCase())) problems.push(`variable ${v.key} is reserved by Resend`)
    if (!v.fallbackValue) problems.push(`variable ${v.key} has no fallback`)
    if (!used.has(v.key)) problems.push(`declares unused variable ${v.key}`)
  }

  if (/undefined|\[object Object\]|NaN/.test(t.html)) problems.push("html contains an unrendered value")
  if (t.subject.length > 78) problems.push("subject longer than 78 characters")

  // Every link back to us must be tagged so trials from email are credited.
  for (const [, href] of t.html.matchAll(/href="([^"]+)"/g)) {
    if (href.startsWith("{{{") || href.startsWith("mailto:")) continue
    let url: URL
    try {
      url = new URL(href.replace(/&amp;/g, "&"))
    } catch {
      problems.push(`link is not an absolute URL: ${href}`)
      continue
    }
    const ours = url.hostname === "easyshifthq.com" || url.hostname.endsWith(".easyshifthq.com")
    if (ours && url.searchParams.get("utm_medium") !== "email") {
      problems.push(`untagged link ${url.origin}${url.pathname}`)
    }
  }

  return problems
}

function escapeForCheck(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;")
}
