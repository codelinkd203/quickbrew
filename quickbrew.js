#!/usr/bin/env node
'use strict';
// Suppress internal Node.js deprecation noise
process.removeAllListeners('warning');
process.on('warning', w => { if (w.name !== 'DeprecationWarning') console.warn(w); });

const path = require('path');
const fs = require('fs');
const os = require('os');

// ── Bootstrap ──────────────────────────────────────────────────────────────
const ROOT = path.join(os.homedir(), '.quickbrew');
const DIRS = {
  cache:    path.join(ROOT, 'cache'),
  cellar:   path.join(ROOT, 'cellar'),
  bin:      path.join(ROOT, 'bin'),
  db:       path.join(ROOT, 'db'),
  taps:     path.join(ROOT, 'taps'),
  locks:    path.join(ROOT, 'locks'),
};
for (const d of Object.values(DIRS)) fs.mkdirSync(d, { recursive: true });

const chalk   = require('chalk');
const ora     = require('ora');
const fetch   = require('node-fetch');
const args    = require('minimist')(process.argv.slice(2), { boolean: ['force','verbose','cask','quiet','json','all'] });
const cmd     = args._[0];
const targets = args._.slice(1);

const { Resolver }   = require('./lib/resolver');
const { Downloader } = require('./lib/downloader');
const { Installer }  = require('./lib/installer');
const { Cache }      = require('./lib/cache');
const { DB }         = require('./lib/db');
const { UI }         = require('./lib/ui');
const { Formulary }  = require('./lib/formulary');

const db   = new DB(DIRS.db);
const cache = new Cache(DIRS.cache);

const BANNER = `${chalk.bold.yellow('⚡ quickbrew')} ${chalk.dim('v1.0.0')} — Blazing-fast package manager`;

async function main() {
  if (!cmd || cmd === 'help' || args.h || args.help) return showHelp();

  switch (cmd) {
    case 'install':   return cmdInstall();
    case 'i':         return cmdInstall();
    case 'uninstall': return cmdUninstall();
    case 'remove':    return cmdUninstall();
    case 'rm':        return cmdUninstall();
    case 'update':    return cmdUpdate();
    case 'upgrade':   return cmdUpgrade();
    case 'list':      return cmdList();
    case 'ls':        return cmdList();
    case 'info':      return cmdInfo();
    case 'search':    return cmdSearch();
    case 'cache':     return cmdCache();
    case 'doctor':    return cmdDoctor();
    case 'deps':      return cmdDeps();
    case 'tap':       return cmdTap();
    case 'untap':     return cmdUntap();
    case 'pin':       return cmdPin();
    case 'unpin':     return cmdUnpin();
    case 'link':      return cmdLink();
    case 'unlink':    return cmdUnlink();
    case 'leaves':    return cmdLeaves();
    case 'outdated':  return cmdOutdated();
    case 'uses':      return cmdUses();
    case 'repatch':   return cmdRepatch();
    case 'config':    return cmdConfig();
    case 'shellenv':  return cmdShellenv();
    default:
      UI.error(`Unknown command: ${chalk.bold(cmd)}`);
      showHelp();
      process.exit(1);
  }
}

// ── Commands ───────────────────────────────────────────────────────────────

async function cmdInstall() {
  if (!targets.length) return UI.error('Usage: quickbrew install <formula> [formula2 ...]');
  console.log(BANNER);
  console.log();

  const formulary = new Formulary(db, DIRS.taps);
  const resolver  = new Resolver(formulary, db);
  const downloader = new Downloader(DIRS.cache, cache, { verbose: args.verbose });
  const installer  = new Installer(DIRS.cellar, DIRS.bin, db);

  // Resolve all packages + their deps in parallel
  const spinner = ora({ text: chalk.cyan(`Resolving ${targets.join(', ')}…`), color: 'yellow' }).start();
  let plan;
  try {
    plan = await resolver.resolvePlan(targets, { force: args.force });
    spinner.succeed(chalk.green(`Resolved ${plan.length} package(s)`));
  } catch (e) {
    spinner.fail(chalk.red(e.message));
    process.exit(1);
  }

  if (!plan.length) {
    console.log(chalk.dim('  Nothing to install.'));
    return;
  }

  // Show install plan
  UI.printPlan(plan);

  // Download all simultaneously
  console.log();
  const downloaded = await downloader.downloadAll(plan);

  // Install sequentially (respecting dep order)
  console.log();
  const succeeded = [];
  const failed    = [];
  const skipped   = [];

  for (const pkg of plan) {
    const file = downloaded.get(pkg.name);
    if (!pkg.bottle_url && !file) {
      await installer.install(pkg, null, { force: args.force });
      skipped.push(pkg.name);
      continue;
    }
    const ok = await installer.install(pkg, file || null, { force: args.force });
    (ok ? succeeded : failed).push(pkg.name);
  }

  console.log();
  if (succeeded.length) UI.success(`Installed: ${succeeded.map(n => chalk.bold(n)).join(', ')}`);
  if (failed.length)    UI.error(`Failed: ${failed.map(n => chalk.bold(n)).join(', ')}`);
  if (skipped.length)   console.log(chalk.yellow(`  ⚠  No bottle (source-only): ${skipped.map(n => chalk.bold(n)).join(', ')}`));
  if (succeeded.length) UI.hint(`Add packages to PATH: ${chalk.yellow('eval "$(quickbrew shellenv)"')}`);
}

