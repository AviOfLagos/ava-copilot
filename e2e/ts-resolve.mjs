// Lets Node load the extension's TypeScript the way Vite does: a relative import with no extension inside a .ts file
// (`export * from './chats'`) is tried as `./chats.ts`. Import this before any `.ts` module, and load those with a
// dynamic import(), because static imports are all resolved before this file's body runs.
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    const fromTs = context.parentURL?.endsWith('.ts');
    const bare = /^\.\.?\//.test(specifier) && !/\.[cm]?[jt]sx?$|\.json$/.test(specifier);
    if (fromTs && bare) {
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        // Not a .ts file: let Node say what is missing
      }
    }
    return nextResolve(specifier, context);
  },
});
