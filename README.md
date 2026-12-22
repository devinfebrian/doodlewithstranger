# Doodle

A two-player anonymous drawing game. One player scribbles for 15 seconds from a category hint. The other turns the marks into a drawing for 45 seconds. Roles swap for round 2.

This repository currently contains **Increment 3**. Two browser contexts queue, get paired under anonymous aliases, receive roles and a category, draw with live strokes under server-authoritative timers, and reconnect after a reload. During each draw phase the Finisher submits one label and the Scribbler submits one guess (bet); both stay private until reveal, where the round resolves as `correct`, `incorrect`, `no_label`, or `no_bet`. Complete shows both round summaries, offers Play again, and creates one immutable shareable clip at `/clips/<clipId>`: an animated two-round replay with roles, aliases, categories, labels, guesses, and outcomes, containing no tokens, player IDs, or match IDs. Matches, participants, strokes, round results, bets, and clips persist to SQLite. A server restart resumes active matches whose current phase deadline is still in the future, sweeps expired active matches to `abandoned`/`disconnect`, and lazily restores persisted terminal matches on reconnect.

**Status:** Increment 3 is implemented and verified on 2026-12-21: static check clean, unit/integration tests passing, and the full browser + isolated SQLite evidence run passing with all required evidence files including the clip replay page.

## Stack

- SvelteKit 3, Svelte 5 runes, TypeScript, Vite, `@sveltejs/adapter-bun`
- Bun 1.5 native `Bun.serve` WebSocket server in a separate process
- `bun:sqlite` persistence behind the `GameRepository` port (`server/repository.ts`, `server/db.ts`)
- Valibot schemas in `src/lib/protocol.ts` as the single wire contract
- Canvas 2D with normalized 0..1 pointer coordinates
- Clip contract in `src/lib/clip.ts`; the SvelteKit `/clips/[clipId]` route reads the shared SQLite database read-only through `readClip`
- Vitest for server engine, SQLite, normalization, and protocol tests; Playwright for two-context browser proof

## Run locally

Install dependencies once:

```sh
bun install
```

Start the game server (terminal 1):

```sh
bun --bun run server
```

It listens on `http://127.0.0.1:8787`, WebSocket at `/ws`, health at `/health`. On first start it creates the SQLite database at `data/doodle.db` (override with `DOODLE_DB_PATH`) with WAL, foreign keys, and a 5000 ms busy timeout. Startup also runs boot recovery: live matches with future deadlines are restored for a 15-second reconnect window, and expired active matches are swept to `abandoned`/`disconnect`.

Start the app (terminal 2):

```sh
bun --bun run dev
```

Open the printed URL in two separate browser contexts or private windows and press **Find a player** in both.

The app and game server must resolve the same `DOODLE_DB_PATH` so the app can serve `/clips/<clipId>` from the game database. Local defaults already match (`data/doodle.db`); set the variable on both processes when overriding it.

Production build and run:

```sh
bun --bun run build
PORT=4173 HOST=127.0.0.1 PUBLIC_GAME_WS_URL=ws://127.0.0.1:8787/ws DOODLE_DB_PATH=data/doodle.db bun ./build
```

## Environment

| Variable | Default | Used by |
| --- | --- | --- |
| `DOODLE_PORT` | `8787` | game server |
| `DOODLE_HOST` | `127.0.0.1` | game server |
| `DOODLE_ALLOWED_ORIGINS` | unset: localhost origins allowed | game server origin check |
| `DOODLE_DB_PATH` | `data/doodle.db` | game server SQLite path; app server `readClip` path (must match) |
| `PUBLIC_GAME_WS_URL` | `ws(s)://<location.hostname>:8787/ws` | browser client |
| `PORT` / `HOST` | `3000` / Bun default | built SvelteKit server |

In this harness, prefix `bunx` calls with `env -u BUN_OPTIONS`; the harness preload makes `bunx` hang. Normal terminals do not need that.

## Checks

```sh
bun --bun run check
bun --bun run test:unit --run
bun --bun run test:e2e
```

`test:e2e` starts both the game server and the production app build on fixed local ports, then runs a real-time two-context test. The full browser + isolated-database evidence run is `bun .cursor/skills/verify-doodle/scripts/run-verification.ts` (about four minutes plus build; the verified Increment 3 run took 3.8 minutes; prefix with `env -u BUN_OPTIONS` in this harness).

## Game rules

- Phases: `matched` (3s ready beat), `round1_scribble` (15s), `round1_draw` (45s), `round1_reveal` (10s), then round 2 with roles swapped, then `complete`.
- Roles are assigned by the server. Round role `A` is the scribbler, `B` is the finisher.
- During scribble, the finisher's canvas is locked and blank and receives no strokes. At draw start the scribble is revealed to both.
- During draw, the finisher draws and the scribbler watches live strokes, locked.
- During draw, the finisher submits one label and the scribbler submits one guess (bet). Both are immutable after submission, must be 1 to 40 characters after trimming, and must normalize to a non-empty answer (punctuation-only text is rejected). Both stay private until reveal.
- Labels and guesses are compared with one shared exact-match normalization: Unicode NFKC, trim, lowercase, collapse internal whitespace to one space, and strip leading/trailing Unicode punctuation. Plurals and internal punctuation remain distinct.
- At the draw deadline the round resolves as `no_label` (takes precedence, even when a bet was placed), `no_bet` (a label was submitted), `correct`, or `incorrect`. Reveal shows the drawing, category, label, guess, and outcome; `complete` shows both round summaries with no numeric score and offers Play again.
- On completion the server atomically stores one immutable clip for the match and exposes `clip: { id }` to both seats. The unlisted `/clips/<clipId>` page publicly replays both rounds over 5.5 seconds (1.5s scribble, 4s finish per round) with an explicit Replay control; it honors `prefers-reduced-motion` by rendering final frames immediately and is marked `noindex`.
- Complete offers `Open clip` and `Share clip`. Share copies the absolute `/clips/<clipId>` URL to the clipboard and falls back to native share, with a visible status message.
- Reconnect uses an opaque token in `sessionStorage`. A player offline longer than 15 seconds abandons the match. Phase clocks never pause.
- On server restart, active matches with a future current-phase deadline resume (open strokes are closed at their last update time; recovered seats get 15 seconds from boot to reconnect). Active matches whose deadline already passed are swept to `abandoned` with reason `disconnect`. Persisted completed/abandoned matches are restored lazily when their player reconnects, so result screens survive a restart.
- Matches, participants (aliases, roles, SHA-256 token hashes), strokes, round results, bets, and clips persist to SQLite. A persistence failure moves the match to `abandoned` with reason `persistence` and shows a `persistence_failed` error; a failed completion leaves no clip row and exposes no clip ID.
- No names, no chat, and no account system in this increment.

Architecture notes and product decisions are in [`docs/decisions.md`](docs/decisions.md); the game state machine through Increment 3 is mapped in [`docs/statechart.md`](docs/statechart.md).
