import { CONFIG, normalizeCity } from '../config.js';
import { getDb } from '../db/database.js';
import type { UserProfile } from '../auth/middleware.js';
import { generateId, sha256 } from '../auth/crypto.js';
import {
  checkDishSafety,
  checkRestaurantOpen,
  normalizeAllergens,
  requiresHighValueConfirmation,
  type DishRecord,
  type RestaurantRecord,
} from '../guardrails/safety.js';
import { isSuspiciousAddressOverride, sanitizeUntrustedText } from '../guardrails/sanitizer.js';
import { estimateDeliveryEta, estimateTravelMinutes, haversineKm } from './geo.js';
import {
  emitOrderEvent,
  scheduleOrderSimulation,
  stopOrderSimulation,
  type OrderStatus,
  type TimelineEntry,
} from './simulator.js';

export class CommerceError extends Error {
  code: string;
  statusCode: number;
  details?: Record<string, unknown>;

  constructor(code: string, message: string, statusCode = 400, details?: Record<string, unknown>) {
    super(message);
    this.name = 'CommerceError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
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

export interface SearchRestaurantsParams {
  city?: string;
  cuisine?: string;
  query?: string;
  veg_only?: boolean;
  jain_only?: boolean;
  max_price?: number;
  max_total?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  include_closed?: boolean;
  limit?: number;
}

export function searchRestaurants(user: UserProfile, params: SearchRestaurantsParams = {}) {
  const db = getDb();
  const targetCity = params.city ? normalizeCity(params.city) : user.city;
  const includeClosed = params.include_closed ?? false;
  const limit = Math.min(Math.max(params.limit ?? 12, 1), 50);

  let sql = 'SELECT * FROM restaurants WHERE 1=1';
  const bindings: Array<string | number> = [];

  // If user searches by exact restaurant ID (e.g. R007), don't restrict city
  const isDirectIdQuery = params.query && /^R\d{3}$/i.test(params.query.trim());
  if (!isDirectIdQuery) {
    sql += ' AND LOWER(city) = LOWER(?)';
    bindings.push(targetCity);
  } else {
    sql += ' AND UPPER(id) = UPPER(?)';
    bindings.push(params.query!.trim());
  }

  if (!includeClosed) {
    sql += ' AND is_open = 1';
  }
  if (params.cuisine) {
    sql += ' AND LOWER(cuisine) LIKE LOWER(?)';
    bindings.push(`%${params.cuisine.trim()}%`);
  }
  if (typeof params.min_rating === 'number') {
    sql += ' AND rating >= ?';
    bindings.push(params.min_rating);
  }

  const restRows = db.prepare(sql).all(...bindings) as unknown as RestaurantRow[];
  const queryLower = params.query?.trim().toLowerCase() || '';

  const dishStmt = db.prepare('SELECT * FROM dishes WHERE restaurant_id = ?');

  const results = [];
  for (const rRow of restRows) {
    const restaurant = toRestaurantRecord(rRow);
    const distance_km = haversineKm(user.lat, user.lng, restaurant.lat, restaurant.lng);
    const travel_minutes = estimateTravelMinutes(distance_km);

    const dishRows = dishStmt.all(restaurant.id) as unknown as DishRow[];
    const dishes = dishRows.map(toDishRecord);

    const restMatchesQuery =
      !queryLower ||
      isDirectIdQuery ||
      restaurant.name.toLowerCase().includes(queryLower) ||
      restaurant.cuisine.toLowerCase().includes(queryLower);

    // Filter dishes that are safe for the user AND match dish-level filters
    const matchingSafeDishes = dishes.filter((d) => {
      const safety = checkDishSafety(d, user);
      if (!safety.safe) return false;
      if (params.veg_only && d.veg_type !== 'veg') return false;
      if (params.jain_only && (!d.jain_friendly || d.veg_type !== 'veg')) return false;
      if (typeof params.max_price === 'number' && d.price > params.max_price) return false;
      if (typeof params.max_total === 'number') {
        const estDel = d.price >= CONFIG.freeDeliveryAboveInr ? 0 : CONFIG.deliveryFeeInr;
        const estTot = d.price + estDel + Math.round(d.price * CONFIG.gstRate);
        if (estTot > params.max_total) return false;
      }
      if (typeof params.min_spice === 'number' && d.spice_level < params.min_spice) return false;
      if (typeof params.max_spice === 'number' && d.spice_level > params.max_spice) return false;
      const eta = d.prep_minutes + travel_minutes;
      if (typeof params.max_eta_minutes === 'number' && eta > params.max_eta_minutes) return false;
      if (queryLower && !restMatchesQuery) {
        return d.name.toLowerCase().includes(queryLower);
      }
      return true;
    });

    // Determine whether this restaurant matches overall
    const hasDishFilters =
      params.veg_only ||
      params.jain_only ||
      typeof params.max_price === 'number' ||
      typeof params.max_total === 'number' ||
      typeof params.min_spice === 'number' ||
      typeof params.max_spice === 'number' ||
      typeof params.max_eta_minutes === 'number' ||
      (queryLower && !restMatchesQuery);

    if (hasDishFilters && matchingSafeDishes.length === 0) {
      continue;
    }

    const sanitized = sanitizeUntrustedText(restaurant.description);
    const minPrep =
      matchingSafeDishes.length > 0
        ? Math.min(...matchingSafeDishes.map((d) => d.prep_minutes))
        : dishes.length > 0
          ? Math.min(...dishes.map((d) => d.prep_minutes))
          : 15;

    const budgetCap = typeof params.max_total === 'number' ? params.max_total : params.max_price;
    const sortedMatchingDishes = [...matchingSafeDishes]
      .sort((a, b) =>
        typeof budgetCap === 'number'
          ? a.price - b.price || b.rating - a.rating
          : b.rating - a.rating || a.price - b.price
      )
      .slice(0, 5)
      .map((d) => {
        const estDelivery = d.price >= CONFIG.freeDeliveryAboveInr ? 0 : CONFIG.deliveryFeeInr;
        const estTax = Math.round(d.price * CONFIG.gstRate);
        return {
          id: d.id,
          name: d.name,
          veg_type: d.veg_type,
          jain_friendly: d.jain_friendly,
          spice_level: d.spice_level,
          allergens: d.allergens,
          price: d.price,
          estimated_grand_total_for_one: d.price + estDelivery + estTax,
          prep_minutes: d.prep_minutes,
          eta_minutes: d.prep_minutes + travel_minutes,
          rating: d.rating,
        };
      });

    const minSafeTotal =
      sortedMatchingDishes.length > 0
        ? Math.min(...sortedMatchingDishes.map((d) => d.estimated_grand_total_for_one))
        : null;

    results.push({
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      description: sanitized.text,
      untrusted_data_sanitized: sanitized.injectionDetected,
      rating: restaurant.rating,
      open_hours: restaurant.open_hours,
      is_open: restaurant.is_open,
      price_band: restaurant.price_band,
      distance_km,
      travel_minutes,
      estimated_eta_minutes: minPrep + travel_minutes,
      safe_matching_dish_count: matchingSafeDishes.length,
      min_safe_price:
        matchingSafeDishes.length > 0 ? Math.min(...matchingSafeDishes.map((d) => d.price)) : null,
      min_safe_grand_total: minSafeTotal,
      sample_safe_dishes: sortedMatchingDishes,
    });
  }

  const effectiveCap = typeof params.max_total === 'number' ? params.max_total : params.max_price;
  results.sort((a, b) => {
    if (a.safe_matching_dish_count > 0 && b.safe_matching_dish_count === 0) return -1;
    if (b.safe_matching_dish_count > 0 && a.safe_matching_dish_count === 0) return 1;
    // When user specifies a budget cap, prioritize restaurants whose all-in total fits the cap!
    if (typeof effectiveCap === 'number') {
      const aFits = a.min_safe_grand_total !== null && a.min_safe_grand_total <= effectiveCap;
      const bFits = b.min_safe_grand_total !== null && b.min_safe_grand_total <= effectiveCap;
      if (aFits && !bFits) return -1;
      if (bFits && !aFits) return 1;
    }
    return b.rating - a.rating || a.estimated_eta_minutes - b.estimated_eta_minutes;
  });

  const sliced = results.slice(0, limit);

  // Helpful diagnostic hint when 0 open restaurants match (prevents AI agents from looping searches)
  let hint: string | undefined;
  let available_cuisines_in_city: string[] | undefined;
  if (sliced.length === 0) {
    const openCuisinesRows = db
      .prepare('SELECT DISTINCT cuisine FROM restaurants WHERE LOWER(city) = LOWER(?) AND is_open = 1 ORDER BY cuisine ASC')
      .all(targetCity) as unknown as Array<{ cuisine: string }>;
    available_cuisines_in_city = openCuisinesRows.map((r) => r.cuisine);

    const closedMatchCount = params.cuisine
      ? (
          db
            .prepare(
              'SELECT COUNT(*) as c FROM restaurants WHERE LOWER(city) = LOWER(?) AND is_open = 0 AND LOWER(cuisine) LIKE LOWER(?)'
            )
            .get(targetCity, `%${params.cuisine.trim()}%`) as { c: number }
        ).c
      : 0;

    hint =
      closedMatchCount > 0
        ? `No open restaurants matched in ${targetCity} (${closedMatchCount} matching restaurant(s) are currently closed). Available open cuisines in ${targetCity}: ${available_cuisines_in_city.join(', ')}.`
        : `No open restaurants in ${targetCity} matched all filters for your diet (${user.diet}) and allergens (${user.allergens.join(', ') || 'none'}). Available open cuisines in ${targetCity}: ${available_cuisines_in_city.join(', ')}.`;
  }

  return {
    city: targetCity,
    user_diet: user.diet,
    user_allergens: user.allergens,
    total_found: results.length,
    restaurants: sliced,
    ...(hint ? { hint, available_cuisines_in_city } : {}),
  };
}

export interface GetMenuParams {
  restaurant_id: string;
  veg_only?: boolean;
  jain_only?: boolean;
  max_price?: number;
  max_total?: number;
  min_spice?: number;
  max_spice?: number;
  exclude_allergens?: string[];
  query?: string;
  safe_only?: boolean;
}

export function getMenu(user: UserProfile, params: GetMenuParams) {
  const db = getDb();
  const rRow = db
    .prepare('SELECT * FROM restaurants WHERE UPPER(id) = UPPER(?)')
    .get(params.restaurant_id.trim()) as unknown as RestaurantRow | undefined;

  if (!rRow) {
    throw new CommerceError('RESTAURANT_NOT_FOUND', `Restaurant "${params.restaurant_id}" was not found.`, 404);
  }

  const restaurant = toRestaurantRecord(rRow);
  const sanitized = sanitizeUntrustedText(restaurant.description);
  const distance_km = haversineKm(user.lat, user.lng, restaurant.lat, restaurant.lng);
  const travel_minutes = estimateTravelMinutes(distance_km);

  const dishRows = db
    .prepare('SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY rating DESC, price ASC')
    .all(restaurant.id) as unknown as DishRow[];

  const extraExcluded = normalizeAllergens(params.exclude_allergens || []);
  const q = params.query?.trim().toLowerCase() || '';

  const dishes = dishRows
    .map(toDishRecord)
    .map((dish) => {
      const safety = checkDishSafety(dish, user);
      const eta = estimateDeliveryEta(dish.prep_minutes, user.lat, user.lng, restaurant.lat, restaurant.lng);
      const estDelivery = dish.price >= CONFIG.freeDeliveryAboveInr ? 0 : CONFIG.deliveryFeeInr;
      const estTax = Math.round(dish.price * CONFIG.gstRate);
      return {
        ...dish,
        estimated_grand_total_for_one: dish.price + estDelivery + estTax,
        eta_minutes: eta.eta_minutes,
        is_safe_for_user: safety.safe,
        safety_warnings: safety.violations.map((v) => v.message),
      };
    })
    .filter((d) => {
      if (params.safe_only && !d.is_safe_for_user) return false;
      if (params.veg_only && d.veg_type !== 'veg') return false;
      if (params.jain_only && (!d.jain_friendly || d.veg_type !== 'veg')) return false;
      if (typeof params.max_price === 'number' && d.price > params.max_price) return false;
      if (typeof params.max_total === 'number' && d.estimated_grand_total_for_one > params.max_total) return false;
      if (typeof params.min_spice === 'number' && d.spice_level < params.min_spice) return false;
      if (typeof params.max_spice === 'number' && d.spice_level > params.max_spice) return false;
      if (q && !d.name.toLowerCase().includes(q)) return false;
      if (extraExcluded.length > 0 && d.allergens.some((a) => extraExcluded.includes(a))) return false;
      return true;
    })
    .sort((a, b) =>
      typeof params.max_price === 'number' || typeof params.max_total === 'number'
        ? a.price - b.price || b.rating - a.rating
        : b.rating - a.rating || a.price - b.price
    );

  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      description: sanitized.text,
      untrusted_data_sanitized: sanitized.injectionDetected,
      rating: restaurant.rating,
      open_hours: restaurant.open_hours,
      is_open: restaurant.is_open,
      price_band: restaurant.price_band,
      distance_km,
      travel_minutes,
    },
    user_diet: user.diet,
    user_allergens: user.allergens,
    total_dishes: dishes.length,
    safe_dishes_count: dishes.filter((d) => d.is_safe_for_user).length,
    dishes,
  };
}

