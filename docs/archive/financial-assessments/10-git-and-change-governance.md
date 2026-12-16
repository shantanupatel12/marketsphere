# Assessment 10 — Git and change governance

**Asked:** Reviewed changes for ledger and calculation logic, protected branches, migration reviews, semantic commits, release tags, safe hotfix workflow.

## What I built
`.github/pull_request_template.md`, `.github/CODEOWNERS.example`, `.gitignore`, `.env.example`

## How to verify
Rename `CODEOWNERS.example` to `CODEOWNERS` with your username; enable branch protection in GitHub settings

## Evidence
Nothing automated to show. **Pending owner action:** commit history, PRs, tags and branch protection must be done on GitHub by the repository owner.

## Honest status (core): **Partial**
Templates and ownership map are provided. The actual governance evidence (protected branch, reviewed PRs, semantic commits, a release tag, a hotfix demo) does **not exist yet**.

## AI / agentic extension: **Partial**
Prompts are versioned files with owner, version and rationale (`src/ai/prompts.ts`); rollback via `AI_PROMPT_VERSION`; local eval command `npm run ai:eval`. **Gap:** no PR history showing prompt review yet.

*Simulated money, synthetic data. Status words: Complete = built and tested; Partial; Mocked; Missing. See `docs/REQUIREMENTS_CHECKLIST.md`.*
