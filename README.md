# ⚡ quickbrew

> A blazing-fast, drop-in replacement for `brew` — with simultaneous downloads, smart disk caching, dependency resolution, and the full familiar CLI.

---

## Why?

Homebrew is great but it can be painfully slow:
- Downloads are **sequential** — one package at a time
- No persistent disk cache — re-downloads on reinstall
- Formula lookups are slow Ruby evaluations
- `brew update` fetches the entire Git history

**quickbrew** fixes all of that:

| Feature | brew | quickbrew |
|---|---|---|
| Parallel downloads | ✗ | ✓ up to 8× simultaneous |
| Disk cache (LRU, 5 GB) | ✗ | ✓ |
| Resume partial downloads | ✗ | ✓ |
| Formula index cache (6h TTL) | ✗ | ✓ |
| JSON formula DB | ✓ | ✓ Homebrew API |
| Dep resolution | ✓ | ✓ DAG + cycle detection |
| All familiar commands | ✓ | ✓ |

---

## Install

```bash
git clone https://github.com/you/quickbrew
cd quickbrew
bash install.sh
```

Then restart your shell (or `source ~/.zshrc`).

**Requirements:** macOS, Node.js ≥ 16

---

## Usage

quickbrew is a full drop-in — just replace `brew` with `quickbrew` (or alias it):

```bash
# Install packages — downloads happen simultaneously
quickbrew install wget curl jq ripgrep bat

# Search
quickbrew search ffmpeg

# Get info
quickbrew info node

# List installed
quickbrew list
quickbrew list --json

# Uninstall
quickbrew uninstall wget

# Update formula database
quickbrew update

# Upgrade everything (or specific packages)
quickbrew upgrade
quickbrew upgrade node python

# See what's outdated
quickbrew outdated

# Dependency tree
quickbrew deps ffmpeg

# What depends on openssl?
quickbrew uses openssl

# Top-level packages (nothing depends on them)
quickbrew leaves

# Pin a version — won't be upgraded
quickbrew pin node
quickbrew unpin node

# Taps
quickbrew tap homebrew/cask-fonts
quickbrew tap                      # list taps
quickbrew untap homebrew/cask-fonts

# Symlink management
quickbrew link node
quickbrew unlink node

# Cache management
quickbrew cache              # stats
quickbrew cache list         # show all cached packages
quickbrew cache clean        # remove entries older than 30 days
quickbrew cache clean --all  # purge everything

# Diagnostics
quickbrew doctor

# Config
quickbrew config
quickbrew config set parallel 12
quickbrew config get parallel

# PATH setup (add to .zshrc)
eval "$(quickbrew shellenv)"
```

---

## How it works

```
quickbrew install wget curl jq
        │
        ▼
  Formulary        ← Fetches formula metadata from formulae.brew.sh API
  (formula index)    Caches index for 6 hours
        │
        ▼
  Resolver         ← Builds DAG of all transitive dependencies
  (DAG)              Cycle detection, topological sort
        │
        ▼
  Downloader       ← Downloads all packages simultaneously (8× parallel)
  (8× parallel)      Resume support for interrupted downloads
                     LRU disk cache — skip download if already cached
        │
        ▼
  Installer        ← Extracts .tar.gz bottles into ~/.quickbrew/cellar/
                     Symlinks binaries into ~/.quickbrew/bin/
        │
        ▼
  DB               ← Records installed packages, versions, linked bins
```

---

## File layout

```
~/.quickbrew/
  bin/          ← symlinked binaries (add to PATH)
  cellar/       ← extracted packages (like /usr/local/Cellar)
  cache/        ← downloaded bottle tarballs (LRU, up to 5 GB)
  db/           ← packages.json, taps.json, formula-index.json
  taps/         ← tap metadata
  config.json   ← user config
```

---

## Alias brew → quickbrew

Add to your `~/.zshrc`:

```zsh
alias brew='quickbrew'
```

---

## License

MIT
