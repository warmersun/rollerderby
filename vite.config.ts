import { defineConfig } from 'vite';

const typesafeApiKey = process.env.ROLLERDERBY_TYPESAFE_API_KEY || process.env.TYPESAFE_API_KEY;

const typesafeProxy = {
  '/api/typesafe/systemone': {
    target: 'https://api.typesafe.ai',
    changeOrigin: true,
    rewrite: () => '/v1/systemone',
    headers: typesafeApiKey
      ? { Authorization: `Bearer ${typesafeApiKey}` }
      : {},
  },
};

export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    proxy: typesafeProxy,
  },
  preview: {
    proxy: typesafeProxy,
  },
});
