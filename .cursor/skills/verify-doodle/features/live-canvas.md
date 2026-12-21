# Live canvas and locks

Each round's Scribbler draws in secret during the 15-second scribble phase. The round's Finisher canvas stays locked and blank until draw starts, then the Finisher draws over the revealed scribble while the Scribbler watches strokes arrive live and cannot draw. Both rounds use the same rules, with roles swapped for round 2.

## Sub-features

- `canvas-scribble` lets only the round Scribbler draw during `round1_scribble` and `round2_scribble`.
- `canvas-secret` keeps the round Finisher's canvas blank and locked during scribble; the scribble appears only when draw starts.
- `canvas-live-draw` lets the round Finisher draw during draw and mirrors strokes to the Scribbler live.
- `canvas-locked-watch` rejects pointer drawing from the non-drawer without changing the canvas.
- `canvas-pointer` maps one active pointer or touch to normalized coordinates and ignores extra pointers.
- `canvas-round2` repeats the canvas rules in round 2 with swapped roles and a new category.

## How to get to it (user POV)

- In a matched round, the Scribbler draws on the square canvas with a finger or mouse during `Round 1 · Scribble`.
- The Finisher sees a locked blank canvas and the secret message until `Round 1 · Draw` starts.
- During `Round 1 · Draw`, the Finisher draws on the same canvas while the Scribbler watches live.
- After round 1 reveal, roles swap and round 2 repeats the same scribble/draw flow with the other player drawing first.

## Driving it with Playwright

Preconditions:

- Two contexts are matched and both reached `data-phase="round1_scribble"`.
- Canvas element `[data-testid="drawing-canvas"]` is visible in both contexts.
- The full drive is `env -u BUN_OPTIONS DOODLE_REUSE_SERVERS=1 bunx playwright test e2e/two-contexts.e2e.ts --reporter=list` with a 300s timeout.

- **Identify the seats.** Find the context whose `[data-testid="role-badge"]` contains `Scribbler` and the other with `Finisher`. In `round1_scribble`, the Scribbler's canvas has `data-can-draw="true"`; the Finisher's has `data-can-draw="false"` and the Finisher sees `[data-testid="secret-message"]`.
- **Scribble in private.** Drag a multi-point path inside the Scribbler's canvas bounding box. Within 3s the Scribbler's non-background pixel count rises by more than 500, while the Finisher's canvas stays within 100 pixels of its blank baseline.
- **Finisher is locked during scribble.** Drag across the Finisher's canvas box, then wait 300ms. Its pixel count still stays within 100 pixels of blank. Take `test-artifacts/evidence/02-scribble-active.png` and `02-scribble-locked.png`.
- **Reveal at draw start.** Wait for both contexts to reach `data-phase="round1_draw"` (about 15s after scribble started). Both canvases now show the scribble: both pixel counts exceed their blank baselines by more than 500. The Finisher's `data-can-draw` becomes `"true"`; the Scribbler's stays `"false"`.
- **Draw live.** Drag a second path on the Finisher's canvas. Both the Finisher's and the Scribbler's pixel counts rise by more than 400 within 3s. Take `test-artifacts/evidence/03-draw-active.png` and `03-draw-live-watch.png`.
- **Scribbler is locked during draw.** Drag across the Scribbler's canvas box while it watches, then wait 300ms. Its pixel count changes by at most 20.
- **Round 2 swapped roles.** During `round2_scribble`, the roles have swapped: the new Scribbler (previously the Finisher) has `data-can-draw="true"` and draws while the new Finisher stays blank and locked. In `round2_draw`, the canvases flip, the scribble is revealed to the new Finisher, and a finish stroke raises both canvases within 3s. The final drawing stays visible through reveal and complete.
- **Unit boundary.** The wire caps and rejection paths are covered by `env -u BUN_OPTIONS bun --bun run test:unit --run server/engine.test.ts`. Expect 20 passed, including tests for wrong-role drawing, unknown active stroke, point limits, and late strokes.

## Gotchas

- Read pixels with `canvas.getContext('2d').getImageData(...)`. The dotted paper background is CSS, not canvas pixels, so a blank canvas is transparent. Do not compare screenshot colors for the blank baseline.
- Always wait for pointer events to flush and poll the pixel count; stroke batching runs about every 40ms.
- Use the canvas bounding box in CSS pixels and normalized fractions inside it. Fixed page coordinates break when the mobile viewport or chrome changes.
- The role badge names the current round role. Do not assume the same context draws in round 2; roles swap after round 1 reveal.
- A locked drag may scroll the page if it starts outside the canvas. Keep the drag inside the canvas box.
- The browser proof now covers round 2 canvas behavior end to end; still keep the engine tests for wrong-role/late/oversized stroke rejection that a healthy UI cannot trigger easily.
- Drawing continues during reveal only as a static persisted drawing; neither player can draw once reveal starts because `data-can-draw` is false for both.
