import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SrtEncryptionResponse } from '@shared/srt';
import { srtActionQuestion, SrtEncryptionView } from './SrtEncryptionCard';

const PASS = 'Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFi';
const noop = () => undefined;

function data(over: Partial<SrtEncryptionResponse> = {}): SrtEncryptionResponse {
  return {
    enabled: true,
    passphrase: PASS,
    upgradeNotice: false,
    changedAt: null,
    srt: { enabled: true, port: 8890, latencyMs: 500, lanLatencyMs: 150, reason: null, encrypted: true },
    ...over,
  };
}

describe('Settings → OBS setup → SRT encryption', () => {
  it('on: the passphrase masked with copy, regenerate, the switch; never the passphrase in the page', () => {
    const out = renderToStaticMarkup(<SrtEncryptionView data={data()} onChange={noop} />);
    expect(out).toContain('SRT encryption');
    expect(out).toContain('SRT passphrase');
    expect(out).toContain('Copy');
    expect(out).toContain('Show');
    expect(out).toContain('Regenerate passphrase');
    expect(out).toContain('role="switch"');
    expect(out).toContain('aria-checked="true"');
    expect(out).not.toContain(PASS);
  });

  it('upgrade: says plainly that every SRT sender and SRT pull link has to be updated', () => {
    const out = renderToStaticMarkup(<SrtEncryptionView data={data({ upgradeNotice: true })} onChange={noop} />);
    expect(out).toContain('SRT is now encrypted.');
    expect(out).toContain('every SRT pull link has to be updated');
    expect(out).toContain('Every SRT sender');
    expect(out).toContain('Got it');
    expect(renderToStaticMarkup(<SrtEncryptionView data={data()} onChange={noop} />)).not.toContain('Got it');
  });

  it('off: says what off means and that it is for old senders', () => {
    const out = renderToStaticMarkup(<SrtEncryptionView data={data({ enabled: false })} onChange={noop} />);
    expect(out).toContain('aria-checked="false"');
    expect(out).toContain('only for old senders that can&#x27;t encrypt');
    expect(out).toContain('unencrypted');
  });

  it('regenerate asks first and says senders must be updated; feeds coming in: "Apply anyway"', () => {
    const ask = renderToStaticMarkup(<SrtEncryptionView data={data()} onChange={noop} initialAsk="regenerate" />);
    expect(ask).toContain('Make a new passphrase?');
    expect(ask).toContain('has to be updated');
    expect(ask).toContain('>Regenerate<');
    expect(ask).toContain('Cancel');
    const busy = renderToStaticMarkup(<SrtEncryptionView data={data()} onChange={noop} initialAsk="regenerate" initialBusy="A feed is coming in right now." />);
    expect(busy).toContain('A feed is coming in right now.');
    expect(busy).toContain('Apply anyway');
    expect(srtActionQuestion('on')).toMatch(/every SRT pull link has to be updated/);
    expect(srtActionQuestion('off')).toMatch(/unencrypted/);
  });
});
