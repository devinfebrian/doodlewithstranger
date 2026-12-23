import { describe, expect, it } from 'vitest';
import {
	MAX_CHAT_RAW_LENGTH,
	MAX_GUESS_RAW_LENGTH,
	parseClientMessage,
	parseServerMessage
} from './protocol';

describe('Pictionary protocol parsing', () => {
	it('accepts bounded guess and chat messages without trimming on the wire', () => {
		expect(parseClientMessage(JSON.stringify({ type: 'guess_submit', guess: '  Cat  ' }))).toEqual({
			ok: true,
			value: { type: 'guess_submit', guess: '  Cat  ' }
		});
		expect(parseClientMessage(JSON.stringify({ type: 'chat_send', text: ' nice ' }))).toEqual({
			ok: true,
			value: { type: 'chat_send', text: ' nice ' }
		});
		expect(
			parseClientMessage(
				JSON.stringify({ type: 'guess_submit', guess: 'x'.repeat(MAX_GUESS_RAW_LENGTH) })
			).ok
		).toBe(true);
		expect(
			parseClientMessage(
				JSON.stringify({ type: 'chat_send', text: 'x'.repeat(MAX_CHAT_RAW_LENGTH) })
			).ok
		).toBe(true);
	});

	it('rejects malformed, extra-field, and over-bound messages', () => {
		const malformed = [
			JSON.stringify({ type: 'guess_submit' }),
			JSON.stringify({ type: 'chat_send' }),
			JSON.stringify({ type: 'guess_submit', guess: 42 }),
			JSON.stringify({ type: 'chat_send', text: null }),
			JSON.stringify({ type: 'guess_submit', guess: 'x'.repeat(MAX_GUESS_RAW_LENGTH + 1) }),
			JSON.stringify({ type: 'chat_send', text: 'x'.repeat(MAX_CHAT_RAW_LENGTH + 1) }),
			JSON.stringify({ type: 'guess_submit', guess: 'cat', extra: true }),
			JSON.stringify({ type: 'chat_send', text: 'hi', extra: true }),
			JSON.stringify({ type: 'room_join', roomId: 'short' })
		];
		for (const raw of malformed) {
			expect(parseClientMessage(raw).ok, raw).toBe(false);
		}
	});

	it('parses reveal fields including guesses, chat, and result stats', () => {
		const snapshot = {
			serverNow: 1000,
			revision: 4,
			self: {
				playerId: 'p1',
				alias: 'Otter',
				queued: false,
				queueSize: null,
				inviteRoomId: null
			},
			match: {
				id: 'm1',
				phase: 'round1_reveal',
				round: 1,
				category: 'animal',
				phaseStartedAt: 500,
				phaseDeadline: null,
				self: {
					alias: 'Otter',
					roundRole: 'B',
					canDraw: false,
					prompt: null,
					ready: false
				},
				opponent: {
					alias: 'Panda',
					roundRole: 'A',
					online: true,
					ready: true
				},
				strokes: [],
				guesses: [
					{ text: 'Dog', correct: false },
					{ text: 'Cat', correct: true }
				],
				chat: [{ alias: 'Panda', text: 'Nice one', self: false }],
				roundResult: {
					round: 1,
					category: 'animal',
					prompt: 'Cat',
					guessed: true,
					timeMs: 1200,
					attempts: 2
				},
				completedRounds: [
					{
						round: 1,
						category: 'animal',
						prompt: 'Cat',
						guessed: true,
						timeMs: 1200,
						attempts: 2
					}
				],
				abandonedReason: null
			}
		};
		const parsed = parseServerMessage(JSON.stringify({ type: 'snapshot', snapshot }));
		expect(parsed.ok).toBe(true);
		if (parsed.ok && parsed.value.type === 'snapshot') {
			expect(parsed.value.snapshot.match?.roundResult?.guessed).toBe(true);
			expect(parsed.value.snapshot.match?.guesses).toHaveLength(2);
			expect(parsed.value.snapshot.match?.chat).toHaveLength(1);
		}

		const withPrompt = {
			...snapshot,
			match: {
				...snapshot.match,
				self: { ...snapshot.match.self, prompt: 'Cat' }
			}
		};
		const parsedPrompt = parseServerMessage(JSON.stringify({ type: 'snapshot', snapshot: withPrompt }));
		expect(parsedPrompt.ok).toBe(true);

		for (const bad of [
			{ ...snapshot, self: { ...snapshot.self, inviteRoomId: 'bad id!' } },
			{
				...snapshot,
				match: {
					...snapshot.match,
					guesses: [{ text: 'x'.repeat(33), correct: false }]
				}
			},
			{
				...snapshot,
				match: {
					...snapshot.match,
					chat: [{ alias: 'Panda', text: 'x'.repeat(201), self: false }]
				}
			},
			{
				...snapshot,
				match: {
					...snapshot.match,
					roundResult: { ...snapshot.match.roundResult, guessed: 'yes' }
				}
			}
		]) {
			expect(parseServerMessage(JSON.stringify({ type: 'snapshot', snapshot: bad })).ok).toBe(false);
		}
	});
});
