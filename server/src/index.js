import { mkdirSync } from 'node:fs';
import { createApp } from './app.js';

const env = process.env;
if (!env.DATABASE_URL) mkdirSync('data', { recursive: true });

const { server } = await createApp({
  databaseUrl: env.DATABASE_URL,
  dataDir: 'data/pg',
  redisUrl: env.REDIS_URL,
  jwtSecret: env.JWT_SECRET,
  adminEmail: env.ADMIN_EMAIL,
  adminPassword: env.ADMIN_PASSWORD,
  simulator: env.SIMULATOR_ENABLED !== 'false',
  tickMs: Number(env.TICK_MS) || 2500,
  llm: { baseUrl: env.LLM_BASE_URL, apiKey: env.LLM_API_KEY, model: env.LLM_MODEL },
});
const port = env.PORT || 8080;
server.listen(port, () => console.log(`Krikbuzz Live on http://localhost:${port}`));
