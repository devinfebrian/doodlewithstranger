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

## Open product choices for later increments

These do not block Increment 1 and still need a product decision before their increment lands:

- Clip granularity: one per round or one per match.
- Outcome for a missing label or unplaced bet, and whether to show a score.
- Disconnect handling alternatives (abandon vs continue for the remaining player vs bot) beyond the Increment 1 clean-abandon default.
- Reveal duration and ready-beat duration if the defaults feel wrong in play.
- Free-text labels vs category-scoped vocabulary and moderation stance.
- Category hint breadth after a play probe.
