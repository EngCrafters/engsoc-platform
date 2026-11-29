import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Isolate the two-app browser suite from an owner's running dev server.
  distDir:
    process.env.ESSQU_EVENT_FLOW === "true" ? ".next-event-flow" : ".next",
  poweredByHeader: false,
  // ADR 0033: the certificate renderer reads its bundled fonts and logos from disk; ship them with
  // the server functions that render (public files are otherwise served only by the CDN).
  outputFileTracingIncludes: {
    "/admin/**/*": ["./public/certificates/**/*"],
    "/v1/**/*": ["./public/certificates/**/*"],
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
          },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "no-referrer" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
        ],
      },
      {
        // ADR 0032: organizers scan member passes with the device camera, on this page only and
        // only for the dashboard's own origin. A later rule replaces the same header key.
        source: "/admin/events/:id/attendance",
        headers: [
          {
            key: "Permissions-Policy",
            value: "camera=(self), microphone=(), geolocation=()",
          },
        ],
      },
    ];
  },
  experimental: {
    serverActions: {
      bodySizeLimit: "4mb",
    },
  },
};

export default nextConfig;
