import * as v from 'valibot';
import {
	MAX_POINTS_PER_ROUND,
	MAX_STROKES_PER_ROUND,
	RoundResultViewSchema,
	StrokeViewSchema
} from './protocol';

export const CLIP_VERSION = 1;
export const CLIP_SCRIBBLE_MS = 1500;
export const CLIP_DRAW_MS = 4000;

const alias = v.pipe(v.string(), v.minLength(1), v.maxLength(64));
const positiveFinite = v.pipe(v.number(), v.finite(), v.minValue(1));

const ClipDurationsSchema = v.strictObject({
	scribbleMs: positiveFinite,
	drawMs: positiveFinite
});

const ClipRoundShapeSchema = v.strictObject({
	round: v.picklist([1, 2]),
	scribblerAlias: alias,
	finisherAlias: alias,
	durations: ClipDurationsSchema,
	strokes: v.pipe(v.array(StrokeViewSchema), v.maxLength(MAX_STROKES_PER_ROUND)),
	result: RoundResultViewSchema
});

const ClipRoundSchema = v.pipe(
	ClipRoundShapeSchema,
	v.check((value) => value.result.round === value.round, 'Clip result round mismatch'),
	v.check(
		(value) => value.strokes.every((stroke) => stroke.round === value.round),
		'Clip stroke round mismatch'
	),
	v.check(
		(value) =>
			value.strokes.reduce((total, stroke) => total + stroke.points.length, 0) <=
			MAX_POINTS_PER_ROUND,
		'Clip stroke points exceed round limit'
	)
);

export const ClipPayloadSchema = v.pipe(
	v.strictObject({
		version: v.literal(CLIP_VERSION),
		rounds: v.strictTuple([ClipRoundSchema, ClipRoundSchema])
	}),
	v.check(
		(value) => value.rounds[0].round === 1 && value.rounds[1].round === 2,
		'Clip rounds must be ordered 1 then 2'
	)
);

export type ClipRound = v.InferOutput<typeof ClipRoundSchema>;
export type ClipPayload = v.InferOutput<typeof ClipPayloadSchema>;

export function parseClipPayload(rawJson: string): ClipPayload | null {
	let raw: unknown;
	try {
		raw = JSON.parse(rawJson) as unknown;
	} catch {
		return null;
	}
	const parsed = v.safeParse(ClipPayloadSchema, raw);
	return parsed.success ? parsed.output : null;
}
