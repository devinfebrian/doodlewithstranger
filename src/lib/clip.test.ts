import { describe, expect, it } from 'vitest';
import {
	CLIP_DRAW_MS,
	CLIP_SCRIBBLE_MS,
	CLIP_VERSION,
	parseClipPayload,
	type ClipPayload
} from './clip';
import type { StrokeId } from './protocol';

function validClip(): ClipPayload {
	return {
		version: CLIP_VERSION,
		rounds: [
			{
				round: 1,
				scribblerAlias: 'Otter',
				finisherAlias: 'Panda',
				durations: { scribbleMs: 15000, drawMs: 45000 },
				strokes: [
					{
						id: 's1' as StrokeId,
						round: 1,
						kind: 'scribble',
						points: [
							{ x: 0.2, y: 0.3, t: 100 },
							{ x: 0.4, y: 0.5, t: 200 }
						]
					}
				],
				result: {
					round: 1,
					category: 'animal',
					label: 'Cat',
					guess: 'cat',
					outcome: 'correct'
				}
			},
			{
				round: 2,
				scribblerAlias: 'Panda',
				finisherAlias: 'Otter',
				durations: { scribbleMs: 15000, drawMs: 45000 },
				strokes: [],
				result: {
					round: 2,
					category: 'food',
					label: null,
					guess: 'pizza',
					outcome: 'no_label'
				}
			}
		]
	};
}

describe('clip payload parsing', () => {
	it('parses a valid two-round payload', () => {
		const clip = validClip();
		expect(parseClipPayload(JSON.stringify(clip))).toEqual(clip);
		expect(CLIP_SCRIBBLE_MS + CLIP_DRAW_MS).toBe(5500);
	});

	it('rejects missing rounds, mismatched rounds, invalid outcomes, and oversized or out-of-range strokes', () => {
		const base = validClip();

		const missingRound = { ...base, rounds: [base.rounds[0]] };
		expect(parseClipPayload(JSON.stringify(missingRound))).toBeNull();

		const swapped = { ...base, rounds: [base.rounds[1], base.rounds[0]] };
		expect(parseClipPayload(JSON.stringify(swapped))).toBeNull();

		const invalidOutcome = {
			...base,
			rounds: [
				{ ...base.rounds[0], result: { ...base.rounds[0].result, outcome: 'maybe' } },
				base.rounds[1]
			]
		};
		expect(parseClipPayload(JSON.stringify(invalidOutcome))).toBeNull();

		const mismatchedResult = {
			...base,
			rounds: [
				{ ...base.rounds[0], result: { ...base.rounds[0].result, round: 2 } },
				base.rounds[1]
			]
		};
		expect(parseClipPayload(JSON.stringify(mismatchedResult))).toBeNull();

		const outOfRange = {
			...base,
			rounds: [
				{
					...base.rounds[0],
					strokes: [
						{
							...base.rounds[0].strokes[0]!,
							points: [{ x: 2, y: 0.5, t: 100 }]
						}
					]
				},
				base.rounds[1]
			]
		};
		expect(parseClipPayload(JSON.stringify(outOfRange))).toBeNull();

		const tooManyStrokes = {
			...base,
			rounds: [
				{
					...base.rounds[0],
					strokes: Array.from({ length: 301 }, (_, index) => ({
						id: `s${index}`,
						round: 1 as const,
						kind: 'scribble' as const,
						points: [{ x: 0.5, y: 0.5, t: 0 }]
					}))
				},
				base.rounds[1]
			]
		};
		expect(parseClipPayload(JSON.stringify(tooManyStrokes))).toBeNull();
	});

	it('rejects malformed JSON', () => {
		expect(parseClipPayload('{')).toBeNull();
		expect(parseClipPayload('null')).toBeNull();
	});

	it('rejects a three-round payload instead of truncating it', () => {
		const base = validClip();
		const threeRounds = { ...base, rounds: [base.rounds[0], base.rounds[1], base.rounds[0]] };
		expect(parseClipPayload(JSON.stringify(threeRounds))).toBeNull();
	});
});
