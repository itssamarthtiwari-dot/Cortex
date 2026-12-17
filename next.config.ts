import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Pin tracing to this repository even when a lockfile exists in a parent folder.
  outputFileTracingRoot: path.join(__dirname),
  // Native / heavy server-only packages must stay outside the bundler.
  serverExternalPackages: ["@libsql/client", "libsql", "unpdf", "mammoth"],
  async headers() {
    return [
      {
        source: "/api/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
    ];
  },
};

export default nextConfig;
