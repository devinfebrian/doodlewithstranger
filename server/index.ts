import type { ServerWebSocket } from 'bun';
import {
	MAX_WS_HARD_PAYLOAD_BYTES,
	MAX_WS_PAYLOAD_BYTES,
	PROTOCOL_VERSION,
	parseClientMessage,
	type PlayerId,
	type ServerErrorCode,
	type ServerMessage
} from '../src/lib/protocol';
import { openMatchStore, resolveDatabasePath } from './db';
import { GameEngine, type Effect } from './engine';

const HELLO_TIMEOUT_MS = 5000;
const DEFAULT_PORT = 8788;
const DEFAULT_HOST = '127.0.0.1';

interface SocketState {
	playerId: PlayerId | null;
	helloTimer: Timer | null;
	superseded: boolean;
}

function readPort(): number {
	const raw = process.env.DOODLE_PORT;
	if (raw === undefined || raw.trim() === '') return DEFAULT_PORT;
	const parsed = Number(raw);
	return Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535 ? parsed : DEFAULT_PORT;
}

function readAllowedOrigins(): Set<string> | null {
	const raw = process.env.DOODLE_ALLOWED_ORIGINS;
	if (raw === undefined || raw.trim() === '') return null;
	const origins = raw
		.split(',')
		.map((origin) => origin.trim())
		.filter((origin) => origin.length > 0);
	return new Set(origins);
}

const allowedOrigins = readAllowedOrigins();

function isOriginAllowed(origin: string | null): boolean {
	if (allowedOrigins !== null) return origin !== null && allowedOrigins.has(origin);
	if (origin === null || origin === '') return true;
	let parsed: URL;
	try {
		parsed = new URL(origin);
	} catch {
		return false;
	}
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
	return (
		parsed.hostname === 'localhost' ||
		parsed.hostname === '127.0.0.1' ||
		parsed.hostname === '[::1]'
	);
}

const host = process.env.DOODLE_HOST?.trim() || DEFAULT_HOST;
const port = readPort();

const repository = openMatchStore(resolveDatabasePath());
const engine = new GameEngine({ repository });
engine.recover(Date.now());
const playerSockets = new Map<PlayerId, ServerWebSocket<SocketState>>();
const allSockets = new Set<ServerWebSocket<SocketState>>();
let timer: Timer | null = null;
let stopping = false;

function sendMessage(ws: ServerWebSocket<SocketState>, message: ServerMessage): void {
	try {
		ws.send(JSON.stringify(message));
	} catch {
		console.error('Failed to send WebSocket message');
	}
}

function sendError(
	ws: ServerWebSocket<SocketState>,
	code: ServerErrorCode,
	message: string
): void {
	sendMessage(ws, { type: 'error', code, message });
}

function deliver(effects: Effect[]): void {
	for (const effect of effects) {
		const ws = playerSockets.get(effect.target);
		if (ws) sendMessage(ws, effect.message);
	}
}

function scheduleTimer(): void {
	if (timer !== null) {
		clearTimeout(timer);
		timer = null;
	}
	if (stopping) return;
	const deadline = engine.nextDeadline();
	if (deadline === null) return;
	const delay = Math.max(0, deadline - Date.now());
	timer = setTimeout(() => {
		timer = null;
		if (stopping) return;
		try {
			deliver(engine.tick(Date.now()));
		} finally {
			scheduleTimer();
		}
	}, delay);
}

