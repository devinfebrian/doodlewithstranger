# Clips and sharing

Completing a match atomically stores one immutable clip for the match. Both players see the same `Open clip` link and `Share clip` action on the complete screen. Anyone with the unlisted `/clips/<clipId>` URL can watch both rounds replay as animated canvases with aliases, roles, categories, labels, guesses, and outcomes, without any tokens, player IDs, or match IDs.

## Sub-features

- `clip-created` creates exactly one clip row in the same transaction as the match's `complete` transition and exposes `clip: { id }` to both seats.
- `clip-open` shows the same `clip-link` target (`/clips/<clipId>`) on both complete screens while keeping `play-again-button` available.
- `clip-share-copy` copies the absolute clip URL to the clipboard and shows `Link copied` in `clip-share-status`; unavailable/rejected clipboard falls back to native share, ignores user abort, and otherwise shows `Could not copy — use Open clip instead.`
- `clip-replay-page` renders both rounds on an unlisted `/clips/<clipId>` page with `noindex`, two canvases, swapped Scribbler/Finisher aliases, and result cards showing category, raw label/guess, and outcome text.
- `clip-privacy` exposes no tokens, token hashes, player IDs, or match IDs in the payload or in SSR/rendered page HTML, and adds no inputs or contenteditable elements.
- `clip-replay-control` animates both canvases over 5.5 seconds (`CLIP_SCRIBBLE_MS=1500`, `CLIP_DRAW_MS=4000`); `data-clip-complete` becomes `true` at the end and `clip-replay-button` resets and replays the animation.
- `clip-reduced-motion` renders both final frames immediately and sets complete when `prefers-reduced-motion: reduce` matches.
- `clip-404` returns HTTP 404 for an unknown or malformed clip id.
- `clip-db-row` persists `id`, `match_id`, `payload_json`, and `created_at = matches.completed_at`, with a valid v1 payload for both rounds; a failed completion leaves no clip row and abandons as `persistence`.

## How to get to it (user POV)

- Play a match in two isolated contexts through both rounds to `complete`.
- On either complete screen choose `Open clip` to open `/clips/<clipId>`, or choose `Share clip` to copy the absolute replay URL.
- Paste the URL into a fresh browser context (or share it externally), watch the replay, and press `Replay` to watch it again.
- Visit `/clips/not-a-real-clip` for a missing clip page.

## Driving it with Playwright

Preconditions:

- Run `env -u BUN_OPTIONS bun .cursor/skills/verify-doodle/scripts/run-verification.ts` from the repository root. Both the game server and built app must use the same `DOODLE_DB_PATH=.verify/doodle-verify.db`.
- The full drive reaches `complete` for the first match at both contexts. The exact steps below are already in `e2e/two-contexts.e2e.ts` before `Play again`.

- **Complete share controls.** On both pages expect `clip-link` and `share-clip-button` visible, `play-again-button` visible, and zero `input, textarea, [contenteditable="true"]` elements. Read `getAttribute('href')` from both `clip-link` handles: both equal `/clips/<clipId>` with the same id matching `[A-Za-z0-9_-]{1,128}`.
- **Clipboard share.** Grant `clipboard-read` and `clipboard-write` to context A for the app origin, click `share-clip-button`, expect `clip-share-status` text `Link copied`, and expect `navigator.clipboard.readText()` to equal `http://127.0.0.1:4173/clips/<clipId>`.
- **Isolated clip page.** Open the clip URL in a new `browser.newContext()` with no session storage; expect HTTP 200 and `clip-page` visible. Assert zero text inputs/contenteditable elements. Capture the SSR response text and rendered `page.content()`: neither may contain the first match id, either reconnect token, or either player id (the drive captures player ids from the `welcome` WebSocket frames).
- **Results and roles.** `clip-result-1` has `data-outcome="correct"` and text containing `Velvet Cat`, raw guess `velvet   cat` (three spaces in textContent), and the round 1 category. `clip-result-2` has `data-outcome="incorrect"` and text containing `Mismatch One`, `Mismatch Two`, and the round 2 category. `clip-scribbler-1`/`clip-finisher-1` show the observed round 1 aliases; `clip-scribbler-2`/`clip-finisher-2` show the swapped round 2 aliases.
- **Replay and pixels.** Wait up to 8s for `clip-replay[data-clip-complete="true"]`; read each `clip-canvas-1` and `clip-canvas-2` with `getImageData` and require >300 non-background pixels. Capture `test-artifacts/evidence/14-clip-page.png`. Click `clip-replay-button`, expect `data-clip-complete="false"`, then expect `"true"` again within 8s.
- **Missing clip.** Navigate to `/clips/not-a-real-clip` in the clip context and expect HTTP 404.
- **DB evidence.** The helper's `check-db.ts` run asserts the first match has exactly one `clips` row: `id = browserState.match1.clipId`, `match_id = match1.id`, `created_at = match1.completed_at`; `parseClipPayload` validates version 1 and two rounds with correct aliases/roles, results, and expected stroke counts; the payload JSON contains none of the match id, participant player ids, token hashes, or raw tokens.

## Gotchas

- The replay is intentionally 5.5 seconds; wait with `toHaveAttribute` timeout 8s rather than a fixed short sleep.
- `clip-share-status` reads `Link copied` only on the clipboard path. Do not expect that text after a native share or user abort.
- Use `textContent` for raw guess comparisons like `velvet   cat`; `innerText`/visual rendering collapses repeated spaces.
- Never grant session storage or reuse a player page for the clip context: the proof requires a fresh context with no token.
- The full drive runs default motion. To manually check reduced motion, emulate `reducedMotion: 'reduce'` before opening the clip page and expect `data-clip-complete="true"` without waiting for 5.5 seconds.
- `/clips/<clipId>` is publicly readable by anyone with the URL; do not add authentication or token checks to the route, and do not add private identifiers to the clip payload.
