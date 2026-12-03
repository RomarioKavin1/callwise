import type { NextConfig } from "next";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

const nextConfig: NextConfig = {
  reactStrictMode: true,
  agentRules: false,
  experimental: { agentUpgrade: false },
  outputFileTracingRoot: join(here, "..", ".."),
  turbopack: { root: join(here, "..", "..") },
};

export default nextConfig;
