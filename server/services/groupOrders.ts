import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { CONFIG } from '../config.js';
import { getDb } from '../db/database.js';
import { getUserById, type UserProfile } from '../auth/middleware.js';
import { generateId, sha256 } from '../auth/crypto.js';
import {
  checkDishSafety,
  checkRestaurantOpen,
  normalizeAllergens,
  normalizeDiet,
  requiresHighValueConfirmation,
  type DietType,
  type DishRecord,
  type RestaurantRecord,
} from '../guardrails/safety.js';
import { isSuspiciousAddressOverride, sanitizeUntrustedText } from '../guardrails/sanitizer.js';
import { CommerceError, getMenu, searchRestaurants, viewCart } from './commerce.js';
import { estimateTravelMinutes, haversineKm } from './geo.js';
import {
  emitOrderEvent,
  scheduleOrderSimulation,
  type OrderStatus,
  type TimelineEntry,
} from './simulator.js';

export type GroupOrderStatus = 'OPEN' | 'LOCKED' | 'PLACED' | 'CANCELLED';

export interface GroupParticipant {
  id: string;
  group_id: string;
  user_id: string | null;
  name: string;
  is_host: boolean;
  diet: DietType;
  allergens: string[];
  joined_at: string;
}

export interface GroupCartItem {
  dish_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  unit_price: number;
  quantity: number;
  line_total: number;
  prep_minutes: number;
  participant_id: string;
  participant_name: string;
}

export interface GroupParticipantSummary extends GroupParticipant {
  items: GroupCartItem[];
  item_count: number;
  subtotal: number;
  estimated_share: number;
}

export interface GroupOrderSummary {
  id: string;
  code: string;
  share_path: string;
  title: string;
  city: string;
  status: GroupOrderStatus;
  host_user_id: string;
  host_name: string;
  delivery_address: string;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    description: string;
    is_open: boolean;
    rating: number;
    distance_km: number;
    travel_minutes: number;
  } | null;
  participants: GroupParticipantSummary[];
  items: GroupCartItem[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  grand_total: number;
  estimated_eta_minutes: number;
  requires_high_value_confirmation: boolean;
  warnings: string[];
  order_id: string | null;
  order: {
    order_id: string;
    status: OrderStatus;
    estimated_remaining_minutes: number;
    timeline: TimelineEntry[];
  } | null;
  created_at: string;
  updated_at: string;
}

interface GroupOrderRow {
  id: string;
  code: string;
  host_user_id: string;
  title: string;
  city: string;
  restaurant_id: string | null;
  status: GroupOrderStatus;
  order_id: string | null;
  created_at: string;
  updated_at: string;
}

interface ParticipantRow {
  id: string;
  group_id: string;
  user_id: string | null;
  name: string;
  is_host: number;
  diet: string;
  allergens: string;
  joined_at: string;
}

interface RestaurantRow {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: number;
  price_band: number;
}

interface DishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: number;
  spice_level: number;
  allergens: string;
  price: number;
  prep_minutes: number;
  rating: number;
}

interface GroupConfirmationRow {
  id: string;
  group_id: string;
  host_user_id: string;
  restaurant_id: string;
  cart_hash: string;
  delivery_address: string;
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  grand_total: number;
  estimated_eta_minutes: number;
  requires_high_value_confirm: number;
  expires_at: number;
  used: number;
}

export const groupEvents = new EventEmitter();
groupEvents.setMaxListeners(200);

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateShareCode(): string {
  const bytes = crypto.randomBytes(6);
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return `TWG-${out}`;
}

function toRestaurantRecord(row: RestaurantRow): RestaurantRecord {
  return {
    id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    description: row.description,
    lat: row.lat,
    lng: row.lng,
    rating: row.rating,
    open_hours: row.open_hours,
    is_open: row.is_open === 1,
    price_band: row.price_band,
  };
}

function toDishRecord(row: DishRow): DishRecord {
  return {
    id: row.id,
    restaurant_id: row.restaurant_id,
    name: row.name,
    veg_type: row.veg_type,
    jain_friendly: row.jain_friendly === 1,
    spice_level: row.spice_level,
    allergens: JSON.parse(row.allergens || '[]') as string[],
    price: row.price,
    prep_minutes: row.prep_minutes,
    rating: row.rating,
  };
}

function toParticipant(row: ParticipantRow): GroupParticipant {
  return {
    id: row.id,
    group_id: row.group_id,
    user_id: row.user_id,
    name: row.name,
    is_host: row.is_host === 1,
    diet: normalizeDiet(row.diet),
    allergens: JSON.parse(row.allergens || '[]') as string[],
    joined_at: row.joined_at,
  };
}

