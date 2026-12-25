/** The names of this computer. The service listens nowhere else. */
const OWN_NAMES = ["127.0.0.1", "localhost"];

/**
 * Tells whether a request may come from our own page or from other software on
 * this computer, and not from another website open in the browser.
 *
 * Browsers send the origin with every request that could change something or
 * whose answer a page could read. Other software sends none. The host is
 * checked too, because a website can point its own name at this computer, and
 * then its origin and host match.
 */
export function isOwnOrigin(
  host: string | undefined,
  origin: string | undefined,
): boolean {
  if (host === undefined || !URL.canParse(`http://${host}`)) return false;
  const own = new URL(`http://${host}`);
  if (!OWN_NAMES.includes(own.hostname)) return false;
  return origin === undefined || origin === own.origin;
}
