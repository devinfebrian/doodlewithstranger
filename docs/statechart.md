# Statechart

Feature map of Doodle through Increment 3 as a state machine. The match lifecycle and phase clock live in `server/engine.ts` (`NEXT_PHASE`, `GameEngine`); the client mirrors phases and connection states in `src/lib/client/session.svelte.ts`. Product decisions are in [`decisions.md`](./decisions.md); verification recipes are in `.cursor/skills/verify-doodle/features/`.

## Match and seat lifecycle

```mermaid
stateDiagram-v2
    direction TB

    [*] --> Idle
    Idle --> Queued: queue_join
    Queued --> Idle: queue_leave
    Queued --> Active: 2 players queued

    state Active {
        direction TB
        [*] --> matched
        matched --> round1_scribble: 3s
        round1_scribble --> round1_draw: 15s
        round1_draw --> round1_reveal: 45s deadline
        round1_reveal --> round2_scribble: 10s, roles swap
        round2_scribble --> round2_draw: 15s
        round2_draw --> round2_reveal: 45s deadline
        round2_reveal --> [*]: 10s

        note right of round1_scribble
            Scribbler draws; Finisher locked and blank
            Scribble hidden from Finisher until draw
        end note

        note right of round1_draw
            Finisher draws live; Scribbler watches locked
            Finisher: label_submit, Scribbler: bet_submit
            1..40 chars, non-empty normalized, one-shot, immutable, private
            Round 2 draw uses same rules with roles swapped
        end note

        note right of round1_reveal
            Shows drawing, category, label, guess, outcome
            no_label > no_bet > correct | incorrect
            Round 2 reveal resolves and records round 2
        end note
    }

    Active --> Complete: round 2 reveal ends, atomic clip stored
    Active --> abandonedDisconnect: offline > 15s
    Active --> abandonedPersistence: repository call fails (including clip save)

    state "abandoned (disconnect)" as abandonedDisconnect
    state "abandoned (persistence)" as abandonedPersistence

    Complete --> Queued: Play again (queue_join; pairs when both queue)
    abandonedDisconnect --> Queued: queue_join
    abandonedPersistence --> Queued: queue_join

    note left of Active
        Socket close: seat offline, 15s grace
        Reconnect token: same phase, clock keeps running
        Grace expiry or repository failure abandons match
        Boot recovery: future-deadline match resumes, seats offline 15s from boot
        Boot sweep: expired active match becomes abandoned (disconnect)
    end note

    note right of Complete
        One immutable clip stored atomically with completion
        Public unlisted replay: /clips/{clipId}, no private identifiers
        Persisted complete/abandoned matches restore lazily on reconnect
    end note
```

## Invariants not shown in the diagram

- **Clocks:** server-authoritative; a phase advances when `now >= phaseDeadline`. Production timings are the transition labels above (matched 3s, scribble 15s, draw 45s, reveal 10s); unit tests inject a fake clock and short timings.
- **Pairing:** aliases, seat roles, and two distinct categories are picked at pairing. Round role `A` is the Scribbler, `B` the Finisher; roles swap on `round1_reveal -> round2_scribble`. `round1ScribblerId` is retained for clip role reconstruction.
- **Submissions:** accepted only during `round1_draw` or `round2_draw`, role-scoped (`label_submit` for the round Finisher, `bet_submit` for the round Scribbler). Rejections are `invalid_submission` (trimmed length outside 1..40, raw length over 256, or normalized text empty), `wrong_role`, `wrong_phase`, `duplicate_submission`, and `late_submission`.
- **Normalization:** Unicode NFKC, trim, lowercase, collapse internal whitespace to one space, strip leading/trailing Unicode punctuation. Plurals, internal punctuation, stemming, and synonyms are not matched.
- **Privacy:** before reveal, snapshots expose only the viewer's own submission state; opponent submission text and unrevealed results are absent. During scribble, only the Scribbler receives strokes. Clip payloads and pages contain no tokens, player IDs, match IDs, or token hashes; clip pages are unlisted and `noindex`.
- **Outcomes:** resolved at the draw deadline in precedence order `no_label` > `no_bet` > `correct` | `incorrect`. Reveal shows the drawing, category, label, guess, and outcome; complete shows both round summaries with no numeric score.
- **Clip:** completion writes one immutable `clips` row in the same transaction as the match's `complete` transition; snapshots expose `clip: { id }`. `buildMatchClip` stores both rounds' aliases, durations, cloned strokes, and results. Persistence failure during completion abandons with reason `persistence`, leaves no clip row, and exposes no clip ID. `/clips/<clipId>` reads the shared SQLite database read-only and animates both rounds over 5.5 seconds (Replay resets; reduced motion renders final frames immediately).
- **Connection:** handshake must identify within 5s. Reconnect token lives in `sessionStorage` and resumes the same seat and phase; the server stores only its SHA-256 hash. Client connection status values are `connecting`, `online`, `reconnecting`, and `offline`.
- **Restart recovery:** `GameEngine.recover(now)` runs before `Bun.serve`. Active matches with `phaseDeadline > now` close any open stroke (`endedAt = updatedAt`), restore into memory, and create both seats offline with `offlineUntil = now + 15s`; expired active matches close open strokes and persist as `abandoned`/`disconnect` without entering memory. Invalid active records and per-match write failures are best-effort `abandoned`/`persistence`; a top-level read failure prevents server startup. Restored terminal matches and persisted terminal records found by reconnect token are lazily restored. Recovery logs no tokens, aliases, labels, guesses, or match IDs.
- **Persistence:** repository transactions run at pairing/match creation, stroke update/end/flush, label and bet submission, reveal resolution, role swap/phase transitions, completion (including atomically creating the clip), and abandonment. A repository failure moves the match to `abandoned` with reason `persistence` and emits `persistence_failed`.
- **Terminal requeue:** `queue_join` from `complete` or `abandoned` removes the seat from the old match and queues it fresh; the old match is pruned from memory once no seat references it, while its persisted row and clip remain available.
