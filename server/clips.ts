import { CLIP_VERSION, type ClipPayload, type ClipRound } from '../src/lib/clip';
import type {
	PlayerId,
	RoundResultView,
	StrokeView
} from '../src/lib/protocol';
import { cloneStroke, opponentOf } from './views';

export interface ClipSource {
	players: [PlayerId, PlayerId];
	aliases: Map<PlayerId, string>;
	round1Strokes: readonly StrokeView[];
	round2Strokes: readonly StrokeView[];
	results: [RoundResultView | null, RoundResultView | null];
}

export interface ClipDurations {
	scribbleMs: number;
	drawMs: number;
}

export function buildMatchClip(
	source: ClipSource,
	round1ScribblerId: PlayerId,
	durations: ClipDurations
): ClipPayload {
	const round1Result = source.results[0];
	const round2Result = source.results[1];
	if (!round1Result || !round2Result) {
		throw new Error('Cannot build clip without both round results');
	}

	const aliasFor = (playerId: PlayerId): string => {
		const alias = source.aliases.get(playerId);
		if (!alias) throw new Error('Missing clip alias');
		return alias;
	};
	const round2ScribblerId = opponentOf(source.players, round1ScribblerId);

	const toRound = (
		round: 1 | 2,
		scribblerId: PlayerId,
		finisherId: PlayerId,
		strokes: readonly StrokeView[],
		result: RoundResultView
	): ClipRound => ({
		round,
		scribblerAlias: aliasFor(scribblerId),
		finisherAlias: aliasFor(finisherId),
		durations: { scribbleMs: durations.scribbleMs, drawMs: durations.drawMs },
		strokes: strokes.map(cloneStroke),
		result: { ...result }
	});

	return {
		version: CLIP_VERSION,
		rounds: [
			toRound(1, round1ScribblerId, round2ScribblerId, source.round1Strokes, round1Result),
			toRound(2, round2ScribblerId, round1ScribblerId, source.round2Strokes, round2Result)
		]
	};
}
