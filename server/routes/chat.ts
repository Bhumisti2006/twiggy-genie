import { Router } from 'express';
import { getDb } from '../db/database.js';
import { requireAuth, type AuthenticatedRequest } from '../auth/middleware.js';
import { runGenieTurn } from '../agent/genie.js';
import { getActiveProvider } from '../agent/llm.js';

export const chatRouter = Router();

interface ChatRow {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  tool_calls_json: string | null;
  created_at: string;
}

chatRouter.get('/chat/status', (_req, res) => {
  res.json(getActiveProvider());
});

chatRouter.get('/chat/history', requireAuth, (req: AuthenticatedRequest, res) => {
  const sessionId = typeof req.query.session_id === 'string' ? req.query.session_id : 'default';
  const db = getDb();
  const rows = db
    .prepare(
      'SELECT id, role, content, tool_calls_json, created_at FROM chat_messages WHERE user_id = ? AND session_id = ? ORDER BY id ASC LIMIT 100'
    )
    .all(req.user!.id, sessionId) as unknown as ChatRow[];

  res.json({
    session_id: sessionId,
    messages: rows.map((r) => ({
      id: r.id,
      role: r.role,
      content: r.content,
      toolCalls: r.tool_calls_json ? JSON.parse(r.tool_calls_json) : [],
      created_at: r.created_at,
    })),
  });
});

chatRouter.delete('/chat/history', requireAuth, (req: AuthenticatedRequest, res) => {
  const sessionId = typeof req.query.session_id === 'string' ? req.query.session_id : 'default';
  const db = getDb();
  db.prepare('DELETE FROM chat_messages WHERE user_id = ? AND session_id = ?').run(req.user!.id, sessionId);
  res.json({ ok: true, session_id: sessionId });
});

/**
 * POST /api/chat
 * Supports SSE streaming (default when Accept: text/event-stream or stream !== false)
 * and plain JSON mode (when stream === false, convenient for automated eval scripts).
 */
chatRouter.post('/chat', requireAuth, async (req: AuthenticatedRequest, res) => {
  const user = req.user!;
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  const sessionId = typeof req.body?.session_id === 'string' ? req.body.session_id : 'default';
  const wantsStream = req.body?.stream !== false;

  if (!message) {
    res.status(400).json({ error: 'message is required' });
    return;
  }

  const db = getDb();
  const historyRows = db
    .prepare(`
      SELECT role, content FROM (
        SELECT id, role, content
        FROM chat_messages
        WHERE user_id = ? AND session_id = ?
        ORDER BY id DESC
        LIMIT 20
      )
      ORDER BY id ASC
    `)
    .all(user.id, sessionId) as unknown as Array<{ role: 'user' | 'assistant'; content: string }>;

  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO chat_messages (user_id, session_id, role, content, tool_calls_json, created_at) VALUES (?, ?, ?, ?, NULL, ?)'
  ).run(user.id, sessionId, 'user', message, now);

  if (!wantsStream) {
    try {
      const result = await runGenieTurn(user, historyRows, message);
      db.prepare(
        'INSERT INTO chat_messages (user_id, session_id, role, content, tool_calls_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(user.id, sessionId, 'assistant', result.reply, JSON.stringify(result.toolCalls), new Date().toISOString());
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Genie turn failed' });
    }
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEvent = (event: string, data: unknown) => {
    if (!res.writableEnded) {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    }
  };

  try {
    const result = await runGenieTurn(user, historyRows, message, {
      onStatus: (text) => sendEvent('status', { text }),
      onToolCall: (call) => sendEvent('tool_call', call),
      onToolResult: (trace) => sendEvent('tool_result', trace),
      onCartUpdate: (cart) => sendEvent('cart_update', cart),
      onTextDelta: (chunk) => sendEvent('delta', { text: chunk }),
    });

    db.prepare(
      'INSERT INTO chat_messages (user_id, session_id, role, content, tool_calls_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(user.id, sessionId, 'assistant', result.reply, JSON.stringify(result.toolCalls), new Date().toISOString());

    sendEvent('done', result);
    res.end();
  } catch (err) {
    sendEvent('error', { message: err instanceof Error ? err.message : 'Genie failed to respond' });
    res.end();
  }
});
