import { PUBLIC_GAME_WS_URL } from '$app/env/public';
import {
	MAX_TOKEN_LENGTH,
	PROTOCOL_VERSION,
	isRoomId,
	parseServerMessage,
	roundForPhase,
	type ClientMessage,
	type GamePhase,
	type MatchView,
	type ServerMessage,
	type Snapshot,
	type StrokeEvent
} from '#lib/protocol.ts';
import { StrokeBoard } from './strokes.svelte.ts';

const TOKEN_STORAGE_KEY = 'doodle.reconnectToken';
const DEFAULT_WS_PORT = 8788;
const TICK_MS = 100;
const PING_INTERVAL_MS = 20_000;
const RECONNECT_BASE_MS = 300;
const RECONNECT_MAX_MS = 3000;
const ERROR_VISIBLE_MS = 5000;

const PHASE_DURATION_MS: Record<GamePhase, number | null> = {
	matched: 3000,
	round1_draw: 60_000,
	round1_reveal: null,
	round2_draw: 60_000,
	complete: null,
	abandoned: null
};

export type ConnectionStatus = 'connecting' | 'online' | 'reconnecting' | 'offline';

function resolveWsUrl(): string {
	const configured = PUBLIC_GAME_WS_URL;
	if (typeof configured === 'string' && configured.length > 0) return configured;
	const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
	return `${protocol}//${window.location.hostname}:${DEFAULT_WS_PORT}/ws`;
}

function isTerminalMatch(match: MatchView): boolean {
	return match.phase === 'complete' || match.phase === 'abandoned';
}

function readStoredToken(): string | null {
	try {
		const token = window.sessionStorage.getItem(TOKEN_STORAGE_KEY);
		if (!token || token.length > MAX_TOKEN_LENGTH) return null;
		return token;
	} catch {
		return null;
	}
}

function storeToken(token: string): void {
	try {
		window.sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
	} catch {
		return;
	}
}

export class GameSession {
	status = $state<ConnectionStatus>('connecting');
	snapshot = $state.raw<Snapshot | null>(null);
	fatalError = $state<string | null>(null);
	serverError = $state<string | null>(null);
	roomUnavailable = $state(false);
	readonly strokes: StrokeBoard;

	private socket: WebSocket | null = null;
	private reconnectTimer: number | null = null;
	private pingTimer: number | null = null;
	private ticker: number | null = null;
	private errorTimer: number | null = null;
	private reconnectAttempt = 0;
	private destroyed = false;
	private fatal = false;
	private welcomed = false;
	private pendingRoomId: string | null;
	private anchorServerNow = 0;
	private anchorReceivedAt = 0;
	private anchorDeadline: number | null = null;
	private anchorTotal: number | null = null;
	private tick = $state(0);

	remainingMs = $derived.by(() => {
		void this.tick;
		if (this.anchorDeadline === null) return null;
		const elapsed = performance.now() - this.anchorReceivedAt;
		return Math.max(0, this.anchorDeadline - this.anchorServerNow - elapsed);
	});

	remainingSeconds = $derived.by(() => {
		const ms = this.remainingMs;
		return ms === null ? null : Math.ceil(ms / 1000);
	});

	remainingFraction = $derived.by(() => {
		const ms = this.remainingMs;
		if (ms === null || this.anchorTotal === null || this.anchorTotal <= 0) return null;
		return Math.min(1, Math.max(0, ms / this.anchorTotal));
	});

	constructor(options: { inviteRoomId?: string | null } = {}) {
		const requested = options.inviteRoomId?.trim() ?? '';
		this.pendingRoomId = requested.length > 0 ? requested : null;
		if (this.pendingRoomId !== null && !isRoomId(this.pendingRoomId)) {
			this.pendingRoomId = null;
			this.roomUnavailable = true;
		}
		this.strokes = new StrokeBoard(
			(message) => this.send(message),
			() => this.isOpen()
		);
		if (typeof window === 'undefined') return;
		this.ticker = window.setInterval(() => {
			this.tick += 1;
		}, TICK_MS);
		document.addEventListener('visibilitychange', this.onVisibilityChange);
		this.connect();
	}

	get match(): MatchView | null {
		return this.snapshot?.match ?? null;
	}

	get isOnline(): boolean {
		return this.status === 'online';
	}

	queueJoin(): void {
		if (!this.isOpen()) return;
		this.clearServerError();
		this.send({ type: 'queue_join' });
	}

	queueLeave(): void {
		if (!this.isOpen()) return;
		this.clearServerError();
		this.send({ type: 'queue_leave' });
	}

