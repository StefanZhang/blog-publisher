import { assertRemoteCoverage } from '../content-policy.mjs';
import { MANIFEST_PATH } from './delivery-manifest.mjs';

// Metadata only. Neither an alias nor a probe of a homepage can substitute for this check.
export function verifiedDelivery(proof, record, run, legacyCount) {
  const base=record.config.publicationOrigin;
  const manifest=record.files[MANIFEST_PATH.slice(1)];
  if (!['https://stefanzhang.com','https://stefanzhang.cn'].includes(base) ||
      !Number.isSafeInteger(run.id) || run.id<=0 || run.head_sha!==record.sourceCommit ||
      !Number.isSafeInteger(run.run_attempt) || run.run_attempt<=0 || record.migrationGaps.length ||
      !/^[a-f0-9]{64}$/.test(manifest?.sha256) || !Number.isSafeInteger(manifest?.bytes) || manifest.bytes<=0 ||
      proof?.scope!=='full' || !Number.isSafeInteger(legacyCount) || legacyCount<=0)
    throw Error('Formal delivery binding missing or incomplete');
  assertRemoteCoverage(proof,record,base,legacyCount);
  return { ...proof, sourceCommit:record.sourceCommit, sourceRun:String(run.id), sourceAttempt:run.run_attempt,
    manifest:{path:MANIFEST_PATH,bytes:manifest.bytes,sha256:manifest.sha256} };
}
