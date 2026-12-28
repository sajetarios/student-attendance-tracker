// Per-request Worker context isolated via AsyncLocalStorage.
// Gives Express route shims (PasswordEngine, LoginBudget) access to the
// current request's env, ctx, and trusted Cloudflare edge IP without globals.
import { AsyncLocalStorage } from 'node:async_hooks';

const contexts = new AsyncLocalStorage();

export function runWithContext(context, fn) {
  return contexts.run(context, fn);
}

export function getContext() {
  const ctx = contexts.getStore();
  if (!ctx) throw new Error('No active Attendigo Worker request context');
  return ctx;
}

export function getEnv() {
  return getContext().env;
}

export function getExecutionContext() {
  return getContext().ctx;
}