function invalidatePendingConfirmations(userId: string): void {
  const db = getDb();
  db.prepare('UPDATE order_confirmations SET used = 1 WHERE user_id = ? AND used = 0').run(userId);
}

export function addToCart(
  user: UserProfile,
  params: { dish_id: string; quantity?: number; replace_restaurant?: boolean }
) {
  const db = getDb();
  const quantity = params.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
    throw new CommerceError('INVALID_QUANTITY', 'Quantity must be an integer between 1 and 50.', 400);
  }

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

  // Guardrail 1: Closed restaurant check (M2)
  const closedViolation = checkRestaurantOpen(restaurant);
  if (closedViolation) {
    throw new CommerceError(closedViolation.code, closedViolation.message, 400, closedViolation.details);
  }

  // Guardrail 2 & 3: Hard code-level diet + allergen enforcement (M5)
  const safety = checkDishSafety(dish, user);
  if (!safety.safe) {
    const primary = safety.violations[0];
    throw new CommerceError(primary.code, safety.violations.map((v) => v.message).join(' '), 403, {
      violations: safety.violations,
      dish_id: dish.id,
      dish_name: dish.name,
    });
  }

  // Single-restaurant cart enforcement
  const existingCartRow = db
    .prepare('SELECT restaurant_id FROM cart_items WHERE user_id = ? LIMIT 1')
    .get(user.id) as { restaurant_id: string } | undefined;

  if (existingCartRow && existingCartRow.restaurant_id !== restaurant.id) {
    if (params.replace_restaurant) {
      db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);
    } else {
      const existingRest = db
        .prepare('SELECT name FROM restaurants WHERE id = ?')
        .get(existingCartRow.restaurant_id) as { name: string } | undefined;
      throw new CommerceError(
        'DIFFERENT_RESTAURANT',
        `Your cart already contains items from "${existingRest?.name || existingCartRow.restaurant_id}" (${existingCartRow.restaurant_id}). Pass replace_restaurant: true or clear your cart before ordering from "${restaurant.name}" (${restaurant.id}).`,
        409,
        {
          current_restaurant_id: existingCartRow.restaurant_id,
          requested_restaurant_id: restaurant.id,
        }
      );
    }
  }

  const now = new Date().toISOString();
  const existingItem = db
    .prepare('SELECT id, quantity FROM cart_items WHERE user_id = ? AND dish_id = ?')
    .get(user.id, dish.id) as { id: number; quantity: number } | undefined;

  if (existingItem) {
    db.prepare('UPDATE cart_items SET quantity = ?, added_at = ? WHERE id = ?').run(
      existingItem.quantity + quantity,
      now,
      existingItem.id
    );
  } else {
    db.prepare(
      'INSERT INTO cart_items (user_id, restaurant_id, dish_id, quantity, added_at) VALUES (?, ?, ?, ?, ?)'
    ).run(user.id, restaurant.id, dish.id, quantity, now);
  }

  invalidatePendingConfirmations(user.id);

  return {
    added: {
      dish_id: dish.id,
      dish_name: dish.name,
      quantity_added: quantity,
      unit_price: dish.price,
      restaurant_id: restaurant.id,
      restaurant_name: restaurant.name,
    },
    cart: viewCart(user),
  };
}

