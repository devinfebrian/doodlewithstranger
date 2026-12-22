# Decisions

## Increment 1 runtime spike

Measured on 2026-12-18 on Windows x64.

- Bun: 1.4.5. `bunx` hangs when the harness `BUN_OPTIONS` preload is present; unset it for CLI calls (`env -u BUN_OPTIONS bunx ...`). `bun --bun run dev`, `bun --bun run build`, and `bun --bun run check` work.
- Updated 2026-12-21: runtime and `@types/bun` upgraded to 1.5.0. `bun --bun run check` and the unit suite pass.
- Scaffold: `sv` 1.11.0 with minimal template, TypeScript, `@sveltejs/adapter-bun`, Playwright, Vitest, Bun install.
- Installed core versions: SvelteKit 3.5.3, Svelte 5.61.1, Vite 8.4.4, TypeScript 6.0.3, adapter-bun 1.0.3, Valibot 1.6.0.
- SvelteKit 3 puts adapter configuration in `vite.config.ts`; no `svelte.config.js` is generated. All project source and config files are TypeScript or Svelte.
- Production app command: `bun --bun run build` then `bun ./build`. `@sveltejs/adapter-bun` reads `PORT` and `HOST`.
- Game server: separate `Bun.serve` process via `bun --bun run server`, default `127.0.0.1:8787`, WebSocket path `/ws`, health check `/health`.
- Protocol boundary: Valibot schemas in `src/lib/protocol.ts` own wire types for both client and server.
- Client WebSocket URL: `PUBLIC_GAME_WS_URL` when set, otherwise `ws(s)://<location.hostname>:8787/ws`.

## Increment 1 scope decisions

- In-memory only. SQLite persistence, labels, bets, and clip rendering belong to later increments.
- Phase machine runs both rounds so role swap is exercised: matched (3s ready beat), scribble (15s), draw (45s), reveal (10s), round 2, complete. Reveal shows the round's final drawing without labels or bets.
- Scribble strokes stay private to the scribbler until draw starts. The finisher's snapshot has no strokes and receives no stroke events during scribble.
- Fixed pen per phase kind: warm gray thicker scribble, dark ink thicker finish. No palette picker.
- Disconnect grace is 15s; expiry abandons the match cleanly. Reconnect is token-based via `sessionStorage`.
- No timing override is exposed in production. Unit tests inject a fake clock and short timings.

## Increment 2 product decisions

Confirmed with the user before implementation:

- Missing label at the draw deadline resolves the round as `no_label`, takes precedence over a missing or placed bet, shows "No label" at reveal, and has no retry.
- A missing bet is allowed and resolves as `no_bet` when a label was submitted, showing "No bet" at reveal.
- Labels and guesses are one submission during draw, immutable afterward, and must be 1 to 40 characters after trimming and normalize to a non-empty answer; punctuation-only submissions are rejected.
- Labels and guesses are compared with one shared exact-match normalization: Unicode NFKC, trim, lowercase, collapse internal whitespace to one space, and strip leading/trailing Unicode punctuation. Plurals and internal punctuation remain distinct. Examples: `" Cat "` matches `"cat"`; `"ice   cream"` matches `"ICE CREAM"`; `"cats"` does not match `"cat"`; `"ice-cream"` does not match `"ice cream"`. No fuzzy matching, stemming, or synonyms.
- No numeric score is shown. Reveal shows per-round outcome, and complete shows both round summaries.
- Categories stay at the existing six: animal, food, vehicle, object, place, nature.

## Increment 2 persistence and protocol

