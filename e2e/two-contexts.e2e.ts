import { expect, test, type Page } from '@playwright/test';

const MOBILE_VIEWPORT = { width: 390, height: 844 };

async function nonBackgroundPixels(page: Page): Promise<number> {
	return page.locator('[data-testid="drawing-canvas"]').evaluate((element) => {
		const canvas = element as HTMLCanvasElement;
		const context = canvas.getContext('2d');
		if (!context) return 0;
		const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
		const background = [data[0], data[1], data[2]];
		let count = 0;
		for (let index = 0; index < data.length; index += 4) {
			const distance =
				Math.abs(data[index] - background[0]) +
				Math.abs(data[index + 1] - background[1]) +
				Math.abs(data[index + 2] - background[2]);
			if (distance > 45) count += 1;
		}
		return count;
	});
}

async function dragOnCanvas(page: Page, points: Array<[number, number]>): Promise<void> {
	const canvas = page.locator('[data-testid="drawing-canvas"]');
	const box = await canvas.boundingBox();
	if (!box) throw new Error('Drawing canvas is not visible');
	const [first, ...rest] = points;
	await page.mouse.move(box.x + box.width * first[0], box.y + box.height * first[1]);
	await page.mouse.down();
	for (const [x, y] of rest) {
		await page.mouse.move(box.x + box.width * x, box.y + box.height * y, { steps: 8 });
	}
	await page.mouse.up();
}

async function drawScribble(page: Page): Promise<void> {
	await dragOnCanvas(page, [
		[0.28, 0.32],
		[0.34, 0.68],
		[0.44, 0.42],
		[0.54, 0.7],
		[0.62, 0.36],
		[0.7, 0.62]
	]);
}

async function drawFinishStroke(page: Page): Promise<void> {
	await dragOnCanvas(page, [
		[0.22, 0.74],
		[0.4, 0.56],
		[0.58, 0.76],
		[0.76, 0.5]
	]);
}

