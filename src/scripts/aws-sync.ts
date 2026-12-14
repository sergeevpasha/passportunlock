import { CloudFrontClient, CreateInvalidationCommand } from '@aws-sdk/client-cloudfront';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPassportSnapshotStore } from '../server/lib/passport-snapshot-store.ts';
import { runSync } from './passport-sync.ts';

const cloudFront = new CloudFrontClient({});

async function refreshCache(distributionId: string, publication: string) {
  await cloudFront.send(
    new CreateInvalidationCommand({
      DistributionId: distributionId,
      InvalidationBatch: {
        CallerReference: `visa-data-${publication}`,
        Paths: { Quantity: 1, Items: ['/*'] },
      },
    })
  );
}

export async function handler(event: { dryRun?: boolean }, context: { awsRequestId: string }) {
  const { PASSPORT_DATA_BUCKET: bucket, DISTRIBUTION_ID: distribution, WIKIMEDIA_CONTACT: contact } = process.env;
  if (!bucket || !distribution || !contact) throw new Error('The visa sync requires its S3 bucket, CDN and contact');

  const store = createPassportSnapshotStore(bucket);
  const run = `${new Date().toISOString()}-${context.awsRequestId}`;
  const directory = await mkdtemp(join(tmpdir(), 'passport-sync-'));
  let outcome = 'failed';
  let report: Record<string, unknown> = {};
  try {
    const active = await store.readPointer();
    const current = active && (await store.readSnapshot(active.pointer.current));
    const result = await runSync({
      contact,
      directory,
      baselineDirectory: join(import.meta.dirname, 'data'),
      currentSnapshot: current,
    });
    report = result.report;
    if (result.exitCode !== 0) throw new Error('The candidate failed validation. See the report in S3.');
    if (event.dryRun) {
      outcome = 'checked';
    } else if (active && current?.sha256 === result.snapshot.sha256) {
      // Retrying the same reference completes a publication whose invalidation was interrupted.
      await refreshCache(distribution, active.pointer.publication);
      outcome = 'unchanged';
    } else {
      await store.publish(result.snapshot, context.awsRequestId, current, active);
      await refreshCache(distribution, context.awsRequestId);
      outcome = 'published';
    }
    return { outcome, report: `visa-data/checks/${run}.json` };
  } catch (error) {
    report = { ...report, error: error instanceof Error ? error.message : String(error) };
    throw error;
  } finally {
    await Promise.all([
      store.writeReport(run, { ...report, outcome, dryRun: event.dryRun === true }),
      rm(directory, { recursive: true, force: true }),
    ]);
  }
}
