# Decisions

## Increment 1 runtime spike

Measured on 2026-12-18 on Windows x64.

- Bun: 1.4.5. `bunx` hangs when the harness `BUN_OPTIONS` preload is present; unset it for CLI calls (`env -u BUN_OPTIONS bunx ...`). `bun --bun run dev`, `bun --bun run build`, and `bun --bun run check` work.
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
- Increment 3 adds `clips`, sharing, and boot-sweep/restart recovery. Increment 2 deliberately has no recovery path after a server restart; the schema keeps stable match IDs and statuses ready for it.

## Open product choices for later increments

These do not block Increment 2 and still need a product decision before their increment lands:

- Clip granularity: one per round or one per match.
- Disconnect handling alternatives (abandon vs continue for the remaining player vs bot) beyond the clean-abandon default.
- Reveal duration and ready-beat duration if the defaults feel wrong in play.
- Free-text labels vs category-scoped vocabulary and moderation stance.
- Category hint breadth after a play probe.