async function cmdUninstall() {
  if (!targets.length) return UI.error('Usage: quickbrew uninstall <formula>');
  const installer = new Installer(DIRS.cellar, DIRS.bin, db);

  for (const name of targets) {
    const spinner = ora(`Uninstalling ${chalk.bold(name)}…`).start();
    try {
      await installer.uninstall(name);
      spinner.succeed(chalk.green(`Uninstalled ${chalk.bold(name)}`));
    } catch (e) {
      spinner.fail(chalk.red(e.message));
    }
  }
}

async function cmdUpdate() {
  console.log(BANNER);
  const spinner = ora(chalk.cyan('Fetching formula database…')).start();
  const formulary = new Formulary(db, DIRS.taps);
  try {
    const count = await formulary.update();
    spinner.succeed(chalk.green(`Updated formula database — ${chalk.bold(count)} formulae indexed`));
  } catch (e) {
    spinner.fail(chalk.red(`Update failed: ${e.message}`));
  }
}

async function cmdUpgrade() {
  console.log(BANNER);
  const installed = db.list();
  const outdated = [];

  const formulary = new Formulary(db, DIRS.taps);
  const spinner = ora('Checking for upgrades…').start();

  for (const pkg of installed) {
    if (pkg.pinned) continue;
    try {
      const latest = await formulary.getLatestVersion(pkg.name);
      if (latest && latest !== pkg.version) outdated.push({ ...pkg, latest });
    } catch {}
  }
  spinner.stop();

  if (!outdated.length) {
    console.log(chalk.green('✓ Everything is up to date.'));
    return;
  }

  console.log(chalk.bold(`\n${outdated.length} package(s) to upgrade:\n`));
  for (const p of outdated) {
    console.log(`  ${chalk.bold(p.name)}  ${chalk.dim(p.version)} → ${chalk.green(p.latest)}`);
  }
  console.log();

  // Re-use install for upgrading
  const pkgNames = targets.length ? targets : outdated.map(p => p.name);
  args.force = true;
  targets.splice(0, targets.length, ...pkgNames);
  await cmdInstall();
}

async function cmdList() {
  const installed = db.list();
  if (!installed.length) {
    console.log(chalk.dim('No packages installed.'));
    return;
  }
  if (args.json) {
    console.log(JSON.stringify(installed, null, 2));
    return;
  }
  console.log(chalk.bold(`\n${installed.length} installed package(s):\n`));
  for (const p of installed) {
    const pin = p.pinned ? chalk.yellow(' 📌') : '';
    console.log(`  ${chalk.bold(p.name).padEnd(28)} ${chalk.dim(p.version)}${pin}`);
  }
  console.log();
}

async function cmdInfo() {
  if (!targets.length) return UI.error('Usage: quickbrew info <formula>');
  const formulary = new Formulary(db, DIRS.taps);

  for (const name of targets) {
    const spinner = ora(`Fetching info for ${chalk.bold(name)}…`).start();
    try {
      const info = await formulary.info(name);
      spinner.stop();
      UI.printInfo(info, db.get(name));
    } catch (e) {
      spinner.fail(chalk.red(e.message));
    }
  }
}

