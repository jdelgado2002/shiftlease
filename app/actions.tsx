"use server"

import { Resend } from "resend"
import { decodeAttribution } from "@/lib/attribution"
import { trialLink } from "@/lib/funnel/definition"
import { captureLead } from "@/lib/leads"

export type ContactResult = {
  success: boolean
  message: string
  // Returned so the form can tailor its success state and tag analytics
  // without the client re-deriving routing rules.
  tier?: "sales" | "self_serve"
  channel?: string
}

// Initialize Resend with our API key
const resend = new Resend(process.env.RESEND_API_KEY)

// Both emails below are assembled as HTML string literals, so anything a
// visitor typed has to be escaped before it goes in. A company name is
// free text, and an operator reading the notification should see it as
// text rather than as markup their mail client renders.
function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function field(formData: FormData, name: string, max: number): string {
  const value = formData.get(name)
  return typeof value === "string" ? value.trim().slice(0, max) : ""
}

// Digits, spaces and the usual separators only; anything else is dropped
// rather than rejected, since the phone number is optional.
function cleanPhone(raw: string): string {
  const phone = raw.replace(/[^\d+().\-\s]/g, "").trim()
  return phone.replace(/\D/g, "").length >= 7 ? phone.slice(0, 30) : ""
}

export async function joinWaitlist(formData: FormData): Promise<ContactResult> {
  try {
    const email = field(formData, "email", 254)
    const companyName = field(formData, "companyName", 120)
    const locationCount = Number.parseInt(field(formData, "locationCount", 6), 10)
    const phone = cleanPhone(field(formData, "phone", 40))
    // Where the visitor came from, recorded in the browser by
    // <AttributionTracker />. Decoded defensively: it's client input.
    const attribution = decodeAttribution(field(formData, "attribution", 4000) || null)

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { success: false, message: "Please provide a valid email address." }
    }

    if (!companyName) {
      return { success: false, message: "Please provide your company name." }
    }

    if (Number.isNaN(locationCount) || locationCount < 1 || locationCount > 10_000) {
      return { success: false, message: "Please provide a valid number of locations." }
    }

    const { record } = await captureLead(resend, {
      source: "contact_form",
      email,
      restaurantName: companyName,
      locationCount,
      phone: phone || undefined,
      attribution,
    })
    const tier = record.route.tier === "sales" ? "sales" : "self_serve"

    // The team already has the lead at this point, so a failed confirmation
    // must not show an error — that only invites a duplicate submission.
    await sendUserConfirmation(email, companyName, tier).catch((error: unknown) => {
      console.error("Contact confirmation failed:", error instanceof Error ? error.message : "unknown error")
    })

    return {
      success: true,
      tier,
      channel: record.channel,
      message:
        tier === "sales"
          ? "Thanks! Someone from our team will reach out personally within 24 hours to set up a walkthrough for your locations."
          : "Thanks! We'll reply within 24 hours. You don't have to wait — the free trial takes a few minutes to set up.",
    }
  } catch (error) {
    // Deliberately logs the failure and not the submission: the form body is
    // a visitor's email address and employer.
    console.error("Error handling contact form:", error instanceof Error ? error.message : "unknown error")
    return {
      success: false,
      message: "Something went wrong. Please try again later.",
    }
  }
}

async function sendUserConfirmation(email: string, companyName: string, tier: "sales" | "self_serve") {
  const from = process.env.SENDER_EMAIL_WELCOME as string

  if (!from) {
    throw new Error("Missing email configuration for user confirmation")
  }

  const campaign = tier === "sales" ? "sales" : "self-serve"
  const next =
    tier === "sales"
      ? `<p>Someone from our team will reach out personally within 24 hours to find a time to walk through EasyShiftHQ on your numbers — including how volume pricing works across your locations.</p>
      <p>If you'd rather look around first, you can <a href="${trialLink(campaign, "0-confirmation")}">start your free first month</a> with one location — no credit card.</p>`
      : `<p>We'll reply to your message within 24 hours.</p>
      <p>You don't have to wait for us, though: the fastest way to see whether EasyShiftHQ fits is to <a href="${trialLink(campaign, "0-confirmation")}">start your free first month</a> and connect your POS. No credit card.</p>`

  const { error } = await resend.emails.send({
    from,
    to: email,
    subject: "Thanks for Reaching Out to EasyShiftHQ",
    html: `
      <h2>Thanks for Reaching Out!</h2>
      <p>Hi ${escapeHtml(companyName)} team,</p>
      <p>Thank you for your interest in EasyShiftHQ — we received your message.</p>
      ${next}
      <p>In the meantime, if you have any questions, just reply to this email.</p>
      <p>Best regards,<br>The EasyShiftHQ Team</p>
    `,
  })
  if (error) throw new Error(`user confirmation: ${error.name}`)
}
