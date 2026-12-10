// Relay Pro §3: the OBS webhook (docs/API.md §20). A plain URL anything that isn't the CTD OBS
// plugin (an OBS script, Advanced Scene Switcher, a Stream Deck) calls to say OBS started or stopped
// recording or streaming, or switched scenes. One secret per profile; admins make and revoke it in
// Settings → OBS.

/** One profile's webhook, as Settings → OBS shows it (admins only: the URLs carry the secret). */
export interface ObsWebhookInfo {
  profileId: string;
  profileName: string;
  /** e.g. https://203.0.113.7/api/v1/hooks/obs/<secret> */
  url: string;
  /** The same over the LAN plain-HTTP port, or null when unknown. */
  lanUrl: string | null;
  createdAt: string;
  createdBy: string | null;
}

/** GET /api/obs-webhooks */
export interface ObsWebhookList {
  items: ObsWebhookInfo[];
}

/** POST /api/obs-webhooks: make (or replace) a profile's webhook. */
export interface CreateObsWebhookRequest {
  profileId: string;
}

/** What POST /api/v1/hooks/obs/<secret> takes: at least one of recording, streaming, scene. */
export interface ObsWebhookBody {
  recording?: boolean;
  streaming?: boolean;
  scene?: string;
  /** Which canvas `streaming` and `scene` are about (default landscape). */
  canvas?: 'landscape' | 'vertical';
}
