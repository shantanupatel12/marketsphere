# Assessment 09 — Containerized financial stack

**Asked:** Dockerize frontend, API, analytics, database, cache and workers with non-root users, private networking, health checks, persistent storage, secret injection.

## What I built
`apps/api/Dockerfile`, `apps/web/Dockerfile`, `services/analytics/Dockerfile`, `docker-compose.yml`, `.env.example`

## How to verify
`docker compose up --build` (needs `.env`)

## Evidence
The CI `docker-build` job built all three images successfully on the first push. **Not verified:** I have not started the containers or run `docker compose up` end to end.

## Honest status (core): **Partial**
Three Dockerfiles (non-root user, HEALTHCHECK), compose with Postgres volume and health-gated start, secrets required from `.env` (compose fails if missing). **Missing:** cache and worker services (no Redis), isolated multiple networks, resource limits.

## AI / agentic extension: **Partial**
AI provider, model, prompt version and kill switch are env-configured; deterministic mock provider by default; no credentials baked in. **Gap:** no separate AI/agent service container.

*Simulated money, synthetic data. Status words: Complete = built and tested; Partial; Mocked; Missing. See `docs/REQUIREMENTS_CHECKLIST.md`.*
