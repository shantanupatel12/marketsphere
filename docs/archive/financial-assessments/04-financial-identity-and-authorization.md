# Assessment 04 — Financial identity and authorization

**Asked:** Secure sessions, MFA simulation, role-based operations access, transaction confirmation, sensitive-action reauthentication, audit trails, no plaintext credentials.

## What I built
`apps/api/src/auth/{tokens,middleware,totp}.ts`, `src/routes/auth.ts`, `src/lib/{password,rateLimit}.ts`

## How to verify
`npm test` (auth tests in `tests/api.test.ts`); try `/auth/reauth` and a transfer ≥ 10,000

## Evidence
Tests: scrypt hash stored (no plaintext), same 401 for wrong password/unknown user, login rate limit 429 + Retry-After, MFA flow, logout-all revokes tokens, reauth token cannot be used as access token, role gates

## Honest status (core): **Complete (with mocks)**
JWT HS256 access tokens (15 min) with `token_version` revocation, 5 roles, step-up re-auth for large transfers/reversals/dispute refunds/AI approval, audit rows. **Mocked:** MFA code is TOTP-style and shown by a non-production demo endpoint. **Gap:** no refresh tokens (an expired token sends the dashboard back to login); rate limiter is in memory. **Demo only:** with `DEMO_LOGIN_ENABLED=true` the server accepts a password-less login for the six fixed demo accounts (rate limited, audited as `auth.demo_login`, tested in `tests/demo-login.test.ts`). It is off by default and is not a pattern for real accounts.

## AI / agentic extension: **Partial**
Tool allowlist, Zod-validated tool arguments, human approval with approver recorded in the audit log, per-user rate limit, injection and cross-user tests (`ai.test.ts`, `ai-eval.test.ts`). **Gaps:** no PII redaction layer, no insecure-output-rendering test beyond React escaping, no indirect-injection test (no retrieval exists).

*Simulated money, synthetic data. Status words: Complete = built and tested; Partial; Mocked; Missing. See `docs/REQUIREMENTS_CHECKLIST.md`.*
