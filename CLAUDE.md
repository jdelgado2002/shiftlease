# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

EasyShiftHQ — a marketing/landing site for a restaurant management SaaS product. It is a Next.js 15 App Router project using React 19, TypeScript, and Tailwind CSS v4. The site collects waitlist signups via a contact form powered by Resend (email API).

## Commands

- `pnpm dev` — start dev server (localhost:3000)
- `pnpm build` — production build
- `pnpm lint` — run ESLint
- `pnpm start` — serve production build
- `pnpm test` — unit tests for pure helpers in `lib/` (Node's built-in test runner, `*.test.mjs`)
- `pnpm funnel:provision [--apply] [--enable]` — validate the lead funnel and push it to Resend (dry run without `--apply`)
- `pnpm funnel:event <event> <email> [key=value]` — send one funnel event by hand (e.g. `lead.sales_engaged` once the team has talked to a lead)

Package manager is **pnpm**.

## Architecture

- **App Router**: all pages live under `app/`. Uses Next.js file-based routing with `page.tsx` files.
- **Server Actions**: `app/actions.tsx` contains the `joinWaitlist` server action that sends emails via Resend. Requires env vars: `RESEND_API_KEY`, `SENDER_EMAIL_NOTIFICATIONS`, `SENDER_EMAIL_WELCOME`, `ADMIN_EMAIL`.
- **Lead funnel** (full write-up in `docs/lead-funnel.md`): both forms (`joinWaitlist` and the cheat-sheet action) call `captureLead()` in `lib/leads.ts`, which routes the lead (sales / self-serve / nurture), upserts it as a Resend contact, sends the funnel event that starts its Resend Automation, alerts the team and optionally POSTs to `LEAD_WEBHOOK_URL`. The funnel itself (events, contact properties, routing, every email, automation graphs) is defined in `lib/funnel/definition.ts` and pushed with `pnpm funnel:provision`; `lib/funnel/funnel.test.mjs` pins the routing and sequence timings. First/latest-touch attribution lives in `lib/attribution.ts` (stored client-side by `components/attribution-tracker.tsx`) and is forwarded on every trial link.
- **Pure `lib/` files run under Node directly** (tests and scripts use type stripping): import other pure files with relative `.ts` paths, not `@/`, and use only erasable TypeScript (no enums or parameter properties; tsconfig enforces `erasableSyntaxOnly`).
- **Feature pages**: `app/features/*/page.tsx` — each feature detail page uses the shared `components/feature-page-layout.tsx` layout component.
- **UI components**: `components/ui/` contains shadcn/ui components (new-york style, RSC-compatible). Add new ones via `npx shadcn@latest add <component>`.
- **Path aliases**: `@/*` maps to the project root (e.g., `@/components/...`, `@/lib/...`).
- **Styling**: Tailwind CSS v4 with CSS variables for theming. All global styles live in `app/globals.css`, which the root layout imports. Design tokens (including the `under`/`over` ledger colors) are declared in its `@theme` block, so they are available as Tailwind utilities.
- **SEO**: Structured data components in `components/structured-data.tsx`. Metadata defined in `app/layout.tsx`. Google Analytics (G-59L6CWW9YN) loaded via `next/script`.
- **Analytics**: PostHog (`components/posthog-provider.tsx`) shares its project with the app (`app.easyshifthq.com`) and only initializes on the production hosts listed in `lib/analytics.ts`. Custom events: `trial_cta_clicked` (every `TrialCTA`), `waitlist_joined` (location_count, lead_tier, channel, has_phone), `lead_magnet_downloaded` (tool, channel, credited utm_*, landing_page). Never send PII (email, names) as event properties.
- **Build config** (`next.config.mjs`): TypeScript errors **fail** the build — there is no `ignoreBuildErrors` escape hatch, so keep `npx tsc --noEmit` clean. ESLint is still skipped during builds (`eslint.ignoreDuringBuilds`) because the repo has no ESLint config yet; `pnpm lint` does not currently lint anything.
