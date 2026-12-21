# Doodle verification map

This directory is the maintained source for verifying the user-facing behavior of Doodle Increment 3. Read this index before driving the app, then use the matching feature file as the recipe.

## Baseline preconditions

- Launch Doodle with `env -u BUN_OPTIONS bun .cursor/skills/verify-doodle/scripts/run-verification.ts`, or launch the game server on `127.0.0.1:8787` with `DOODLE_DB_PATH=.verify/doodle-verify.db` after removing stale `.verify/doodle-verify.db*` files and the built app on `127.0.0.1:4173` manually as shown in `../SKILL.md`. Never point verification at the local `data/doodle.db`.
- Run `env -u BUN_OPTIONS bun .cursor/skills/verify-doodle/scripts/doctor.ts` and require `ok: true` for both endpoints.
- Start from fresh server processes so the matchmaking queue is empty and the isolated verification database is fresh. Increment 3 persists matches, strokes, submissions, results, and clips to SQLite via `DOODLE_DB_PATH`, and both the game server and the built app must point at the same isolated database; there is still no seed data.
- Install the matching Playwright Chromium once with `env -u BUN_OPTIONS bunx playwright install chromium`.
- Never drive an instance that was not started by this verification run.

## Driving conventions

- Use Playwright with two separate `browser.newContext()` contexts at a 390x844 viewport. Two tabs in one context are not the proof contract.
- Start every recipe from the idle lobby with both contexts connected.
- Prefer the stable `data-testid` handles and ARIA roles over CSS classes or pixel coordinates. Canvas strokes are the exception: drag normalized points inside the canvas bounding box.
- Use the real 3s ready, 15s scribble, 45s draw, and 10s reveal timings. There is no test-only clock or test endpoint. A full match is about 143 seconds; the Play again round 1 no_bet reveal adds about 73 seconds; clip replay adds 5.5 seconds per pass (the full verified drive took 3.8 minutes).
- Draw-phase forms are role-specific: the round Finisher gets `label-input`/`label-submit`/`label-submitted`; the round Scribbler gets `bet-input`/`bet-submit`/`bet-submitted`. There are no text inputs or textareas in `idle`, `matched`, scribble phases, reveal phases, `complete`, or on `/clips/<clipId>`.
- For clip sharing, grant `clipboard-read`/`clipboard-write` to one context, open `/clips/<clipId>` in a fresh isolated context with no session token, and inspect canvas pixels with `getImageData`.
- Treat every command as literal. Run from the repository root.

## Proof and skip reporting

- Capture the action and resulting state, not only the final screen. The full drive writes screenshots to `test-artifacts/evidence/`.
- Canvas proof uses `getImageData` non-background pixel counts before and after strokes, not screenshots alone.
- Submission privacy proof inspects both rendered DOM text and input values on the opponent's page before reveal; raw label/guess text must not appear there.
- Persistence proof compares the checkpointed evidence database (`test-artifacts/evidence/doodle-verification.db`) against the browser-observed state in `test-artifacts/evidence/browser-state.json` using `.cursor/skills/verify-doodle/scripts/check-db.ts`, including the first match's clip row and payload privacy. Server logs in `.verify/server.log` must contain no tokens, aliases, labels, or guesses.
- Clip proof verifies the complete-screen share link is identical on both pages, Share copies the absolute URL and reports `Link copied`, the isolated clip page renders both rounds with no inputs or private identifiers, both canvases have >300 non-background pixels after replay, Replay resets and completes, and an unknown clip id returns 404.
- UI proof alone does not cover grace expiry, late-message rejection, terminal requeue, restart recovery/sweeps, terminal lazy restore, or all repository failure paths. Run the server tests named in each feature.
- Report an unreachable path with the attempted command and the unmet precondition. Do not report a server-only proof as browser proof or the reverse.
- Do not delete `test-artifacts/evidence/` during cleanup. A later Playwright run clears `test-artifacts/`; copy evidence elsewhere first if it must outlive the next run. Do not hold evidence files open in a viewer or archive reader on Windows while Playwright runs.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior. It then uses exactly four H2 sections in this order.

1. `Sub-features` lists short IDs with one line for each behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with Playwright` starts with `Preconditions:` and uses labeled bullets that pair each user action with an exact command/selector and observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

Keep implementation details out of the map. Name only user paths, stable handles, required state, commands, and observable proof.

## Features

- [Anonymous matchmaking](./matchmaking.md) covers queueing, cancelling, random pairing, aliases, roles, category, the ready beat, and Play again creating a new match.
- [Live canvas and locks](./live-canvas.md) covers scribble privacy, live draw relay, locked non-drawer behavior, and round 2 with swapped roles.
- [Timers and reconnect](./timers-and-reconnect.md) covers server-driven phase transitions, countdown, reload recovery for both seats, grace expiry, and late events through complete.
- [Labels, bets, reveal, and summaries](./labels-and-bets.md) covers role-specific label/bet forms, immutable one-shot submissions, normalization match/mismatch, pre-reveal privacy, reveal cards, no-label/no-bet outcomes, complete summaries without a numeric score, and Play again.
- [Clips and sharing](./clips-and-sharing.md) covers atomic clip creation, Open clip/Share clip controls, clipboard URL, the isolated animated replay page, privacy, Replay, reduced motion, and missing-clip 404.
- [Restart recovery](./restart-recovery.md) covers boot resume for live matches, expired-active sweeps, recovered-seat reconnect grace, open-stroke closure, lazy terminal restore, and failed completion leaving no clip.
- [SQLite persistence proof](./sqlite-persistence.md) covers the isolated verification database, evidence JSON and DB copy, persisted rows for matches/participants/strokes/results/bets/clips, preservation across Play again, WAL/foreign-key checks, and server log hygiene.
- [Anonymous mobile shell](./anonymous-mobile-shell.md) covers anonymous identity, no chat/name/account inputs, mobile fit, connection status, and log hygiene.
