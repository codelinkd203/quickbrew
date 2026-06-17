'use strict';

class Resolver {
  constructor(formulary, db) {
    this.formulary = formulary;
    this.db = db;
  }

  // Returns ordered install plan (deps first), deduped
  async resolvePlan(names, { force = false } = {}) {
    const visited  = new Set();
    const inStack  = new Set();
    const plan     = [];

    const visit = async (name) => {
      if (inStack.has(name)) return; // cycle guard
      if (visited.has(name)) return;

      inStack.add(name);

      let formula;
      try {
        formula = await this.formulary.resolve(name);
      } catch (e) {
        inStack.delete(name);
        throw e;
      }

      // Recurse into deps first
      await Promise.all(formula.deps.map(dep => visit(dep)));

      inStack.delete(name);
      visited.add(name);

      // Skip if already installed and not forcing
      if (!force && this.db.get(name)) return;

      plan.push(formula);
    };

    await Promise.all(names.map(n => visit(n)));
    return plan;
  }

  // Returns flat list of all transitive deps
  async deps(name, { flat = false, tree = false } = {}) {
    const visited = new Set();

    const collect = async (n, depth = 0) => {
      if (visited.has(n)) return flat ? [] : null;
      visited.add(n);

      let formula;
      try { formula = await this.formulary.resolve(n); }
      catch { return flat ? [] : { name: n, children: [], missing: true }; }

      const childResults = await Promise.all(
        formula.deps.map(d => collect(d, depth + 1))
      );

      if (flat) {
        return [...formula.deps, ...childResults.flat()];
      }

      return {
        name: n,
        version: formula.version,
        children: childResults.filter(Boolean),
      };
    };

    const result = await collect(name);
    if (flat) {
      return [...new Set(result)];
    }
    return result;
  }
}

module.exports = { Resolver };
