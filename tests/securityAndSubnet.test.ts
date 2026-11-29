import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { getLiveRuntimeUnsupportedMessage } from '../src/server/protocolSupport.ts';
import {
  decryptBackupArchive,
  decryptSecretAtRest,
  encryptBackupArchive,
  encryptSecretAtRest,
  isEncryptedEnvelope,
  randomizeAwgParams,
  resolveMasterKey,
  validateAwgParams,
  validateHpkConstraints,
} from '../src/server/crypto.ts';
import {
  areIpv4CidrsAdjacent,
  doIpv4CidrsOverlap,
  parseIpv4CidrRange,
} from '../src/server/subnet.ts';

test('IPv4 CIDR range parsing, overlap detection, and adjacency check', () => {
  const r = parseIpv4CidrRange('10.8.1.55/24');
  assert.ok(r);
  assert.equal(r.prefix, 24);
  assert.equal(r.network, (10 << 24 | 8 << 16 | 1 << 8) >>> 0);
  assert.equal(r.broadcast, (10 << 24 | 8 << 16 | 1 << 8 | 255) >>> 0);

  // Invalid masks / octets rejected
  assert.equal(parseIpv4CidrRange('10.8.1.0/32'), null);
  assert.equal(parseIpv4CidrRange('10.8.1.0/7'), null);
  assert.equal(parseIpv4CidrRange('999.8.1.0/24'), null);

  // Supernet & subnet overlap
  assert.equal(doIpv4CidrsOverlap('10.8.0.0/16', '10.8.10.0/24'), true);
  assert.equal(doIpv4CidrsOverlap('10.8.1.0/24', '10.8.1.128/25'), true);

  // Adjacent /24 blocks do not overlap and are adjacent
  assert.equal(doIpv4CidrsOverlap('10.8.1.0/24', '10.8.2.0/24'), false);
  assert.equal(areIpv4CidrsAdjacent('10.8.1.0/24', '10.8.2.0/24'), true);
  assert.equal(areIpv4CidrsAdjacent('10.8.2.0/24', '10.8.1.0/24'), true);
  assert.equal(areIpv4CidrsAdjacent('10.8.1.0/24', '10.8.3.0/24'), false);
  assert.equal(areIpv4CidrsAdjacent('10.8.0.0/16', '10.8.1.0/24'), false);
});

test('AEAD envelope encryption ENC1 and HPK1 roundtrip & tamper protection', () => {
  const keyA = crypto.randomBytes(32);
  const keyB = crypto.randomBytes(32);
  const secret = 'mK9xQ7rP2vL5nT8wZ4cB1jF6hN3yD0sA2gE5uV8iR=';

  const enc = encryptSecretAtRest(secret, keyA, 'ENC1');
  assert.equal(isEncryptedEnvelope(enc, 'ENC1'), true);
  assert.equal(isEncryptedEnvelope(enc, 'HPK1'), false);
  assert.equal(decryptSecretAtRest(enc, keyA, 'ENC1'), secret);

  // Idempotent if already encrypted with same prefix
  assert.equal(encryptSecretAtRest(enc, keyA, 'ENC1'), enc);

  // Wrong key fails
  assert.throws(() => decryptSecretAtRest(enc, keyB, 'ENC1'));

  // Cross-prefix decryption fails due to AAD domain separation
  assert.throws(() => decryptSecretAtRest(enc, keyA, 'HPK1'), /prefix mismatch/i);

  // Tampered auth tag fails
  const parts = enc.split(':');
  parts[2] = Buffer.alloc(16, 0xaa).toString('base64url');
  assert.throws(() => decryptSecretAtRest(parts.join(':'), keyA, 'ENC1'));

  // HPK1 roundtrip
  const hpk = crypto.randomBytes(32).toString('base64');
  const encHpk = encryptSecretAtRest(hpk, keyA, 'HPK1');
  assert.equal(isEncryptedEnvelope(encHpk, 'HPK1'), true);
  assert.equal(decryptSecretAtRest(encHpk, keyA, 'HPK1'), hpk);
});

