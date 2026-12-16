# MarketSphere deployment and demo

- Repository: [shantanupatel12/marketsphere](https://github.com/shantanupatel12/marketsphere)
- Storefront: [marketsphere-chi.vercel.app](https://marketsphere-chi.vercel.app)
- API: [marketsphere-h4cf.onrender.com](https://marketsphere-h4cf.onrender.com)
- API health: [`/health`](https://marketsphere-h4cf.onrender.com/health) and [`/ready`](https://marketsphere-h4cf.onrender.com/ready)

MarketSphere is a multi-vendor storefront with a PostgreSQL-backed Express API and optional FastAPI recommendations. The catalog, cart, checkout and payment simulator are implemented; payments and recommendation AI are mocked, not connected to external providers.

## Login and demo access

The seeded MarketSphere users are `customer@marketsphere.demo`, `seller@marketsphere.demo`, `warehouse@marketsphere.demo`, `support@marketsphere.demo`, and `admin@marketsphere.demo`. Production login uses the password set when the MarketSphere seed was run; passwords are not documented here. One-click MarketSphere demo login is disabled in production. Keep the legacy passwordless FinCore demo login disabled.

The mock payment simulator is suitable only for controlled demonstrations. It is not a real payment provider and should not be enabled for public commerce.
