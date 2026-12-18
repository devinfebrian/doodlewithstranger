---
name: verify-doodle
description: Launch and drive the Doodle two-player drawing game in real browser contexts to prove anonymous queue/match, aliases and roles, live Canvas strokes, locked non-drawer, server-driven timers, and reconnect. Use for /verify-doodle, "verify Doodle", or before shipping changes to the client, game server, or protocol.
---

# Verify Doodle

Doodle is a SvelteKit web app backed by a separate Bun WebSocket game server. The current increment covers anonymous matchmaking, a shared canvas, server-timed scribble/draw/reveal phases through both rounds, and reconnect within a 15-second grace. It has no database, labels, bets, or clips yet.

## Launch

One command runs build, launch, doctor, browser drive, cleanup, and the evidence check:

```sh
env -u BUN_OPTIONS bun .cursor/skills/verify-doodle/scripts/run-verification.ts
```

It writes scratch logs to `.verify/run.log`, `.verify/server.log`, and `.verify/app.log`, spawns only its own children on `127.0.0.1:8787` (game) and `127.0.0.1:4173` (built app), and refuses to start if either URL already responds. The app starts from an empty data state; Increment 1 has no data directory or seed data. Readiness is the `/health` JSON from the game server plus HTTP 200 from the app root.

Manual launch for debugging:

```sh
env -u BUN_OPTIONS bun --bun run build
mkdir -p .verify
env -u BUN_OPTIONS DOODLE_PORT=8787 DOODLE_HOST=127.0.0.1 DOODLE_ALLOWED_ORIGINS=http://127.0.0.1:4173 bun server/index.ts > .verify/server.log 2>&1 &
SERVER_PID=$!
env -u BUN_OPTIONS PORT=4173 HOST=127.0.0.1 PUBLIC_GAME_WS_URL=ws://127.0.0.1:8787/ws bun ./build > .verify/app.log 2>&1 &
APP_PID=$!
```

Wait for `{"ok":true,"service":"doodle-game",...}` from `http://127.0.0.1:8787/health` and HTTP 200 from `http://127.0.0.1:4173/`.

## Doctor

```sh
env -u BUN_OPTIONS bun .cursor/skills/verify-doodle/scripts/doctor.ts
```

Read-only checks: game `/health` answers 200 with `ok: true` and `service: "doodle-game"`; app `/` answers 200 with HTML containing `data-testid="game"`. Exit 0 means both are worth driving. Exit 1 prints which endpoint failed.

## Drive

The harness is Playwright with Chromium. Always use two isolated `browser.newContext()` contexts, one page each, at a mobile viewport. Start from the feature map in `features/README.md`, then run the matching recipe or the full two-context proof.

Full proof while servers are already running (started manually or by the helper):

```sh
env -u BUN_OPTIONS DOODLE_REUSE_SERVERS=1 bunx playwright test e2e/two-contexts.e2e.ts --reporter=list
```

The test drives real UI controls and reads real canvas pixels through `getImageData`; it does not call internal stores, test-only endpoints, or a fake clock. It uses real 3s/15s/45s phases, so allow about 60 seconds plus build time. The helper in Launch runs this same test with its own servers.

Stable hooks live on the page and canvas: `game` (`data-phase`, `data-connection`), `queue-button`, `cancel-queue-button`, `play-again-button`, `role-badge`, `alias-you`, `alias-opponent`, `category`, `countdown`, `phase-title`, `secret-message`, `reconnecting-banner`, `drawing-canvas` (`data-can-draw`), and `opponent-status`. The board is hidden during `matched` and `abandoned`.

## Evidence

A successful helper run leaves these files, which are the proof and must survive cleanup:

- `test-artifacts/evidence/01-matched-a.png`, `01-matched-b.png`: paired aliases, opposite roles, shared category, countdown.
- `02-scribble-active.png`, `02-scribble-locked.png`: scribbler drawing; finisher's blank locked canvas.
- `03-draw-active.png`, `03-draw-live-watch.png`: finisher drawing; watcher seeing the live stroke.
- `04-reconnected-draw.png`: finisher reloaded mid-draw and resumed.
- `05-watcher-reconnected.png`: watcher reloaded mid-stroke; the continued stroke is asserted by pixel count after this screenshot.
- `.verify/run.log`, `.verify/server.log`, `.verify/app.log`: commands and server output.
- Playwright's `.last-run.json` under `test-artifacts/`.

Proof standards: two separate contexts; non-empty distinct aliases; opposite role badges; identical category; scribble pixels rise for the scribbler while the finisher's canvas stays blank and locked; locked drags add no pixels; the finisher's live stroke raises both canvases; both reload reconnects keep the same alias and draw phase; `data-can-draw` flips for the active player; the active stroke continues after both reloads. UI evidence alone is insufficient; unit tests cover grace expiry and late-message rejection:

```sh
env -u BUN_OPTIONS bun --bun run test:unit --run server/engine.test.ts
```

## Cleanup

The helper kills only the two child processes it started and waits for them to exit. For manual launch, kill `$SERVER_PID` and `$APP_PID` and wait for them. Never kill by process name. Leave `test-artifacts/evidence/` and `.verify/` in place as proof. Playwright clears `test-artifacts/` at the start of its next run; copy any evidence you need to preserve elsewhere before rerunning. Do not hold files in `test-artifacts/` open in a viewer or archive reader on Windows: Playwright's clear-output step stalls if a file is locked.

## Helpers

- `.cursor/skills/verify-doodle/scripts/run-verification.ts` — builds, launches both servers, waits for readiness, runs the doctor, drives the Playwright proof with `DOODLE_REUSE_SERVERS=1`, cleans up its own children, and verifies the eight evidence images exist. Invoke with the Launch command above.
- `.cursor/skills/verify-doodle/scripts/doctor.ts` — read-only endpoint check; run directly or import `runDoctor`.
- `e2e/two-contexts.e2e.ts` — the Playwright drive itself. It is also the `bun --bun run test:e2e` target.

Harness note: the `env -u BUN_OPTIONS` prefix is required in this agent harness because its preload makes `bunx` hang. On a normal terminal, `bunx playwright test` and `bun .cursor/skills/verify-doodle/scripts/run-verification.ts` work without it.
