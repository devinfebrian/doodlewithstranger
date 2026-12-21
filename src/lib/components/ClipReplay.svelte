<script lang="ts">
	import { CLIP_DRAW_MS, CLIP_SCRIBBLE_MS, type ClipPayload } from '#lib/clip.ts';
	import { OUTCOME_TEXT } from '#lib/outcome-text.ts';
	import {
		LOGICAL_CANVAS_SIZE,
		STROKE_STYLES,
		applyStrokeStyle,
		renderStrokeFull
	} from '#lib/stroke-render.ts';
	import type { StrokeView } from '#lib/protocol.ts';

	interface Props {
		clip: ClipPayload;
	}

	interface TimelineStroke {
		stroke: StrokeView;
		times: number[];
	}

	const MAX_DPR = 2;
	const CLIP_TOTAL_MS = CLIP_SCRIBBLE_MS + CLIP_DRAW_MS;

	let { clip }: Props = $props();

	let complete = $state(false);
	let canvasEls: Array<HTMLCanvasElement | undefined> = $state([undefined, undefined]);
	let canvasSizes: number[] = $state([0, 0]);
	let sizeSignature = $derived(canvasSizes.join(':'));

	let timelines = $derived(
		clip.rounds.map((round) => ({
			strokes: round.strokes.map((stroke) => ({
				stroke,
				times: stroke.points.map((point) =>
					stroke.kind === 'scribble'
						? (point.t / Math.max(1, round.durations.scribbleMs)) * CLIP_SCRIBBLE_MS
						: CLIP_SCRIBBLE_MS + (point.t / Math.max(1, round.durations.drawMs)) * CLIP_DRAW_MS
				)
			}))
		}))
	);

	let progress: number[][] = [];
	let geometryKeys: string[] = [];
	let frameId: number | null = null;
	let startedAt = 0;

	function resetProgress(): void {
		progress = timelines.map((timeline) => timeline.strokes.map(() => 0));
		geometryKeys = timelines.map(() => '');
	}

	function cancelFrame(): void {
		if (frameId !== null) {
			cancelAnimationFrame(frameId);
			frameId = null;
		}
	}

	function prepareCanvas(roundIndex: number) {
		const canvas = canvasEls[roundIndex];
		if (!canvas) return null;
		const size = canvas.clientWidth;
		if (size <= 0) return null;
		const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
		const backing = Math.max(1, Math.round(size * dpr));
		const key = String(backing);
		const resized =
			canvas.width !== backing || canvas.height !== backing || geometryKeys[roundIndex] !== key;
		if (canvas.width !== backing) canvas.width = backing;
		if (canvas.height !== backing) canvas.height = backing;
		const ctx = canvas.getContext('2d');
		if (!ctx) return null;
		const scale = backing / LOGICAL_CANVAS_SIZE;
		ctx.setTransform(scale, 0, 0, scale, 0, 0);
		ctx.globalAlpha = 1;
		return { ctx, key, resized };
	}

	function renderRoundProgress(roundIndex: number, elapsedMs: number): void {
		const prepared = prepareCanvas(roundIndex);
		if (!prepared) return;
		const { ctx, key, resized } = prepared;
		const timeline = timelines[roundIndex];
		if (!timeline) return;
		if (resized) {
			geometryKeys[roundIndex] = key;
			ctx.clearRect(0, 0, LOGICAL_CANVAS_SIZE, LOGICAL_CANVAS_SIZE);
			progress[roundIndex] = timeline.strokes.map(() => 0);
		}
		const drawn = progress[roundIndex] ?? (progress[roundIndex] = timeline.strokes.map(() => 0));
		for (let s = 0; s < timeline.strokes.length; s += 1) {
			const entry: TimelineStroke = timeline.strokes[s];
			const points = entry.stroke.points;
			let count = drawn[s] ?? 0;
			let target = count;
			while (target < points.length && entry.times[target] <= elapsedMs) target += 1;
			if (target <= count) continue;
			applyStrokeStyle(ctx, entry.stroke.kind);
			if (count === 0) {
				const first = points[0];
				ctx.beginPath();
				ctx.arc(
					first.x * LOGICAL_CANVAS_SIZE,
					first.y * LOGICAL_CANVAS_SIZE,
					STROKE_STYLES[entry.stroke.kind].width / 2,
					0,
					Math.PI * 2
				);
				ctx.fill();
				count = 1;
			}
			for (let i = Math.max(1, count); i < target; i += 1) {
				const from = points[i - 1];
				const to = points[i];
				if (from.x === to.x && from.y === to.y) continue;
				ctx.beginPath();
				ctx.moveTo(from.x * LOGICAL_CANVAS_SIZE, from.y * LOGICAL_CANVAS_SIZE);
				ctx.lineTo(to.x * LOGICAL_CANVAS_SIZE, to.y * LOGICAL_CANVAS_SIZE);
				ctx.stroke();
			}
			drawn[s] = target;
		}
	}

	function renderFinalRound(roundIndex: number): void {
		const prepared = prepareCanvas(roundIndex);
		if (!prepared) return;
		const { ctx, key } = prepared;
		ctx.clearRect(0, 0, LOGICAL_CANVAS_SIZE, LOGICAL_CANVAS_SIZE);
		const timeline = timelines[roundIndex];
		if (timeline) {
			for (const entry of timeline.strokes) renderStrokeFull(ctx, entry.stroke);
			progress[roundIndex] = timeline.strokes.map((entry) => entry.stroke.points.length);
		}
		geometryKeys[roundIndex] = key;
	}

	function renderFrame(elapsedMs: number): void {
		for (let index = 0; index < timelines.length; index += 1) {
			renderRoundProgress(index, elapsedMs);
		}
	}

	function renderFinalFrames(): void {
		for (let index = 0; index < timelines.length; index += 1) {
			renderFinalRound(index);
		}
	}

	function step(now: number): void {
		frameId = null;
		const elapsed = now - startedAt;
		if (elapsed >= CLIP_TOTAL_MS) {
			renderFinalFrames();
			complete = true;
			return;
		}
		renderFrame(elapsed);
		frameId = requestAnimationFrame(step);
	}

	function startPlayback(): void {
		cancelFrame();
		complete = false;
		resetProgress();
		if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
			renderFinalFrames();
			complete = true;
			return;
		}
		renderFrame(0);
		startedAt = performance.now();
		frameId = requestAnimationFrame(step);
	}

	$effect(() => {
		startPlayback();
		return () => cancelFrame();
	});

	$effect(() => {
		if (!sizeSignature) return;
		if (complete) renderFinalFrames();
	});
