# OfficePilot — working notes

An AI business assistant for small businesses, agencies, consultants, and
freelancers. Generates proposals, SOPs, project plans, meeting summaries, and
business emails, grounded in the customer's own business profile.

**Sold as a $50 one-time lifetime licence**, with a 7-day metered free trial (no
card) and a 30-day money-back guarantee.

**Current state: everything except generation.** Billing, licensing, recovery,
workspace, documents, export, and the daily maintenance job all ship. `tsc` is
clean and 76 tests pass.

`services/generation/` holds only `reservation.ts` — the cost ceiling and
concurrency enforcement. There is no `generate()`, no Anthropic call, no compose
UI. That is Lane D, and it is deliberately blocked on the gate below.

## The thesis, and the gate on it

OfficePilot's only differentiator is that it knows *this* business — services,
rates, terms, house style — so the customer never re-explains themselves.
ChatGPT writes proposals perfectly well for $20/month.

**Gate O3 must pass before the generation service is built.** Grounded Haiku
must beat ungrounded Sonnet on at least 7 of 10 blind real briefs. The harness
lives at `../officepilot-o3/`. If it fails, the answer is to enrich the profile,
restore lightweight retrieval, narrow the document type, or reprice — not to
build harder.

**The gate has not been run.** `profile.json` still has 9 `REPLACE ME` and
`briefs.json` 10; there is no `output/`. It needs a real business profile, ten
real briefs, and blind human scoring — an agent cannot supply any of the three
without destroying what the experiment measures. This is the one thing standing
between the repo and its last lane.

## Stack

| Concern    | Choice                                              |
| ---------- | --------------------------------------------------- |
| Framework  | Next.js 15.5.22 (App Router), React 19, TS strict    |
| Styling    | Tailwind CSS v4                                     |
| Database   | PostgreSQL via Prisma 7 (driver adapter)            |
| Auth       | Auth.js v5, JWT sessions, Google only               |
| Payments   | Stripe Managed Payments (merchant of record)        |
| AI         | Anthropic. Haiku default, Sonnet for explicit polish |
| PDF        | `@react-pdf/renderer` (not headless Chromium)       |
| Validation | Zod                                                 |
| Tests      | Vitest                                              |

**Pinned to Next 15 deliberately**, matching LeadPilot. Next 16 renames
`middleware.ts` to `proxy.ts` and Auth.js v5 is beta there. Upgrade both repos
together, later.

## Commands

```bash
npm run dev         # :3000
npm run typecheck   # tsc --noEmit
npm run lint
npm run test        # vitest run
npm run db:push     # sync schema (dev)
npm run db:studio
```

## Four principles the schema encodes

**Every business-critical limit is enforced, not estimated.** Cost ceilings and
concurrency are decided by conditional database writes. On serverless an
in-memory counter is per-instance and therefore fiction.

**Business-critical operations are atomic.** Payment, licensing, refunds,
ownership transfer, and permanent deletion either fully happen or fully roll
back. Never leave a refunded order attached to an active entitlement.

**Customer data is recoverable.** Soft deletes with a retention window,
`previousContent` on every document, partial drafts preserved when generation is
interrupted, and a read-only grace period after refund. Getting your money back
should not also cost you your work.

**Cost is metered in micros.** A document costs ~14,000–17,000 micros
($0.014–$0.017). Stored as cents that rounds to 1 — a ~29% undercount that lets
users exceed the ceiling by ~40%. Cents cannot represent the unit this business
runs on.

## Things that will bite

**The middleware matcher excludes `/api/webhooks/*` and this is load-bearing.**
Stripe POSTs with a signature header and no session cookie. If that path sits
behind edge auth, Stripe gets a redirect, treats delivery as failed, and gives
up. Nothing errors on our side — the card is charged and the licence is never
granted. See the comment in `middleware.ts`.

**Grant entitlements on `payment_intent.succeeded`, never
`checkout.session.completed`.** The latter fires for async payment methods with
`payment_status: 'unpaid'`, which hands the product away free.

**Stripe signature verification needs the raw body.** `req.json()` breaks it.

**`finally` does not run on Vercel when the client disconnects.** Usage metering
and partial-draft persistence must run inside `after()` wired to
`ReadableStream.cancel`, or interrupted generations lose both the draft and the
cost record — and interrupted generations are systematically the expensive ones.

**Reservation expiry is lazy, evaluated on acquire.** A crashed instance must
not lock a paying customer out until a nightly job notices.

**Licence transfers are blocked during the refund window.** Otherwise a buyer
can sell the licence, transfer it, then refund the original charge; revocation
lands on the innocent transferee.

**The recovery link is consumed by POST, never GET.** Outlook Safe Links and
Proofpoint issue a GET on every URL in inbound mail and would burn a single-use
token before the human clicks.

## Layout

Routes are thin: they authenticate, validate, and delegate. The business rules
live in `services/`, which is where the tests point.

```
app/
  actions/        # server actions: checkout, recovery, workspace
  api/
    auth/[...nextauth]/   # Auth.js handler (Node runtime)
    webhooks/stripe/      # grants on payment_intent.succeeded, raw body
    cron/daily/           # GET + Bearer CRON_SECRET — Vercel Cron's shape
    export/               # workspace download
  onboarding/ settings/ documents/ recover/ sign-in/
components/       # profile-form, recover-form, upgrade-button
lib/
  env.ts          # validated config, lazy server parse
  auth.ts         # full Auth.js config (Node)
  auth.config.ts  # edge-safe subset, used by middleware
  prisma.ts       # client singleton, Prisma 7 driver adapter
  errors.ts       # typed business errors carrying UI recovery info
  logger.ts
services/
  billing/stripe.ts           # checkout, grant, refund, chargeback
  generation/reservation.ts   # cost ceiling + concurrency; reserve, then settle
  recovery/       # licence recovery and transfer
  workspace/      # onboarding and business profile
  documents/      # soft delete, restore, safe overwrite
  export/         # zip + PDF
  notifications/
test/             # vitest, 76 tests
prisma/schema.prisma
middleware.ts     # webhook exclusion lives here
```

## Related

- **LeadPilot** (`../AI-Sales-Platform`, repo `msyed656/leadpilot`) — private
  internal prospecting platform. Separate repo, database, and deployment. The
  only coupling is a one-way signed attribution webhook, and it is deferred.
- **O3 harness** (`../officepilot-o3`) — the quality gate.
- Design doc and test plan: `~/.gstack/projects/AI-Sales-Platform/`.

## Skill routing

When the user's request matches an available skill, invoke it via the Skill tool.

- Product ideas/brainstorming → /office-hours
- Architecture → /plan-eng-review
- Bugs/errors → /investigate
- QA/testing → /qa
- Code review → /review
- Ship/deploy/PR → /ship
