# Doodle

A two-player anonymous drawing game. One player scribbles for 15 seconds from a category hint. The other turns the marks into a drawing for 45 seconds. Roles swap for round 2.

This repository currently contains **Increment 2**. Two browser contexts queue, get paired under anonymous aliases, receive roles and a category, draw with live strokes under server-authoritative timers, and reconnect after a reload. During each draw phase the Finisher submits one label and the Scribbler submits one guess (bet); both stay private until reveal, where the round resolves as `correct`, `incorrect`, `no_label`, or `no_bet`. Complete shows both round summaries and offers Play again. Matches, participants, strokes, round results, and bets persist to SQLite; clips and sharing arrive in later increments.

## Stack

- SvelteKit 3, Svelte 5 runes, TypeScript, Vite, `@sveltejs/adapter-bun`
- Bun 1.4 native `Bun.serve` WebSocket server in a separate process
- `bun:sqlite` persistence behind the `GameRepository` port (`server/repository.ts`, `server/db.ts`)
- Valibot schemas in `src/lib/protocol.ts` as the single wire contract
- Canvas 2D with normalized 0..1 pointer coordinates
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

It listens on `http://127.0.0.1:8787`, WebSocket at `/ws`, health at `/health`. On first start it creates the SQLite database at `data/doodle.db` (override with `DOODLE_DB_PATH`) with WAL, foreign keys, and a 5000 ms busy timeout.

Start the app (terminal 2):

```sh
bun --bun run dev
```

Open the printed URL in two separate browser contexts or private windows and press **Find a player** in both.

Production build and run:

```sh
bun --bun run build
PORT=4173 HOST=127.0.0.1 PUBLIC_GAME_WS_URL=ws://127.0.0.1:8787/ws bun ./build
```

## Environment

| Variable | Default | Used by |
| --- | --- | --- |
| `DOODLE_PORT` | `8787` | game server |
| `DOODLE_HOST` | `127.0.0.1` | game server |
| `DOODLE_ALLOWED_ORIGINS` | unset: localhost origins allowed | game server origin check |
| `DOODLE_DB_PATH` | `data/doodle.db` | game server SQLite database path |
| `PUBLIC_GAME_WS_URL` | `ws(s)://<location.hostname>:8787/ws` | browser client |
| `PORT` / `HOST` | `3000` / Bun default | built SvelteKit server |

In this harness, prefix `bunx` calls with `env -u BUN_OPTIONS`; the harness preload makes `bunx` hang. Normal terminals do not need that.

## Checks

```sh
bun --bun run check
bun --bun run test:unit --run
bun --bun run test:e2e
```

`test:e2e` starts both the game server and the production app build on fixed local ports, then runs a real-time two-context test. The full browser + isolated-database evidence run is `bun .cursor/skills/verify-doodle/scripts/run-verification.ts` (about five minutes plus build; prefix with `env -u BUN_OPTIONS` in this harness).

## Game rules

- Phases: `matched` (3s ready beat), `round1_scribble` (15s), `round1_draw` (45s), `round1_reveal` (10s), then round 2 with roles swapped, then `complete`.
- Roles are assigned by the server. Round role `A` is the scribbler, `B` is the finisher.
- During scribble, the finisher's canvas is locked and blank and receives no strokes. At draw start the scribble is revealed to both.
- During draw, the finisher draws and the scribbler watches live strokes, locked.
- During draw, the finisher submits one label and the scribbler submits one guess (bet). Both are immutable after submission, must be 1 to 40 characters after trimming, and must normalize to a non-empty answer (punctuation-only text is rejected). Both stay private until reveal.
- Labels and guesses are compared with one shared exact-match normalization: Unicode NFKC, trim, lowercase, collapse internal whitespace to one space, and strip leading/trailing Unicode punctuation. Plurals and internal punctuation remain distinct.
- At the draw deadline the round resolves as `no_label` (takes precedence, even when a bet was placed), `no_bet` (a label was submitted), `correct`, or `incorrect`. Reveal shows the drawing, category, label, guess, and outcome; `complete` shows both round summaries with no numeric score and offers Play again.
- Reconnect uses an opaque token in `sessionStorage`. A player offline longer than 15 seconds abandons the match. Phase clocks never pause.
- Matches, participants (aliases, roles, SHA-256 token hashes), strokes, round results, and bets persist to SQLite. A persistence failure moves the match to `abandoned` with reason `persistence` and shows a `persistence_failed` error. There is no restart recovery in Increment 2.
- No names, no chat, no clip rendering or sharing in this increment.

Architecture notes and open product decisions are in [`docs/decisions.md`](docs/decisions.md).
