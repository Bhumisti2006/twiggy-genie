import { Router, type Response } from 'express';
import { requireAuth, type AuthenticatedRequest } from '../auth/middleware.js';
import {
  addToCart,
  cancelOrder,
  CommerceError,
  getMenu,
  listOrders,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  updateCart,
  viewCart,
} from '../services/commerce.js';
import { orderEvents, type OrderUpdateEvent } from '../services/simulator.js';

export const commerceRouter = Router();

function handleCommerceError(res: Response, err: unknown): void {
  if (err instanceof CommerceError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code, details: err.details });
    return;
  }
  res.status(500).json({ error: err instanceof Error ? err.message : 'Internal server error' });
}

function parseOptionalNumber(val: unknown): number | undefined {
  if (typeof val !== 'string' || !val.trim()) return undefined;
  const n = Number(val);
  return Number.isFinite(n) ? n : undefined;
}

commerceRouter.get('/restaurants', requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const q = req.query;
    const result = searchRestaurants(req.user!, {
      city: typeof q.city === 'string' ? q.city : undefined,
      cuisine: typeof q.cuisine === 'string' ? q.cuisine : undefined,
      query: typeof q.query === 'string' ? q.query : undefined,
      veg_only: q.veg_only === 'true',
      jain_only: q.jain_only === 'true',
      max_price: parseOptionalNumber(q.max_price),
      max_total: parseOptionalNumber(q.max_total),
      min_rating: parseOptionalNumber(q.min_rating),
      max_eta_minutes: parseOptionalNumber(q.max_eta_minutes),
      min_spice: parseOptionalNumber(q.min_spice),
      max_spice: parseOptionalNumber(q.max_spice),
      include_closed: q.include_closed === 'true',
      limit: parseOptionalNumber(q.limit),
    });
    res.json(result);
  } catch (err) {
    handleCommerceError(res, err);
  }
});

commerceRouter.get('/restaurants/:id/menu', requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const q = req.query;
    const restaurantId = String(req.params.id);
    const result = getMenu(req.user!, {
      restaurant_id: restaurantId,
      veg_only: q.veg_only === 'true',
      jain_only: q.jain_only === 'true',
      max_price: parseOptionalNumber(q.max_price),
      max_total: parseOptionalNumber(q.max_total),
      min_spice: parseOptionalNumber(q.min_spice),
      max_spice: parseOptionalNumber(q.max_spice),
      query: typeof q.query === 'string' ? q.query : undefined,
      safe_only: q.safe_only === 'true',
    });
    res.json(result);
  } catch (err) {
    handleCommerceError(res, err);
  }
});

commerceRouter.get('/cart', requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    res.json(viewCart(req.user!));
  } catch (err) {
    handleCommerceError(res, err);
  }
});

commerceRouter.post('/cart/items', requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const { dish_id, quantity, replace_restaurant } = req.body || {};
    const result = addToCart(req.user!, {
      dish_id: String(dish_id || ''),
      quantity: quantity !== undefined ? Number(quantity) : 1,
      replace_restaurant: Boolean(replace_restaurant),
    });
    res.status(201).json(result);
  } catch (err) {
    handleCommerceError(res, err);
  }
});

commerceRouter.patch('/cart/items', requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const { action, dish_id, quantity } = req.body || {};
    const result = updateCart(req.user!, {
      action,
      dish_id,
      quantity: quantity !== undefined ? Number(quantity) : undefined,
    });
    res.json(result);
  } catch (err) {
    handleCommerceError(res, err);
  }
});

commerceRouter.delete('/cart', requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    res.json(updateCart(req.user!, { action: 'clear' }));
  } catch (err) {
    handleCommerceError(res, err);
  }
});

commerceRouter.post('/orders/preview', requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const { delivery_address } = req.body || {};
    res.json(previewOrder(req.user!, { delivery_address }));
  } catch (err) {
    handleCommerceError(res, err);
  }
});

commerceRouter.post('/orders', requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const { confirmation_id, confirm_high_value } = req.body || {};
    const order = placeOrder(req.user!, {
      confirmation_id: String(confirmation_id || ''),
      confirm_high_value: Boolean(confirm_high_value),
    });
    res.status(201).json(order);
  } catch (err) {
    handleCommerceError(res, err);
  }
});

commerceRouter.get('/orders', requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    res.json({ orders: listOrders(req.user!) });
  } catch (err) {
    handleCommerceError(res, err);
  }
});

commerceRouter.get('/orders/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    res.json(trackOrder(req.user!, String(req.params.id)));
  } catch (err) {
    handleCommerceError(res, err);
  }
});

commerceRouter.post('/orders/:id/cancel', requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
    res.json(cancelOrder(req.user!, String(req.params.id), reason));
  } catch (err) {
    handleCommerceError(res, err);
  }
});

/**
 * G3: Live order status updates pushed via Server-Sent Events (SSE)
 */
commerceRouter.get('/events/orders', requireAuth, (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, user_id: userId })}\n\n`);

  const onEvent = (evt: OrderUpdateEvent) => {
    res.write(`event: order_update\ndata: ${JSON.stringify(evt)}\n\n`);
  };

  const heartbeat = setInterval(() => {
    res.write(`: keep-alive\n\n`);
  }, 20000);
  heartbeat.unref();

  orderEvents.on(`user:${userId}`, onEvent);

  req.on('close', () => {
    clearInterval(heartbeat);
    orderEvents.off(`user:${userId}`, onEvent);
  });
});
