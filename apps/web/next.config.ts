import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: [
    "@exitseal/db",
    "@exitseal/crypto",
    "@exitseal/connectors",
    "@exitseal/workflow",
  ],
  serverExternalPackages: ["pg", "ioredis", "bullmq"],
};

export default nextConfig;
