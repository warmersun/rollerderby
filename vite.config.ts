import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const typesafeApiKey =
    process.env.ROLLERDERBY_TYPESAFE_API_KEY ||
    process.env.TYPESAFE_API_KEY ||
    env.ROLLERDERBY_TYPESAFE_API_KEY ||
    env.TYPESAFE_API_KEY;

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

  return {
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
  };
});
