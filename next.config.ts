import type { NextConfig } from "next";

/**
 * Sent with every page. No other site may frame Erudent (a framed duel or settings page could be
 * clicked through by an invisible overlay), browsers must not guess file types, and links out
 * carry only the origin, never the path.
 */
const SECURITY_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

const nextConfig: NextConfig = {
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
};

export default nextConfig;
