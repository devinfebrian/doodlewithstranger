const game = Bun.spawn(["bun", "server/index.ts"], {
	stdout: "inherit",
	stderr: "inherit",
	env: Bun.env
});

const app = Bun.spawn(["bun", "./build"], {
	stdout: "inherit",
	stderr: "inherit",
	env: Bun.env
});

async function shutdown(code: number): Promise<never> {
	try {
		game.kill();
	} catch {}
	try {
		app.kill();
	} catch {}
	process.exit(code);
}

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));

const gameExit = game.exited.then((exitCode) => shutdown(exitCode));
const appExit = app.exited.then((exitCode) => shutdown(exitCode));

await Promise.race([gameExit, appExit]);
