# Submission package — FinCore

1. Public GitHub repository: `https://github.com/shantanupatel12/fincore`
2. Live URL (web): `https://fincore-web-ecru.vercel.app` — API base: `https://fincore-api-a8cz.onrender.com` (free tier sleeps ~50 s)
3. Unlisted YouTube demo: `<pending>`
4. Description (4–5 lines): FinCore is a simulated digital wallet with a double-entry PostgreSQL ledger. Transfers are atomic, idempotent and concurrency-safe, with reversals, refunds, disputes and statements. Payments arrive through HMAC-signed webhooks with replay protection (provider simulated). A Python FastAPI service does Decimal fee, interest and risk-flag calculations. A mock-model AI assistant can propose transfers that only a human can approve. Built with Express + TypeScript, Next.js, PostgreSQL, 78 API test cases currently present (pending GitHub Actions verification on the final code) and an incident drill.
5. PDF report: use README + `docs/evidence/` + `docs/REQUIREMENTS_CHECKLIST.md`.

## Demo Access (for evaluators)

- **Available roles:** `alice@fincore.demo` (`customer`), `bob@fincore.demo` (`customer`), `support@fincore.demo` (`support_agent`), `ops@fincore.demo` (`operations_analyst`), `finance@fincore.demo` (`finance_admin`), `admin@fincore.demo` (`platform_admin`).
- **How it works:** On the Login page (hidden on Sign Up), click any card under **Try a Demo Account** (`POST /api/v1/auth/demo-login`). Login is **passwordless** (`DEMO_LOGIN_ENABLED=true` on the backend; disabled by default). Accounts and initial balances seed automatically on first use.
- **Step-up credentials:** Without `SEED_DEMO_PASSWORD` set on the backend, random unguessable passwords are generated so password login and step-up checks remain blocked. Set `SEED_DEMO_PASSWORD` (12+ chars) in the Render dashboard only if step-up actions (large transfers, refunds, AI approval) should accept a deployer-chosen password.
- **Required live environment variables:** Render API needs `DEMO_LOGIN_ENABLED=true` and `CORS_ORIGIN=https://fincore-web-ecru.vercel.app`; Vercel Web needs `NEXT_PUBLIC_API_BASE_URL=https://fincore-api-a8cz.onrender.com`.

**Do not claim** CI green, deployment, HTTPS or backups until you have real evidence for each.
