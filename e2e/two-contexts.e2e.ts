import { expect, test, type Browser, type Page } from '@playwright/test';

const MOBILE_VIEWPORT = { width: 390, height: 844 };

async function openPlayer(browser: Browser): Promise<Page> {
	const context = await browser.newContext({ viewport: MOBILE_VIEWPORT });
	const page = await context.newPage();
	await page.goto('/');
	await expect(page.getByTestId('connection-status')).toHaveAttribute('data-state', 'online');
	return page;
}

async function waitPhase(page: Page, phase: string, timeout = 15_000): Promise<void> {
	await expect(page.getByTestId('game')).toHaveAttribute('data-phase', phase, { timeout });
}

async function dragOnCanvas(page: Page): Promise<void> {
	const canvas = page.getByTestId('drawing-canvas');
	const box = await canvas.boundingBox();
	if (!box) throw new Error('Drawing canvas is not visible');
	const points: Array<[number, number]> = [
		[0.25, 0.3],
		[0.4, 0.65],
		[0.55, 0.35],
		[0.7, 0.68]
	];
	await page.mouse.move(box.x + box.width * points[0][0], box.y + box.height * points[0][1]);
	await page.mouse.down();
	for (const [x, y] of points.slice(1)) {
		await page.mouse.move(box.x + box.width * x, box.y + box.height * y, { steps: 6 });
	}
	await page.mouse.up();
}

