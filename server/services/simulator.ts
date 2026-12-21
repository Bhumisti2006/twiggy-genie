import { EventEmitter } from 'node:events';
import { CONFIG } from '../config.js';
import { getDb } from '../db/database.js';

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export interface TimelineEntry {
  status: OrderStatus;
  timestamp: string;
  note: string;
}

export interface OrderUpdateEvent {
  order_id: string;
  user_id: string;
  restaurant_name: string;
  status: OrderStatus;
  note: string;
  timestamp: string;
  estimated_remaining_minutes: number;
  timeline: TimelineEntry[];
}

const LIFECYCLE_STEPS: Array<{ status: OrderStatus; note: string; etaFactor: number }> = [
  { status: 'ACCEPTED', note: 'Restaurant accepted your order', etaFactor: 0.85 },
  { status: 'PREPARING', note: 'Chef is freshly preparing your food', etaFactor: 0.6 },
  { status: 'OUT_FOR_DELIVERY', note: 'Delivery partner picked up your order and is on the way', etaFactor: 0.3 },
  { status: 'DELIVERED', note: 'Order delivered! Enjoy your meal', etaFactor: 0 },
];

export const orderEvents = new EventEmitter();
orderEvents.setMaxListeners(100);

const activeTimers = new Map<string, NodeJS.Timeout>();

export function stopOrderSimulation(orderId: string): void {
  const timer = activeTimers.get(orderId);
  if (timer) {
    clearTimeout(timer);
    activeTimers.delete(orderId);
  }
}

export function stopAllSimulations(): void {
  for (const timer of activeTimers.values()) {
    clearTimeout(timer);
  }
  activeTimers.clear();
}

export function scheduleOrderSimulation(
  orderId: string,
  stepMs = Number(process.env.ORDER_SIM_STEP_MS || CONFIG.orderSimStepMs)
): void {
  stopOrderSimulation(orderId);
  if (stepMs <= 0) return;

  const advance = (stepIndex: number) => {
    if (stepIndex >= LIFECYCLE_STEPS.length) {
      activeTimers.delete(orderId);
      return;
    }

    const timer = setTimeout(() => {
      try {
        const db = getDb();
        const row = db
          .prepare('SELECT id, user_id, restaurant_name, status, estimated_eta_minutes, timeline_json FROM orders WHERE id = ?')
          .get(orderId) as
          | {
              id: string;
              user_id: string;
              restaurant_name: string;
              status: OrderStatus;
              estimated_eta_minutes: number;
              timeline_json: string;
            }
          | undefined;

        if (!row || row.status === 'CANCELLED' || row.status === 'DELIVERED') {
          activeTimers.delete(orderId);
          return;
        }

        const step = LIFECYCLE_STEPS[stepIndex];
        const now = new Date().toISOString();
        const timeline = JSON.parse(row.timeline_json || '[]') as TimelineEntry[];
        timeline.push({ status: step.status, timestamp: now, note: step.note });

        db.prepare('UPDATE orders SET status = ?, timeline_json = ?, updated_at = ? WHERE id = ?').run(
          step.status,
          JSON.stringify(timeline),
          now,
          orderId
        );

        const event: OrderUpdateEvent = {
          order_id: row.id,
          user_id: row.user_id,
          restaurant_name: row.restaurant_name,
          status: step.status,
          note: step.note,
          timestamp: now,
          estimated_remaining_minutes: Math.round(row.estimated_eta_minutes * step.etaFactor),
          timeline,
        };
        orderEvents.emit(`order:${row.id}`, event);
        orderEvents.emit(`user:${row.user_id}`, event);

        advance(stepIndex + 1);
      } catch {
        activeTimers.delete(orderId);
      }
    }, stepMs);

    // Don't keep Node test processes alive solely for background timers
    timer.unref();
    activeTimers.set(orderId, timer);
  };

  advance(0);
}

export function emitOrderEvent(event: OrderUpdateEvent): void {
  orderEvents.emit(`order:${event.order_id}`, event);
  orderEvents.emit(`user:${event.user_id}`, event);
}
