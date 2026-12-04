"use client"

import { useState } from "react"
import { ArrowRight, CheckCircle2 } from "lucide-react"
import posthog from "posthog-js"
import { joinWaitlist, type ContactResult } from "@/app/actions"
import { getAttribution } from "@/lib/attribution-store"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { TrialCTA } from "@/components/trial-cta"

export function WaitlistForm() {
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [submitted, setSubmitted] = useState<ContactResult | null>(null)

  async function handleSubmit(formData: FormData) {
    setIsSubmitting(true)
    setError(null)

    try {
      // Where this visitor came from (the ad, article or search that brought
      // them), so the team and the email sequence know the lead's context.
      const attribution = getAttribution()
      if (attribution) formData.set("attribution", JSON.stringify(attribution))

      const result = await joinWaitlist(formData)
      if (result.success) {
        try {
          // No PII — the email, company name and phone stay in Resend.
          posthog.capture("waitlist_joined", {
            location_count: Number(formData.get("locationCount")) || null,
            lead_tier: result.tier ?? null,
            channel: result.channel ?? null,
            has_phone: Boolean(formData.get("phone")),
          })
        } catch {
          // PostHog not initialized — never block the success state
        }
        setSubmitted(result)
      } else {
        setError(result.message)
      }
    } catch {
      setError("Something went wrong. Please try again later.")
    } finally {
      setIsSubmitting(false)
    }
  }

  // The confirmation replaces the form outright. A message rendered beneath a
  // still-populated form reads as "not sent yet" and invites a second submit.
  if (submitted) {
    return (
      <div className="space-y-4" role="status">
        <div className="flex items-start gap-3">
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-under" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-medium">Got it — we&apos;ll be in touch.</p>
            <p className="text-sm text-muted-foreground">{submitted.message}</p>
          </div>
        </div>
        <TrialCTA className="inline-flex items-center gap-2 rounded-full bg-emerald-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-emerald-700">
          {submitted.tier === "sales" ? "Look around with a free trial" : "Start your free trial"}
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </TrialCTA>
        <p className="text-xs text-muted-foreground">First month free. No credit card.</p>
      </div>
    )
  }

  return (
    <form id="waitlist-form" action={handleSubmit} className="flex flex-col space-y-4">
      <Input className="max-w-lg flex-1" placeholder="Enter your email" type="email" name="email" autoComplete="email" required />
      <Input className="max-w-lg flex-1" placeholder="Company name" type="text" name="companyName" autoComplete="organization" required />
      <Input
        className="max-w-lg flex-1"
        placeholder="Number of restaurant locations"
        type="number"
        name="locationCount"
        min="1"
        required
      />
      <Input
        className="max-w-lg flex-1"
        placeholder="Phone (optional — for a faster reply)"
        type="tel"
        name="phone"
        autoComplete="tel"
        aria-label="Phone (optional)"
      />
      {error ? (
        <p className="text-sm text-over" role="alert">
          {error}
        </p>
      ) : null}
      <Button type="submit" className="bg-emerald-600 hover:bg-emerald-700" disabled={isSubmitting}>
        {isSubmitting ? "Submitting..." : "Get In Touch"}
      </Button>
      <p className="text-xs text-muted-foreground">
        We&apos;ll reply personally and may follow up with a few emails about getting started. Unsubscribe anytime.
      </p>
    </form>
  )
}
