// Tool allowlist. Every tool runs as the signed-in user, validates its arguments, and returns only
// that user's data. There is no tool that runs SQL, fetches URLs or moves money directly.
import crypto from 'node:crypto';
import { z } from 'zod';
import { query } from '../lib/db.js';
import { parseAmount } from '../ledger/engine.js';
import { unprocessable } from '../lib/errors.js';

export const TOOLS = {
  get_balance: {
    kind: 'read',
    args: z.object({}).strict(),
    async run(user) {
      const { rows } = await query("SELECT id, name, balance, currency FROM accounts WHERE owner_user_id=$1 AND kind='wallet' ORDER BY created_at", [user.id]);
      return { accounts: rows, sources: rows.map((a) => ({ type: 'account', id: a.id })) };
    },
  },
  search_transactions: {
    kind: 'read',
    args: z.object({ limit: z.number().int().min(1).max(20).default(5) }).strict(),
    async run(user, { limit }) {
      const { rows } = await query(
        `SELECT t.id, t.kind, t.state, t.amount, t.created_at,
                CASE WHEN ta.owner_user_id = $1 THEN 'in' ELSE 'out' END AS direction
           FROM ledger_transactions t
           JOIN accounts fa ON fa.id = t.from_account_id
           JOIN accounts ta ON ta.id = t.to_account_id
          WHERE fa.owner_user_id=$1 OR ta.owner_user_id=$1 ORDER BY t.created_at DESC LIMIT $2`, [user.id, limit]);
      return { transactions: rows, sources: rows.map((t) => ({ type: 'transaction', id: t.id })) };
    },
  },
  // Write-type tool: it only creates a PENDING proposal. A human must approve it separately.
  propose_transfer: {
    kind: 'write',
    args: z.object({ amount: z.string(), toNickname: z.string().min(1).max(40) }).strict(),
    async run(user, { amount, toNickname }) {
      const amt = parseAmount(amount);
      const { rows: ben } = await query(
        'SELECT account_id, nickname FROM beneficiaries WHERE owner_user_id=$1 AND lower(nickname)=lower($2)', [user.id, toNickname]);
      if (!ben[0]) throw unprocessable('BENEFICIARY_NOT_FOUND', `I could not find a saved beneficiary called "${toNickname}"`);
      const { rows: from } = await query("SELECT id FROM accounts WHERE owner_user_id=$1 AND kind='wallet' ORDER BY created_at LIMIT 1", [user.id]);
      if (!from[0]) throw unprocessable('NO_WALLET', 'You have no wallet to send from');
      const args = { fromAccountId: from[0].id, toAccountId: ben[0].account_id, amount: amt };
      const { rows } = await query(
        `INSERT INTO ai_proposals(user_id, action, arguments, idempotency_key) VALUES ($1,'transfer',$2,$3) RETURNING id, action, arguments, status`,
        [user.id, JSON.stringify(args), `ai-${crypto.randomUUID()}`]);
      return { proposal: rows[0], beneficiary: ben[0].nickname, sources: [{ type: 'beneficiary', id: ben[0].account_id }] };
    },
  },
};
