// One file, no runtime dependencies: dist/index.js (the npm bin). The MCP SDK, zod and fflate are bundled in.
import { build } from 'esbuild';
await build({ entryPoints: ['src/index.ts'], bundle: true, platform: 'node', target: 'node18', format: 'esm', outfile: 'dist/index.js',
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }, legalComments: 'none' });
console.log('built dist/index.js');
