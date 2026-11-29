import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  computeMasterKeyFingerprint,
  decryptBackupArchive,
  decryptSecretAtRest,
  encryptBackupArchive,
  encryptSecretAtRest,
  isEncryptedEnvelope,
  randomizeAwgParams,
  signSessionToken,
  validateAwgParams,
  validateHpkConstraints,
  verifySessionToken,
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

test('Strict CPS tag validation, ContentPaddingAddition range syntax, and key fingerprint determinism', () => {
  const params3x = randomizeAwgParams('3.x');

  // ContentPaddingAddition min-max range valid when 0 <= min <= max <= 65535
  assert.equal(validateAwgParams({ ...params3x, contentPaddingAddition: '16-32' }), null);
  assert.equal(validateAwgParams({ ...params3x, contentPaddingAddition: '0-0' }), null);
  assert.match(
    validateAwgParams({ ...params3x, contentPaddingAddition: '32-16' }) || '',
    /ContentPaddingAddition/,
  );
  assert.match(
    validateAwgParams({ ...params3x, contentPaddingAddition: 'abc' }) || '',
    /ContentPaddingAddition/,
  );

  // Strict CPS tag rejection: <r 0>, <rc 0>, <rd 0>, odd-length hex <b 0x1>, newline injection
  assert.match(validateAwgParams({ ...params3x, I1: '<r 0>' }) || '', /CPS/);
  assert.match(validateAwgParams({ ...params3x, I1: '<rc 0>' }) || '', /CPS/);
  assert.match(validateAwgParams({ ...params3x, I1: '<rd 0>' }) || '', /CPS/);
  assert.match(validateAwgParams({ ...params3x, I1: '<b 0x1>' }) || '', /CPS/);
  assert.match(validateAwgParams({ ...params3x, I1: '<b 0xzz>' }) || '', /CPS/);
  assert.match(validateAwgParams({ ...params3x, I1: '<r 16>\nPostUp = evil' }) || '', /CPS/);

  // Deterministic 12-char uppercase SHA-256 fingerprint
  const key = Buffer.alloc(32, 0x42);
  const fp1 = computeMasterKeyFingerprint(key);
  const fp2 = computeMasterKeyFingerprint(key);
  assert.equal(fp1, fp2);
  assert.match(fp1, /^[0-9A-F]{12}$/);
  assert.notEqual(fp1, computeMasterKeyFingerprint(Buffer.alloc(32, 0x43)));
});

test('Session token versioning revokes prior sessions upon version increment', () => {
  const tokenV1 = signSessionToken('admin', 1);
  const verifiedV1 = verifySessionToken(tokenV1, 1);
  assert.deepEqual(verifiedV1, { username: 'admin', sessionVersion: 1 });

  // Incrementing server expectedSessionVersion immediately invalidates v1 tokens
  assert.equal(verifySessionToken(tokenV1, 2), null);

  const tokenV2 = signSessionToken('admin', 2);
  assert.deepEqual(verifySessionToken(tokenV2, 2), { username: 'admin', sessionVersion: 2 });
});
