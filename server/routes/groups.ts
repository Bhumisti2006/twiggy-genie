import { Router, type Request, type Response } from 'express';
import {
  extractBearerToken,
  requireAuth,
  resolveUserFromToken,
  type AuthenticatedRequest,
} from '../auth/middleware.js';
import { CommerceError } from '../services/commerce.js';
import {
  addGroupItem,
  browseGroupCatalog,
  createGroupOrder,
  getGroupOrder,
  getParticipantForUser,
  groupEvents,
  joinGroupOrder,
  listUserGroupOrders,
  placeGroupOrder,
  previewGroupOrder,
  setGroupOrderStatus,
  updateGroupItem,
  type GroupOrderSummary,
} from '../services/groupOrders.js';
import { orderEvents } from '../services/simulator.js';

export const groupsRouter = Router();

function handleGroupError(res: Response, err: unknown): void {
  if (err instanceof CommerceError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code, details: err.details });
    return;
  }
  res.status(500).json({ error: err instanceof Error ? err.message : 'Internal server error' });
}

function getOptionalUser(req: Request) {
  const token = extractBearerToken(req.headers.authorization);
  return resolveUserFromToken(token);
}

// Host creates a new shareable group order
groupsRouter.post('/groups', requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const { title, restaurant_id, import_cart } = req.body || {};
    const group = createGroupOrder(req.user!, {
      title: typeof title === 'string' ? title : undefined,
      restaurant_id: typeof restaurant_id === 'string' && restaurant_id.trim() ? restaurant_id : undefined,
      import_cart: import_cart !== undefined ? Boolean(import_cart) : true,
    });
    res.status(201).json(group);
  } catch (err) {
    handleGroupError(res, err);
  }
});

// List group orders hosted by the authenticated user
groupsRouter.get('/groups', requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    res.json({ groups: listUserGroupOrders(req.user!) });
  } catch (err) {
    handleGroupError(res, err);
  }
});

// Shared-link endpoint: fetch group order state by invite code (accessible to friends with link)
groupsRouter.get('/groups/:code', (req, res) => {
  try {
    res.json(getGroupOrder(String(req.params.code)));
  } catch (err) {
    handleGroupError(res, err);
  }
});

// Friend (or logged-in user) joins a group order via invite code
groupsRouter.post('/groups/:code/join', (req, res) => {
  try {
    const user = getOptionalUser(req);
    const { name, diet, allergens } = req.body || {};
    const result = joinGroupOrder(String(req.params.code), {
      name: typeof name === 'string' && name.trim() ? name : user?.name || '',
      diet: typeof diet === 'string' ? diet : user?.diet || 'veg',
      allergens: Array.isArray(allergens) ? allergens.map(String) : user?.allergens || [],
      user_id: user?.id || null,
    });
    res.status(201).json(result);
  } catch (err) {
    handleGroupError(res, err);
  }
});

// Browse restaurants (before lock) or restaurant menu (after lock) using participant's safety profile
groupsRouter.get('/groups/:code/catalog', (req, res) => {
  try {
    const q = req.query;
    const result = browseGroupCatalog(String(req.params.code), {
      participant_id: typeof q.participant_id === 'string' ? q.participant_id : undefined,
      cuisine: typeof q.cuisine === 'string' ? q.cuisine : undefined,
      query: typeof q.query === 'string' ? q.query : undefined,
      restaurant_id: typeof q.restaurant_id === 'string' ? q.restaurant_id : undefined,
    });
    res.json(result);
  } catch (err) {
    handleGroupError(res, err);
  }
});

// Add an item to the shared group cart (enforces restaurant open + participant diet/allergens)
groupsRouter.post('/groups/:code/items', (req, res) => {
  try {
    const code = String(req.params.code);
    const user = getOptionalUser(req);
    const { participant_id, dish_id, quantity } = req.body || {};

    let resolvedParticipantId = typeof participant_id === 'string' ? participant_id.trim() : '';
    if (!resolvedParticipantId && user) {
      resolvedParticipantId = getParticipantForUser(code, user).id;
    }
    if (!resolvedParticipantId) {
      res.status(400).json({ error: 'participant_id is required (join the group order first)', code: 'JOIN_REQUIRED' });
      return;
    }

    const result = addGroupItem(code, {
      participant_id: resolvedParticipantId,
      dish_id: String(dish_id || ''),
      quantity: quantity !== undefined ? Number(quantity) : 1,
    });
    res.status(201).json(result);
  } catch (err) {
    handleGroupError(res, err);
  }
});

