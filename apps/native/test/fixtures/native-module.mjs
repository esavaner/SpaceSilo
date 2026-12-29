import { createRequire, Module } from 'node:module';
import { onTestFinished } from 'vitest';

const require = createRequire(import.meta.url);

// Exercise the same Expo SQLite interface in the sync tests and the Core benchmark.
export function expoDatabase(db) {
  return {
    execAsync: async (sql) => db.exec(sql),
    getAllAsync: async (sql, ...args) => db.prepare(sql).all(...args),
    runAsync: async (sql, ...args) => db.prepare(sql).run(...args),
    closeAsync: async () => db.close(),
  };
}

export function stubNativeModule(name, exports) {
  const path = require.resolve(name);
  const original = require.cache[path];
  require.cache[path] = Object.assign(new Module(path), { loaded: true, exports });
  onTestFinished(() => {
    if (original) require.cache[path] = original;
    else delete require.cache[path];
  });
}