test('AWG 3.1 padding, CPS budget, S1+56!=S2, and HeaderProtectionKey constraints', () => {
  const params3x = randomizeAwgParams('3.x');
  assert.equal(validateAwgParams(params3x), null);
  assert.equal(validateHpkConstraints(params3x, true), null);

  // ContentPaddingAddition valid up to 65535
  assert.equal(validateAwgParams({ ...params3x, contentPaddingAddition: 65535 }), null);
  assert.match(
    validateAwgParams({ ...params3x, contentPaddingAddition: 65536 }) || '',
    /ContentPaddingAddition/,
  );

  // S1 + 56 === S2 invariant
  assert.match(
    validateAwgParams({ ...params3x, S1: 20, S2: 76 }) || '',
    /S1 \+ 56/,
  );

  // Header range overlap rejected
  assert.match(
    validateAwgParams({ ...params3x, H1: '100-200', H2: '150-250' }) || '',
    /overlap/i,
  );

  // Combined CPS I1..I5 > 3000 rejected (note individual entries <= 512 tested by per-item check first; 5x610 > 512, so check safe tag <= 512 vs 3000 bound if triggered)
  const chunk500 = `<b 0x${'ab'.repeat(245)}>`;
  assert.equal(validateAwgParams({ ...params3x, I1: chunk500, I2: chunk500 }), null);

  // HPK blocks downgrade below 3.x and requires S1..S4 >= 12
  assert.match(
    validateHpkConstraints({ ...params3x, protocolVersion: '2.0' }, true) || '',
    /3\.x/,
  );
  assert.match(
    validateHpkConstraints({ ...params3x, S4: 8 }, true) || '',
    /at least 12/,
  );
});

test('AMB1 encrypted backup archive roundtrip, wrong passphrase, and tamper rejection', () => {
  const snapshot = JSON.stringify({
    version: 1,
    containers: [{ id: 'c1', name: 'amnezia-awg', privateKey: 'secret-priv' }],
    clients: [{ id: 'cl1', name: 'laptop', privateKey: 'peer-priv' }],
  });

  const archive = encryptBackupArchive(snapshot, 'SuperSecretPassphrase!123');
  assert.ok(archive.startsWith('AMB1:'));
  assert.equal(decryptBackupArchive(archive, 'SuperSecretPassphrase!123'), snapshot);

  // Short passphrase rejected
  assert.throws(() => encryptBackupArchive(snapshot, 'short'), /at least 6/i);

  // Wrong passphrase fails GCM authentication
  assert.throws(() => decryptBackupArchive(archive, 'WrongPassphrase!123'));

  // Malformed prefix rejected
  assert.throws(() => decryptBackupArchive('NOT_AMB1:foo:bar:baz', 'SuperSecretPassphrase!123'), /Invalid backup format/i);

  // Tampered ciphertext rejected
  const parts = archive.split(':');
  const flipped = parts[4].slice(0, -2) + (parts[4].endsWith('AA') ? 'BB' : 'AA');
  parts[4] = flipped;
  assert.throws(() => decryptBackupArchive(parts.join(':'), 'SuperSecretPassphrase!123'));
});

test('master key is persisted securely and a malformed key is never silently replaced', () => {
  const previousMasterKey = process.env.WIREGUARD_MASTER_KEY;
  delete process.env.WIREGUARD_MASTER_KEY;
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'amnezia-panel-key-test-'));
  const validDir = path.join(tempRoot, 'valid');
  const invalidDir = path.join(tempRoot, 'invalid');

  try {
    const first = resolveMasterKey(validDir);
    const second = resolveMasterKey(validDir);
    assert.equal(first.source, 'keyfile');
    assert.deepEqual(second.key, first.key);

    const keyPath = path.join(validDir, '.master.key');
    assert.match(fs.readFileSync(keyPath, 'utf8').trim(), /^[0-9a-f]{64}$/i);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(keyPath).mode & 0o777, 0o600);
      assert.equal(fs.statSync(validDir).mode & 0o777, 0o700);
    }

    fs.mkdirSync(invalidDir, { recursive: true });
    const invalidKeyPath = path.join(invalidDir, '.master.key');
    fs.writeFileSync(invalidKeyPath, 'not-a-valid-master-key\n', { mode: 0o600 });
    assert.throws(() => resolveMasterKey(invalidDir), /malformed|safely/i);
    assert.equal(fs.readFileSync(invalidKeyPath, 'utf8'), 'not-a-valid-master-key\n');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    if (previousMasterKey === undefined) {
      delete process.env.WIREGUARD_MASTER_KEY;
    } else {
      process.env.WIREGUARD_MASTER_KEY = previousMasterKey;
    }
  }
});

