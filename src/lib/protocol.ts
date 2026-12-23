import * as v from 'valibot';

export const PROTOCOL_VERSION = 4;

export const GAME_PHASES = [
	'matched',
	'round1_draw',
	'round1_reveal',
	'round2_draw',
	'complete',
	'abandoned'
] as const;

export const MAX_STROKE_ID_LENGTH = 64;
export const MAX_BATCH_POINTS = 64;
export const MAX_POINTS_PER_STROKE = 2048;
export const MAX_STROKES_PER_ROUND = 300;
export const MAX_POINTS_PER_ROUND = 16_000;
export const MAX_TOKEN_LENGTH = 128;
export const MAX_GUESS_LENGTH = 32;
export const MAX_GUESS_RAW_LENGTH = 64;
export const MAX_CHAT_LENGTH = 200;
export const MAX_CHAT_RAW_LENGTH = 256;
export const MAX_WS_PAYLOAD_BYTES = 16 * 1024;
export const MAX_WS_HARD_PAYLOAD_BYTES = 256 * 1024;

export const ABANDONED_REASONS = ['disconnect', 'persistence'] as const;

const STROKE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

const finiteNumber = v.pipe(v.number(), v.finite());
const nonNegativeInteger = v.pipe(finiteNumber, v.integer(), v.minValue(0));
const nonNegativeNumber = v.pipe(finiteNumber, v.minValue(0));
const coordinate = v.pipe(finiteNumber, v.minValue(0), v.maxValue(1));

const GamePhaseSchema = v.picklist(GAME_PHASES);
const RoundSchema = v.picklist([1, 2]);
const RoundRoleSchema = v.picklist(['A', 'B']);
const DrawKindSchema = v.picklist(['draw']);

const PlayerIdSchema = v.pipe(
	v.string(),
	v.minLength(1),
	v.maxLength(128),
	v.brand('PlayerId')
);
const MatchIdSchema = v.pipe(v.string(), v.minLength(1), v.maxLength(128), v.brand('MatchId'));
const RoomIdSchema = v.pipe(
	v.string(),
	v.regex(ROOM_ID_PATTERN, 'Invalid room id'),
	v.brand('RoomId')
);
const StrokeIdSchema = v.pipe(
	v.string(),
	v.regex(STROKE_ID_PATTERN, 'Invalid stroke id'),
	v.brand('StrokeId')
);
const ReconnectTokenSchema = v.pipe(
	v.string(),
	v.minLength(1),
	v.maxLength(MAX_TOKEN_LENGTH),
	v.brand('ReconnectToken')
);

export type GamePhase = v.InferOutput<typeof GamePhaseSchema>;
export type RoundNumber = v.InferOutput<typeof RoundSchema>;
export type RoundRole = v.InferOutput<typeof RoundRoleSchema>;
export type DrawKind = v.InferOutput<typeof DrawKindSchema>;
export type PlayerId = v.InferOutput<typeof PlayerIdSchema>;
export type MatchId = v.InferOutput<typeof MatchIdSchema>;
export type RoomId = v.InferOutput<typeof RoomIdSchema>;
export type StrokeId = v.InferOutput<typeof StrokeIdSchema>;
export type ReconnectToken = v.InferOutput<typeof ReconnectTokenSchema>;

export function isStrokeId(value: unknown): value is StrokeId {
	return typeof value === 'string' && STROKE_ID_PATTERN.test(value);
}

export function isRoomId(value: unknown): value is RoomId {
	return typeof value === 'string' && ROOM_ID_PATTERN.test(value);
}

export function roundForPhase(phase: GamePhase): RoundNumber | null {
	switch (phase) {
		case 'round1_draw':
		case 'round1_reveal':
			return 1;
		case 'round2_draw':
			return 2;
		default:
			return null;
	}
}

export function drawKindForPhase(phase: GamePhase): DrawKind | null {
	switch (phase) {
		case 'round1_draw':
		case 'round2_draw':
			return 'draw';
		default:
			return null;
	}
}

