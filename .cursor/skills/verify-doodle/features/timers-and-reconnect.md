# Timers and reconnect

Every phase advances from a server deadline: 3s ready, 15s scribble, 45s draw, 10s reveal, then round 2 and completion. Reloading a tab within the 15-second grace restores the same seat and drawing without resetting the phase clock.

## Sub-features

- `timer-phase` advances matched to scribble to draw without any client click.
- `timer-countdown` shows the remaining seconds derived from the server deadline and keeps decreasing.
- `timer-monotonic` anchors the countdown on receipt time, so it does not depend on the browser wall clock matching the server.
- `reconnect-seat` restores the same alias, opponent, role, and phase after a reload within grace.
- `reconnect-finisher` lets a reloaded Finisher keep drawing mid-draw.
- `reconnect-watcher` keeps a reloaded Scribbler's view live when the Finisher is mid-stroke.
- `timer-grace` abandons a nonterminal match if a player stays offline longer than 15 seconds.
- `timer-late` rejects strokes after a deadline and advances the phase first.

## How to get to it (user POV)

- Pair two contexts and wait on the UI. The ready screen gives way to scribble and then draw on its own; the countdown is visible in each timed phase.
- Reload either tab during draw. The page reconnects and returns to the same match.
- Close or lose a tab for more than 15 seconds to let the server end the match cleanly.
- The only in-app re-entry after a match ends is `Play again` on the complete or abandoned screen.

## Driving it with Playwright

Preconditions:

- Two contexts are paired and have reached `data-phase="round1_draw"`.
- The full drive is `env -u BUN_OPTIONS DOODLE_REUSE_SERVERS=1 bunx playwright test e2e/two-contexts.e2e.ts --reporter=list`; the test timeout is 120s because phases use real durations.

- **Timer advances without input.** Do not click either page from `matched` onward. Both `game` roots reach `round1_scribble` within 8s of pairing and `round1_draw` within 22s of scribble starting.
- **Countdown decreases.** In draw, read `[data-testid="countdown"]`, parse its integer seconds (above 30), wait 1.3s, and read again. The second value is lower.
- **Finisher reload.** During draw, record the Finisher's canvas pixel count, call `page.reload()` on that context, and wait for `game[data-connection="online"]` (8s). The phase is still `round1_draw`; `alias-you` and `alias-opponent` are unchanged; `drawing-canvas` has `data-can-draw="true"` and the canvas pixel count is within 200 of the pre-reload count. Take `test-artifacts/evidence/04-reconnected-draw.png`.
- **Finisher resumes.** Drag a new path on the reloaded Finisher canvas. Both the Finisher's and the Scribbler's pixel counts rise within 3s.
- **Watcher reload mid-stroke.** Finisher presses the pointer down and drags to about 42% of the canvas width along the top area; wait until the Scribbler shows the growing line. Reload the Scribbler context. Wait for online and `round1_draw`, verify the same aliases and `data-can-draw="false"`, and take `test-artifacts/evidence/05-watcher-reconnected.png`. The Finisher keeps the pointer down and moves to about 74% width before releasing. The Scribbler's pixel count rises by more than 200 after reconnect.
- **Grace expiry and late messages.** Run `env -u BUN_OPTIONS bun --bun run test:unit --run server/engine.test.ts`. Expect 16 passed, including `advances the phase clock while offline then abandons at grace expiry`, `abandons before reconnect at grace expiry, exposes strokes, and allows fresh queueing`, `observes abandoned when reconnecting after grace expiry`, and the late-stroke tests. These are server-level proofs, not browser proofs.

## Gotchas

- Both reloads must finish inside the 15-second grace. The browser proof reloads one context at a time while the other stays connected.
- The watcher reload check depends on the Finisher keeping the mouse button down across the reload. Do not call `mouse.up()` until after the watcher's pixel count increases.
- The browser proof ends before the 45-second draw deadline, so it does not wait for reveal, round 2, or completion in real time. The unit tests cover the full phase sequence and deadlines.
- Do not judge the countdown by the browser wall clock; the UI counts from the server's `serverNow` and `phaseDeadline` pair using monotonic receipt time. A skewed client `Date.now` is not a failure.
- Reloading after grace expiry produces the abandoned screen, not a resumed draw. The grace path is proven by the engine tests.
- `Play again` appears only on complete or abandoned screens. Do not expect it during round 1.