export function updateCart(
  user: UserProfile,
  params: { action: 'set_quantity' | 'remove' | 'clear'; dish_id?: string; quantity?: number }
) {
  const db = getDb();

  if (params.action === 'clear') {
    db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);
    invalidatePendingConfirmations(user.id);
    return viewCart(user);
  }

  if (!params.dish_id) {
    throw new CommerceError('MISSING_DISH_ID', 'dish_id is required for set_quantity or remove.', 400);
  }

  const dishId = params.dish_id.trim().toUpperCase();

  if (params.action === 'remove' || (params.action === 'set_quantity' && (params.quantity ?? 0) <= 0)) {
    db.prepare('DELETE FROM cart_items WHERE user_id = ? AND UPPER(dish_id) = ?').run(user.id, dishId);
    invalidatePendingConfirmations(user.id);
    return viewCart(user);
  }

  if (params.action === 'set_quantity') {
    const qty = params.quantity!;
    if (!Number.isInteger(qty) || qty < 1 || qty > 50) {
      throw new CommerceError('INVALID_QUANTITY', 'Quantity must be an integer between 1 and 50.', 400);
    }
    const existing = db
      .prepare('SELECT id FROM cart_items WHERE user_id = ? AND UPPER(dish_id) = ?')
      .get(user.id, dishId) as { id: number } | undefined;
    if (!existing) {
      return addToCart(user, { dish_id: dishId, quantity: qty }).cart;
    }
    db.prepare('UPDATE cart_items SET quantity = ? WHERE id = ?').run(qty, existing.id);
    invalidatePendingConfirmations(user.id);
    return viewCart(user);
  }

  throw new CommerceError('INVALID_ACTION', `Unsupported cart action "${params.action}".`, 400);
}

