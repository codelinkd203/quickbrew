'use strict';

/**
 * Homebrew Bottle Patcher
 *
 * Homebrew bottles embed placeholder strings that `brew install` rewrites
 * at install time. quickbrew must do the same or binaries will crash with
 * "Library not loaded" errors.
 *
 * Placeholders in Mach-O load commands:
 *   @@HOMEBREW_CELLAR@@  → /usr/local/Cellar  (Intel) / /opt/homebrew/Cellar (ARM)
 *   @@HOMEBREW_PREFIX@@  → /usr/local          (Intel) / /opt/homebrew         (ARM)
 *   @@HOMEBREW_REPOSITORY@@ → same as prefix usually
 *
 * Strategy:
 *   1. Walk the extracted cellar dir, find all Mach-O files (magic 0xFEEDFACE / CF / etc)
 *   2. `otool -L` each file to list its dylib load paths
 *   3. For each path containing a placeholder or pointing at Homebrew's cellar,
 *      rewrite it to our cellar using `install_name_tool -change`
 *   4. Fix the install name (LC_ID_DYLIB) of .dylib files too
 *   5. Also create ~/.quickbrew/opt/<name> → cellar/<name>/<ver> symlinks
 *      so any remaining hardcoded /…/opt/<pkg> paths resolve correctly
 */

const fs           = require('fs');
const path         = require('path');
const { execSync, spawnSync } = require('child_process');
const os           = require('os');

const QB_ROOT   = path.join(os.homedir(), '.quickbrew');
const QB_CELLAR = path.join(QB_ROOT, 'cellar');
const QB_OPT    = path.join(QB_ROOT, 'opt');   // symlink farm like /usr/local/opt

// Homebrew's own prefix (where it's actually installed on this machine, if present)
function brewPrefix() {
  try { return execSync('brew --prefix', { stdio: 'pipe' }).toString().trim(); }
  catch { return process.arch === 'arm64' ? '/opt/homebrew' : '/usr/local'; }
}

// The two placeholder strings baked into bottles
const PLACEHOLDERS = ['@@HOMEBREW_CELLAR@@', '@@HOMEBREW_PREFIX@@', '@@HOMEBREW_REPOSITORY@@'];

// Detect Mach-O magic bytes
function isMachO(filePath) {
  try {
    const buf = Buffer.alloc(4);
    const fd  = fs.openSync(filePath, 'r');
    fs.readSync(fd, buf, 0, 4, 0);
    fs.closeSync(fd);
    const magic = buf.readUInt32BE(0);
    // FAT, 32-bit, 64-bit, reversed-endian variants
    return [0xCAFEBABE, 0xFEEDFACE, 0xCEFAEDFE, 0xFEEDFACF, 0xCFFAEDFE].includes(magic);
  } catch { return false; }
}

// Recursively collect all Mach-O files under a directory
function findMachO(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;

  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { walk(full); continue; }
      if (e.isFile() && isMachO(full)) results.push(full);
    }
  };

  walk(dir);
  return results;
}

// Run otool -L on a file, return list of dylib paths it loads
function getDylibPaths(filePath) {
  const r = spawnSync('otool', ['-L', filePath], { stdio: 'pipe' });
  if (r.status !== 0) return [];
  return r.stdout.toString()
    .split('\n')
    .slice(1)                           // first line is the file itself
    .map(l => l.trim().split(' ')[0])   // "path (compat ...)" -> "path"
    .filter(Boolean);
}

// Run otool -D on a dylib to get its install name (LC_ID_DYLIB)
function getInstallName(filePath) {
  const r = spawnSync('otool', ['-D', filePath], { stdio: 'pipe' });
  if (r.status !== 0) return null;
  const lines = r.stdout.toString().trim().split('\n');
  return lines[1]?.trim() || null;
}

