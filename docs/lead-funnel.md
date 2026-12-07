# Lead funnel

How a visitor becomes a lead, how that lead is routed and followed up, and how a trial becomes a paying customer. Everything is automated except two things: the team's reply to multi-location leads, and the four events the app sends (see [App events](#app-events-appeasyshifthqcom)).

```
 outside channels ──► site (attribution stored) ──► form ──► lib/leads.ts
   (UTM-tagged)                                              │
                                   ┌─────────────────────────┼──────────────────────┐
                                   ▼                         ▼                      ▼
                        Resend contact + props     funnel event → sequence    team alert / webhook
                                                             │
                                               trial.started (from the app)
                                                             ▼
                                                    Trial onboarding sequence
                                               trial.activated / subscription.started
```

## Where the pieces live

| File | What it does |
| --- | --- |
| `lib/attribution.ts`, `lib/attribution-store.ts`, `components/attribution-tracker.tsx` | First and latest touch (UTMs, ad click ids, referrer host, landing page) kept in `localStorage["esh_attribution_v1"]` for 90 days. Every `TrialCTA` link forwards it to the app. |
| `lib/funnel/definition.ts` | **The funnel itself.** Events, contact properties, routing rules, every email's copy, and the four automation graphs. Edit here. |
| `lib/funnel/lead-record.ts` | Turns one submission into a route, contact properties, event payload, team alert and webhook body. Pure. |
| `lib/funnel/checks.ts` | Compliance and variable checks every email must pass (unsubscribe link, postal address, fallbacks, UTM-tagged links). |
| `lib/leads.ts` | `captureLead()`: upserts the Resend contact, sends the funnel event, alerts the team, posts the webhook. |
| `app/actions.tsx`, `app/tools/daily-pl-cheat-sheet/actions.ts` | The two forms. Both call `captureLead()`. |
| `scripts/provision-funnel.ts` | Pushes the definition to Resend (`pnpm funnel:provision`). |
| `scripts/funnel-event.ts` | Sends one event by hand (`pnpm funnel:event`). |

## Routing

| Source | Condition | Tier | Priority | What happens |
| --- | --- | --- | --- | --- |
| Contact form | 3+ locations | sales | high | Alert `[Sales · call today]`. Sales sequence backs up the personal reply. |
| Contact form | 2 locations | sales | normal | Alert `[Sales · reply within the hour]`. Sales sequence. |
| Contact form | 1 location, paid click | self-serve | high | Alert `[Self-serve · paid click · reply today]`. Self-serve sequence. |
| Contact form | 1 location | self-serve | normal | Alert `[Self-serve]`. Self-serve sequence. |
| Cheat-sheet download | any | nurture | — | No alert. Nurture sequence. |

The visitor's own confirmation email and on-page message also change by tier: self-serve and nurture get a trial link straight away; sales leads are told a person will reply.

## Sequences

Each sequence waits on an event between emails and stops the moment that event arrives, so nobody is emailed about something they've already done. Days are counted from the triggering event.

**Lead magnet → trial** (`lead.magnet_downloaded`, stops on `trial.started`)
day 1 *Did last night's numbers make sense?* · day 4 *The number you can change before tonight* · day 8 *Your daily P&L, without the spreadsheet* · day 14 *Should I stop sending these?*

**Contact (1 location) → self-serve trial** (`lead.contact_self_serve`, stops on `trial.started`)
day 1 *The fastest way to see if EasyShiftHQ fits* · day 4 *Where to start in your first 10 minutes* · day 10 *Should I stop sending these?* (same text as the last nurture email, with self-serve links)

**Contact (multi-location) → sales follow-up** (`lead.contact_sales`, stops on `lead.sales_engaged`)
day 2 *Running EasyShiftHQ across your locations* · day 7 *Closing the loop*. These are a backstop, not the reply. Once someone has actually talked to the lead, run:

```bash
pnpm funnel:event lead.sales_engaged owner@restaurant.com
```

