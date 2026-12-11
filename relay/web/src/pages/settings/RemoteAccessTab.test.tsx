import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { RemoteAccessResponse } from '@shared/tunnel';
import { RemoteAccessView } from './RemoteAccessTab';
import { connectionSummary, looksLikeTunnelToken, validatePublicAddress } from './remote-access-helpers';
import { SETTINGS_TABS, settingsTab } from './settings-helpers';

const noop = () => undefined;

function response(over: Partial<RemoteAccessResponse> = {}, status: Partial<RemoteAccessResponse['status']> = {}): RemoteAccessResponse {
  return {
    status: {
      state: 'off',
      connections: 0,
      locations: [],
      message: 'Remote access is off: no tunnel token is set.',
      routes: [],
      originUrl: 'http://localhost:8090',
      version: null,
      since: '2026-12-10T00:00:00.000Z',
      ...status,
    },
    tokenSet: false,
    tokenSource: null,
    publicAddress: '',
    effectivePublicAddress: 'https://203.0.113.7',
    effectiveSource: 'ip',
    letsEncryptSkipped: false,
    ...over,
  };
}

describe('Settings → Remote access', () => {
  it('is a settings tab', () => {
    expect(SETTINGS_TABS.map((t) => t.id)).toContain('remote');
    expect(settingsTab('remote')).toBe('remote');
  });

  it('off: explains it in plain words, asks for the token, shows the Cloudflare checklist with the tunnel port', () => {
    const out = renderToStaticMarkup(<RemoteAccessView data={response()} onSaved={noop} />);
    expect(out).toContain('Optional: reach Relay Pro through a Cloudflare tunnel instead of forwarding ports 443 and 80');
    expect(out).toContain('forward TCP 443 and 80');
    expect(out).toContain('Save token');
    expect(out).toContain('type="password"');
    expect(out).toContain('localhost:8090');
    expect(out).toContain('Never forward 1935');
    expect(out).toContain('REMOTE-ACCESS.md');
    expect(out).toContain('https://203.0.113.7');
  });

  it('connected: status with locations, the routes, the address in use; the saved token is never shown', () => {
    const data = response(
      { tokenSet: true, tokenSource: 'settings', effectivePublicAddress: 'https://relay.example.com', effectiveSource: 'tunnel', letsEncryptSkipped: true },
      {
        state: 'connected',
        connections: 4,
        locations: ['ams05', 'fra08'],
        message: null,
        routes: [
          { hostname: 'relay.example.com', service: 'http://localhost:8090', reachesRelay: true },
          { hostname: 'obs.example.com', service: 'https://localhost:8443', reachesRelay: false },
        ],
      },
    );
    const out = renderToStaticMarkup(<RemoteAccessView data={data} onSaved={noop} />);
    expect(out).toContain('Connected');
    expect(out).toContain('Connected through 2 Cloudflare locations (ams05, fra08), 4 connections.');
    expect(out).toContain('relay.example.com');
    expect(out).toContain('Wrong service');
    expect(out).toContain('Replace');
    expect(out).toContain('Remove');
    expect(out).not.toContain('Save token');
    expect(out).toContain("doesn&#x27;t ask Let&#x27;s Encrypt");
  });

  it('TUNNEL_TOKEN: says the server sets it, no form', () => {
    const out = renderToStaticMarkup(<RemoteAccessView data={response({ tokenSet: true, tokenSource: 'env' }, { state: 'connecting', message: 'Connecting to Cloudflare…' })} onSaved={noop} />);
    expect(out).toContain('Set by TUNNEL_TOKEN');
    expect(out).not.toContain('Save token');
    expect(out).not.toContain('>Replace<');
    expect(out).toContain('Connecting to Cloudflare…');
  });

  it('error in plain words', () => {
    const out = renderToStaticMarkup(
      <RemoteAccessView data={response({ tokenSet: true, tokenSource: 'settings' }, { state: 'error', message: 'Cloudflare refused the tunnel token.' })} onSaved={noop} />,
    );
    expect(out).toContain('Needs attention');
    expect(out).toContain('alert-danger');
    expect(out).toContain('Cloudflare refused the tunnel token.');
  });

  it('helpers', () => {
    expect(validatePublicAddress('')).toBeNull();
    expect(validatePublicAddress('https://relay.example.com')).toBeNull();
    expect(validatePublicAddress('relay.example.com')).toMatch(/https:\/\//);
    expect(validatePublicAddress('https://relay.example.com/?x=1')).toMatch(/query string/);
    expect(looksLikeTunnelToken('cloudflared service install eyJhIjoiMDEyMzQ1Njc4OWFiY2RlZiJ9')).toBe(true);
    expect(looksLikeTunnelToken('hunter2')).toBe(false);
    expect(connectionSummary(response())).toBeNull();
    expect(connectionSummary(response({}, { state: 'connected', connections: 1, locations: ['ams05'] }))).toBe('Connected through 1 Cloudflare location (ams05), 1 connection.');
  });
});
