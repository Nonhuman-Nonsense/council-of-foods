# Council of Foods — agent notes

A political arena where AI-driven foods discuss the broken food system. Three parts:
`client/` (React + Vite + zustand, socket.io client), `server/` (Node + Express + socket.io +
MongoDB, conversation/TTS orchestration), and `button/` (talk-button stack for installations).
`shared/` holds the socket protocol types and prompts used by both sides.

## Required reading

- **[TESTING.md](TESTING.md)** — the testing philosophy: what deserves a test, at what level,
  and what to delete. Read this **before adding or modifying tests**. Key rules: test
  behaviors at module boundaries, one behavior per test, table-driven matrices, search for
  existing coverage before adding a file, never assert prompt wording.
  For an audit, `node generate-test-inventory.mjs` writes `test-inventory.md`, a mechanical
  scan (large files, duplicate test names, coverage gaps) that supports it. It is not committed:
  a stale copy misleads.
- **[RESILIENCE.md](RESILIENCE.md)** — how the live client survives socket drops (pending
  intents + reconciler). Read this **before touching any client→server socket action** or
  reconnect/resume logic. New client-driven socket actions must follow this pattern.
- [README.md](README.md) — project overview and build instructions.
- [server/README.md](server/README.md) — backend details and test modes (mock/fast/full).
- [MUSEUM.md](MUSEUM.md) — physical installations: museum kiosks and presented screenings
  (app mode, button bridge, staff setup).
- [LETTERS.md](LETTERS.md) — meetings that end in a letter a being sends: the ending's steps,
  outbox, replies, recipients. Read it **before changing the letter ending or its prompts**.
- [FOOTPRINT.md](FOOTPRINT.md) — the AI footprint meter: what is recorded, how it is
  estimated, the meter screen and its sources.

The `docs/` folder is for work-in-progress design docs only; durable architecture
descriptions live in the root docs above.

## App modes

Three: `web` (the visitor's own browser), `museum` (unattended installation), and
`presenter` (an installation someone presents at a screening). Museum and presenter are
both *installations* — the app owns the whole screen on hardware the visitor does not own.

**Nothing outside `client/src/settings/capabilities.ts` may branch on the mode.** Every
behavioural difference is a named capability in that one table, and `capabilitiesFor()` is
the only place a mode is read. A `mode === "museum"` test anywhere else silently drops every
other mode into the web branch — which is exactly how presenter mode's first cut broke. Add
a capability that names the behaviour instead, so each mode has to answer for it.

## Don't drive the app in a browser

Verifying a change by starting a dev server and clicking through the UI is never worth what
it costs here — the dev ports are usually already taken (by the developer, or a sibling
project on the same machine), and a meeting needs a live server, Mongo and provider keys
before anything interesting happens. Verify through the test suites instead. When a change is
visual, hand the developer a way to look at it themselves — a temporary, clearly-marked flag
they can switch on beats a screenshot — and say when it is ready to test.

## Commands

- Server: `cd server && npm test` (type-check + all tests, mocked APIs);
  `npm run test:unit` / `test:integration` for the split; `npm run dev` to run.
- Client: `cd client && npm test` (type-check + all tests); `npm run dev` to run.
- Docker images: `cd server && npm run release` builds every production image from its GitHub
  branch and pushes it to Docker Hub. It publishes: run it only when asked to, or with
  `-- --no-push`. See [README.md](README.md) → Release docker images.
- Lint either side with `npm run lint`; the client's also runs `scripts/lint-shell.sh` (shellcheck
  on every `.sh`, skipped with a warning when shellcheck is not installed).
- Kiosk windows: `museum/kiosk/smoke-chrome.sh` checks their Chrome-facing parts against a
  headless Chrome (macOS, not CI). Run it after changing `kiosk-window.sh`, and before
  installing on a venue Mac.
- Read an installation's stored browser log (stored whenever #staff → Logging is on):
  `cd server && npm run logs -- --venue <id> --unanswered --since 24h`, then `--setup <id>`.
  See [MUSEUM.md](MUSEUM.md) → Dev logging.
- Those read scripts (`logs`, `network`, …) read the database `server/.env` names. For production,
  `cd server && npm run prod -- <script> …` (SSH tunnel, read-only user; needs
  `server/.env.production.local`, see [server/README.md](server/README.md) → Reading production data).
