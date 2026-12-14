# Forge agent rules

`spec.md` at the repository root is the single source of truth for this project.

## Before any task
1. Read `spec.md` in full, not just the current phase. The conventions in §3 to §11 apply to every phase.
2. Find the current phase in §17 and its requirement ids in §13.
3. Read the code that already exists for those areas before writing new code.

## While working
- Build only the current phase's requirements. Do not start later phases.
- Follow the principles in §3 and the stack in §5. Do not add libraries, layers or services that the spec does not name.
- Every request body, response and event is a zod schema in `packages/common`, and types are inferred from it.
- Write tests first. Each requirement id with non-manual acceptance criteria appears in at least one test name, starting with its requirement id, e.g. `PRJ-4 refuses a 4th project on FREE`.
- Never call a real LLM in tests; use the AI SDK mock model.
- Never commit secrets or print them in logs.

## When the spec seems wrong
Stop and explain the problem. Propose the exact change to `spec.md`, wait for approval, then update the spec (including the change log in §19) before changing code.

## Finishing a phase
- `pnpm build && pnpm typecheck && pnpm lint && pnpm test` passes.
- Write a walkthrough listing each requirement id with its test, plus the result of each manual check.
- Show the phase's exit gate from §17 working.
