import { createRequire, Module } from 'node:module';

const require = createRequire(import.meta.url);

export function stubNativeModule(name, exports) {
  const path = require.resolve(name);
  const original = require.cache[path];
  require.cache[path] = Object.assign(new Module(path), { loaded: true, exports });
  return () => {
    if (original) require.cache[path] = original;
    else delete require.cache[path];
  };
}
