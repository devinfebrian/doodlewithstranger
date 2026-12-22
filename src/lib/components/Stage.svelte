<script lang="ts">
	import { roundForPhase, type MatchView } from '#lib/protocol.ts';
	import { OUTCOME_TEXT } from '#lib/outcome-text.ts';
	import type { GameSession } from '#lib/client/session.svelte.ts';
	import Countdown from './Countdown.svelte';
	import DrawingCanvas from './DrawingCanvas.svelte';
	import SubmissionForm from './SubmissionForm.svelte';

	interface Props {
		session: GameSession;
		match: MatchView;
	}

	let { session, match }: Props = $props();

	let shareStatus = $state('');
	let clipPath = $derived(match.clip ? `/clips/${match.clip.id}` : null);
	let phase = $derived(match.phase);
	let round = $derived(roundForPhase(phase) ?? match.round);
	let isMatched = $derived(phase === 'matched');
	let isScribble = $derived(phase === 'round1_scribble' || phase === 'round2_scribble');
	let isDraw = $derived(phase === 'round1_draw' || phase === 'round2_draw');
	let isReveal = $derived(phase === 'round1_reveal' || phase === 'round2_reveal');
	let isComplete = $derived(phase === 'complete');
	let isAbandoned = $derived(phase === 'abandoned');
	let showCanvas = $derived(isScribble || isDraw || isReveal || isComplete);
	let isScribbler = $derived(match.self.roundRole === 'A');
	let roleLabel = $derived(isScribbler ? 'Scribbler' : 'Finisher');
	let online = $derived(session.status === 'online');
	let showCategory = $derived(match.category !== null && !(isScribble && !isScribbler));
	let hasTimer = $derived(session.remainingSeconds !== null);
	let result = $derived(match.roundResult);
	let completedRounds = $derived(
		[...match.completedRounds].sort((first, second) => first.round - second.round)
	);
	let revealRoleText = $derived(`You were ${roleLabel}`);
	let abandonedMessage = $derived(
		match.abandonedReason === 'persistence'
			? 'This match ended because it could not be saved. You can start a new one.'
			: 'A player lost connection.'
	);

	function roleInRound(roundNumber: number): string {
		const scribbler = roundNumber === 2 ? isScribbler : !isScribbler;
		return scribbler ? 'Scribbler' : 'Finisher';
	}

	let phaseLabel = $derived.by(() => {
		if (isMatched) return 'Ready';
		if (isScribble) return 'Scribble';
		if (isDraw) return 'Draw';
		if (isReveal) return 'Reveal';
		if (isComplete) return 'Complete';
		return 'Ended';
	});

	let phaseTitle = $derived.by(() => {
		if (isScribble) {
			if (isScribbler) return match.category ? `Scribble ${match.category}` : 'Scribble';
			return 'Wait for it…';
		}
		if (isDraw) return isScribbler ? 'Watch them finish' : 'Finish the drawing';
		if (isReveal) return `Round ${round}`;
		if (isComplete) return 'That is a wrap';
		if (isAbandoned) return 'Match ended';
		return 'Get ready';
	});

	let phaseHint = $derived.by(() => {
		if (isMatched) {
			return isScribbler
				? 'You hold the pen first. Your secret scribble starts in a moment.'
				: 'Your partner scribbles first, then you finish the drawing.';
		}
		if (isScribble) {
			return isScribbler
				? 'Draw your secret scribble. Only you can see it until the draw phase.'
				: 'Your partner is scribbling in secret. It unlocks when the pen passes.';
		}
		if (isDraw) {
			return isScribbler
				? 'Your canvas is locked. Watch their strokes arrive live.'
				: 'Add to the drawing. Your partner sees every stroke live.';
		}
		if (isReveal) return 'The drawing is on the table for both of you.';
		if (isComplete) return 'Both rounds are in the books. Nice work.';
		return '';
	});

	let revealNote = $derived(
		round === 1
			? 'Roles swap next — get ready to switch pens.'
			: 'That is the wrap-up — both rounds are done.'
	);

	function isAbortError(error: unknown): boolean {
		return (
			(typeof DOMException !== 'undefined' &&
				error instanceof DOMException &&
				error.name === 'AbortError') ||
			(typeof error === 'object' &&
				error !== null &&
				'name' in error &&
				error.name === 'AbortError')
		);
	}

	async function shareClip(path: string): Promise<void> {
		shareStatus = '';
		const url = new URL(path, window.location.origin).href;

		if (typeof navigator.clipboard?.writeText === 'function') {
			try {
				await navigator.clipboard.writeText(url);
				shareStatus = 'Link copied';
				return;
			} catch {
				// fall through to native share
			}
		}

		if (typeof navigator.share === 'function') {
			try {
				await navigator.share({ title: 'Doodle clip', url });
				return;
			} catch (error) {
				if (isAbortError(error)) return;
			}
		}

		shareStatus = 'Could not copy — use Open clip instead.';
	}
