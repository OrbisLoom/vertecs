import path from 'node:path';
import { defineConfig } from 'vitest/config';

const srcDir = path.resolve(__dirname, 'src');

export default defineConfig({
    resolve: {
        alias: [
            { find: /^@orbisloom\/vertecs$/, replacement: path.join(srcDir, 'index.ts') },
            { find: /^@orbisloom\/vertecs\/(.*)$/, replacement: path.join(srcDir, '$1') },
        ],
    },
    esbuild: {
        jsx: 'automatic',
        jsxImportSource: '@orbisloom/vertecs',
    },
    test: {
        include: ['test/**/*.test.{ts,tsx}'],
        environment: 'node',
    },
});
