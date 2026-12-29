import type {
	MatchView,
	PlayerId,
	RoundResultView,
	StrokeView
} from '../src/lib/protocol';
import type { MatchState } from './match-state';
import { cloneStroke, opponentOf, roundStrokes } from './match-state';

function cloneRoundResult(result: RoundResultView): RoundResultView {
	return {
		round: result.round,
		category: result.category,
		prompt: result.prompt,
		guessed: result.guessed,
		timeMs: result.timeMs,
		attempts: result.attempts
	};
}

function visiblePrompt(state: MatchState, viewerId: PlayerId): string | null {
	const drawer = state.roles.get(viewerId) === 'A';
	const drawing = state.phase === 'matched' || state.phase === 'round1_draw' || state.phase === 'round2_draw';
	return drawer && drawing ? state.prompt : null;
}

function readySetFor(state: MatchState): ReadonlySet<PlayerId> | null {
	if (state.phase === 'round1_reveal') return state.nextReady;
	if (state.phase === 'complete') return state.rematchReady;
	return null;
}

export function buildMatchView(
	state: MatchState,
	viewerId: PlayerId,
	viewerCanDraw: boolean,
	opponentOnline: boolean
): MatchView {
	const opponentId = opponentOf(state.players, viewerId);
	const slot = state.round - 1;
	const readySet = readySetFor(state);

	const viewingDraw = state.phase === 'round1_draw' || state.phase === 'round2_draw';
	const viewingReveal = state.phase === 'round1_reveal' || state.phase === 'complete';
	const roundGuesses = viewingReveal
		? state.guesses[slot]
		: viewingDraw
			? state.guesses[slot].slice(-8)
			: [];
	const guesses = roundGuesses.map((entry) => ({ text: entry.text, correct: entry.correct }));

	const chat = viewingReveal
		? state.chat.slice(-100).map((entry) => ({
				alias: state.aliases.get(entry.playerId) ?? '',
				text: entry.text,
				self: entry.playerId === viewerId
			}))
		: [];

	const currentResult =
		state.phase === 'round1_reveal'
			? state.results[0]
			: state.phase === 'complete'
				? state.results[1]
				: null;
	const completedRounds: RoundResultView[] = [];
	for (const result of state.results) {
		if (result !== null) completedRounds.push(cloneRoundResult(result));
	}
	const strokes: StrokeView[] = roundStrokes(state).map(cloneStroke);

	return {
		id: state.id,
		phase: state.phase,
		round: state.round,
		category: state.category,
		phaseStartedAt: state.phaseStartedAt,
		phaseDeadline: state.phaseDeadline,
		self: {
			alias: state.aliases.get(viewerId) ?? '',
			roundRole: state.roles.get(viewerId) ?? 'A',
			canDraw: viewerCanDraw,
			prompt: visiblePrompt(state, viewerId),
			ready: readySet !== null && readySet.has(viewerId)
		},
		opponent: {
			alias: state.aliases.get(opponentId) ?? '',
			roundRole: state.roles.get(opponentId) ?? 'B',
			online: opponentOnline,
			ready: readySet !== null && readySet.has(opponentId)
		},
		strokes,
		guesses,
		chat,
		roundResult: currentResult !== null ? cloneRoundResult(currentResult) : null,
		completedRounds,
		abandonedReason: state.abandonedReason
	};
}
