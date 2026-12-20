import path from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
    target: 'es2021',
    minify: false,
    lib: {
      entry: {
        index: path.resolve(__dirname, 'src/index.ts'),
        core: path.resolve(__dirname, 'src/core-entry.ts'),
        webgpu: path.resolve(__dirname, 'src/renderer/host/webgpuEntry.ts'),
        'jsx-runtime': path.resolve(__dirname, 'src/jsx-runtime.ts'),
        'jsx-dev-runtime': path.resolve(__dirname, 'src/jsx-dev-runtime.ts'),
        effects: path.resolve(__dirname, 'src/effects/index.ts'),
        camera: path.resolve(__dirname, 'src/camera/index.ts'),
        postprocess: path.resolve(__dirname, 'src/postprocess/index.ts'),
        replay: path.resolve(__dirname, 'src/replay/index.ts'),
        storage: path.resolve(__dirname, 'src/storage/index.ts'),
        neural: path.resolve(__dirname, 'src/neural/index.ts'),
        'neural-schema': path.resolve(__dirname, 'src/neural/schema.ts'),
        actor: path.resolve(__dirname, 'src/actor/index.ts'),
        'actor-authoring': path.resolve(__dirname, 'src/actor/authoring.ts'),
        'audio-stylized': path.resolve(__dirname, 'src/audio/stylized/index.ts'),
        devtools: path.resolve(__dirname, 'src/devtools/index.ts'),
      },
      formats: ['es'],
      fileName: (_format, entryName) => `${entryName}.js`,
    },
    rollupOptions: {
      external: [/^three($|\/)/],
      output: {
        chunkFileNames: 'chunks/[name]-[hash].js',
      },
    },
  },
});
