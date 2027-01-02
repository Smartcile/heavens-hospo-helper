/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ['@hospo-ops/db', '@hospo-ops/types'],
  experimental: {
    serverActions: {
      bodySizeLimit: '20mb',
    },
    // Enables instrumentation.ts — starts the internal cron scheduler on boot.
    instrumentationHook: true,
    // Playwright is a server-only native dependency; keep it out of the bundle.
    // pdfjs-dist resolves its worker relative to its own module, so it must
    // stay in node_modules for the App Router server chunks too.
    serverComponentsExternalPackages: ['playwright-core', 'pdfjs-dist'],
    // Compile only the deep modules a route actually imports instead of the
    // whole barrel — cuts dev compile time for the heavy ones (floor planner
    // uses pixi.js, the pathways board uses @xyflow/react, PDF routes use jspdf).
    // These packages ship an `exports` map, which this optimisation requires.
    optimizePackageImports: ['pixi.js', '@xyflow/react', 'jspdf'],
  },
  images: {
    remotePatterns: [],
  },
}

export default nextConfig
