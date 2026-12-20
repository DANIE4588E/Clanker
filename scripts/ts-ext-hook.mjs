// Resolve the app's extensionless relative imports ("./notes") to their ".ts" file, so Node can run
// the TypeScript sources directly (it strips the types itself). Metro does this in the app; Node's
// ESM resolver needs the extension spelled out.
//
// Used by scripts that test the chat's pure render logic without a bundler:
//   node --test scripts/test-chat-render.mjs
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** A synchronous `resolve` hook for `module.registerHooks`. */
export function resolveTs(specifier, context, nextResolve) {
  if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier) && context.parentURL?.startsWith('file:')) {
    const url = new URL(`${specifier}.ts`, context.parentURL);
    if (existsSync(fileURLToPath(url))) return nextResolve(url.href, context);
  }
  return nextResolve(specifier, context);
}

/** The same hook for `module.register`, which wants an async one. */
export async function resolve(specifier, context, nextResolve) {
  return resolveTs(specifier, context, nextResolve);
}
