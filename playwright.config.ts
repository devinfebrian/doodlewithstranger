import { defineConfig } from '@playwright/test';

const APP_PORT = 4173;
const GAME_PORT = 8797;
const HOST = '127.0.0.1';
const reuseExistingServer = process.env.DOODLE_REUSE_SERVERS === '1';

export default defineConfig({
	testDir: './e2e',
	outputDir: 'test-artifacts',
	testMatch: '**/*.e2e.ts',
	fullyParallel: false,
	workers: 1,
	timeout: 300_000,
	expect: { timeout: 10_000 },
	reporter: [['list']],
	use: {
		baseURL: `http://${HOST}:${APP_PORT}`,
		trace: 'retain-on-failure',
		screenshot: 'only-on-failure',
		video: 'retain-on-failure'
	},
	webServer: [
		{
			command: 'bun --bun run server',
			env: {
				DOODLE_PORT: String(GAME_PORT),
				DOODLE_HOST: HOST,
				DOODLE_ALLOWED_ORIGINS: `http://${HOST}:${APP_PORT}`,
				DOODLE_DB_PATH: '.verify/doodle-verify.db'
			},
			url: `http://${HOST}:${GAME_PORT}/health`,
			reuseExistingServer,
			timeout: 30_000
		},
		{
			command: 'bun --bun run build && bun ./build',
			env: {
				PORT: String(APP_PORT),
				HOST,
				PUBLIC_GAME_WS_URL: `ws://${HOST}:${GAME_PORT}/ws`,
				DOODLE_DB_PATH: '.verify/doodle-verify.db'
			},
			url: `http://${HOST}:${APP_PORT}`,
			reuseExistingServer,
			timeout: 120_000
		}
	]
});