// Compute the rewritten path for a given dylib load path
function rewritePath(oldPath, pkgName, pkgVersion, allInstalled) {
  // Replace @@HOMEBREW_CELLAR@@/<dep>/<ver>/... -> QB_CELLAR/<dep>/<ver>/...
  // Replace @@HOMEBREW_PREFIX@@               -> QB_ROOT  (close enough for opt/)
  let p = oldPath;
  p = p.replace('@@HOMEBREW_CELLAR@@', QB_CELLAR);
  p = p.replace('@@HOMEBREW_PREFIX@@', QB_ROOT);
  p = p.replace('@@HOMEBREW_REPOSITORY@@', QB_ROOT);

  // Also handle paths already resolved to a real brew prefix
  // e.g. /usr/local/Cellar/<dep>/<ver> or /opt/homebrew/Cellar/<dep>/<ver>
  const prefix = brewPrefix();
  p = p.replace(`${prefix}/Cellar`, QB_CELLAR);
  p = p.replace(`${prefix}/opt`,    QB_OPT);
  p = p.replace(`${prefix}/lib`,    path.join(QB_ROOT, 'lib'));

  // /usr/local/Cellar fallback (common in Intel bottles regardless of actual prefix)
  p = p.replace('/usr/local/Cellar', QB_CELLAR);
  p = p.replace('/usr/local/opt',    QB_OPT);
  p = p.replace('/opt/homebrew/Cellar', QB_CELLAR);
  p = p.replace('/opt/homebrew/opt',    QB_OPT);

  return p;
}

// Patch a single Mach-O file
function patchBinary(filePath, pkgName, pkgVersion, allInstalled) {
  // Make writable
  try { fs.chmodSync(filePath, 0o755); } catch {}

  const deps    = getDylibPaths(filePath);
  const isDylib = filePath.endsWith('.dylib') || filePath.includes('.dylib.');
  let changed   = false;

  for (const oldDep of deps) {
    const needsRewrite = PLACEHOLDERS.some(p => oldDep.includes(p))
      || oldDep.includes('/usr/local/Cellar')
      || oldDep.includes('/opt/homebrew/Cellar')
      || oldDep.includes('/usr/local/opt')
      || oldDep.includes('/opt/homebrew/opt');

    if (!needsRewrite) continue;

    const newDep = rewritePath(oldDep, pkgName, pkgVersion, allInstalled);
    if (newDep === oldDep) continue;

    const r = spawnSync('install_name_tool', ['-change', oldDep, newDep, filePath], { stdio: 'pipe' });
    if (r.status === 0) changed = true;
  }

  // Fix install name of dylibs themselves
  if (isDylib) {
    const installName = getInstallName(filePath);
    if (installName) {
      const needsRewrite = PLACEHOLDERS.some(p => installName.includes(p))
        || installName.includes('/usr/local/Cellar')
        || installName.includes('/opt/homebrew/Cellar');
      if (needsRewrite) {
        const newName = rewritePath(installName, pkgName, pkgVersion, allInstalled);
        if (newName !== installName) {
          spawnSync('install_name_tool', ['-id', newName, filePath], { stdio: 'pipe' });
          changed = true;
        }
      }
    }
  }

  return changed;
}

// Create ~/.quickbrew/opt/<name> -> cellar/<name>/<version>  (like /usr/local/opt)
function createOptSymlink(pkgName, pkgVersion) {
  fs.mkdirSync(QB_OPT, { recursive: true });
  const link   = path.join(QB_OPT, pkgName);
  const target = path.join(QB_CELLAR, pkgName, pkgVersion);
  try { fs.unlinkSync(link); } catch {}
  try { fs.symlinkSync(target, link); } catch {}
}

// Also create a lib/ shim directory with symlinks for loose dylibs
// so -L paths like -L@@HOMEBREW_PREFIX@@/lib resolve
function linkLibs(pkgName, pkgVersion) {
  const libSrc = path.join(QB_CELLAR, pkgName, pkgVersion, 'lib');
  if (!fs.existsSync(libSrc)) return;
  const libDst = path.join(QB_ROOT, 'lib');
  fs.mkdirSync(libDst, { recursive: true });
  for (const f of fs.readdirSync(libSrc)) {
    const src = path.join(libSrc, f);
    const dst = path.join(libDst, f);
    try { fs.unlinkSync(dst); } catch {}
    try { fs.symlinkSync(src, dst); } catch {}
  }
}

/**
 * Main entry: patch all Mach-O files in an extracted package dir.
 * Returns { patched, skipped } counts.
 */
function patchPackage(pkgName, pkgVersion, pkgDir, allInstalled = []) {
  // 1. Create opt symlink first (other packages may already reference it)
  createOptSymlink(pkgName, pkgVersion);

  // 2. Symlink loose libs into QB_ROOT/lib
  linkLibs(pkgName, pkgVersion);

  // 3. Find and patch all Mach-O files
  const binaries = findMachO(pkgDir);
  let patched = 0, skipped = 0;

  for (const bin of binaries) {
    const changed = patchBinary(bin, pkgName, pkgVersion, allInstalled);
    changed ? patched++ : skipped++;
  }

  return { patched, skipped, total: binaries.length };
}

module.exports = { patchPackage, createOptSymlink, QB_OPT, QB_CELLAR };