async function cmdSearch() {
  const query = targets.join(' ');
  if (!query) return UI.error('Usage: quickbrew search <term>');
  const formulary = new Formulary(db, DIRS.taps);
  const spinner = ora(`Searching for "${query}"…`).start();
  try {
    const results = await formulary.search(query);
    spinner.stop();
    if (!results.length) {
      console.log(chalk.dim(`No results for "${query}"`));
      return;
    }
    console.log(chalk.bold(`\n${results.length} result(s) for "${query}":\n`));
    for (const r of results.slice(0, 40)) {
      const installed = db.get(r.name) ? chalk.green(' ✓') : '';
      console.log(`  ${chalk.bold(r.name).padEnd(28)} ${chalk.dim(r.version || '')}${installed}`);
      if (r.desc) console.log(`    ${chalk.dim(r.desc)}`);
    }
    if (results.length > 40) console.log(chalk.dim(`  … and ${results.length - 40} more`));
    console.log();
  } catch (e) {
    spinner.fail(chalk.red(e.message));
  }
}

async function cmdCache() {
  const sub = targets[0];
  if (sub === 'clean' || sub === 'purge') {
    const freed = cache.clean(args.all);
    console.log(chalk.green(`✓ Cache cleaned — freed ${UI.bytes(freed)}`));
  } else if (sub === 'list') {
    const entries = cache.list();
    console.log(chalk.bold(`\n${entries.length} cached package(s):\n`));
    for (const e of entries) {
      console.log(`  ${e.name.padEnd(28)} ${chalk.dim(UI.bytes(e.size))}  ${chalk.dim(e.age)}`);
    }
  } else {
    const stats = cache.stats();
    console.log(chalk.bold('\nQuickbrew Cache\n'));
    console.log(`  Location : ${chalk.cyan(DIRS.cache)}`);
    console.log(`  Entries  : ${chalk.bold(stats.count)}`);
    console.log(`  Size     : ${chalk.bold(UI.bytes(stats.size))}`);
    console.log(`  Hits     : ${chalk.green(stats.hits)}`);
    console.log(`  Misses   : ${chalk.dim(stats.misses)}\n`);
  }
}

async function cmdDoctor() {
  console.log(BANNER);
  console.log(chalk.bold('\n🩺  Running diagnostics…\n'));
  const checks = [
    ['Node.js >= 16', () => parseInt(process.version.slice(1)) >= 16],
    ['Cellar directory exists', () => fs.existsSync(DIRS.cellar)],
    ['Cache directory exists', () => fs.existsSync(DIRS.cache)],
    ['Bin directory exists', () => fs.existsSync(DIRS.bin)],
    ['DB writable', () => { try { db.list(); return true; } catch { return false; } }],
    ['Network reachable', async () => {
      try {
        const r = await fetch('https://formulae.brew.sh/api/formula.json', { method: 'HEAD', timeout: 4000 });
        return r.ok || r.status < 500;
      } catch { return false; }
    }],
    ['install_name_tool available', () => {
      try { require('child_process').execSync('which install_name_tool', { stdio: 'ignore' }); return true; }
      catch { return false; }
    }],
    ['Homebrew present (optional)', () => {
      try { require('child_process').execSync('which brew', { stdio: 'ignore' }); return true; } catch { return false; }
    }],
  ];

  let passed = 0;
  for (const [label, fn] of checks) {
    let ok;
    try { ok = await Promise.resolve(fn()); } catch { ok = false; }
    const icon = ok ? chalk.green('✓') : chalk.red('✗');
    console.log(`  ${icon}  ${label}`);
    if (ok) passed++;
  }
  console.log();
  if (passed === checks.length) {
    console.log(chalk.green('  Your quickbrew is ready to brew! ⚡'));
  } else {
    console.log(chalk.yellow(`  ${passed}/${checks.length} checks passed.`));
  }
  console.log();
}

async function cmdDeps() {
  if (!targets.length) return UI.error('Usage: quickbrew deps <formula>');
  const formulary = new Formulary(db, DIRS.taps);
  const resolver  = new Resolver(formulary, db);

  for (const name of targets) {
    const spinner = ora(`Fetching deps for ${name}…`).start();
    try {
      const deps = await resolver.deps(name, { tree: true });
      spinner.stop();
      console.log(chalk.bold(`\n${name} dependency tree:\n`));
      UI.printTree(deps, '  ');
      console.log();
    } catch (e) {
      spinner.fail(chalk.red(e.message));
    }
  }
}

