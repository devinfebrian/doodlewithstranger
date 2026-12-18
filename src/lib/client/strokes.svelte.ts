import {
	MAX_BATCH_POINTS,
	MAX_POINTS_PER_ROUND,
	MAX_POINTS_PER_STROKE,
	MAX_STROKES_PER_ROUND,
	drawKindForPhase,
	isStrokeId,
	type ClientMessage,
	type DrawKind,
	type GamePhase,
	type RawPoint,
	type RoundNumber,
	type Snapshot,
	type StrokeEvent,
	type StrokeId,
	type StrokePoint,
	type StrokeView
} from '#lib/protocol.ts';

export interface LiveStroke {
	id: StrokeId;
	round: RoundNumber;
	kind: DrawKind;
	points: StrokePoint[];
	owner: 'self' | 'opponent';
}

type SendFn = (message: ClientMessage) => boolean;
type IsOpenFn = () => boolean;

const BATCH_INTERVAL_MS = 40;
const BATCH_POINT_LIMIT = Math.floor(MAX_BATCH_POINTS / 2);

export function normalizePoint(point: RawPoint): RawPoint {
	return {
		x: Math.round(Math.min(1, Math.max(0, point.x)) * 10_000) / 10_000,
		y: Math.round(Math.min(1, Math.max(0, point.y)) * 10_000) / 10_000
	};
}

export class StrokeBoard {
	base = $state.raw<StrokeView[]>([]);
	live = $state.raw<LiveStroke[]>([]);

	private sendFn: SendFn;
	private isOpenFn: IsOpenFn;
	private phase: GamePhase | null = null;
	private round: RoundNumber | null = null;
	private matchId: string | null = null;
	private activeId: StrokeId | null = null;
	private activeStroke: LiveStroke | null = null;
	private pending: RawPoint[] = [];
	private batchTimer: number | null = null;
	private strokeStartedAt = 0;
	private roundPointCount = 0;
	private roundStrokeCount = 0;

	constructor(send: SendFn, isOpen: IsOpenFn) {
		this.sendFn = send;
		this.isOpenFn = isOpen;
	}

	syncSnapshot(snapshot: Snapshot): void {
		const match = snapshot.match;
		const active = this.activeStroke;
		const keepActive =
			active !== null &&
			this.activeId !== null &&
			match !== null &&
			match.id === this.matchId &&
			match.self.canDraw &&
			drawKindForPhase(match.phase) === 'finish' &&
			match.round === active.round;
		if (active !== null && !keepActive) {
			this.finishActive(false);
		}
		const matchBase = match ? match.strokes : [];
		const base = keepActive ? matchBase.filter((stroke) => stroke.id !== active.id) : matchBase;
		this.base = base;
		this.phase = match ? match.phase : null;
		this.round = match ? match.round : null;
		this.matchId = match ? match.id : null;
		this.live = keepActive ? [active] : [];
		let points = 0;
		for (const stroke of base) points += stroke.points.length;
		if (keepActive) points += active.points.length;
		this.roundPointCount = points;
		this.roundStrokeCount = base.length + (keepActive ? 1 : 0);
	}

	handleDisconnect(): void {
		this.finishActive(false);
	}

	beginLocalStroke(point: RawPoint): StrokeId | null {
		if (!this.isOpenFn() || this.activeId !== null) return null;
		if (this.phase === null || this.round === null) return null;
		const kind = drawKindForPhase(this.phase);
		if (kind === null) return null;
		if (this.roundStrokeCount >= MAX_STROKES_PER_ROUND) return null;
		if (this.roundPointCount >= MAX_POINTS_PER_ROUND) return null;

		const id = crypto.randomUUID();
		if (!isStrokeId(id)) return null;

		const { x, y } = normalizePoint(point);
		if (!this.sendFn({ type: 'stroke_start', strokeId: id, x, y })) return null;

		const stroke: LiveStroke = {
			id,
			round: this.round,
			kind,
			points: [{ x, y, t: 0 }],
			owner: 'self'
		};
		this.activeId = id;
		this.activeStroke = stroke;
		this.pending = [];
		this.strokeStartedAt = performance.now();
		this.roundStrokeCount += 1;
		this.roundPointCount += 1;
		this.live = [...this.live, stroke];
		this.batchTimer = window.setInterval(() => this.flushPending(), BATCH_INTERVAL_MS);
		return id;
	}