- Protocol version is 2. Snapshots carry only the viewer's own submission state before reveal, a `roundResult` during the current reveal, and `completedRounds` only once a round has been revealed. Raw label/guess text is never included for the opponent before reveal.
- SQLite lives in one data-access module, `server/db.ts`, using `bun:sqlite`. Default path is `data/doodle.db`; `DOODLE_DB_PATH` overrides it for tests and verification. WAL, foreign keys, and a 5000 ms busy timeout are enabled on open.
- Tables: `matches`, `participants`, `strokes`, `round_results`, `bets`. Strokes store normalized points and server timestamps. Labels are stored on pending/resolved `round_results` rows; Scribbler guesses and outcomes live in `bets`. Participants store aliases, current roles, and SHA-256 token hashes, never raw tokens.
- `server/engine.ts` depends on the `GameRepository` port in `server/repository.ts`, not on `bun:sqlite` or SQL. Persistence is transactional at match creation, stroke updates/end/flush, label and bet submission, reveal resolution, role swap/phase transitions, completion, and abandonment. Accepted active-stroke points are persisted before an interrupted stroke is cleared.
- Pure submission validation and outcome resolution live in `server/submissions.ts`; the per-viewer snapshot projection (including scribble privacy) lives in `server/views.ts`. `server/engine.ts` owns the phase state machine and persistence orchestration.
- Persistence failure is surfaced as a `persistence_failed` error and moves the match to terminal `abandoned` with reason `persistence` instead of leaving an active match in memory.
- Increment 2 deliberately had no recovery path after a server restart; the schema kept stable match IDs and statuses ready for it. Increment 3 adds clips, sharing, and boot-sweep/restart recovery.

## Increment 3 product decisions

Confirmed with the user before implementation:

- **Clip granularity:** one immutable clip per match, created atomically when the match transitions to `complete`.
- **Clip format:** a public unlisted replay link at `/clips/<clipId>` that renders both rounds as an animated canvas replay with aliases, Scribbler/Finisher roles, categories, labels, guesses, and outcomes. The payload contains no tokens, player IDs, match IDs, or token hashes.
- **Clip sharing:** complete offers an `Open clip` link and a `Share clip` action. Share copies the absolute clip URL to the clipboard first, falls back to native share, ignores user-aborted share sheets, and otherwise tells the player to use the link.
- **Restart policy:** on boot, active matches whose persisted current-phase deadline is still in the future are restored and their seats get 15 seconds from boot to reconnect. Active matches whose deadline already passed while the server was down are swept to `abandoned` with reason `disconnect`. Persisted completed/abandoned matches are restored lazily when a player reconnects.

## Increment 3 clips, sharing, and recovery