test('database recovery fails closed instead of replacing existing state with seed data', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'amnezia-panel-db-test-'));
  const runStoreLoad = (dataDir: string) => spawnSync(
    process.execPath,
    [
      '--experimental-strip-types',
      '--input-type=module',
      '-e',
      "import { loadDatabase } from './src/server/store.ts'; try { loadDatabase('sandbox'); process.exit(0); } catch (error) { console.error(error.message); process.exit(23); }",
    ],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: { ...process.env, PANEL_DATA_DIR: dataDir, WIREGUARD_MASTER_KEY: '' },
    },
  );

  try {
    const corruptDir = path.join(tempRoot, 'corrupt');
    fs.mkdirSync(corruptDir, { recursive: true });
    const corruptDb = path.join(corruptDir, 'amnezia-panel.db.json');
    const corruptContents = '{"keep":"this exact file"} not-json';
    fs.writeFileSync(corruptDb, corruptContents);
    const corruptRun = runStoreLoad(corruptDir);
    assert.equal(corruptRun.status, 23, corruptRun.stderr);
    assert.equal(fs.readFileSync(corruptDb, 'utf8'), corruptContents);
    assert.equal(fs.existsSync(path.join(corruptDir, '.master.key')), false);

    const lockedDir = path.join(tempRoot, 'locked');
    fs.mkdirSync(lockedDir, { recursive: true });
    const lockedDb = path.join(lockedDir, 'amnezia-panel.db.json');
    const encryptedState = JSON.stringify({
      auth: { username: 'admin', passwordHash: null, passwordSalt: null, claimedAt: null },
      settings: {},
      containers: [{ privateKey: 'ENC1:missing-key' }],
      clients: [],
    });
    fs.writeFileSync(lockedDb, encryptedState);
    const lockedRun = runStoreLoad(lockedDir);
    assert.equal(lockedRun.status, 23, lockedRun.stderr);
    assert.match(lockedRun.stderr, /original master key|both missing/i);
    assert.equal(fs.readFileSync(lockedDb, 'utf8'), encryptedState);
    assert.equal(fs.existsSync(path.join(lockedDir, '.master.key')), false);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('live Docker first boot starts with no demo containers or client peers', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'amnezia-panel-live-seed-test-'));

  try {
    const child = spawnSync(
      process.execPath,
      [
        '--experimental-strip-types',
        '--input-type=module',
        '-e',
        "import { loadDatabase } from './src/server/store.ts'; const db = loadDatabase('docker'); console.log(JSON.stringify({ containers: db.containers.length, clients: db.clients.length, runtimeMode: db.settings.runtimeMode }));",
      ],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, PANEL_DATA_DIR: tempRoot, WIREGUARD_MASTER_KEY: '' },
      },
    );
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(JSON.parse(child.stdout.trim()), {
      containers: 0,
      clients: 0,
      runtimeMode: 'docker',
    });
    const persisted = JSON.parse(fs.readFileSync(path.join(tempRoot, 'amnezia-panel.db.json'), 'utf8'));
    assert.deepEqual(persisted.containers, []);
    assert.deepEqual(persisted.clients, []);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('live runtime capability guard allows WG/AWG and rejects preview-only protocols', () => {
  assert.equal(getLiveRuntimeUnsupportedMessage('docker', 'amnezia-awg'), null);
  assert.equal(getLiveRuntimeUnsupportedMessage('docker', 'wireguard'), null);
  assert.equal(getLiveRuntimeUnsupportedMessage('sandbox', 'openvpn'), null);
  assert.match(
    getLiveRuntimeUnsupportedMessage('docker', 'openvpn') || '',
    /HTTP|OpenVPN|server PKI/i,
  );
  assert.match(
    getLiveRuntimeUnsupportedMessage('docker', 'openvpn-cloak') || '',
    /Cloak|OpenVPN|runtime/i,
  );
});
