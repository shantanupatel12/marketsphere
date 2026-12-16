# MarketSphere

MarketSphere is a multi-vendor e-commerce platform built with Next.js, Express (TypeScript), PostgreSQL and a FastAPI recommendation service. It includes catalog, cart, checkout, orders and a seller dashboard. Stock reservation, duplicate payment events, duplicate refunds and seller data isolation were verified with integration tests on PostgreSQL. Payments and AI responses are mocked for this assessment. Other partial features and known limitations are listed in the README.

## Live deployment

- Storefront: [marketsphere-chi.vercel.app](https://marketsphere-chi.vercel.app)
- API: [marketsphere-h4cf.onrender.com](https://marketsphere-h4cf.onrender.com)
- API liveness: [`/health`](https://marketsphere-h4cf.onrender.com/health)
- API readiness: [`/ready`](https://marketsphere-h4cf.onrender.com/ready)

The storefront and API use the same production deployment. The API's mock payment flow is for controlled demonstrations only; it is not a payment provider.

## Architecture

```mermaid
flowchart LR
  Browser[Next.js storefront and role dashboards] -->|REST /api/v1| API[Express TypeScript API]
  API -->|transactions, inventory, orders| DB[(PostgreSQL)]
  API -. optional HTTP with timeout .-> Reco[FastAPI analytics and mock recommendations]
  API -->|signed mock events| Webhook[Mock payment webhook]
  Reco -. unavailable .-> Fallback[Popular products from API database]
```

The recommendation service receives a bounded candidate list and purchase-history product IDs. It does not access the database directly or call an external AI provider. The API endpoint returns its own popular-product results when the service is unset, unavailable, or returns an invalid response.

## Data model

```mermaid
erDiagram
  USERS ||--o{ SELLERS : owns
  SELLERS ||--o{ PRODUCTS : lists
  PRODUCTS ||--o{ SKUS : has
  SKUS ||--|| INVENTORY : tracks
  SKUS ||--o{ STOCK_LEDGER : records
  USERS ||--o{ CARTS : owns
  CARTS ||--o{ CART_ITEMS : contains
  SKUS ||--o{ CART_ITEMS : selected
  USERS ||--o{ ORDERS : places
  ORDERS ||--|{ ORDER_ITEMS : contains
  SKUS ||--o{ ORDER_ITEMS : sold_as
  SELLERS ||--o{ ORDER_ITEMS : fulfills
  ORDERS ||--o{ PAYMENTS : paid_by
  ORDERS ||--o{ RESERVATIONS : holds
  ORDER_ITEMS ||--o{ RETURNS : may_return
  PRODUCTS ||--o{ REVIEWS : reviewed
  SELLERS ||--o{ SETTLEMENTS : receives
  ORDERS ||--o{ SETTLEMENTS : settles
  COUPONS ||--o{ ORDERS : discounts
```

## Local setup

Requirements: Docker Compose, or Node.js 22+, PostgreSQL, and Python 3.12 for the optional recommendation service.

1. Copy `.env.example` to `.env` and set local-only secrets. Do not copy credentials from FinCore or MediCore. Docker Compose uses its own local PostgreSQL service; it does not read a Neon URL.
2. Start the local stack with `docker compose up --build`. This starts local Postgres, API, web, and FastAPI analytics. API startup applies migrations to the Compose database.
3. Seed demo users and catalog in the API container with `docker compose exec api npm run db:seed:marketplace`. The command requires `MARKETPLACE_SEED_PASSWORD`.
4. Open the web app on port 3000. API health is at `/health`; API docs are in [`docs/marketsphere-openapi.json`](docs/marketsphere-openapi.json), and [`docs/marketsphere.postman_collection.json`](docs/marketsphere.postman_collection.json) can be imported into Postman.

For running services without Compose, configure a dedicated local MarketSphere database, install dependencies in `apps/api` and `apps/web`, then run `npm run db:migrate` and `npm run db:seed:marketplace` from `apps/api` before `npm start`. Start the web app with `npm run dev`; optionally run analytics from `services/analytics` with `uvicorn app.main:app --port 8000`. Configure the environment variable names in `.env.example`; do not commit `.env`.

The five seeded login emails are `customer@marketsphere.demo`, `seller@marketsphere.demo`, `warehouse@marketsphere.demo`, `support@marketsphere.demo`, and `admin@marketsphere.demo`. The seed script uses the locally configured `MARKETPLACE_SEED_PASSWORD`; no fixed password is bundled. In non-production, the UI's one-click MarketSphere login only signs in to these already-seeded users and requires `MARKETPLACE_DEMO_LOGIN_ENABLED=true`. The route is disabled by default and always returns 404 in production. The separate legacy FinCore demo-login route is kept disabled in the Render blueprint.

## API surfaces

- Public catalog: `GET /api/v1/products`, `GET /api/v1/products/{productId}`.
- Recommendations: `GET /api/v1/recommendations?limit=12`; optional comma-separated product UUIDs can be supplied in `history`.
- Customer flow: authenticated cart endpoints, `POST /api/v1/checkout`, orders and return requests.
- Seller, warehouse, support, and admin endpoints require bearer auth, role checks, and seller ownership checks where applicable.
- Payment uses `POST /api/v1/webhooks/mock-payment` with the configured signature. It is a simulator, not a payment provider.

The API source uses the existing `/api/v1/docs` Swagger UI for the original FinCore routes; the marketplace-specific contract is published separately in `docs/marketsphere-openapi.json`.

## Assessment status

These are the 15 assessment headings retained from the source project. Statuses describe the current MarketSphere copy and evidence available here; they do not imply that the original financial workflows are marketplace features. Detailed inherited assessment documents are preserved in [`docs/archive/financial-assessments/`](docs/archive/financial-assessments/).

| # | Assessment | Status | Evidence / limitation |
|---:|---|---|---|
| 01 | Financial customer frontend | Partial | Marketplace UI and role views exist; customer browse-to-paid-mock-order and seller visibility passed browser E2E. Broader financial UI is not part of this copy. |
| 02 | Financial REST APIs | Partial | Marketplace routes and validation exist; targeted real-PostgreSQL checkout, payment, refund, and seller-ownership scenarios passed. Other routes and production operations are not exhaustively verified. |
| 03 | Double-entry ledger database | Partial | Legacy ledger remains, and marketplace migrations were applied to the verified new database. Ledger-specific reconciliation against that database was not tested. |
| 04 | Financial identity and authorization | Partial | JWT auth and marketplace roles exist; customer/seller demo login and seller ownership denial were verified. Full production auth and MFA flows remain unverified. |
| 05 | Python financial calculations | Partial | Decimal calculation service is retained; not a marketplace pricing engine. |
| 06 | FastAPI risk analytics | Partial | Rule-based risk endpoint and mock product recommendations exist; Python tests pass, but there is no external AI or production analytics validation. |
| 07 | Transfer consistency engine | Partial | Legacy ledger implementation is retained; the marketplace stock-concurrency test passed, but financial-transfer concurrency was not tested against PostgreSQL. |
| 08 | Payment and notification integrations | Mocked | Signed mock payment was exercised end to end; no real payment provider, email, or SMS integration is implemented. |
| 09 | Containerized financial stack | Partial | Dockerfiles and Compose configuration exist; Docker/Compose build and runtime were not verified. |
| 10 | Git and change governance | Partial | A dedicated repository is used for this copy; branch-protection and review-governance settings are unverified. |
| 11 | Secure financial CI/CD | Partial | GitHub Actions typecheck/test/build jobs are configured and corresponding local checks pass; hosted CI, image scanning, and deployment were not verified. |
| 12 | Ledger and payment testing | Partial | API unit tests passed 7/7 and real-PostgreSQL marketplace tests passed 4/4; ledger reconciliation and real-provider tests remain unverified. |
| 13 | Financial API contracts | Partial | Marketplace OpenAPI and Postman files exist; the spec is not an exhaustive contract for every route. |
| 14 | Secure deployment and recovery | Not implemented | Deployment instructions and health checks are present, but no deployment, encrypted backup, or restore drill was performed. |
| 15 | Financial incident simulation | Partial | Legacy incident script/report are present; no incident drill was run against the MarketSphere database. |

## Phase 3 results

| Check | Result | Evidence |
|---|---|---|
| Database identity and initial schema gate | Passed | The user-supplied MarketSphere endpoint identifier matched; the read-only pre-migration catalog check found zero user tables. |
| Migrations | Passed | Four marketplace migration records were applied. |
| Seed | Passed | Five users, three sellers, and 30 products were present. |
| Real PostgreSQL integration | Passed | Four tests passed: concurrent checkouts for the last item, duplicate payment webhook, duplicate refund, and seller A read/edit denial for seller B's product. |
| Browser end to end | Passed | Customer demo login, catalog browse, add-to-cart, checkout, mock payment, customer order detail, and seller order visibility all succeeded. |

No source FinCore or MediCore database was accessed. The payment in the browser flow was simulated; no real payment was collected. The MarketSphere database is already migrated and seeded; do not rerun the seed against it.

## Checks and current limits

**Latest local checks:** `apps/api`: `npm run typecheck` passed; `npm test` passed 8/8 isolated tests; `npm run test:integration:marketplace` previously passed 4/4 against the existing MarketSphere PostgreSQL database. `apps/web`: `npm run typecheck` passed, `npm test` passed 15/15, and `npm run build` passed. `services/analytics`: `python -m pytest -q` previously passed 12/12 with one upstream Starlette/httpx deprecation warning. The integration suite used unique fixtures and cleanup; no seed was rerun.

Docker/Compose builds, hosted GitHub Actions, Render/Vercel deployment, external payment providers, encrypted backups, and restore drills are not verified here. One-click MarketSphere demo login is limited to non-production; the Render blueprint keeps the legacy FinCore passwordless demo login disabled.

## Deployment configuration

Use a new, empty MarketSphere database. Before any first migration or seed, verify the connection points to the new MarketSphere database and that it is not the FinCore or MediCore database. The API's Render start command runs migrations, so do not attach an unverified database.

1. Create a Render PostgreSQL service for a new MarketSphere environment and a Render web service from this repository. Set the API service root directory to `apps/api`, build command to `npm ci --include=dev`, start command to `npm run db:migrate && npm run start`, and health-check path to `/health`.
2. Set these environment variable **names** in the API service: `NODE_ENV`, `PORT`, `DATABASE_URL`, `JWT_SECRET`, `WEBHOOK_SIGNING_SECRET`, `CORS_ORIGIN`, `MARKETPLACE_SEED_PASSWORD`, `DEMO_LOGIN_ENABLED`, `MARKETPLACE_DEMO_LOGIN_ENABLED`, `ALLOW_PAYMENT_SIMULATOR`, `ANALYTICS_SERVICE_URL`, `ANALYTICS_SERVICE_KEY`. Keep secret values only in the hosting dashboard; leave both passwordless demo-login flags disabled.
3. Optionally create a second Render web service for FastAPI, root directory `services/analytics`, build command `pip install -r requirements.txt`, start command `uvicorn app.main:app --host 0.0.0.0 --port $PORT`, and health-check path `/health`. Set `ANALYTICS_SERVICE_KEY` there to the same secret used by the API, then set the API's `ANALYTICS_SERVICE_URL` to this service. If analytics is unavailable, the API still serves popular products.
4. For a separate new empty database only, confirm the target before the first migration and set `MARKETPLACE_SEED_PASSWORD` before seeding once with `npm run db:seed:marketplace`. The Phase 3 MarketSphere database is already seeded; do not rerun it.
5. Import the repository in Vercel, set the root directory to `apps/web`, select Next.js, and set `NEXT_PUBLIC_API_BASE_URL` to `https://marketsphere-h4cf.onrender.com`. The web app also falls back to this API in production if the variable is missing or points at localhost.
6. Set the API's `CORS_ORIGIN` to `https://marketsphere-chi.vercel.app`. Verify API `/health` and `/ready`, load the storefront, and sign in with one of the seeded users.

The deployment settings above describe the current services. The live endpoints are listed at the top of this document.
