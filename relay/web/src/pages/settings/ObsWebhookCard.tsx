// Relay Pro §3: Settings → OBS → "OBS webhook". One URL per profile that an OBS script, Advanced
// Scene Switcher or a Stream Deck calls to say OBS records, streams or switched scenes
// (docs/API.md §20). Copy the URL, make a new one (the old one stops), or revoke it.

import { useState } from 'react';
import type { ObsWebhookInfo } from '@shared/obs-webhook';
import { api } from '../../api';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { ConfirmButton } from '../../components/ConfirmButton';
import { CopyField } from '../../components/CopyField';
import { toast } from '../../components/Toast';
import { errorMessage } from '../../state/errors';
import { useApi } from '../../state/hooks';

export const OBS_WEBHOOK_EXAMPLES = ['{ "recording": true }', '{ "streaming": false }', '{ "scene": "BRB", "canvas": "vertical" }'];

export function ObsWebhookCard({ profileId, profileName }: { profileId: string; profileName: string | null }) {
  const list = useApi(() => api.obsWebhooks(), []);
  const [busy, setBusy] = useState(false);
  const hook: ObsWebhookInfo | undefined = list.data?.items.find((i) => i.profileId === profileId);
  const name = profileName ?? 'this profile';

  const replace = (next: ObsWebhookInfo | null) => {
    if (!list.data) return;
    const others = list.data.items.filter((i) => i.profileId !== profileId);
    list.setData({ items: next ? [...others, next] : others });
  };

  const create = async () => {
    setBusy(true);
    try {
      const made = await api.createObsWebhook(profileId);
      replace(made);
      toast.success(hook ? 'New webhook URL. The old one no longer works: update your OBS script or Stream Deck.' : `Webhook URL made for ${name}.`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    try {
      await api.revokeObsWebhook(profileId);
      replace(null);
      toast.success('Webhook revoked. Calls to its URL are refused from now on.');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  // Not an admin (or an older server): nothing to show.
  if (list.error) return null;
  return <ObsWebhookView loaded={Boolean(list.data)} hook={hook ?? null} name={name} busy={busy} onCreate={create} onRevoke={revoke} />;
}

/** What the card shows (kept apart from the loading, for tests). */
export function ObsWebhookView({
  loaded,
  hook,
  name,
  busy,
  onCreate,
  onRevoke,
}: {
  loaded: boolean;
  hook: ObsWebhookInfo | null;
  name: string;
  busy: boolean;
  onCreate: () => Promise<void>;
  onRevoke: () => Promise<void>;
}) {
  return (
    <Card
      title="OBS webhook"
      subtitle={`For anything that isn't the CTD OBS plugin (an OBS script, Advanced Scene Switcher, a Stream Deck): it tells ${name} when OBS records, streams or switches scenes.`}
    >
      {!loaded ? (
        <p className="muted small">Loading…</p>
      ) : hook ? (
        <>
          <CopyField
            label="Webhook URL"
            value={hook.url}
            secret
            help="POST JSON to it. Anyone with the URL can say OBS is recording or streaming for this profile: keep it like a stream key."
          />
          {hook.lanUrl ? <CopyField label="On your network (plain HTTP)" value={hook.lanUrl} secret /> : null}
          <p className="muted small">
            Send one of: {OBS_WEBHOOK_EXAMPLES.map((e, i) => (
              <span key={e}>
                {i > 0 ? ', ' : ''}
                <code>{e}</code>
              </span>
            ))}
            . Overlays and CTD Live see it as if the plugin said it.
          </p>
          <div className="row">
            <ConfirmButton size="sm" confirmLabel="New URL? The old one stops working" onConfirm={onCreate} loading={busy}>
              New URL
            </ConfirmButton>
            <ConfirmButton size="sm" variant="ghost" confirmLabel="Revoke? Calls are refused" onConfirm={onRevoke}>
              Revoke
            </ConfirmButton>
          </div>
        </>
      ) : (
        <>
          <p className="muted small">No webhook yet for {name}.</p>
          <Button size="sm" onClick={() => void onCreate()} loading={busy}>
            Make a webhook URL
          </Button>
        </>
      )}
    </Card>
  );
}
