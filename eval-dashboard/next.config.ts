import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  agentRules: false,
  experimental: {
    optimizePackageImports: ["lucide-react", "recharts"],
  },
  // A save carries a grading note or a reply you wrote, so the dev server does
  // not print the arguments of a server function.
  logging: {
    serverFunctions: false,
  },
};

export default nextConfig;