export const StrokePointSchema = v.object({
	x: coordinate,
	y: coordinate,
	t: nonNegativeInteger
});
const RawPointSchema = v.object({ x: coordinate, y: coordinate });
export const StrokeViewSchema = v.object({
	id: StrokeIdSchema,
	round: RoundSchema,
	kind: DrawKindSchema,
	points: v.pipe(v.array(StrokePointSchema), v.maxLength(MAX_POINTS_PER_STROKE))
});
export const RoundResultViewSchema = v.strictObject({
	round: RoundSchema,
	category: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
	prompt: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
	guessed: v.boolean(),
	timeMs: nonNegativeInteger,
	attempts: nonNegativeInteger
});
export const GuessViewSchema = v.strictObject({
	text: v.pipe(v.string(), v.minLength(1), v.maxLength(MAX_GUESS_LENGTH)),
	correct: v.boolean()
});
export const ChatViewSchema = v.strictObject({
	alias: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
	text: v.pipe(v.string(), v.minLength(1), v.maxLength(MAX_CHAT_LENGTH)),
	self: v.boolean()
});
const MatchSelfViewSchema = v.object({
	alias: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
	roundRole: RoundRoleSchema,
	canDraw: v.boolean(),
	prompt: v.nullable(v.pipe(v.string(), v.minLength(1), v.maxLength(64))),
	ready: v.boolean()
});
const MatchOpponentViewSchema = v.object({
	alias: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
	roundRole: RoundRoleSchema,
	online: v.boolean(),
	ready: v.boolean()
});
const MatchViewSchema = v.object({
	id: MatchIdSchema,
	phase: GamePhaseSchema,
	round: RoundSchema,
	category: v.nullable(v.pipe(v.string(), v.minLength(1), v.maxLength(64))),
	phaseStartedAt: v.nullable(nonNegativeNumber),
	phaseDeadline: v.nullable(nonNegativeNumber),
	self: MatchSelfViewSchema,
	opponent: MatchOpponentViewSchema,
	strokes: v.pipe(v.array(StrokeViewSchema), v.maxLength(MAX_STROKES_PER_ROUND)),
	guesses: v.pipe(v.array(GuessViewSchema), v.maxLength(500)),
	chat: v.pipe(v.array(ChatViewSchema), v.maxLength(100)),
	roundResult: v.nullable(RoundResultViewSchema),
	completedRounds: v.pipe(v.array(RoundResultViewSchema), v.maxLength(2)),
	abandonedReason: v.nullable(v.picklist(ABANDONED_REASONS))
});
const SelfViewSchema = v.object({
	playerId: PlayerIdSchema,
	alias: v.nullable(v.pipe(v.string(), v.minLength(1), v.maxLength(64))),
	queued: v.boolean(),
	queueSize: v.nullable(nonNegativeInteger),
	inviteRoomId: v.nullable(RoomIdSchema)
});
const SnapshotSchema = v.object({
	serverNow: nonNegativeNumber,
	revision: nonNegativeInteger,
	self: SelfViewSchema,
	match: v.nullable(MatchViewSchema)
});

const StrokeEventSchema = v.variant('kind', [
	v.object({
		kind: v.literal('start'),
		strokeId: StrokeIdSchema,
		round: RoundSchema,
		drawKind: DrawKindSchema,
		point: StrokePointSchema
	}),
	v.object({
		kind: v.literal('append'),
		strokeId: StrokeIdSchema,
		points: v.pipe(v.array(StrokePointSchema), v.minLength(1), v.maxLength(MAX_BATCH_POINTS))
	}),
	v.object({ kind: v.literal('end'), strokeId: StrokeIdSchema })
]);

export const SERVER_ERROR_CODES = [
	'bad_message',
	'not_authenticated',
	'not_ready',
	'already_in_match',
	'not_queued',
	'not_drawing',
	'unknown_stroke',
	'stroke_in_progress',
	'limit_exceeded',
	'wrong_role',
	'wrong_phase',
	'invalid_guess',
	'invalid_chat',
	'rate_limited',
	'room_unavailable',
	'persistence_failed'
] as const;

const ServerErrorCodeSchema = v.picklist(SERVER_ERROR_CODES);