	appendLocalPoint(point: RawPoint): boolean {
		const stroke = this.activeStroke;
		if (stroke === null) return false;
		if (!this.isOpenFn()) {
			this.finishActive(false);
			return false;
		}
		if (
			stroke.points.length >= MAX_POINTS_PER_STROKE ||
			this.roundPointCount >= MAX_POINTS_PER_ROUND
		) {
			return false;
		}

		const { x, y } = normalizePoint(point);
		const last = stroke.points[stroke.points.length - 1];
		if (last.x === x && last.y === y) return true;

		const t = Math.max(0, Math.round(performance.now() - this.strokeStartedAt));
		stroke.points.push({ x, y, t });
		this.pending.push({ x, y });
		this.roundPointCount += 1;
		this.live = [...this.live];

		if (
			stroke.points.length >= MAX_POINTS_PER_STROKE ||
			this.roundPointCount >= MAX_POINTS_PER_ROUND
		) {
			this.finishActive(true);
		} else if (this.pending.length >= BATCH_POINT_LIMIT) {
			this.flushPending();
		}
		return true;
	}

	endLocalStroke(): void {
		this.finishActive(true);
	}

	applyOpponentEvent(event: StrokeEvent): void {
		if (drawKindForPhase(this.phase ?? 'complete') !== 'finish') return;

		switch (event.kind) {
			case 'start': {
				if (event.round !== this.round) return;
				if (this.live.some((stroke) => stroke.id === event.strokeId)) return;
				if (this.base.some((stroke) => stroke.id === event.strokeId)) return;
				const stroke: LiveStroke = {
					id: event.strokeId,
					round: event.round,
					kind: event.drawKind,
					points: [event.point],
					owner: 'opponent'
				};
				this.live = [...this.live, stroke];
				break;
			}
			case 'append': {
				const liveStroke = this.live.find((item) => item.id === event.strokeId);
				if (liveStroke) {
					if (liveStroke.owner !== 'opponent') return;
					const room = MAX_POINTS_PER_STROKE - liveStroke.points.length;
					if (room <= 0) return;
					const incoming = event.points.length > room ? event.points.slice(0, room) : event.points;
					liveStroke.points.push(...incoming);
					this.live = [...this.live];
					break;
				}
				const index = this.base.findIndex((item) => item.id === event.strokeId);
				if (index === -1) return;
				const baseStroke = this.base[index];
				const room = MAX_POINTS_PER_STROKE - baseStroke.points.length;
				if (room <= 0) return;
				const incoming = event.points.length > room ? event.points.slice(0, room) : event.points;
				if (incoming.length === 0) return;
				const updated: StrokeView = { ...baseStroke, points: [...baseStroke.points, ...incoming] };
				this.base = this.base.map((item, i) => (i === index ? updated : item));
				break;
			}
			case 'end': {
				break;
			}
		}
	}

	destroy(): void {
		this.finishActive(false);
	}

	private finishActive(sendToServer: boolean): void {
		const id = this.activeId;
		if (id === null) return;
		if (sendToServer) this.flushPending();
		this.stopBatchTimer();
		this.pending = [];
		this.activeId = null;
		this.activeStroke = null;
		if (sendToServer && this.isOpenFn()) {
			this.sendFn({ type: 'stroke_end', strokeId: id });
		}
	}

	private flushPending(): void {
		const id = this.activeId;
		if (id === null || this.pending.length === 0) return;
		const points = this.pending;
		this.pending = [];
		if (!this.isOpenFn()) return;
		this.sendFn({ type: 'stroke_points', strokeId: id, points });
	}

	private stopBatchTimer(): void {
		if (this.batchTimer !== null) {
			window.clearInterval(this.batchTimer);
			this.batchTimer = null;
		}
	}
}
