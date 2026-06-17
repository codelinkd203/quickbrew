'use strict';

const chalk = require('chalk');

const UI = {
  error(msg) {
    console.error(chalk.red('✗ ' + msg));
  },

  success(msg) {
    console.log(chalk.green('✓ ' + msg));
  },

  hint(msg) {
    console.log(chalk.dim('  hint: ' + msg));
  },

  warn(msg) {
    console.warn(chalk.yellow('⚠  ' + msg));
  },

  bytes(n) {
    if (n >= 1e9) return (n / 1e9).toFixed(2) + ' GB';
    if (n >= 1e6) return (n / 1e6).toFixed(1) + ' MB';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + ' KB';
    return (n || 0) + ' B';
  },

  printPlan(plan) {
    console.log(chalk.bold(`  Install plan (${plan.length} package${plan.length > 1 ? 's' : ''}):\n`));
    for (const pkg of plan) {
      const hasBottle = pkg.bottle_url ? chalk.green('⬇') : chalk.yellow('⚠  src');
      console.log(`  ${hasBottle}  ${chalk.bold(pkg.name).padEnd(28)} ${chalk.dim(pkg.version)}`);
    }
  },

  printInfo(info, installed) {
    console.log();
    console.log(`${chalk.bold.yellow('⚡')} ${chalk.bold(info.name)}  ${chalk.dim(info.version)}`);
    if (info.desc) console.log(`   ${info.desc}`);
    console.log();
    if (info.homepage) console.log(`   ${chalk.dim('Homepage :')} ${chalk.cyan(info.homepage)}`);
    if (info.license)  console.log(`   ${chalk.dim('License  :')} ${info.license}`);
    if (info.tap)      console.log(`   ${chalk.dim('Tap      :')} ${info.tap}`);
    if (info.deps && info.deps.length) {
      console.log(`   ${chalk.dim('Deps     :')} ${info.deps.join(', ')}`);
    }
    if (installed) {
      console.log();
      console.log(`   ${chalk.green('✓ Installed')}  ${chalk.dim(installed.installed_at?.slice(0, 10) || '')}`);
      console.log(`   ${chalk.dim('Cellar   :')} ${installed.cellar}`);
      if (installed.pinned) console.log(`   ${chalk.yellow('📌 Pinned')}`);
    } else {
      console.log();
      console.log(`   ${chalk.dim('Not installed')}`);
    }
    if (info.caveats) {
      console.log();
      console.log(chalk.yellow('   Caveats:'));
      console.log(chalk.dim('   ' + info.caveats.trim().split('\n').join('\n   ')));
    }
    console.log();
  },

  printTree(node, indent = '') {
    if (!node) return;
    const missing = node.missing ? chalk.red(' (missing)') : '';
    const ver     = node.version ? chalk.dim(` ${node.version}`) : '';
    console.log(`${indent}${chalk.bold(node.name)}${ver}${missing}`);
    if (node.children) {
      for (let i = 0; i < node.children.length; i++) {
        const last   = i === node.children.length - 1;
        const branch = last ? '└── ' : '├── ';
        const sub    = last ? '    ' : '│   ';
        process.stdout.write(`${indent}${branch}`);
        UI.printTree(node.children[i], indent + sub);
      }
    }
  },
};

module.exports = { UI };