	roomCreate(): void {
		if (!this.isOpen()) return;
		this.clearServerError();
		this.send({ type: 'room_create' });
	}

	roomLeave(): void {
		if (!this.isOpen()) return;
		this.clearServerError();
		this.send({ type: 'room_leave' });
	}

	roomJoin(roomId: string): void {
		if (!this.isOpen() || !isRoomId(roomId)) {
			this.roomUnavailable = true;
			return;
		}
		this.clearServerError();
		this.send({ type: 'room_join', roomId });
	}

	clearRoomUnavailable(): void {
		this.roomUnavailable = false;
	}

	guessSubmit(guess: string): void {
		if (!this.isOpen()) return;
		this.clearServerError();
		this.send({ type: 'guess_submit', guess });
	}

	chatSend(text: string): void {
		if (!this.isOpen()) return;
		this.clearServerError();
		this.send({ type: 'chat_send', text });
	}

	nextReady(): void {
		if (!this.isOpen()) return;
		this.clearServerError();
		this.send({ type: 'next_ready' });
	}

	rematchReady(): void {
		if (!this.isOpen()) return;
		this.clearServerError();
		this.send({ type: 'rematch_ready' });
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		if (this.ticker !== null) {
			window.clearInterval(this.ticker);
			this.ticker = null;
		}
		if (this.reconnectTimer !== null) {
			window.clearTimeout(this.reconnectTimer);
			this.reconnectTimer = null;
		}
		if (this.errorTimer !== null) {
			window.clearTimeout(this.errorTimer);
			this.errorTimer = null;
		}
		this.stopPing();
		if (typeof document !== 'undefined') {
			document.removeEventListener('visibilitychange', this.onVisibilityChange);
		}
		this.strokes.destroy();
		const socket = this.socket;
		this.socket = null;
		if (socket) {
			try {
				socket.close(1000, 'client closed');
			} catch {
			}
		}
	}

	private onVisibilityChange = (): void => {
		if (document.visibilityState !== 'visible') return;
		if (this.destroyed || this.fatal) return;
		if (
			this.socket === null &&
			this.reconnectTimer === null &&
			this.status === 'reconnecting'
		) {
			this.scheduleReconnect();
		}
	};

	private connect(): void {
		if (this.destroyed || this.fatal) return;
		const existing = this.socket;
		if (
			existing &&
			(existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)
		) {
			return;
		}

		let socket: WebSocket;
		try {
			socket = new WebSocket(resolveWsUrl());
		} catch {
			this.status = 'reconnecting';
			this.scheduleReconnect();
			return;
		}
		this.socket = socket;

		socket.addEventListener('open', () => {
			if (this.socket !== socket) return;
			this.welcomed = false;
			const token = readStoredToken();
			const hello: ClientMessage = token ? { type: 'hello', token } : { type: 'hello' };
			try {
				socket.send(JSON.stringify(hello));
			} catch {
				socket.close();
				return;
			}
			this.startPing();
		});

		socket.addEventListener('message', (event: MessageEvent) => {
			if (this.socket !== socket) return;
			this.handleRawMessage(event.data);
		});

		socket.addEventListener('close', () => {
			if (this.socket !== socket) return;
			this.handleClose();
		});
	}

	private handleClose(): void {
		this.socket = null;
		this.welcomed = false;
		this.stopPing();
		this.strokes.handleDisconnect();
		if (this.destroyed || this.fatal) return;
		this.status = 'reconnecting';
		this.scheduleReconnect();
	}

	private scheduleReconnect(): void {
		if (this.destroyed || this.fatal || this.reconnectTimer !== null) return;
		if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
		const delay = Math.min(
			RECONNECT_MAX_MS,
			RECONNECT_BASE_MS * 2 ** Math.min(this.reconnectAttempt, 4)
		);
		this.reconnectAttempt += 1;
		this.reconnectTimer = window.setTimeout(() => {
			this.reconnectTimer = null;
			this.connect();
		}, delay);
	}

	private send(message: ClientMessage): boolean {
		const socket = this.socket;
		if (!socket || !this.isOpen()) return false;
		try {
			socket.send(JSON.stringify(message));
			return true;
		} catch {
			return false;
		}
	}

	private isOpen(): boolean {
		return (
			!this.destroyed &&
			!this.fatal &&
			this.welcomed &&
			this.socket !== null &&
			this.socket.readyState === WebSocket.OPEN
		);
	}