async function cmdTap() {
  if (!targets.length) {
    // List taps
    const taps = db.getTaps();
    if (!taps.length) { console.log(chalk.dim('No taps added.')); return; }
    for (const t of taps) console.log(`  ${t}`);
    return;
  }
  const tap = targets[0];
  const spinner = ora(`Tapping ${chalk.bold(tap)}…`).start();
  try {
    db.addTap(tap);
    spinner.succeed(chalk.green(`Tapped ${chalk.bold(tap)}`));
  } catch (e) {
    spinner.fail(chalk.red(e.message));
  }
}

async function cmdUntap() {
  if (!targets.length) return UI.error('Usage: quickbrew untap <tap>');
  db.removeTap(targets[0]);
  console.log(chalk.green(`✓ Untapped ${targets[0]}`));
}

async function cmdPin() {
  if (!targets.length) return UI.error('Usage: quickbrew pin <formula>');
  for (const name of targets) {
    db.pin(name, true);
    console.log(chalk.green(`📌 Pinned ${chalk.bold(name)}`));
  }
}

async function cmdUnpin() {
  if (!targets.length) return UI.error('Usage: quickbrew unpin <formula>');
  for (const name of targets) {
    db.pin(name, false);
    console.log(chalk.green(`✓ Unpinned ${chalk.bold(name)}`));
  }
}

async function cmdLink() {
  if (!targets.length) return UI.error('Usage: quickbrew link <formula>');
  const installer = new Installer(DIRS.cellar, DIRS.bin, db);
  for (const name of targets) {
    try {
      installer.link(name);
      console.log(chalk.green(`✓ Linked ${chalk.bold(name)}`));
    } catch (e) {
      UI.error(e.message);
    }
  }
}

async function cmdUnlink() {
  if (!targets.length) return UI.error('Usage: quickbrew unlink <formula>');
  const installer = new Installer(DIRS.cellar, DIRS.bin, db);
  for (const name of targets) {
    installer.unlink(name);
    console.log(chalk.green(`✓ Unlinked ${chalk.bold(name)}`));
  }
}

async function cmdLeaves() {
  const installed = db.list();
  const formulary = new Formulary(db, DIRS.taps);
  const resolver  = new Resolver(formulary, db);
  const deps = new Set();

  for (const pkg of installed) {
    try {
      const d = await resolver.deps(pkg.name, { flat: true });
      d.forEach(n => deps.add(n));
    } catch {}
  }

  const leaves = installed.filter(p => !deps.has(p.name));
  console.log(chalk.bold(`\n${leaves.length} leaf package(s):\n`));
  for (const p of leaves) console.log(`  ${p.name}`);
  console.log();
}

async function cmdOutdated() {
  const installed = db.list();
  const formulary = new Formulary(db, DIRS.taps);
  const spinner = ora('Checking versions…').start();
  const outdated = [];

  await Promise.all(installed.map(async pkg => {
    if (pkg.pinned) return;
    try {
      const latest = await formulary.getLatestVersion(pkg.name);
      if (latest && latest !== pkg.version) outdated.push({ ...pkg, latest });
    } catch {}
  }));

  spinner.stop();

  if (!outdated.length) { console.log(chalk.green('✓ Everything up to date.')); return; }
  console.log(chalk.bold(`\n${outdated.length} outdated package(s):\n`));
  for (const p of outdated) {
    console.log(`  ${chalk.bold(p.name).padEnd(28)} ${chalk.dim(p.version)} → ${chalk.yellow(p.latest)}`);
  }
  console.log();
}

async function cmdUses() {
  if (!targets.length) return UI.error('Usage: quickbrew uses <formula>');
  const name = targets[0];
  const installed = db.list();
  const formulary = new Formulary(db, DIRS.taps);
  const resolver  = new Resolver(formulary, db);
  const uses = [];

  for (const pkg of installed) {
    try {
      const deps = await resolver.deps(pkg.name, { flat: true });
      if (deps.includes(name)) uses.push(pkg.name);
    } catch {}
  }

  if (!uses.length) {
    console.log(chalk.dim(`No installed packages depend on ${name}`));
    return;
  }
  console.log(chalk.bold(`\nPackages that use ${name}:\n`));
  for (const u of uses) console.log(`  ${u}`);
  console.log();
}

