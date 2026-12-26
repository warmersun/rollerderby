import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const gatewayBaseUrl = (
    process.env.NEON_AI_GATEWAY_BASE_URL ||
    env.NEON_AI_GATEWAY_BASE_URL ||
    ''
  ).replace(/\/+$/, '');
  const gatewayToken =
    process.env.NEON_AI_GATEWAY_TOKEN ||
    env.NEON_AI_GATEWAY_TOKEN ||
    '';

  const neonGatewayProxy = {
    '/api/typesafe/systemone': {
      target: gatewayBaseUrl,
      changeOrigin: true,
      rewrite: () => '/typesafe/v1/systemone',
      headers: gatewayToken
        ? { Authorization: `Bearer ${gatewayToken}` }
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
      proxy: gatewayBaseUrl ? neonGatewayProxy : undefined,
    },
    preview: {
      proxy: gatewayBaseUrl ? neonGatewayProxy : undefined,
    },
  };
});
