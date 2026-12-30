import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  agentRules: false,
  // The dev badge starts at the bottom left, over the sidebar's Older runs link.
  devIndicators: { position: "bottom-right" },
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