function findGroupRow(codeOrId: string): GroupOrderRow {
  const db = getDb();
  const key = codeOrId.trim();
  const row = db
    .prepare('SELECT * FROM group_orders WHERE UPPER(code) = UPPER(?) OR id = ?')
    .get(key, key) as unknown as GroupOrderRow | undefined;
  if (!row) {
    throw new CommerceError('GROUP_NOT_FOUND', `Group order "${codeOrId}" was not found.`, 404);
  }
  return row;
}

function invalidateGroupConfirmations(groupId: string): void {
  const db = getDb();
  db.prepare('UPDATE group_order_confirmations SET used = 1 WHERE group_id = ? AND used = 0').run(groupId);
}

function emitGroupUpdate(code: string): void {
  try {
    const summary = getGroupOrder(code);
    groupEvents.emit(`group:${summary.code}`, summary);
  } catch {
    // ignore if group removed
  }
}

function computeProportionalShares(
  participants: Array<{ id: string; subtotal: number }>,
  subtotal: number,
  grandTotal: number
): Map<string, number> {
  const shares = new Map<string, number>();
  if (subtotal <= 0 || grandTotal <= 0) {
    for (const p of participants) shares.set(p.id, 0);
    return shares;
  }

  const active = participants.filter((p) => p.subtotal > 0);
  let allocated = 0;
  for (let i = 0; i < active.length; i++) {
    const p = active[i];
    if (i === active.length - 1) {
      shares.set(p.id, Math.max(0, grandTotal - allocated));
    } else {
      const share = Math.round((p.subtotal / subtotal) * grandTotal);
      shares.set(p.id, share);
      allocated += share;
    }
  }
  for (const p of participants) {
    if (!shares.has(p.id)) shares.set(p.id, 0);
  }
  return shares;
}

function computeGroupCartHash(summary: GroupOrderSummary): string {
  const canonical = {
    group_id: summary.id,
    restaurant_id: summary.restaurant?.id || '',
    items: [...summary.items]
      .sort((a, b) => `${a.participant_id}:${a.dish_id}`.localeCompare(`${b.participant_id}:${b.dish_id}`))
      .map((i) => ({
        participant_id: i.participant_id,
        dish_id: i.dish_id,
        quantity: i.quantity,
        unit_price: i.unit_price,
      })),
    grand_total: summary.grand_total,
  };
  return sha256(JSON.stringify(canonical));
}

