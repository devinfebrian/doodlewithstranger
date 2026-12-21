import { describe, expect, it } from 'vitest';
import {
	MAX_SUBMISSION_RAW_LENGTH,
	parseClientMessage,
	parseServerMessage
} from './protocol';

describe('Increment 2 protocol parsing', () => {
	it('accepts bounded label and bet submissions without trimming on the wire', () => {
		const label = parseClientMessage(JSON.stringify({ type: 'label_submit', label: '  Cat  ' }));
		expect(label).toEqual({ ok: true, value: { type: 'label_submit', label: '  Cat  ' } });

		const guess = parseClientMessage(JSON.stringify({ type: 'bet_submit', guess: 'ice   cream' }));
		expect(guess).toEqual({ ok: true, value: { type: 'bet_submit', guess: 'ice   cream' } });

		const long = 'x'.repeat(MAX_SUBMISSION_RAW_LENGTH);
		expect(parseClientMessage(JSON.stringify({ type: 'label_submit', label: long })).ok).toBe(true);
	});

	it('rejects malformed, extra-field, and over-bound submissions', () => {
		const malformed = [
			JSON.stringify({ type: 'label_submit' }),
			JSON.stringify({ type: 'bet_submit' }),
			JSON.stringify({ type: 'label_submit', label: 42 }),
			JSON.stringify({ type: 'bet_submit', guess: null }),
			JSON.stringify({ type: 'label_submit', label: 'x'.repeat(MAX_SUBMISSION_RAW_LENGTH + 1) }),
			JSON.stringify({ type: 'bet_submit', guess: 'x'.repeat(MAX_SUBMISSION_RAW_LENGTH + 1) }),
			JSON.stringify({ type: 'label_submit', label: 'cat', extra: true }),
			JSON.stringify({ type: 'bet_submit', guess: 'cat', token: 'leak' })
		];
		for (const raw of malformed) {
			expect(parseClientMessage(raw).ok, raw).toBe(false);
		}
	});

	it('parses privacy-safe submission and reveal fields in snapshots', () => {
		const snapshot = {
			serverNow: 1000,
			revision: 4,
			self: { playerId: 'p1', alias: 'Otter', queued: false, queueSize: null },
			match: {
				id: 'm1',
				phase: 'round1_reveal',
				round: 1,
				category: 'animal',
				phaseStartedAt: 500,
				phaseDeadline: 1000,
				self: {
					alias: 'Otter',
					roundRole: 'B',
					canDraw: false,
					submission: { submitted: true, text: 'Cat' }
				},
				opponent: { alias: 'Panda', roundRole: 'A', online: true },
				strokes: [],
				roundResult: {
					round: 1,
					category: 'animal',
					label: 'Cat',
					guess: 'cat',
					outcome: 'correct'
				},
				completedRounds: [
					{
						round: 1,
						category: 'animal',
						label: 'Cat',
						guess: 'cat',
						outcome: 'correct'
					}
				],
				clip: null,
				abandonedReason: null
			}
		};
		const parsed = parseServerMessage(JSON.stringify({ type: 'snapshot', snapshot }));
		expect(parsed.ok).toBe(true);
		if (parsed.ok && parsed.value.type === 'snapshot') {
			expect(parsed.value.snapshot.match?.roundResult?.outcome).toBe('correct');
			expect(parsed.value.snapshot.match?.completedRounds).toHaveLength(1);
			expect(parsed.value.snapshot.match?.clip).toBeNull();
		}

		const withClip = {
			...snapshot,
			match: { ...snapshot.match, clip: { id: 'clip_1' } }
		};
		const parsedClip = parseServerMessage(JSON.stringify({ type: 'snapshot', snapshot: withClip }));
		expect(parsedClip.ok).toBe(true);
		if (parsedClip.ok && parsedClip.value.type === 'snapshot') {
			expect(parsedClip.value.snapshot.match?.clip).toEqual({ id: 'clip_1' });
		}

		for (const badClip of [
			{ id: 'bad id!' },
			{ id: '' },
			{ id: 'x'.repeat(129) },
			{ id: 42 }
		]) {
			const invalid = {
				...snapshot,
				match: { ...snapshot.match, clip: badClip }
			};
			expect(parseServerMessage(JSON.stringify({ type: 'snapshot', snapshot: invalid })).ok).toBe(
				false
			);
		}
	});
});
