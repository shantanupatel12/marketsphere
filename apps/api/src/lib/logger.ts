// Structured JSON logs. Never pass passwords, tokens or full request bodies into these fields.
export function log(level, message, fields = {}) {
  if (process.env.NODE_ENV === 'test' && !process.env.LOG_IN_TEST) return;
  process.stdout.write(`${JSON.stringify({ ts: new Date().toISOString(), level, message, ...fields })}\n`);
}
