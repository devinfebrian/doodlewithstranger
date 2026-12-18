# Anonymous matchmaking

Two anonymous players can join a queue from separate browser contexts, cancel before pairing, get paired with generated aliases and opposite round roles, see the same category, pass through a short ready beat, and after finishing a match use Play again to start a fresh match while the previous match stays in persisted history.

## Sub-features

- `match-queue` enters the queue from the idle lobby and shows a searching state.
- `match-cancel` leaves the queue before a partner arrives.
- `match-pair` pairs the two waiting players and starts a shared match with a server match id.
- `match-aliases-roles` assigns two distinct generated aliases, opposite Scribbler/Finisher roles, and one shared category.
- `match-ready` holds both players on a 3-second ready screen with a countdown before scribble starts.
- `match-play-again` starts a new match with a new match id from the complete screen without removing the completed match.

## How to get to it (user POV)

- Open `/` in two separate browser contexts and choose `Find a player`.
- While waiting alone, choose `Cancel search` to leave the queue.
- When the second player chooses `Find a player`, both contexts enter the `Ready` screen and then `Round 1 · Scribble`.
- After round 2 reveal and the complete screen, choose `Play again` to queue again for a new match.

## Driving it with Playwright

Preconditions:

- Both endpoints pass the doctor check, the isolated verification DB is fresh, and the game server has an empty queue.
- Two isolated contexts at 390x844, each on `/`, each with `[data-testid="game"][data-connection="online"]`.
- The driven command is `env -u BUN_OPTIONS DOODLE_REUSE_SERVERS=1 bunx playwright test e2e/two-contexts.e2e.ts --reporter=list`; the opening and closing sections of that test cover this recipe.

- **Queue alone.** Choose `Find a player` in context A. Click `[data-testid="queue-button"]`. `[data-testid="cancel-queue-button"]` appears in A, A's `game` still has `data-phase="idle"`, and context B still shows `[data-testid="queue-button"]`.
- **Cancel before pairing.** Choose `Cancel search`. Click `[data-testid="cancel-queue-button"]`. `[data-testid="queue-button"]` returns in A and no match starts in either context.
- **Pair two players.** Queue A again, then click `[data-testid="queue-button"]` in B. Both `game` roots reach `data-phase="matched"` within a second and share the same non-empty `data-match-id`.
- **Read aliases.** Read `[data-testid="alias-you"]` in both contexts. Both are non-empty, different from each other, and each context's `[data-testid="alias-opponent"]` equals the other context's alias.
- **Read roles.** Read `[data-testid="role-badge"]` in both contexts. One contains `Scribbler`, the other `Finisher`, and both contexts show opposite roles.
- **Read category.** Read `[data-testid="category"]` in both contexts during `matched`. Both show the same non-empty category word.
- **Ready beat.** Observe both `game` roots leave `matched` and enter `data-phase="round1_scribble"` about 3 seconds later without any clicks. Neither context shows `[data-testid="drawing-canvas"]` during `matched`.
- **Proof.** Capture both contexts on the ready screen to `test-artifacts/evidence/01-matched-a.png` and `01-matched-b.png`. The screenshots show the generated aliases, opposite role badges, shared category, and the 3s countdown.
- **Play again.** After the full match reaches `complete`, click `play-again-button` in both contexts. Both contexts reach `data-phase="matched"` with the same new non-empty `data-match-id` that differs from the first match id. Capture `test-artifacts/evidence/11-play-again-a.png` and `11-play-again-b.png`. The database checker verifies the first completed match row and its related rows still exist next to the new match row.

## Gotchas

- The queue is in memory. Restart the game server if a previous run left a player waiting; the helper refuses to reuse an existing server.
- `data-phase` stays `"idle"` while queued because no match exists yet. Detect the queue with `cancel-queue-button`, not with `data-phase`.
- The category chip is deliberately hidden from the Finisher during the scribble phase. Read it during `matched`, draw, reveal, or as the Scribbler.
- Do not use the same browser context for both players. `sessionStorage` reconnect tokens are per tab, but the proof contract requires two isolated contexts.
- Aliases are generated, never typed. There is no alias input to fill.
- A new match gets new aliases even for the same two connections; do not assume aliases persist across Play again. Reconnect tokens persist per context, and the database stores their SHA-256 hashes per match.
- Play again only appears on complete or abandoned screens, and `complete` lasts until a player clicks Play again (no deadline).