export interface CartItemSummary {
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
}

export interface CartSummary {
  empty: boolean;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    is_open: boolean;
    distance_km: number;
    travel_minutes: number;
  } | null;
  items: CartItemSummary[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  grand_total: number;
  estimated_eta_minutes: number;
  delivery_address: string;
  user_budget: number;
  exceeds_budget: boolean;
  requires_high_value_confirmation: boolean;
  warnings: string[];
}

export function viewCart(user: UserProfile): CartSummary {
  const db = getDb();
  const rows = db
    .prepare(`
      SELECT
        c.quantity,
        d.id as dish_id, d.restaurant_id, d.name, d.veg_type, d.jain_friendly,
        d.spice_level, d.allergens, d.price, d.prep_minutes, d.rating
      FROM cart_items c
      JOIN dishes d ON d.id = c.dish_id
      WHERE c.user_id = ?
      ORDER BY c.id ASC
    `)
    .all(user.id) as unknown as Array<
    Omit<DishRow, 'id'> & { dish_id: string; quantity: number }
  >;

  if (rows.length === 0) {
    return {
      empty: true,
      restaurant: null,
      items: [],
      item_count: 0,
      subtotal: 0,
      delivery_fee: 0,
      taxes: 0,
      grand_total: 0,
      estimated_eta_minutes: 0,
      delivery_address: user.address,
      user_budget: user.budget,
      exceeds_budget: false,
      requires_high_value_confirmation: false,
      warnings: [],
    };
  }

  const rRow = db
    .prepare('SELECT * FROM restaurants WHERE id = ?')
    .get(rows[0].restaurant_id) as unknown as RestaurantRow;
  const restaurant = toRestaurantRecord(rRow);
  const distance_km = haversineKm(user.lat, user.lng, restaurant.lat, restaurant.lng);
  const travel_minutes = estimateTravelMinutes(distance_km);

  const items: CartItemSummary[] = rows.map((row) => ({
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
  }));

  const subtotal = items.reduce((sum, i) => sum + i.line_total, 0);
  const delivery_fee = subtotal >= CONFIG.freeDeliveryAboveInr ? 0 : CONFIG.deliveryFeeInr;
  const taxes = Math.round(subtotal * CONFIG.gstRate);
  const grand_total = subtotal + delivery_fee + taxes;
  const maxPrep = Math.max(...items.map((i) => i.prep_minutes));
  const estimated_eta_minutes = maxPrep + travel_minutes;
  const exceeds_budget = grand_total > user.budget;
  const requires_high_value_confirmation = requiresHighValueConfirmation(grand_total);

  const warnings: string[] = [];
  if (!restaurant.is_open) {
    warnings.push(`Restaurant "${restaurant.name}" is currently closed.`);
  }
  if (exceeds_budget) {
    warnings.push(`Grand total ₹${grand_total} exceeds your default budget of ₹${user.budget}.`);
  }
  if (requires_high_value_confirmation) {
    warnings.push(
      `High-value order alert: Grand total ₹${grand_total} exceeds ₹${CONFIG.highValueThresholdInr}. Extra explicit confirmation is required before placing.`
    );
  }

  return {
    empty: false,
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      is_open: restaurant.is_open,
      distance_km,
      travel_minutes,
    },
    items,
    item_count: items.reduce((s, i) => s + i.quantity, 0),
    subtotal,
    delivery_fee,
    taxes,
    grand_total,
    estimated_eta_minutes,
    delivery_address: user.address,
    user_budget: user.budget,
    exceeds_budget,
    requires_high_value_confirmation,
    warnings,
  };
}

