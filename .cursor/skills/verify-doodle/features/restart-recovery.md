# Restart recovery

When the game server restarts, active matches whose current phase deadline is still in the future are restored and their seats get 15 seconds from boot to reconnect. Active matches whose deadline already passed are swept to `abandoned` with reason `disconnect`. Persisted completed/abandoned matches are restored lazily when their player reconnects, so result screens and clip links survive a restart.

## Sub-features

- `restart-resume` reloads active matches with `phaseDeadline > now`, preserving match id, phase, deadline, aliases, current roles, submissions, strokes, and results.
- `restart-open-strokes` closes any stroke with `ended_at IS NULL` by persisting `ended_at = updated_at` before restore or abandonment.
- `restart-sweep-expired` persists active matches whose `phaseDeadline <= now` as `abandoned`/`disconnect` at boot without loading them into memory.
- `restart-grace` gives restored seats `offlineUntil = bootNow + 15s`; a recovered match abandons as `disconnect` if a seat does not reconnect before that deadline, and resumes when reconnecting before it.
- `restart-lazy-terminal` looks up persisted matches by SHA-256 token hash when a reconnect token is unknown in memory, restoring completed/abandoned snapshots and their `clip` ref; only the supplied participant's token is mapped, so participants with separate later matches still resolve to their own latest match.
- `restart-lazy-expired` sweeps an active record whose deadline passed when it is found by lazy reconnect lookup, restoring it as an abandoned snapshot instead of a live match.
- `restart-failure` abandons invalid active states or matches with per-match recovery write failures as `persistence`; a top-level active-match read failure prevents the server from starting.
- `restart-log-hygiene` emits no tokens, aliases, labels, guesses, or match ids during recovery.

## How to get to it (user POV)

- Keep two tabs open with a match in a timed phase, stop the game server before the phase deadline, and start it again on the same `DOODLE_DB_PATH`. Both tabs reconnect to the same match within 15 seconds of boot.
- Stop the server long enough that the current phase deadline passes. On restart the match is ended with reason `disconnect`; reconnecting shows the ended screen.
- Finish a match, restart the server, and reload/reopen a player tab with the same session token; the completed summary and clip link are restored from SQLite.

## Driving it with Playwright

Preconditions:

- Restart recovery is a server/SQLite proof; the full two-context browser drive does not restart the game server. Use a temporary SQLite database and injected timings, as the server tests do.
- Run from the repository root: `env -u BUN_OPTIONS bun --bun run test:unit --run server/db.test.ts` and expect all tests to pass.

- **Live resume and open-stroke closure.** In `resumes a live match across restart, closes open strokes, and completes with a clip`, play to `round1_draw`, add scribble/finish strokes, label, and bet, close and reopen the repository, construct a fresh engine, call `recover(T0 + 450)` before the `T0 + 600` draw deadline, and reconnect both tokens. Assert the same match id/phase/deadline/aliases/roles/submissions/strokes, `ended_at = updated_at` for the open finish stroke, and continuing to complete creates a clip with swapped round aliases.
- **Expired boot sweep.** In `sweeps active matches whose deadline expired during downtime`, persist an active match with deadline `T0 + 3000`, reopen, and call `recover(T0 + 4000)`. Assert the DB row is `abandoned`/`abandoned` with `phase_deadline = null`, `abandoned_at = T0 + 4000`, `abandoned_reason = 'disconnect'`, no clip row, and reconnecting the token lazily returns the abandoned snapshot.
- **Lazy expired sweep.** In `sweeps an expired active record when lazily restored without boot recovery`, do not call `recover`; connect with the token after the deadline and assert the active row is swept to `abandoned`/`disconnect`, restored as an abandoned snapshot.
- **Reconnect grace.** In `abandons a recovered match at reconnect grace expiry and resumes before it`, recover at `T0 + 1000` with a `T0 + 3000` deadline, reconnect one seat at `T0 + 1100` and see the live match, then tick to `T0 + 1500` and assert both snapshots become `abandoned`/`disconnect`; reconnecting the second seat afterward shows abandoned.
- **Terminal lazy restore and clip read.** In `lazily restores completed matches and reads their clips after a restart`, complete a match, reopen the repository, construct a fresh engine without `recover`, and connect with a player token. Assert the snapshot is `complete` with the same clip id and two round summaries; `readClip` returns the payload, while missing/malformed ids return null.
- **Per-token latest match.** In `restores each token to its latest match when players have separate later matches`, complete match 1 for A+B, then complete match 2 for B+C, reopen, and reconnect A, B, C without `recover`. Assert A restores match 1 while B and C both restore match 2 with its own clip, proving A's lazy restore does not shadow B's token.
- **Failed completion leaves no clip.** In `abandons without a clip when clip persistence fails at completion`, fail `saveMatch` on the complete transition and assert `abandoned`/`persistence`, `completed_at = null`, no `clips` rows, and `clip: null` in both snapshots.
- **No private recovery logging.** The full verification helper scans `.verify/server.log` for observed tokens, aliases, labels, and guesses; recovery must not add any of them (or match ids) to logs.

## Gotchas

- Recovery grace is 15 seconds from boot, not from the last player activity; a seat that reconnects before its `offlineUntil` resumes, but another seat still offline at the same tick can abandon the match.
- Expired boot-swept matches are intentionally not loaded into memory; the abandoned snapshot is restored lazily when a token reconnects.
- Close open strokes with `endedAt = updatedAt` (the last persisted update), not the boot time. Do not leave `ended_at` NULL for recovered or swept matches.
- A top-level `loadActiveMatchStates()` failure must fail server startup rather than starting with orphaned active matches; per-match write failures are best-effort `abandoned`/`persistence` and never throw out of `recover`.
- `recover` runs before `Bun.serve`, and the server schedules the next timer after startup so recovered phase deadlines and reconnect grace fire without any client message.
