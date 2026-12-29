<script lang="ts">
	import Game from '#lib/components/Game.svelte';

	interface Props {
		data: { roomId: string };
	}

	let { data }: Props = $props();
</script>

<Game inviteRoomId={data.roomId} />
