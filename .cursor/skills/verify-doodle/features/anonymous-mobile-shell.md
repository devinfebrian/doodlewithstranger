# Anonymous mobile shell

Doodle is a mobile-first anonymous game shell. It has no chat, no name or alias fields, no account controls, and no horizontally scrolling layout at phone width. The only identity shown is the server-generated alias. The only text entry anywhere is the one-shot draw-phase label or guess form for the current round role. Server logs do not record tokens, aliases, labels, bets, strokes, or messages.

## Sub-features

- `shell-anonymous` has no chat, name, or account UI; only the draw-phase role-specific label or guess input accepts text.
- `shell-connection` shows Online, Connecting, Reconnecting, or Offline from the live socket status and a reconnecting banner while offline.
- `shell-mobile` fits a 390x844 viewport without horizontal overflow, keeps the canvas square, and keeps the lobby and stage centered.
- `shell-logs` keeps server logs free of tokens, aliases, labels, bets, raw frames, and personal data.
- `shell-play-again` queues both players from the complete screen into a new match with a new match id.

## How to get to it (user POV)

- Open `/` on a phone-width viewport. The lobby shows the Doodle mark, the one-line pitch, the anonymous note, and `Find a player`.
- After pairing, the stage shows both generated aliases, the current round role, the category when applicable, and a connection pill.
- In a draw phase, the Finisher names the drawing (`Your label`) and the Scribbler bets on that label (`Your guess (bet)`); each has one submission.
- Lose the socket to see the Reconnecting pill and banner; the controls disable until the socket is back.

## Driving it with Playwright

Preconditions:

- The game server (with `DOODLE_DB_PATH=.verify/doodle-verify.db`) and built app pass the doctor check, and both contexts are at 390x844.
- The full drive is `env -u BUN_OPTIONS DOODLE_REUSE_SERVERS=1 bunx playwright test e2e/two-contexts.e2e.ts --reporter=list` and runs with a 300s timeout because phases use real durations.

- **No input surface outside draw.** On `/` in both contexts, count `input, textarea, [contenteditable="true"]`. The count is 0. Repeat during `matched`, both scribble phases, both reveal phases, and `complete`: still 0 because chat/name controls do not exist and the draw-only form is unmounted outside draw.
- **Role-specific draw form only.** During `round1_draw`/`round2_draw`, the Finisher page has `label-input` and no `bet-input`/`bet-submit`; the Scribbler page has `bet-input` and no `label-input`/`label-submit`. Both are disabled after submit and the form disappears at reveal.
- **Connected pill.** Wait for `[data-testid="game"][data-connection="online"]` in both contexts. `[data-testid="connection-status"]` reads Online.
- **Mobile fit.** Evaluate `document.documentElement.scrollWidth > window.innerWidth + 1`. It is false in both contexts. Take `test-artifacts/evidence/01-matched-a.png` and `01-matched-b.png` and confirm the layout is centered, readable, and the ready screen has no clipped controls.
- **Generated identity only.** Read `alias-you` and `alias-opponent` after pairing. They are the two-word generated aliases from the server; no field accepted them as input.
- **Server log hygiene.** After the helper run, inspect `.verify/server.log` and confirm it contains only server lifecycle output (the listening line) with no reconnect tokens, aliases, labels (`Velvet Cat`, `Mismatch One`, `Mismatch Two`, `Solo Label`), or guesses (`velvet   cat`, `Mismatch Two`). The helper enforces this automatically.
- **Play again path.** The browser proof reaches `complete` (screenshots `10-complete-a.png`, `10-complete-b.png`), clicks `play-again-button` in both contexts, asserts a new non-empty `data-match-id` different from the first and `data-phase="matched"` (screenshots `11-play-again-a.png`, `11-play-again-b.png`). The SQLite checker confirms the completed match rows remain alongside the new match.

## Gotchas

- `queue-button` is disabled while the connection is not online; wait for `data-connection="online"` before clicking.
- The first server-rendered HTML shows `data-connection="connecting"` because the WebSocket starts on the client. Wait for it to become `online`.
- The reconnect banner is transient and may not be visible in a screenshot if reconnection completes in one animation frame. Assert the final `data-connection="online"` and same phase; do not require catching the banner in E2E.
- The game server runs in its own process. Check `.verify/server.log` for browser runs started by the helper, or your manual server log otherwise.
- The anonymous note is copy, not proof. The proof is the absence of chat/name/account controls outside draw and the server-generated aliases.
- Doodle intentionally has the role-specific draw input, so do not assert "zero inputs everywhere" during a draw phase; assert absence outside draw, on complete, and on the clip page, and form shape inside draw.
