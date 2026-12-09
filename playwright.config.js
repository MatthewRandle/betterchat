import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/ui',
  fullyParallel: true,
  reporter: 'list',
  use: { channel: 'msedge', headless: true, viewport: { width: 1280, height: 900 } },
});
