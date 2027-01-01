import path from 'path';
import { fileURLToPath } from 'url';

const webDir = path.dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    appRouter: true,
  },
  transpilePackages: [
    '@yvonne/voice',
    '@yvonne/shared',
    '@yvonne/permissions',
    '@yvonne/validation',
    '@yvonne/agent-core',
  ],
  webpack: (config) => {
    config.resolve.alias = {
      ...config.resolve.alias,
      '@': path.join(webDir, 'src'),
    };
    return config;
  },
};

export default nextConfig;
