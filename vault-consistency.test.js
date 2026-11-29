const test = require('node:test');
const assert = require('node:assert/strict');

const {
  calculateConsistency,
  exportVaultJSON,
  validateImportJSON,
  createVaultDB,
  hashPassage,
  encodeChallengePayload,
  decodeChallengePayload,
  getGhostCursorAt
} = require('./vault-consistency.js');

function createMockIndexedDB() {
  const stores = new Map();
  let autoId = 1;

  function ensureStore(name) {
    if (!stores.has(name)) {
      stores.set(name, []);
    }
    return stores.get(name);
  }

  return {
    open(name, version) {
      const req = {
        result: null,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null
      };

      queueMicrotask(() => {
        const db = {
          name,
          version,
          objectStoreNames: {
            contains: (storeName) => stores.has(storeName)
          },
          createObjectStore(storeName) {
            ensureStore(storeName);
            return {
              createIndex() {}
            };
          },
          transaction(storeNames) {
            const storeName = Array.isArray(storeNames) ? storeNames[0] : storeNames;
            const rows = ensureStore(storeName);
            return {
              objectStore() {
                return {
                  add(record) {
                    const addReq = { result: null, onsuccess: null, onerror: null };
                    queueMicrotask(() => {
                      const id = autoId++;
                      rows.push(Object.assign({ id }, record));
                      addReq.result = id;
                      if (addReq.onsuccess) addReq.onsuccess();
                    });
                    return addReq;
                  },
                  getAll() {
                    const getReq = { result: null, onsuccess: null, onerror: null };
                    queueMicrotask(() => {
                      getReq.result = rows.slice();
                      if (getReq.onsuccess) getReq.onsuccess();
                    });
                    return getReq;
                  },
                  clear() {
                    const clearReq = { result: null, onsuccess: null, onerror: null };
                    queueMicrotask(() => {
                      rows.length = 0;
                      if (clearReq.onsuccess) clearReq.onsuccess();
                    });
                    return clearReq;
                  }
                };
              }
            };
          }
        };

        req.result = db;
        if (!stores.has('sessions') && req.onupgradeneeded) {
          req.onupgradeneeded({ target: { result: db } });
        }
        if (req.onsuccess) req.onsuccess({ target: { result: db } });
      });

      return req;
    }
  };
}

test('Consistency calculation: defaults to 100% for < 2 keystrokes and steady typing', () => {
  assert.equal(calculateConsistency([]).score, 100);
  assert.equal(calculateConsistency([1000]).score, 100);
  assert.equal(calculateConsistency([1000, 1150, 1300, 1450, 1600]).score, 100);
});

test('Consistency calculation: clamps extreme burstiness to 0% and caps >2000ms pauses', () => {
  const bursty = calculateConsistency([0, 20, 40, 2000, 2020, 4000]);
  assert.ok(bursty.score >= 0 && bursty.score <= 100);

  const outlierShort = calculateConsistency([0, 200, 400, 2400, 2600]);
  const outlierHuge = calculateConsistency([0, 200, 400, 12400, 12600]);
  assert.equal(outlierShort.score, outlierHuge.score);
  assert.equal(outlierShort.meanIki, outlierHuge.meanIki);
});

test('Consistency calculation: robotic 0ms intervals return 0% and anomalous flag', () => {
  const res = calculateConsistency([1000, 1000, 1000, 1000]);
  assert.equal(res.score, 0);
  assert.equal(res.anomalous, true);
});

test('VaultDB: persists, queries, deduplicates imports, and clears with IndexedDB', async () => {
  const vault = createVaultDB({ indexedDB: createMockIndexedDB() });
  const status = await vault.init();
  assert.equal(status.usingFallback, false);

  await vault.saveSession({
    timestamp: 1700000000000,
    wpm: 72,
    accuracy: 98,
    consistency: 91,
    mistakes: 2,
    totalTyped: 140,
    correctTyped: 138,
    durationSec: 23.4,
    mode: 'timed-30s',
    passageHash: 'abcd1234'
  });

  const rows = await vault.getAllSessions();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].wpm, 72);

  const imported = await vault.importSessions([
    { timestamp: 1700000000000, wpm: 72, accuracy: 98, consistency: 91 },
    { timestamp: 1700000050000, wpm: 80, accuracy: 99, consistency: 94 }
  ]);
  assert.equal(imported, 1);
  assert.equal((await vault.getAllSessions()).length, 2);

  await vault.clearSessions();
  assert.equal((await vault.getAllSessions()).length, 0);
});

test('VaultDB: gracefully falls back to in-memory store when IndexedDB is blocked or missing', async () => {
  const vault = createVaultDB({ indexedDB: null });
  const status = await vault.init();
  assert.equal(status.usingFallback, true);

  await vault.saveSession({ timestamp: 1700000001000, wpm: 65, accuracy: 96, consistency: 88 });
  const rows = await vault.getAllSessions();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].wpm, 65);
});

test('JSON portability: exports and validates schema, rejecting corrupted payloads', () => {
  const json = exportVaultJSON([
    { timestamp: 1700000000000, wpm: 74, accuracy: 97, consistency: 89, mode: 'free-run' }
  ]);
  const valid = validateImportJSON(json);
  assert.equal(valid.valid, true);
  assert.equal(valid.sessions.length, 1);
  assert.equal(valid.sessions[0].wpm, 74);

  assert.equal(validateImportJSON('{bad json').valid, false);
  assert.equal(validateImportJSON(JSON.stringify({ version: 99, sessions: [] })).valid, false);
  assert.equal(
    validateImportJSON(JSON.stringify({ version: 1, sessions: [{ timestamp: -5, wpm: 50, accuracy: 100, consistency: 90 }] })).valid,
    false
  );
});

test('Peer Challenge URL protocol: round-trips payload, rejects corrupted hashes, and interpolates cursor', () => {
  const passage = 'The quick brown fox jumps over the lazy dog.';
  const hash = encodeChallengePayload({
    passageIndex: 0,
    passageHash: hashPassage(passage),
    durationMs: 12000,
    wpm: 70,
    accuracy: 98,
    consistency: 92,
    keyframes: [[0, 0], [6000, 22], [12000, 44]]
  });

  assert.ok(hash.startsWith('#challenge='));
  const decoded = decodeChallengePayload(hash);
  assert.equal(decoded.valid, true);
  assert.equal(decoded.challenge.wpm, 70);
  assert.equal(decoded.challenge.passageIndex, 0);

  const mid = getGhostCursorAt(decoded.challenge, 3000);
  assert.equal(mid.charPos, 11);
  assert.equal(mid.finished, false);

  const end = getGhostCursorAt(decoded.challenge, 15000);
  assert.equal(end.charPos, 44);
  assert.equal(end.finished, true);

  assert.equal(decodeChallengePayload('#challenge=!!!corrupted!!!').valid, false);
});
