// Settings → API → "OBS on your computer": what Test connection says, by the way Relay reached OBS
// (the CTD OBS plugin's uplink, or dialling OBS on the network).
import { describe, expect, it } from 'vitest';
import { obsTestText } from './ApiTab';

describe('obsTestText', () => {
  it('dialled: names the address', () => {
    expect(
      obsTestText({ ok: true, via: 'dial', host: '192.0.2.40', port: 4455, uplink: null, obsVersion: '31.1.2', obsWebSocketVersion: '5.6.2' }),
    ).toBe('Connected to OBS 31.1.2 (WebSocket 5.6.2) at 192.0.2.40:4455.');
  });

  it('over the uplink: names the plugin and says no port is needed', () => {
    expect(
      obsTestText({
        ok: true,
        via: 'uplink',
        host: null,
        port: null,
        uplink: { appId: 'ctd-obs-plugin-studio', name: 'Studio PC' },
        obsVersion: '31.1.2',
        obsWebSocketVersion: null,
      }),
    ).toBe('Connected to OBS 31.1.2 through Studio PC (connected from OBS, no port needed).');
  });
});
