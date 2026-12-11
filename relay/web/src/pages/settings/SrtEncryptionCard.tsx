// Settings → OBS setup → SRT encryption (docs/SRT.md → Encryption): the server's SRT passphrase,
// masked with copy, regenerate (asks first) and on/off. Server-wide, not per profile.

import { useState } from 'react';
import type { SrtEncryptionResponse } from '@shared/srt';
import { api } from '../../api';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { CopyField } from '../../components/CopyField';
import { Spinner } from '../../components/Spinner';
import { toast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
import { errorMessage, isApiError } from '../../state/errors';
import { useApi } from '../../state/hooks';

/** What a change asks first (and, when feeds are coming in, whether to apply it anyway). */
export type SrtEncryptionAction = 'on' | 'off' | 'regenerate';

export const SRT_UPDATE_SENDERS =
  'Every SRT sender (OBS over SRT, BELABOX, Moblin, extra feeds sent over SRT) and every SRT pull link has to be updated with its new address from Relay; until then it can\'t connect. RTMP is not affected.';

export function srtActionQuestion(action: SrtEncryptionAction): string {
  switch (action) {
    case 'on':
      return `Turn SRT encryption on? ${SRT_UPDATE_SENDERS}`;
    case 'off':
      return 'Turn SRT encryption off? SRT then travels unencrypted, and the stream key in the address is the only lock. Senders and pull links that carry the passphrase have to be updated with the address without it.';
    case 'regenerate':
      return `Make a new passphrase? The current one stops working at once. ${SRT_UPDATE_SENDERS}`;
  }
}

export function SrtEncryptionCard() {
  const res = useApi(() => api.srtEncryption(), []);
  if (!res.data) {
    return (
      <Card title="SRT encryption">
        {res.error ? (
          <p className="small muted">
            Couldn't load SRT encryption: {res.error}{' '}
            <Button size="sm" onClick={res.reload} loading={res.loading}>
              Try again
            </Button>
          </p>
        ) : (
          <div className="row muted">
            <Spinner size="sm" /> Loading…
          </div>
        )}
      </Card>
    );
  }
  return <SrtEncryptionView data={res.data} onChange={res.setData} />;
}

export interface SrtEncryptionViewProps {
  data: SrtEncryptionResponse;
  onChange: (next: SrtEncryptionResponse) => void;
  /** Tests: start with a question open. */
  initialAsk?: SrtEncryptionAction | null;
  /** Tests: the "feeds are coming in" refusal. */
  initialBusy?: string | null;
}

export function SrtEncryptionView({ data, onChange, initialAsk = null, initialBusy = null }: SrtEncryptionViewProps) {
  const [ask, setAsk] = useState<SrtEncryptionAction | null>(initialAsk);
  /** The server refused because feeds are coming in: its message; "Apply anyway" forces it. */
  const [liveRefusal, setLiveRefusal] = useState<string | null>(initialBusy);
  const [working, setWorking] = useState(false);

  const run = async (action: SrtEncryptionAction, force: boolean) => {
    setWorking(true);
    try {
      const next =
        action === 'regenerate' ? await api.regenerateSrtPassphrase({ force }) : await api.putSrtEncryption({ enabled: action === 'on', force });
      onChange(next);
      setAsk(null);
      setLiveRefusal(null);
      toast.warn(
        action === 'off'
          ? 'SRT encryption is off. Update SRT senders and pull links with the new addresses.'
          : action === 'on'
            ? 'SRT encryption is on. Update every SRT sender and SRT pull link with its new address.'
            : 'New SRT passphrase. Update every SRT sender and SRT pull link with its new address.',
      );
    } catch (err) {
      if (isApiError(err, 409, 'feeds_live')) setLiveRefusal(err.message);
      else toast.error(errorMessage(err));
    } finally {
      setWorking(false);
    }
  };

  const dismiss = async () => {
    try {
      onChange(await api.dismissSrtEncryptionNotice());
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const srtOff = !data.srt.enabled;

  return (
    <Card title="SRT encryption" subtitle="For the whole server, every profile and extra feed: a passphrase that encrypts SRT and SRTLA and is a second lock next to the stream key.">
      <div className="stack srt-encryption">
        {data.upgradeNotice && (
          <div className="alert alert-warn" role="alert">
            <strong>SRT is now encrypted.</strong> This version of Relay turned SRT encryption on with a new passphrase, and every SRT address now
            carries it. {SRT_UPDATE_SENDERS}
            <div>
              <Button size="sm" onClick={() => void dismiss()}>
                Got it
              </Button>
            </div>
          </div>
        )}
        <Toggle
          checked={data.enabled}
          busy={working && ask !== 'regenerate'}
          onChange={(on) => {
            setLiveRefusal(null);
            setAsk(on ? 'on' : 'off');
          }}
          label={data.enabled ? 'Encrypted: senders and readers need the passphrase' : 'Off: SRT travels unencrypted'}
        />
        {data.enabled ? (
          <p className="small muted">
            OBS, FFmpeg and pull link players get the passphrase inside the SRT address (<code>&amp;passphrase=…</code>), so copying the address
            from Relay is enough. BELABOX and Moblin have a passphrase field: paste it there (the SRTLA lines show it). A sender or player without
            it, or with an old one, is refused.
          </p>
        ) : (
          <p className="small muted">
            <strong>Off is only for old senders that can't encrypt.</strong> SRT packets then cross the internet readable by anyone on the way,
            and the stream key in the address is the only lock. RTMP never leaves your network either way.
          </p>
        )}
        <CopyField label="SRT passphrase" value={data.passphrase} secret help="Treat it like a password. It is the same for every feed on this server." />
        {srtOff && <p className="small muted">SRT itself is off on this server ({data.srt.reason ?? 'no reason given'}), so nothing uses the passphrase now.</p>}
        <div>
          <Button size="sm" variant="ghost" onClick={() => setAsk('regenerate')} disabled={working}>
            Regenerate passphrase
          </Button>
        </div>
        {ask && (
          <div className="alert alert-warn" role="alertdialog" aria-label="Confirm the SRT encryption change">
            <p>{srtActionQuestion(ask)}</p>
            {liveRefusal && <p>{liveRefusal}</p>}
            <div className="row">
              <Button size="sm" variant="danger" loading={working} onClick={() => void run(ask, liveRefusal !== null)}>
                {liveRefusal ? 'Apply anyway' : ask === 'on' ? 'Turn on' : ask === 'off' ? 'Turn off' : 'Regenerate'}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={working}
                onClick={() => {
                  setAsk(null);
                  setLiveRefusal(null);
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}
        {data.changedAt && <p className="small muted">Last changed {new Date(data.changedAt).toLocaleString()}.</p>}
      </div>
    </Card>
  );
}
