// Settings → Remote access (Relay Pro §5): the optional Cloudflare tunnel that Relay opens itself, an
// alternative to forwarding 443/80 to Relay's own HTTPS. Off unless a token is set; write-only.

import { useEffect, useState, type FormEvent } from 'react';
import type { RemoteAccessResponse } from '@shared/tunnel';
import { api } from '../../api';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { ConfirmButton } from '../../components/ConfirmButton';
import { EmptyState } from '../../components/EmptyState';
import { Field } from '../../components/Field';
import { Spinner } from '../../components/Spinner';
import { TextInput } from '../../components/TextInput';
import { toast } from '../../components/Toast';
import { errorMessage } from '../../state/errors';
import { useApi } from '../../state/hooks';
import {
  connectionSummary,
  looksLikeTunnelToken,
  REMOTE_ACCESS_DOCS_URL,
  SOURCE_LABEL,
  TUNNEL_STATE,
  validatePublicAddress,
} from './remote-access-helpers';

const REFRESH_MS = 5_000;

export function RemoteAccessTab() {
  const remote = useApi(() => api.remoteAccess(), []);

  // Follow the tunnel's state while the tab is open.
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') remote.reload();
    }, REFRESH_MS);
    return () => clearInterval(t);
  }, [remote.reload]);

  if (!remote.data) {
    return (
      <Card>
        {remote.error ? (
          <EmptyState
            title="Couldn't load remote access"
            description={remote.error}
            action={
              <Button onClick={remote.reload} loading={remote.loading}>
                Try again
              </Button>
            }
          />
        ) : (
          <div className="row muted">
            <Spinner size="sm" /> Loading…
          </div>
        )}
      </Card>
    );
  }
  return <RemoteAccessView data={remote.data} onSaved={(res) => remote.setData(res)} />;
}

/** The tab once loaded (exported for tests). */
export function RemoteAccessView({ data, onSaved }: { data: RemoteAccessResponse; onSaved: (res: RemoteAccessResponse) => void }) {
  return (
    <>
      <Card title="Remote access" subtitle="Optional: reach Relay Pro through a Cloudflare tunnel instead of forwarding ports 443 and 80.">
        <div className="stack">
          <p>
            The usual way in from outside is to forward TCP 443 and 80 to Relay, which gets its own Let's Encrypt certificate
            (Settings → HTTPS). A tunnel is the alternative, for example behind CGNAT: Relay connects out to Cloudflare, and Cloudflare
            brings you back to it, so the web UI, CTD Live on your phone and CTD OBS away from home use your tunnel's{' '}
            <code>https://</code> address. It needs a domain on Cloudflare. Off until you paste a token.
          </p>
          <TunnelStatusView data={data} />
          <TokenForm data={data} onSaved={onSaved} />
        </div>
      </Card>
      <div className="settings-grid">
        <PublicAddressCard data={data} onSaved={onSaved} />
        <Checklist data={data} />
      </div>
    </>
  );
}

