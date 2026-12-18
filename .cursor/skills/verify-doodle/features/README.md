# Doodle verification map

This directory is the maintained source for verifying the user-facing behavior of Doodle Increment 1. Read this index before driving the app, then use the matching feature file as the recipe.

## Baseline preconditions

- Launch Doodle with `env -u BUN_OPTIONS bun .cursor/skills/verify-doodle/scripts/run-verification.ts`, or launch the game server on `127.0.0.1:8787` and the built app on `127.0.0.1:4173` manually as shown in `../SKILL.md`.
- Run `env -u BUN_OPTIONS bun .cursor/skills/verify-doodle/scripts/doctor.ts` and require `ok: true` for both endpoints.
- Start from fresh server processes so the matchmaking queue is empty. Increment 1 has no database or seed data.
- Install the matching Playwright Chromium once with `env -u BUN_OPTIONS bunx playwright install chromium`.
- Never drive an instance that was not started by this verification run.

## Driving conventions

- Use Playwright with two separate `browser.newContext()` contexts at a 390x844 viewport. Two tabs in one context are not the proof contract.
- Start every recipe from the idle lobby with both contexts connected.
- Prefer the stable `data-testid` handles and ARIA roles over CSS classes or pixel coordinates. Canvas strokes are the exception: drag normalized points inside the canvas bounding box.
- Use the real 3s ready, 15s scribble, 45s draw, and 10s reveal timings. There is no test-only clock or test endpoint.
- Treat every command as literal. Run from the repository root.

## Proof and skip reporting

- Capture the action and resulting state, not only the final screen. The full drive writes screenshots to `test-artifacts/evidence/`.
- Canvas proof uses `getImageData` non-background pixel counts before and after strokes, not screenshots alone.
- UI proof alone does not cover grace expiry, late-message rejection, or terminal requeue. Run the server engine tests named in each feature.
- Report an unreachable path with the attempted command and the unmet precondition. Do not report a server-only proof as browser proof or the reverse.
- Do not delete `test-artifacts/evidence/` during cleanup. A later Playwright run clears `test-artifacts/`; copy evidence elsewhere first if it must outlive the next run.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior. It then uses exactly four H2 sections in this order.

1. `Sub-features` lists short IDs with one line for each behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with Playwright` starts with `Preconditions:` and uses labeled bullets that pair each user action with an exact command/selector and observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

Keep implementation details out of the map. Name only user paths, stable handles, required state, commands, and observable proof.

## Features

- [Anonymous matchmaking](./matchmaking.md) covers queueing, cancelling, random pairing, aliases, roles, category, and the ready beat.
- [Live canvas and locks](./live-canvas.md) covers scribble privacy, live draw relay, and locked non-drawer behavior.
- [Timers and reconnect](./timers-and-reconnect.md) covers server-driven phase transitions, countdown, reload recovery for both seats, grace expiry, and late events.
- [Anonymous mobile shell](./anonymous-mobile-shell.md) covers no chat/name inputs, mobile fit, connection status, and log hygiene.
