import { Database } from 'bun:sqlite';
import {
	appendFileSync,
	closeSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { join, resolve } from 'node:path';
import { checkDatabaseEvidence, type BrowserState } from './check-db.ts';
import { runDoctor } from './doctor.ts';

const ROOT = resolve(import.meta.dir, '../../../..');
const VERIFY_DIR = join(ROOT, '.verify');
const EVIDENCE_DIR = join(ROOT, 'test-artifacts', 'evidence');
const HOST = '127.0.0.1';
const GAME_PORT = 8787;
const APP_PORT = 4173;
const GAME_URL = `http://${HOST}:${GAME_PORT}`;
const APP_URL = `http://${HOST}:${APP_PORT}`;
const ISOLATED_DB_PATH = join(VERIFY_DIR, 'doodle-verify.db');
const EVIDENCE_DB_PATH = join(EVIDENCE_DIR, 'doodle-verification.db');
const BROWSER_STATE_PATH = join(EVIDENCE_DIR, 'browser-state.json');
const LOCAL_DATA_DB_PATH = join(ROOT, 'data', 'doodle.db');
const REQUIRED_SCREENSHOTS = [
	'01-matched-a.png',
	'01-matched-b.png',
	'02-scribble-active.png',
	'02-scribble-locked.png',
	'03-draw-active.png',
	'03-draw-live-watch.png',
	'04-reconnected-draw.png',
	'05-watcher-reconnected.png',
	'06-round1-submitted-finisher.png',
	'06-round1-submitted-scribbler.png',
	'07-round1-reveal-a.png',
	'07-round1-reveal-b.png',
	'08-round2-draw-finisher.png',
	'08-round2-draw-scribbler.png',
	'09-round2-reveal-a.png',
	'09-round2-reveal-b.png',
	'10-complete-a.png',
	'10-complete-b.png',
	'11-play-again-a.png',
	'11-play-again-b.png',
	'12-nobet-submitted-finisher.png',
	'12-nobet-waiting-scribbler.png',
	'13-nobet-reveal-a.png',
	'13-nobet-reveal-b.png',
	'14-clip-page.png'
];
const REQUIRED_EVIDENCE = [...REQUIRED_SCREENSHOTS, 'browser-state.json', 'doodle-verification.db'];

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
	log('driving Playwright two-context proof (real timings, full match + replay no_bet)');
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

function localDataSnapshot(): string {
	if (!existsSync(LOCAL_DATA_DB_PATH)) return 'absent';
	const stat = statSync(LOCAL_DATA_DB_PATH);
	return `${stat.size}:${stat.mtimeMs}`;
}

function checkpointAndCopyDatabase(): void {
	if (!existsSync(ISOLATED_DB_PATH)) {
		throw new Error(`isolated database missing after server stop: ${ISOLATED_DB_PATH}`);
	}
	const db = new Database(ISOLATED_DB_PATH);
	try {
		const checkpoint = db.query('PRAGMA wal_checkpoint(TRUNCATE)').get();
		log(`isolated database checkpoint: ${JSON.stringify(checkpoint)}`);
	} finally {
		db.close();
	}
	mkdirSync(EVIDENCE_DIR, { recursive: true });
	for (const suffix of ['', '-wal', '-shm']) {
		rmSync(`${EVIDENCE_DB_PATH}${suffix}`, { force: true });
	}
	copyFileSync(ISOLATED_DB_PATH, EVIDENCE_DB_PATH);
	for (const suffix of ['-wal', '-shm']) {
		rmSync(`${EVIDENCE_DB_PATH}${suffix}`, { force: true });
	}
	log(`copied checkpointed database to ${EVIDENCE_DB_PATH}`);
}

function checkEvidence(): string[] {
	if (!existsSync(EVIDENCE_DIR)) throw new Error(`evidence directory missing: ${EVIDENCE_DIR}`);
	const present = readdirSync(EVIDENCE_DIR)
		.filter((name) => REQUIRED_EVIDENCE.includes(name))
		.sort();
	const missing = REQUIRED_EVIDENCE.filter((name) => !present.includes(name));
	if (missing.length > 0) throw new Error(`missing evidence: ${missing.join(', ')}`);
	for (const name of REQUIRED_EVIDENCE) {
		const size = statSync(join(EVIDENCE_DIR, name)).size;
		if (size <= 0) throw new Error(`evidence file is empty: ${name}`);
	}
	const imageBytes = REQUIRED_SCREENSHOTS.reduce((sum, name) => {
		return sum + statSync(join(EVIDENCE_DIR, name)).size;
	}, 0);
	if (imageBytes < 150_000) throw new Error(`evidence images look empty (${imageBytes} bytes)`);
	try {
		JSON.parse(readFileSync(BROWSER_STATE_PATH, 'utf8'));
	} catch (error) {
		throw new Error(
			`browser state JSON is invalid: ${error instanceof Error ? error.message : String(error)}`
		);
	}
	return present;
}

function checkServerLogHygiene(): void {
	const serverLog = readFileSync(gameLogPath, 'utf8');
	const state = JSON.parse(readFileSync(BROWSER_STATE_PATH, 'utf8')) as BrowserState;
	const secrets: Array<[string, string]> = [];
	for (const [matchKey, match] of Object.entries({ match1: state.match1, match2: state.match2 })) {
		for (const [contextKey, context] of Object.entries(match.contexts)) {
			secrets.push([`token ${matchKey}.${contextKey}`, context.token]);
			secrets.push([`alias ${matchKey}.${contextKey}`, context.alias]);
		}
		const rounds =
			matchKey === 'match1' ? [match.round1, state.match1.round2] : [state.match2.round1];
		rounds.forEach((round, index) => {
			secrets.push([`label ${matchKey}.round${index + 1}`, round.label]);
			if (round.guess) secrets.push([`guess ${matchKey}.round${index + 1}`, round.guess]);
		});
	}
	const leaks = secrets.filter(([, value]) => value.length > 0 && serverLog.includes(value));
	if (leaks.length > 0) {
		throw new Error(`server log leaks: ${leaks.map(([name]) => name).join(', ')}`);
	}
	log('server log hygiene ok: no tokens, aliases, labels, or guesses');
}

mkdirSync(VERIFY_DIR, { recursive: true });
mkdirSync(EVIDENCE_DIR, { recursive: true });
writeFileSync(logPath, '');
for (const suffix of ['', '-wal', '-shm']) {
	rmSync(`${ISOLATED_DB_PATH}${suffix}`, { force: true });
}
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

	const localDataBefore = localDataSnapshot();
	gameFd = openSync(gameLogPath, 'w');
	game = Bun.spawn(['bun', 'server/index.ts'], {
		cwd: ROOT,
		env: cleanEnv({
			DOODLE_PORT: String(GAME_PORT),
			DOODLE_HOST: HOST,
			DOODLE_ALLOWED_ORIGINS: APP_URL,
			DOODLE_DB_PATH: ISOLATED_DB_PATH
		}),
		stdout: gameFd,
		stderr: gameFd
	});
	log(`started game server pid ${game.pid} with isolated DB ${ISOLATED_DB_PATH}`);

	appFd = openSync(appLogPath, 'w');
	app = Bun.spawn(['bun', './build'], {
		cwd: ROOT,
		env: cleanEnv({
			PORT: String(APP_PORT),
			HOST,
			PUBLIC_GAME_WS_URL: `ws://${HOST}:${GAME_PORT}/ws`,
			DOODLE_DB_PATH: ISOLATED_DB_PATH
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

	await stop(app);
	app = null;
	await stop(game);
	game = null;
	log('stopped app and game servers after Playwright');

	const localDataAfter = localDataSnapshot();
	if (localDataAfter !== localDataBefore) {
		throw new Error(
			`local data/doodle.db changed during verification (${localDataBefore} -> ${localDataAfter})`
		);
	}
	log('local data/doodle.db untouched');

	checkpointAndCopyDatabase();
	const evidence = checkEvidence();
	log(`evidence present (${evidence.length} files): ${evidence.join(', ')}`);
	checkServerLogHygiene();
	const dbNotes = checkDatabaseEvidence(EVIDENCE_DB_PATH, BROWSER_STATE_PATH);
	for (const suffix of ['-wal', '-shm']) {
		rmSync(`${EVIDENCE_DB_PATH}${suffix}`, { force: true });
	}
	for (const note of dbNotes) log(`database check: ${note}`);
	log('database verification passed');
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