function TunnelStatusView({ data }: { data: RemoteAccessResponse }) {
  const s = data.status;
  const state = TUNNEL_STATE[s.state];
  const summary = connectionSummary(data);
  return (
    <div className="stack-sm" aria-live="polite">
      <dl className="kv kv-start">
        <dt>Tunnel</dt>
        <dd>
          <Badge tone={state.tone} dot pulse={s.state === 'connecting'}>
            {state.label}
          </Badge>{' '}
          {summary && <span className="muted small">{summary}</span>}
        </dd>
        {s.routes.length > 0 && (
          <>
            <dt>Public hostnames</dt>
            <dd>
              <ul className="tunnel-routes">
                {s.routes.map((r) => (
                  <li key={`${r.hostname} ${r.service}`}>
                    <span className="mono">{r.hostname}</span> → <span className="mono">{r.service}</span>{' '}
                    {r.reachesRelay ? <Badge tone="success">OK</Badge> : <Badge tone="warn">Wrong service</Badge>}
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
        <dt>Address in use</dt>
        <dd>
          <span className="mono">{data.effectivePublicAddress}</span> <span className="faint small">(from {SOURCE_LABEL[data.effectiveSource]})</span>
        </dd>
      </dl>
      {s.message && s.state !== 'off' && <div className={`alert ${s.state === 'error' ? 'alert-danger' : 'alert-warn'}`}>{s.message}</div>}
      {data.letsEncryptSkipped && (
        <p className="field-help">
          While a tunnel token is set, Relay doesn't ask Let's Encrypt for a certificate (<code>TLS_MODE=auto</code>): once its current one
          runs out, its own HTTPS port serves its self-signed certificate, on your network and on a forwarded 443 alike. Use the tunnel
          or the 443/80 forward, not both (Settings → HTTPS).
        </p>
      )}
    </div>
  );
}

function TokenForm({ data, onSaved }: { data: RemoteAccessResponse; onSaved: (res: RemoteAccessResponse) => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (data.tokenSource === 'env') {
    return (
      <Field label="Tunnel token" help="Set on the server with the TUNNEL_TOKEN environment variable, which wins over Settings. Change or remove it there, then restart Relay.">
        <div className="row">
          <Badge tone="info">Set by TUNNEL_TOKEN</Badge>
        </div>
      </Field>
    );
  }

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!looksLikeTunnelToken(value)) {
      setError("Paste the tunnel token from the Cloudflare dashboard: a long code starting with eyJ (or the whole install command that holds it).");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.putTunnelToken(value);
      setValue('');
      setEditing(false);
      onSaved(res);
      toast.success('Tunnel token saved. Relay is connecting to Cloudflare.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    try {
      onSaved(await api.deleteTunnelToken());
      toast.success('Tunnel token removed. Remote access is off.');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  if (data.tokenSet && !editing) {
    return (
      <Field label="Tunnel token" help="Saved encrypted on the server. It is never shown again; replace it if you rotated it in Cloudflare.">
        <div className="row">
          <Badge tone="success">Saved</Badge>
          <Button size="sm" onClick={() => setEditing(true)}>
            Replace
          </Button>
          <ConfirmButton size="sm" variant="ghost" onConfirm={remove} confirmLabel="Click again to turn remote access off">
            Remove
          </ConfirmButton>
        </div>
      </Field>
    );
  }

  return (
    <form className="stack-sm" onSubmit={(e) => void save(e)} noValidate>
      <Field
        label="Tunnel token"
        error={error}
        help="From Cloudflare: Zero Trust → Networks → Tunnels → your tunnel → the install command. Paste the token, or the whole command."
      >
        <TextInput
          type="password"
          mono
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="off"
          placeholder="eyJhIjoi…"
          value={value}
          onValueChange={(v) => {
            setValue(v);
            setError(null);
          }}
          disabled={busy}
        />
      </Field>
      <div className="form-actions">
        <Button type="submit" variant="primary" loading={busy} disabled={!value.trim()}>
          Save token
        </Button>
        {editing && (
          <Button
            variant="ghost"
            onClick={() => {
              setEditing(false);
              setValue('');
              setError(null);
            }}
            disabled={busy}
          >
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}

function PublicAddressCard({ data, onSaved }: { data: RemoteAccessResponse; onSaved: (res: RemoteAccessResponse) => void }) {
  const [value, setValue] = useState(data.publicAddress);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!dirty) setValue(data.publicAddress);
  }, [data.publicAddress, dirty]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const problem = validatePublicAddress(value);
    setError(problem);
    if (problem || busy) return;
    setBusy(true);
    try {
      const res = await api.putRemoteAccess(value.trim());
      onSaved(res);
      setDirty(false);
      toast.success('Public address saved.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Public address" subtitle="The address Relay puts in outside links.">
      <form className="stack-sm" onSubmit={(e) => void save(e)} noValidate>
        <Field
          label="Public address"
          error={error}
          help={
            <>
              Used for the phone's QR code, OBS away from home, overlay and chat overlay links and sign-in redirects. Leave it empty to
              use the tunnel's public hostname by itself (now <span className="mono">{data.effectivePublicAddress}</span>). The same
              setting as Settings → General → Public base URL.
            </>
          }
        >
          <TextInput
            type="url"
            inputMode="url"
            mono
            autoComplete="off"
            spellCheck={false}
            placeholder="https://relay.example.com"
            value={value}
            onValueChange={(v) => {
              setValue(v);
              setDirty(true);
              setError(null);
            }}
            disabled={busy}
          />
        </Field>
        <div className="form-actions">
          <Button type="submit" variant="primary" loading={busy} disabled={!dirty || value.trim() === data.publicAddress}>
            Save
          </Button>
        </div>
      </form>
    </Card>
  );
}

function Checklist({ data }: { data: RemoteAccessResponse }) {
  const origin = data.status.originUrl || 'http://localhost:8090';
  return (
    <Card title="Set it up in Cloudflare" subtitle="A free Cloudflare account and a domain on Cloudflare.">
      <ol className="steps">
        <li>
          In Cloudflare: <strong>Zero Trust → Networks → Tunnels → Create a tunnel</strong>, type <strong>Cloudflared</strong>, any name.
        </li>
        <li>Copy the token from the install command it shows and paste it above. You don't need to install anything: Relay runs it.</li>
        <li>
          Add a <strong>public hostname</strong> (e.g. <span className="mono">relay.example.com</span>) with service type <strong>HTTP</strong>{' '}
          and URL <span className="mono">{origin.replace(/^http:\/\//, '')}</span>.
        </li>
        <li>
          The tunnel replaces the 443 and 80 forwards: with a token set Relay stops renewing its Let's Encrypt certificate, so remove
          them. <strong>Never forward 1935.</strong>
        </li>
        <li>
          Video from OBS outside your network can't use the tunnel: forward only UDP 8890 (SRT), and UDP 5000 for SRTLA, with SRT encryption on
          (Settings → OBS setup).
        </li>
      </ol>
      <p className="field-help">
        <a href={REMOTE_ACCESS_DOCS_URL} target="_blank" rel="noreferrer">
          Step-by-step guide
        </a>{' '}
        (also: what a tunnel can't carry, and how remote OBS video gets in over encrypted SRT instead).
      </p>
    </Card>
  );
}