test('two isolated browser contexts queue, match, draw live, stay locked, and reconnect', async ({
	browser
}) => {
	const contextA = await browser.newContext({ viewport: MOBILE_VIEWPORT });
	const contextB = await browser.newContext({ viewport: MOBILE_VIEWPORT });
	const pageA = await contextA.newPage();
	const pageB = await contextB.newPage();

	try {
		await Promise.all([pageA.goto('/'), pageB.goto('/')]);

		const gameA = pageA.getByTestId('game');
		const gameB = pageB.getByTestId('game');
		await expect(gameA).toHaveAttribute('data-connection', 'online');
		await expect(gameB).toHaveAttribute('data-connection', 'online');

		for (const page of [pageA, pageB]) {
			expect(await page.locator('input, textarea, [contenteditable="true"]').count()).toBe(0);
			const horizontalOverflow = await page.evaluate(
				() => document.documentElement.scrollWidth > window.innerWidth + 1
			);
			expect(horizontalOverflow).toBe(false);
		}

		await pageA.getByTestId('queue-button').click();
		await expect(pageA.getByTestId('cancel-queue-button')).toBeVisible();
		await expect(gameA).toHaveAttribute('data-phase', 'idle');

		await pageB.getByTestId('queue-button').click();
		await expect(gameA).toHaveAttribute('data-phase', 'matched');
		await expect(gameB).toHaveAttribute('data-phase', 'matched');

		const aliasA = (await pageA.getByTestId('alias-you').innerText()).trim();
		const aliasB = (await pageB.getByTestId('alias-you').innerText()).trim();
		expect(aliasA.length).toBeGreaterThan(0);
		expect(aliasB.length).toBeGreaterThan(0);
		expect(aliasA).not.toBe(aliasB);
		await expect(pageA.getByTestId('alias-opponent')).toHaveText(aliasB);
		await expect(pageB.getByTestId('alias-opponent')).toHaveText(aliasA);

		const categoryA = (await pageA.getByTestId('category').innerText()).trim().toLowerCase();
		const categoryB = (await pageB.getByTestId('category').innerText()).trim().toLowerCase();
		expect(categoryA.length).toBeGreaterThan(0);
		expect(categoryA).toBe(categoryB);

		const roleA = (await pageA.getByTestId('role-badge').innerText()).trim().toLowerCase();
		const roleB = (await pageB.getByTestId('role-badge').innerText()).trim().toLowerCase();
		expect(roleA).not.toBe(roleB);
		const aIsScribbler = roleA.includes('scribbl');
		const pageScribbler = aIsScribbler ? pageA : pageB;
		const pageFinisher = aIsScribbler ? pageB : pageA;
		const gameScribbler = aIsScribbler ? gameA : gameB;
		const gameFinisher = aIsScribbler ? gameB : gameA;
		const scribblerAlias = aIsScribbler ? aliasA : aliasB;
		const finisherAlias = aIsScribbler ? aliasB : aliasA;
		const evidence = (name: string) => `test-artifacts/evidence/${name}.png`;
		await Promise.all([
			pageA.screenshot({ path: evidence('01-matched-a'), fullPage: true }),
			pageB.screenshot({ path: evidence('01-matched-b'), fullPage: true })
		]);

		await expect(gameScribbler).toHaveAttribute('data-phase', 'round1_scribble', {
			timeout: 8_000
		});
		await expect(gameFinisher).toHaveAttribute('data-phase', 'round1_scribble');

		const scribblerCanvas = pageScribbler.getByTestId('drawing-canvas');
		const finisherCanvas = pageFinisher.getByTestId('drawing-canvas');
		await expect(scribblerCanvas).toHaveAttribute('data-can-draw', 'true');
		await expect(finisherCanvas).toHaveAttribute('data-can-draw', 'false');

		const blankScribbler = await nonBackgroundPixels(pageScribbler);
		const blankFinisher = await nonBackgroundPixels(pageFinisher);

		await drawScribble(pageScribbler);
		await expect
			.poll(() => nonBackgroundPixels(pageScribbler), { timeout: 3_000 })
			.toBeGreaterThan(blankScribbler + 500);

		await expect
			.poll(() => nonBackgroundPixels(pageFinisher), { timeout: 1_000 })
			.toBeLessThan(blankFinisher + 100);
		await Promise.all([
			pageScribbler.screenshot({ path: evidence('02-scribble-active'), fullPage: true }),
			pageFinisher.screenshot({ path: evidence('02-scribble-locked'), fullPage: true })
		]);

		await dragOnCanvas(pageFinisher, [
			[0.2, 0.2],
			[0.8, 0.8]
		]);
		await pageFinisher.waitForTimeout(300);
		expect(await nonBackgroundPixels(pageFinisher)).toBeLessThan(blankFinisher + 100);

		await expect(gameScribbler).toHaveAttribute('data-phase', 'round1_draw', { timeout: 22_000 });
		await expect(gameFinisher).toHaveAttribute('data-phase', 'round1_draw');

		await expect(scribblerCanvas).toHaveAttribute('data-can-draw', 'false');
		await expect(finisherCanvas).toHaveAttribute('data-can-draw', 'true');

		const drawStartScribbler = await nonBackgroundPixels(pageScribbler);
		const drawStartFinisher = await nonBackgroundPixels(pageFinisher);
		expect(drawStartScribbler).toBeGreaterThan(blankScribbler + 500);
		expect(drawStartFinisher).toBeGreaterThan(blankFinisher + 500);

		const countdownBefore = Number.parseInt(
			(await pageFinisher.getByTestId('countdown').innerText()).replace(/\D/g, ''),
			10
		);
		expect(countdownBefore).toBeGreaterThan(30);
		await pageFinisher.waitForTimeout(1_300);
		const countdownAfter = Number.parseInt(
			(await pageFinisher.getByTestId('countdown').innerText()).replace(/\D/g, ''),
			10
		);
		expect(countdownAfter).toBeLessThan(countdownBefore);

		await drawFinishStroke(pageFinisher);
		await expect
			.poll(() => nonBackgroundPixels(pageFinisher), { timeout: 3_000 })
			.toBeGreaterThan(drawStartFinisher + 400);
		await expect
			.poll(() => nonBackgroundPixels(pageScribbler), { timeout: 3_000 })
			.toBeGreaterThan(drawStartScribbler + 400);
		await Promise.all([
			pageFinisher.screenshot({ path: evidence('03-draw-active'), fullPage: true }),
			pageScribbler.screenshot({ path: evidence('03-draw-live-watch'), fullPage: true })
		]);

		const lockedBefore = await nonBackgroundPixels(pageScribbler);
		await dragOnCanvas(pageScribbler, [
			[0.15, 0.85],
			[0.85, 0.15]
		]);
		await pageScribbler.waitForTimeout(300);
		const lockedAfter = await nonBackgroundPixels(pageScribbler);
		expect(Math.abs(lockedAfter - lockedBefore)).toBeLessThanOrEqual(20);

		const beforeReload = await nonBackgroundPixels(pageFinisher);
		await pageFinisher.reload();
		await expect(gameFinisher).toHaveAttribute('data-connection', 'online', { timeout: 8_000 });
		await expect(gameFinisher).toHaveAttribute('data-phase', 'round1_draw');
		await expect(pageFinisher.getByTestId('alias-you')).toHaveText(finisherAlias);
		await expect(pageFinisher.getByTestId('alias-opponent')).toHaveText(scribblerAlias);
		await expect(finisherCanvas).toHaveAttribute('data-can-draw', 'true');
		await pageFinisher.screenshot({ path: evidence('04-reconnected-draw'), fullPage: true });

		const afterReload = await nonBackgroundPixels(pageFinisher);
		expect(afterReload).toBeGreaterThanOrEqual(beforeReload - 200);
		expect(afterReload).toBeGreaterThan(blankFinisher + 500);

		const scribblerBeforeResume = await nonBackgroundPixels(pageScribbler);
		const finisherBeforeResume = await nonBackgroundPixels(pageFinisher);
		await dragOnCanvas(pageFinisher, [
			[0.5, 0.18],
			[0.66, 0.3],
			[0.58, 0.46]
		]);
		await expect
			.poll(() => nonBackgroundPixels(pageFinisher), { timeout: 3_000 })
			.toBeGreaterThan(finisherBeforeResume + 200);
		await expect
			.poll(() => nonBackgroundPixels(pageScribbler), { timeout: 3_000 })
			.toBeGreaterThan(scribblerBeforeResume + 200);

		const finisherBox = await finisherCanvas.boundingBox();
		if (!finisherBox) throw new Error('Finisher canvas disappeared before mid-stroke reconnect');
		const at = (x: number, y: number) => ({
			x: finisherBox.x + finisherBox.width * x,
			y: finisherBox.y + finisherBox.height * y
		});
		const start = at(0.1, 0.1);
		const mid = at(0.42, 0.1);
		await pageFinisher.mouse.move(start.x, start.y);
		await pageFinisher.mouse.down();
		await pageFinisher.mouse.move(at(0.28, 0.1).x, at(0.28, 0.1).y, { steps: 10 });
		await pageFinisher.mouse.move(mid.x, mid.y, { steps: 10 });
		await expect
			.poll(() => nonBackgroundPixels(pageScribbler), { timeout: 3_000 })
			.toBeGreaterThan(scribblerBeforeResume + 400);

		await pageScribbler.reload();
		await expect(gameScribbler).toHaveAttribute('data-connection', 'online', { timeout: 8_000 });
		await expect(gameScribbler).toHaveAttribute('data-phase', 'round1_draw');
		await expect(pageScribbler.getByTestId('alias-you')).toHaveText(scribblerAlias);
		await expect(pageScribbler.getByTestId('alias-opponent')).toHaveText(finisherAlias);
		await expect(scribblerCanvas).toHaveAttribute('data-can-draw', 'false');
		await pageScribbler.screenshot({ path: evidence('05-watcher-reconnected'), fullPage: true });

		const watcherAfterReconnect = await nonBackgroundPixels(pageScribbler);
		expect(watcherAfterReconnect).toBeGreaterThan(blankScribbler + 500);

		await pageFinisher.mouse.move(at(0.58, 0.1).x, at(0.58, 0.1).y, { steps: 10 });
		await pageFinisher.mouse.move(at(0.74, 0.1).x, at(0.74, 0.1).y, { steps: 10 });
		await pageFinisher.mouse.up();
		await expect
			.poll(() => nonBackgroundPixels(pageScribbler), { timeout: 3_000 })
			.toBeGreaterThan(watcherAfterReconnect + 200);
	} finally {
		await contextA.close();
		await contextB.close();
	}
});