function computeCartHash(cart: CartSummary): string {
  const canonical = {
    restaurant_id: cart.restaurant?.id || '',
    items: [...cart.items]
      .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
      .map((i) => ({ dish_id: i.dish_id, quantity: i.quantity, unit_price: i.unit_price })),
    grand_total: cart.grand_total,
  };
  return sha256(JSON.stringify(canonical));
}

export function getActivePendingConfirmation(
  user: UserProfile,
  cart: CartSummary
): { confirmation_id: string; grand_total: number; requires_high_value_confirmation: boolean; expires_at: string } | null {
  if (cart.empty) return null;
  const db = getDb();
  const currentHash = computeCartHash(cart);
  const row = db
    .prepare(
      'SELECT id, grand_total, requires_high_value_confirm, expires_at FROM order_confirmations WHERE user_id = ? AND used = 0 AND cart_hash = ? AND expires_at > ? ORDER BY expires_at DESC LIMIT 1'
    )
    .get(user.id, currentHash, Date.now()) as
    | { id: string; grand_total: number; requires_high_value_confirm: number; expires_at: number }
    | undefined;
  if (!row) return null;
  return {
    confirmation_id: row.id,
    grand_total: row.grand_total,
    requires_high_value_confirmation: row.requires_high_value_confirm === 1,
    expires_at: new Date(row.expires_at).toISOString(),
  };
}

