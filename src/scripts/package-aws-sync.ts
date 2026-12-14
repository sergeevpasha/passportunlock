import { cp } from 'node:fs/promises';
import { rolldown } from 'rolldown';

const build = await rolldown({
  input: 'scripts/aws-sync.ts',
  platform: 'node',
  // Lambda supplies the SDK. The job bundle contains the application's sync and validation code.
  external: ['@aws-sdk/client-s3', '@aws-sdk/client-cloudfront'],
});
try {
  await build.write({ file: '.output/sync/index.mjs', format: 'esm' });
} finally {
  await build.close();
}
await cp('server/data', '.output/sync/data', { recursive: true });