	private startPing(): void {
		this.stopPing();
		this.pingTimer = window.setInterval(() => {
			this.send({ type: 'ping' });
		}, PING_INTERVAL_MS);
	}

	private stopPing(): void {
		if (this.pingTimer !== null) {
			window.clearInterval(this.pingTimer);
			this.pingTimer = null;
		}
	}

	private handleRawMessage(data: unknown): void {
		if (typeof data !== 'string') {
			this.showServerError('Received an unreadable message from the server.');
			return;
		}
		const parsed = parseServerMessage(data);
		if (!parsed.ok) {
			this.showServerError('Received an invalid message from the server.');
			return;
		}
		this.handleMessage(parsed.value);
	}

	private handleMessage(message: ServerMessage): void {
		switch (message.type) {
			case 'welcome': {
				if (message.protocol !== PROTOCOL_VERSION) {
					this.failProtocol(message.protocol);
					return;
				}
				this.welcomed = true;
				this.reconnectAttempt = 0;
				storeToken(message.token);
				this.applySnapshot(message.snapshot);
				this.clearServerError();
				this.status = 'online';
				this.tryJoinPendingRoom(message.snapshot);
				break;
			}
			case 'snapshot': {
				this.applySnapshot(message.snapshot);
				this.clearServerError();
				break;
			}
			case 'stroke': {
				this.handleStroke(message.event);
				break;
			}
			case 'error': {
				if (message.code === 'room_unavailable') {
					this.pendingRoomId = null;
					this.roomUnavailable = true;
				}
				this.showServerError(message.message);
				break;
			}
			case 'pong': {
				break;
			}
		}
	}

	private tryJoinPendingRoom(snapshot: Snapshot): void {
		const pending = this.pendingRoomId;
		if (pending === null) return;
		if (snapshot.match !== null && !isTerminalMatch(snapshot.match)) {
			this.pendingRoomId = null;
			return;
		}
		if (snapshot.self.inviteRoomId === pending) {
			this.pendingRoomId = null;
			return;
		}
		if (!isRoomId(pending)) {
			this.pendingRoomId = null;
			this.roomUnavailable = true;
			return;
		}
		this.send({ type: 'room_join', roomId: pending });
	}

	private applySnapshot(snapshot: Snapshot): void {
		this.snapshot = snapshot;
		const match = snapshot.match;
		if (match !== null && !isTerminalMatch(match)) this.pendingRoomId = null;
		this.anchorServerNow = snapshot.serverNow;
		this.anchorReceivedAt = performance.now();
		this.anchorDeadline = match?.phaseDeadline ?? null;
		const startedAt = match?.phaseStartedAt ?? null;
		if (this.anchorDeadline !== null && startedAt !== null && this.anchorDeadline > startedAt) {
			this.anchorTotal = this.anchorDeadline - startedAt;
		} else {
			this.anchorTotal = match ? PHASE_DURATION_MS[match.phase] : null;
		}
		this.tick += 1;
		this.strokes.syncSnapshot(snapshot);
	}

	private handleStroke(event: StrokeEvent): void {
		const match = this.snapshot?.match;
		if (!match) return;
		const drawRound = roundForPhase(match.phase);
		if (drawRound === null) return;
		if (event.kind === 'start') {
			if (event.round !== drawRound) return;
			if (match.self.canDraw) return;
		}
		this.strokes.applyOpponentEvent(event);
	}

	private failProtocol(serverProtocol: number): void {
		this.fatal = true;
		this.welcomed = false;
		this.status = 'offline';
		this.fatalError = `This client speaks protocol v${PROTOCOL_VERSION}, but the server speaks v${serverProtocol}. Update whichever side is older, then reload.`;
		this.stopPing();
		if (this.reconnectTimer !== null) {
			window.clearTimeout(this.reconnectTimer);
			this.reconnectTimer = null;
		}
		const socket = this.socket;
		this.socket = null;
		if (socket) {
			try {
				socket.close(1002, 'protocol mismatch');
			} catch {
			}
		}
	}

	private showServerError(message: string): void {
		this.serverError = message;
		if (this.errorTimer !== null) window.clearTimeout(this.errorTimer);
		this.errorTimer = window.setTimeout(() => {
			this.errorTimer = null;
			this.serverError = null;
		}, ERROR_VISIBLE_MS);
	}

	private clearServerError(): void {
		if (this.errorTimer !== null) {
			window.clearTimeout(this.errorTimer);
			this.errorTimer = null;
		}
		this.serverError = null;
	}
}