async function cmdRepatch() {
  const { patchPackage } = require('./lib/patcher');
  const toRepatch = targets.length ? targets : db.list().map(p => p.name);
  if (!toRepatch.length) { console.log(chalk.dim('Nothing installed.')); return; }

  console.log(chalk.bold(`\n  Repatching dylib paths for ${toRepatch.length} package(s)…\n`));
  let total = 0;
  for (const name of toRepatch) {
    const record = db.get(name);
    if (!record) { UI.warn(`${name} not installed, skipping`); continue; }
    const spinner = ora(`Repatching ${chalk.bold(name)}…`).start();
    try {
      const r = patchPackage(name, record.version, record.cellar, db.list().map(p => p.name));
      spinner.succeed(chalk.green(`${chalk.bold(name)} — patched ${r.patched}/${r.total} binaries`));
      total += r.patched;
    } catch (e) {
      spinner.fail(chalk.red(`${name}: ${e.message}`));
    }
  }
  console.log();
  UI.success(`Done — ${total} binaries repatched across ${toRepatch.length} package(s)`);
}

async function cmdConfig() {
  const sub = targets[0];
  const configPath = path.join(ROOT, 'config.json');
  let config = {};
  try { config = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch {}

  if (sub === 'set' && targets[1] && targets[2]) {
    config[targets[1]] = targets[2];
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
    console.log(chalk.green(`✓ Set ${targets[1]} = ${targets[2]}`));
  } else if (sub === 'get' && targets[1]) {
    console.log(config[targets[1]] ?? chalk.dim('(not set)'));
  } else {
    console.log(chalk.bold('\nQuickbrew Configuration:\n'));
    console.log(`  QUICKBREW_ROOT : ${chalk.cyan(ROOT)}`);
    console.log(`  Cellar         : ${chalk.cyan(DIRS.cellar)}`);
    console.log(`  Cache          : ${chalk.cyan(DIRS.cache)}`);
    console.log(`  Bin            : ${chalk.cyan(DIRS.bin)}`);
    for (const [k, v] of Object.entries(config)) {
      console.log(`  ${k.padEnd(14)} : ${chalk.cyan(v)}`);
    }
    console.log();
  }
}

async function cmdShellenv() {
  console.log(`export PATH="${DIRS.bin}:$PATH"`);
  console.log(`export QUICKBREW_ROOT="${ROOT}"`);
}

function showHelp() {
  console.log(`
${BANNER}

${chalk.bold('Usage:')}
  quickbrew <command> [options] [formula ...]

${chalk.bold('Install & Remove:')}
  ${chalk.yellow('install')} <formula...>    Install packages (simultaneous downloads + cache)
  ${chalk.yellow('uninstall')} <formula...>  Remove packages
  ${chalk.yellow('link')} <formula>          Symlink binaries to PATH
  ${chalk.yellow('unlink')} <formula>        Remove symlinks

${chalk.bold('Update & Upgrade:')}
  ${chalk.yellow('update')}                  Refresh formula database
  ${chalk.yellow('upgrade')} [formula...]    Upgrade all or specific packages
  ${chalk.yellow('outdated')}                Show outdated packages

${chalk.bold('Info & Search:')}
  ${chalk.yellow('info')} <formula>          Show package information
  ${chalk.yellow('search')} <term>           Search formulae
  ${chalk.yellow('list')} [--json]           List installed packages
  ${chalk.yellow('leaves')}                  Show packages with no dependents
  ${chalk.yellow('deps')} <formula>          Show dependency tree
  ${chalk.yellow('uses')} <formula>          Show what depends on a package

${chalk.bold('Pinning:')}
  ${chalk.yellow('pin')} <formula>           Lock a package at current version
  ${chalk.yellow('unpin')} <formula>         Allow upgrades again

${chalk.bold('Taps:')}
  ${chalk.yellow('tap')} [<user/repo>]       Add a tap (or list taps)
  ${chalk.yellow('untap')} <user/repo>       Remove a tap

${chalk.bold('Maintenance:')}
  ${chalk.yellow('cache')} [list|clean]      Show or clean the download cache
  ${chalk.yellow('doctor')}                  Run system diagnostics
  ${chalk.yellow('repatch')} [formula...]     Rewrite dylib paths (fix Library not loaded)
  ${chalk.yellow('config')} [set|get] ...    View or edit config
  ${chalk.yellow('shellenv')}                Print shell PATH setup

${chalk.bold('Options:')}
  --force     Force reinstall / overwrite
  --verbose   Verbose output
  --json      JSON output (list)
  --all       Apply to all (cache clean --all)

${chalk.dim('Powered by Homebrew formula API · Parallel downloads · Smart caching')}
`);
}

main().catch(e => {
  console.error(chalk.red('Fatal: ' + e.message));
  if (args.verbose) console.error(e.stack);
  process.exit(1);
});
