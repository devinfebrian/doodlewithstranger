# Timers and reconnect

Every phase advances from a server deadline: 3s ready, 15s scribble, 45s draw, 10s reveal, then round 2 and completion. Reloading a tab within the 15-second grace restores the same seat, submission state, and drawing without resetting the phase clock. The browser proof now waits through both rounds to complete and then Play again.

## Sub-features

- `timer-phase` advances matched to scribble to draw to reveal through both rounds and complete without any client click.
- `timer-countdown` shows the remaining seconds derived from the server deadline and keeps decreasing.
- `timer-monotonic` anchors the countdown on receipt time, so it does not depend on the browser wall clock matching the server.
- `reconnect-seat` restores the same alias, opponent, role, phase, and submission state after a reload within grace.
- `reconnect-finisher` lets a reloaded Finisher keep drawing mid-draw.
- `reconnect-watcher` keeps a reloaded Scribbler's view live when the Finisher is mid-stroke.
- `timer-grace` abandons a nonterminal match if a player stays offline longer than 15 seconds.
- `timer-late` rejects strokes and submissions after a deadline and advances the phase first.
- `restart-resume` restores active matches whose deadline is still future after a game-server restart, with recovered seats offline for 15 seconds from boot.
- `restart-sweep` abandons active matches whose deadline passed while the server was down with reason `disconnect`, and restores terminal matches lazily on reconnect.

## How to get to it (user POV)

- Pair two contexts and wait on the UI. The ready screen gives way to scribble and then draw on its own; the countdown is visible in each timed phase, and reveal follows the draw deadline.
- Reload either tab during draw. The page reconnects and returns to the same match with the same seat.
- Close or lose a tab for more than 15 seconds to let the server end the match cleanly.
- The only in-app re-entry after a match ends is `Play again` on the complete or abandoned screen.

## Driving it with Playwright

Preconditions:

- Two contexts are paired and have reached `data-phase="round1_draw"`.
- The full drive is `env -u BUN_OPTIONS DOODLE_REUSE_SERVERS=1 bunx playwright test e2e/two-contexts.e2e.ts --reporter=list`; the playwright timeout is 300s because phases use real durations (main match ~143s plus second-match round 1 ~73s plus interactions).

- **Timer advances without input.** Do not click either page from `matched` onward. Both `game` roots reach `round1_scribble` within 8s of pairing and `round1_draw` within 22s of scribble starting. After both submissions, both reach `round1_reveal` within 60s, `round2_scribble` within 15s of reveal, `round2_draw` within 22s of round 2 scribble, `round2_reveal` within 60s, and `complete` within 15s of round 2 reveal.
- **Countdown decreases.** In draw, read `[data-testid="countdown"]`, parse its integer seconds (above 30), wait 1.3s, and read again. The second value is lower.
- **Finisher reload.** During draw, record the Finisher's canvas pixel count, call `page.reload()` on that context, and wait for `game[data-connection="online"]` (8s). The phase is still `round1_draw`; `alias-you` and `alias-opponent` are unchanged; `drawing-canvas` has `data-can-draw="true"` and the canvas pixel count is within 200 of the pre-reload count. Take `test-artifacts/evidence/04-reconnected-draw.png`.
- **Finisher resumes.** Drag a new path on the reloaded Finisher canvas. Both the Finisher's and the Scribbler's pixel counts rise within 3s.
- **Watcher reload mid-stroke.** Finisher presses the pointer down and drags to about 42% of the canvas width along the top area; wait until the Scribbler shows the growing line. Reload the Scribbler context. Wait for online and `round1_draw`, verify the same aliases, `data-can-draw="false"`, and submission form state, and take `test-artifacts/evidence/05-watcher-reconnected.png`. The Finisher keeps the pointer down and moves to about 74% width before releasing. The Scribbler's pixel count rises by more than 200 after reconnect.
- **Reveal and complete in real time.** After submissions and the draw deadline, both contexts show `round1_reveal` (screenshots `07-round1-reveal-a.png`, `07-round1-reveal-b.png`), then `round2_reveal` (`09-round2-reveal-a.png`, `09-round2-reveal-b.png`), then `complete` with both summaries (`10-complete-a.png`, `10-complete-b.png`). Play again then starts the second match and waits through its round 1 draw to a `no_bet` reveal.
- **Grace expiry and late messages.** Run `env -u BUN_OPTIONS bun --bun run test:unit --run server/engine.test.ts`. Expect all tests to pass, including `advances the phase clock while offline then abandons at grace expiry`, `abandons before reconnect at grace expiry, exposes strokes, and allows fresh queueing`, `observes abandoned when reconnecting after grace expiry`, and the late-stroke/submission tests. These are server-level proofs, not browser proofs.
- **Restart recovery.** Run `env -u BUN_OPTIONS bun --bun run test:unit --run server/db.test.ts` and expect all tests to pass, including `resumes a live match across restart, closes open strokes, and completes with a clip`, `sweeps active matches whose deadline expired during downtime`, `sweeps an expired active record when lazily restored without boot recovery`, `abandons a recovered match at reconnect grace expiry and resumes before it`, `lazily restores completed matches and reads their clips after a restart`, and `restores each token to its latest match when players have separate later matches`. See [restart-recovery.md](./restart-recovery.md).

## Gotchas

- Both reloads must finish inside the 15-second grace. The browser proof reloads one context at a time while the other stays connected.
- The watcher reload check depends on the Finisher keeping the mouse button down across the reload. Do not call `mouse.up()` until after the watcher's pixel count increases.
- The test now uses most of its 300s timeout on real phase durations. Do not shorten phases through production overrides; there are none exposed. If you add steps, re-check the timeout margin (~35-45s of headroom is expected).
- Do not judge the countdown by the browser wall clock; the UI counts from the server's `serverNow` and `phaseDeadline` pair using monotonic receipt time. A skewed client `Date.now` is not a failure.
- Reloading after grace expiry produces the abandoned screen, not a resumed draw. The grace path is proven by the engine tests. Recovered seats get a fresh 15-second grace measured from server boot, not from their last offline time.
- `Play again` appears only on complete or abandoned screens. Do not expect it during reveal or draw.
- Closing both contexts during the final second-match reveal makes both players disconnect. Playwright's own shutdown can take a few seconds after the test body ends, so the server may advance the still-active second match from `round1_reveal` to `round2_scribble` before the helper stops it; the DB checker accepts an `active` second match at `round1_reveal`, `round2_scribble`, or `round2_draw`, or an `abandoned` match with reason `disconnect` if the 15-second grace elapses while Playwright exits. Either way the round 1 `no_bet` rows and the preserved first match are verified.
