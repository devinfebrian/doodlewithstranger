<script lang="ts">
	import type { GameSession } from '#lib/client/session.svelte.ts';

	interface Props {
		session: GameSession;
	}

	let { session }: Props = $props();

	let seconds = $derived(session.remainingSeconds ?? 0);
	let fraction = $derived(session.remainingFraction ?? 0);
	let urgent = $derived(seconds <= 3);
	let fillWidth = $derived(`${Math.round(fraction * 1000) / 10}%`);
</script>

<div class={['countdown', { urgent }]}>
	<div class="countdown-track" aria-hidden="true">
		<div class="countdown-fill" style:width={fillWidth}></div>
	</div>
	<div class="countdown-head">
		<span class="countdown-label">Time left</span>
		<span class="countdown-value" role="timer" data-testid="countdown">{seconds}s</span>
	</div>
</div>

<style>
	.countdown {
		width: 100%;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.countdown-track {
		height: 9px;
		border: 1.5px solid var(--ink);
		border-radius: 999px;
		background: var(--paper-deep);
		overflow: hidden;
	}

	.countdown-fill {
		height: 100%;
		border-radius: 999px;
		background: var(--accent);
	}

	.countdown.urgent .countdown-fill {
		background: var(--danger);
	}

	.countdown-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 8px;
	}

	.countdown-label {
		font-size: 0.66rem;
		font-weight: 700;
		letter-spacing: 0.14em;
		text-transform: uppercase;
		color: var(--ink-mute);
	}

	.countdown-value {
		font-family: var(--font-display);
		font-size: 1.35rem;
		font-weight: 800;
		font-variant-numeric: tabular-nums;
		line-height: 1;
	}

	.countdown.urgent .countdown-value {
		color: var(--danger);
	}
</style>
