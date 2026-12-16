# MarketSphere Phase 1

MarketSphere is a backend-only multi-vendor marketplace built on the copied FinCore stack (Express, TypeScript, PostgreSQL, Zod, JWT authentication). The original FinCore folder is not modified.

## Setup

1. Copy `.env.example` to `.env` and set a new MarketSphere-only `DATABASE_URL`, `JWT_SECRET`, and `WEBHOOK_SIGNING_SECRET`.
2. From `apps/api`, run `npm ci`, then `npm run db:migrate` and `npm run db:seed:marketplace`.
3. Use the existing `/api/v1/auth` registration and login routes. The seed script creates one user per marketplace role, three seller storefronts, and 30 products; set `MARKETPLACE_SEED_PASSWORD` before running it.

The migration and seed commands are not run automatically and no database service is contacted by the test suite. Use only a newly provisioned MarketSphere database.

## API

Catalog reads (`GET /products` with `q`, `category`, `sort`, `limit`, and `offset`; `GET /products/:productId`) are public. Marketplace writes and customer data use the existing bearer-token authentication under `/api/v1`: `POST /auth/marketplace-demo-login` signs in only pre-seeded role users in non-production; sellers manage `/sellers`, `/sellers/:sellerId/products`, `/sellers/:sellerId/dashboard`, `/sellers/:sellerId/orders`, and `/settlements`; customers use `/cart`, `/cart/items/:skuId`, `/checkout`, `/orders`, `/orders/:orderId`, `/orders/:orderId/returns`, `/orders/:orderId/disputes`, and `/products/:productId/reviews`. Warehouse users have `/warehouse/orders`, `/warehouse/orders/:orderId/status`, `/inventory/:skuId/adjustments`, and `/reservations/release-expired`; support users can review `/returns` and `/disputes`; admins can use `/admin/dashboard`, `/admin/users`, `/admin/sellers`, `/admin/sellers/:sellerId`, `/coupons`, and refunds at `/payments/:paymentId/refunds`. `POST /webhooks/mock-payment` accepts only a valid timestamped HMAC signature in `X-Provider-Signature`. In non-production, an order owner can use `POST /payments/:paymentId/mock-event` to generate a signed payment event for local testing.

Checkout updates available and reserved inventory atomically in one transaction. Reservations expire after 15 minutes; warehouse/admin callers can release expired reservations with `POST /reservations/release-expired`. Payment provider event IDs and refund idempotency keys are unique in the database.

## Tests

`npm run test:marketplace` runs isolated service tests with in-memory mocks and does not read or connect to `DATABASE_URL`. The existing database-backed FinCore tests are separate from this Phase 1 test command.