function handleMessage(ws: ServerWebSocket<SocketState>, raw: string | Buffer): void {
	if (ws.data.superseded) return;
	const payloadBytes = typeof raw === 'string' ? Buffer.byteLength(raw, 'utf8') : raw.length;
	if (payloadBytes > MAX_WS_PAYLOAD_BYTES) {
		sendError(ws, 'bad_message', 'Message too large');
		return;
	}
	if (typeof raw !== 'string') {
		sendError(ws, 'bad_message', 'Messages must be JSON text');
		return;
	}
	const parsed = parseClientMessage(raw);
	if (!parsed.ok) {
		sendError(ws, 'bad_message', 'Invalid message');
		return;
	}
	const message = parsed.value;
	const playerId = ws.data.playerId;

	if (playerId === null) {
		if (message.type !== 'hello') {
			sendError(ws, 'not_authenticated', 'Send hello first');
			return;
		}
		if (ws.data.helloTimer !== null) {
			clearTimeout(ws.data.helloTimer);
			ws.data.helloTimer = null;
		}
		const connection = engine.connect(message.token, Date.now());
		const previous = playerSockets.get(connection.playerId);
		ws.data.playerId = connection.playerId;
		playerSockets.set(connection.playerId, ws);
		if (previous && previous !== ws) {
			previous.data.superseded = true;
			previous.data.playerId = null;
			previous.close(4001, 'superseded');
		}
		sendMessage(ws, {
			type: 'welcome',
			protocol: PROTOCOL_VERSION,
			token: connection.token,
			snapshot: connection.snapshot
		});
		deliver(connection.effects);
		scheduleTimer();
		return;
	}

	if (playerSockets.get(playerId) !== ws) return;

	if (message.type === 'hello') {
		sendError(ws, 'bad_message', 'Already authenticated');
		return;
	}
	if (message.type === 'ping') {
		sendMessage(ws, { type: 'pong' });
		return;
	}

	deliver(engine.handle(playerId, message, Date.now()));
	scheduleTimer();
}

const server = Bun.serve<SocketState>({
	port,
	hostname: host,
	fetch(req, srv) {
		const url = new URL(req.url);
		if (req.method === 'GET' && url.pathname === '/health') {
			return Response.json({ ok: true, service: 'doodle-game', now: Date.now() });
		}
		if (req.method === 'GET' && url.pathname === '/metrics') {
			return Response.json({ ok: true, ...repository.metrics() });
		}
		if (url.pathname === '/ws') {
			if (!isOriginAllowed(req.headers.get('origin'))) {
				return new Response('Forbidden', { status: 403 });
			}
			const upgraded = srv.upgrade(req, {
				data: { playerId: null, helloTimer: null, superseded: false }
			});
			if (upgraded) return undefined;
			return new Response('Upgrade failed', { status: 400 });
		}
		return new Response('Not found', { status: 404 });
	},
	websocket: {
		maxPayloadLength: MAX_WS_HARD_PAYLOAD_BYTES,
		idleTimeout: 0,
		open(ws) {
			allSockets.add(ws);
			ws.data.helloTimer = setTimeout(() => {
				ws.data.helloTimer = null;
				if (ws.data.playerId !== null || ws.data.superseded) return;
				sendError(ws, 'not_authenticated', 'Hello timeout');
				ws.close(4000, 'hello timeout');
			}, HELLO_TIMEOUT_MS);
		},
		message(ws, raw) {
			handleMessage(ws, raw);
		},
		close(ws) {
			allSockets.delete(ws);
			if (ws.data.helloTimer !== null) {
				clearTimeout(ws.data.helloTimer);
				ws.data.helloTimer = null;
			}
			const playerId = ws.data.playerId;
			ws.data.playerId = null;
			if (playerId === null) return;
			if (playerSockets.get(playerId) !== ws) return;
			playerSockets.delete(playerId);
			if (stopping) return;
			deliver(engine.disconnect(playerId, Date.now()));
			scheduleTimer();
		},
		error() {
			console.error('WebSocket error');
		}
	},
	error() {
		console.error('Request error');
		return new Response('Internal Server Error', { status: 500 });
	}
});

console.log(`doodle game server listening on http://${server.hostname ?? host}:${server.port ?? port}`);
scheduleTimer();

function shutdown(): void {
	if (stopping) return;
	stopping = true;
	if (timer !== null) {
		clearTimeout(timer);
		timer = null;
	}
	for (const ws of allSockets) {
		if (ws.data.helloTimer !== null) {
			clearTimeout(ws.data.helloTimer);
			ws.data.helloTimer = null;
		}
		ws.close(1001, 'server shutting down');
	}
	const finish = (code: number): void => {
		try {
			repository.close();
		} catch {
		} finally {
			process.exit(code);
		}
	};
	void server.stop(true).then(
		() => finish(0),
		() => finish(1)
	);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
