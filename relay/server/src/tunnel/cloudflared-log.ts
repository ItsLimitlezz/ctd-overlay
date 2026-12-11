// cloudflared's log, read line by line (Relay runs it with `--output json`). Pure functions: the
// supervisor (supervisor.ts) turns these events into the tunnel's status.
//
// Messages relied on (cloudflared 2026.11.2 source): "Registered tunnel connection" (connIndex,
// location), "Unregistered tunnel connection" / "Connection terminated" / "Lost connection with the
// edge" (connIndex), "Updated to new configuration" (config: the remotely managed ingress as JSON),
// "Register tunnel error from server side" (Unauthorized = a bad token), "edge discovery: …" (can't
// reach Cloudflare), "Version X (Checksum …)", and the plain-text "Provided Tunnel token is not
// valid." printed before it exits. Anything else is just logged.

export interface IngressRule {
  hostname: string;
  service: string;
}

export type CloudflaredEvent =
  | { kind: 'version'; version: string }
  | { kind: 'connected'; index: number; location: string | null }
  | { kind: 'disconnected'; index: number }
  | { kind: 'config'; rules: IngressRule[] }
  | { kind: 'bad-token' }
  | { kind: 'unauthorized' }
  | { kind: 'unreachable'; detail: string }
  | { kind: 'error'; detail: string };

export interface ParsedLine {
  level: 'debug' | 'info' | 'warn' | 'error';
  /** The line in words, for Relay's own log (the caller redacts it). */
  text: string;
  event: CloudflaredEvent | null;
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function int(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 256 ? v : null;
}

function levelOf(v: unknown): ParsedLine['level'] {
  switch (v) {
    case 'error':
    case 'fatal':
    case 'panic':
      return 'error';
    case 'warn':
      return 'warn';
    case 'debug':
    case 'trace':
      return 'debug';
    default:
      return 'info';
  }
}

/** The public hostnames of a remotely managed tunnel's configuration (the `config` field). */
export function ingressRules(config: string): IngressRule[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(config);
  } catch {
    return [];
  }
  const ingress = (parsed as { ingress?: unknown } | null)?.ingress;
  if (!Array.isArray(ingress)) return [];
  const rules: IngressRule[] = [];
  for (const rule of ingress.slice(0, 100)) {
    const hostname = str((rule as { hostname?: unknown } | null)?.hostname);
    const service = str((rule as { service?: unknown } | null)?.service);
    if (hostname && service && hostname.length <= 253 && service.length <= 512) rules.push({ hostname: hostname.toLowerCase(), service });
  }
  return rules;
}

const TOKEN_INVALID_RE = /tunnel token is not valid/i;

/** One line of cloudflared's output (JSON with --output json; plain text for usage errors). */
export function parseCloudflaredLine(raw: string): ParsedLine | null {
  const line = raw.trim();
  if (!line) return null;
  if (!line.startsWith('{')) {
    if (TOKEN_INVALID_RE.test(line)) return { level: 'error', text: line, event: { kind: 'bad-token' } };
    return { level: /\b(ERR|error|failed)\b/.test(line) ? 'warn' : 'debug', text: line, event: null };
  }
  let o: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(line);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { level: 'debug', text: line, event: null };
    o = parsed as Record<string, unknown>;
  } catch {
    return { level: 'debug', text: line, event: null };
  }
  const level = levelOf(o.level);
  const message = str(o.message) ?? '';
  const error = str(o.error);
  const text = error ? `${message}: ${error}` : message;
  const index = int(o.connIndex);

  let event: CloudflaredEvent | null = null;
  if (message === 'Registered tunnel connection' && index !== null) {
    event = { kind: 'connected', index, location: str(o.location) };
  } else if ((message === 'Unregistered tunnel connection' || message === 'Connection terminated' || message === 'Lost connection with the edge') && index !== null) {
    event = { kind: 'disconnected', index };
  } else if (message === 'Updated to new configuration') {
    const config = str(o.config);
    event = { kind: 'config', rules: config ? ingressRules(config) : [] };
  } else if (/^Version \S+/.test(message)) {
    event = { kind: 'version', version: /^Version (\S+)/.exec(message)![1]! };
  } else if (TOKEN_INVALID_RE.test(text)) {
    event = { kind: 'bad-token' };
  } else if (level === 'error' && /unauthorized|invalid tunnel secret/i.test(text)) {
    event = { kind: 'unauthorized' };
  } else if (level === 'error' && /edge discovery|DNS query failed|failed to dial|no such host|i\/o timeout|network is unreachable/i.test(text)) {
    event = { kind: 'unreachable', detail: error ?? message };
  } else if (level === 'error' && /Serve tunnel error|Register tunnel error/i.test(message)) {
    event = { kind: 'error', detail: error ?? message };
  }
  return { level, text, event };
}
