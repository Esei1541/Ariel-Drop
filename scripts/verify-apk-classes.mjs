#!/usr/bin/env node
// Fails when R8 removed a constructor that Android, Room, WorkManager or Firebase calls by class name at runtime.
// Reads the DEX files and the binary manifest inside the APK, so it works for any APK path.
import fs from 'node:fs';
import zlib from 'node:zlib';

const NO_ARGS = '()';
const WORKER_ARGS = '(Landroid/content/Context;Landroidx/work/WorkerParameters;)';

const REQUIRED = [
  ['androidx.work.impl.WorkDatabase_Impl', NO_ARGS],
  ['androidx.work.OverwritingInputMerger', NO_ARGS],
  ['com.arieldrop.app.core.direct.DirectTransferReceiveWorker', WORKER_ARGS],
  ['com.arieldrop.app.core.direct.DirectTransferRejectWorker', WORKER_ARGS],
  ['com.arieldrop.app.core.direct.FcmTokenSyncWorker', WORKER_ARGS],
  ['com.arieldrop.app.core.direct.SnsMediaSaveWorker', WORKER_ARGS],
];

// Non-class manifest strings (broadcast actions, activity-alias names whose targetActivity is checked separately).
const MANIFEST_NON_CLASSES = new Set([
  'androidx.work.impl.background.systemalarm.UpdateProxies',
  'com.arieldrop.app.DirectTransferShareActivity',
]);
const ACC_INTERFACE = 0x200;

function readZipEntries(buffer, matches) {
  let eocd = buffer.length - 22;
  while (eocd >= 0 && buffer.readUInt32LE(eocd) !== 0x06054b50) eocd -= 1;
  if (eocd < 0) throw new Error('not a zip file');
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let i = 0; i < count; i += 1) {
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    if (matches(name)) {
      const dataStart =
        localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28);
      const data = buffer.subarray(dataStart, dataStart + compressedSize);
      entries.set(name, method === 0 ? data : zlib.inflateRawSync(data));
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function readDexConstructors(dex, constructors, interfaces) {
  const u32 = (position) => dex.readUInt32LE(position);
  const u16 = (position) => dex.readUInt16LE(position);
  let cursor = 0;
  const uleb = () => {
    let value = 0;
    let shift = 0;
    let byte;
    do {
      byte = dex[cursor];
      cursor += 1;
      value |= (byte & 0x7f) << shift;
      shift += 7;
    } while (byte & 0x80);
    return value >>> 0;
  };
  const stringIds = u32(0x3c);
  const typeIds = u32(0x44);
  const protoIds = u32(0x4c);
  const methodIds = u32(0x5c);
  const classCount = u32(0x60);
  const classDefs = u32(0x64);
  const stringAt = (index) => {
    cursor = u32(stringIds + index * 4);
    uleb();
    return dex.toString('utf8', cursor, dex.indexOf(0, cursor));
  };
  const typeAt = (index) => stringAt(u32(typeIds + index * 4));

  for (let i = 0; i < classCount; i += 1) {
    const def = classDefs + i * 32;
    if (u32(def + 4) & ACC_INTERFACE) {
      interfaces.add(typeAt(u32(def)).slice(1, -1).replaceAll('/', '.'));
      continue;
    }
    const className = typeAt(u32(def)).slice(1, -1).replaceAll('/', '.');
    const signatures = new Set();
    constructors.set(className, signatures);
    const classData = u32(def + 24);
    if (classData === 0) continue;
    cursor = classData;
    const staticFields = uleb();
    const instanceFields = uleb();
    const directMethods = uleb();
    uleb();
    for (let f = 0; f < staticFields + instanceFields; f += 1) {
      uleb();
      uleb();
    }
    const methods = [];
    let methodIndex = 0;
    for (let m = 0; m < directMethods; m += 1) {
      methodIndex += uleb();
      uleb();
      uleb();
      methods.push(methodIndex);
    }
    for (const method of methods) {
      const id = methodIds + method * 8;
      if (stringAt(u32(id + 4)) !== '<init>') continue;
      const parameters = u32(protoIds + u16(id + 2) * 12 + 8);
      let signature = '';
      if (parameters !== 0) {
        const size = u32(parameters);
        for (let p = 0; p < size; p += 1) signature += typeAt(u16(parameters + 4 + p * 2));
      }
      signatures.add(`(${signature})`);
    }
  }
}

function readManifestClassNames(manifest) {
  const pool = 8;
  const count = manifest.readUInt32LE(pool + 8);
  const isUtf8 = (manifest.readUInt32LE(pool + 16) & 0x100) !== 0;
  const stringsStart = pool + manifest.readUInt32LE(pool + 20);
  const names = new Set();
  for (let i = 0; i < count; i += 1) {
    let position = stringsStart + manifest.readUInt32LE(pool + 28 + i * 4);
    let text;
    if (isUtf8) {
      position += manifest[position] & 0x80 ? 2 : 1;
      let length = manifest[position];
      position += 1;
      if (length & 0x80) {
        length = ((length & 0x7f) << 8) | manifest[position];
        position += 1;
      }
      text = manifest.toString('utf8', position, position + length);
    } else {
      const length = manifest.readUInt16LE(position);
      text = manifest.toString('utf16le', position + 2, position + 2 + length * 2);
    }
    // Firebase lists registrars as "com.google.firebase.components:<class>".
    const name = text.slice(text.lastIndexOf(':') + 1);
    const simpleName = name.slice(name.lastIndexOf('.') + 1);
    if (/^[a-z]\w*(\.[\w$]+)+$/.test(name) && /^[A-Z]/.test(simpleName) && /[a-z]/.test(simpleName)) {
      names.add(name);
    }
  }
  return names;
}

const apkPath = process.argv[2];
if (!apkPath) {
  console.error('Usage: node scripts/verify-apk-classes.mjs <apk>');
  process.exit(2);
}

const entries = readZipEntries(
  fs.readFileSync(apkPath),
  (name) => name === 'AndroidManifest.xml' || /^classes\d*\.dex$/.test(name),
);
const constructors = new Map();
const interfaces = new Set();
for (const [name, data] of entries) {
  if (name.endsWith('.dex')) readDexConstructors(data, constructors, interfaces);
}

const required = new Map(REQUIRED);
for (const name of readManifestClassNames(entries.get('AndroidManifest.xml'))) {
  if (!interfaces.has(name) && !MANIFEST_NON_CLASSES.has(name)) required.set(name, NO_ARGS);
}

const problems = [];
for (const [name, signature] of required) {
  const found = constructors.get(name);
  if (found === undefined) problems.push(`${name}: class missing`);
  else if (!found.has(signature)) problems.push(`${name}: constructor ${signature} missing`);
}

if (problems.length > 0) {
  console.error(`Error: ${problems.length} class(es) loaded by name are broken in ${apkPath}`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log(`Verified ${required.size} classes loaded by name in ${apkPath}`);
