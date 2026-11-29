(function (root) {
  'use strict';

  const DB_NAME = 'keyrush-vault';
  const DB_VERSION = 1;
  const STORE_NAME = 'sessions';
  const MAX_IKI_MS = 2000;
  const EXPORT_VERSION = 1;
  const CHALLENGE_VERSION = 1;

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  /**
   * Computes Typing Consistency (%) from consecutive keystroke timestamps (ms).
   * Caps outlier pauses (> 2000ms) and handles edge cases cleanly.
   */
  function calculateConsistency(timestamps) {
    if (!Array.isArray(timestamps) || timestamps.length < 2) {
      return {
        score: 100,
        meanIki: 0,
        stdDev: 0,
        cv: 0,
        sampleCount: 0,
        anomalous: false
      };
    }

    const intervals = [];
    for (let i = 1; i < timestamps.length; i++) {
      const prev = Number(timestamps[i - 1]);
      const curr = Number(timestamps[i]);
      if (!Number.isFinite(prev) || !Number.isFinite(curr)) continue;
      const delta = Math.max(0, curr - prev);
      intervals.push(Math.min(MAX_IKI_MS, delta));
    }

    const n = intervals.length;
    if (n === 0) {
      return {
        score: 100,
        meanIki: 0,
        stdDev: 0,
        cv: 0,
        sampleCount: 0,
        anomalous: false
      };
    }

    const sum = intervals.reduce((acc, v) => acc + v, 0);
    const mean = sum / n;

    if (mean === 0) {
      return {
        score: 0,
        meanIki: 0,
        stdDev: 0,
        cv: 0,
        sampleCount: n,
        anomalous: true
      };
    }

    if (n < 2) {
      return {
        score: 100,
        meanIki: Math.round(mean),
        stdDev: 0,
        cv: 0,
        sampleCount: n,
        anomalous: false
      };
    }

    const variance = intervals.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / n;
    const stdDev = Math.sqrt(variance);
    const cv = stdDev / mean;
    const score = clamp(Math.round((1 - cv) * 100), 0, 100);

    return {
      score,
      meanIki: Math.round(mean),
      stdDev: Math.round(stdDev),
      cv: Number(cv.toFixed(4)),
      sampleCount: n,
      anomalous: false
    };
  }

  function normalizeSessionRecord(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const timestamp = Number(raw.timestamp);
    const wpm = Number(raw.wpm);
    const accuracy = Number(raw.accuracy);
    const consistency = Number(raw.consistency);
    if (
      !Number.isFinite(timestamp) || timestamp <= 0 ||
      !Number.isFinite(wpm) || wpm < 0 ||
      !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 100 ||
      !Number.isFinite(consistency) || consistency < 0 || consistency > 100
    ) {
      return null;
    }

    return {
      timestamp: Math.round(timestamp),
      wpm: Math.round(wpm),
      accuracy: clamp(Math.round(accuracy), 0, 100),
      consistency: clamp(Math.round(consistency), 0, 100),
      mistakes: Math.max(0, Math.round(Number(raw.mistakes) || 0)),
      totalTyped: Math.max(0, Math.round(Number(raw.totalTyped) || 0)),
      correctTyped: Math.max(0, Math.round(Number(raw.correctTyped) || 0)),
      durationSec: Math.max(0, Number((Number(raw.durationSec) || 0).toFixed(2))),
      mode: typeof raw.mode === 'string' && raw.mode.trim() ? raw.mode.trim().slice(0, 32) : 'timed',
      passageHash: typeof raw.passageHash === 'string' ? raw.passageHash.slice(0, 32) : ''
    };
  }

  function exportVaultJSON(sessions) {
    const safeList = Array.isArray(sessions)
      ? sessions.map(normalizeSessionRecord).filter(Boolean)
      : [];
    return JSON.stringify({
      version: EXPORT_VERSION,
      app: 'KeyRush',
      exportedAt: new Date().toISOString(),
      count: safeList.length,
      sessions: safeList
    }, null, 2);
  }

  function validateImportJSON(rawText) {
    if (typeof rawText !== 'string' || !rawText.trim()) {
      return { valid: false, error: 'Import file is empty.', sessions: [] };
    }
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch (_err) {
      return { valid: false, error: 'Invalid JSON syntax.', sessions: [] };
    }
    if (!parsed || typeof parsed !== 'object' || parsed.version !== EXPORT_VERSION || !Array.isArray(parsed.sessions)) {
      return { valid: false, error: 'Unsupported or malformed vault schema.', sessions: [] };
    }

    const validSessions = [];
    for (let i = 0; i < parsed.sessions.length; i++) {
      const normalized = normalizeSessionRecord(parsed.sessions[i]);
      if (!normalized) {
        return { valid: false, error: `Invalid session entry at index ${i}.`, sessions: [] };
      }
      validSessions.push(normalized);
    }

    return { valid: true, error: null, sessions: validSessions };
  }

  function createVaultDB(options = {}) {
    const dbName = options.dbName || DB_NAME;
    const dbVersion = options.dbVersion || DB_VERSION;
    const idb = options.indexedDB !== undefined
      ? options.indexedDB
      : (typeof indexedDB !== 'undefined' ? indexedDB : null);

    let db = null;
    let initPromise = null;
    let usingFallback = false;
    let fallbackReason = '';
    const memorySessions = [];
    let memoryIdSeq = 1;

    function activateFallback(reason) {
      usingFallback = true;
      fallbackReason = reason || 'IndexedDB unavailable';
      db = null;
      return null;
    }

    function init() {
      if (initPromise) return initPromise;

      initPromise = new Promise((resolve) => {
        if (!idb || typeof idb.open !== 'function') {
          activateFallback('IndexedDB is not supported in this environment.');
          resolve({ usingFallback, fallbackReason });
          return;
        }

        try {
          const request = idb.open(dbName, dbVersion);

          request.onupgradeneeded = (event) => {
            const database = event.target.result;
            if (!database.objectStoreNames.contains(STORE_NAME)) {
              const store = database.createObjectStore(STORE_NAME, {
                keyPath: 'id',
                autoIncrement: true
              });
              store.createIndex('timestamp', 'timestamp', { unique: false });
              store.createIndex('wpm', 'wpm', { unique: false });
              store.createIndex('mode', 'mode', { unique: false });
              store.createIndex('accuracy', 'accuracy', { unique: false });
            }
          };

          request.onsuccess = (event) => {
            db = event.target.result;
            usingFallback = false;
            fallbackReason = '';
            resolve({ usingFallback, fallbackReason });
          };

          request.onerror = () => {
            const msg = request.error && request.error.message
              ? request.error.message
              : 'IndexedDB access was blocked.';
            activateFallback(msg);
            resolve({ usingFallback, fallbackReason });
          };

          request.onblocked = () => {
            activateFallback('IndexedDB upgrade blocked by another tab.');
            resolve({ usingFallback, fallbackReason });
          };
        } catch (err) {
          activateFallback(err && err.message ? err.message : 'IndexedDB initialization failed.');
          resolve({ usingFallback, fallbackReason });
        }
      });

      return initPromise;
    }

    async function saveSession(rawRecord) {
      await init();
      const record = normalizeSessionRecord(rawRecord);
      if (!record) return null;

      if (usingFallback || !db) {
        const entry = Object.assign({ id: memoryIdSeq++ }, record);
        memorySessions.push(entry);
        return entry;
      }

      return new Promise((resolve) => {
        try {
          const tx = db.transaction([STORE_NAME], 'readwrite');
          const store = tx.objectStore(STORE_NAME);
          const req = store.add(record);
          req.onsuccess = () => resolve(Object.assign({ id: req.result }, record));
          req.onerror = () => {
            activateFallback('IndexedDB write failed; switched to transient memory.');
            const entry = Object.assign({ id: memoryIdSeq++ }, record);
            memorySessions.push(entry);
            resolve(entry);
          };
        } catch (err) {
          activateFallback(err && err.message ? err.message : 'IndexedDB write error.');
          const entry = Object.assign({ id: memoryIdSeq++ }, record);
          memorySessions.push(entry);
          resolve(entry);
        }
      });
    }

    async function getAllSessions() {
      await init();
      if (usingFallback || !db) {
        return memorySessions.slice().sort((a, b) => b.timestamp - a.timestamp);
      }

      return new Promise((resolve) => {
        try {
          const tx = db.transaction([STORE_NAME], 'readonly');
          const store = tx.objectStore(STORE_NAME);
          const req = store.getAll();
          req.onsuccess = () => {
            const rows = Array.isArray(req.result) ? req.result.slice() : [];
            rows.sort((a, b) => b.timestamp - a.timestamp);
            resolve(rows);
          };
          req.onerror = () => {
            activateFallback('IndexedDB read failed; using transient memory.');
            resolve(memorySessions.slice().sort((a, b) => b.timestamp - a.timestamp));
          };
        } catch (_err) {
          activateFallback('IndexedDB read error.');
          resolve(memorySessions.slice().sort((a, b) => b.timestamp - a.timestamp));
        }
      });
    }

    async function importSessions(records) {
      await init();
      if (!Array.isArray(records)) return 0;
      const existing = await getAllSessions();
      const seen = new Set(existing.map((r) => `${r.timestamp}:${r.wpm}:${r.accuracy}:${r.consistency}`));
      let importedCount = 0;

      for (const raw of records) {
        const record = normalizeSessionRecord(raw);
        if (!record) continue;
        const sig = `${record.timestamp}:${record.wpm}:${record.accuracy}:${record.consistency}`;
        if (seen.has(sig)) continue;
        seen.add(sig);
        await saveSession(record);
        importedCount++;
      }
      return importedCount;
    }

    async function clearSessions() {
      await init();
      memorySessions.length = 0;
      if (usingFallback || !db) return true;

      return new Promise((resolve) => {
        try {
          const tx = db.transaction([STORE_NAME], 'readwrite');
          const store = tx.objectStore(STORE_NAME);
          const req = store.clear();
          req.onsuccess = () => resolve(true);
          req.onerror = () => resolve(false);
        } catch (_err) {
          resolve(false);
        }
      });
    }

    function getStatus() {
      return {
        dbName,
        dbVersion,
        usingFallback,
        fallbackReason
      };
    }

    return {
      init,
      saveSession,
      getAllSessions,
      importSessions,
      clearSessions,
      getStatus
    };
  }

  function hashPassage(text) {
    const str = String(text || '');
    let hash = 2166136261;
    for (let i = 0; i < str.length; i++) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  function toBase64Url(str) {
    let base64;
    if (typeof Buffer !== 'undefined') {
      base64 = Buffer.from(str, 'utf8').toString('base64');
    } else {
      const bytes = new TextEncoder().encode(str);
      let binary = '';
      for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      base64 = btoa(binary);
    }
    return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function fromBase64Url(b64url) {
    const padded = b64url.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64url.length + 3) % 4);
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(padded, 'base64').toString('utf8');
    }
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  }

  function encodeChallengePayload(data) {
    if (!data || typeof data !== 'object') return '';
    const keyframes = Array.isArray(data.keyframes)
      ? data.keyframes
        .filter((pt) => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1]))
        .map((pt) => [Math.max(0, Math.round(pt[0])), Math.max(0, Math.round(pt[1]))])
      : [];

    const payload = {
      v: CHALLENGE_VERSION,
      ph: typeof data.passageHash === 'string' ? data.passageHash : hashPassage(data.passageText || ''),
      t: Math.max(100, Math.round(Number(data.durationMs) || 0)),
      w: Math.max(0, Math.round(Number(data.wpm) || 0)),
      a: clamp(Math.round(Number(data.accuracy) || 0), 0, 100),
      c: clamp(Math.round(Number(data.consistency) || 0), 0, 100),
      k: keyframes
    };

    if (Number.isInteger(data.passageIndex) && data.passageIndex >= 0) {
      payload.pi = data.passageIndex;
    } else if (typeof data.passageText === 'string' && data.passageText.length > 0) {
      payload.pt = data.passageText;
    }

    return `#challenge=${toBase64Url(JSON.stringify(payload))}`;
  }

  function decodeChallengePayload(hashOrToken) {
    if (typeof hashOrToken !== 'string' || !hashOrToken.trim()) {
      return { valid: false, error: 'Missing challenge payload.', challenge: null };
    }
    const trimmed = hashOrToken.trim();
    const token = trimmed.startsWith('#challenge=')
      ? trimmed.slice('#challenge='.length)
      : trimmed;

    if (!token) {
      return { valid: false, error: 'Empty challenge token.', challenge: null };
    }

    let parsed;
    try {
      const jsonStr = fromBase64Url(token);
      parsed = JSON.parse(jsonStr);
    } catch (_err) {
      return { valid: false, error: 'Corrupted challenge link.', challenge: null };
    }

    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.v !== CHALLENGE_VERSION ||
      typeof parsed.ph !== 'string' ||
      !Number.isFinite(parsed.t) || parsed.t <= 0 ||
      !Number.isFinite(parsed.w) || parsed.w < 0 ||
      !Number.isFinite(parsed.a) || parsed.a < 0 || parsed.a > 100 ||
      !Number.isFinite(parsed.c) || parsed.c < 0 || parsed.c > 100 ||
      !Array.isArray(parsed.k) || parsed.k.length === 0
    ) {
      return { valid: false, error: 'Invalid challenge data format.', challenge: null };
    }

    const keyframes = [];
    for (const pt of parsed.k) {
      if (!Array.isArray(pt) || pt.length < 2 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
        return { valid: false, error: 'Invalid challenge cadence keyframes.', challenge: null };
      }
      keyframes.push([Math.max(0, Math.round(pt[0])), Math.max(0, Math.round(pt[1]))]);
    }
    keyframes.sort((a, b) => a[0] - b[0]);

    return {
      valid: true,
      error: null,
      challenge: {
        version: parsed.v,
        passageIndex: Number.isInteger(parsed.pi) ? parsed.pi : null,
        passageText: typeof parsed.pt === 'string' ? parsed.pt : null,
        passageHash: parsed.ph,
        durationMs: Math.round(parsed.t),
        wpm: Math.round(parsed.w),
        accuracy: Math.round(parsed.a),
        consistency: Math.round(parsed.c),
        keyframes
      }
    };
  }

  function getGhostCursorAt(challenge, elapsedMs) {
    if (!challenge || !Array.isArray(challenge.keyframes) || challenge.keyframes.length === 0) {
      return { charPos: 0, finished: false };
    }
    const t = Math.max(0, Number(elapsedMs) || 0);
    const frames = challenge.keyframes;

    if (t <= frames[0][0]) {
      return { charPos: frames[0][1], finished: false };
    }
    const last = frames[frames.length - 1];
    if (t >= last[0]) {
      return { charPos: last[1], finished: true };
    }

    for (let i = 1; i < frames.length; i++) {
      const [t0, p0] = frames[i - 1];
      const [t1, p1] = frames[i];
      if (t <= t1) {
        const span = Math.max(1, t1 - t0);
        const ratio = (t - t0) / span;
        return {
          charPos: Math.round(p0 + (p1 - p0) * ratio),
          finished: false
        };
      }
    }

    return { charPos: last[1], finished: true };
  }

  const api = {
    DB_NAME,
    DB_VERSION,
    STORE_NAME,
    MAX_IKI_MS,
    calculateConsistency,
    normalizeSessionRecord,
    exportVaultJSON,
    validateImportJSON,
    createVaultDB,
    hashPassage,
    encodeChallengePayload,
    decodeChallengePayload,
    getGhostCursorAt
  };

  if (typeof window !== 'undefined') {
    window.KeyRushVault = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
