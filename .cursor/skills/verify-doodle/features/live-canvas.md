# Live canvas and locks

The current round's Scribbler draws in secret during the 15-second scribble phase. The Finisher's canvas stays locked and blank until draw starts, then the Finisher draws over the revealed scribble while the Scribbler watches strokes arrive live and cannot draw.

## Sub-features

- `canvas-scribble` lets only the round Scribbler draw during `round1_scribble` and `round2_scribble`.
- `canvas-secret` keeps the Finisher's canvas blank and locked during scribble; the scribble appears only when draw starts.
- `canvas-live-draw` lets the Finisher draw during `round1_draw` and mirrors strokes to the Scribbler live.
- `canvas-locked-watch` rejects pointer drawing from the non-drawer without changing the canvas.
- `canvas-pointer` maps one active pointer or touch to normalized coordinates and ignores extra pointers.

## How to get to it (user POV)

- In a matched round, the Scribbler draws on the square canvas with a finger or mouse during `Round 1 · Scribble`.
- The Finisher sees a locked blank canvas and the secret message until `Round 1 · Draw` starts.
- During `Round 1 · Draw`, the Finisher draws on the same canvas while the Scribbler watches live.

## Driving it with Playwright

Preconditions:

- Two contexts are matched and both reached `data-phase="round1_scribble"`.
- Canvas element `[data-testid="drawing-canvas"]` is visible in both contexts.
- The full drive is `env -u BUN_OPTIONS DOODLE_REUSE_SERVERS=1 bunx playwright test e2e/two-contexts.e2e.ts --reporter=list`.

- **Identify the seats.** Find the context whose `[data-testid="role-badge"]` contains `Scribbler` and the other with `Finisher`. In `round1_scribble`, the Scribbler's canvas has `data-can-draw="true"`; the Finisher's has `data-can-draw="false"` and the Finisher sees `[data-testid="secret-message"]`.
- **Scribble in private.** Drag a multi-point path inside the Scribbler's canvas bounding box. Within 3s the Scribbler's non-background pixel count rises by more than 500, while the Finisher's canvas stays within 100 pixels of its blank baseline.
- **Finisher is locked during scribble.** Drag across the Finisher's canvas box, then wait 300ms. Its pixel count still stays within 100 pixels of blank. Take `test-artifacts/evidence/02-scribble-active.png` and `02-scribble-locked.png`.
- **Reveal at draw start.** Wait for both contexts to reach `data-phase="round1_draw"` (about 15s after scribble started). Both canvases now show the scribble: both pixel counts exceed their blank baselines by more than 500. The Finisher's `data-can-draw` becomes `"true"`; the Scribbler's stays `"false"`.
- **Draw live.** Drag a second path on the Finisher's canvas. Both the Finisher's and the Scribbler's pixel counts rise by more than 400 within 3s. Take `test-artifacts/evidence/03-draw-active.png` and `03-draw-live-watch.png`.
- **Scribbler is locked during draw.** Drag across the Scribbler's canvas box while it watches, then wait 300ms. Its pixel count changes by at most 20.
- **Unit boundary.** The wire caps and rejection paths are covered by `env -u BUN_OPTIONS bun --bun run test:unit --run server/engine.test.ts`. Expect 16 passed, including tests for wrong-role drawing, unknown active stroke, point limits, and late strokes.

## Gotchas

- Read pixels with `canvas.getContext('2d').getImageData(...)`. The dotted paper background is CSS, not canvas pixels, so a blank canvas is transparent. Do not compare screenshot colors for the blank baseline.
- Always wait for pointer events to flush and poll the pixel count; stroke batching runs about every 40ms.
- Use the canvas bounding box in CSS pixels and normalized fractions inside it. Fixed page coordinates break when the mobile viewport or chrome changes.
- The role badge names the current round role. Do not assume the same context draws in round 2; roles swap after round 1 reveal.
- A locked drag may scroll the page if it starts outside the canvas. Keep the drag inside the canvas box.
- Round 2 drawing uses the same rules with swapped roles; Increment 1's browser proof stops during round 1 draw, so round 2 canvas behavior is covered by the server engine tests.
