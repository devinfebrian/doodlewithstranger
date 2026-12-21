---
name: verify-doodle
description: Launch and drive the Doodle two-player drawing game in real browser contexts to prove anonymous queue/match, aliases and roles, live Canvas strokes, locked non-drawer, labels and bets, reveal outcomes, round summaries, clip creation/sharing/replay, Play again, server-driven timers, reconnect, restart recovery, and SQLite persistence. Use for /verify-doodle, "verify Doodle", or before shipping changes to the client, game server, protocol, or database.
---

# Verify Doodle

Doodle is a SvelteKit web app backed by a separate Bun WebSocket game server with SQLite persistence (`bun:sqlite`, path `data/doodle.db` by default, `DOODLE_DB_PATH` override). Increment 3 covers anonymous matchmaking, a shared canvas, server-timed scribble/draw/reveal phases through both rounds, one immutable label from the round Finisher and one immutable guess (bet) from the round Scribbler compared with shared normalization, reveal cards, both round summaries at complete, one atomically created immutable clip per match, clipboard/native sharing, a public unlisted animated replay at `/clips/<clipId>`, Play again, reconnect within a 15-second grace, boot-sweep/restart recovery, and persisted matches/participants/strokes/round_results/bets/clips rows.

## Launch

One command runs build, launch, doctor, browser drive, cleanup, database copy/check, and the evidence check:

```sh
env -u BUN_OPTIONS bun .cursor/skills/verify-doodle/scripts/run-verification.ts
```

It writes scratch logs to `.verify/run.log`, `.verify/server.log`, and `.verify/app.log`, spawns only its own children on `127.0.0.1:8787` (game) and `127.0.0.1:4173` (built app), and refuses to start if either URL already responds. Both the game server and the built app are launched with `DOODLE_DB_PATH=.verify/doodle-verify.db` so the app can serve `/clips/<clipId>` from the same database; stale `.verify/doodle-verify.db`, `-wal`, and `-shm` files are removed before start so the local `data/doodle.db` is untouched (the helper records and asserts its before/after state). Readiness is the `/health` JSON from the game server plus HTTP 200 from the app root. After Playwright exits, the helper stops both servers, checkpoints the isolated database, copies it to `test-artifacts/evidence/doodle-verification.db`, checks evidence, scans `.verify/server.log` for tokens/aliases/labels/guesses, and verifies persisted rows including the first match's clip against `test-artifacts/evidence/browser-state.json`.

Manual launch for debugging:

