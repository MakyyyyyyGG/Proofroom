import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export default {
  agentRules: false,
  experimental: { agentUpgrade: false },
  devIndicators: false,
  turbopack: { root: dirname(fileURLToPath(import.meta.url)) },
  serverExternalPackages: ['playwright', 'playwright-core', '@axe-core/playwright'],
};
