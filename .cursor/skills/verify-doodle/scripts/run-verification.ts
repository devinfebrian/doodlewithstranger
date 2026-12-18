import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runDoctor } from './doctor.ts';

const ROOT = resolve(import.meta.dir, '../../../..');
const VERIFY_DIR = join(ROOT, '.verify');
const EVIDENCE_DIR = join(ROOT, 'test-artifacts', 'evidence');
const HOST = '127.0.0.1';
const GAME_PORT = 8787;
const APP_PORT = 4173;
const GAME_URL = `http://${HOST}:${GAME_PORT}`;
const APP_URL = `http://${HOST}:${APP_PORT}`;
const REQUIRED_EVIDENCE = [
	'01-matched-a.png',
	'01-matched-b.png',
	'02-scribble-active.png',
	'02-scribble-locked.png',
	'03-draw-active.png',
	'03-draw-live-watch.png',
	'04-reconnected-draw.png',
	'05-watcher-reconnected.png'
];

type Child = Bun.Subprocess;

const logPath = join(VERIFY_DIR, 'run.log');
const gameLogPath = join(VERIFY_DIR, 'server.log');
const appLogPath = join(VERIFY_DIR, 'app.log');

function log(message: string): void {
	const line = `[verify ${new Date().toISOString()}] ${message}`;
	console.log(line);
	appendFileSync(logPath, `${line}\n`);
}

function cleanEnv(extra: Record<string, string> = {}): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined && key !== 'BUN_OPTIONS') env[key] = value;
	}
	return { ...env, ...extra };
}

async function reachable(url: string): Promise<boolean> {
	try {
		const response = await fetch(url, { signal: AbortSignal.timeout(800) });
		return response.ok;
	} catch {
		return false;
	}
}

async function stop(child: Child | null): Promise<void> {
	if (!child) return;
	if (child.exitCode !== null) return;
	child.kill();
	const exited = await Promise.race([
		child.exited.then(() => true),
		Bun.sleep(3000).then(() => false)
	]);
	if (!exited) {
		child.kill('SIGKILL');
		await child.exited.catch(() => undefined);
	}
}

async function runBuild(): Promise<void> {
	log('building app with bun --bun run build');
	const build = Bun.spawn(['bun', '--bun', 'run', 'build'], {
		cwd: ROOT,
		env: cleanEnv(),
		stdout: 'pipe',
		stderr: 'pipe'
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(build.stdout).text(),
		new Response(build.stderr).text(),
		build.exited
	]);
	appendFileSync(logPath, `--- build stdout ---\n${stdout}\n--- build stderr ---\n${stderr}\n`);
	if (code !== 0) throw new Error(`build failed with exit code ${code}`);
	log('build finished');
}

async function waitReady(game: Child, app: Child): Promise<void> {
	const deadline = Date.now() + 30_000;
	while (Date.now() < deadline) {
		if (game.exitCode !== null) throw new Error(`game server exited early with code ${game.exitCode}`);
		if (app.exitCode !== null) throw new Error(`app server exited early with code ${app.exitCode}`);
		const [gameOk, appOk] = await Promise.all([
			reachable(`${GAME_URL}/health`),
			reachable(`${APP_URL}/`)
		]);
		if (gameOk && appOk) {
			log(`ready: game ${GAME_URL}, app ${APP_URL}`);
			return;
		}
		await Bun.sleep(200);
	}
	throw new Error('servers did not become ready within 30s');
}

async function runPlaywright(): Promise<number> {
	log('driving Playwright two-context proof');
	const child = Bun.spawn(
		['bunx', 'playwright', 'test', 'e2e/two-contexts.e2e.ts', '--reporter=list'],
		{
			cwd: ROOT,
			env: cleanEnv({ DOODLE_REUSE_SERVERS: '1' }),
			stdout: 'inherit',
			stderr: 'inherit'
		}
	);
	const code = await child.exited;
	log(`Playwright finished with exit code ${code}`);
	return code;
}

function checkEvidence(): string[] {
	if (!existsSync(EVIDENCE_DIR)) throw new Error(`evidence directory missing: ${EVIDENCE_DIR}`);
	const present = readdirSync(EVIDENCE_DIR).filter((name) => name.endsWith('.png')).sort();
	const missing = REQUIRED_EVIDENCE.filter((name) => !present.includes(name));
	if (missing.length > 0) throw new Error(`missing evidence: ${missing.join(', ')}`);
	const totalBytes = REQUIRED_EVIDENCE.reduce((sum, name) => {
		return sum + Bun.file(join(EVIDENCE_DIR, name)).size;
	}, 0);
	if (totalBytes < 50_000) throw new Error(`evidence images look empty (${totalBytes} bytes)`);
	return present;
}

mkdirSync(VERIFY_DIR, { recursive: true });
writeFileSync(logPath, '');
let gameFd: number | null = null;
let appFd: number | null = null;
let game: Child | null = null;
let app: Child | null = null;
let exitCode = 1;

try {
	if ((await reachable(`${GAME_URL}/health`)) || (await reachable(`${APP_URL}/`))) {
		throw new Error(
			`refusing to start: ${GAME_URL} or ${APP_URL} already responds; cleanup the previous instance first`
		);
	}
	await runBuild();

	gameFd = openSync(gameLogPath, 'w');
	game = Bun.spawn(['bun', 'server/index.ts'], {
		cwd: ROOT,
		env: cleanEnv({
			DOODLE_PORT: String(GAME_PORT),
			DOODLE_HOST: HOST,
			DOODLE_ALLOWED_ORIGINS: APP_URL
		}),
		stdout: gameFd,
		stderr: gameFd
	});
	log(`started game server pid ${game.pid}`);

	appFd = openSync(appLogPath, 'w');
	app = Bun.spawn(['bun', './build'], {
		cwd: ROOT,
		env: cleanEnv({
			PORT: String(APP_PORT),
			HOST,
			PUBLIC_GAME_WS_URL: `ws://${HOST}:${GAME_PORT}/ws`
		}),
		stdout: appFd,
		stderr: appFd
	});
	log(`started app server pid ${app.pid}`);

	await waitReady(game, app);

	const doctor = await runDoctor();
	log(`doctor: ${JSON.stringify(doctor)}`);
	if (!doctor.ok) throw new Error('doctor failed');

	const code = await runPlaywright();
	if (code !== 0) throw new Error(`Playwright failed with exit code ${code}`);

	const evidence = checkEvidence();
	log(`evidence present (${evidence.length} files): ${evidence.join(', ')}`);
	exitCode = 0;
	log('verification passed');
} catch (error) {
	log(`verification failed: ${error instanceof Error ? error.message : String(error)}`);
	log(`logs: ${logPath}, ${gameLogPath}, ${appLogPath}`);
} finally {
	await stop(app);
	await stop(game);
	if (appFd !== null) closeSync(appFd);
	if (gameFd !== null) closeSync(gameFd);
	if (exitCode === 0) log('cleanup finished; evidence kept');
	else log('cleanup finished');
}

process.exit(exitCode);
