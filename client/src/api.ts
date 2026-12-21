import type {
  CartSummary,
  GroupOrderPreview,
  GroupOrderSummary,
  GroupParticipant,
  MenuDish,
  OrderPreview,
  OrderRecord,
  RestaurantItem,
  ToolTraceItem,
  UserPreferences,
  UserProfile,
} from './types';

export const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Pune', 'Chennai'] as const;
export const ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'] as const;
export const DIETS = [
  { value: 'veg', label: 'Vegetarian' },
  { value: 'jain', label: 'Jain (Strict)' },
  { value: 'eggetarian', label: 'Eggetarian' },
  { value: 'nonveg', label: 'Non-Veg' },
] as const;

async function apiFetch<T>(path: string, token?: string | null, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init.headers as Record<string, string>) || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(path, { ...init, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  signup(body: {
    email: string;
    password: string;
    name: string;
    city: string;
    address?: string;
    diet: string;
    allergens: string[];
    budget: number;
  }) {
    return apiFetch<{ user: UserProfile; token: string }>('/api/auth/signup', null, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  login(email: string, password: string) {
    return apiFetch<{ user: UserProfile; token: string }>('/api/auth/login', null, {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },

  quickDemo(profile: { diet: string; allergens: string[]; city: string; budget: number; name?: string }) {
    return apiFetch<{ user: UserProfile; token: string }>('/api/eval/token', null, {
      method: 'POST',
      body: JSON.stringify(profile),
    });
  },

  getProfile(token: string) {
    return apiFetch<{ user: UserProfile; preferences: UserPreferences }>('/api/profile', token);
  },

  updateProfile(token: string, updates: Partial<UserProfile>) {
    return apiFetch<{ user: UserProfile }>('/api/profile', token, {
      method: 'PUT',
      body: JSON.stringify(updates),
    });
  },

  getCart(token: string) {
    return apiFetch<CartSummary>('/api/cart', token);
  },

  addToCart(token: string, dish_id: string, quantity = 1, replace_restaurant = false) {
    return apiFetch<{ cart: CartSummary }>('/api/cart/items', token, {
      method: 'POST',
      body: JSON.stringify({ dish_id, quantity, replace_restaurant }),
    });
  },

  updateCart(token: string, action: 'set_quantity' | 'remove' | 'clear', dish_id?: string, quantity?: number) {
    return apiFetch<CartSummary>('/api/cart/items', token, {
      method: 'PATCH',
      body: JSON.stringify({ action, dish_id, quantity }),
    });
  },

  previewOrder(token: string) {
    return apiFetch<OrderPreview>('/api/orders/preview', token, { method: 'POST', body: '{}' });
  },

  placeOrder(token: string, confirmation_id: string, confirm_high_value = false) {
    return apiFetch<OrderRecord>('/api/orders', token, {
      method: 'POST',
      body: JSON.stringify({ confirmation_id, confirm_high_value }),
    });
  },

  listOrders(token: string) {
    return apiFetch<{ orders: OrderRecord[] }>('/api/orders', token);
  },

  cancelOrder(token: string, orderId: string, reason = 'Cancelled from Genie app') {
    return apiFetch<OrderRecord>(`/api/orders/${orderId}/cancel`, token, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },

  searchRestaurants(token: string, params: Record<string, string | number | boolean | undefined>) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') qs.set(k, String(v));
    }
    return apiFetch<{ restaurants: RestaurantItem[]; total_found: number }>(
      `/api/restaurants?${qs.toString()}`,
      token
    );
  },

  getMenu(token: string, restaurantId: string) {
    return apiFetch<{ restaurant: RestaurantItem; dishes: MenuDish[] }>(
      `/api/restaurants/${restaurantId}/menu`,
      token
    );
  },

  getChatHistory(token: string) {
    return apiFetch<{
      messages: Array<{ id: number; role: 'user' | 'assistant'; content: string; toolCalls: ToolTraceItem[]; created_at: string }>;
    }>('/api/chat/history', token);
  },

  clearChatHistory(token: string) {
    return apiFetch<{ ok: boolean }>('/api/chat/history', token, { method: 'DELETE' });
  },

  getChatStatus() {
    return apiFetch<{ provider: string; model: string }>('/api/chat/status', null);
  },

  // Bonus: Group Orders
  createGroupOrder(token: string, body: { title?: string; restaurant_id?: string; import_cart?: boolean } = {}) {
    return apiFetch<GroupOrderSummary>('/api/groups', token, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  listGroupOrders(token: string) {
    return apiFetch<{ groups: GroupOrderSummary[] }>('/api/groups', token);
  },

  getGroupOrder(code: string) {
    return apiFetch<GroupOrderSummary>(`/api/groups/${encodeURIComponent(code)}`, null);
  },

  joinGroupOrder(
    code: string,
    body: { name: string; diet: string; allergens: string[] },
    token?: string | null
  ) {
    return apiFetch<{ participant: GroupParticipant; group: GroupOrderSummary }>(
      `/api/groups/${encodeURIComponent(code)}/join`,
      token,
      {
        method: 'POST',
        body: JSON.stringify(body),
      }
    );
  },

  browseGroupCatalog(
    code: string,
    params: { participant_id?: string; cuisine?: string; query?: string; restaurant_id?: string } = {}
  ) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v) qs.set(k, v);
    }
    return apiFetch<
      | { mode: 'restaurants'; locked_restaurant_id: null; restaurants: RestaurantItem[] }
      | { mode: 'menu'; locked_restaurant_id: string | null; restaurant: RestaurantItem; dishes: MenuDish[] }
    >(`/api/groups/${encodeURIComponent(code)}/catalog?${qs.toString()}`, null);
  },

  addGroupItem(
    code: string,
    body: { participant_id?: string; dish_id: string; quantity?: number },
    token?: string | null
  ) {
    return apiFetch<{ group: GroupOrderSummary }>(`/api/groups/${encodeURIComponent(code)}/items`, token, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateGroupItem(
    code: string,
    body: { participant_id: string; dish_id: string; quantity: number },
    token?: string | null
  ) {
    return apiFetch<GroupOrderSummary>(`/api/groups/${encodeURIComponent(code)}/items`, token, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  setGroupStatus(token: string, code: string, status: 'OPEN' | 'LOCKED' | 'CANCELLED') {
    return apiFetch<GroupOrderSummary>(`/api/groups/${encodeURIComponent(code)}/status`, token, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  },

  previewGroupOrder(token: string, code: string) {
    return apiFetch<GroupOrderPreview>(`/api/groups/${encodeURIComponent(code)}/preview`, token, {
      method: 'POST',
      body: '{}',
    });
  },

  placeGroupOrder(token: string, code: string, confirmation_id: string, confirm_high_value = false) {
    return apiFetch<{ order_id: string; group: GroupOrderSummary }>(
      `/api/groups/${encodeURIComponent(code)}/place`,
      token,
      {
        method: 'POST',
        body: JSON.stringify({ confirmation_id, confirm_high_value }),
      }
    );
  },
};

export async function streamChat(
  token: string,
  message: string,
  handlers: {
    onStatus?: (text: string) => void;
    onToolCall?: (call: { id: string; name: string; args: Record<string, unknown> }) => void;
    onToolResult?: (trace: ToolTraceItem) => void;
    onCartUpdate?: (cart: CartSummary) => void;
    onDelta?: (text: string) => void;
    onDone?: (payload: { reply: string; toolCalls: ToolTraceItem[]; cart: CartSummary; latestConfirmationId: string | null }) => void;
    onError?: (msg: string) => void;
  }
) {
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ message, stream: true }),
  });

  if (!res.ok || !res.body) {
    const err = await res.json().catch(() => ({ error: 'Chat request failed' }));
    handlers.onError?.(err.error || 'Chat request failed');
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() || '';

    for (const block of blocks) {
      const lines = block.split('\n');
      let eventName = 'message';
      let dataStr = '';
      for (const line of lines) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
      }
      if (!dataStr) continue;
      try {
        const data = JSON.parse(dataStr);
        if (eventName === 'status') handlers.onStatus?.(data.text);
        else if (eventName === 'tool_call') handlers.onToolCall?.(data);
        else if (eventName === 'tool_result') handlers.onToolResult?.(data);
        else if (eventName === 'cart_update') handlers.onCartUpdate?.(data);
        else if (eventName === 'delta') handlers.onDelta?.(data.text);
        else if (eventName === 'done') handlers.onDone?.(data);
        else if (eventName === 'error') handlers.onError?.(data.message);
      } catch {
        // ignore malformed SSE chunk
      }
    }
  }
}
