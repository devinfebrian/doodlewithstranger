import {
	drawKindForPhase,
	type MatchView,
	type PlayerId,
	type RoundNumber,
	type RoundOutcome,
	type RoundResultView,
	type SelfSubmissionView,
	type StrokeView
} from '../src/lib/protocol';
import type { MatchState } from './match-state';
import { cloneStroke, opponentOf, roundStrokes } from './match-state';
import type { SubmissionState } from './submissions';

function cloneRoundResult(result: RoundResultView): RoundResultView {
	return {
		round: result.round,
		category: result.category,
		label: result.label,
		guess: result.guess,
		outcome: result.outcome
	};
}

export function toRoundResultView(
	round: RoundNumber,
	category: string,
	label: SubmissionState | null,
	bet: SubmissionState | null,
	outcome: RoundOutcome
): RoundResultView {
	return {
		round,
		category,
		label: label?.text ?? null,
		guess: bet?.text ?? null,
		outcome
	};
}

export function visibleStrokes(state: MatchState, viewerId: PlayerId): StrokeView[] {
	const strokes = roundStrokes(state);
	const slot = state.round - 1;
	const kind = drawKindForPhase(state.phase);
	if (kind === 'scribble' && state.roles.get(viewerId) !== 'A') return [];
	if (!state.scribbleRevealed[slot]) {
		const scribblerId = state.round === 1 ? state.round1ScribblerId : opponentOf(state.players, state.round1ScribblerId);
		if (viewerId !== scribblerId) {
			return strokes.filter((stroke) => stroke.kind !== 'scribble').map(cloneStroke);
		}
	}
	return strokes.map(cloneStroke);
}

export function buildMatchView(
	state: MatchState,
	viewerId: PlayerId,
	viewerCanDraw: boolean,
	opponentOnline: boolean
): MatchView {
	const opponentId = opponentOf(state.players, viewerId);
	const slot = state.round - 1;
	const role = state.roles.get(viewerId);
	const ownSubmission = role === 'B' ? state.labels[slot] : role === 'A' ? state.bets[slot] : null;
	const submission: SelfSubmissionView = {
		submitted: ownSubmission !== null,
		text: ownSubmission?.text ?? null
	};
	const currentResult =
		state.phase === 'round1_reveal'
			? state.results[0]
			: state.phase === 'round2_reveal'
				? state.results[1]
				: null;
	const completedRounds: RoundResultView[] = [];
	for (const result of state.results) {
		if (result !== null) completedRounds.push(cloneRoundResult(result));
	}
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
			submission
		},
		opponent: {
			alias: state.aliases.get(opponentId) ?? '',
			roundRole: state.roles.get(opponentId) ?? 'B',
			online: opponentOnline
		},
		strokes: visibleStrokes(state, viewerId),
		roundResult: currentResult !== null ? cloneRoundResult(currentResult) : null,
		completedRounds,
		clip: state.clipId !== null ? { id: state.clipId } : null,
		abandonedReason: state.abandonedReason
	};
}
