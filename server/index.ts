import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { CONFIG, PROJECT_ROOT } from './config.js';
import { getDb } from './db/database.js';
import { seedDatabase } from './db/seed.js';
import { authRouter } from './routes/auth.js';
import { commerceRouter } from './routes/commerce.js';
import { chatRouter } from './routes/chat.js';
import { groupsRouter } from './routes/groups.js';
import { handleMcpRequest } from './mcp/server.js';
import { getActiveProvider } from './agent/llm.js';

export function createApp() {
  const db = getDb();
  const seeded = seedDatabase(db, false);

  const app = express();
  app.use(cors({ origin: true, credentials: true }));
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'twiggy-genie',
      restaurants: seeded.restaurants,
      dishes: seeded.dishes,
      llm: getActiveProvider(),
      mcp_endpoint: '/mcp',
    });
  });

  // Commerce API + Auth + Eval token + Genie Chat + Group Orders
  app.use('/api', authRouter);
  app.use('/api', commerceRouter);
  app.use('/api', chatRouter);
  app.use('/api', groupsRouter);

  // Remote Streamable HTTP MCP Endpoint (M3)
  app.all('/mcp', (req, res) => {
    void handleMcpRequest(req, res);
  });

  // Serve built Genie React SPA if present
  const clientDist = path.join(PROJECT_ROOT, 'client', 'dist');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get(/^(?!\/api|\/mcp|\/health).*/, (_req, res) => {
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  return app;
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();

if (isDirectRun) {
  const app = createApp();
  app.listen(CONFIG.port, () => {
    const provider = getActiveProvider();
    console.log(`Twiggy Genie server running at http://localhost:${CONFIG.port}`);
    console.log(`  Commerce API:  http://localhost:${CONFIG.port}/api`);
    console.log(`  MCP Endpoint:  http://localhost:${CONFIG.port}/mcp (Streamable HTTP, Bearer Auth)`);
    console.log(`  Eval Token:    POST http://localhost:${CONFIG.port}/api/eval/token`);
    console.log(`  LLM Provider:  ${provider.provider} (${provider.model})`);
  });
}
