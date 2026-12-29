import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['agents/main.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'agents/dist',
  tsconfig: 'agents/tsconfig.json',
  splitting: false,
  // node:sqlite is a built-in; tsup's legacy protocol removal turns it into an npm import.
  removeNodeProtocol: false,
});
