import path from 'path';

/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    appRouter: true,
  },
  webpack: (config) => {
    config.resolve.alias = {
      ...config.resolve.alias,
      '@': path.resolve('./src'),
      '@yvonne/shared': path.resolve('./packages/shared'),
      '@yvonne/database': path.resolve('./packages/database'),
      '@yvonne/integrations': path.resolve('./packages/integrations'),
      '@yvonne/permissions': path.resolve('./packages/permissions'),
      '@yvonne/validation': path.resolve('./packages/validation'),
      '@yvonne/audit': path.resolve('./packages/audit'),
      '@yvonne/agent-core': path.resolve('./packages/agent-core'),
      '@yvonne/tax-engine': path.resolve('./packages/tax-engine'),
      '@yvonne/voice': path.resolve('./packages/voice'),
      '@yvonne/documents': path.resolve('./packages/documents'),
      '@yvonne/finance': path.resolve('./packages/finance'),
      '@yvonne/accounting-engine': path.resolve('./packages/accounting-engine'),
      '@yvonne/payroll-engine': path.resolve('./packages/payroll-engine'),
      '@yvonne/email': path.resolve('./packages/email'),
    };
    return config;
  },
};

export default nextConfig;
