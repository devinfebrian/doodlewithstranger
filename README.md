# Doodle

A two-player anonymous drawing and guessing game. One player is the Drawer and sees a hidden category and prompt; the other is the Guesser and types guesses while the drawing streams in live. After the round, both chat over the finished canvas and guesses, then swap roles for round two. Complete offers a rematch or a fresh queue.

## Stack

- SvelteKit 3, Svelte 5 runes, TypeScript, Vite, `@sveltejs/adapter-bun`
- Bun 1.5 native `Bun.serve` WebSocket server in a separate process
- `bun:sqlite` persistence behind the `MatchStore` port (`server/repository.ts`, `server/db.ts`)
- Valibot schemas in `src/lib/protocol.ts` as the single wire contract
- Canvas 2D with normalized 0..1 pointer coordinates
- Hardcoded prompt bank in `server/prompts.ts` (6 categories, 20 prompts each)
- Vitest for engine, SQLite, normalization, and protocol tests; Playwright for two-context browser tests

## Run locally

Install dependencies once:

```sh
bun install
```

Start the game server (terminal 1):

```sh
bun --bun run server
```

It listens on `http://127.0.0.1:8788`, WebSocket at `/ws`, health at `/health`. On first start it creates the SQLite database at `data/doodle.db` (override with `DOODLE_DB_PATH`). If an old schema is detected, the game tables are dropped, recreated, and the reset is logged.

Start the app (terminal 2):

```sh
bun --bun run dev
```

Open the printed URL in two separate browser contexts or private windows and press **Find a player** in both, or press **Play with a friend** and open the generated invite link in the other context.

Production build and run:

```sh
bun --bun run build
PORT=4173 HOST=127.0.0.1 PUBLIC_GAME_WS_URL=ws://127.0.0.1:8788/ws DOODLE_DB_PATH=data/doodle.db bun ./build
```

## Environment

| Variable | Default | Used by |
| --- | --- | --- |
| `DOODLE_PORT` | `8788` | game server |
| `DOODLE_HOST` | `127.0.0.1` | game server |
| `DOODLE_ALLOWED_ORIGINS` | unset: localhost origins allowed | game server origin check |
| `DOODLE_DB_PATH` | `data/doodle.db` | game server SQLite path |
| `PUBLIC_GAME_WS_URL` | `ws(s)://<location.hostname>:8788/ws` | browser client |
| `PORT` / `HOST` | `3000` / Bun default | built SvelteKit server |

## Checks

```sh
bun --bun run check
bun --bun run test:unit --run
bun --bun run test:e2e
```

`test:e2e` starts both the game server and the production app build on local ports, then runs two-context browser tests for the full two-round flow, reveal tabs/chat, rematch, and private invite links.

## Game rules

- Phases: `matched` (3s ready beat), `round1_draw` (60s), `round1_reveal` (untimed), `round2_draw` (60s), `complete` (untimed), `abandoned`.
- Roles swap between rounds. Role `A` is the current Drawer; role `B` is the current Guesser.
- The Drawer sees the category and prompt during ready and draw. The Guesser sees the category and live drawing, and never sees the prompt before reveal.
- Prompts come from the hardcoded bank using the engine RNG. Rounds use distinct categories and prompts; a rematch never repeats prompts from the previous match.
- Guesses are exact matches through the shared `normalizeAnswer` helper. Wrong guesses stream to both players; during draw each snapshot carries the latest 8 guesses. Input is at most 32 characters, at most one guess every 500ms, and has no per-round count cap. A correct guess ends the round immediately; the deadline ends it as not guessed.
- Guesses are memory-only. They are cleared for the next round and lost on server restart. Only the round prompt, result, time used, and attempt count are persisted.
- Reveal and complete use one page with Canvas, Guesses, and Chat tabs. The result banner stays visible across tabs. The Guesses tab shows the full ordered round history; Chat shows unread counts while on another tab.
- Chat is available only during reveal and complete, at most 200 characters and one message per second. It is ephemeral: never persisted, logged, or clipped, and cleared when the next round or a new match starts.
- In round 1 reveal both players press Next round; each sees when the other is ready. If the opponent disconnects, `Opponent reconnecting…` is shown, the button becomes **Find a new player**, and the match abandons after the 15s grace, or immediately if the remaining player requeues.
- Complete always shows **Rematch** and **Find a new player**. Rematch requires both players and starts a fresh match for the same pair with fresh roles, categories, prompts, and cleared canvas, guesses, and chat. **Find a new player** leaves immediately and queues; the opponent's Rematch is disabled.
- **Find a player** uses the public queue. **Play with a friend** creates a single-use private room link that lives while the inviter stays online; the inviter can copy, share, or cancel it. Used or closed links show **Room unavailable** with a route back to the lobby.
- Reconnect uses an opaque token in `sessionStorage`. Active draw matches restore on reconnect. A server restart during an active reveal abandons the match. Completed matches restore lazily with ephemeral guesses and chat cleared.
- Matches, participants (aliases, roles, SHA-256 token hashes), strokes, and round results persist to SQLite. A persistence failure moves the match to `abandoned` with reason `persistence`.
- No accounts and no names beyond generated aliases.
