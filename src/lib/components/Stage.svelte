<script lang="ts">
	import { roundForPhase, type MatchView } from '#lib/protocol.ts';
	import type { GameSession } from '#lib/client/session.svelte.ts';
	import Countdown from './Countdown.svelte';
	import DrawingCanvas from './DrawingCanvas.svelte';

	interface Props {
		session: GameSession;
		match: MatchView;
	}

	let { session, match }: Props = $props();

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

	{#if isAbandoned}
		<p class="abandoned" data-testid="abandoned-message">A player lost connection.</p>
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

	.abandoned {
		text-align: center;
		font-size: 1rem;
		font-weight: 600;
		color: var(--ink-soft);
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
</style>
