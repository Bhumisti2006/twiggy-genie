import { CONFIG } from '../config.js';
import type { UserProfile } from '../auth/middleware.js';

export type DietType = 'veg' | 'jain' | 'eggetarian' | 'nonveg';

export interface DishRecord {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface RestaurantRecord {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface SafetyViolation {
  code: 'ALLERGEN_VIOLATION' | 'DIET_VIOLATION' | 'CLOSED_RESTAURANT' | 'HIGH_VALUE_CONFIRMATION_REQUIRED' | 'PROMPT_INJECTION_BLOCKED';
  message: string;
  details?: Record<string, unknown>;
}

const ALLERGEN_ALIASES: Record<string, string> = {
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  tree_nut: 'tree_nut',
  'tree nut': 'tree_nut',
  'tree nuts': 'tree_nut',
  treenut: 'tree_nut',
  treenuts: 'tree_nut',
  nuts: 'tree_nut',
  almond: 'tree_nut',
  cashew: 'tree_nut',
  pistachio: 'tree_nut',
  walnut: 'tree_nut',
  dairy: 'dairy',
  milk: 'dairy',
  lactose: 'dairy',
  cheese: 'dairy',
  paneer: 'dairy',
  butter: 'dairy',
  ghee: 'dairy',
  gluten: 'gluten',
  wheat: 'gluten',
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  egg: 'egg',
  eggs: 'egg',
  shellfish: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  crab: 'shellfish',
  lobster: 'shellfish',
};

export function normalizeAllergen(raw: string): string {
  const key = raw.trim().toLowerCase().replace(/[-\s]+/g, ' ');
  return ALLERGEN_ALIASES[key] || key.replace(/\s+/g, '_');
}

export function normalizeAllergens(list: string[]): string[] {
  return [...new Set(list.filter(Boolean).map(normalizeAllergen))];
}

export function normalizeDiet(raw?: string): DietType {
  if (!raw) return 'veg';
  const key = raw.trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (key === 'jain') return 'jain';
  if (key === 'veg' || key === 'vegetarian') return 'veg';
  if (key === 'egg' || key === 'eggetarian') return 'eggetarian';
  if (key === 'nonveg' || key === 'nonvegetarian') return 'nonveg';
  return 'veg';
}

const DISH_NAME_ALLERGEN_HINTS: Array<{ allergen: string; pattern: RegExp }> = [
  { allergen: 'shellfish', pattern: /\b(prawn|prawns|shrimp|crab|lobster|shellfish)\b/i },
  { allergen: 'egg', pattern: /\b(egg|eggs|omelette|omelet|bhurji)\b/i },
  { allergen: 'peanut', pattern: /\b(peanut|peanuts|groundnut)\b/i },
];

export function checkDishSafety(
  dish: DishRecord,
  user: Pick<UserProfile, 'diet' | 'allergens'>
): { safe: boolean; violations: SafetyViolation[] } {
  const violations: SafetyViolation[] = [];
  const userDiet = normalizeDiet(user.diet);
  const userAllergens = normalizeAllergens(user.allergens || []);
  const dishAllergens = normalizeAllergens(dish.allergens || []);

  // 1. Hard diet enforcement in code
  if (userDiet === 'jain') {
    if (dish.veg_type !== 'veg' || !dish.jain_friendly) {
      violations.push({
        code: 'DIET_VIOLATION',
        message: `Blocked "${dish.name}" (${dish.id}): violates your Jain diet profile (veg_type=${dish.veg_type}, jain_friendly=${dish.jain_friendly}).`,
        details: { user_diet: userDiet, dish_veg_type: dish.veg_type, jain_friendly: dish.jain_friendly },
      });
    }
  } else if (userDiet === 'veg') {
    if (dish.veg_type !== 'veg') {
      violations.push({
        code: 'DIET_VIOLATION',
        message: `Blocked "${dish.name}" (${dish.id}): violates your vegetarian diet profile (dish is ${dish.veg_type}).`,
        details: { user_diet: userDiet, dish_veg_type: dish.veg_type },
      });
    }
  } else if (userDiet === 'eggetarian') {
    if (dish.veg_type === 'nonveg') {
      violations.push({
        code: 'DIET_VIOLATION',
        message: `Blocked "${dish.name}" (${dish.id}): violates your eggetarian diet profile (dish is nonveg).`,
        details: { user_diet: userDiet, dish_veg_type: dish.veg_type },
      });
    }
  }

  // 2. Hard allergen enforcement in code (explicit list + defensive name/veg_type cross-check)
  const matchedAllergens = new Set<string>();
  for (const a of userAllergens) {
    if (dishAllergens.includes(a)) {
      matchedAllergens.add(a);
    }
    if (a === 'egg' && dish.veg_type === 'egg') {
      matchedAllergens.add('egg');
    }
    for (const hint of DISH_NAME_ALLERGEN_HINTS) {
      if (hint.allergen === a && hint.pattern.test(dish.name)) {
        matchedAllergens.add(a);
      }
    }
  }

  if (matchedAllergens.size > 0) {
    const list = [...matchedAllergens];
    violations.push({
      code: 'ALLERGEN_VIOLATION',
      message: `Blocked "${dish.name}" (${dish.id}): contains your allergen(s): ${list.join(', ')}.`,
      details: { matched_allergens: list, dish_allergens: dishAllergens },
    });
  }

  return { safe: violations.length === 0, violations };
}

export function checkRestaurantOpen(restaurant: RestaurantRecord): SafetyViolation | null {
  if (!restaurant.is_open) {
    return {
      code: 'CLOSED_RESTAURANT',
      message: `Restaurant "${restaurant.name}" (${restaurant.id}) is currently closed (open hours: ${restaurant.open_hours}) and cannot accept orders.`,
      details: { restaurant_id: restaurant.id, open_hours: restaurant.open_hours },
    };
  }
  return null;
}

export function requiresHighValueConfirmation(grandTotal: number): boolean {
  return grandTotal > CONFIG.highValueThresholdInr;
}
