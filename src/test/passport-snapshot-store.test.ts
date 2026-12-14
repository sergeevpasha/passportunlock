import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPassportSnapshotStore } from '../server/lib/passport-snapshot-store.ts';
import type { Snapshot } from '../shared/passports.ts';

const send = vi.hoisted(() => vi.fn());
vi.mock(import('@aws-sdk/client-s3'), async original => ({
  ...(await original()),
  S3Client: class {
    send = send;
  } as unknown as typeof import('@aws-sdk/client-s3').S3Client,
}));

const hash = 'a'.repeat(64);
const snapshot = { id: '2026-12-14', sha256: hash } as Snapshot;
const prefix = 'visa-data/snapshots/';
const key = `${prefix}${snapshot.id}-${hash}.json`;
const oldKey = `${prefix}2026-12-07-${hash}.json`;
const olderKey = `${prefix}2026-11-30-${hash}.json`;
const active = { pointer: { current: oldKey, previous: olderKey, publication: 'old' }, etag: '"before"' };
const store = createPassportSnapshotStore('test-bucket');

beforeEach(() => {
  send.mockReset();
  send.mockResolvedValue({});
});

describe('S3 passport snapshots', () => {
  it('treats a missing pointer as an uninitialized store and propagates other read failures', async () => {
    send.mockRejectedValueOnce(Object.assign(new Error('missing'), { name: 'NoSuchKey' }));
    await expect(store.readPointer()).resolves.toBeUndefined();
    send.mockRejectedValueOnce(new Error('denied'));
    await expect(store.readPointer()).rejects.toThrow('denied');
    expect(send.mock.calls[0]![0]).toBeInstanceOf(GetObjectCommand);
  });

  it('uploads the immutable snapshot before conditionally switching the live pointer', async () => {
    await store.publish(snapshot, 'new', { id: '2026-12-07' } as Snapshot, active);

    const writes = send.mock.calls.map(([command]) => {
      expect(command).toBeInstanceOf(PutObjectCommand);
      return command.input;
    });
    expect(writes[0]).toMatchObject({ Key: key, IfNoneMatch: '*' });
    expect(writes[1]).toMatchObject({
      Key: 'visa-data/current.json',
      IfMatch: active.etag,
      Body: JSON.stringify({ current: key, previous: oldKey, publication: 'new' }),
    });
  });

  it('can retry after the upload succeeded and preserves the previous date on a same-day update', async () => {
    send.mockRejectedValueOnce(Object.assign(new Error('exists'), { name: 'PreconditionFailed' }));
    await store.publish(snapshot, 'retry', snapshot, active);

    expect(JSON.parse(send.mock.calls[1]![0].input.Body)).toEqual({
      current: key,
      previous: olderKey,
      publication: 'retry',
    });
  });
});
