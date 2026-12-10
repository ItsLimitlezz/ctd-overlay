// Which templates the "New overlay" picker offers (Settings → Templates, 08 §8.2). A template that
// ships with the platform can be hidden from it; every other template is uninstalled instead.
//
// Hiding is about the picker only: nothing is deleted, the template stays installed and in the
// gallery (tagged Hidden), overlays already on it keep running and can still be upgraded, and an
// overlay can still be made from it through its own page or the API. Stored as one document,
// system/templates: { hidden: [ids] }.
const COLLECTION = 'system';
const DOC = 'templates';

export class ListingError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'ListingError';
    this.code = code;
  }
}

// templates: the registry (versions(id), fromPlatform(t)).
export function createTemplateListing({ store, templates }) {
  const read = () => {
    const ids = store.get(COLLECTION, DOC)?.data?.hidden;
    return new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []);
  };
  // Whether an id is one of the platform's own: a version of it came with the platform.
  const bundled = (id) => templates.versions(id).some((t) => templates.fromPlatform(t));

  return {
    bundled,
    // A template the platform no longer ships is offered again: only its own can be hidden.
    isHidden: (id) => bundled(id) && read().has(id),
    // Sets whether a bundled template is hidden; returns whether anything changed.
    setHidden(id, hidden) {
      if (!templates.versions(id).length) throw new ListingError(`${id} isn't installed.`, 'not-found');
      if (!bundled(id)) throw new ListingError(`${id} didn't come with the platform, so it is always in the new-overlay list: uninstall it to take it out.`, 'not-bundled');
      return store.transaction((tx) => {
        const doc = tx.get(COLLECTION, DOC);
        const ids = new Set(Array.isArray(doc?.data?.hidden) ? doc.data.hidden : []);
        if (ids.has(id) === hidden) return false;
        if (hidden) ids.add(id);
        else ids.delete(id);
        tx.put(COLLECTION, DOC, { ...(doc?.data || {}), hidden: [...ids].sort() });
        return true;
      });
    },
  };
}
