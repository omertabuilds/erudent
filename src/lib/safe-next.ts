/**
 * `?next=` values come from the URL, so anyone can write one. Only a plain path on this site is
 * allowed; anything else falls back to /play.
 *
 * "//evil.com" and "/\evil.com" both look like paths, but browsers read them as another host
 * (a backslash counts as a slash), so a redirect to either would leave the site. Control
 * characters are refused too: browsers strip tabs and newlines out of URLs, which can turn
 * "/\t/evil.com" into "//evil.com".
 */
export function safeNext(raw: string | null | undefined, fallback = "/play"): string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) return fallback;
  if (!raw.startsWith("/") || raw.startsWith("//")) return fallback;
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return fallback;
  try {
    const base = "https://erudent.invalid";
    if (new URL(raw, base).origin !== base) return fallback;
  } catch {
    return fallback;
  }
  return raw;
}
