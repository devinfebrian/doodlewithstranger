# Agent rules

- **Pstack slash commands are plugin skills.** When the user sends `/correct`, `/no-prose`, `/reflect`, `/recall`, or another pstack command, find its installed skill under `~/.omp/plugins` (`skills/<command>/SKILL.md`) and read it before acting. Do not reinterpret the command as a generic English request.
- **Use the Svelte specialist for Svelte files.** Delegate creation, editing, or review of `.svelte`, `.svelte.ts`, and `.svelte.js` files to the `svelte-file-editor` subagent. It loads `svelte-code-writer` and `svelte-core-bestpractices` and validates with `svelte-autofixer`.
- **Verification docs point at checks, not counts.** Keep test totals and evidence-file counts out of README, decisions, verification skills, and feature recipes. Commands and test names are the source of truth.

| Rule | Enforced by |
| --- | --- |
| Pstack slash commands load their plugin `SKILL.md` before acting | This file (no repo hook can intercept user prompts) |
| Svelte file work goes through `svelte-file-editor` | `.omp/agents/svelte-file-editor.md`; `svelte-code-writer` skill trigger |
| No hardcoded test or evidence totals in verification docs | Counts removed; `.cursor/skills/verify-doodle/` commands and test names are the source of truth |
