// Template versions in the admin UI, ordered as the platform orders them.

// SemVer precedence, as the platform orders versions (src/templates/registry.js).
export function compareVersions(a, b) {
  const parse = (v) => {
    const [core, pre] = String(v ?? '').split('+')[0].split(/-(.*)/s);
    return { nums: core.split('.').map(Number), pre: pre === undefined ? [] : pre.split('.') };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return (x.nums[i] || 0) < (y.nums[i] || 0) ? -1 : 1;
  if (!x.pre.length || !y.pre.length) return x.pre.length === y.pre.length ? 0 : x.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) < Number(q) ? -1 : 1;
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

// The version a release tag names ("v1.3.0", "takeover-v1.3.0" → "1.3.0"), or undefined: as the
// overlay summary reads it (src/connectors/summary.js versionOfTag).
export function versionOfTag(tag) {
  const m = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(String(tag ?? ''));
  return m ? m[1] : undefined;
}
