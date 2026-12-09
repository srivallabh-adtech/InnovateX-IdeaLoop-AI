import type { NextConfig } from "next";

const api = process.env.NEXUS_API || "http://127.0.0.1:8000";
// scripts/package-server.ps1 sets NEXUS_STANDALONE=1: a self-contained build (server.js + only the
// node_modules it needs) in its own folder, so the normal `npm run build` / `npm run start` is untouched.
const standalone = process.env.NEXUS_STANDALONE === "1";

const config: NextConfig = {
  ...(standalone ? { output: "standalone", distDir: ".next-standalone" } : {}),
  // AI steps (Excel duplicate check, scoring) can take longer than the proxy's 30 s default
  experimental: { proxyTimeout: 300_000 },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${api}/api/:path*` }];
  },
};
export default config;
