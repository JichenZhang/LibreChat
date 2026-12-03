import type { FullConfig } from '@playwright/test';
import cleanupUser from './cleanupUser';
import { getPrimaryE2EUser, getSecondaryE2EUser } from './users.mock';

async function globalTeardown(config: FullConfig) {
  const users = Array.from({ length: Math.max(config.workers, 1) }, (_, index) => [
    getPrimaryE2EUser(index),
    getSecondaryE2EUser(index),
  ]).flat();
  await cleanupUser(users);
}

export default globalTeardown;
