// Relay Pro §3: Settings → OBS → "OBS webhook", and the built-in Studio token in Settings → API.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ApiTokenInfo } from '@shared/types';
import { TokensCard } from './ApiTab';
import { ObsWebhookView } from './ObsWebhookCard';

const asyncNoop = async () => undefined;
const SECRET = 'q'.repeat(43);
const hook = {
  profileId: 'default',
  profileName: 'Miami or Bust',
  url: `https://203.0.113.7/api/v1/hooks/obs/${SECRET}`,
  lanUrl: `http://192.168.1.20:30080/api/v1/hooks/obs/${SECRET}`,
  createdAt: '2026-12-10T20:00:00.000Z',
  createdBy: 'admin',
};

describe('ObsWebhookView', () => {
  it('no webhook yet: offers to make one', () => {
    const out = renderToStaticMarkup(<ObsWebhookView loaded hook={null} name="Miami or Bust" busy={false} onCreate={asyncNoop} onRevoke={asyncNoop} />);
    expect(out).toContain('OBS webhook');
    expect(out).toContain('No webhook yet for Miami or Bust');
    expect(out).toContain('Make a webhook URL');
  });

  it('a webhook: its URLs masked until shown, examples, New URL and Revoke', () => {
    const out = renderToStaticMarkup(<ObsWebhookView loaded hook={hook} name="Miami or Bust" busy={false} onCreate={asyncNoop} onRevoke={asyncNoop} />);
    expect(out).toContain('Webhook URL');
    expect(out).toContain('On your network');
    expect(out).not.toContain(SECRET);
    expect(out).toContain('{ &quot;recording&quot;: true }');
    expect(out).toContain('New URL');
    expect(out).toContain('Revoke');
  });
});

describe('the built-in Studio token in Settings → API', () => {
  const token: ApiTokenInfo = {
    id: 't1',
    name: 'Relay Pro Studio (built in)',
    scopes: ['chat:read', 'status:read', 'apps:read', 'apps:write'],
    profileId: null,
    prefix: 'ctd_pat_3fK9',
    createdAt: '2026-12-10T20:00:00.000Z',
    createdBy: null,
    lastUsedAt: null,
  };
  it('is marked built in, without Revoke; other tokens keep it', () => {
    const now = Date.parse('2026-12-10T21:00:00.000Z');
    const builtIn = renderToStaticMarkup(<TokensCard tokens={[{ ...token, builtIn: true }]} now={now} onNew={() => {}} onRevoke={asyncNoop} />);
    expect(builtIn).toContain('built in');
    expect(builtIn).not.toContain('>Revoke<');
    const plain = renderToStaticMarkup(<TokensCard tokens={[{ ...token, name: 'OBS plugin' }]} now={now} onNew={() => {}} onRevoke={asyncNoop} />);
    expect(plain).toContain('>Revoke<');
  });
});
