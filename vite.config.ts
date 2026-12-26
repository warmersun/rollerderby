import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const useExpressApi =
    (process.env.VITE_USE_EXPRESS_API ?? env.VITE_USE_EXPRESS_API) === 'true';
  const expressPort = process.env.PORT || env.PORT || '3000';
  const expressTarget = `http://localhost:${expressPort}`;

  const typesafeApiKey =
    process.env.ROLLERDERBY_TYPESAFE_API_KEY ||
    process.env.TYPESAFE_API_KEY ||
    env.ROLLERDERBY_TYPESAFE_API_KEY ||
    env.TYPESAFE_API_KEY;

  const proxy = useExpressApi
    ? {
        '/api/config': {
          target: expressTarget,
          changeOrigin: true,
        },
        '/api/entitlement': {
          target: expressTarget,
          changeOrigin: true,
        },
        '/api/typesafe/systemone': {
          target: expressTarget,
          changeOrigin: true,
        },
      }
    : {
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
    base: '/',
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      sourcemap: false,
    },
    server: {
      proxy,
    },
    preview: {
      proxy,
    },
  };
});
