# SQLite persistence proof

Every real match is persisted to SQLite through `DOODLE_DB_PATH` (default `data/doodle.db`). Verification runs its own isolated database under `.verify/doodle-verify.db`, compares a checkpointed copy against the browser-observed match state, and confirms rows for matches, participants, strokes, round results, bets, and the first match's clip survive Play again into a second match.

## Sub-features

- `db-isolated` runs the verification game server against `.verify/doodle-verify.db`, removing stale `.verify/doodle-verify.db*` files first and leaving `data/doodle.db` untouched.
- `db-evidence` writes browser-observed state to `test-artifacts/evidence/browser-state.json` and copies the checkpointed database to `test-artifacts/evidence/doodle-verification.db`.
- `db-match` persists completed match rows with status, phase, round, categories, and timestamps.
- `db-participants` persists two participants per match with generated aliases, current roles, and SHA-256 token hashes (never raw tokens).
- `db-strokes` persists accepted scribble/finish strokes with normalized points and server timestamps.
- `db-results` persists two round_results and two bets rows for the completed match with label/guess text, normalization, outcomes, and resolved timestamps.
- `db-clips` persists exactly one `clips` row per completed match with the browser-observed clip id, `match_id`, `created_at = completed_at`, valid v1 two-round payload, matching aliases/roles/results, and expected stroke counts.
- `db-clip-privacy` confirms the serialized clip payload contains no match id, player ids, token hashes, or raw tokens.
- `db-replay` preserves first-match rows (including the clip) when Play again creates a second match and stores the second match's pending label plus `no_bet` result/bet rows.
- `db-hygiene` verifies WAL journal mode, integrity, foreign keys, and a server log with no tokens, aliases, labels, or guesses.

## How to get to it (user POV)

- Play a match in two browser contexts with the server and app started using `DOODLE_DB_PATH=.verify/doodle-verify.db`; label, bet, reveal, and complete produce the rows, and complete creates the clip shown at `/clips/<clipId>`.
- Choose `Share clip`/`Open clip` to observe the clip id and replay, then choose `Play again` and submit only a label in the new round 1 draw; the old match rows and clip remain and the new match rows stay active through its no-bet reveal.
- Stop the game server and inspect the copied evidence database with the checker or `sqlite3`.

## Driving it with Playwright

Preconditions:

- Run `env -u BUN_OPTIONS bun .cursor/skills/verify-doodle/scripts/run-verification.ts` from the repository root. It cleans stale `.verify/doodle-verify.db*`, starts both the game server and built app with `DOODLE_DB_PATH=<root>/.verify/doodle-verify.db`, runs the full browser drive, stops its children, checkpoints and copies the DB, and runs the checks.
- The browser drive writes `test-artifacts/evidence/browser-state.json` with the first match id and `clipId`, per-context aliases/tokens/token hashes/roles, round categories, labels, guesses, outcomes, expected stroke counts, and the second match no_bet state.

