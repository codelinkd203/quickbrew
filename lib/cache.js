'use strict';

const fs   = require('fs');
const path = require('path');

const META_FILE  = 'cache-meta.json';
const MAX_BYTES  = 5 * 1024 * 1024 * 1024; // 5 GB default max

class Cache {
  constructor(cacheDir) {
    this.dir      = cacheDir;
    this.metaPath = path.join(cacheDir, META_FILE);
    this.meta     = this._loadMeta();
  }

  _loadMeta() {
    try { return JSON.parse(fs.readFileSync(this.metaPath, 'utf8')); }
    catch { return { hits: 0, misses: 0, entries: {} }; }
  }

  _saveMeta() {
    fs.writeFileSync(this.metaPath, JSON.stringify(this.meta, null, 2));
  }

  _key(name, version) {
    return `${name}@${version}`;
  }

  get(name, version) {
    const key   = this._key(name, version);
    const entry = this.meta.entries[key];
    if (!entry) { this.meta.misses++; this._saveMeta(); return null; }

    // Validate file still exists
    if (!fs.existsSync(entry.path)) {
      delete this.meta.entries[key];
      this.meta.misses++;
      this._saveMeta();
      return null;
    }

    // Update LRU timestamp
    entry.lastAccess = Date.now();
    this.meta.hits++;
    this._saveMeta();
    return entry.path;
  }

  set(name, version, filePath) {
    const key  = this._key(name, version);
    const size = fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;

    this.meta.entries[key] = {
      name,
      version,
      path:       filePath,
      size,
      createdAt:  Date.now(),
      lastAccess: Date.now(),
    };
    this._saveMeta();
    this._evictIfNeeded();
  }

  _evictIfNeeded() {
    const entries  = Object.values(this.meta.entries);
    const total    = entries.reduce((s, e) => s + (e.size || 0), 0);
    if (total <= MAX_BYTES) return;

    // Sort by LRU: oldest last-access first
    entries.sort((a, b) => a.lastAccess - b.lastAccess);

    let freed = 0;
    for (const entry of entries) {
      if (total - freed <= MAX_BYTES * 0.8) break;
      try { fs.unlinkSync(entry.path); } catch {}
      freed += entry.size || 0;
      delete this.meta.entries[`${entry.name}@${entry.version}`];
    }
    this._saveMeta();
  }

  clean(all = false) {
    const entries = Object.values(this.meta.entries);
    let freed = 0;

    if (all) {
      for (const e of entries) {
        try { fs.unlinkSync(e.path); freed += e.size || 0; } catch {}
      }
      this.meta.entries = {};
    } else {
      // Remove entries older than 30 days
      const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
      for (const e of entries) {
        if (e.lastAccess < cutoff) {
          try { fs.unlinkSync(e.path); freed += e.size || 0; } catch {}
          delete this.meta.entries[`${e.name}@${e.version}`];
        }
      }
    }

    this._saveMeta();
    return freed;
  }

  list() {
    return Object.values(this.meta.entries).map(e => ({
      name:    e.name,
      version: e.version,
      size:    e.size || 0,
      age:     _age(e.createdAt),
    }));
  }

  stats() {
    const entries = Object.values(this.meta.entries);
    return {
      count:  entries.length,
      size:   entries.reduce((s, e) => s + (e.size || 0), 0),
      hits:   this.meta.hits || 0,
      misses: this.meta.misses || 0,
    };
  }
}

function _age(ts) {
  const diff = Date.now() - ts;
  const days = Math.floor(diff / 86400000);
  if (days > 0) return `${days}d ago`;
  const hours = Math.floor(diff / 3600000);
  if (hours > 0) return `${hours}h ago`;
  return 'just now';
}

module.exports = { Cache };