- **Protocol version 3.** `MatchView.clip` is `null` until completion, then `{ id }`. The clip payload itself is never sent over WebSocket; the replay page loads it from the shared database. Clip IDs match `/^[A-Za-z0-9_-]{1,128}$/` and are branded in the Valibot contract.
- **Clip contract:** `src/lib/clip.ts` defines `CLIP_VERSION = 1`, replay timing constants (`CLIP_SCRIBBLE_MS = 1500`, `CLIP_DRAW_MS = 4000`), strict two-round payload schema, and `parseClipPayload`. Each round carries ordered Scribbler/Finisher aliases, phase durations, cloned strokes, and its `RoundResultView`; result/stroke rounds must match their wrapper round and bounded point/stroke limits apply.
- **Clip storage:** `clips(id PRIMARY KEY, match_id UNIQUE REFERENCES matches(id) ON DELETE CASCADE, payload_json, created_at)` stores the immutable payload. `created_at` equals the match's `completed_at`. `SqliteGameRepository.saveMatch(match, roles?, clip?)` inserts the clip in the same transaction as the completion update; no other transition writes a clip. If building or saving the clip fails, the match routes through `failPersistence` (`abandoned`/`persistence`), exposes no clip ID, and leaves no clip row.
- **Clip building:** `server/clips.ts` (`buildMatchClip`) requires both round results, derives round 2's scribbler as the round 1 scribbler's opponent, uses current aliases, clones strokes, and copies results. `GameEngine` tracks `round1ScribblerId` at pairing and `clipId` only after persistence succeeds.
- **Replay route and privacy:** the SvelteKit app and game server run on the same host and share `DOODLE_DB_PATH`. `readClip` opens that SQLite file read-only, validates the ID and payload, and returns `null` for missing files/tables/rows or malformed payloads; `/clips/[clipId]/+page.server.ts` turns `null` into 404. The page renders `ClipReplay.svelte` with two canvases driven by `requestAnimationFrame` over 5.5 seconds, honors `prefers-reduced-motion` with final frames immediately, supports an explicit Replay control, and sets `meta name="robots" content="noindex"`. No inputs, tokens, player IDs, or match IDs appear in the payload or page. Shared stroke rendering (`src/lib/stroke-render.ts`) and outcome text (`src/lib/outcome-text.ts`) keep the game canvas/reveal and replay visually consistent.
- **Sharing UI:** on complete the Stage shows `clip-link`, `share-clip-button`, and a `role="status"` element (`clip-share-status`). Clipboard failure falls through to `navigator.share`; a failed native share shows `Could not copy — use Open clip instead.` while remaining usable through `Open clip`.
- **Restart recovery:** `GameEngine.recover(now)` runs once at server startup before `Bun.serve`; a top-level read failure prevents startup rather than silently orphaning active matches. Each loaded active match is validated (two distinct participants with roles A/B, active status, nonterminal phase, non-null deadline). Invalid states and per-match recovery write failures are best-effort persisted as `abandoned`/`persistence` without throwing out of recovery. Open strokes are closed by persisting `saveStroke` with `endedAt = updatedAt`. Future-deadline matches close open strokes, restore into memory, create both seats offline with `offlineUntil = now + reconnectGraceMs`, map both token hashes, and participate in `nextDeadline()`; after loading, `advance(now, [])` settles boundary conditions. Expired active matches are persisted as `abandoned`/`disconnect` at boot and are not loaded into memory. `server/index.ts` calls `scheduleTimer()` after startup so restored deadlines and reconnect grace fire without a client message.
- **Token identity and lazy restore:** `PlayerState` stores only the SHA-256 token hash; `playersByTokenHash` replaces the raw-token map. Supplied tokens are hashed for lookup and returned unchanged for existing/recovered players. If a supplied token is absent from memory, `connect` looks up the latest persisted match by token hash and restores it; an active record whose deadline already passed is swept to `abandoned`/`disconnect` and restored as abandoned so the player sees the result, not the lobby. Restored seats start offline with the active-match grace deadline or null for terminal matches. Boot recovery loads both seats for an active match, while lazy terminal restore creates and maps only the reconnecting participant so another participant's token still resolves to that player's own latest match; an already-restored match is reused idempotently. Opponent presence is only reported online when that opponent is currently attached to the same match.
- **Shared DB tradeoff:** direct read-only SQLite access by the SvelteKit route was chosen because both processes already run on the same host and it avoids a second network service. If the app and game server are ever split across hosts, this design no longer works; the fallback is a game-server HTTP clip endpoint fetched by the SvelteKit route with a configured game-server URL.
- **Persistence failure:** a failed completion (including clip build/transaction failure) sets `completedAt` back to null, abandons the match with reason `persistence`, emits `persistence_failed`, and leaves no clip row.

## Increment 3 verification

Verified on 2026-12-21:

- `env -u BUN_OPTIONS bun --bun run check` → 0 errors, 0 warnings.
- `env -u BUN_OPTIONS bun --bun run test:unit --run server/engine.test.ts server/db.test.ts src/lib/protocol.test.ts src/lib/clip.test.ts` → passed. Coverage includes protocol v3 clip refs, strict clip payload validation, atomic clip creation/privacy, failed completion leaving no clip, live-match restart resume with open-stroke closure, expired-active boot sweep, lazy expired sweep, reconnect grace expiry, terminal lazy restore with `readClip`, and per-token restoration of each player's latest match.
- `env -u BUN_OPTIONS bun .cursor/skills/verify-doodle/scripts/run-verification.ts` → passed: Playwright proof in 3.8 minutes with all required evidence files including `test-artifacts/evidence/14-clip-page.png`, clipboard share verification, clip replay pixels and Replay control, 404 for unknown clips, page privacy checks, server log hygiene, and first-match clip row/payload validation against `browser-state.json`.

## Open product choices for later increments

These do not block Increment 3 and still need a product decision before their increment lands:

- Disconnect handling alternatives (abandon vs continue for the remaining player vs bot) beyond the clean-abandon default.
- Reveal duration and ready-beat duration if the defaults feel wrong in play.
- Free-text labels vs category-scoped vocabulary and moderation stance.
- Category hint breadth after a play probe.
