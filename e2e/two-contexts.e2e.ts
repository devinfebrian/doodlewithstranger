import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';

const MOBILE_VIEWPORT = { width: 390, height: 844 };
const EVIDENCE_DIR = join('test-artifacts', 'evidence');

const OUTCOME_TEXT = {
	correct: 'Correct — the guess matched the label.',
	incorrect: 'Incorrect — the guess did not match the label.',
	no_label: 'No label submitted in time.',
	no_bet: 'No bet placed.'
} as const;

type Role = 'Scribbler' | 'Finisher';
type Outcome = keyof typeof OUTCOME_TEXT;

async function canvasPixels(locator: Locator): Promise<number> {
	return locator.evaluate((element) => {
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

function nonBackgroundPixels(page: Page): Promise<number> {
	return canvasPixels(page.locator('[data-testid="drawing-canvas"]'));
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

function evidencePath(name: string): string {
	return join(EVIDENCE_DIR, `${name}.png`);
}

async function screenshot(page: Page, name: string): Promise<void> {
	await page.screenshot({ path: evidencePath(name), fullPage: true });
}

async function roleName(page: Page): Promise<Role> {
	const raw = (await page.getByTestId('role-badge').innerText()).trim().toLowerCase();
	expect(raw.length).toBeGreaterThan(0);
	return raw.includes('scribbl') ? 'Scribbler' : 'Finisher';
}

async function readToken(page: Page): Promise<string> {
	const token = await page.evaluate(() => window.sessionStorage.getItem('doodle.reconnectToken'));
	if (!token) throw new Error('Missing reconnect token in sessionStorage');
	return token;
}

function extractWelcomePlayerId(raw: string): string | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (typeof parsed !== 'object' || parsed === null) return null;
	if (!('type' in parsed) || parsed.type !== 'welcome') return null;
	if (!('snapshot' in parsed)) return null;
	const snapshot = parsed.snapshot;
	if (typeof snapshot !== 'object' || snapshot === null) return null;
	if (!('self' in snapshot)) return null;
	const self = snapshot.self;
	if (typeof self !== 'object' || self === null) return null;
	if (!('playerId' in self) || typeof self.playerId !== 'string') return null;
	return self.playerId;
}

function capturePlayerId(page: Page): Promise<string> {
	const { promise, resolve, reject } = Promise.withResolvers<string>();
	let settled = false;
	const timer = setTimeout(() => {
		if (settled) return;
		settled = true;
		reject(new Error('Timed out waiting for welcome player id'));
	}, 15_000);
	page.on('websocket', (socket) => {
		socket.on('framereceived', (event) => {
			if (settled) return;
			const raw = typeof event.payload === 'string' ? event.payload : event.payload.toString('utf8');
			const playerId = extractWelcomePlayerId(raw);
			if (playerId === null) return;
			settled = true;
			clearTimeout(timer);
			resolve(playerId);
		});
	});
	return promise;
}

function sha256Hex(value: string): string {
	return createHash('sha256').update(value).digest('hex');
}

async function expectNoTextEntry(page: Page): Promise<void> {
	expect(await page.locator('input, textarea, [contenteditable="true"]').count()).toBe(0);
}

async function bodyAndInputText(page: Page): Promise<string> {
	return page.evaluate(() => {
		const values = Array.from(document.querySelectorAll('input, textarea')).map((element) => {
			return (element as HTMLInputElement | HTMLTextAreaElement).value;
		});
		return `${document.body.textContent ?? ''}\n${values.join('\n')}`;
	});
}

async function expectReveal(
	page: Page,
	expected: {
		outcome: Outcome;
		label: string;
		guess: string;
		category: string;
		role: Role;
		blankBaseline?: number;
	}
): Promise<void> {
	const result = page.getByTestId('round-result');
	await expect(result).toBeVisible();
	await expect(result).toHaveAttribute('data-outcome', expected.outcome);
	expect(await page.getByTestId('reveal-label').textContent()).toBe(expected.label);
	expect(await page.getByTestId('reveal-guess').textContent()).toBe(expected.guess);
	expect((await page.getByTestId('reveal-category').textContent())?.trim().toLowerCase()).toBe(
		expected.category
	);
	expect((await page.getByTestId('reveal-outcome').textContent())?.trim()).toBe(
		OUTCOME_TEXT[expected.outcome]
	);
	expect((await page.getByTestId('reveal-role').textContent())?.trim()).toBe(
		`You were ${expected.role}`
	);
	await expect(page.getByTestId('drawing-canvas')).toBeVisible();
	if (expected.blankBaseline !== undefined) {
		expect(await nonBackgroundPixels(page)).toBeGreaterThan(expected.blankBaseline + 500);
	}
	await expectNoTextEntry(page);
}

test('two isolated browser contexts play a full match with labels, bets, reveal, results, replay, and no-bet', async ({
	browser
}) => {
	mkdirSync(EVIDENCE_DIR, { recursive: true });
	const contextA = await browser.newContext({ viewport: MOBILE_VIEWPORT });
	const contextB = await browser.newContext({ viewport: MOBILE_VIEWPORT });
	const pageA = await contextA.newPage();
	const pageB = await contextB.newPage();
	const playerIdAPromise = capturePlayerId(pageA);
	const playerIdBPromise = capturePlayerId(pageB);

	try {
		await Promise.all([pageA.goto('/'), pageB.goto('/')]);

		const gameA = pageA.getByTestId('game');
		const gameB = pageB.getByTestId('game');
		await expect(gameA).toHaveAttribute('data-connection', 'online');
		await expect(gameB).toHaveAttribute('data-connection', 'online');
		const playerIdA = await playerIdAPromise;
		const playerIdB = await playerIdBPromise;

		for (const page of [pageA, pageB]) {
			await expectNoTextEntry(page);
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

		const match1Id = await gameA.getAttribute('data-match-id');
		expect(match1Id).toBeTruthy();
		expect(await gameB.getAttribute('data-match-id')).toBe(match1Id);

		const aliasA = (await pageA.getByTestId('alias-you').innerText()).trim();
		const aliasB = (await pageB.getByTestId('alias-you').innerText()).trim();
		expect(aliasA.length).toBeGreaterThan(0);
		expect(aliasB.length).toBeGreaterThan(0);
		expect(aliasA).not.toBe(aliasB);
		await expect(pageA.getByTestId('alias-opponent')).toHaveText(aliasB);
		await expect(pageB.getByTestId('alias-opponent')).toHaveText(aliasA);

		const tokenA = await readToken(pageA);
		const tokenB = await readToken(pageB);
		expect(tokenA.length).toBeGreaterThan(0);
		expect(tokenB.length).toBeGreaterThan(0);

		const categoryA = (await pageA.getByTestId('category').innerText()).trim().toLowerCase();
		const categoryB = (await pageB.getByTestId('category').innerText()).trim().toLowerCase();
		expect(categoryA.length).toBeGreaterThan(0);
		expect(categoryA).toBe(categoryB);
		const category1 = categoryA;

		const role1A = await roleName(pageA);
		const role1B = await roleName(pageB);
		expect(role1A).not.toBe(role1B);
		const aIsScribbler = role1A === 'Scribbler';
		const pageScribbler = aIsScribbler ? pageA : pageB;
		const pageFinisher = aIsScribbler ? pageB : pageA;
		const gameScribbler = aIsScribbler ? gameA : gameB;
		const gameFinisher = aIsScribbler ? gameB : gameA;
		const scribblerAlias = aIsScribbler ? aliasA : aliasB;
		const finisherAlias = aIsScribbler ? aliasB : aliasA;
		await Promise.all([
			pageA.screenshot({ path: evidencePath('01-matched-a'), fullPage: true }),
			pageB.screenshot({ path: evidencePath('01-matched-b'), fullPage: true })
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
			pageScribbler.screenshot({ path: evidencePath('02-scribble-active'), fullPage: true }),
			pageFinisher.screenshot({ path: evidencePath('02-scribble-locked'), fullPage: true })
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
			pageFinisher.screenshot({ path: evidencePath('03-draw-active'), fullPage: true }),
			pageScribbler.screenshot({ path: evidencePath('03-draw-live-watch'), fullPage: true })
		]);

		await pageScribbler.waitForTimeout(300);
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
		await pageFinisher.screenshot({ path: evidencePath('04-reconnected-draw'), fullPage: true });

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
		await pageScribbler.screenshot({ path: evidencePath('05-watcher-reconnected'), fullPage: true });

		const watcherAfterReconnect = await nonBackgroundPixels(pageScribbler);
		expect(watcherAfterReconnect).toBeGreaterThan(blankScribbler + 500);

		await pageFinisher.mouse.move(at(0.58, 0.1).x, at(0.58, 0.1).y, { steps: 10 });
		await pageFinisher.mouse.move(at(0.74, 0.1).x, at(0.74, 0.1).y, { steps: 10 });
		await pageFinisher.mouse.up();
		await expect
			.poll(() => nonBackgroundPixels(pageScribbler), { timeout: 3_000 })
			.toBeGreaterThan(watcherAfterReconnect + 200);

		// Round 1 draw submissions: role-specific controls, privacy before reveal, normalization.
		await expect(gameScribbler).toHaveAttribute('data-phase', 'round1_draw');
		await expect(gameFinisher).toHaveAttribute('data-phase', 'round1_draw');

		const finisherLabelInput = pageFinisher.getByTestId('label-input');
		const finisherLabelSubmit = pageFinisher.getByTestId('label-submit');
		const finisherLabelSubmitted = pageFinisher.getByTestId('label-submitted');
		await expect(finisherLabelInput).toBeVisible();
		await expect(finisherLabelSubmit).toBeVisible();
		expect(await pageFinisher.getByTestId('bet-input').count()).toBe(0);
		expect(await pageFinisher.getByTestId('bet-submit').count()).toBe(0);
		expect(await pageFinisher.getByTestId('bet-submitted').count()).toBe(0);

		const scribblerBetInput = pageScribbler.getByTestId('bet-input');
		const scribblerBetSubmit = pageScribbler.getByTestId('bet-submit');
		const scribblerBetSubmitted = pageScribbler.getByTestId('bet-submitted');
		await expect(scribblerBetInput).toBeVisible();
		await expect(scribblerBetSubmit).toBeVisible();
		expect(await pageScribbler.getByTestId('label-input').count()).toBe(0);
		expect(await pageScribbler.getByTestId('label-submit').count()).toBe(0);
		expect(await pageScribbler.getByTestId('label-submitted').count()).toBe(0);

		for (const page of [pageA, pageB]) {
			expect(await page.getByTestId('round-result').count()).toBe(0);
			expect(await page.locator('[data-testid^="round-summary-"]').count()).toBe(0);
		}

		await finisherLabelInput.fill('Velvet Cat');
		await finisherLabelSubmit.click();
		await expect(finisherLabelSubmitted).toBeVisible();
		await scribblerBetInput.fill('  velvet   cat  ');
		await scribblerBetSubmit.click();
		await expect(scribblerBetSubmitted).toBeVisible();

		await expect(finisherLabelInput).toBeDisabled();
		await expect(finisherLabelSubmit).toBeDisabled();
		await expect(scribblerBetInput).toBeDisabled();
		await expect(scribblerBetSubmit).toBeDisabled();
		expect((await finisherLabelSubmitted.textContent()) ?? '').toContain('Velvet Cat');
		expect((await scribblerBetSubmitted.textContent()) ?? '').toContain('velvet   cat');

		const scribblerRound1Dom = await bodyAndInputText(pageScribbler);
		expect(scribblerRound1Dom).not.toContain('Velvet Cat');
		const finisherRound1Dom = await bodyAndInputText(pageFinisher);
		expect(finisherRound1Dom).not.toContain('velvet   cat');

		for (const page of [pageA, pageB]) {
			expect(await page.getByTestId('round-result').count()).toBe(0);
			expect(await page.locator('[data-testid^="round-summary-"]').count()).toBe(0);
			expect(await page.getByTestId('reveal-label').count()).toBe(0);
			expect(await page.getByTestId('reveal-guess').count()).toBe(0);
		}

		await Promise.all([
			screenshot(pageFinisher, '06-round1-submitted-finisher'),
			screenshot(pageScribbler, '06-round1-submitted-scribbler')
		]);

		// Round 1 reveal.
		await expect(gameA).toHaveAttribute('data-phase', 'round1_reveal', { timeout: 60_000 });
		await expect(gameB).toHaveAttribute('data-phase', 'round1_reveal');
		await expectReveal(pageFinisher, {
			outcome: 'correct',
			label: 'Velvet Cat',
			guess: 'velvet   cat',
			category: category1,
			role: 'Finisher',
			blankBaseline: blankFinisher
		});
		await expectReveal(pageScribbler, {
			outcome: 'correct',
			label: 'Velvet Cat',
			guess: 'velvet   cat',
			category: category1,
			role: 'Scribbler',
			blankBaseline: blankScribbler
		});
		await Promise.all([
			screenshot(pageA, '07-round1-reveal-a'),
			screenshot(pageB, '07-round1-reveal-b')
		]);

		// Round 2: roles swap, new category, reset submissions, new label/guess, privacy.
		await expect(gameA).toHaveAttribute('data-phase', 'round2_scribble', { timeout: 15_000 });
		await expect(gameB).toHaveAttribute('data-phase', 'round2_scribble');

		const role2A = await roleName(pageA);
		const role2B = await roleName(pageB);
		expect(role2A).not.toBe(role1A);
		expect(role2B).not.toBe(role1B);
		expect(role2A).toBe(role1B);
		expect(role2B).toBe(role1A);
		await expect(pageA.getByTestId('alias-you')).toHaveText(aliasA);
		await expect(pageA.getByTestId('alias-opponent')).toHaveText(aliasB);
		await expect(pageB.getByTestId('alias-you')).toHaveText(aliasB);
		await expect(pageB.getByTestId('alias-opponent')).toHaveText(aliasA);

		const pageRound2Scribbler = pageScribbler === pageA ? pageB : pageA;
		const pageRound2Finisher = pageScribbler === pageA ? pageA : pageB;
		const gameRound2Scribbler = gameScribbler === gameA ? gameB : gameA;
		const gameRound2Finisher = gameScribbler === gameA ? gameA : gameB;
		expect(await roleName(pageRound2Scribbler)).toBe('Scribbler');
		expect(await roleName(pageRound2Finisher)).toBe('Finisher');

		const category2Raw = (
			await pageRound2Scribbler.getByTestId('category').innerText()
		)
			.trim()
			.toLowerCase();
		expect(category2Raw.length).toBeGreaterThan(0);
		expect(category2Raw).not.toBe(category1);
		const category2 = category2Raw;

		await expect(pageRound2Scribbler.getByTestId('drawing-canvas')).toHaveAttribute(
			'data-can-draw',
			'true'
		);
		await expect(pageRound2Finisher.getByTestId('drawing-canvas')).toHaveAttribute(
			'data-can-draw',
			'false'
		);
		const round2BlankScribbler = await nonBackgroundPixels(pageRound2Scribbler);
		const round2BlankFinisher = await nonBackgroundPixels(pageRound2Finisher);
		await drawScribble(pageRound2Scribbler);
		await expect
			.poll(() => nonBackgroundPixels(pageRound2Scribbler), { timeout: 3_000 })
			.toBeGreaterThan(round2BlankScribbler + 500);
		await pageRound2Finisher.waitForTimeout(300);
		expect(await nonBackgroundPixels(pageRound2Finisher)).toBeLessThan(
			round2BlankFinisher + 100
		);

		await expect(gameA).toHaveAttribute('data-phase', 'round2_draw', { timeout: 22_000 });
		await expect(gameB).toHaveAttribute('data-phase', 'round2_draw');
		await expect(pageRound2Scribbler.getByTestId('drawing-canvas')).toHaveAttribute(
			'data-can-draw',
			'false'
		);
		await expect(pageRound2Finisher.getByTestId('drawing-canvas')).toHaveAttribute(
			'data-can-draw',
			'true'
		);
		expect(await nonBackgroundPixels(pageRound2Scribbler)).toBeGreaterThan(
			round2BlankScribbler + 500
		);
		expect(await nonBackgroundPixels(pageRound2Finisher)).toBeGreaterThan(
			round2BlankFinisher + 500
		);
		const round2CategoryFinisher = (
			await pageRound2Finisher.getByTestId('category').innerText()
		)
			.trim()
			.toLowerCase();
		expect(round2CategoryFinisher).toBe(category2);

		const round2DrawStartFinisher = await nonBackgroundPixels(pageRound2Finisher);
		const round2DrawStartScribbler = await nonBackgroundPixels(pageRound2Scribbler);
		await drawFinishStroke(pageRound2Finisher);
		await expect
			.poll(() => nonBackgroundPixels(pageRound2Finisher), { timeout: 3_000 })
			.toBeGreaterThan(round2DrawStartFinisher + 400);
		await expect
			.poll(() => nonBackgroundPixels(pageRound2Scribbler), { timeout: 3_000 })
			.toBeGreaterThan(round2DrawStartScribbler + 400);

		const round2LabelInput = pageRound2Finisher.getByTestId('label-input');
		const round2LabelSubmit = pageRound2Finisher.getByTestId('label-submit');
		const round2LabelSubmitted = pageRound2Finisher.getByTestId('label-submitted');
		const round2BetInput = pageRound2Scribbler.getByTestId('bet-input');
		const round2BetSubmit = pageRound2Scribbler.getByTestId('bet-submit');
		const round2BetSubmitted = pageRound2Scribbler.getByTestId('bet-submitted');
		await expect(round2LabelInput).toBeVisible();
		await expect(round2LabelInput).toBeEnabled();
		expect(await round2LabelInput.inputValue()).toBe('');
		await expect(round2LabelSubmit).toBeEnabled();
		expect(await pageRound2Finisher.getByTestId('bet-input').count()).toBe(0);
		expect(await pageRound2Finisher.getByTestId('bet-submit').count()).toBe(0);
		await expect(round2BetInput).toBeVisible();
		await expect(round2BetInput).toBeEnabled();
		expect(await round2BetInput.inputValue()).toBe('');
		await expect(round2BetSubmit).toBeEnabled();
		expect(await pageRound2Scribbler.getByTestId('label-input').count()).toBe(0);
		expect(await pageRound2Scribbler.getByTestId('label-submit').count()).toBe(0);
		expect(await round2LabelSubmitted.count()).toBe(0);
		expect(await round2BetSubmitted.count()).toBe(0);
		for (const page of [pageA, pageB]) {
			expect(await page.getByTestId('round-result').count()).toBe(0);
			expect(await page.locator('[data-testid^="round-summary-"]').count()).toBe(0);
		}
		expect(await bodyAndInputText(pageRound2Scribbler)).not.toContain('Velvet Cat');
		expect(await bodyAndInputText(pageRound2Finisher)).not.toContain('velvet   cat');

		await round2LabelInput.fill('Mismatch One');
		await round2LabelSubmit.click();
		await expect(round2LabelSubmitted).toBeVisible();
		await round2BetInput.fill('Mismatch Two');
		await round2BetSubmit.click();
		await expect(round2BetSubmitted).toBeVisible();
		await expect(round2LabelInput).toBeDisabled();
		await expect(round2LabelSubmit).toBeDisabled();
		await expect(round2BetInput).toBeDisabled();
		await expect(round2BetSubmit).toBeDisabled();

		expect(await bodyAndInputText(pageRound2Scribbler)).not.toContain('Mismatch One');
		expect(await bodyAndInputText(pageRound2Finisher)).not.toContain('Mismatch Two');
		for (const page of [pageA, pageB]) {
			expect(await page.getByTestId('round-result').count()).toBe(0);
			expect(await page.locator('[data-testid^="round-summary-"]').count()).toBe(0);
		}
		await Promise.all([
			screenshot(pageRound2Finisher, '08-round2-draw-finisher'),
			screenshot(pageRound2Scribbler, '08-round2-draw-scribbler')
		]);

		// Round 2 reveal.
		await expect(gameA).toHaveAttribute('data-phase', 'round2_reveal', { timeout: 60_000 });
		await expect(gameB).toHaveAttribute('data-phase', 'round2_reveal');
		await expectReveal(pageRound2Finisher, {
			outcome: 'incorrect',
			label: 'Mismatch One',
			guess: 'Mismatch Two',
			category: category2,
			role: 'Finisher',
			blankBaseline: round2BlankFinisher
		});
		await expectReveal(pageRound2Scribbler, {
			outcome: 'incorrect',
			label: 'Mismatch One',
			guess: 'Mismatch Two',
			category: category2,
			role: 'Scribbler',
			blankBaseline: round2BlankScribbler
		});
		await Promise.all([
			screenshot(pageA, '09-round2-reveal-a'),
			screenshot(pageB, '09-round2-reveal-b')
		]);

		// Complete: both round summaries, no numeric score, no inputs.
		await expect(gameA).toHaveAttribute('data-phase', 'complete', { timeout: 15_000 });
		await expect(gameB).toHaveAttribute('data-phase', 'complete');
		for (const page of [pageA, pageB]) {
			const summary1 = page.getByTestId('round-summary-1');
			const summary2 = page.getByTestId('round-summary-2');
			await expect(summary1).toBeVisible();
			await expect(summary1).toHaveAttribute('data-outcome', 'correct');
			await expect(summary2).toBeVisible();
			await expect(summary2).toHaveAttribute('data-outcome', 'incorrect');
			const summary1Text = (await summary1.textContent()) ?? '';
			expect(summary1Text).toContain('Velvet Cat');
			expect(summary1Text).toContain('velvet   cat');
			expect(summary1Text.toLowerCase()).toContain(category1);
			expect(summary1Text).toContain('Correct');
			const summary2Text = (await summary2.textContent()) ?? '';
			expect(summary2Text).toContain('Mismatch One');
			expect(summary2Text).toContain('Mismatch Two');
			expect(summary2Text.toLowerCase()).toContain(category2);
			expect(summary2Text).toContain('Incorrect');
			await expect(page.getByTestId('play-again-button')).toBeVisible();
			await expectNoTextEntry(page);
			const bodyText = await page.locator('body').innerText();
			expect(bodyText).not.toMatch(/\bscore\b/i);
			expect(bodyText).not.toMatch(/\b[0-2]\s*[\/–-]\s*[0-2]\b/);
		}
		await Promise.all([
			screenshot(pageA, '10-complete-a'),
			screenshot(pageB, '10-complete-b')
		]);

		// Clip sharing and public replay page.
		const clipHrefs = await Promise.all([
			pageA.getByTestId('clip-link').getAttribute('href'),
			pageB.getByTestId('clip-link').getAttribute('href')
		]);
		expect(clipHrefs[0]).toMatch(/^\/clips\/[A-Za-z0-9_-]{1,128}$/);
		expect(clipHrefs[1]).toBe(clipHrefs[0]);
		const clipId = clipHrefs[0]!.slice('/clips/'.length);
		const appOrigin = new URL(pageA.url()).origin;
		for (const page of [pageA, pageB]) {
			await expect(page.getByTestId('clip-link')).toBeVisible();
			await expect(page.getByTestId('share-clip-button')).toBeVisible();
			await expect(page.getByTestId('clip-link')).toHaveAttribute('href', `/clips/${clipId}`);
			await expect(page.getByTestId('play-again-button')).toBeVisible();
			await expectNoTextEntry(page);
		}

		await contextA.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: appOrigin });
		await pageA.getByTestId('share-clip-button').click();
		await expect(pageA.getByTestId('clip-share-status')).toHaveText('Link copied');
		await expect
			.poll(() => pageA.evaluate(() => navigator.clipboard.readText()))
			.toBe(`${appOrigin}/clips/${clipId}`);

		const clipUrl = `${appOrigin}/clips/${clipId}`;
		const clipContext = await browser.newContext({ viewport: MOBILE_VIEWPORT });
		const clipPage = await clipContext.newPage();
		try {
			const clipResponse = await clipPage.goto(clipUrl);
			expect(clipResponse?.status()).toBe(200);
			const ssrHtml = (await clipResponse?.text()) ?? '';
			await expect(clipPage.getByTestId('clip-page')).toBeVisible();
			await expectNoTextEntry(clipPage);
			const renderedHtml = await clipPage.content();
			for (const secret of [match1Id!, tokenA, tokenB, playerIdA, playerIdB]) {
				expect(secret.length).toBeGreaterThan(0);
				expect(ssrHtml).not.toContain(secret);
				expect(renderedHtml).not.toContain(secret);
			}

			const clipResult1 = clipPage.getByTestId('clip-result-1');
			await expect(clipResult1).toHaveAttribute('data-outcome', 'correct');
			const clipResult1Text = (await clipResult1.textContent()) ?? '';
			expect(clipResult1Text).toContain('Velvet Cat');
			expect(clipResult1Text).toContain('velvet   cat');
			expect(clipResult1Text.toLowerCase()).toContain(category1);
			const clipResult2 = clipPage.getByTestId('clip-result-2');
			await expect(clipResult2).toHaveAttribute('data-outcome', 'incorrect');
			const clipResult2Text = (await clipResult2.textContent()) ?? '';
			expect(clipResult2Text).toContain('Mismatch One');
			expect(clipResult2Text).toContain('Mismatch Two');
			expect(clipResult2Text.toLowerCase()).toContain(category2);

			await expect(clipPage.getByTestId('clip-scribbler-1')).toHaveText(scribblerAlias);
			await expect(clipPage.getByTestId('clip-finisher-1')).toHaveText(finisherAlias);
			await expect(clipPage.getByTestId('clip-scribbler-2')).toHaveText(finisherAlias);
			await expect(clipPage.getByTestId('clip-finisher-2')).toHaveText(scribblerAlias);

			const clipReplay = clipPage.getByTestId('clip-replay');
			await expect(clipReplay).toHaveAttribute('data-clip-complete', 'true', { timeout: 8_000 });
			expect(await canvasPixels(clipPage.getByTestId('clip-canvas-1'))).toBeGreaterThan(300);
			expect(await canvasPixels(clipPage.getByTestId('clip-canvas-2'))).toBeGreaterThan(300);
			await screenshot(clipPage, '14-clip-page');
			await clipPage.getByTestId('clip-replay-button').click();
			await expect(clipReplay).toHaveAttribute('data-clip-complete', 'false');
			await expect(clipReplay).toHaveAttribute('data-clip-complete', 'true', { timeout: 8_000 });

			const missingResponse = await clipPage.goto(`${appOrigin}/clips/not-a-real-clip`);
			expect(missingResponse?.status()).toBe(404);
		} finally {
			await clipContext.close();
		}

		// Play again: new match id, matched phase, roles/aliases recorded.
		await Promise.all([
			pageA.getByTestId('play-again-button').click(),
			pageB.getByTestId('play-again-button').click()
		]);
		await expect(gameA).toHaveAttribute('data-phase', 'matched', { timeout: 8_000 });
		await expect(gameB).toHaveAttribute('data-phase', 'matched');
		const match2Id = await gameA.getAttribute('data-match-id');
		expect(match2Id).toBeTruthy();
		expect(match2Id).not.toBe(match1Id);
		expect(await gameB.getAttribute('data-match-id')).toBe(match2Id);

		const alias2A = (await pageA.getByTestId('alias-you').innerText()).trim();
		const alias2B = (await pageB.getByTestId('alias-you').innerText()).trim();
		expect(alias2A.length).toBeGreaterThan(0);
		expect(alias2B.length).toBeGreaterThan(0);
		expect(alias2A).not.toBe(alias2B);
		await expect(pageA.getByTestId('alias-opponent')).toHaveText(alias2B);
		await expect(pageB.getByTestId('alias-opponent')).toHaveText(alias2A);

		const roleMatch2A = await roleName(pageA);
		const roleMatch2B = await roleName(pageB);
		expect(roleMatch2A).not.toBe(roleMatch2B);
		await Promise.all([
			screenshot(pageA, '11-play-again-a'),
			screenshot(pageB, '11-play-again-b')
		]);

		// Second match, round 1 draw: only the label is submitted, so reveal is no_bet.
		await expect(gameA).toHaveAttribute('data-phase', 'round1_scribble', { timeout: 8_000 });
		await expect(gameB).toHaveAttribute('data-phase', 'round1_scribble');
		await expect(gameA).toHaveAttribute('data-phase', 'round1_draw', { timeout: 22_000 });
		await expect(gameB).toHaveAttribute('data-phase', 'round1_draw');

		const pageMatch2Finisher = roleMatch2A === 'Finisher' ? pageA : pageB;
		const pageMatch2Scribbler = roleMatch2A === 'Finisher' ? pageB : pageA;
		expect(await roleName(pageMatch2Finisher)).toBe('Finisher');
		expect(await roleName(pageMatch2Scribbler)).toBe('Scribbler');
		const categoryMatch2Finisher = (
			await pageMatch2Finisher.getByTestId('category').innerText()
		)
			.trim()
			.toLowerCase();
		const categoryMatch2Scribbler = (
			await pageMatch2Scribbler.getByTestId('category').innerText()
		)
			.trim()
			.toLowerCase();
		expect(categoryMatch2Finisher.length).toBeGreaterThan(0);
		expect(categoryMatch2Finisher).toBe(categoryMatch2Scribbler);
		const categoryMatch2 = categoryMatch2Finisher;

		const match2LabelInput = pageMatch2Finisher.getByTestId('label-input');
		const match2LabelSubmit = pageMatch2Finisher.getByTestId('label-submit');
		await expect(match2LabelInput).toBeVisible();
		const match2BetInput = pageMatch2Scribbler.getByTestId('bet-input');
		await expect(match2BetInput).toBeVisible();
		expect(await match2BetInput.inputValue()).toBe('');
		await match2LabelInput.fill('Solo Label');
		await match2LabelSubmit.click();
		await expect(pageMatch2Finisher.getByTestId('label-submitted')).toBeVisible();
		await expect(match2LabelInput).toBeDisabled();
		expect(await pageMatch2Scribbler.getByTestId('bet-submitted').count()).toBe(0);
		await expect(match2BetInput).toBeEnabled();
		expect(await bodyAndInputText(pageMatch2Scribbler)).not.toContain('Solo Label');
		expect(await pageMatch2Finisher.getByTestId('round-result').count()).toBe(0);
		await Promise.all([
			screenshot(pageMatch2Finisher, '12-nobet-submitted-finisher'),
			screenshot(pageMatch2Scribbler, '12-nobet-waiting-scribbler')
		]);

		await expect(gameA).toHaveAttribute('data-phase', 'round1_reveal', { timeout: 60_000 });
		await expect(gameB).toHaveAttribute('data-phase', 'round1_reveal');
		await expectReveal(pageMatch2Finisher, {
			outcome: 'no_bet',
			label: 'Solo Label',
			guess: 'No bet',
			category: categoryMatch2,
			role: 'Finisher'
		});
		await expectReveal(pageMatch2Scribbler, {
			outcome: 'no_bet',
			label: 'Solo Label',
			guess: 'No bet',
			category: categoryMatch2,
			role: 'Scribbler'
		});
		await Promise.all([
			screenshot(pageA, '13-nobet-reveal-a'),
			screenshot(pageB, '13-nobet-reveal-b')
		]);

		// Evidence for SQLite verification against observed browser state.
		const browserState = {
			match1: {
				id: match1Id,
				clipId,
				contexts: {
					a: {
						alias: aliasA,
						token: tokenA,
						tokenHash: sha256Hex(tokenA),
						roleRound1: role1A,
						roleRound2: role2A
					},
					b: {
						alias: aliasB,
						token: tokenB,
						tokenHash: sha256Hex(tokenB),
						roleRound1: role1B,
						roleRound2: role2B
					}
				},
				round1: {
					category: category1,
					label: 'Velvet Cat',
					guess: 'velvet   cat',
					outcome: 'correct'
				},
				round2: {
					category: category2,
					label: 'Mismatch One',
					guess: 'Mismatch Two',
					outcome: 'incorrect'
				},
				expectedStrokes: {
					round1: { scribble: 1, finish: 3 },
					round2: { scribble: 1, finish: 1 }
				}
			},
			match2: {
				id: match2Id,
				contexts: {
					a: {
						alias: alias2A,
						token: tokenA,
						tokenHash: sha256Hex(tokenA),
						roleRound1: roleMatch2A
					},
					b: {
						alias: alias2B,
						token: tokenB,
						tokenHash: sha256Hex(tokenB),
						roleRound1: roleMatch2B
					}
				},
				round1: {
					category: categoryMatch2,
					label: 'Solo Label',
					guess: null,
					outcome: 'no_bet'
				}
			}
		};
		writeFileSync(
			join(EVIDENCE_DIR, 'browser-state.json'),
			`${JSON.stringify(browserState, null, 2)}\n`
		);
	} finally {
		await contextA.close();
		await contextB.close();
	}
});
