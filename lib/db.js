'use strict';

const fs   = require('fs');
const path = require('path');

class DB {
  constructor(dir) {
    this.pkgFile = path.join(dir, 'packages.json');
    this.tapFile = path.join(dir, 'taps.json');
    this._pkgs   = this._load(this.pkgFile, {});
    this._taps   = this._load(this.tapFile, []);
  }

  _load(file, def) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch { return def; }
  }

  _save(file, data) {
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
  }

  // Packages
  get(name)         { return this._pkgs[name] || null; }
  set(name, record) { this._pkgs[name] = record; this._save(this.pkgFile, this._pkgs); }
  delete(name)      { delete this._pkgs[name]; this._save(this.pkgFile, this._pkgs); }
  list()            { return Object.values(this._pkgs); }

  pin(name, pinned) {
    if (!this._pkgs[name]) throw new Error(`${name} is not installed`);
    this._pkgs[name].pinned = pinned;
    this._save(this.pkgFile, this._pkgs);
  }

  // Taps
  getTaps()      { return [...this._taps]; }
  addTap(tap)    { if (!this._taps.includes(tap)) { this._taps.push(tap); this._save(this.tapFile, this._taps); } }
  removeTap(tap) { this._taps = this._taps.filter(t => t !== tap); this._save(this.tapFile, this._taps); }
}

module.exports = { DB };
