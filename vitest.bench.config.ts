import path from 'node:path';
import { defineConfig } from 'vitest/config';

const srcDir = path.resolve(__dirname, 'src');

export default defineConfig({
    resolve: {
        alias: [
            { find: /^@vertecs\/engine$/, replacement: path.join(srcDir, 'index.ts') },
            { find: /^@vertecs\/engine\/(.*)$/, replacement: path.join(srcDir, '$1') },
        ],
    },
    esbuild: {
        jsx: 'automatic',
        jsxImportSource: '@vertecs/engine',
    },
    test: {
        include: ['bench/**/*.bench.{ts,tsx}'],
        environment: 'node',
    },
});
