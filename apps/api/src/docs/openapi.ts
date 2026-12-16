// OpenAPI 3.0 contract, kept in code so tests can check it against the real routes.
const err = (description) => ({ description, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } });
const idemHeader = { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', minLength: 8, maxLength: 128 },
  description: 'Unique per logical request. Retrying with the same key and body returns the first result and never moves money twice. The same key with a different body returns 409 IDEMPOTENCY_KEY_REUSED.' };
const reauthHeader = { name: 'X-Reauth-Token', in: 'header', required: false, schema: { type: 'string' },
  description: 'From POST /auth/reauth. Required for transfers at or above the step-up threshold, reversals and dispute refunds.' };
const idParam = (name = 'id') => ({ name, in: 'path', required: true, schema: { type: 'string', format: 'uuid' } });
const pageParams = [
  { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
  { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } },
];
const json = (schema) => ({ 'application/json': { schema } });
const body = (schema) => ({ required: true, content: json(schema) });
const ok = (description, schema = { type: 'object' }) => ({ description, content: json(schema) });
const secured = [{ bearerAuth: [] }];
const std = { 400: err('Validation error'), 401: err('Not authenticated'), 403: err('Not allowed'), 429: err('Rate limited') };

export const openapi = {
  openapi: '3.0.3',
  info: {
    title: 'FinCore API',
    version: '1.0.0',
    description: [
      'Simulated digital wallet, double-entry ledger and payment platform. **No real money.** All balances are simulated.',
      '',
      '**Ledger semantics.** Every movement is one transaction with exactly one debit and one credit entry of equal amount. Balance = credits - debits. Entries are append-only; a mistake is fixed with a reversal, never an edit.',
      '**Transaction lifecycle.** `pending -> completed | failed`, and `completed -> reversed`. A transaction can be reversed once.',
      '**Amounts** are decimal strings with up to 4 decimals (e.g. `"250.50"`), never JSON floats.',
      '**Errors** always look like `{ "error": { "code", "message", "requestId", "details?" } }`. Quote `requestId` when asking for support.',
      '**Pagination** uses `limit` (max 100) and `offset`.',
      '**Test mode.** Run `npm run db:migrate && npm run db:seed`, then use the demo accounts. The sandbox provider is simulated; see `/webhooks/provider` for the signature scheme.',
    ].join('\n'),
  },
  servers: [{ url: '/api/v1' }],
  tags: [{ name: 'Auth' }, { name: 'Accounts' }, { name: 'Transfers' }, { name: 'Payments' }, { name: 'Disputes' }, { name: 'Operations' }, { name: 'AI assistant' }],
  components: {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    schemas: {
      Error: { type: 'object', required: ['error'], properties: { error: { type: 'object', required: ['code', 'message', 'requestId'],
        properties: { code: { type: 'string', example: 'INSUFFICIENT_FUNDS' }, message: { type: 'string' }, requestId: { type: 'string' }, details: { type: 'array', items: { type: 'object' } } } } } },
      Amount: { type: 'string', pattern: '^\\d{1,16}(\\.\\d{1,4})?$', example: '250.50' },
      Transaction: { type: 'object', properties: { id: { type: 'string', format: 'uuid' }, kind: { type: 'string', enum: ['transfer', 'deposit', 'refund', 'reversal', 'fee'] },
        state: { type: 'string', enum: ['pending', 'completed', 'failed', 'reversed'] }, amount: { $ref: '#/components/schemas/Amount' }, from_account_id: { type: 'string' }, to_account_id: { type: 'string' }, reference: { type: 'string', nullable: true } } },
      TransferRequest: { type: 'object', required: ['fromAccountId', 'toAccountId', 'amount'], properties: {
        fromAccountId: { type: 'string', format: 'uuid' }, toAccountId: { type: 'string', format: 'uuid' }, amount: { $ref: '#/components/schemas/Amount' }, reference: { type: 'string', maxLength: 140 } } },
    },
  },
  paths: {
    '/auth/register': { post: { tags: ['Auth'], summary: 'Create a customer account and first wallet', requestBody: body({ type: 'object', required: ['email', 'fullName', 'password'], properties: { email: { type: 'string' }, fullName: { type: 'string' }, password: { type: 'string', minLength: 10 } } }), responses: { 201: ok('Created'), 400: std[400], 409: err('EMAIL_TAKEN') } } },
    '/auth/login': { post: { tags: ['Auth'], summary: 'Log in. Returns an access token, or an MFA challenge when MFA is on', description: 'Rate limited per IP and email (429 LOGIN_RATE_LIMITED).', requestBody: body({ type: 'object', required: ['email', 'password'], properties: { email: { type: 'string' }, password: { type: 'string' } } }), responses: { 200: ok('Token or { mfaRequired, mfaToken }'), 401: err('Invalid email or password'), 429: std[429] } } },
    '/auth/mfa/verify': { post: { tags: ['Auth'], summary: 'Complete login with a 6 digit code (simulated authenticator)', requestBody: body({ type: 'object', required: ['mfaToken', 'code'], properties: { mfaToken: { type: 'string' }, code: { type: 'string' } } }), responses: { 200: ok('Access token'), 401: err('Invalid code') } } },
    '/auth/mfa/enroll': { post: { tags: ['Auth'], summary: 'Start MFA enrolment', security: secured, responses: { 200: ok('Pending confirmation'), ...std } } },
    '/auth/mfa/confirm': { post: { tags: ['Auth'], summary: 'Confirm MFA with a code', security: secured, requestBody: body({ type: 'object', properties: { code: { type: 'string' } } }), responses: { 200: ok('Enabled'), ...std } } },
    '/auth/reauth': { post: { tags: ['Auth'], summary: 'Step-up: re-enter password, get a 5 minute X-Reauth-Token', security: secured, requestBody: body({ type: 'object', properties: { password: { type: 'string' } } }), responses: { 200: ok('Reauth token'), ...std } } },
    '/auth/logout-all': { post: { tags: ['Auth'], summary: 'Revoke every session of the current user', security: secured, responses: { 204: { description: 'Revoked' }, ...std } } },
    '/auth/demo': { get: { tags: ['Auth'], summary: 'Is the one-click demo login enabled? Lists the demo accounts when it is', responses: { 200: ok('Demo status') } } },
    '/auth/demo-login': { post: { tags: ['Auth'], summary: 'Demo only: log in as one of the six fixed demo accounts without a password', description: 'Returns 404 unless the server runs with DEMO_LOGIN_ENABLED=true. Only the fixed @fincore.demo accounts can be used. Never enable on a real system.', requestBody: body({ type: 'object', required: ['persona'], properties: { persona: { type: 'string', enum: ['alice', 'bob', 'support', 'ops', 'finance', 'admin'] } } }), responses: { 200: ok('Access token'), 400: err('VALIDATION_ERROR'), 404: err('NOT_FOUND'), 429: err('DEMO_RATE_LIMITED') } } },
    '/auth/me': { get: { tags: ['Auth'], summary: 'Current user', security: secured, responses: { 200: ok('User'), 401: std[401] } } },
    '/accounts': {
      get: { tags: ['Accounts'], summary: 'List my wallets (staff: all wallets)', security: secured, parameters: pageParams, responses: { 200: ok('Page of accounts'), ...std } },
      post: { tags: ['Accounts'], summary: 'Open another wallet (max 5)', security: secured, responses: { 201: ok('Created'), 409: err('WALLET_LIMIT'), ...std } },
    },
    '/accounts/{id}': { get: { tags: ['Accounts'], summary: 'Get an account', security: secured, parameters: [idParam()], responses: { 200: ok('Account'), 404: err('Not found, or not yours') } } },
    '/accounts/{id}/status': { patch: { tags: ['Accounts'], summary: 'Freeze or unfreeze a wallet (finance admin, platform admin)', security: secured, parameters: [idParam()], requestBody: body({ type: 'object', properties: { status: { type: 'string', enum: ['active', 'frozen'] } } }), responses: { 200: ok('Updated'), ...std } } },
    '/accounts/{id}/transactions': { get: { tags: ['Accounts'], summary: 'Transaction history', security: secured, parameters: [idParam(), ...pageParams], responses: { 200: ok('Page of transactions'), 404: err('Not found') } } },
    '/accounts/{id}/statement': { get: { tags: ['Accounts'], summary: 'Statement with opening, running and closing balance. format=csv exports a file', security: secured,
      parameters: [idParam(), { name: 'from', in: 'query', required: true, schema: { type: 'string', format: 'date' } }, { name: 'to', in: 'query', required: true, schema: { type: 'string', format: 'date' } }, { name: 'format', in: 'query', schema: { type: 'string', enum: ['json', 'csv'] } }],
      responses: { 200: ok('Statement'), 400: std[400], 404: err('Not found') } } },
    '/beneficiaries': {
      get: { tags: ['Accounts'], summary: 'My beneficiaries', security: secured, responses: { 200: ok('List') } },
      post: { tags: ['Accounts'], summary: 'Save a beneficiary wallet', security: secured, requestBody: body({ type: 'object', required: ['accountId', 'nickname'], properties: { accountId: { type: 'string' }, nickname: { type: 'string' } } }), responses: { 201: ok('Created'), 409: err('BENEFICIARY_EXISTS or OWN_ACCOUNT'), 404: err('Account not found') } },
    },
    '/beneficiaries/{id}': { delete: { tags: ['Accounts'], summary: 'Remove a beneficiary', security: secured, parameters: [idParam()], responses: { 204: { description: 'Removed' }, 404: err('Not found') } } },
    '/transfers': { post: { tags: ['Transfers'], summary: 'Move simulated funds between wallets', security: secured, parameters: [idemHeader, reauthHeader],
      description: 'Atomic double-entry. Customers can pay their own wallets or saved beneficiaries. Amounts at or above the step-up threshold need X-Reauth-Token (403 STEP_UP_REQUIRED).',
      requestBody: body({ $ref: '#/components/schemas/TransferRequest' }),
      responses: { 201: ok('Transfer completed'), 200: ok('Replay of an earlier identical request (Idempotent-Replayed: true)'),
        409: err('IDEMPOTENCY_KEY_REUSED'), 422: err('INSUFFICIENT_FUNDS, BENEFICIARY_REQUIRED, ACCOUNT_NOT_ACTIVE, CURRENCY_MISMATCH'), ...std } } },
    '/transactions/{id}': { get: { tags: ['Transfers'], summary: 'Transaction with its ledger entries', security: secured, parameters: [idParam()], responses: { 200: ok('Transaction'), 404: err('Not found') } } },
    '/transactions/{id}/reverse': { post: { tags: ['Transfers'], summary: 'Reverse a completed transaction (finance admin, platform admin)', security: secured, parameters: [idParam(), idemHeader, reauthHeader],
      requestBody: body({ type: 'object', required: ['reason'], properties: { reason: { type: 'string' } } }),
      responses: { 201: ok('Reversal created'), 409: err('ALREADY_REVERSED'), 422: err('REVERSAL_INSUFFICIENT_FUNDS, CANNOT_REVERSE_REVERSAL'), ...std } } },
    '/payment-intents': { post: { tags: ['Payments'], summary: 'Create a simulated payment intent to add funds', security: secured, requestBody: body({ type: 'object', required: ['accountId', 'amount'], properties: { accountId: { type: 'string' }, amount: { $ref: '#/components/schemas/Amount' } } }), responses: { 201: ok('Created'), 404: err('Account not found') } } },
    '/payment-intents/{id}': { get: { tags: ['Payments'], summary: 'Get a payment intent', security: secured, parameters: [idParam()], responses: { 200: ok('Intent'), 404: err('Not found') } } },
    '/payment-intents/{id}/refunds': { post: { tags: ['Payments'], summary: 'Refund (full or partial) a succeeded payment (support, finance, platform)', security: secured, parameters: [idParam(), idemHeader], requestBody: body({ type: 'object', required: ['amount'], properties: { amount: { $ref: '#/components/schemas/Amount' } } }), responses: { 201: ok('Refund posted'), 422: err('REFUND_EXCEEDS_PAYMENT, NOT_REFUNDABLE, INSUFFICIENT_FUNDS'), ...std } } },
    '/webhooks/provider': { post: { tags: ['Payments'], summary: 'Signed provider webhook (simulated provider)', security: [],
      description: 'Header `X-Provider-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">` using WEBHOOK_SIGNING_SECRET. Requests older than 5 minutes are rejected. Events are deduplicated by event `id`, so replays return `duplicate: true` and change nothing.',
      requestBody: body({ type: 'object', required: ['id', 'type', 'data'], properties: { id: { type: 'string' }, type: { type: 'string', enum: ['payment.succeeded', 'payment.failed', 'settlement.failed'] }, data: { type: 'object', properties: { provider_ref: { type: 'string' } } } } }),
      responses: { 200: ok('{ received, duplicate, outcome }'), 401: err('WEBHOOK_SIGNATURE_INVALID') } } },
    '/disputes': {
      get: { tags: ['Disputes'], summary: 'My disputes (staff: all)', security: secured, parameters: pageParams, responses: { 200: ok('Page') } },
      post: { tags: ['Disputes'], summary: 'Raise a dispute on a transfer (customer)', security: secured, requestBody: body({ type: 'object', required: ['transactionId', 'reason'], properties: { transactionId: { type: 'string' }, reason: { type: 'string' } } }), responses: { 201: ok('Opened'), 409: err('DISPUTE_ALREADY_OPEN'), 422: err('NOT_DISPUTABLE') } },
    },
    '/disputes/{id}': { patch: { tags: ['Disputes'], summary: 'Move a dispute: investigating, resolved_refund (reverses the transfer), rejected', security: secured, parameters: [idParam(), reauthHeader], requestBody: body({ type: 'object', properties: { status: { type: 'string', enum: ['investigating', 'resolved_refund', 'rejected'] }, note: { type: 'string' } } }), responses: { 200: ok('Updated'), 409: err('INVALID_TRANSITION'), ...std } } },
    '/risk-alerts': { get: { tags: ['Operations'], summary: 'Risk alerts. Scores are decision support, not proof of fraud', security: secured, parameters: pageParams, responses: { 200: ok('Page'), 403: std[403] } } },
    '/risk-alerts/{id}': { patch: { tags: ['Operations'], summary: 'Mark an alert reviewed or dismissed', security: secured, parameters: [idParam()], requestBody: body({ type: 'object', properties: { status: { type: 'string', enum: ['reviewed', 'dismissed'] } } }), responses: { 200: ok('Updated') } } },
    '/audit-log': { get: { tags: ['Operations'], summary: 'Append-only audit trail', security: secured, parameters: [...pageParams, { name: 'entityType', in: 'query', schema: { type: 'string' } }, { name: 'entityId', in: 'query', schema: { type: 'string' } }], responses: { 200: ok('Page'), 403: std[403] } } },
    '/admin/ledger-health': { get: { tags: ['Operations'], summary: 'Reconciliation: debits equal credits, balances match entries, provider settlement status', security: secured, responses: { 200: ok('Health report'), 403: std[403] } } },
    '/ai/chat': { post: { tags: ['AI assistant'], summary: 'Ask the assistant (customers). Answers cite their sources and are generated, not verified', security: secured,
      description: 'Tools: get_balance (read), search_transactions (read), propose_transfer (write: only creates a pending proposal). 503 AI_DISABLED / AI_UNAVAILABLE never affect other endpoints. Limit: 20 per minute per user.',
      requestBody: body({ type: 'object', required: ['message'], properties: { message: { type: 'string', maxLength: 500 } } }), responses: { 200: ok('{ answer, sources[], promptVersion, correlationId, proposal? }'), 503: err('AI_DISABLED or AI_UNAVAILABLE'), 429: std[429] } } },
    '/ai/proposals/{id}/approve': { post: { tags: ['AI assistant'], summary: 'Human approval executes a proposed transfer (needs X-Reauth-Token)', security: secured, parameters: [idParam(), reauthHeader], responses: { 200: ok('Executed (idempotent)'), 403: err('STEP_UP_REQUIRED') } } },
    '/ai/proposals/{id}/reject': { post: { tags: ['AI assistant'], summary: 'Reject a proposal', security: secured, parameters: [idParam()], responses: { 200: ok('Rejected') } } },
  },
};
