/**
 * The instance's cookies, kept by the phone's service worker: a response a service worker builds
 * can't set cookies (the browser drops `Set-Cookie`), so the jar takes them from each sealed
 * answer and adds them to each sealed request, as a browser would. It keeps each cookie's path
 * and expiry (RFC 6265's rules), so the refresh token still goes only to `/api/auth/v1/token`.
 * `SameSite` is the service worker's to keep: it forwards only its own pages' requests.
 */

export type Cookie = { name: string; value: string; path: string; expires: number | null };

/** RFC 6265's default path: the request's path up to its last slash. */
function defaultPath(requestPath: string): string {
  if (!requestPath.startsWith("/")) return "/";
  const last = requestPath.lastIndexOf("/");
  return last <= 0 ? "/" : requestPath.slice(0, last);
}

/** RFC 6265's path-match. */
function pathMatches(requestPath: string, cookiePath: string): boolean {
  if (requestPath === cookiePath) return true;
  if (!requestPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith("/") || requestPath[cookiePath.length] === "/";
}

export function parseSetCookie(header: string, requestPath: string, now: number): Cookie | null {
  const [pair, ...attributes] = header.split(";");
  const equals = pair!.indexOf("=");
  if (equals <= 0) return null;
  const cookie: Cookie = {
    name: pair!.slice(0, equals).trim(),
    value: pair!.slice(equals + 1).trim(),
    path: defaultPath(requestPath),
    expires: null,
  };
  let maxAge: number | null = null;
  for (const attribute of attributes) {
    const at = attribute.indexOf("=");
    const key = (at < 0 ? attribute : attribute.slice(0, at)).trim().toLowerCase();
    const value = at < 0 ? "" : attribute.slice(at + 1).trim();
    if (key === "path" && value.startsWith("/")) cookie.path = value;
    else if (key === "max-age" && /^-?\d+$/.test(value)) maxAge = Number(value);
    else if (key === "expires") {
      const when = Date.parse(value);
      if (!Number.isNaN(when)) cookie.expires = when;
    }
  }
  if (maxAge !== null) cookie.expires = maxAge <= 0 ? 0 : now + maxAge * 1000;
  return cookie;
}

export class CookieJar {
  private cookies: Cookie[];

  constructor(cookies: Cookie[] = []) {
    this.cookies = cookies.filter((cookie) => cookie && typeof cookie.name === "string");
  }

  /** Take an answer's `Set-Cookie` headers, for the request made to `requestPath`. Whether
   * anything changed (so it's saved only then). */
  store(headers: string[], requestPath: string, now = Date.now()): boolean {
    let changed = false;
    for (const header of headers) {
      const cookie = parseSetCookie(header, requestPath, now);
      if (!cookie) continue;
      this.cookies = this.cookies.filter(
        (kept) => !(kept.name === cookie.name && kept.path === cookie.path)
      );
      if (cookie.expires === null || cookie.expires > now) this.cookies.push(cookie);
      changed = true;
    }
    return changed;
  }

  /** The `Cookie` header for a request to `requestPath`: longer paths first, as browsers do. */
  header(requestPath: string, now = Date.now()): string | undefined {
    const path = requestPath.split("?")[0]!;
    const sent = this.cookies
      .filter((cookie) => cookie.expires === null || cookie.expires > now)
      .filter((cookie) => pathMatches(path, cookie.path))
      .sort((a, b) => b.path.length - a.path.length);
    return sent.length > 0
      ? sent.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ")
      : undefined;
  }

  clear(): void {
    this.cookies = [];
  }

  toJSON(): Cookie[] {
    return this.cookies;
  }
}