</script>

<section
	class="clip-replay"
	data-testid="clip-replay"
	data-clip-complete={complete ? 'true' : 'false'}
	aria-label="Clip replay"
>
	<div class="replay-bar">
		<p class="eyebrow">Two-round replay</p>
		<button
			type="button"
			class="btn btn--primary replay-button"
			data-testid="clip-replay-button"
			onclick={startPlayback}
		>
			Replay
		</button>
	</div>

	<div class="rounds">
		{#each clip.rounds as round, index (round.round)}
			<section
				class="round-panel"
				data-testid={`clip-round-${round.round}`}
				aria-label={`Round ${round.round}`}
			>
				<header class="round-head">
					<h2 class="display round-title">Round {round.round}</h2>
					<div class="roles">
						<div class="role">
							<span class="role-label">Scribbler</span>
							<span class="alias" data-testid={`clip-scribbler-${round.round}`}>
								{round.scribblerAlias}
							</span>
						</div>
						<div class="role">
							<span class="role-label">Finisher</span>
							<span class="alias" data-testid={`clip-finisher-${round.round}`}>
								{round.finisherAlias}
							</span>
						</div>
					</div>
				</header>

				<div class="canvas-frame">
					<canvas
						bind:this={canvasEls[index]}
						bind:clientWidth={canvasSizes[index]}
						class="canvas"
						data-testid={`clip-canvas-${round.round}`}
						aria-label={`Round ${round.round} drawing by Scribbler ${round.scribblerAlias} and Finisher ${round.finisherAlias}`}
					></canvas>
				</div>

				<article
					class="result-card"
					data-testid={`clip-result-${round.round}`}
					data-outcome={round.result.outcome}
					aria-label={`Round ${round.round} result`}
				>
					<dl class="result-grid">
						<div class="result-row">
							<dt>Category</dt>
							<dd>{round.result.category}</dd>
						</div>
						<div class="result-row">
							<dt>Label</dt>
							<dd>{round.result.label ?? 'No label'}</dd>
						</div>
						<div class="result-row">
							<dt>Guess</dt>
							<dd>{round.result.guess ?? 'No bet'}</dd>
						</div>
						<div class="result-row">
							<dt>Outcome</dt>
							<dd>{OUTCOME_TEXT[round.result.outcome]}</dd>
						</div>
					</dl>
				</article>
			</section>
		{/each}
	</div>
</section>

<style>
	.clip-replay {
		display: flex;
		flex-direction: column;
		gap: 14px;
		width: 100%;
		min-width: 0;
	}

	.replay-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 10px 14px;
	}

	.replay-button {
		min-height: 44px;
		min-width: 140px;
		padding: 0.55rem 1.4rem;
		font-size: 0.95rem;
	}

	.rounds {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 14px;
		align-items: start;
	}

	.round-panel {
		display: flex;
		flex-direction: column;
		gap: 10px;
		min-width: 0;
		padding: 14px;
		border: 2px solid var(--ink);
		border-radius: var(--radius-lg);
		background: rgba(252, 249, 243, 0.8);
		box-shadow: 4px 5px 0 rgba(28, 25, 22, 0.14);
	}

	.round-head {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: 6px 12px;
	}

	.round-title {
		font-size: 1.35rem;
	}

	.roles {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 12px;
		min-width: 0;
	}

	.role {
		display: inline-flex;
		align-items: baseline;
		gap: 5px;
		min-width: 0;
	}

	.role-label {
		font-size: 0.62rem;
		font-weight: 700;
		letter-spacing: 0.12em;
		text-transform: uppercase;
		color: var(--ink-mute);
	}

	.alias {
		font-family: var(--font-display);
		font-size: 1rem;
		font-weight: 700;
		font-style: italic;
		overflow-wrap: anywhere;
	}

	.canvas-frame {
		position: relative;
		width: 100%;
		aspect-ratio: 1 / 1;
		border: 3px solid var(--ink);
		border-radius: 20px;
		background: var(--paper-bright);
		box-shadow: 5px 6px 0 rgba(28, 25, 22, 0.14);
		overflow: hidden;
	}

	.canvas {
		display: block;
		width: 100%;
		height: 100%;
		background-color: #fbf7ef;
		background-image: radial-gradient(rgba(28, 25, 22, 0.09) 1px, transparent 1.3px);
		background-size: 18px 18px;
	}

	.result-card {
		display: flex;
		flex-direction: column;
		gap: 6px;
		min-width: 0;
		padding: 10px 12px;
		border: 2px solid var(--ink);
		border-radius: var(--radius-md);
		background: var(--paper-bright);
		box-shadow: 3px 4px 0 rgba(28, 25, 22, 0.12);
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
		min-width: 0;
		font-size: 0.88rem;
		font-weight: 600;
		color: var(--ink);
		overflow-wrap: anywhere;
	}

	@media (max-width: 640px) {
		.rounds {
			grid-template-columns: 1fr;
		}
	}
</style>
