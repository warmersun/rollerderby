import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { createApp } from './app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

// Load .env.local first, then .env, with override: false so Render / shell env vars
// always win, while local Clerk keys in .env.local take precedence over .env.
dotenv.config({ path: path.join(projectRoot, '.env.local'), override: false });
dotenv.config({ path: path.join(projectRoot, '.env'), override: false });

const port = Number(process.env.PORT) || 3000;
const host = '0.0.0.0';
const distDir = path.join(projectRoot, 'dist');

const app = createApp({
  env: process.env,
  distDir,
});

const server = app.listen(port, host, () => {
  console.log(`Flat Track Roller Derby server listening on http://${host}:${port}`);
});

function shutdown(signal: string): void {
  console.log(`Received ${signal}, shutting down...`);
  server.close(() => {
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
