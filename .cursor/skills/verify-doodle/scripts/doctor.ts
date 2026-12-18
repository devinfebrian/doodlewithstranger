const DEFAULT_GAME_URL = 'http://127.0.0.1:8787';
const DEFAULT_APP_URL = 'http://127.0.0.1:4173';
const TIMEOUT_MS = 2500;

export interface EndpointCheck {
	url: string;
	ok: boolean;
	status?: number;
	detail?: string;
	error?: string;
}

export interface DoctorResult {
	ok: boolean;
	game: EndpointCheck;
	app: EndpointCheck;
}

async function checkGame(): Promise<EndpointCheck> {
	const base = (process.env.DOODLE_GAME_URL ?? DEFAULT_GAME_URL).replace(/\/$/, '');
	const url = `${base}/health`;
	try {
		const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
		if (response.status !== 200) return { url, ok: false, status: response.status, error: 'Expected 200' };
		const body: unknown = await response.json();
		const valid =
			typeof body === 'object' &&
			body !== null &&
			'ok' in body &&
			body.ok === true &&
			'service' in body &&
			body.service === 'doodle-game';
		return valid
			? { url, ok: true, status: 200, detail: 'doodle-game health ok' }
			: { url, ok: false, status: 200, error: 'Health JSON is not the doodle-game service' };
	} catch (error) {
		return { url, ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

async function checkApp(): Promise<EndpointCheck> {
	const base = (process.env.DOODLE_APP_URL ?? DEFAULT_APP_URL).replace(/\/$/, '');
	const url = `${base}/`;
	try {
		const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
		if (response.status !== 200) return { url, ok: false, status: response.status, error: 'Expected 200' };
		const html = await response.text();
		const valid = html.includes('data-testid="game"') && html.includes('<title>Doodle');
		return valid
			? { url, ok: true, status: 200, detail: 'Doodle app shell rendered' }
			: { url, ok: false, status: 200, error: 'App HTML is missing the game shell or Doodle title' };
	} catch (error) {
		return { url, ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

export async function runDoctor(): Promise<DoctorResult> {
	const [game, app] = await Promise.all([checkGame(), checkApp()]);
	return { ok: game.ok && app.ok, game, app };
}

if (import.meta.main) {
	const result = await runDoctor();
	console.log(JSON.stringify(result, null, 2));
	process.exit(result.ok ? 0 : 1);
}
