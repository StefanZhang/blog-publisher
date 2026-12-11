import {isDeepStrictEqual} from 'node:util';
import {digest} from './release/files.mjs';
import {validateManifest, MANIFEST_PATH, CONTROL_FILES, LIMITS} from './lib/delivery-manifest.mjs';

// Reject an undeliverable CN package before COM promotion, then check again at handoff.
export function validateDeliveryInventory(record,manifestBytes) {
  const downloadable = Object.entries(record.files).filter(([name]) => !CONTROL_FILES.includes(name));
  const identity = record.files[MANIFEST_PATH.slice(1)];
  if (!identity || !Buffer.isBuffer(manifestBytes) || manifestBytes.length < 1 || manifestBytes.length > LIMITS.manifestBytes ||
      manifestBytes.length !== identity.bytes || digest(manifestBytes) !== identity.sha256) throw Error('Delivery manifest does not match the sealed bytes');
  const manifest = validateManifest(JSON.parse(manifestBytes.toString('utf8')));
  const expectedFiles = Object.fromEntries(downloadable.filter(([name]) => name !== MANIFEST_PATH.slice(1)));
  if (!isDeepStrictEqual(manifest.files, expectedFiles) || manifest.headersSHA256 !== record.files._headers?.sha256) throw Error('Delivery manifest differs from the sealed file inventory or headers');
  // Retain the installed receiver's ceiling until its verified upgrade.
  const bytes = Object.values(manifest.files).reduce((sum,file)=>sum+file.bytes,0);
  if(bytes>450*1024*1024)throw Error('Package exceeds installed HK receiver capacity; upgrade before promotion');
  return identity;
}
