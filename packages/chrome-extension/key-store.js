/**
 * IndexedDB storage for the extension's non-extractable ES256 device keypair.
 * IndexedDB persists CryptoKey objects natively inside the extension's origin without exporting key bytes.
 */
import { generateDeviceKeyPair } from './core.js';

const DB_NAME = 'dba-extension-keys';
const STORE = 'keys';
const KEY_ID = 'device-keypair';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txGet(db, id) {
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(id);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => reject(req.error);
  });
}

function txPut(db, id, value) {
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readwrite').objectStore(STORE).put(value, id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

/** Return the extension's non-extractable P-256 keypair, generating and saving one if absent. */
export async function getOrCreateDeviceKeyPair() {
  const db = await openDb();
  try {
    let pair = await txGet(db, KEY_ID);
    if (!pair) {
      pair = await generateDeviceKeyPair();
      await txPut(db, KEY_ID, pair);
    }
    return pair;
  } finally {
    db.close();
  }
}
