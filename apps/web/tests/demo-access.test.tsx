import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DemoAccess, DemoState } from '../src/components/DemoAccess';

const sampleDemo: DemoState = {
  enabled: true,
  personas: [
    { key: 'alice', role: 'customer', email: 'alice@fincore.demo', name: 'Alice Customer', blurb: 'Funded wallet' },
    { key: 'bob', role: 'customer', email: 'bob@fincore.demo', name: 'Bob Customer', blurb: 'Receives money' },
    { key: 'support', role: 'support_agent', email: 'support@fincore.demo', name: 'Sam Support', blurb: 'Reads disputes' },
    { key: 'ops', role: 'operations_analyst', email: 'ops@fincore.demo', name: 'Olivia Ops', blurb: 'Ledger health' },
    { key: 'finance', role: 'finance_admin', email: 'finance@fincore.demo', name: 'Fiona Finance', blurb: 'Resolves disputes' },
    { key: 'admin', role: 'platform_admin', email: 'admin@fincore.demo', name: 'Adam Admin', blurb: 'Wallet freezes' },
  ],
};

describe('DemoAccess login section', () => {
  it('renders Try a Demo Account with all 6 role cards when enabled', () => {
    const html = renderToStaticMarkup(
      React.createElement(DemoAccess, {
        demo: sampleDemo,
        status: 'ready',
        busy: false,
        onSelect: () => undefined,
        onRetry: () => undefined,
      }),
    );
    expect(html).toContain('Try a Demo Account');
    for (const label of ['Demo · Customer', 'Demo · Support agent', 'Demo · Operations analyst', 'Demo · Finance admin', 'Demo · Platform admin']) {
      expect(html).toContain(label);
    }
    for (const email of ['alice@fincore.demo', 'bob@fincore.demo', 'support@fincore.demo', 'ops@fincore.demo', 'finance@fincore.demo', 'admin@fincore.demo']) {
      expect(html).toContain(email);
    }
  });

  it('renders nothing when demo login is disabled', () => {
    const html = renderToStaticMarkup(
      React.createElement(DemoAccess, {
        demo: { enabled: false, personas: [] },
        status: 'ready',
        busy: false,
        onSelect: () => undefined,
        onRetry: () => undefined,
      }),
    );
    expect(html).toBe('');
  });

  it('renders a cold-start message while loading and a Retry button on fetch error', () => {
    const loadingHtml = renderToStaticMarkup(
      React.createElement(DemoAccess, {
        demo: { enabled: false, personas: [] },
        status: 'loading',
        busy: false,
        onSelect: () => undefined,
        onRetry: () => undefined,
      }),
    );
    expect(loadingHtml).toContain('Checking demo account availability');

    const errorHtml = renderToStaticMarkup(
      React.createElement(DemoAccess, {
        demo: { enabled: false, personas: [] },
        status: 'error',
        busy: false,
        onSelect: () => undefined,
        onRetry: () => undefined,
      }),
    );
    expect(errorHtml).toContain('Retry');
  });

  it('does not render demo-account buttons on the Sign Up page', () => {
    const html = renderToStaticMarkup(
      React.createElement(DemoAccess, {
        mode: 'register',
        demo: sampleDemo,
        status: 'ready',
        busy: false,
        onSelect: () => undefined,
        onRetry: () => undefined,
      }),
    );
    expect(html).toBe('');
  });
});
