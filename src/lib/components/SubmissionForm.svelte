<script lang="ts">
	import { MAX_SUBMISSION_RAW_LENGTH, type MatchView } from '#lib/protocol.ts';
	import type { GameSession } from '#lib/client/session.svelte.ts';

	interface Props {
		session: GameSession;
		match: MatchView;
	}

	let { session, match }: Props = $props();

	let online = $derived(session.status === 'online');
	let isFinisher = $derived(match.self.roundRole === 'B');
	let submission = $derived(match.self.submission);
	let submitted = $derived(submission.submitted);

	let draft = $state('');

	function submitLabel(event: SubmitEvent): void {
		event.preventDefault();
		if (submitted || !online) return;
		session.submitLabel(draft);
	}

	function submitBet(event: SubmitEvent): void {
		event.preventDefault();
		if (submitted || !online) return;
		session.submitBet(draft);
	}
</script>

<form
	class="submission"
	aria-label={isFinisher ? 'Submit your label' : 'Submit your bet'}
	onsubmit={isFinisher ? submitLabel : submitBet}
	novalidate
>
	{#if isFinisher}
		<label class="field-label" for="label-input">Your label</label>
		<p class="field-hint">Name what you are drawing. You get one submission.</p>
		<div class="field-row">
			<input
				id="label-input"
				class="field-input"
				data-testid="label-input"
				type="text"
				maxlength={MAX_SUBMISSION_RAW_LENGTH}
				autocomplete="off"
				enterkeyhint="send"
				disabled={submitted}
				value={submitted ? (submission.text ?? '') : draft}
				oninput={(event) => {
					draft = event.currentTarget.value;
				}}
			/>
			<button
				class="submit-btn"
				type="submit"
				data-testid="label-submit"
				disabled={submitted || !online}
			>
				Submit label
			</button>
		</div>
		{#if submitted}
			<p class="submitted" data-testid="label-submitted" role="status">
				Label submitted: <strong>{submission.text ?? ''}</strong>
			</p>
		{/if}
	{:else}
		<label class="field-label" for="bet-input">Your guess (bet)</label>
		<p class="field-hint">Bet on the label your partner will write. One guess only.</p>
		<div class="field-row">
			<input
				id="bet-input"
				class="field-input"
				data-testid="bet-input"
				type="text"
				maxlength={MAX_SUBMISSION_RAW_LENGTH}
				autocomplete="off"
				enterkeyhint="send"
				disabled={submitted}
				value={submitted ? (submission.text ?? '') : draft}
				oninput={(event) => {
					draft = event.currentTarget.value;
				}}
			/>
			<button
				class="submit-btn"
				type="submit"
				data-testid="bet-submit"
				disabled={submitted || !online}
			>
				Submit bet
			</button>
		</div>
		{#if submitted}
			<p class="submitted" data-testid="bet-submitted" role="status">
				Bet submitted: <strong>{submission.text ?? ''}</strong>
			</p>
		{/if}
	{/if}
</form>

<style>
	.submission {
		display: flex;
		flex-direction: column;
		gap: 6px;
		width: 100%;
		max-width: 440px;
		margin: 0 auto;
		padding: 12px 14px;
		border: 2px solid var(--ink);
		border-radius: var(--radius-md);
		background: var(--paper-bright);
		box-shadow: 4px 5px 0 rgba(28, 25, 22, 0.14);
		min-width: 0;
	}

	.field-label {
		font-family: var(--font-display);
		font-size: 1.15rem;
		font-weight: 800;
		color: var(--ink);
	}

	.field-hint {
		font-size: 0.8rem;
		color: var(--ink-soft);
	}

	.field-row {
		display: flex;
		flex-direction: column;
		gap: 8px;
		min-width: 0;
	}

	.field-input {
		width: 100%;
		min-width: 0;
		min-height: 48px;
		padding: 10px 13px;
		border: 2px solid var(--ink);
		border-radius: var(--radius-md);
		background: #fffdf8;
		color: var(--ink);
		font-family: var(--font-body);
		font-size: 1rem;
		line-height: 1.3;
	}

	.field-input:focus-visible {
		outline: 3px solid var(--accent);
		outline-offset: 2px;
	}

	.field-input:disabled {
		opacity: 0.6;
		background: var(--paper);
	}

	.submit-btn {
		min-height: 48px;
		padding: 0.65rem 1.25rem;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--accent);
		color: var(--ink);
		font-family: var(--font-body);
		font-size: 0.95rem;
		font-weight: 700;
		cursor: pointer;
		box-shadow: 0 3px 0 var(--ink);
		transition:
			transform 140ms ease,
			box-shadow 140ms ease,
			background-color 140ms ease;
	}

	.submit-btn:hover:not(:disabled) {
		background: var(--accent-bright);
		transform: translateY(-1px);
		box-shadow: 0 4px 0 var(--ink);
	}

	.submit-btn:active:not(:disabled) {
		transform: translateY(2px);
		box-shadow: 1px 0 0 var(--ink);
	}

	.submit-btn:focus-visible {
		outline: 3px solid var(--accent);
		outline-offset: 3px;
	}

	.submit-btn:disabled {
		opacity: 0.45;
		cursor: not-allowed;
		box-shadow: none;
	}

	.submitted {
		font-size: 0.88rem;
		color: var(--ink-soft);
		overflow-wrap: anywhere;
	}

	.submitted strong {
		color: var(--ink);
	}

	@media (min-width: 520px) {
		.field-row {
			flex-direction: row;
			align-items: stretch;
		}

		.field-input {
			flex: 1;
		}

		.submit-btn {
			flex: none;
			white-space: nowrap;
		}
	}
</style>
