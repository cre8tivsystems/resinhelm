/** The names of this computer. */
const OWN_NAMES = ["127.0.0.1", "localhost", "[::1]"];

/**
 * Tells whether a request may come from our own page or from other software,
 * and not from another website open in the browser.
 *
 * Browsers send the origin with every request that could change something or
 * whose answer a page could read. Other software sends none.
 *
 * Without a login, the host is checked too: a website can point its own name at
 * this computer, and then its origin and host match. With a login that gains it
 * nothing, because the browser keeps our cookie for our own name. So then any
 * name is fine, as a network or an HTTPS proxy needs.
 */
export function isOwnOrigin(
  host: string | undefined,
  origin: string | undefined,
  loginRequired: boolean,
): boolean {
  if (host === undefined || !URL.canParse(`http://${host}`)) return false;
  const own = new URL(`http://${host}`);
  if (!loginRequired) {
    if (!OWN_NAMES.includes(own.hostname)) return false;
    return origin === undefined || origin === own.origin;
  }
  if (origin === undefined) return true;
  if (!/^https?:/.test(origin) || !URL.canParse(origin)) return false;
  // Behind an HTTPS proxy we get plain HTTP, so only the names can be compared.
  const { protocol, host: from } = new URL(origin);
  return from === new URL(`${protocol}//${host}`).host;
}
