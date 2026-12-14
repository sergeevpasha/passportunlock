import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { Snapshot } from '../../shared/passports.ts';

interface SnapshotPointer {
  current: string;
  previous?: string;
  publication: string;
}

interface StoredPointer {
  pointer: SnapshotPointer;
  etag: string;
}

const pointerKey = 'visa-data/current.json';
const snapshotPath = /^visa-data\/snapshots\/\d{4}-\d{2}-\d{2}-[0-9a-f]{64}\.json$/;

function validateSnapshotPath(key: unknown): asserts key is string {
  if (typeof key !== 'string' || !snapshotPath.test(key)) throw new Error('Invalid S3 snapshot path');
}

export function createPassportSnapshotStore(bucket: string) {
  const client = new S3Client({});

  async function read(key: string) {
    const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (!response.Body || !response.ETag) throw new Error(`Empty S3 response for ${key}`);
    return { body: await response.Body.transformToString(), etag: response.ETag };
  }

  async function readPointer(): Promise<StoredPointer | undefined> {
    try {
      const { body, etag } = await read(pointerKey);
      const { current, previous, publication } = JSON.parse(body) as SnapshotPointer;
      validateSnapshotPath(current);
      if (previous !== undefined) validateSnapshotPath(previous);
      if (typeof publication !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(publication)) {
        throw new Error('Invalid S3 snapshot publication');
      }
      return { pointer: { current, previous, publication }, etag };
    } catch (error) {
      if (error instanceof Error && error.name === 'NoSuchKey') return undefined;
      throw error;
    }
  }

  async function readSnapshot(key: string): Promise<Snapshot> {
    validateSnapshotPath(key);
    return JSON.parse((await read(key)).body) as Snapshot;
  }

  async function write(key: string, data: unknown, condition?: { IfMatch?: string; IfNoneMatch?: string }) {
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: JSON.stringify(data),
        ContentType: 'application/json',
        ...condition,
      })
    );
  }

  async function publish(
    snapshot: Snapshot,
    publication: string,
    current: Snapshot | undefined,
    active: StoredPointer | undefined
  ) {
    const key = `visa-data/snapshots/${snapshot.id}-${snapshot.sha256}.json`;
    validateSnapshotPath(key);
    try {
      await write(key, snapshot, { IfNoneMatch: '*' });
    } catch (error) {
      // A retry may find the immutable snapshot uploaded by its first attempt.
      if (!(error instanceof Error) || error.name !== 'PreconditionFailed') throw error;
    }
    const previous = snapshot.id === current?.id ? active?.pointer.previous : active?.pointer.current;
    await write(
      pointerKey,
      { current: key, previous, publication },
      active ? { IfMatch: active.etag } : { IfNoneMatch: '*' }
    );
  }

  function writeReport(run: string, report: unknown) {
    return write(`visa-data/checks/${run}.json`, report);
  }

  return { readPointer, readSnapshot, publish, writeReport };
}