const ClientMessageSchema = v.variant('type', [
	v.object({
		type: v.literal('hello'),
		token: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(MAX_TOKEN_LENGTH)))
	}),
	v.object({ type: v.literal('queue_join') }),
	v.object({ type: v.literal('queue_leave') }),
	v.object({ type: v.literal('room_create') }),
	v.object({ type: v.literal('room_leave') }),
	v.strictObject({ type: v.literal('room_join'), roomId: RoomIdSchema }),
	v.object({
		type: v.literal('stroke_start'),
		strokeId: StrokeIdSchema,
		x: coordinate,
		y: coordinate
	}),
	v.object({
		type: v.literal('stroke_points'),
		strokeId: StrokeIdSchema,
		points: v.pipe(v.array(RawPointSchema), v.minLength(1), v.maxLength(MAX_BATCH_POINTS))
	}),
	v.object({ type: v.literal('stroke_end'), strokeId: StrokeIdSchema }),
	v.strictObject({
		type: v.literal('guess_submit'),
		guess: v.pipe(v.string(), v.maxLength(MAX_GUESS_RAW_LENGTH))
	}),
	v.strictObject({
		type: v.literal('chat_send'),
		text: v.pipe(v.string(), v.maxLength(MAX_CHAT_RAW_LENGTH))
	}),
	v.object({ type: v.literal('next_ready') }),
	v.object({ type: v.literal('rematch_ready') }),
	v.object({ type: v.literal('ping') })
]);

const ServerMessageSchema = v.variant('type', [
	v.object({
		type: v.literal('welcome'),
		protocol: nonNegativeInteger,
		token: ReconnectTokenSchema,
		snapshot: SnapshotSchema
	}),
	v.object({ type: v.literal('snapshot'), snapshot: SnapshotSchema }),
	v.object({ type: v.literal('stroke'), event: StrokeEventSchema }),
	v.object({
		type: v.literal('error'),
		code: ServerErrorCodeSchema,
		message: v.pipe(v.string(), v.minLength(1), v.maxLength(200))
	}),
	v.object({ type: v.literal('pong') })
]);

export type StrokePoint = v.InferOutput<typeof StrokePointSchema>;
export type RawPoint = v.InferOutput<typeof RawPointSchema>;
export type StrokeView = v.InferOutput<typeof StrokeViewSchema>;
export type SelfView = v.InferOutput<typeof SelfViewSchema>;
export type RoundResultView = v.InferOutput<typeof RoundResultViewSchema>;
export type GuessView = v.InferOutput<typeof GuessViewSchema>;
export type ChatView = v.InferOutput<typeof ChatViewSchema>;
export type MatchSelfView = v.InferOutput<typeof MatchSelfViewSchema>;
export type MatchOpponentView = v.InferOutput<typeof MatchOpponentViewSchema>;
export type MatchView = v.InferOutput<typeof MatchViewSchema>;
export type Snapshot = v.InferOutput<typeof SnapshotSchema>;
export type StrokeEvent = v.InferOutput<typeof StrokeEventSchema>;
export type ServerErrorCode = v.InferOutput<typeof ServerErrorCodeSchema>;
export type ClientMessage = v.InferOutput<typeof ClientMessageSchema>;
export type ServerMessage = v.InferOutput<typeof ServerMessageSchema>;

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

function parseJson(raw: string): ParseResult<unknown> {
	try {
		return { ok: true, value: JSON.parse(raw) as unknown };
	} catch {
		return { ok: false, error: 'Body is not valid JSON' };
	}
}

function parseWithSchema<TSchema extends v.GenericSchema>(
	schema: TSchema,
	raw: string
): ParseResult<v.InferOutput<TSchema>> {
	const json = parseJson(raw);
	if (!json.ok) return json;
	const result = v.safeParse(schema, json.value);
	if (!result.success) {
		return { ok: false, error: result.issues[0]?.message ?? 'Invalid message' };
	}
	return { ok: true, value: result.output };
}

export function parseClientMessage(raw: string): ParseResult<ClientMessage> {
	return parseWithSchema(ClientMessageSchema, raw);
}

export function parseServerMessage(raw: string): ParseResult<ServerMessage> {
	return parseWithSchema(ServerMessageSchema, raw);
}
