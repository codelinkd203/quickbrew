'use strict';

const fs      = require('fs');
const path    = require('path');
const fetch   = require('node-fetch');
const chalk   = require('chalk');
const { MultiBar, Presets } = require('cli-progress');

const PARALLEL = 8;       // max simultaneous downloads
const TIMEOUT  = 30000;

// ── ghcr.io token cache ─────────────────────────────────────────────────────
const _tokenCache = new Map(); // name → { token, expires }

async function getGhcrToken(pkgName) {
  const cached = _tokenCache.get(pkgName);
  if (cached && cached.expires > Date.now()) return cached.token;

  const url = `https://ghcr.io/token?scope=repository:homebrew/core/${pkgName}:pull&service=ghcr.io`;
  const res = await fetch(url, { timeout: TIMEOUT });
  if (!res.ok) throw new Error(`Token fetch failed for ${pkgName}: HTTP ${res.status}`);
  const { token } = await res.json();
  _tokenCache.set(pkgName, { token, expires: Date.now() + 50 * 60 * 1000 }); // 50 min TTL
  return token;
}

// Extract package name from a ghcr.io bottle URL
// e.g. https://ghcr.io/v2/homebrew/core/jq/blobs/sha256:abc → "jq"
function pkgNameFromUrl(url) {
  const m = url.match(/ghcr\.io\/v2\/homebrew\/core\/([^/]+)\//);
  return m ? decodeURIComponent(m[1]) : null;
}

class Downloader {
  constructor(cacheDir, cache, { verbose = false } = {}) {
    this.cacheDir = cacheDir;
    this.cache    = cache;
    this.verbose  = verbose;
  }

  // Returns Map<name, filePath> — only contains entries that actually succeeded
  async downloadAll(plan) {
    const results = new Map();

    // Separate cache hits from needed downloads
    const toDownload = [];
    for (const pkg of plan) {
      if (!pkg.bottle_url) {
        // src-only package — skip download, will be noted at install
        continue;
      }
      const cached = this.cache.get(pkg.name, pkg.version);
      if (cached) {
        if (this.verbose) console.log(chalk.dim(`  ⚡ cache hit: ${pkg.name}`));
        results.set(pkg.name, cached);
      } else {
        toDownload.push(pkg);
      }
    }

    const cacheHits = plan.filter(p => results.has(p.name)).length;
    if (cacheHits > 0) {
      console.log(chalk.green(`  ⚡ ${cacheHits} package(s) from cache`));
    }

    if (!toDownload.length) return results;

    console.log(chalk.bold(`\n  Downloading ${toDownload.length} package(s) (${Math.min(PARALLEL, toDownload.length)}× parallel):\n`));

    const multi = new MultiBar({
      format: `  {name} ${chalk.cyan('{bar}')} {percentage}% {speed} {status}`,
      barCompleteChar:   '█',
      barIncompleteChar: '░',
      hideCursor:        true,
      clearOnComplete:   false,
      stopOnComplete:    true,
      barsize:           20,
      forceRedraw:       true,
    }, Presets.shades_grey);

    const queue   = [...toDownload];
    const workers = Math.min(PARALLEL, queue.length);

    const runNext = async () => {
      while (queue.length) {
        const pkg = queue.shift();
        const bar = multi.create(100, 0, {
          name:   chalk.bold(pkg.name.substring(0, 18).padEnd(18)),
          speed:  '',
          status: chalk.dim('connecting…'),
        });

        try {
          const filePath = await this._downloadOne(pkg, bar);
          this.cache.set(pkg.name, pkg.version, filePath);
          results.set(pkg.name, filePath);
          bar.update(100, { status: chalk.green('✓') });
        } catch (e) {
          const msg = e.message.length > 30 ? e.message.substring(0, 30) + '…' : e.message;
          bar.update(bar.value, { status: chalk.red(`✗ ${msg}`) });
          if (this.verbose) process.stderr.write(chalk.red(`\n  [${pkg.name}] ${e.message}\n`));
          // Do NOT add to results — caller must handle missing entries
        }
      }
    };

    await Promise.all(Array.from({ length: workers }, runNext));
    multi.stop();
    console.log();
    return results;
  }

  async _downloadOne(pkg, bar) {
    const url     = pkg.bottle_url;
    const isGhcr  = url.includes('ghcr.io');
    const pkgSlug = pkgNameFromUrl(url) || pkg.name;

    // ── Build request headers ──────────────────────────────────────────────
    const headers = {
      'User-Agent': 'quickbrew/1.0 (node-fetch)',
    };

    if (isGhcr) {
      bar.update(0, { status: chalk.dim('auth…') });
      const token = await getGhcrToken(pkgSlug);
      headers['Authorization'] = `Bearer ${token}`;
    }

    // ── Resume support ─────────────────────────────────────────────────────
    const destName = `${pkg.name}-${pkg.version}.tar.gz`;
    const destPath = path.join(this.cacheDir, destName);
    const tmpPath  = destPath + '.part';

    let startByte = 0;
    if (fs.existsSync(tmpPath)) {
      startByte = fs.statSync(tmpPath).size;
      if (startByte > 0) headers['Range'] = `bytes=${startByte}-`;
    }

    bar.update(0, { status: chalk.dim('connecting…') });

    // ── First request ──────────────────────────────────────────────────────
    let res = await fetch(url, { headers, timeout: TIMEOUT, redirect: 'follow' });

    // 401 → refresh token and retry once
    if (res.status === 401 && isGhcr) {
      _tokenCache.delete(pkgSlug);
      const freshToken = await getGhcrToken(pkgSlug);
      headers['Authorization'] = `Bearer ${freshToken}`;
      if (startByte > 0) headers['Range'] = `bytes=${startByte}-`;
      res = await fetch(url, { headers, timeout: TIMEOUT, redirect: 'follow' });
    }

    // If range not honored, restart from scratch
    if (res.status === 200 && startByte > 0) {
      startByte = 0;
      delete headers['Range'];
    } else if (!res.ok && res.status !== 206) {
      // Try to read error body for better diagnostics
      let body = '';
      try { body = (await res.text()).slice(0, 120); } catch {}
      throw new Error(`HTTP ${res.status} — ${body || res.statusText || 'no detail'}`);
    }

    const contentLength = parseInt(res.headers.get('content-length') || '0', 10);
    const totalBytes    = startByte + contentLength;

    return this._stream(res, tmpPath, destPath, startByte, totalBytes, bar);
  }

  _stream(res, tmpPath, destPath, startByte, totalBytes, bar) {
    return new Promise((resolve, reject) => {
      const writer     = fs.createWriteStream(tmpPath, { flags: startByte > 0 ? 'a' : 'w' });
      let downloaded   = startByte;
      let lastTime     = Date.now();
      let lastBytes    = startByte;

      res.body.on('data', chunk => {
        downloaded += chunk.length;
        writer.write(chunk);

        const now     = Date.now();
        const elapsed = (now - lastTime) / 1000;
        if (elapsed >= 0.25) {
          const bps  = (downloaded - lastBytes) / elapsed;
          const pct  = totalBytes > 0
            ? Math.min(99, Math.round(downloaded / totalBytes * 100))
            : Math.min(99, Math.round(downloaded / 1e6));   // progress without total
          bar.update(pct, {
            speed:  chalk.dim(fmtSpeed(bps)),
            status: chalk.dim(fmtBytes(downloaded) + (totalBytes ? `/${fmtBytes(totalBytes)}` : '')),
          });
          lastTime  = now;
          lastBytes = downloaded;
        }
      });

      res.body.on('end', () => {
        writer.end(() => {
          const size = fs.existsSync(tmpPath) ? fs.statSync(tmpPath).size : 0;
          if (size < 1024) {
            // Suspiciously small — likely an error page, not a real tarball
            fs.unlinkSync(tmpPath);
            return reject(new Error(`Download too small (${size} bytes) — likely auth error`));
          }
          try {
            fs.renameSync(tmpPath, destPath);
            resolve(destPath);
          } catch (e) { reject(e); }
        });
      });

      res.body.on('error', e => { writer.destroy(); reject(e); });
    });
  }
}

function fmtBytes(b) {
  if (b >= 1e9) return (b / 1e9).toFixed(1) + 'GB';
  if (b >= 1e6) return (b / 1e6).toFixed(1) + 'MB';
  if (b >= 1e3) return (b / 1e3).toFixed(0) + 'KB';
  return b + 'B';
}
function fmtSpeed(bps) { return fmtBytes(bps) + '/s'; }

module.exports = { Downloader };