async function nonBackgroundPixels(page: Page): Promise<number> {
	return page.getByTestId('drawing-canvas').evaluate((element) => {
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

async function submitGuess(page: Page, guess: string): Promise<void> {
	await page.getByTestId('guess-input').fill(guess);
	await page.getByTestId('guess-submit').click();
}

test('two anonymous players finish two rounds, chat in reveal, and rematch', async ({
	browser
}) => {
	const first = await openPlayer(browser);
	const second = await openPlayer(browser);

	await first.getByTestId('queue-button').click();
	await second.getByTestId('queue-button').click();
	await waitPhase(first, 'matched');
	await waitPhase(second, 'matched');

	const firstIsDrawer =
		(await first.getByTestId('role-badge').innerText()).trim().toLowerCase() === 'drawer';
	const drawer = firstIsDrawer ? first : second;
	const guesser = firstIsDrawer ? second : first;

	await expect(drawer.getByTestId('prompt')).toBeVisible();
	const round1Prompt = (await drawer.getByTestId('prompt').innerText()).trim();
	expect(round1Prompt.length).toBeGreaterThan(0);
	expect(await guesser.getByTestId('prompt').count()).toBe(0);
	const guesserText = await guesser.evaluate(() => {
		const values = Array.from(document.querySelectorAll('input, textarea')).map((element) => {
			return (element as HTMLInputElement | HTMLTextAreaElement).value;
		});
		return `${document.body.innerText}\n${values.join('\n')}`;
	});
	const promptPattern = new RegExp(`\\b${round1Prompt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
	expect(guesserText).not.toMatch(promptPattern);

	await waitPhase(drawer, 'round1_draw');
	await waitPhase(guesser, 'round1_draw');
	await expect(drawer.getByTestId('drawing-canvas')).toHaveAttribute('data-can-draw', 'true');
	await expect(guesser.getByTestId('drawing-canvas')).toHaveAttribute('data-can-draw', 'false');

	await dragOnCanvas(drawer);
	await expect
		.poll(() => nonBackgroundPixels(guesser), { timeout: 8_000 })
		.toBeGreaterThan(300);

	await submitGuess(guesser, 'definitely wrong');
	await expect(drawer.getByTestId('guess-feed')).toContainText('definitely wrong');
	await guesser.waitForTimeout(650);
	await submitGuess(guesser, round1Prompt);

	await waitPhase(drawer, 'round1_reveal');
	await waitPhase(guesser, 'round1_reveal');
	await expect(drawer.getByTestId('round-result')).toHaveAttribute('data-guessed', 'true');
	await expect(drawer.getByTestId('reveal-prompt')).toHaveText(round1Prompt);
	await expect(drawer.getByTestId('reveal-attempts')).toHaveText('2');
	await expect(drawer.getByTestId('drawing-canvas')).toBeVisible();
	await expect(drawer.getByTestId('tab-canvas')).toHaveAttribute('aria-selected', 'true');

	await drawer.getByTestId('tab-guesses').click();
	await expect(drawer.getByTestId('guess-item')).toHaveCount(2);
	await expect(drawer.getByTestId('guess-item').last()).toContainText('Correct');

	await drawer.getByTestId('tab-chat').click();
	await drawer.getByTestId('chat-input').fill('nice drawing');
	await drawer.getByTestId('chat-submit').click();
	await expect(guesser.getByTestId('chat-unread-badge')).toHaveText('1');
	await guesser.getByTestId('tab-chat').click();
	await expect(guesser.getByTestId('chat-messages')).toContainText('nice drawing');
	await guesser.getByTestId('chat-input').fill('thanks');
	await guesser.getByTestId('chat-submit').click();
	await expect(drawer.getByTestId('chat-messages')).toContainText('thanks');

	await drawer.getByTestId('next-round-button').click();
	await expect(guesser.getByTestId('opponent-ready-indicator')).toBeVisible();
	await guesser.getByTestId('next-round-button').click();
	await waitPhase(drawer, 'round2_draw');
	await waitPhase(guesser, 'round2_draw');

	const drawerRound2 = firstIsDrawer ? second : first;
	const guesserRound2 = firstIsDrawer ? first : second;
	await expect(drawerRound2.getByTestId('role-badge')).toHaveText('Drawer');
	await expect(guesserRound2.getByTestId('role-badge')).toHaveText('Guesser');
	const round2Prompt = (await drawerRound2.getByTestId('prompt').innerText()).trim();
	expect(round2Prompt).not.toBe(round1Prompt);
	expect(await guesserRound2.getByTestId('prompt').count()).toBe(0);

	await submitGuess(guesserRound2, round2Prompt);
	await waitPhase(drawerRound2, 'complete');
	await waitPhase(guesserRound2, 'complete');
	await expect(drawerRound2.getByTestId('round-result')).toHaveAttribute('data-guessed', 'true');
	await expect(drawerRound2.getByTestId('round-summary-1')).toBeVisible();
	await expect(drawerRound2.getByTestId('round-summary-2')).toBeVisible();
	await expect(drawerRound2.getByTestId('rematch-button')).toBeVisible();
	await expect(drawerRound2.getByTestId('find-new-player-button')).toBeVisible();
	await expect(drawerRound2.getByTestId('tab-chat')).toBeVisible();

	const oldMatchId = await drawerRound2.getByTestId('game').getAttribute('data-match-id');
	await drawerRound2.getByTestId('rematch-button').click();
	await expect(guesserRound2.getByTestId('opponent-ready-indicator')).toBeVisible();
	await guesserRound2.getByTestId('rematch-button').click();
	await waitPhase(drawerRound2, 'matched');
	await waitPhase(guesserRound2, 'matched');
	await expect
		.poll(() => drawerRound2.getByTestId('game').getAttribute('data-match-id'))
		.not.toBe(oldMatchId);
	const newDrawer = (await first.getByTestId('role-badge').innerText()).trim().toLowerCase() === 'drawer'
		? first
		: second;
	const newPrompt = (await newDrawer.getByTestId('prompt').innerText()).trim();
	expect(newPrompt).not.toBe(round1Prompt);
	expect(newPrompt).not.toBe(round2Prompt);
});

test('invite link joins when the guest already has a completed match token', async ({ browser }) => {
	const first = await openPlayer(browser);
	const second = await openPlayer(browser);

	await first.getByTestId('queue-button').click();
	await second.getByTestId('queue-button').click();
	await waitPhase(first, 'matched');
	await waitPhase(second, 'matched');
	const oldMatchId = await first.getByTestId('game').getAttribute('data-match-id');

	const firstIsDrawer =
		(await first.getByTestId('role-badge').innerText()).trim().toLowerCase() === 'drawer';
	const drawer = firstIsDrawer ? first : second;
	const guesser = firstIsDrawer ? second : first;
	await waitPhase(drawer, 'round1_draw');
	await waitPhase(guesser, 'round1_draw');
	const round1Prompt = (await drawer.getByTestId('prompt').innerText()).trim();
	await submitGuess(guesser, round1Prompt);
	await waitPhase(drawer, 'round1_reveal');
	await waitPhase(guesser, 'round1_reveal');
	await drawer.getByTestId('next-round-button').click();
	await guesser.getByTestId('next-round-button').click();
	await waitPhase(drawer, 'round2_draw');
	await waitPhase(guesser, 'round2_draw');

	const drawerRound2 = firstIsDrawer ? second : first;
	const guesserRound2 = firstIsDrawer ? first : second;
	const round2Prompt = (await drawerRound2.getByTestId('prompt').innerText()).trim();
	await submitGuess(guesserRound2, round2Prompt);
	await waitPhase(drawerRound2, 'complete');
	await waitPhase(guesserRound2, 'complete');

	await first.getByTestId('find-new-player-button').click();
	await expect(first.getByTestId('cancel-queue-button')).toBeVisible();
	await first.getByTestId('cancel-queue-button').click();
	await first.getByTestId('invite-button').click();
	await expect(first.getByTestId('invite-link')).toBeVisible();
	const link = (await first.getByTestId('invite-link').innerText()).trim();

	await second.goto(link);
	await waitPhase(first, 'matched', 5_000);
	await waitPhase(second, 'matched', 5_000);
	expect(await second.getByTestId('game').getAttribute('data-match-id')).not.toBe(oldMatchId);
});

test('private invite link starts a match and cannot be reused', async ({ browser }) => {
	const inviter = await openPlayer(browser);
	await inviter.getByTestId('invite-button').click();
	await expect(inviter.getByTestId('invite-link')).toBeVisible();
	const link = (await inviter.getByTestId('invite-link').innerText()).trim();
	expect(link).toContain('/invite/');

	const guestContext = await browser.newContext({ viewport: MOBILE_VIEWPORT });
	const guest = await guestContext.newPage();
	await guest.goto(link);
	await waitPhase(inviter, 'matched');
	await waitPhase(guest, 'matched');
	await expect(inviter.getByTestId('role-badge')).toHaveText(/Drawer|Guesser/);

	const lateContext = await browser.newContext({ viewport: MOBILE_VIEWPORT });
	const late = await lateContext.newPage();
	await late.goto(link);
	await expect(late.getByTestId('room-unavailable')).toBeVisible();
	await late.getByTestId('back-to-lobby-button').click();
	await expect(late.getByTestId('queue-button')).toBeVisible();
});
