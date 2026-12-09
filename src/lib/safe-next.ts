// Pure: no server-only or browser-only imports. Client components and server routes share it.

const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * True for a path on this site: one leading '/', never '//' or '/\', no backslash and no
 * control character. Requiring a single leading '/' also rules out any scheme
 * (`https:`, `javascript:`), since a scheme must come first.
 */
function isLocalPath(value: string): boolean {
  if (!value.startsWith("/")) return false;
  if (value[1] === "/" || value[1] === "\\") return false;
  if (value.includes("\\")) return false;
  if (CONTROL.test(value)) return false;
  return true;
}

/**
 * `value` unchanged if it's a path on this site, else `fallback`. The decoded form must
 * pass the same checks, so `/%2F%2Fevil.com` and `/%5Cevil.com` are refused too, as is
 * anything with a malformed escape.
 */
export function safeNext(value: string | null | undefined, fallback = "/play"): string {
  if (typeof value !== "string" || value === "") return fallback;
  if (!isLocalPath(value)) return fallback;
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return fallback;
  }
  return isLocalPath(decoded) ? value : fallback;
}