```sh
env -u BUN_OPTIONS bun --bun run build
mkdir -p .verify
rm -f .verify/doodle-verify.db .verify/doodle-verify.db-wal .verify/doodle-verify.db-shm
env -u BUN_OPTIONS DOODLE_PORT=8787 DOODLE_HOST=127.0.0.1 DOODLE_ALLOWED_ORIGINS=http://127.0.0.1:4173 DOODLE_DB_PATH=.verify/doodle-verify.db bun server/index.ts > .verify/server.log 2>&1 &
SERVER_PID=$!
env -u BUN_OPTIONS PORT=4173 HOST=127.0.0.1 PUBLIC_GAME_WS_URL=ws://127.0.0.1:8787/ws DOODLE_DB_PATH=.verify/doodle-verify.db bun ./build > .verify/app.log 2>&1 &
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

The test drives real UI controls and reads real canvas pixels through `getImageData`; it does not call internal stores, test-only endpoints, or a fake clock. It uses real 3s ready, 15s scribble, 45s draw, and 10s reveal phases: the full match takes about 143 seconds, the Play again match reaches its round 1 no_bet reveal after about 73 more seconds, plus interactions and clip replay waits, so allow about four to five minutes plus build time (the verified Increment 3 run took 3.8 minutes). The Playwright test timeout is 300 seconds. The helper in Launch runs this same test with its own servers and isolated database.

The drive covers, in order: queue/pair/aliases/roles/category; scribble privacy and pixel growth; the finisher locked during scribble; draw live relay both canvases; the finisher reloading mid-draw; the watcher reloading mid-stroke and continuing; lock enforcement; round 1 draw label `Velvet Cat` and guess `  velvet   cat  ` with role-specific controls, disabled post-submit controls, opponent privacy before reveal, and `correct` reveal; round 2 role swap, a different category, reset submissions, label `Mismatch One` and guess `Mismatch Two`, pre-reveal privacy, and `incorrect` reveal; complete with both round summaries, no numeric score, no inputs, and clip share controls; sharing the clip URL to the clipboard; opening `/clips/<clipId>` in a fresh isolated context and checking replay results/aliases/privacy, canvas pixels, Replay, and 404; Play again into a new match id; and a second-match round 1 with only the label `Solo Label` submitted, producing a `no_bet` reveal showing `No bet`.

Stable hooks live on the page and canvas: `game` (`data-phase`, `data-connection`, `data-match-id`), `queue-button`, `cancel-queue-button`, `play-again-button`, `role-badge`, `alias-you`, `alias-opponent`, `category`, `countdown`, `phase-title`, `secret-message`, `reconnecting-banner`, `drawing-canvas` (`data-can-draw`), and `opponent-status`. During draw, the Finisher gets `label-input`, `label-submit`, and `label-submitted`; the Scribbler gets `bet-input`, `bet-submit`, and `bet-submitted`. There are no input, textarea, or contenteditable elements in `idle`, `matched`, `round1_scribble`, `round2_scribble`, `round1_reveal`, `round2_reveal`, `complete`, or on the clip page. Reveal shows `round-result` (`data-outcome` = `correct`, `incorrect`, `no_label`, or `no_bet`), `reveal-label`, `reveal-guess`, `reveal-outcome`, `reveal-role`, and `reveal-category`. Complete shows `round-summary-1` and `round-summary-2` (`data-outcome`), `clip-link`, `share-clip-button`, `clip-share-status`, and `play-again-button`. The clip page shows `clip-page`, `clip-replay` (`data-clip-complete`), `clip-round-1`/`clip-round-2`, `clip-scribbler-N`/`clip-finisher-N`, `clip-canvas-N`, `clip-result-N` (`data-outcome`), and `clip-replay-button`. The board is hidden during `matched` and `abandoned`.

## Evidence

A successful helper run leaves these files, which are the proof and must survive cleanup:

- `test-artifacts/evidence/01-matched-a.png`, `01-matched-b.png`: paired aliases, opposite roles, shared category, countdown.
- `02-scribble-active.png`, `02-scribble-locked.png`: scribbler drawing; finisher's blank locked canvas.
- `03-draw-active.png`, `03-draw-live-watch.png`: finisher drawing; watcher seeing the live stroke.
- `04-reconnected-draw.png`: finisher reloaded mid-draw and resumed.
- `05-watcher-reconnected.png`: watcher reloaded mid-stroke; the continued stroke is asserted by pixel count after this screenshot.
- `06-round1-submitted-finisher.png`, `06-round1-submitted-scribbler.png`: both round 1 submissions visible and disabled with only the role-specific form, before reveal and with opponent text hidden.
- `07-round1-reveal-a.png`, `07-round1-reveal-b.png`: both contexts at `round1_reveal` showing drawing, category, label `Velvet Cat`, guess `velvet   cat`, and `correct`.
- `08-round2-draw-finisher.png`, `08-round2-draw-scribbler.png`: round 2 (roles swapped, new category, reset forms) after `Mismatch One` and `Mismatch Two` submissions, before reveal.
- `09-round2-reveal-a.png`, `09-round2-reveal-b.png`: both contexts at `round2_reveal` showing label/guess and `incorrect`.
- `10-complete-a.png`, `10-complete-b.png`: both contexts at `complete` with round 1 `correct` and round 2 `incorrect` summaries, labels/guesses, and no numeric score.
- `11-play-again-a.png`, `11-play-again-b.png`: both contexts on the new match's `matched` screen with a new `data-match-id`.
- `12-nobet-submitted-finisher.png`, `12-nobet-waiting-scribbler.png`: second match round 1 draw with only `Solo Label` submitted and the Scribbler's bet left empty.
- `13-nobet-reveal-a.png`, `13-nobet-reveal-b.png`: both contexts at `round1_reveal` with `data-outcome="no_bet"`, label `Solo Label`, and guess `No bet`.
- `14-clip-page.png`: the isolated `/clips/<clipId>` page after replay completes, showing both round canvases with drawings, Scribbler/Finisher aliases (swapped in round 2), result cards, and Replay control.
- `test-artifacts/evidence/browser-state.json`: observed match id, clip id, aliases, current roles, reconnect tokens/hashes, round categories, labels/guesses/outcomes, and the second match no_bet state.
- `test-artifacts/evidence/doodle-verification.db`: checkpointed copy of the isolated `.verify/doodle-verify.db` taken after the server stops.
- `.verify/run.log`, `.verify/server.log`, `.verify/app.log`: commands and server output. `.verify/server.log` must contain no tokens, aliases, labels, or guesses.
- Playwright's `.last-run.json` under `test-artifacts/`.

Proof standards: two separate contexts; non-empty distinct aliases; opposite role badges that swap in round 2; identical category per round and different categories between rounds; scribble pixels rise for the scribbler while the finisher's canvas stays blank and locked; locked drags add no pixels; the finisher's live stroke raises both canvases; both reload reconnects keep the same alias and draw phase; `data-can-draw` flips for the active player; the active stroke continues after both reloads. Labels and guesses are never visible on the opponent's page DOM or input values before reveal; controls are role-specific, one-shot, and disabled after submit; reveal shows the exact label, trimmed guess, category, role context, and outcome on both pages; complete shows both summaries with no numeric score plus the same clip link on both pages while Play again remains visible; Share copies the absolute `/clips/<clipId>` URL and status says `Link copied`; the isolated clip page has no inputs, shows both round outcomes/categories/labels/guesses, both round aliases with roles swapped, SSR/rendered HTML containing none of the match id, tokens, or player ids, >300 non-background pixels on each canvas after replay, a working Replay reset, and 404 for a missing clip. Play again creates a new match id while preserving the completed match rows and clip. SQLite proof checks the completed first match row, two participants with matching aliases/roles and SHA-256 token hashes (not raw tokens), stroke rows with normalized points and server timestamps for the expected scribble/finish strokes, two round_results and two bets rows with exact label/guess text, normalized text, outcomes, and resolved timestamps, the first match's single clip row (`id`/`match_id`/`created_at = completed_at`, valid two-round payload, aliases/roles, results, expected stroke counts, and no match id/player ids/token hashes/tokens), preservation of first-match rows alongside the second match, and the second match's pending label plus `no_bet` round_result/bet row with NULL guess (the second match may advance from `round1_reveal` to `round2_scribble`/`round2_draw` or be abandoned by disconnect grace while Playwright exits; the checker verifies whatever pending state was persisted). The checker also verifies WAL journal mode, integrity, and foreign keys; busy timeout is connection-local and not externally persisted. Unit tests cover grace expiry, late messages, normalization, protocol v3, clip payload validation, atomic clip creation and failed completion, live-match restart resume/open-stroke closure, expired boot/lazy sweeps, reconnect grace expiry, terminal lazy restore with `readClip`, latest-match per-token restore isolation, and engine/db boundaries:

```sh
env -u BUN_OPTIONS bun --bun run test:unit --run server/engine.test.ts server/db.test.ts src/lib/normalize.test.ts src/lib/protocol.test.ts src/lib/clip.test.ts
```

## Cleanup

The helper kills only the two child processes it started and waits for them to exit. For manual launch, kill `$SERVER_PID` and `$APP_PID` and wait for them. Never kill by process name. Leave `test-artifacts/evidence/` and `.verify/` in place as proof. Playwright clears `test-artifacts/` at the start of its next run; copy any evidence you need to preserve elsewhere before rerunning. Do not hold files in `test-artifacts/` open in a viewer or archive reader on Windows: Playwright's clear-output step stalls if a file is locked. The helper removes stale `.verify/doodle-verify.db*` files before each run and leaves `data/doodle.db` untouched.

## Helpers

- `.cursor/skills/verify-doodle/scripts/run-verification.ts` — builds, launches both servers with the isolated DB path, waits for readiness, runs the doctor, drives the Playwright proof with `DOODLE_REUSE_SERVERS=1`, stops its own children, checkpoints/copies the isolated DB, checks evidence, server log hygiene, and database rows, and verifies all evidence files exist. Invoke with the Launch command above.
- `.cursor/skills/verify-doodle/scripts/check-db.ts` — read-only SQLite evidence checker against `browser-state.json`, including the first-match `clips` row and privacy checks; also runnable directly as `bun .cursor/skills/verify-doodle/scripts/check-db.ts <db> <state.json>`.
- `.cursor/skills/verify-doodle/scripts/doctor.ts` — read-only endpoint check; run directly or import `runDoctor`.
- `e2e/two-contexts.e2e.ts` — the Playwright drive itself. It is also the `bun --bun run test:e2e` target.

Harness note: the `env -u BUN_OPTIONS` prefix is required in this agent harness because its preload makes `bunx` hang. On a normal terminal, `bunx playwright test` and `bun .cursor/skills/verify-doodle/scripts/run-verification.ts` work without it.
