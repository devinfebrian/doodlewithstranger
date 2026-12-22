# Labels, bets, reveal, and summaries

During each draw phase the round Finisher submits one label for the drawing and the round Scribbler submits one guess (bet) at what the label will be. Both are immutable after submission, are compared with one shared normalization, stay private from the opponent until reveal, and produce a reveal result card. Complete shows both round summaries with outcomes but no numeric score, and Play again starts a fresh match.

## Sub-features

- `submit-role-forms` shows only `label-input`/`label-submit` to the round Finisher and only `bet-input`/`bet-submit` to the round Scribbler during draw.
- `submit-privacy` keeps the opponent's raw label/guess out of the other page's DOM and input values before reveal.
- `submit-locked` disables both input and submit after one submission and shows `label-submitted` or `bet-submitted`.
- `submit-match` resolves a matching label/guess as `correct` using trimming, NFKC, lowercase, whitespace collapse, and outer punctuation stripping.
- `submit-mismatch` resolves a non-matching label/guess as `incorrect`.
- `reveal-result` shows the drawing, category, exact label, exact trimmed guess, outcome text, and the viewer's round role on both pages.
- `reveal-missing` resolves a missing label as `no_label` (precedence) or a missing bet with a label as `no_bet`, showing `No label` or `No bet`.
- `complete-summaries` shows `round-summary-1` and `round-summary-2` with labels, guesses, outcomes, and no numeric score.
- `complete-play-again` offers `play-again-button` after complete and gives a new match id on click while keeping the old match.

## How to get to it (user POV)

- Reach a draw phase (`Round 1 · Draw` or `Round 2 · Draw`). The Finisher types the drawing's name in `Your label` and taps `Submit label`; the Scribbler types a guess in `Your guess (bet)` and taps `Submit bet`.
- Wait for the 45-second draw deadline. Both players see the round result card for the 10-second reveal.
- After round 2 reveal, both players see the complete screen with two round summaries and a `Play again` button.
- If a player never submits, reveal still appears with the missing side shown as `No label` or `No bet`.

## Driving it with Playwright

Preconditions:

- Two contexts are matched and have reached `data-phase="round1_draw"` (or round 2 with swapped roles) on the isolated verification server.
- The full drive is `env -u BUN_OPTIONS DOODLE_REUSE_SERVERS=1 bunx playwright test e2e/two-contexts.e2e.ts --reporter=list` with a 300s timeout; screenshots land in `test-artifacts/evidence/`.

