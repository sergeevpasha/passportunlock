import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import wikipedia from '../data/2026-12-07.json';
import { parseHistory } from '#shared/history';
import { parseMatrix, type Snapshot } from '#shared/passports';
import { parseDestinationFacts, parsePolicyChecks } from '#shared/policy-checks';
import { parseNotes, parseOfficialSites, parseVisaPages } from '#shared/requirements';
import { wikipediaSource } from '#shared/wikipedia';
import { createPassportSnapshotStore } from '../lib/passport-snapshot-store.ts';

// The committed baseline. The sync script can publish a newer snapshot at runtime, which then leads the list.
const bundled = wikipedia as Snapshot;
const codes = Object.keys(bundled.matrix);
let published: { modified: number; snapshot: Snapshot } | undefined;
let remote: ReturnType<typeof createPassportSnapshotStore> | undefined;
let remoteSnapshots: { etag: string; snapshots: Promise<Snapshot[]> } | undefined;

function validateSnapshot(candidate: Snapshot) {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(candidate.sourceDate) ||
    candidate.id !== candidate.sourceDate ||
    candidate.sourceUrl !== wikipediaSource.url
  ) {
    throw new Error('Invalid snapshot metadata');
  }
  candidate.matrix = parseMatrix(candidate.matrix, codes, { complete: false });
  if (candidate.notes) candidate.notes = parseNotes(candidate.notes, codes);
  if (candidate.officialSites) candidate.officialSites = parseOfficialSites(candidate.officialSites, codes);
  if (candidate.visaPages) candidate.visaPages = parseVisaPages(candidate.visaPages, codes);
  if (candidate.policyChecks) candidate.policyChecks = parsePolicyChecks(candidate.policyChecks, codes);
  if (candidate.destinationFacts) candidate.destinationFacts = parseDestinationFacts(candidate.destinationFacts, codes);
  if (candidate.history) candidate.history = parseHistory(candidate.history, codes);
  return candidate;
}

async function publishedSnapshot(): Promise<Snapshot | undefined> {
  const path = resolve(useRuntimeConfig().passportDataDirectory, 'current.json');
  let modified: number;
  try {
    modified = (await stat(path)).mtimeMs;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  if (published?.modified !== modified) {
    published = { modified, snapshot: validateSnapshot(JSON.parse(await readFile(path, 'utf8')) as Snapshot) };
  }
  return published.snapshot;
}

/** Newest first. */
export async function passportSnapshots(): Promise<Snapshot[]> {
  const bucket = useRuntimeConfig().passportDataBucket;
  if (bucket) {
    const store = (remote ??= createPassportSnapshotStore(bucket));
    const active = await store.readPointer();
    if (!active) return [bundled];
    if (remoteSnapshots?.etag === active.etag) return remoteSnapshots.snapshots;

    const { current, previous } = active.pointer;
    const snapshots = Promise.all([
      store.readSnapshot(current).then(validateSnapshot),
      previous ? store.readSnapshot(previous).then(validateSnapshot) : bundled,
    ])
      .then(([latest, older]) =>
        latest.id === older.id || older.sourceDate > latest.sourceDate ? [latest] : [latest, older]
      )
      .catch(error => {
        if (remoteSnapshots?.snapshots === snapshots) remoteSnapshots = undefined;
        throw error;
      });
    remoteSnapshots = { etag: active.etag, snapshots };
    return snapshots;
  }

  const candidate = await publishedSnapshot();
  return candidate && candidate.sourceDate > bundled.sourceDate ? [candidate, bundled] : [bundled];
}