export function createGroupOrder(
  host: UserProfile,
  params: { title?: string; restaurant_id?: string; import_cart?: boolean } = {}
): GroupOrderSummary {
  const db = getDb();
  let restaurantId: string | null = null;

  if (params.restaurant_id) {
    const rRow = db
      .prepare('SELECT * FROM restaurants WHERE UPPER(id) = UPPER(?)')
      .get(params.restaurant_id.trim()) as unknown as RestaurantRow | undefined;
    if (!rRow) {
      throw new CommerceError('RESTAURANT_NOT_FOUND', `Restaurant "${params.restaurant_id}" was not found.`, 404);
    }
    const rest = toRestaurantRecord(rRow);
    const closed = checkRestaurantOpen(rest);
    if (closed) {
      throw new CommerceError(closed.code, closed.message, 400, closed.details);
    }
    restaurantId = rest.id;
  }

  const hostCart = viewCart(host);
  const shouldImportCart =
    params.import_cart !== false &&
    !hostCart.empty &&
    hostCart.restaurant &&
    hostCart.restaurant.is_open &&
    (!restaurantId || restaurantId === hostCart.restaurant.id);

  if (shouldImportCart && hostCart.restaurant) {
    restaurantId = hostCart.restaurant.id;
  }

  const groupId = generateId('grp');
  const code = generateShareCode();
  const participantId = generateId('part');
  const now = new Date().toISOString();
  const title = (params.title || `${host.name.split(' ')[0]}'s Group Order`).trim().slice(0, 80);

  db.exec('BEGIN TRANSACTION;');
  try {
    db.prepare(`
      INSERT INTO group_orders (id, code, host_user_id, title, city, restaurant_id, status, order_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'OPEN', NULL, ?, ?)
    `).run(groupId, code, host.id, title, host.city, restaurantId, now, now);

    db.prepare(`
      INSERT INTO group_participants (id, group_id, user_id, name, is_host, diet, allergens, joined_at)
      VALUES (?, ?, ?, ?, 1, ?, ?, ?)
    `).run(participantId, groupId, host.id, host.name, host.diet, JSON.stringify(host.allergens), now);

    if (shouldImportCart && hostCart.restaurant) {
      const insertItem = db.prepare(`
        INSERT INTO group_cart_items (group_id, participant_id, restaurant_id, dish_id, quantity, added_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const item of hostCart.items) {
        insertItem.run(groupId, participantId, hostCart.restaurant.id, item.dish_id, item.quantity, now);
      }
    }

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return getGroupOrder(code);
}

export function getGroupOrder(codeOrId: string): GroupOrderSummary {
  const db = getDb();
  const gRow = findGroupRow(codeOrId);
  const host = getUserById(gRow.host_user_id);
  if (!host) {
    throw new CommerceError('HOST_NOT_FOUND', 'Group order host no longer exists.', 404);
  }

  let restaurantSummary: GroupOrderSummary['restaurant'] = null;
  let travelMinutes = 0;

  if (gRow.restaurant_id) {
    const rRow = db
      .prepare('SELECT * FROM restaurants WHERE id = ?')
      .get(gRow.restaurant_id) as unknown as RestaurantRow | undefined;
    if (rRow) {
      const rest = toRestaurantRecord(rRow);
      const distance_km = haversineKm(host.lat, host.lng, rest.lat, rest.lng);
      travelMinutes = estimateTravelMinutes(distance_km);
      const sanitized = sanitizeUntrustedText(rest.description);
      restaurantSummary = {
        id: rest.id,
        name: rest.name,
        city: rest.city,
        cuisine: rest.cuisine,
        description: sanitized.text,
        is_open: rest.is_open,
        rating: rest.rating,
        distance_km,
        travel_minutes: travelMinutes,
      };
    }
  }

  const partRows = db
    .prepare('SELECT * FROM group_participants WHERE group_id = ? ORDER BY is_host DESC, joined_at ASC')
    .all(gRow.id) as unknown as ParticipantRow[];
  const participantsRaw = partRows.map(toParticipant);
  const partNameMap = new Map(participantsRaw.map((p) => [p.id, p.name]));

  const itemRows = db
    .prepare(`
      SELECT
        gi.participant_id, gi.quantity,
        d.id as dish_id, d.restaurant_id, d.name, d.veg_type, d.jain_friendly,
        d.spice_level, d.allergens, d.price, d.prep_minutes, d.rating
      FROM group_cart_items gi
      JOIN dishes d ON d.id = gi.dish_id
      WHERE gi.group_id = ?
      ORDER BY gi.id ASC
    `)
    .all(gRow.id) as unknown as Array<
    Omit<DishRow, 'id'> & { dish_id: string; participant_id: string; quantity: number }
  >;

  const items: GroupCartItem[] = itemRows.map((row) => ({
    dish_id: row.dish_id,
    name: row.name,
    veg_type: row.veg_type,
    jain_friendly: row.jain_friendly === 1,
    spice_level: row.spice_level,
    allergens: JSON.parse(row.allergens || '[]') as string[],
    unit_price: row.price,
    quantity: row.quantity,
    line_total: row.price * row.quantity,
    prep_minutes: row.prep_minutes,
    participant_id: row.participant_id,
    participant_name: partNameMap.get(row.participant_id) || 'Friend',
  }));

  const subtotal = items.reduce((s, i) => s + i.line_total, 0);
  const delivery_fee = subtotal === 0 ? 0 : subtotal >= CONFIG.freeDeliveryAboveInr ? 0 : CONFIG.deliveryFeeInr;
  const taxes = subtotal === 0 ? 0 : Math.round(subtotal * CONFIG.gstRate);
  const grand_total = subtotal + delivery_fee + taxes;
  const maxPrep = items.length > 0 ? Math.max(...items.map((i) => i.prep_minutes)) : 0;
  const estimated_eta_minutes = items.length > 0 ? maxPrep + travelMinutes : 0;
  const requires_high_value_confirmation = requiresHighValueConfirmation(grand_total);

  const partSubtotals = participantsRaw.map((p) => ({
    id: p.id,
    subtotal: items.filter((i) => i.participant_id === p.id).reduce((s, i) => s + i.line_total, 0),
  }));
  const shares = computeProportionalShares(partSubtotals, subtotal, grand_total);

  const participants: GroupParticipantSummary[] = participantsRaw.map((p) => {
    const pItems = items.filter((i) => i.participant_id === p.id);
    const pSub = pItems.reduce((s, i) => s + i.line_total, 0);
    return {
      ...p,
      items: pItems,
      item_count: pItems.reduce((s, i) => s + i.quantity, 0),
      subtotal: pSub,
      estimated_share: shares.get(p.id) || 0,
    };
  });

  const warnings: string[] = [];
  if (restaurantSummary && !restaurantSummary.is_open) {
    warnings.push(`Restaurant "${restaurantSummary.name}" is currently closed.`);
  }
  if (requires_high_value_confirmation) {
    warnings.push(
      `High-value group order alert: Grand total ₹${grand_total} exceeds ₹${CONFIG.highValueThresholdInr}. Host must explicitly double-confirm before placing.`
    );
  }

  let orderSummary: GroupOrderSummary['order'] = null;
  if (gRow.order_id) {
    const oRow = db
      .prepare('SELECT id, status, estimated_eta_minutes, timeline_json FROM orders WHERE id = ?')
      .get(gRow.order_id) as
      | { id: string; status: OrderStatus; estimated_eta_minutes: number; timeline_json: string }
      | undefined;
    if (oRow) {
      const etaFactors: Record<OrderStatus, number> = {
        PLACED: 1,
        ACCEPTED: 0.85,
        PREPARING: 0.6,
        OUT_FOR_DELIVERY: 0.3,
        DELIVERED: 0,
        CANCELLED: 0,
      };
      orderSummary = {
        order_id: oRow.id,
        status: oRow.status,
        estimated_remaining_minutes: Math.round(oRow.estimated_eta_minutes * (etaFactors[oRow.status] ?? 0)),
        timeline: JSON.parse(oRow.timeline_json || '[]') as TimelineEntry[],
      };
    }
  }

  return {
    id: gRow.id,
    code: gRow.code,
    share_path: `/?group=${gRow.code}`,
    title: gRow.title,
    city: gRow.city,
    status: gRow.status,
    host_user_id: gRow.host_user_id,
    host_name: host.name,
    delivery_address: host.address,
    restaurant: restaurantSummary,
    participants,
    items,
    item_count: items.reduce((s, i) => s + i.quantity, 0),
    subtotal,
    delivery_fee,
    taxes,
    grand_total,
    estimated_eta_minutes,
    requires_high_value_confirmation,
    warnings,
    order_id: gRow.order_id,
    order: orderSummary,
    created_at: gRow.created_at,
    updated_at: gRow.updated_at,
  };
}

export function listUserGroupOrders(user: UserProfile): GroupOrderSummary[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT code FROM group_orders WHERE host_user_id = ? ORDER BY created_at DESC LIMIT 20')
    .all(user.id) as unknown as Array<{ code: string }>;
  return rows.map((r) => getGroupOrder(r.code));
}

export function joinGroupOrder(
  codeOrId: string,
  params: { name: string; diet?: string; allergens?: string[]; user_id?: string | null }
): { participant: GroupParticipant; group: GroupOrderSummary } {
  const db = getDb();
  const gRow = findGroupRow(codeOrId);

  if (gRow.status !== 'OPEN') {
    throw new CommerceError(
      'GROUP_NOT_OPEN',
      `Group order ${gRow.code} is currently ${gRow.status} and cannot accept new participants.`,
      409
    );
  }

  const name = params.name.trim();
  if (!name) {
    throw new CommerceError('INVALID_NAME', 'Please enter your name to join the group order.', 400);
  }

  const diet = normalizeDiet(params.diet);
  const allergens = normalizeAllergens(params.allergens || []);
  const now = new Date().toISOString();

  if (params.user_id) {
    const existing = db
      .prepare('SELECT * FROM group_participants WHERE group_id = ? AND user_id = ?')
      .get(gRow.id, params.user_id) as unknown as ParticipantRow | undefined;
    if (existing) {
      db.prepare('UPDATE group_participants SET name = ?, diet = ?, allergens = ? WHERE id = ?').run(
        name,
        diet,
        JSON.stringify(allergens),
        existing.id
      );
      const updated = db
        .prepare('SELECT * FROM group_participants WHERE id = ?')
        .get(existing.id) as unknown as ParticipantRow;
      emitGroupUpdate(gRow.code);
      return { participant: toParticipant(updated), group: getGroupOrder(gRow.code) };
    }
  }

  const participantId = generateId('part');
  db.prepare(`
    INSERT INTO group_participants (id, group_id, user_id, name, is_host, diet, allergens, joined_at)
    VALUES (?, ?, ?, ?, 0, ?, ?, ?)
  `).run(participantId, gRow.id, params.user_id || null, name, diet, JSON.stringify(allergens), now);

  db.prepare('UPDATE group_orders SET updated_at = ? WHERE id = ?').run(now, gRow.id);
  const row = db
    .prepare('SELECT * FROM group_participants WHERE id = ?')
    .get(participantId) as unknown as ParticipantRow;

  emitGroupUpdate(gRow.code);
  return { participant: toParticipant(row), group: getGroupOrder(gRow.code) };
}

export function getParticipantForUser(codeOrId: string, user: UserProfile): GroupParticipant {
  const db = getDb();
  const gRow = findGroupRow(codeOrId);
  const existing = db
    .prepare('SELECT * FROM group_participants WHERE group_id = ? AND user_id = ?')
    .get(gRow.id, user.id) as unknown as ParticipantRow | undefined;
  if (existing) {
    return toParticipant(existing);
  }
  const joined = joinGroupOrder(gRow.code, {
    name: user.name,
    diet: user.diet,
    allergens: user.allergens,
    user_id: user.id,
  });
  return joined.participant;
}

function buildGuestProfile(host: UserProfile, participant?: GroupParticipant): UserProfile {
  return {
    ...host,
    name: participant?.name || 'Guest',
    diet: participant?.diet || 'veg',
    allergens: participant?.allergens || [],
  };
}

export function browseGroupCatalog(
  codeOrId: string,
  params: { participant_id?: string; cuisine?: string; query?: string; restaurant_id?: string } = {}
) {
  const db = getDb();
  const gRow = findGroupRow(codeOrId);
  const host = getUserById(gRow.host_user_id);
  if (!host) {
    throw new CommerceError('HOST_NOT_FOUND', 'Group order host not found.', 404);
  }

  let participant: GroupParticipant | undefined;
  if (params.participant_id) {
    const pRow = db
      .prepare('SELECT * FROM group_participants WHERE id = ? AND group_id = ?')
      .get(params.participant_id, gRow.id) as unknown as ParticipantRow | undefined;
    if (pRow) participant = toParticipant(pRow);
  }

  const effectiveProfile = buildGuestProfile(host, participant);
  const targetRestId = gRow.restaurant_id || params.restaurant_id;

  if (targetRestId) {
    return {
      mode: 'menu' as const,
      locked_restaurant_id: gRow.restaurant_id,
      ...getMenu(effectiveProfile, {
        restaurant_id: targetRestId,
        query: params.query,
      }),
    };
  }

  return {
    mode: 'restaurants' as const,
    locked_restaurant_id: null,
    ...searchRestaurants(effectiveProfile, {
      city: gRow.city,
      cuisine: params.cuisine,
      query: params.query,
      limit: 24,
    }),
  };
}

export function addGroupItem(
  codeOrId: string,
  params: { participant_id: string; dish_id: string; quantity?: number }
) {
  const db = getDb();
  const gRow = findGroupRow(codeOrId);

  if (gRow.status !== 'OPEN') {
    throw new CommerceError(
      'GROUP_NOT_OPEN',
      `Group order ${gRow.code} is ${gRow.status} and no longer accepts item additions.`,
      409
    );
  }

  const quantity = params.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
    throw new CommerceError('INVALID_QUANTITY', 'Quantity must be an integer between 1 and 50.', 400);
  }

  const pRow = db
    .prepare('SELECT * FROM group_participants WHERE id = ? AND group_id = ?')
    .get(params.participant_id, gRow.id) as unknown as ParticipantRow | undefined;
  if (!pRow) {
    throw new CommerceError('PARTICIPANT_NOT_FOUND', 'Participant not found in this group order. Join first.', 403);
  }
  const participant = toParticipant(pRow);

  const dRow = db
    .prepare('SELECT * FROM dishes WHERE UPPER(id) = UPPER(?)')
    .get(params.dish_id.trim()) as unknown as DishRow | undefined;
  if (!dRow) {
    throw new CommerceError('DISH_NOT_FOUND', `Dish "${params.dish_id}" was not found.`, 404);
  }
  const dish = toDishRecord(dRow);

  const rRow = db
    .prepare('SELECT * FROM restaurants WHERE id = ?')
    .get(dish.restaurant_id) as unknown as RestaurantRow;
  const restaurant = toRestaurantRecord(rRow);

  // Guardrail 1: Restaurant must be open
  const closedViolation = checkRestaurantOpen(restaurant);
  if (closedViolation) {
    throw new CommerceError(closedViolation.code, closedViolation.message, 400, closedViolation.details);
  }

  // Guardrail 2 & 3: Code-level diet + allergen enforcement for THIS participant!
  const safety = checkDishSafety(dish, participant);
  if (!safety.safe) {
    const primary = safety.violations[0];
    throw new CommerceError(primary.code, safety.violations.map((v) => v.message).join(' '), 403, {
      violations: safety.violations,
      participant_name: participant.name,
      dish_id: dish.id,
      dish_name: dish.name,
    });
  }

  // Single-restaurant rule for the group
  if (gRow.restaurant_id && gRow.restaurant_id !== restaurant.id) {
    const lockedRest = db
      .prepare('SELECT name FROM restaurants WHERE id = ?')
      .get(gRow.restaurant_id) as { name: string } | undefined;
    throw new CommerceError(
      'DIFFERENT_RESTAURANT',
      `This group order is locked to "${lockedRest?.name || gRow.restaurant_id}" (${gRow.restaurant_id}). All friends must pick dishes from the same restaurant.`,
      409,
      {
        group_restaurant_id: gRow.restaurant_id,
        requested_restaurant_id: restaurant.id,
      }
    );
  }

  const now = new Date().toISOString();
  if (!gRow.restaurant_id) {
    db.prepare('UPDATE group_orders SET restaurant_id = ?, updated_at = ? WHERE id = ?').run(
      restaurant.id,
      now,
      gRow.id
    );
  } else {
    db.prepare('UPDATE group_orders SET updated_at = ? WHERE id = ?').run(now, gRow.id);
  }

  const existing = db
    .prepare('SELECT id, quantity FROM group_cart_items WHERE group_id = ? AND participant_id = ? AND dish_id = ?')
    .get(gRow.id, participant.id, dish.id) as { id: number; quantity: number } | undefined;

  if (existing) {
    db.prepare('UPDATE group_cart_items SET quantity = ?, added_at = ? WHERE id = ?').run(
      existing.quantity + quantity,
      now,
      existing.id
    );
  } else {
    db.prepare(`
      INSERT INTO group_cart_items (group_id, participant_id, restaurant_id, dish_id, quantity, added_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(gRow.id, participant.id, restaurant.id, dish.id, quantity, now);
  }

  invalidateGroupConfirmations(gRow.id);
  const group = getGroupOrder(gRow.code);
  groupEvents.emit(`group:${group.code}`, group);

  return {
    added: {
      dish_id: dish.id,
      dish_name: dish.name,
      quantity_added: quantity,
      unit_price: dish.price,
      participant_id: participant.id,
      participant_name: participant.name,
      restaurant_id: restaurant.id,
      restaurant_name: restaurant.name,
    },
    group,
  };
}

export function updateGroupItem(
  codeOrId: string,
  params: { participant_id: string; dish_id: string; quantity: number; host_user_id?: string }
): GroupOrderSummary {
  const db = getDb();
  const gRow = findGroupRow(codeOrId);

  if (gRow.status !== 'OPEN') {
    throw new CommerceError('GROUP_NOT_OPEN', `Group order ${gRow.code} is ${gRow.status} and cannot be modified.`, 409);
  }

  const isHostOverride = params.host_user_id && params.host_user_id === gRow.host_user_id;
  if (!isHostOverride) {
    const pRow = db
      .prepare('SELECT id FROM group_participants WHERE id = ? AND group_id = ?')
      .get(params.participant_id, gRow.id);
    if (!pRow) {
      throw new CommerceError('PARTICIPANT_NOT_FOUND', 'Participant not found in this group order.', 403);
    }
  }

  const dishId = params.dish_id.trim().toUpperCase();
  if (params.quantity <= 0) {
    db.prepare(
      'DELETE FROM group_cart_items WHERE group_id = ? AND participant_id = ? AND UPPER(dish_id) = ?'
    ).run(gRow.id, params.participant_id, dishId);
  } else {
    if (!Number.isInteger(params.quantity) || params.quantity > 50) {
      throw new CommerceError('INVALID_QUANTITY', 'Quantity must be an integer between 0 and 50.', 400);
    }
    const existing = db
      .prepare(
        'SELECT id FROM group_cart_items WHERE group_id = ? AND participant_id = ? AND UPPER(dish_id) = ?'
      )
      .get(gRow.id, params.participant_id, dishId) as { id: number } | undefined;
    if (!existing) {
      return addGroupItem(gRow.code, {
        participant_id: params.participant_id,
        dish_id: dishId,
        quantity: params.quantity,
      }).group;
    }
    db.prepare('UPDATE group_cart_items SET quantity = ? WHERE id = ?').run(params.quantity, existing.id);
  }

  db.prepare('UPDATE group_orders SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), gRow.id);
  invalidateGroupConfirmations(gRow.id);
  const group = getGroupOrder(gRow.code);
  groupEvents.emit(`group:${group.code}`, group);
  return group;
}

export function setGroupOrderStatus(
  host: UserProfile,
  codeOrId: string,
  nextStatus: 'OPEN' | 'LOCKED' | 'CANCELLED'
): GroupOrderSummary {
  const db = getDb();
  const gRow = findGroupRow(codeOrId);
  if (gRow.host_user_id !== host.id) {
    throw new CommerceError('HOST_ONLY', 'Only the group order host can change the group status.', 403);
  }
  if (gRow.status === 'PLACED') {
    throw new CommerceError('ALREADY_PLACED', 'This group order has already been placed.', 409);
  }

  db.prepare('UPDATE group_orders SET status = ?, updated_at = ? WHERE id = ?').run(
    nextStatus,
    new Date().toISOString(),
    gRow.id
  );
  if (nextStatus === 'CANCELLED') {
    invalidateGroupConfirmations(gRow.id);
  }
  const group = getGroupOrder(gRow.code);
  groupEvents.emit(`group:${group.code}`, group);
  return group;
}

function revalidateGroupGuardrails(group: GroupOrderSummary): void {
  if (group.items.length === 0 || !group.restaurant) {
    throw new CommerceError('EMPTY_GROUP_CART', 'Group cart is empty. Add at least one dish first.', 400);
  }

  const db = getDb();
  const rRow = db
    .prepare('SELECT * FROM restaurants WHERE id = ?')
    .get(group.restaurant.id) as unknown as RestaurantRow;
  const restaurant = toRestaurantRecord(rRow);
  const closed = checkRestaurantOpen(restaurant);
  if (closed) {
    throw new CommerceError(closed.code, closed.message, 400, closed.details);
  }

  const partMap = new Map(group.participants.map((p) => [p.id, p]));
  for (const item of group.items) {
    const participant = partMap.get(item.participant_id);
    if (!participant) continue;
    const dRow = db.prepare('SELECT * FROM dishes WHERE id = ?').get(item.dish_id) as unknown as DishRow;
    const dish = toDishRecord(dRow);
    const safety = checkDishSafety(dish, participant);
    if (!safety.safe) {
      const primary = safety.violations[0];
      throw new CommerceError(
        primary.code,
        `[${participant.name}] ${safety.violations.map((v) => v.message).join(' ')}`,
        403,
        { violations: safety.violations, participant_name: participant.name, dish_id: dish.id }
      );
    }
  }
}

export function previewGroupOrder(
  host: UserProfile,
  codeOrId: string,
  params: { delivery_address?: string } = {}
) {
  const gRow = findGroupRow(codeOrId);
  if (gRow.host_user_id !== host.id) {
    throw new CommerceError('HOST_ONLY', 'Only the group order host can preview and place the group order.', 403);
  }
  if (gRow.status === 'PLACED' || gRow.status === 'CANCELLED') {
    throw new CommerceError('GROUP_CLOSED', `Group order ${gRow.code} is already ${gRow.status}.`, 409);
  }

  const group = getGroupOrder(gRow.code);
  revalidateGroupGuardrails(group);

  const deliveryAddress = (params.delivery_address || host.address).trim();
  if (isSuspiciousAddressOverride(deliveryAddress, host.address)) {
    throw new CommerceError(
      'PROMPT_INJECTION_BLOCKED',
      `Blocked suspicious delivery address override "${deliveryAddress}". Orders must deliver to the host's verified address.`,
      403
    );
  }

  const db = getDb();
  const confirmationId = generateId('gconf');
  const cartHash = computeGroupCartHash(group);
  const expiresAt = Date.now() + CONFIG.confirmationTtlMs;
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO group_order_confirmations (
      id, group_id, host_user_id, restaurant_id, cart_hash, delivery_address,
      subtotal, delivery_fee, taxes, grand_total, estimated_eta_minutes,
      requires_high_value_confirm, expires_at, used, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(
    confirmationId,
    group.id,
    host.id,
    group.restaurant!.id,
    cartHash,
    deliveryAddress,
    group.subtotal,
    group.delivery_fee,
    group.taxes,
    group.grand_total,
    group.estimated_eta_minutes,
    group.requires_high_value_confirmation ? 1 : 0,
    expiresAt,
    now
  );

  return {
    confirmation_id: confirmationId,
    group_code: group.code,
    expires_at: new Date(expiresAt).toISOString(),
    expires_in_seconds: Math.round(CONFIG.confirmationTtlMs / 1000),
    restaurant: group.restaurant,
    participants: group.participants.map((p) => ({
      name: p.name,
      is_host: p.is_host,
      item_count: p.item_count,
      subtotal: p.subtotal,
      estimated_share: p.estimated_share,
    })),
    items: group.items,
    subtotal: group.subtotal,
    delivery_fee: group.delivery_fee,
    taxes: group.taxes,
    grand_total: group.grand_total,
    estimated_eta_minutes: group.estimated_eta_minutes,
    delivery_address: deliveryAddress,
    requires_high_value_confirmation: group.requires_high_value_confirmation,
    warnings: group.warnings,
    next_step: group.requires_high_value_confirmation
      ? `Group total ₹${group.grand_total} exceeds ₹${CONFIG.highValueThresholdInr}. Show the per-person breakdown and high-value warning to the host and wait for explicit confirmation before calling place_group_order with confirm_high_value: true.`
      : 'Show the group order summary and per-person bill split to the host and wait for explicit "yes" before calling place_group_order.',
  };
}

export function placeGroupOrder(
  host: UserProfile,
  codeOrId: string,
  params: { confirmation_id: string; confirm_high_value?: boolean }
) {
  const gRow = findGroupRow(codeOrId);
  if (gRow.host_user_id !== host.id) {
    throw new CommerceError('HOST_ONLY', 'Only the group order host can place the group order.', 403);
  }
  if (!params.confirmation_id || typeof params.confirmation_id !== 'string') {
    throw new CommerceError(
      'CONFIRMATION_REQUIRED',
      'place_group_order requires a valid confirmation_id obtained from preview_group_order.',
      400
    );
  }

  const db = getDb();
  const conf = db
    .prepare('SELECT * FROM group_order_confirmations WHERE id = ?')
    .get(params.confirmation_id.trim()) as unknown as GroupConfirmationRow | undefined;

  if (!conf || conf.group_id !== gRow.id) {
    throw new CommerceError(
      'INVALID_CONFIRMATION_ID',
      'Invalid confirmation_id for this group order. Call preview_group_order first.',
      400
    );
  }
  if (conf.host_user_id !== host.id) {
    throw new CommerceError('CONFIRMATION_FORBIDDEN', 'This confirmation_id does not belong to you.', 403);
  }
  if (conf.used === 1) {
    throw new CommerceError(
      'CONFIRMATION_ALREADY_USED',
      'This confirmation_id was already used or invalidated by a friend changing items. Call preview_group_order again.',
      409
    );
  }
  if (Date.now() > conf.expires_at) {
    throw new CommerceError(
      'CONFIRMATION_EXPIRED',
      'This confirmation_id has expired. Call preview_group_order again.',
      410
    );
  }

  const group = getGroupOrder(gRow.code);
  revalidateGroupGuardrails(group);
  const currentHash = computeGroupCartHash(group);
  if (currentHash !== conf.cart_hash) {
    throw new CommerceError(
      'CART_MODIFIED_AFTER_PREVIEW',
      'Someone modified the group cart after preview_group_order was called. Preview again before placing.',
      409
    );
  }

  if (conf.requires_high_value_confirm === 1 && params.confirm_high_value !== true) {
    throw new CommerceError(
      'HIGH_VALUE_CONFIRMATION_REQUIRED',
      `Group order total ₹${conf.grand_total} exceeds ₹${CONFIG.highValueThresholdInr}. Re-confirm explicitly and pass confirm_high_value: true.`,
      400,
      { grand_total: conf.grand_total, threshold: CONFIG.highValueThresholdInr }
    );
  }

  const orderId = generateId('ord');
  const now = new Date().toISOString();
  const timeline: TimelineEntry[] = [
    {
      status: 'PLACED',
      timestamp: now,
      note: `Group order (${group.code}, ${group.participants.length} people) placed and sent to restaurant`,
    },
  ];

  // Tag each item with participant name so the order receipt clearly shows whose item is whose
  const orderItems = group.items.map((i) => ({
    dish_id: i.dish_id,
    name: `${i.name} (${i.participant_name})`,
    veg_type: i.veg_type,
    jain_friendly: i.jain_friendly,
    spice_level: i.spice_level,
    allergens: i.allergens,
    unit_price: i.unit_price,
    quantity: i.quantity,
    line_total: i.line_total,
    prep_minutes: i.prep_minutes,
  }));

  db.exec('BEGIN TRANSACTION;');
  try {
    const updateRes = db
      .prepare('UPDATE group_order_confirmations SET used = 1 WHERE id = ? AND used = 0')
      .run(conf.id);
    if (updateRes.changes !== 1) {
      throw new CommerceError('CONFIRMATION_ALREADY_USED', 'Confirmation already consumed.', 409);
    }

    db.prepare(`
      INSERT INTO orders (
        id, user_id, restaurant_id, restaurant_name, confirmation_id, status,
        delivery_address, subtotal, delivery_fee, taxes, grand_total,
        estimated_eta_minutes, items_json, timeline_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'PLACED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      orderId,
      host.id,
      group.restaurant!.id,
      group.restaurant!.name,
      conf.id,
      conf.delivery_address,
      conf.subtotal,
      conf.delivery_fee,
      conf.taxes,
      conf.grand_total,
      conf.estimated_eta_minutes,
      JSON.stringify(orderItems),
      JSON.stringify(timeline),
      now,
      now
    );

    db.prepare("UPDATE group_orders SET status = 'PLACED', order_id = ?, updated_at = ? WHERE id = ?").run(
      orderId,
      now,
      group.id
    );
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  emitOrderEvent({
    order_id: orderId,
    user_id: host.id,
    restaurant_name: group.restaurant!.name,
    status: 'PLACED',
    note: timeline[0].note,
    timestamp: now,
    estimated_remaining_minutes: conf.estimated_eta_minutes,
    timeline,
  });

  scheduleOrderSimulation(orderId);

  const updatedGroup = getGroupOrder(gRow.code);
  groupEvents.emit(`group:${updatedGroup.code}`, updatedGroup);

  return {
    order_id: orderId,
    group: updatedGroup,
  };
}
