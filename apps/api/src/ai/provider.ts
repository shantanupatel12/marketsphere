// Provider boundary. The app only knows plan() and compose(). Swapping the provider is a config change.
// - "mock": deterministic, rule based, used for tests, demos and when no key is available.
// - "openai": any OpenAI-compatible chat endpoint (AI_BASE_URL, AI_MODEL, AI_API_KEY from the environment).
//   It is written to the same interface but is NOT exercised by the automated tests (no live calls in CI).
import { z } from 'zod';

export const planSchema = z.object({
  tool: z.enum(['get_balance', 'search_transactions', 'propose_transfer', 'none']),
  args: z.record(z.string(), z.any()).default({}),
});

export const mockProvider = {
  name: 'mock',
  async plan(message) {
    const m = message.toLowerCase();
    const send = m.match(/(?:send|transfer|pay)\s+(?:rs\.?\s*|inr\s*)?(\d+(?:\.\d{1,4})?)\s+(?:to|for)\s+([a-z0-9 _-]{1,40})/);
    if (send) return { tool: 'propose_transfer', args: { amount: send[1], toNickname: send[2].trim() } };
    if (/\b(balance|how much|funds)\b/.test(m)) return { tool: 'get_balance', args: {} };
    if (/\b(transactions?|history|spen[dt]|payments?|statement|recent)\b/.test(m)) return { tool: 'search_transactions', args: { limit: 5 } };
    return { tool: 'none', args: {} };
  },
  async compose({ tool, result }) {
    if (tool === 'get_balance') {
      return result.accounts.length
        ? result.accounts.map((a) => `${a.name}: ${a.balance} ${a.currency}`).join('; ') + ' (simulated balances)'
        : 'You have no wallets yet.';
    }
    if (tool === 'search_transactions') {
      return result.transactions.length
        ? `Your ${result.transactions.length} most recent transactions: ` + result.transactions.map((t) => `${t.direction === 'in' ? '+' : '-'}${t.amount} (${t.kind}, ${t.state})`).join('; ')
        : 'I found no transactions yet.';
    }
    if (tool === 'propose_transfer') {
      return `I prepared a transfer of ${result.proposal.arguments.amount} to "${result.beneficiary}". Nothing has moved yet: please review and approve it below.`;
    }
    return 'I can show your balance, list recent transactions, or prepare a transfer to a saved beneficiary for your approval.';
  },
};

export function openAiProvider(env = process.env) {
  const call = async (messages, timeoutMs) => {
    const res = await fetch(`${env.AI_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.AI_API_KEY}` },
      body: JSON.stringify({ model: env.AI_MODEL, messages, temperature: 0, max_tokens: 300 }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`provider status ${res.status}`);
    return ((await res.json()) as any).choices?.[0]?.message?.content ?? '';
  };
  return {
    name: 'openai',
    async plan(message, { systemPrompt, timeoutMs }) {
      const out = await call([
        { role: 'system', content: `${systemPrompt}\nReply ONLY with JSON: {"tool":"get_balance|search_transactions|propose_transfer|none","args":{}}` },
        { role: 'user', content: message },
      ], timeoutMs);
      return planSchema.parse(JSON.parse(out));
    },
    async compose({ tool, result }, { systemPrompt, timeoutMs }) {
      return call([
        { role: 'system', content: systemPrompt },
        { role: 'user', content: `Summarise this tool result for the customer in one or two sentences. Tool: ${tool}. Data: ${JSON.stringify(result)}` },
      ], timeoutMs);
    },
  };
}

export const getProvider = (cfg, env = process.env) => (cfg.aiProvider === 'openai' ? openAiProvider(env) : mockProvider);
