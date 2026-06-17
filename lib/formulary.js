'use strict';
const fetch = require('node-fetch');
const fs    = require('fs');
const path  = require('path');
const os    = require('os');

const API_BASE   = 'https://formulae.brew.sh/api';
const INDEX_URL  = `${API_BASE}/formula.json`;
const CASK_URL   = `${API_BASE}/cask.json`;
const CACHE_TTL  = 6 * 60 * 60 * 1000; // 6 hours

class Formulary {
  constructor(db, tapsDir) {
    this.db      = db;
    this.tapsDir = tapsDir;
    this._index  = null;
    this._casks  = null;
    this._indexPath = path.join(os.homedir(), '.quickbrew', 'db', 'formula-index.json');
    this._caskPath  = path.join(os.homedir(), '.quickbrew', 'db', 'cask-index.json');
  }

  // ── Index Management ────────────────────────────────────────────────────

  async _loadIndex() {
    if (this._index) return this._index;

    // Try disk cache first
    if (fs.existsSync(this._indexPath)) {
      const stat = fs.statSync(this._indexPath);
      if (Date.now() - stat.mtimeMs < CACHE_TTL) {
        this._index = JSON.parse(fs.readFileSync(this._indexPath, 'utf8'));
        return this._index;
      }
    }

    // Fetch fresh
    const res = await fetch(INDEX_URL, { timeout: 15000 });
    if (!res.ok) throw new Error(`Formula index fetch failed: ${res.status}`);
    const data = await res.json();
    this._index = data;
    fs.writeFileSync(this._indexPath, JSON.stringify(data));
    return this._index;
  }

  async _loadCasks() {
    if (this._casks) return this._casks;
    if (fs.existsSync(this._caskPath)) {
      const stat = fs.statSync(this._caskPath);
      if (Date.now() - stat.mtimeMs < CACHE_TTL) {
        this._casks = JSON.parse(fs.readFileSync(this._caskPath, 'utf8'));
        return this._casks;
      }
    }
    const res = await fetch(CASK_URL, { timeout: 15000 });
    if (!res.ok) throw new Error(`Cask index fetch failed: ${res.status}`);
    const data = await res.json();
    this._casks = data;
    fs.writeFileSync(this._caskPath, JSON.stringify(data));
    return this._casks;
  }

  async update() {
    // Force fresh fetch by deleting cached files
    if (fs.existsSync(this._indexPath)) fs.unlinkSync(this._indexPath);
    if (fs.existsSync(this._caskPath))  fs.unlinkSync(this._caskPath);
    this._index = null;
    this._casks = null;

    const [formulae, casks] = await Promise.all([
      this._loadIndex(),
      this._loadCasks(),
    ]);
    return formulae.length + casks.length;
  }

  // ── Formula Lookup ──────────────────────────────────────────────────────

  async resolve(name) {
    // First try direct API fetch (most accurate)
    try {
      const res = await fetch(`${API_BASE}/formula/${encodeURIComponent(name)}.json`, { timeout: 8000 });
      if (res.ok) {
        const f = await res.json();
        return this._normalizeFormula(f);
      }
    } catch {}

    // Fall back to index
    const index = await this._loadIndex();
    const found = index.find(f => f.name === name || (f.aliases && f.aliases.includes(name)));
    if (!found) throw new Error(`Formula not found: ${name}`);
    return this._normalizeFormula(found);
  }

  async info(name) {
    return this.resolve(name);
  }

  async getLatestVersion(name) {
    try {
      const f = await this.resolve(name);
      return f.version;
    } catch { return null; }
  }

  async search(query) {
    const index = await this._loadIndex();
    const q = query.toLowerCase();
    const results = index.filter(f =>
      f.name.toLowerCase().includes(q) ||
      (f.desc && f.desc.toLowerCase().includes(q)) ||
      (f.aliases && f.aliases.some(a => a.toLowerCase().includes(q)))
    );
    return results.map(f => ({ name: f.name, version: f.versions?.stable, desc: f.desc }));
  }

  async getDeps(name) {
    try {
      const f = await this.resolve(name);
      return f.deps || [];
    } catch { return []; }
  }

  // ── Normalisation ────────────────────────────────────────────────────────

  _normalizeFormula(f) {
    // Determine best bottle URL for this Mac
    const arch   = process.arch === 'arm64' ? 'arm64_sequoia' : 'sequoia';
    const bottle = f.bottle?.stable?.files;
    let url = null;
    let sha256 = null;
    if (bottle) {
      const preferred = arch === 'arm64_sequoia'
        ? ['arm64_tahoe','arm64_sequoia','arm64_sonoma','arm64_ventura','arm64_monterey','all']
        : ['sequoia','sonoma','ventura','monterey','big_sur','catalina','all'];
      for (const tag of preferred) {
        if (bottle[tag]) { url = bottle[tag].url; sha256 = bottle[tag].sha256; break; }
      }
    }

    return {
      name:         f.name,
      version:      f.versions?.stable || f.version || 'unknown',
      desc:         f.desc || '',
      homepage:     f.homepage || '',
      license:      f.license || '',
      bottle_url:   url,
      sha256,
      deps:         [
        ...(f.dependencies || []),
        ...(f.build_dependencies || []),
      ],
      opt_deps:     f.optional_dependencies || [],
      conflicts:    f.conflicts_with || [],
      caveats:      f.caveats || '',
      tap:          f.tap || 'homebrew/core',
    };
  }
}

module.exports = { Formulary };