- **Isolated DB.** Before start, confirm no `.verify/doodle-verify.db*` files remain; the helper removes them. Confirm `data/doodle.db` before/after stat is identical (or absent in both). The helper refuses to start if ports 8787/4173 already respond.
- **Evidence copy.** After Playwright exits, the helper stops both servers, opens `.verify/doodle-verify.db`, runs `PRAGMA wal_checkpoint(TRUNCATE)`, closes it, and copies it to `test-artifacts/evidence/doodle-verification.db` with no `-wal`/`-shm` sidecars.
- **Completed first match.** Query `matches` for the first match id: `status='complete'`, `phase='complete'`, `round=2`, `round1_category`/`round2_category` equal the observed round categories and differ from each other, `created_at`/`updated_at`/`completed_at` are integers in order, `phase_deadline` is NULL, and abandoned fields are NULL.
- **Participants.** Query `participants` for each match: exactly 2 rows; aliases equal the observed aliases; roles equal the final current roles (`A` for Scribbler, `B` for Finisher; match 1 is post-swap round 2 roles, match 2 is round 1 roles); `token_hash` is 64 lowercase hex, equals SHA-256 of the context's observed reconnect token, and is not equal to the raw token; `joined_at` equals the match `created_at`.
- **Strokes.** Query `strokes` for the first match: round 1 has 1 scribble and 3 finish strokes; round 2 has 1 scribble and 1 finish stroke (counts asserted against browser-state). Each stroke's `player_id` matches the round Scribbler for `scribble` or Finisher for `finish`; `points_json` is a non-empty array of `{x, y, t}` with normalized x/y in 0..1 rounded to 4 decimals, non-decreasing integer `t` within the phase duration, and `started_at <= updated_at <= ended_at <= completed_at`.
- **Labels and bets.** For each completed round: `round_results` row has the observed category, `label_player_id` = that round's Finisher, exact `label_text`, `label_normalized` equal to the shared normalization, `bet_player_id` = that round's Scribbler, observed `outcome`, and ordered `label_submitted_at <= resolved_at <= completed_at`. The matching `bets` row has the observed player, exact trimmed `guess_text` (`velvet   cat`, `Mismatch Two`), normalized guess, observed outcome, `submitted_at <= resolved_at`, and `resolved_at` equal to the round result's.
- **Second match and preservation.** After Play again, `matches` contains both ids; the first match row and all its related rows are still present. The second match is not completed; it is usually `active` at `round1_reveal` (round 1, roles as observed in round 1) or may have advanced to `round2_scribble`/`round2_draw` while Playwright exits (round 2, roles swapped, phase `round1_reveal`'s resolved time no longer equals `phase_started_at`); if shutdown outlasts the disconnect grace it can be `abandoned` with reason `disconnect`. Its categories match the observed round 1 category and a different round 2 category. Its two participants match the new observed aliases and current roles (round 1 roles before the swap, swapped roles if round 2) and token hashes. Its single `round_results` round 1 row has observed category, Finisher label player, `label_text='Solo Label'`, normalized `solo label`, Scribbler `bet_player_id`, `outcome='no_bet'`, and resolved at the reveal start (asserted equal to `phase_started_at` when still in `round1_reveal`). Its single `bets` row belongs to the Scribbler with `guess_text`/`guess_normalized`/`submitted_at` NULL, `outcome='no_bet'`, and `resolved_at` matching the result. It has 0 strokes.
- **Clip row and privacy.** Query `clips WHERE match_id = <first match id>`: exactly one row; `id` equals `browserState.match1.clipId`, `match_id` equals the first match id, and `created_at` equals `matches.completed_at`. `parseClipPayload(payload_json)` succeeds as version 1; both rounds have the expected Scribbler/Finisher aliases (swapped in round 2), positive durations, matching `result.round`/category/label/guess/outcome, and stroke counts matching the observed round strokes (1 scribble + 3 finish in round 1; 1 scribble + 1 finish in round 2). `payload_json` contains none of the first match id, participants' `player_id` values, `token_hash` values, or raw browser tokens. A failed completion test in `server/db.test.ts` additionally proves a failure leaves zero clip rows and no clip id on the abandoned snapshot.
- **WAL, FK, and log hygiene.** The checker opens the evidence copy read-only and asserts `PRAGMA integrity_check` returns `ok`, `PRAGMA journal_mode` is `wal`, `PRAGMA foreign_key_check` returns no rows, and the schema declares foreign keys on `strokes` and `round_results`. `busy_timeout` is connection-local (not persisted) and is set to 5000 ms in `server/db.ts`; it is not externally observable from the copied file. The helper also asserts `.verify/server.log` contains none of the observed tokens, aliases, labels, or guesses.

## Gotchas

- Never run verification against `data/doodle.db`; always pass `DOODLE_DB_PATH` pointing under `.verify/` and clean stale `-wal`/`-shm` files before starting.
- The built app serves `/clips/<clipId>` from SQLite, so it must be started with the same `DOODLE_DB_PATH` as the game server; otherwise the clip page returns 404 even though the game server created the clip.
- Do not copy the main `.db` while the server is running or before checkpointing: committed rows may still sit in `-wal`. The helper stops the server and checkpoints first.
- Playwright can take a few seconds to exit after the test body ends, during which the active second match may advance from `round1_reveal` to `round2_scribble` (and roles swap in `participants`); the checker keys participant roles and result assertions off the persisted `round`/`phase`. If both contexts stay disconnected past the 15-second grace before the server stops, the second match becomes `abandoned` with reason `disconnect`.
- `bets` rows can have NULL `guess_text`/`guess_normalized` with outcome `no_bet`; that is the expected missing-bet shape. `no_label` is resolved on `round_results` and still writes a bet row with the resolved outcome.
- `strokes` rows must come only from accepted pointer strokes; locked drags must not create rows, which is why exact stroke counts are checked.
- Do not hold `test-artifacts/evidence/doodle-verification.db` open in a viewer/archive tool on Windows while Playwright runs; its clear step can stall.
- Busy timeout and `PRAGMA foreign_keys` are per-connection settings and cannot be read back from a copied database file; verify those against `server/db.ts` and the db unit tests instead.