- **Role-specific controls.** In `round1_draw`, assert the Finisher has `label-input`, `label-submit`, and no `bet-input`/`bet-submit`/`bet-submitted`; the Scribbler has `bet-input`, `bet-submit`, and no `label-*`. Assert `round-result` and `[data-testid^="round-summary-"]` are absent.
- **Round 1 correct path.** Finisher fills `label-input` with `Velvet Cat` and clicks `label-submit`; Scribbler fills `bet-input` with two leading/trailing spaces and triple internal spaces in `  velvet   cat  ` and clicks `bet-submit`. Both `label-submitted` and `bet-submitted` become visible; both inputs and submit buttons become disabled. Submitted text shows `Velvet Cat` and the server-trimmed `velvet   cat`.
- **Privacy before reveal.** Evaluate `document.body.textContent` plus all input values. The Scribbler page must not contain `Velvet Cat`; the Finisher page must not contain `velvet   cat`. Assert `round-result`, `reveal-label`, `reveal-guess`, and summaries are absent in both contexts. Take `06-round1-submitted-finisher.png` and `06-round1-submitted-scribbler.png`.
- **Round 1 reveal.** Wait for both `game` roots to reach `data-phase="round1_reveal"` (up to 60s). Both `round-result` elements have `data-outcome="correct"`; `reveal-label` text content is exactly `Velvet Cat`; `reveal-guess` text content is exactly `velvet   cat` (use `textContent`, because `innerText` collapses spaces); `reveal-category` matches the round category; `reveal-outcome` is `Correct — the guess matched the label.`; `reveal-role` is `You were Finisher` / `You were Scribbler` per seat. Both canvases are visible with the drawing, both pages have zero text inputs, and screenshots `07-round1-reveal-a.png` and `07-round1-reveal-b.png` are captured.
- **Round 2 reset and mismatch.** After reveal, wait for `round2_scribble`: roles swap, aliases stay, and the round 2 category differs from round 1. In `round2_draw`, assert forms are enabled and empty, `label-submitted`/`bet-submitted` are absent, old round text does not carry over, and no result/summary is shown. New Finisher submits `Mismatch One`; new Scribbler submits `Mismatch Two`; assert opponent pages do not contain the other's raw text before reveal and capture `08-round2-draw-finisher.png` and `08-round2-draw-scribbler.png`. At `round2_reveal`, both pages show `data-outcome="incorrect"`, label `Mismatch One`, guess `Mismatch Two`, round 2 category, and role context; capture `09-round2-reveal-a.png` and `09-round2-reveal-b.png`.
- **Complete summaries.** Wait for both `game` roots to reach `data-phase="complete"` (up to 15s). Both pages show `round-summary-1` (`data-outcome="correct"`) containing `Velvet Cat`, `velvet   cat`, round 1 category, and Correct; `round-summary-2` (`data-outcome="incorrect"`) containing `Mismatch One`, `Mismatch Two`, round 2 category, and Incorrect. Neither body text matches `score` or a numeric tally like `2/2`; no inputs exist. Capture `10-complete-a.png` and `10-complete-b.png`.
- **Play again.** Click `play-again-button` in both contexts; both reach `matched` with the same new non-empty `data-match-id` different from the previous id. Capture `11-play-again-a.png` and `11-play-again-b.png`.
- **No-bet path.** In the new match's round 1 draw, only the Finisher submits `Solo Label`; the Scribbler leaves `bet-input` empty and no `bet-submitted` appears. Check pre-reveal privacy and capture `12-nobet-submitted-finisher.png` and `12-nobet-waiting-scribbler.png`. At reveal (up to 60s), both pages have `data-outcome="no_bet"`, `reveal-label` is `Solo Label`, `reveal-guess` is `No bet`, and `reveal-outcome` is `No bet placed.`; capture `13-nobet-reveal-a.png` and `13-nobet-reveal-b.png`.
- **Missing label and other outcomes.** `no_label` precedence over missing/placed bet, punctuation-only rejection, and all outcome resolution branches are covered at the server boundary by `env -u BUN_OPTIONS bun --bun run test:unit --run server/engine.test.ts server/db.test.ts` (engine tests cover no_label/no_bet/normalization; DB tests cover persistence). The browser proof covers `correct`, `incorrect`, and `no_bet` in real time; `no_label` is not waited out in the full browser drive to keep runtime bounded.

## Gotchas

- The guess input keeps its raw value while typing; after submit the page displays the server-trimmed text (`velvet   cat`), and the database stores that trimmed text plus the collapsed normalized value (`velvet cat`).
- `toHaveText`/`innerText` collapse whitespace. Assert exact multi-space guesses with `textContent()` on `reveal-guess` and summary cards.
- The submission form is keyed by `${match.id}:${round}`, so round 2 starts empty; any leftover round 1 text is a bug.
- Submissions are one-shot: after the server acknowledges, input and button disable. Duplicate or late submissions are rejected by the engine tests.
- `No bet` appears only in reveal/summary when a label was submitted; if neither submitted, outcome is `no_label` and reveal shows `No label` plus `No bet`.
- The Finisher is the only label author and the Scribbler is the only guess author each round; roles swap in round 2, so look up the current role badge rather than reusing round 1 page references.
- Do not wait for a full second match past the no-bet reveal; the helper stops the server right after Playwright exits and the database check accepts the second match still pending at `round1_reveal` or advanced to `round2_scribble`/`round2_draw` (or abandoned by disconnect grace if shutdown is unusually slow) as long as the round 1 `no_bet` rows and preserved first match are consistent.