**Trial onboarding** (`trial.started`, stops on `subscription.started`)
The trial is 30 days (first month free).
- Not activated: day 0 welcome (connect your POS) → day 2 *Want us to set it up with you?* → day 5 setup-call offer → day 27 *Your trial ends …*
- Activated (`trial.activated`): no more setup nudges; *Keep your daily P&L running* (plans, annual −17%) around day 19–23, then the trial-ending reminder around day 23–27.

`lib/funnel/funnel.test.mjs` simulates each path and pins these timings.

## App events (app.easyshifthq.com)

The site sends the three `lead.*` events itself. The trial sequence needs the app to send these, by email address, from its server:

```ts
import { Resend } from "resend"
const resend = new Resend(process.env.RESEND_API_KEY)

// When the account is created
await resend.events.send({
  event: "trial.started",
  email: user.email,
  payload: { greeting_name: user.firstName || "there", trial_ends_on: "October 12", plan: "growth" },
})

// When the first POS is connected (the moment the product starts paying off)
await resend.events.send({ event: "trial.activated", email: user.email, payload: { milestone: "pos_connected" } })

// When they subscribe
await resend.events.send({
  event: "subscription.started",
  email: user.email,
  payload: { plan: "growth", location_count: 2 },
})
```

`trial_ends_on` is shown to the person as written ("Your trial ends October 12"), so format it for humans. The app should also read the `utm_*` and `mkt_*` params the site forwards on signup links and store them on the account, so trials and revenue can be credited to a channel.

Until the app sends these, you can test the trial sequence end to end with your own address:

```bash
pnpm funnel:event trial.started you@easyshifthq.com greeting_name=Jose trial_ends_on="October 12" plan=growth
```

## Provisioning

1. Fill in the funnel section of `.env.local` (see `.env.example`). `RESEND_API_KEY` must be a full-access key.
2. `pnpm funnel:provision`: a dry run that validates every email and automation and prints the plan.
3. `pnpm funnel:provision --apply`: creates or updates the events, contact properties and templates, and creates the automations **disabled**.
4. Review the automations in the Resend dashboard. They are disabled, so a test event sent now is only accepted; it does not run a sequence.
5. `pnpm funnel:provision --apply --enable` switches them on.
6. Send yourself a test event (see above) and check the first email arrives.

Re-running after editing `lib/funnel/definition.ts` updates events, properties and templates in place, and the graph of any automation that is still disabled. Contact property types are never changed once created.

### Changing a live sequence

Resend does not accept graph changes (steps, waits, connections) on an enabled automation, so the script leaves live automations untouched and says so. Template text changes need none of this: they go out on the next `--apply`. To change a live graph:

1. In the Resend dashboard, disable the automation. This cancels its runs in progress: people part-way through the sequence get no more emails from it.
2. `pnpm funnel:provision --apply` pushes the new graph.
3. `pnpm funnel:provision --apply --enable` switches it back on.

## Getting leads from outside the site

Every link you post elsewhere should carry UTMs so the lead's first touch, the team alert, and the trial are all credited:

| Channel | `utm_source` | `utm_medium` | Example `utm_campaign` |
| --- | --- | --- | --- |
| Google Ads | `google` | `cpc` | `pl-software` (gclid is captured automatically) |
| Meta / LinkedIn ads | `facebook` / `linkedin` | `paid_social` | `cheat-sheet-q4` |
| Organic social posts | `linkedin`, `facebook`, `instagram` | `social` | `prime-cost-post` |
| Restaurant groups and forums | `reddit`, `facebook-groups` | `community` | `r-restaurateur` |
| Partners (POS resellers, accountants) | partner slug | `partner` | `toast-reseller-austin` |
| Podcasts and YouTube | show slug | `audio` / `video` | episode slug |
| Our own emails | `easyshifthq` | `email` | set automatically by the sequences |

Point cold traffic at the cheat sheet (`/tools/daily-pl-cheat-sheet`), because it converts better than a trial ask. Point warm traffic (retargeting, partner referrals) at `/pricing` or straight to the trial.

## Privacy rules

- PostHog events carry the channel, tier and location count, never an email address or name.
- Server logs from `lib/leads.ts` never include an email address or name.
- Every sequence email has Resend's unsubscribe link and the postal address, and `checks.ts` fails provisioning if either is missing. Unsubscribed contacts are never resubscribed by a later form fill.
