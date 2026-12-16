export type DemoPersona = { key: string; role: string; email?: string; name: string; blurb: string };
export type DemoState = { enabled: boolean; personas: DemoPersona[] };
export type DemoStatus = 'loading' | 'ready' | 'error';

export const ROLE_LABEL: Record<string, string> = {
  customer: 'Customer',
  support_agent: 'Support agent',
  operations_analyst: 'Operations analyst',
  finance_admin: 'Finance admin',
  platform_admin: 'Platform admin',
};

type Props = {
  mode?: 'login' | 'register';
  demo: DemoState;
  status: DemoStatus;
  busy: boolean;
  onSelect: (persona: string) => void;
  onRetry: () => void;
};

/** Renders the one-click "Try a Demo Account" selector on the Login view only. */
export function DemoAccess({ mode = 'login', demo, status, busy, onSelect, onRetry }: Props) {
  if (mode !== 'login') return null;
  if (status === 'loading') {
    return (
      <div className="demo">
        <h2>Try a Demo Account</h2>
        <p className="muted">Checking demo account availability… the free server can take up to 50 seconds to wake up.</p>
      </div>
    );
  }
  if (status === 'error') {
    return (
      <div className="demo">
        <h2>Try a Demo Account</h2>
        <p className="muted">Demo accounts could not be loaded (the backend may still be waking up).{' '}
          <button type="button" className="ghost" onClick={onRetry}>Retry</button>
        </p>
      </div>
    );
  }
  if (!demo.enabled || !demo.personas.length) return null;

  return (
    <div className="demo">
      <h2>Try a Demo Account</h2>
      <p className="muted">
        One click, no password. Simulated money only.{' '}
        {busy ? 'Signing in… the free server can take up to 50 seconds to wake up.' : 'Pick a role to explore what it can do.'}
      </p>
      <div className="demo-grid">
        {demo.personas.map((p) => (
          <button key={p.key} type="button" className="ghost demo-btn" disabled={busy} onClick={() => onSelect(p.key)}>
            <strong>{p.name}</strong>
            <span className="pill">Demo · {ROLE_LABEL[p.role] || p.role}</span>
            {p.email && <span className="muted"><code>{p.email}</code></span>}
            <span className="muted">{p.blurb}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
