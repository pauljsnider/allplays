'use strict';

// Projecting a season otherwise costs three single-document RPCs per recorded
// game, two of them for the same control documents. Requests made in the same
// turn share one deduplicated getAll. Create one reader per request so its
// results never outlive that request.
function createBatchedDocumentReader(firestore) {
  const reads = new Map();
  let batch = null;
  return (path) => {
    if (reads.has(path)) return reads.get(path);
    if (!batch) {
      const currentBatch = { paths: [] };
      currentBatch.snapshots = Promise.resolve().then(() => {
        batch = null;
        return firestore.getAll(...currentBatch.paths.map((entry) => firestore.doc(entry)));
      });
      batch = currentBatch;
    }
    const index = batch.paths.push(path) - 1;
    const read = batch.snapshots.then((snapshots) => snapshots[index]);
    reads.set(path, read);
    return read;
  };
}

// Per-instance cache that shares in-flight loads, evicts the oldest entry at
// its size bound, and never retains a failed load.
function createExpiringLoader({ ttlMs, maxEntries }) {
  const entries = new Map();
  return (key, load, now = Date.now()) => {
    const cached = entries.get(key);
    if (cached && cached.expiresAt > now) return cached.value;
    entries.delete(key);
    while (entries.size >= maxEntries) entries.delete(entries.keys().next().value);
    const entry = { value: load(), expiresAt: now + ttlMs };
    entries.set(key, entry);
    entry.value.catch(() => {
      if (entries.get(key) === entry) entries.delete(key);
    });
    return entry.value;
  };
}

module.exports = { createBatchedDocumentReader, createExpiringLoader };
