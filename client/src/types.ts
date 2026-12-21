export type DietType = 'veg' | 'jain' | 'eggetarian' | 'nonveg';

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: DietType;
  allergens: string[];
  budget: number;
  created_at: string;
}

export interface UserPreferences {
  past_order_count: number;
  favorite_restaurants: Array<{ id: string; name: string; count: number }>;
  usual_dishes: Array<{
    dish_id: string;
    name: string;
    restaurant_id: string;
    restaurant_name: string;
    count: number;
    price: number;
  }>;
  avg_order_total: number | null;
  suggestion: string | null;
}

export interface CartItem {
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
  items: CartItem[];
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

export interface OrderPreview {
  confirmation_id: string;
  expires_at: string;
  expires_in_seconds: number;
  restaurant: CartSummary['restaurant'];
  items: CartItem[];
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  grand_total: number;
  estimated_eta_minutes: number;
  delivery_address: string;
  exceeds_budget: boolean;
  requires_high_value_confirmation: boolean;
  warnings: string[];
}

export type OrderStatus = 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';

export interface OrderRecord {
  order_id: string;
  restaurant_id: string;
  restaurant_name: string;
  status: OrderStatus;
  delivery_address: string;
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  grand_total: number;
  estimated_eta_minutes: number;
  estimated_remaining_minutes: number;
  items: CartItem[];
  timeline: Array<{ status: OrderStatus; timestamp: string; note: string }>;
  cancel_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface ToolTraceItem {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result?: unknown;
  isError?: boolean;
  durationMs?: number;
  pending?: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  toolCalls?: ToolTraceItem[];
  streaming?: boolean;
  created_at?: string;
}

export interface RestaurantItem {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  untrusted_data_sanitized: boolean;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
  distance_km: number;
  travel_minutes: number;
  estimated_eta_minutes: number;
  safe_matching_dish_count: number;
  min_safe_price: number | null;
}

export interface MenuDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  eta_minutes: number;
  rating: number;
  is_safe_for_user: boolean;
  safety_warnings: string[];
}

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
    timeline: Array<{ status: OrderStatus; timestamp: string; note: string }>;
  } | null;
  created_at: string;
  updated_at: string;
}

export interface GroupOrderPreview {
  confirmation_id: string;
  group_code: string;
  expires_at: string;
  expires_in_seconds: number;
  grand_total: number;
  requires_high_value_confirmation: boolean;
  warnings: string[];
}
