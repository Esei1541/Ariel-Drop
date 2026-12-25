const STORAGE_KEY = 'ariel-drop.viewer-id';

/** `crypto.randomUUID` is missing on pages that are not served over HTTPS. */
function randomUuid(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

let unsaved: string | null = null;

/** Names this browser to the server, which counts the bundles it has not shown here yet. */
export function viewerId(): string {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored) return stored;
    const created = unsaved ?? randomUuid();
    window.localStorage.setItem(STORAGE_KEY, created);
    return created;
  } catch {
    // Storage is blocked, so the id lasts as long as the page.
    unsaved ??= randomUuid();
    return unsaved;
  }
}
