import { rm } from 'node:fs/promises';

for (const path of ['packages/sdk/dist/', 'apps/cli/dist/', '.artifacts/']) {
  await rm(new URL(`../${path}`, import.meta.url), {
    recursive: true,
    force: true,
  });
}
