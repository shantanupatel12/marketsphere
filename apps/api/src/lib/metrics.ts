// Tiny Prometheus-style counters. Enough to show request volume, errors and latency buckets.
const counters = new Map();
const inc = (name, labels = {}, by = 1) => {
  const key = `${name}${Object.keys(labels).length ? `{${Object.entries(labels).map(([k, v]) => `${k}="${v}"`).join(',')}}` : ''}`;
  counters.set(key, (counters.get(key) || 0) + by);
};
export const metrics = {
  inc,
  render: () => [...counters.entries()].map(([k, v]) => `${k} ${v}`).sort().join('\n') + '\n',
  reset: () => counters.clear(),
};
