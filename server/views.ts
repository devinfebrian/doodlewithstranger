import {
	drawKindForPhase,
	type ClipId,
	type GamePhase,
	type MatchId,
	type MatchView,
	type PlayerId,
	type RoundNumber,
	type RoundResultView,
	type RoundRole,
	type SelfSubmissionView,
	type StrokePoint,
	type StrokeView
} from '../src/lib/protocol';
import type { AbandonedReason } from './repository';
import type { SubmissionState } from './submissions';

export interface MatchViewState {
	id: MatchId;
	phase: GamePhase;
	round: RoundNumber;
	category: string;
	phaseStartedAt: number | null;
	phaseDeadline: number | null;
	aliases: Map<PlayerId, string>;
	roles: Map<PlayerId, RoundRole>;
	players: [PlayerId, PlayerId];
	round1Strokes: StrokeView[];
	round2Strokes: StrokeView[];
	round1ScribblerId: PlayerId;
	scribbleRevealed: [boolean, boolean];
	labels: [SubmissionState | null, SubmissionState | null];
	bets: [SubmissionState | null, SubmissionState | null];
	results: [RoundResultView | null, RoundResultView | null];
	clipId: ClipId | null;
	abandonedReason: AbandonedReason | null;
}

export function clonePoint(point: StrokePoint): StrokePoint {
	return { x: point.x, y: point.y, t: point.t };
}

export function cloneStroke(stroke: StrokeView): StrokeView {
	return {
		id: stroke.id,
		round: stroke.round,
		kind: stroke.kind,
		points: stroke.points.map(clonePoint)
	};
}

function cloneRoundResult(result: RoundResultView): RoundResultView {
	return {
		round: result.round,
		category: result.category,
		label: result.label,
		guess: result.guess,
		outcome: result.outcome
	};
}

export function opponentOf(
	players: readonly [PlayerId, PlayerId],
	playerId: PlayerId
): PlayerId {
	return players[0] === playerId ? players[1] : players[0];
}

export function roundStrokes(
	match: Pick<MatchViewState, 'round' | 'round1Strokes' | 'round2Strokes'>
): StrokeView[] {
	return match.round === 1 ? match.round1Strokes : match.round2Strokes;
}

export function visibleStrokes(state: MatchViewState, viewerId: PlayerId): StrokeView[] {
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
	state: MatchViewState,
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
