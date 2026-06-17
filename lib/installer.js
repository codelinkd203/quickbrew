'use strict';

const fs    = require('fs');
const path  = require('path');
const chalk = require('chalk');
const ora   = require('ora');
const { spawnSync } = require('child_process');
const { patchPackage, createOptSymlink } = require('./patcher');

class Installer {
  constructor(cellarDir, binDir, db) {
    this.cellarDir = cellarDir;
    this.binDir    = binDir;
    this.db        = db;
  }

  async install(pkg, tarball, { force = false } = {}) {
    // ── Guard: need a real tarball ────────────────────────────────────────
    if (!tarball) {
      if (pkg.bottle_url) {
        console.log(chalk.red(`  ✗ ${chalk.bold(pkg.name)} — download failed, skipping`));
      } else {
        console.log(chalk.yellow(`  ⚠  ${chalk.bold(pkg.name)} ${chalk.dim(pkg.version)} — source-only (no pre-built bottle)`));
        console.log(chalk.dim(`     Install with Homebrew: brew install ${pkg.name}`));
      }
      return false;
    }

    if (!fs.existsSync(tarball)) {
      console.log(chalk.red(`  ✗ ${chalk.bold(pkg.name)} — tarball missing`));
      return false;
    }

    const size = fs.statSync(tarball).size;
    if (size < 1024) {
      console.log(chalk.red(`  ✗ ${chalk.bold(pkg.name)} — tarball corrupt (${size}B)`));
      try { fs.unlinkSync(tarball); } catch {}
      return false;
    }

    const spinner = ora(`Installing ${chalk.bold(pkg.name)} ${chalk.dim(pkg.version)}…`).start();
    const pkgDir  = path.join(this.cellarDir, pkg.name, pkg.version);

    try {
      // ── Extract ─────────────────────────────────────────────────────────
      if (force && fs.existsSync(pkgDir)) {
        fs.rmSync(pkgDir, { recursive: true, force: true });
      }

      if (!fs.existsSync(pkgDir)) {
        fs.mkdirSync(pkgDir, { recursive: true });

        // Homebrew bottles pack as <name>/<version>/<contents> — strip 2 components.
        // Some edge cases need 1. Try both.
        let extracted = false;
        for (const strip of ['2', '1', '0']) {
          const r = spawnSync('tar', ['-xzf', tarball, '-C', pkgDir, `--strip-components=${strip}`], {
            stdio: 'pipe', timeout: 120_000,
          });
          if (r.status === 0) { extracted = true; break; }
        }

        if (!extracted) {
          fs.rmSync(pkgDir, { recursive: true, force: true });
          spinner.fail(chalk.red(`Failed to extract ${pkg.name}`));
          return false;
        }
      }

      // ── Patch dylib paths ────────────────────────────────────────────────
      // Homebrew bottles embed @@HOMEBREW_CELLAR@@ / @@HOMEBREW_PREFIX@@ placeholders
      // and real /usr/local paths that brew rewrites at install time.  We must do the same.
      spinner.text = `Patching ${chalk.bold(pkg.name)} dylib paths…`;
      const allInstalled = this.db.list().map(p => p.name);
      const patchResult  = patchPackage(pkg.name, pkg.version, pkgDir, allInstalled);

      // ── Link binaries ────────────────────────────────────────────────────
      const linked = this._linkBinaries(pkg.name, pkgDir);

      // ── Record in DB only on real success ────────────────────────────────
      this.db.set(pkg.name, {
        name:         pkg.name,
        version:      pkg.version,
        cellar:       pkgDir,
        linked,
        patched:      patchResult.patched,
        installed_at: new Date().toISOString(),
      });

      const patchNote = patchResult.patched > 0
        ? chalk.dim(`  patched ${patchResult.patched} binary/dylib`)
        : '';
      spinner.succeed(
        chalk.green(`Installed ${chalk.bold(pkg.name)}`) +
        chalk.dim(` ${pkg.version}`) +
        (linked.length ? chalk.dim(`  [${linked.join(', ')}]`) : '') +
        patchNote
      );

      if (pkg.caveats) {
        console.log(chalk.yellow(`\n  ⚠  Caveats for ${pkg.name}:`));
        console.log(chalk.dim('  ' + pkg.caveats.trim().split('\n').join('\n  ') + '\n'));
      }

      return true;

    } catch (e) {
      spinner.fail(chalk.red(`Failed to install ${pkg.name}: ${e.message}`));
      try { fs.rmSync(pkgDir, { recursive: true, force: true }); } catch {}
      return false;
    }
  }

  _linkBinaries(name, pkgDir) {
    const linked = [];
    for (const sub of ['bin', 'sbin']) {
      const dir = path.join(pkgDir, sub);
      if (!fs.existsSync(dir)) continue;
      for (const file of fs.readdirSync(dir)) {
        const src  = path.join(dir, file);
        const dst  = path.join(this.binDir, file);
        try {
          const stat = fs.statSync(src);
          if (!stat.isFile() && !stat.isSymlink()) continue;
        } catch { continue; }
        try { fs.unlinkSync(dst); } catch {}
        try {
          fs.symlinkSync(src, dst);
          try { fs.chmodSync(src, 0o755); } catch {}
          linked.push(file);
        } catch {}
      }
    }
    return linked;
  }

  link(name) {
    const record = this.db.get(name);
    if (!record) throw new Error(`${name} is not installed`);
    const linked = this._linkBinaries(name, record.cellar);
    this.db.set(name, { ...record, linked });
    return linked;
  }

  unlink(name) {
    const record = this.db.get(name);
    if (!record) return;
    for (const bin of (record.linked || [])) {
      try { fs.unlinkSync(path.join(this.binDir, bin)); } catch {}
    }
    this.db.set(name, { ...record, linked: [] });
  }

  async uninstall(name) {
    const record = this.db.get(name);
    if (!record) throw new Error(`${name} is not installed`);
    this.unlink(name);
    const pkgBase = path.join(this.cellarDir, name);
    if (fs.existsSync(pkgBase)) fs.rmSync(pkgBase, { recursive: true, force: true });
    // Remove opt symlink
    const optLink = path.join(require('./patcher').QB_OPT, name);
    try { fs.unlinkSync(optLink); } catch {}
    this.db.delete(name);
  }
}

module.exports = { Installer };
