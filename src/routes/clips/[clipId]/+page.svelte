<script lang="ts">
	import type { ClipPayload } from '#lib/clip.ts';
	import ClipReplay from '#lib/components/ClipReplay.svelte';

	interface Props {
		data: { clip: ClipPayload };
	}

	let { data }: Props = $props();
</script>

<svelte:head>
	<title>Doodle clip</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<main class="clip-page" data-testid="clip-page">
	<header class="clip-header">
		<a class="back-link" href="/">Back to Doodle</a>
		<div class="clip-heading">
			<p class="eyebrow">Shareable replay</p>
			<h1 class="display clip-title">Doodle clip</h1>
		</div>
		<p class="clip-subtitle">A two-round drawing replay. Unlisted — anyone with the link can watch.</p>
	</header>

	<ClipReplay clip={data.clip} />
</main>

<style>
	.clip-page {
		display: flex;
		flex-direction: column;
		gap: 16px;
		width: 100%;
		max-width: 960px;
		margin: 0 auto;
		padding: 20px 16px 40px;
	}

	.clip-header {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 6px;
	}

	.back-link {
		font-size: 0.82rem;
		font-weight: 700;
		color: var(--accent-deep);
		text-decoration: none;
	}

	.back-link:hover {
		text-decoration: underline;
	}

	.back-link:focus-visible {
		outline: 3px solid var(--accent);
		outline-offset: 3px;
		border-radius: 4px;
	}

	.clip-heading {
		display: flex;
		flex-direction: column;
		gap: 3px;
	}

	.clip-title {
		font-size: clamp(1.9rem, 5vw, 2.6rem);
	}

	.clip-subtitle {
		max-width: 48ch;
		font-size: 0.92rem;
		color: var(--ink-soft);
	}
</style>