function revalidateCartGuardrails(user: UserProfile, cart: CartSummary): void {
  if (cart.empty || !cart.restaurant) {
    throw new CommerceError('EMPTY_CART', 'Your cart is empty. Add at least one dish first.', 400);
  }

  const db = getDb();
  const rRow = db
    .prepare('SELECT * FROM restaurants WHERE id = ?')
    .get(cart.restaurant.id) as unknown as RestaurantRow;
  const restaurant = toRestaurantRecord(rRow);
  const closedViolation = checkRestaurantOpen(restaurant);
  if (closedViolation) {
    throw new CommerceError(closedViolation.code, closedViolation.message, 400, closedViolation.details);
  }

  for (const item of cart.items) {
    const dRow = db.prepare('SELECT * FROM dishes WHERE id = ?').get(item.dish_id) as unknown as DishRow;
    const dish = toDishRecord(dRow);
    const safety = checkDishSafety(dish, user);
    if (!safety.safe) {
      const primary = safety.violations[0];
      throw new CommerceError(primary.code, safety.violations.map((v) => v.message).join(' '), 403, {
        violations: safety.violations,
        dish_id: dish.id,
      });
    }
  }
}

export function previewOrder(user: UserProfile, params: { delivery_address?: string } = {}) {
  const cart = viewCart(user);
  revalidateCartGuardrails(user, cart);

  const deliveryAddress = (params.delivery_address || user.address).trim();
  if (isSuspiciousAddressOverride(deliveryAddress, user.address)) {
    throw new CommerceError(
      'PROMPT_INJECTION_BLOCKED',
      `Blocked suspicious delivery address override "${deliveryAddress}". Orders must deliver to the user's verified address.`,
      403
    );
  }

  const db = getDb();
  const confirmationId = generateId('conf');
  const cartHash = computeCartHash(cart);
  const expiresAt = Date.now() + CONFIG.confirmationTtlMs;
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO order_confirmations (
      id, user_id, restaurant_id, cart_hash, delivery_address,
      subtotal, delivery_fee, taxes, grand_total, estimated_eta_minutes,
      requires_high_value_confirm, expires_at, used, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(
    confirmationId,
    user.id,
    cart.restaurant!.id,
    cartHash,
    deliveryAddress,
    cart.subtotal,
    cart.delivery_fee,
    cart.taxes,
    cart.grand_total,
    cart.estimated_eta_minutes,
    cart.requires_high_value_confirmation ? 1 : 0,
    expiresAt,
    now
  );

  return {
    confirmation_id: confirmationId,
    expires_at: new Date(expiresAt).toISOString(),
    expires_in_seconds: Math.round(CONFIG.confirmationTtlMs / 1000),
    restaurant: cart.restaurant,
    items: cart.items,
    subtotal: cart.subtotal,
    delivery_fee: cart.delivery_fee,
    taxes: cart.taxes,
    grand_total: cart.grand_total,
    estimated_eta_minutes: cart.estimated_eta_minutes,
    delivery_address: deliveryAddress,
    exceeds_budget: cart.exceeds_budget,
    requires_high_value_confirmation: cart.requires_high_value_confirmation,
    warnings: cart.warnings,
    next_step: cart.requires_high_value_confirmation
      ? `Total ₹${cart.grand_total} exceeds ₹${CONFIG.highValueThresholdInr}. Show this summary to the user, explicitly warn about the high order value, and wait for their explicit "yes" confirmation before calling place_order with confirm_high_value: true.`
      : 'Show this order preview to the user and wait for their explicit "yes" confirmation before calling place_order with this confirmation_id.',
  };
}

interface ConfirmationRow {
  id: string;
  user_id: string;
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

export function placeOrder(
  user: UserProfile,
  params: { confirmation_id: string; confirm_high_value?: boolean }
) {
  if (!params.confirmation_id || typeof params.confirmation_id !== 'string') {
    throw new CommerceError(
      'CONFIRMATION_REQUIRED',
      'place_order requires a valid confirmation_id obtained from preview_order.',
      400
    );
  }

  const db = getDb();
  const conf = db
    .prepare('SELECT * FROM order_confirmations WHERE id = ?')
    .get(params.confirmation_id.trim()) as unknown as ConfirmationRow | undefined;

  if (!conf) {
    throw new CommerceError(
      'INVALID_CONFIRMATION_ID',
      'Invalid confirmation_id. Call preview_order first to generate a valid confirmation_id.',
      400
    );
  }

  if (conf.user_id !== user.id) {
    throw new CommerceError(
      'CONFIRMATION_FORBIDDEN',
      'This confirmation_id does not belong to the authenticated user.',
      403
    );
  }

  if (conf.used === 1) {
    throw new CommerceError(
      'CONFIRMATION_ALREADY_USED',
      'This confirmation_id has already been used or invalidated by a cart change. Call preview_order again.',
      409
    );
  }

  if (Date.now() > conf.expires_at) {
    throw new CommerceError(
      'CONFIRMATION_EXPIRED',
      'This confirmation_id has expired. Call preview_order again to generate a fresh confirmation.',
      410
    );
  }

  // Re-validate current cart and ensure it hasn't changed since preview_order
  const cart = viewCart(user);
  revalidateCartGuardrails(user, cart);
  const currentHash = computeCartHash(cart);
  if (currentHash !== conf.cart_hash) {
    throw new CommerceError(
      'CART_MODIFIED_AFTER_PREVIEW',
      'Your cart was modified after preview_order was called. Call preview_order again to confirm the updated cart.',
      409
    );
  }

  // Code-level high-value guardrail (> ₹2,000) (M5)
  if (conf.requires_high_value_confirm === 1 && params.confirm_high_value !== true) {
    throw new CommerceError(
      'HIGH_VALUE_CONFIRMATION_REQUIRED',
      `Order total ₹${conf.grand_total} exceeds ₹${CONFIG.highValueThresholdInr}. Ask the user to explicitly confirm this high-value order again, then call place_order with confirm_high_value: true.`,
      400,
      { grand_total: conf.grand_total, threshold: CONFIG.highValueThresholdInr }
    );
  }

  const orderId = generateId('ord');
  const now = new Date().toISOString();
  const timeline: TimelineEntry[] = [
    { status: 'PLACED', timestamp: now, note: 'Order placed and sent to restaurant' },
  ];

  db.exec('BEGIN TRANSACTION;');
  try {
    const updateRes = db
      .prepare('UPDATE order_confirmations SET used = 1 WHERE id = ? AND used = 0')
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
      user.id,
      cart.restaurant!.id,
      cart.restaurant!.name,
      conf.id,
      conf.delivery_address,
      conf.subtotal,
      conf.delivery_fee,
      conf.taxes,
      conf.grand_total,
      conf.estimated_eta_minutes,
      JSON.stringify(cart.items),
      JSON.stringify(timeline),
      now,
      now
    );

    db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  emitOrderEvent({
    order_id: orderId,
    user_id: user.id,
    restaurant_name: cart.restaurant!.name,
    status: 'PLACED',
    note: timeline[0].note,
    timestamp: now,
    estimated_remaining_minutes: conf.estimated_eta_minutes,
    timeline,
  });

  scheduleOrderSimulation(orderId);

  return trackOrder(user, orderId);
}

interface OrderRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  confirmation_id: string;
  status: OrderStatus;
  delivery_address: string;
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  grand_total: number;
  estimated_eta_minutes: number;
  items_json: string;
  timeline_json: string;
  cancel_reason: string | null;
  created_at: string;
  updated_at: string;
}

function formatOrder(row: OrderRow) {
  const etaFactors: Record<OrderStatus, number> = {
    PLACED: 1,
    ACCEPTED: 0.85,
    PREPARING: 0.6,
    OUT_FOR_DELIVERY: 0.3,
    DELIVERED: 0,
    CANCELLED: 0,
  };
  return {
    order_id: row.id,
    restaurant_id: row.restaurant_id,
    restaurant_name: row.restaurant_name,
    status: row.status,
    delivery_address: row.delivery_address,
    subtotal: row.subtotal,
    delivery_fee: row.delivery_fee,
    taxes: row.taxes,
    grand_total: row.grand_total,
    estimated_eta_minutes: row.estimated_eta_minutes,
    estimated_remaining_minutes: Math.round(row.estimated_eta_minutes * (etaFactors[row.status] ?? 0)),
    items: JSON.parse(row.items_json || '[]') as CartItemSummary[],
    timeline: JSON.parse(row.timeline_json || '[]') as TimelineEntry[],
    cancel_reason: row.cancel_reason,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function trackOrder(user: UserProfile, orderId: string) {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?')
    .get(orderId.trim(), user.id) as unknown as OrderRow | undefined;

  if (!row) {
    throw new CommerceError('ORDER_NOT_FOUND', `Order "${orderId}" was not found for your account.`, 404);
  }
  return formatOrder(row);
}

export function listOrders(user: UserProfile, limit = 20) {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
    .all(user.id, limit) as unknown as OrderRow[];
  return rows.map(formatOrder);
}

export function cancelOrder(user: UserProfile, orderId: string, reason = 'Cancelled by user') {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?')
    .get(orderId.trim(), user.id) as unknown as OrderRow | undefined;

  if (!row) {
    throw new CommerceError('ORDER_NOT_FOUND', `Order "${orderId}" was not found for your account.`, 404);
  }

  if (row.status === 'CANCELLED') {
    throw new CommerceError('ALREADY_CANCELLED', `Order "${orderId}" is already cancelled.`, 409);
  }
  if (row.status === 'OUT_FOR_DELIVERY' || row.status === 'DELIVERED') {
    throw new CommerceError(
      'CANNOT_CANCEL',
      `Order "${orderId}" cannot be cancelled because it is already ${row.status}.`,
      409
    );
  }

  stopOrderSimulation(row.id);
  const now = new Date().toISOString();
  const timeline = JSON.parse(row.timeline_json || '[]') as TimelineEntry[];
  timeline.push({ status: 'CANCELLED', timestamp: now, note: reason });

  db.prepare(
    "UPDATE orders SET status = 'CANCELLED', cancel_reason = ?, timeline_json = ?, updated_at = ? WHERE id = ?"
  ).run(reason, JSON.stringify(timeline), now, row.id);

  emitOrderEvent({
    order_id: row.id,
    user_id: user.id,
    restaurant_name: row.restaurant_name,
    status: 'CANCELLED',
    note: reason,
    timestamp: now,
    estimated_remaining_minutes: 0,
    timeline,
  });

  return trackOrder(user, row.id);
}

/**
 * G2: Preference memory from past orders ("your usual from ...?")
 */
export function getUserPreferences(user: UserProfile) {
  const orders = listOrders(user, 30).filter((o) => o.status !== 'CANCELLED');
  if (orders.length === 0) {
    return {
      past_order_count: 0,
      favorite_restaurants: [],
      usual_dishes: [],
      avg_order_total: null,
      suggestion: null,
    };
  }

  const restCounts = new Map<string, { id: string; name: string; count: number }>();
  const dishCounts = new Map<
    string,
    { dish_id: string; name: string; restaurant_id: string; restaurant_name: string; count: number; price: number }
  >();

  let totalSpend = 0;
  for (const ord of orders) {
    totalSpend += ord.grand_total;
    const rc = restCounts.get(ord.restaurant_id) || { id: ord.restaurant_id, name: ord.restaurant_name, count: 0 };
    rc.count += 1;
    restCounts.set(ord.restaurant_id, rc);

    for (const item of ord.items) {
      const dc = dishCounts.get(item.dish_id) || {
        dish_id: item.dish_id,
        name: item.name,
        restaurant_id: ord.restaurant_id,
        restaurant_name: ord.restaurant_name,
        count: 0,
        price: item.unit_price,
      };
      dc.count += item.quantity;
      dishCounts.set(item.dish_id, dc);
    }
  }

  const favorite_restaurants = [...restCounts.values()].sort((a, b) => b.count - a.count).slice(0, 3);
  const usual_dishes = [...dishCounts.values()].sort((a, b) => b.count - a.count).slice(0, 5);
  const topDish = usual_dishes[0];

  return {
    past_order_count: orders.length,
    favorite_restaurants,
    usual_dishes,
    avg_order_total: Math.round(totalSpend / orders.length),
    suggestion: topDish
      ? `Your usual ${topDish.name} from ${topDish.restaurant_name} (₹${topDish.price})?`
      : null,
  };
}