</script>

<section class="stage">
	<div class="hud">
		<div class="players">
			<div class="player">
				<span class="player-label">You</span>
				<span class="alias" data-testid="alias-you">{match.self.alias}</span>
			</div>
			<span class="versus" aria-hidden="true">vs</span>
			<div class="player">
				<span class="player-label">Partner</span>
				<span class="alias" data-testid="alias-opponent">{match.opponent.alias}</span>
				<span
					class={['presence', { 'is-offline': !match.opponent.online }]}
					data-testid="opponent-status"
					data-online={match.opponent.online}
				>
					<span class="presence-dot" aria-hidden="true"></span>
					{match.opponent.online ? 'Online' : 'Offline'}
				</span>
			</div>
		</div>
		<div class="badges">
			<span class="role-badge" data-testid="role-badge">{roleLabel}</span>
			{#if showCategory}
				<span class="category-chip"><span data-testid="category">{match.category}</span></span>
			{/if}
		</div>
	</div>

	<div class="stage-head">
		<p class="eyebrow">
			{isMatched || isComplete || isAbandoned ? phaseLabel : `Round ${round} · ${phaseLabel}`}
		</p>
		<h1 class="display phase-title" data-testid="phase-title">{phaseTitle}</h1>
		{#if phaseHint}
			<p class="phase-hint">{phaseHint}</p>
		{/if}
		{#if isReveal}
			<p class="reveal-note" data-testid="reveal-note">{revealNote}</p>
		{/if}
	</div>

	{#if isScribble && !isScribbler}
		<p class="secret" data-testid="secret-message">
			<svg class="secret-icon" viewBox="0 0 24 24" aria-hidden="true">
				<path
					d="M3.5 12c2.6-4.2 5.7-6.2 8.5-6.2s5.9 2 8.5 6.2c-2.6 4.2-5.7 6.2-8.5 6.2s-5.9-2-8.5-6.2Z"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linejoin="round"
				/>
				<circle cx="12" cy="12" r="2.5" fill="currentColor" />
			</svg>
			Locked for now: your partner's scribble stays secret until the draw phase.
		</p>
	{/if}

	{#if showCanvas}
		<div class="canvas-area">
			<DrawingCanvas {session} canDraw={match.self.canDraw} />
		</div>
	{/if}

	{#if isDraw}
		{#key `${match.id}:${round}`}
			<SubmissionForm {session} {match} />
		{/key}
	{/if}

	{#if isReveal && result}
		<article
			class="result-card"
			data-testid="round-result"
			data-outcome={result.outcome}
			aria-label={`Round ${result.round} result`}
		>
			<h2 class="card-title">Round {result.round} result</h2>
			<dl class="result-grid">
				<div class="result-row">
					<dt>Category</dt>
					<dd data-testid="reveal-category">{result.category}</dd>
				</div>
				<div class="result-row">
					<dt>Label</dt>
					<dd data-testid="reveal-label">{result.label ?? 'No label'}</dd>
				</div>
				<div class="result-row">
					<dt>Guess</dt>
					<dd data-testid="reveal-guess">{result.guess ?? 'No bet'}</dd>
				</div>
				<div class="result-row">
					<dt>Outcome</dt>
					<dd data-testid="reveal-outcome">{OUTCOME_TEXT[result.outcome]}</dd>
				</div>
			</dl>
			<p class="result-role" data-testid="reveal-role">{revealRoleText}</p>
		</article>
	{/if}

	{#if isComplete}
		<section class="summaries" aria-label="Round summaries">
			{#each completedRounds as item (item.round)}
				<article
					class="result-card summary-card"
					data-testid={`round-summary-${item.round}`}
					data-outcome={item.outcome}
				>
					<h2 class="card-title">Round {item.round}</h2>
					<dl class="result-grid">
						<div class="result-row">
							<dt>Category</dt>
							<dd>{item.category}</dd>
						</div>
						<div class="result-row">
							<dt>Label</dt>
							<dd>{item.label ?? 'No label'}</dd>
						</div>
						<div class="result-row">
							<dt>Guess</dt>
							<dd>{item.guess ?? 'No bet'}</dd>
						</div>
						<div class="result-row">
							<dt>Outcome</dt>
							<dd>{OUTCOME_TEXT[item.outcome]}</dd>
						</div>
					</dl>
					<p class="result-role">You were {roleInRound(item.round)}</p>
				</article>
			{/each}
		</section>
	{/if}

	{#if isComplete && clipPath}
		<section class="share" aria-label="Share clip">
			<div class="share-actions">
				<a
					class="btn btn--ghost clip-link"
					data-testid="clip-link"
					href={clipPath}
					target="_blank"
					rel="noopener"
				>
					Open clip
				</a>
				<button
					type="button"
					class="btn btn--primary"
					data-testid="share-clip-button"
					onclick={() => void shareClip(clipPath)}
				>
					Share clip
				</button>
			</div>
			<p class="share-status" data-testid="clip-share-status" role="status">{shareStatus}</p>
		</section>
	{/if}

	{#if isAbandoned}
		<p class="abandoned" data-testid="abandoned-message">{abandonedMessage}</p>
	{/if}

	{#if hasTimer}
		<div class="timer-row">
			<Countdown {session} />
		</div>
	{/if}

	{#if isComplete || isAbandoned}
		<div class="actions">
			<button
				type="button"
				class="btn btn--primary"
				data-testid="play-again-button"
				disabled={!online}
				onclick={() => session.queueJoin()}
			>
				Play again
			</button>
			{#if !online}
				<p class="fineprint">Reconnect to play again.</p>
			{/if}
		</div>
	{/if}
</section>

<style>
	.stage {
		width: 100%;
		max-width: 640px;
		margin: 0 auto;
		flex: 1;
		display: flex;
		flex-direction: column;
		gap: 10px;
		min-height: 0;
	}

	.hud {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px 12px;
		padding: 2px 2px 0;
	}

	.players {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 8px;
		min-width: 0;
	}

	.player {
		display: inline-flex;
		align-items: baseline;
		gap: 5px;
		min-width: 0;
	}

	.player-label {
		font-size: 0.62rem;
		font-weight: 700;
		letter-spacing: 0.12em;
		text-transform: uppercase;
		color: var(--ink-mute);
	}

	.alias {
		font-family: var(--font-display);
		font-size: 1.05rem;
		font-weight: 700;
		font-style: italic;
		overflow-wrap: anywhere;
	}

	.versus {
		font-size: 0.66rem;
		font-weight: 700;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--ink-mute);
	}

	.presence {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-size: 0.68rem;
		font-weight: 600;
		color: var(--ok);
		white-space: nowrap;
	}

	.presence.is-offline {
		color: var(--danger);
	}

	.presence-dot {
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: currentColor;
	}

	.badges {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}

	.role-badge {
		display: inline-flex;
		align-items: center;
		padding: 4px 10px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--ink);
		color: var(--paper-bright);
		font-size: 0.68rem;
		font-weight: 700;
		letter-spacing: 0.1em;
		text-transform: uppercase;
	}

	.category-chip {
		display: inline-flex;
		align-items: center;
		padding: 4px 11px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--paper-bright);
		font-size: 0.78rem;
		font-weight: 700;
		letter-spacing: 0.02em;
	}

	.stage-head {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 5px;
		text-align: center;
	}

	.phase-title {
		font-size: clamp(1.85rem, 7vw, 2.7rem);
		overflow-wrap: anywhere;
	}

	.phase-hint {
		max-width: 38ch;
		font-size: 0.9rem;
		color: var(--ink-soft);
	}

	.reveal-note {
		font-size: 0.84rem;
		font-weight: 700;
		color: var(--accent-deep);
	}

	.secret {
		align-self: center;
		display: inline-flex;
		align-items: center;
		gap: 8px;
		max-width: 42ch;
		padding: 7px 14px;
		border: 2px dashed var(--ink-mute);
		border-radius: var(--radius-md);
		background: rgba(252, 249, 243, 0.72);
		font-size: 0.8rem;
		font-weight: 600;
		color: var(--ink-soft);
	}

	.secret-icon {
		width: 18px;
		height: 18px;
		flex: none;
	}

	.canvas-area {
		display: flex;
		justify-content: center;
		width: 100%;
	}

	.timer-row {
		width: 100%;
		max-width: 420px;
		margin: 0 auto;
	}

	.result-card {
		display: flex;
		flex-direction: column;
		gap: 8px;
		width: 100%;
		max-width: 460px;
		margin: 0 auto;
		padding: 12px 14px;
		border: 2px solid var(--ink);
		border-radius: var(--radius-md);
		background: var(--paper-bright);
		box-shadow: 4px 5px 0 rgba(28, 25, 22, 0.14);
		min-width: 0;
	}

	.card-title {
		font-family: var(--font-display);
		font-size: 1.15rem;
		font-weight: 800;
		color: var(--ink);
	}

	.result-grid {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin: 0;
		min-width: 0;
	}

	.result-row {
		display: grid;
		grid-template-columns: minmax(62px, auto) minmax(0, 1fr);
		gap: 8px;
		align-items: baseline;
		min-width: 0;
	}

	.result-row dt {
		font-size: 0.64rem;
		font-weight: 700;
		letter-spacing: 0.1em;
		text-transform: uppercase;
		color: var(--ink-mute);
	}

	.result-row dd {
		margin: 0;
		font-size: 0.9rem;
		font-weight: 600;
		color: var(--ink);
		overflow-wrap: anywhere;
		min-width: 0;
	}

	.result-role {
		font-size: 0.8rem;
		font-weight: 700;
		color: var(--accent-deep);
	}

	.summaries {
		display: flex;
		flex-direction: column;
		gap: 8px;
		width: 100%;
		max-width: 460px;
		margin: 0 auto;
		min-width: 0;
	}

	.abandoned {
		text-align: center;
		font-size: 1rem;
		font-weight: 600;
		color: var(--ink-soft);
		max-width: 36ch;
		overflow-wrap: anywhere;
	}

	.actions {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 8px;
	}

	.actions .fineprint {
		text-align: center;
	}

	.share {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 8px;
		width: 100%;
		max-width: 460px;
		margin: 0 auto;
		min-width: 0;
	}

	.share-actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 8px 10px;
		width: 100%;
	}

	.share-actions .btn {
		flex: 1 1 180px;
		min-width: 0;
		max-width: 220px;
	}

	.clip-link {
		text-decoration: none;
	}

	.share-status {
		min-height: 1.2em;
		text-align: center;
		font-size: 0.84rem;
		font-weight: 600;
		color: var(--ink-soft);
		overflow-wrap: anywhere;
	}
</style>
