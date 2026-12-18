# Anonymous mobile shell

Doodle is a mobile-first anonymous game shell. It has no chat, no name or alias fields, no account controls, and no horizontally scrolling layout at phone width. The only identity shown is the server-generated alias, and server logs do not record tokens, aliases, strokes, or messages.

## Sub-features

- `shell-anonymous` has no text entry, chat, name, or account UI.
- `shell-connection` shows Online, Connecting, Reconnecting, or Offline from the live socket status and a reconnecting banner while offline.
- `shell-mobile` fits a 390x844 viewport without horizontal overflow, keeps the canvas square, and keeps the lobby and stage centered.
- `shell-logs` keeps server logs free of tokens, aliases, raw frames, and personal data.
- `shell-play-again` returns a terminal match to the queue from the complete or abandoned screen.

## How to get to it (user POV)

- Open `/` on a phone-width viewport. The lobby shows the Doodle mark, the one-line pitch, the anonymous note, and `Find a player`.
- After pairing, the stage shows both generated aliases, the current round role, the category when applicable, and a connection pill.
- Lose the socket to see the Reconnecting pill and banner; the controls disable until the socket is back.

## Driving it with Playwright

Preconditions:

- The game server and built app pass the doctor check, and both contexts are at 390x844.
- The full drive is `env -u BUN_OPTIONS DOODLE_REUSE_SERVERS=1 bunx playwright test e2e/two-contexts.e2e.ts --reporter=list`.

- **No input surface.** On `/` in both contexts, count `input, textarea, [contenteditable="true"]`. The count is 0. Repeat the check after pairing if desired; there are still no chat or name controls in the stage.
- **Connected pill.** Wait for `[data-testid="game"][data-connection="online"]` in both contexts. `[data-testid="connection-status"]` reads Online.
- **Mobile fit.** Evaluate `document.documentElement.scrollWidth > window.innerWidth + 1`. It is false in both contexts. Take `test-artifacts/evidence/01-matched-a.png` and `01-matched-b.png` and confirm the layout is centered, readable, and the ready screen has no clipped controls.
- **Generated identity only.** Read `alias-you` and `alias-opponent` after pairing. They are the two-word generated aliases from the server; no field accepted them as input.
- **Server log hygiene.** After the helper run, inspect `.verify/server.log`. It contains the single listening line for the game server; it does not contain reconnect tokens, aliases, stroke payloads, or player names.
- **Play again path.** Covered at the server boundary by `env -u BUN_OPTIONS bun --bun run test:unit --run server/engine.test.ts` (the terminal test queues both players again and gets a fresh match id). The browser proof stops during draw and does not reach a complete or abandoned screen.

## Gotchas

- `queue-button` is disabled while the connection is not online; wait for `data-connection="online"` before clicking.
- The first server-rendered HTML shows `data-connection="connecting"` because the WebSocket starts on the client. Wait for it to become `online`.
- The reconnect banner is transient and may not be visible in a screenshot if reconnection completes in one animation frame. Assert the final `data-connection="online"` and same phase; do not require catching the banner in E2E.
- The game server runs in its own process. Check `.verify/server.log` for browser runs started by the helper, or your manual server log otherwise.
- The anonymous note is copy, not proof. The proof is the absence of input/chat/name controls and the server-generated aliases.
