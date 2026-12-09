"use client"

import { useState, useTransition } from "react"
import posthog from "posthog-js"
import { ArrowRight, CheckCircle2, Download, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { TrialCTA } from "@/components/trial-cta"
import { channelOf, creditedTouch } from "@/lib/attribution"
import { getAttribution } from "@/lib/attribution-store"
import { sendDailyPLCheatSheet } from "@/app/tools/daily-pl-cheat-sheet/actions"

export function EmailCaptureForm() {
  const [email, setEmail] = useState("")
  const [firstName, setFirstName] = useState("")
  const [restaurantName, setRestaurantName] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)
  const [isPending, startTransition] = useTransition()

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setError(null)

    startTransition(async () => {
      // Where this visitor came from — kept across pages by
      // <AttributionTracker />, not just what's in today's URL.
      const attribution = getAttribution()
      const payload = {
        email: email.trim(),
        firstName: firstName.trim(),
        restaurantName: restaurantName.trim(),
        attribution,
      }
      const result = await sendDailyPLCheatSheet(payload)

      if (!result.ok) {
        setError(result.error)
        return
      }

      try {
        // Intentionally no PII (email/name/restaurant) — operational consent
        // was for delivery, not for analytics tracking. Channel + campaign +
        // tool slug are sufficient for conversion attribution.
        const touch = creditedTouch(attribution)
        posthog.capture("lead_magnet_downloaded", {
          tool: "daily-pl-cheat-sheet",
          channel: channelOf(touch),
          utm_source: touch.utm_source ?? null,
          utm_medium: touch.utm_medium ?? null,
          utm_campaign: touch.utm_campaign ?? null,
          landing_page: attribution?.first.landing_page ?? null,
        })
      } catch {
        // PostHog not initialized — no-op so we never block the success state
      }

      setSuccess(true)
    })
  }

  if (success) {
    return (
      <div className="rounded-2xl border border-border bg-card p-6 sm:p-8 shadow-sm">
        <div className="flex items-start gap-3">
          <CheckCircle2 className="h-6 w-6 text-emerald-500 mt-0.5 shrink-0" aria-hidden="true" />
          <div className="space-y-1">
            <h3 className="text-lg font-semibold">Check your inbox.</h3>
            <p className="text-sm text-muted-foreground">
              We just sent both files to <span className="font-medium text-foreground">{email}</span>.
              If it doesn&apos;t arrive in a minute, check spam or grab the files directly below.
            </p>
          </div>
        </div>
        <div className="mt-6 flex flex-col sm:flex-row gap-3">
          <Button asChild variant="outline" className="rounded-full">
            <a
              href="/downloads/EasyShiftHQ-Daily-PnL-Cheat-Sheet.xlsx"
              download
            >
              <Download className="h-4 w-4 mr-2" aria-hidden="true" />
              Excel cheat sheet
            </a>
          </Button>
          <Button asChild variant="outline" className="rounded-full">
            <a
              href="/downloads/EasyShiftHQ-Restaurant-Daily-PnL-Guide.pdf"
              download
            >
              <Download className="h-4 w-4 mr-2" aria-hidden="true" />
              PDF guide
            </a>
          </Button>
        </div>
        <div className="mt-6 border-t border-border pt-6">
          <p className="text-sm font-medium">Rather not fill it in by hand every night?</p>
          <p className="mt-1 text-sm text-muted-foreground">
            EasyShiftHQ builds this P&amp;L for you each morning from your POS and your team&apos;s clocked hours.
          </p>
          <TrialCTA className="mt-3 inline-flex items-center gap-2 rounded-full bg-foreground px-5 py-2.5 text-sm font-medium text-background hover:bg-foreground/90">
            Try your first month free
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </TrialCTA>
        </div>
      </div>
    )
  }

  return (
    <form
      onSubmit={onSubmit}
      className="rounded-2xl border border-border bg-card p-6 sm:p-8 shadow-sm space-y-4"
      noValidate
    >
      <div className="space-y-2">
        <label htmlFor="lm-email" className="text-sm font-medium">
          Work email <span className="text-muted-foreground">(required)</span>
        </label>
        <Input
          id="lm-email"
          type="email"
          autoComplete="email"
          required
          placeholder="you@yourrestaurant.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "lm-error" : undefined}
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-2">
          <label htmlFor="lm-first-name" className="text-sm font-medium">
            First name <span className="text-muted-foreground">(optional)</span>
          </label>
          <Input
            id="lm-first-name"
            type="text"
            autoComplete="given-name"
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
          />
        </div>

        <div className="space-y-2">
          <label htmlFor="lm-restaurant" className="text-sm font-medium">
            Restaurant name <span className="text-muted-foreground">(optional)</span>
          </label>
          <Input
            id="lm-restaurant"
            type="text"
            autoComplete="organization"
            value={restaurantName}
            onChange={(e) => setRestaurantName(e.target.value)}
          />
        </div>
      </div>

      {error && (
        <p id="lm-error" role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <Button
        type="submit"
        disabled={isPending}
        className="w-full sm:w-auto rounded-full bg-foreground text-background hover:bg-foreground/90"
      >
        {isPending ? (
          <>
            <Loader2 className="h-4 w-4 mr-2 animate-spin" aria-hidden="true" />
            Sending...
          </>
        ) : (
          "Send me the cheat sheet"
        )}
      </Button>

      <p className="text-xs text-muted-foreground">
        We&apos;ll email you the files and occasional restaurant ops tips. Unsubscribe anytime.
      </p>
    </form>
  )
}