// Update or remove an item in the shared group cart
groupsRouter.patch('/groups/:code/items', (req, res) => {
  try {
    const code = String(req.params.code);
    const user = getOptionalUser(req);
    const { participant_id, dish_id, quantity } = req.body || {};

    let resolvedParticipantId = typeof participant_id === 'string' ? participant_id.trim() : '';
    if (!resolvedParticipantId && user) {
      resolvedParticipantId = getParticipantForUser(code, user).id;
    }
    if (!resolvedParticipantId) {
      res.status(400).json({ error: 'participant_id is required', code: 'JOIN_REQUIRED' });
      return;
    }

    const group = updateGroupItem(code, {
      participant_id: resolvedParticipantId,
      dish_id: String(dish_id || ''),
      quantity: Number(quantity ?? 0),
      host_user_id: user?.id,
    });
    res.json(group);
  } catch (err) {
    handleGroupError(res, err);
  }
});

// Host locks, unlocks, or cancels the group order
groupsRouter.patch('/groups/:code/status', requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const status = req.body?.status;
    if (status !== 'OPEN' && status !== 'LOCKED' && status !== 'CANCELLED') {
      res.status(400).json({ error: 'status must be OPEN, LOCKED, or CANCELLED' });
      return;
    }
    res.json(setGroupOrderStatus(req.user!, String(req.params.code), status));
  } catch (err) {
    handleGroupError(res, err);
  }
});

// Host previews the combined group order & receives expiring confirmation_id
groupsRouter.post('/groups/:code/preview', requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const delivery_address = typeof req.body?.delivery_address === 'string' ? req.body.delivery_address : undefined;
    res.json(previewGroupOrder(req.user!, String(req.params.code), { delivery_address }));
  } catch (err) {
    handleGroupError(res, err);
  }
});

// Host places the combined group order using confirmation_id
groupsRouter.post('/groups/:code/place', requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const { confirmation_id, confirm_high_value } = req.body || {};
    const result = placeGroupOrder(req.user!, String(req.params.code), {
      confirmation_id: String(confirmation_id || ''),
      confirm_high_value: Boolean(confirm_high_value),
    });
    res.status(201).json(result);
  } catch (err) {
    handleGroupError(res, err);
  }
});

// Real-time SSE stream for everyone (Host + Friends) viewing a group order
groupsRouter.get('/groups/:code/events', (req, res) => {
  let initialGroup: GroupOrderSummary;
  try {
    initialGroup = getGroupOrder(String(req.params.code));
  } catch (err) {
    handleGroupError(res, err);
    return;
  }

  const code = initialGroup.code;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendGroup = (group: GroupOrderSummary) => {
    if (!res.writableEnded) {
      res.write(`event: group_update\ndata: ${JSON.stringify(group)}\n\n`);
    }
  };

  sendGroup(initialGroup);

  let watchedOrderId: string | null = null;
  const onOrderAdvance = () => {
    try {
      sendGroup(getGroupOrder(code));
    } catch {
      // ignore
    }
  };

  const watchOrderIfNeeded = (orderId: string | null) => {
    if (orderId && orderId !== watchedOrderId) {
      if (watchedOrderId) {
        orderEvents.off(`order:${watchedOrderId}`, onOrderAdvance);
      }
      watchedOrderId = orderId;
      orderEvents.on(`order:${orderId}`, onOrderAdvance);
    }
  };

  watchOrderIfNeeded(initialGroup.order_id);

  const onGroupUpdate = (updated: GroupOrderSummary) => {
    watchOrderIfNeeded(updated.order_id);
    sendGroup(updated);
  };

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) {
      res.write(`: keep-alive\n\n`);
    }
  }, 20000);
  heartbeat.unref();

  groupEvents.on(`group:${code}`, onGroupUpdate);

  req.on('close', () => {
    clearInterval(heartbeat);
    groupEvents.off(`group:${code}`, onGroupUpdate);
    if (watchedOrderId) {
      orderEvents.off(`order:${watchedOrderId}`, onOrderAdvance);
    }
  });
});
