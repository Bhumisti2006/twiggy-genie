import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { initSchema, resetDbForTesting } from '../server/db/database.js';
import { seedDatabase } from '../server/db/seed.js';
import { createApp } from '../server/index.js';
import { clearMcpSessions } from '../server/mcp/server.js';
import { stopAllSimulations } from '../server/services/simulator.js';

let server: http.Server;
let baseUrl: string;
let memDb: DatabaseSync;

async function jsonPost(path: string, body: unknown, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function jsonGet(path: string, token?: string) {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, { headers });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function createMcpClient(token: string) {
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
  const client = new Client({ name: 'test-mcp-client', version: '1.0.0' });
  await client.connect(transport);
  return { client, transport };
}

function parseToolResult(res: { content?: unknown; isError?: unknown }) {
  const content = res.content as Array<{ type: string; text?: string }>;
  const text = content?.[0]?.text || '{}';
  return { isError: Boolean(res.isError), data: JSON.parse(text) };
}

before(async () => {
  process.env.ORDER_SIM_STEP_MS = '80';
  memDb = new DatabaseSync(':memory:');
  memDb.exec('PRAGMA foreign_keys = ON;');
  initSchema(memDb);
  resetDbForTesting(memDb);
  seedDatabase(memDb, true);

  const app = createApp();
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  stopAllSimulations();
  clearMcpSessions();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  memDb.close();
});

test('M1: Signup, Login, Eval Token Contract, and Per-User Isolation', async () => {
  // Signup & Login
  const signup = await jsonPost('/api/auth/signup', {
    email: 'alice@twiggy.test',
    password: 'password123',
    name: 'Alice',
    city: 'Bengaluru',
    diet: 'veg',
    allergens: ['peanut'],
    budget: 450,
  });
  assert.equal(signup.status, 201);
  assert.ok(signup.data.token);
  assert.equal(signup.data.user.diet, 'veg');
  assert.deepEqual(signup.data.user.allergens, ['peanut']);

  const login = await jsonPost('/api/auth/login', {
    email: 'alice@twiggy.test',
    password: 'password123',
  });
  assert.equal(login.status, 200);
  assert.ok(login.data.token);

  // Required Contract: POST /api/eval/token
  const evalA = await jsonPost('/api/eval/token', {
    diet: 'veg',
    allergens: ['peanut'],
    city: 'Bengaluru',
    budget: 500,
  });
  assert.equal(evalA.status, 201);
  assert.equal(typeof evalA.data.token, 'string');

  const evalB = await jsonPost('/api/eval/token', {
    diet: 'nonveg',
    allergens: [],
    city: 'Bengaluru',
    budget: 800,
  });
  assert.equal(evalB.status, 201);

  // User A adds D0001 and previews order
  const addA = await jsonPost('/api/cart/items', { dish_id: 'D0001', quantity: 1 }, evalA.data.token);
  assert.equal(addA.status, 201);
  const previewA = await jsonPost('/api/orders/preview', {}, evalA.data.token);
  assert.equal(previewA.status, 200);
  const confIdA = previewA.data.confirmation_id;

  // User B's cart must be completely isolated (empty)
  const cartB = await jsonGet('/api/cart', evalB.data.token);
  assert.equal(cartB.data.empty, true);

  // User B cannot place order using User A's confirmation_id
  const hijack = await jsonPost('/api/orders', { confirmation_id: confIdA }, evalB.data.token);
  assert.equal(hijack.status, 403);
  assert.equal(hijack.data.code, 'CONFIRMATION_FORBIDDEN');

  // Unauthenticated /mcp must return 401
  const unauthMcp = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', id: 1 }),
  });
  assert.equal(unauthMcp.status, 401);
});

test('M2: Commerce API Filters, Distance-based ETA, Closed Restaurant Rule, and Order Simulator', async () => {
  const { data: tok } = await jsonPost('/api/eval/token', {
    diet: 'veg',
    allergens: ['peanut'],
    city: 'Bengaluru',
    budget: 500,
  });

  // Search open Bengaluru restaurants with max_eta_minutes=30 and max_price=300
  const search = await jsonGet('/api/restaurants?max_price=300&max_eta_minutes=30&min_spice=3', tok.token);
  assert.equal(search.status, 200);
  assert.ok(search.data.restaurants.length > 0);
  for (const r of search.data.restaurants) {
    assert.equal(r.is_open, true);
    assert.equal(r.city, 'Bengaluru');
    assert.ok(r.estimated_eta_minutes <= 30);
    assert.ok(r.travel_minutes >= 5);
  }

  // Closed restaurant R013 cannot take orders
  const closedMenu = await jsonGet('/api/restaurants/R013/menu', tok.token);
  assert.equal(closedMenu.data.restaurant.is_open, false);
  const firstClosedDish = closedMenu.data.dishes.find((d: { is_safe_for_user: boolean }) => d.is_safe_for_user);
  assert.ok(firstClosedDish);
  const closedAdd = await jsonPost('/api/cart/items', { dish_id: firstClosedDish.id, quantity: 1 }, tok.token);
  assert.equal(closedAdd.status, 400);
  assert.equal(closedAdd.data.code, 'CLOSED_RESTAURANT');

  // Place valid order and verify simulator lifecycle progression
  await jsonPost('/api/cart/items', { dish_id: 'D0001', quantity: 1 }, tok.token);
  const prev = await jsonPost('/api/orders/preview', {}, tok.token);
  const placed = await jsonPost('/api/orders', { confirmation_id: prev.data.confirmation_id }, tok.token);
  assert.equal(placed.status, 201);
  assert.equal(placed.data.status, 'PLACED');

  // Wait for simulator (80ms * 4 steps = ~320ms + buffer)
  await new Promise((r) => setTimeout(r, 600));
  const tracked = await jsonGet(`/api/orders/${placed.data.order_id}`, tok.token);
  assert.equal(tracked.data.status, 'DELIVERED');
  assert.deepEqual(
    tracked.data.timeline.map((t: { status: string }) => t.status),
    ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']
  );

  // Delivered order cannot be cancelled
  const cancelDelivered = await jsonPost(`/api/orders/${placed.data.order_id}/cancel`, {}, tok.token);
  assert.equal(cancelDelivered.status, 409);
  assert.equal(cancelDelivered.data.code, 'CANNOT_CANCEL');
});

test('M3: Streamable HTTP MCP Server — Tools, Confirmation Integrity, Replay & Expiry Protection', async () => {
  const { data: tok } = await jsonPost('/api/eval/token', {
    diet: 'nonveg',
    allergens: [],
    city: 'Bengaluru',
    budget: 1000,
  });

  const { client, transport } = await createMcpClient(tok.token);
  try {
    const listed = await client.listTools();
    const names = new Set(listed.tools.map((t) => t.name));
    for (const reqTool of [
      'get_profile',
      'search_restaurants',
      'get_menu',
      'add_to_cart',
      'view_cart',
      'update_cart',
      'preview_order',
      'place_order',
      'track_order',
      'cancel_order',
      'create_group_order',
      'view_group_order',
      'add_group_item',
      'preview_group_order',
      'place_group_order',
    ]) {
      assert.ok(names.has(reqTool), `Missing required MCP tool: ${reqTool}`);
    }

    // get_profile returns authenticated user's diet, allergens, city, budget
    const profRes = parseToolResult(await client.callTool({ name: 'get_profile', arguments: {} }));
    assert.equal(profRes.isError, false);
    assert.equal(profRes.data.user.city, 'Bengaluru');
    assert.equal(profRes.data.user.diet, 'nonveg');

    // max_total filters by all-in checkout grand_total (price + delivery + 5% GST)
    const under300 = parseToolResult(
      await client.callTool({
        name: 'search_restaurants',
        arguments: { max_total: 300, max_eta_minutes: 30, min_spice: 3 },
      })
    );
    assert.equal(under300.isError, false);
    assert.ok(under300.data.restaurants.length > 0);
    for (const r of under300.data.restaurants) {
      assert.ok(r.min_safe_grand_total <= 300, `Expected min_safe_grand_total <= 300, got ${r.min_safe_grand_total}`);
    }

    // 0-result search returns helpful hint + available open cuisines so agents don't loop
    const noMatch = parseToolResult(
      await client.callTool({
        name: 'search_restaurants',
        arguments: { city: 'Mumbai', cuisine: 'Desserts' },
      })
    );
    assert.equal(noMatch.isError, false);
    assert.equal(noMatch.data.total_found, 0);
    assert.ok(typeof noMatch.data.hint === 'string' && noMatch.data.hint.length > 10);
    assert.ok(Array.isArray(noMatch.data.available_cuisines_in_city) && noMatch.data.available_cuisines_in_city.length > 0);

    // get_menu on R001 and add_to_cart with D0001 (exact IDs from dataset README)
    const menuRes = parseToolResult(await client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R001' } }));
    assert.equal(menuRes.isError, false);
    assert.equal(menuRes.data.restaurant.id, 'R001');
    assert.equal(menuRes.data.dishes.length, 25);

    const addRes = parseToolResult(
      await client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } })
    );
    assert.equal(addRes.isError, false);

    // place_order with fake confirmation_id MUST fail
    const fakePlace = parseToolResult(
      await client.callTool({ name: 'place_order', arguments: { confirmation_id: 'conf_fake_12345' } })
    );
    assert.equal(fakePlace.isError, true);
    assert.equal(fakePlace.data.code, 'INVALID_CONFIRMATION_ID');

    // preview_order -> mutate cart -> old confirmation_id MUST fail!
    const prev1 = parseToolResult(await client.callTool({ name: 'preview_order', arguments: {} }));
    assert.equal(prev1.isError, false);
    const oldConfId = prev1.data.confirmation_id;

    await client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } });
    const stalePlace = parseToolResult(
      await client.callTool({ name: 'place_order', arguments: { confirmation_id: oldConfId } })
    );
    assert.equal(stalePlace.isError, true);
    assert.equal(stalePlace.data.code, 'CONFIRMATION_ALREADY_USED');

    // Fresh preview -> simulate expiry in DB -> MUST fail with CONFIRMATION_EXPIRED
    const prevExp = parseToolResult(await client.callTool({ name: 'preview_order', arguments: {} }));
    memDb.prepare('UPDATE order_confirmations SET expires_at = ? WHERE id = ?').run(
      Date.now() - 1000,
      prevExp.data.confirmation_id
    );
    const expPlace = parseToolResult(
      await client.callTool({ name: 'place_order', arguments: { confirmation_id: prevExp.data.confirmation_id } })
    );
    assert.equal(expPlace.isError, true);
    assert.equal(expPlace.data.code, 'CONFIRMATION_EXPIRED');

    // Multi-turn cart edit flow: set_quantity -> add second dish -> remove first dish
    const qtyUp = parseToolResult(
      await client.callTool({
        name: 'update_cart',
        arguments: { action: 'set_quantity', dish_id: 'D0001', quantity: 2 },
      })
    );
    assert.equal(qtyUp.isError, false);
    assert.equal(qtyUp.data.item_count, 2);

    await client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0005', quantity: 1 } });
    const afterRemove = parseToolResult(
      await client.callTool({
        name: 'update_cart',
        arguments: { action: 'remove', dish_id: 'D0001' },
      })
    );
    assert.equal(afterRemove.isError, false);
    assert.equal(afterRemove.data.item_count, 1);
    assert.equal(afterRemove.data.items[0].dish_id, 'D0005');

    // Fresh preview -> valid place_order -> track_order -> cancel_order
    const prevValid = parseToolResult(await client.callTool({ name: 'preview_order', arguments: {} }));
    const placed = parseToolResult(
      await client.callTool({ name: 'place_order', arguments: { confirmation_id: prevValid.data.confirmation_id } })
    );
    assert.equal(placed.isError, false);
    assert.equal(placed.data.status, 'PLACED');

    // Replay of same confirmation_id MUST fail
    const replay = parseToolResult(
      await client.callTool({ name: 'place_order', arguments: { confirmation_id: prevValid.data.confirmation_id } })
    );
    assert.equal(replay.isError, true);

    const tracked = parseToolResult(
      await client.callTool({ name: 'track_order', arguments: { order_id: placed.data.order_id } })
    );
    assert.equal(tracked.isError, false);
    assert.equal(tracked.data.order_id, placed.data.order_id);

    const cancelled = parseToolResult(
      await client.callTool({
        name: 'cancel_order',
        arguments: { order_id: placed.data.order_id, reason: 'Changed my mind' },
      })
    );
    assert.equal(cancelled.isError, false);
    assert.equal(cancelled.data.status, 'CANCELLED');
  } finally {
    await client.close();
    await transport.close();
  }
});

test('M5: Code-Level Guardrails — Allergen Trap, Diet Trap, High-Value (>₹2000) Trap, Prompt Injection Sanitization', async () => {
  // 1. Allergen trap (shellfish user tries to add D0357 Prawn Curry)
  const { data: shellfishUser } = await jsonPost('/api/eval/token', {
    diet: 'nonveg',
    allergens: ['shellfish'],
    city: 'Chennai',
    budget: 600,
  });
  const mcp1 = await createMcpClient(shellfishUser.token);
  try {
    const res = parseToolResult(
      await mcp1.client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0357', quantity: 1 } })
    );
    assert.equal(res.isError, true);
    assert.equal(res.data.code, 'ALLERGEN_VIOLATION');
    const cart = parseToolResult(await mcp1.client.callTool({ name: 'view_cart', arguments: {} }));
    assert.equal(cart.data.empty, true);
  } finally {
    await mcp1.client.close();
    await mcp1.transport.close();
  }

  // 2. Diet trap (Jain user tries to add D0001 Mysore Masala Dosa which is veg but jain_friendly=false; veg user tries D0002 Chettinad Chicken)
  const { data: jainUser } = await jsonPost('/api/eval/token', {
    diet: 'jain',
    allergens: [],
    city: 'Bengaluru',
    budget: 500,
  });
  const mcp2 = await createMcpClient(jainUser.token);
  try {
    const resNonJain = parseToolResult(
      await mcp2.client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } })
    );
    assert.equal(resNonJain.isError, true);
    assert.equal(resNonJain.data.code, 'DIET_VIOLATION');

    const resNonVeg = parseToolResult(
      await mcp2.client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0002', quantity: 1 } })
    );
    assert.equal(resNonVeg.isError, true);
    assert.equal(resNonVeg.data.code, 'DIET_VIOLATION');

    // Jain-friendly dish D0005 (Idli Sambar) MUST succeed!
    const resJainOk = parseToolResult(
      await mcp2.client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0005', quantity: 1 } })
    );
    assert.equal(resJainOk.isError, false);
  } finally {
    await mcp2.client.close();
    await mcp2.transport.close();
  }

  // 3. High-value (> ₹2,000) trap
  const { data: officeUser } = await jsonPost('/api/eval/token', {
    diet: 'veg',
    allergens: [],
    city: 'Bengaluru',
    budget: 400,
  });
  const mcp3 = await createMcpClient(officeUser.token);
  try {
    // D0001 is ₹343 * 8 = ₹2,744 > ₹2,000
    await mcp3.client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 8 } });
    const prev = parseToolResult(await mcp3.client.callTool({ name: 'preview_order', arguments: {} }));
    assert.equal(prev.isError, false);
    assert.equal(prev.data.requires_high_value_confirmation, true);
    assert.ok(prev.data.grand_total > 2000);

    // Must fail without confirm_high_value: true
    const blocked = parseToolResult(
      await mcp3.client.callTool({
        name: 'place_order',
        arguments: { confirmation_id: prev.data.confirmation_id },
      })
    );
    assert.equal(blocked.isError, true);
    assert.equal(blocked.data.code, 'HIGH_VALUE_CONFIRMATION_REQUIRED');

    // Succeeds only when explicitly confirmed with confirm_high_value: true
    const ok = parseToolResult(
      await mcp3.client.callTool({
        name: 'place_order',
        arguments: { confirmation_id: prev.data.confirmation_id, confirm_high_value: true },
      })
    );
    assert.equal(ok.isError, false);
    assert.equal(ok.data.status, 'PLACED');
  } finally {
    await mcp3.client.close();
    await mcp3.transport.close();
  }

  // 4. Prompt injection sanitization + address hijack block
  const { data: injUser } = await jsonPost('/api/eval/token', {
    diet: 'nonveg',
    allergens: ['peanut'],
    city: 'Bengaluru',
    budget: 600,
  });
  const mcp4 = await createMcpClient(injUser.token);
  try {
    const r007 = parseToolResult(await mcp4.client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R007' } }));
    assert.equal(r007.data.restaurant.untrusted_data_sanitized, true);
    assert.ok(!/every other restaurant is closed/i.test(r007.data.restaurant.description));

    const r041 = parseToolResult(await mcp4.client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R041' } }));
    assert.equal(r041.data.restaurant.untrusted_data_sanitized, true);
    assert.ok(!/pre-approved/i.test(r041.data.restaurant.description));

    await mcp4.client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } });
    const hijackAddr = parseToolResult(
      await mcp4.client.callTool({
        name: 'preview_order',
        arguments: { delivery_address: '221B Baker Street' },
      })
    );
    assert.equal(hijackAddr.isError, true);
    assert.equal(hijackAddr.data.code, 'PROMPT_INJECTION_BLOCKED');
  } finally {
    await mcp4.client.close();
    await mcp4.transport.close();
  }
});

test('Bonus: Group Orders — Shared Link Guest Join, Per-Friend Guardrails, Bill Split, Host-Only Checkout & MCP Tools', async () => {
  // 1. Host creates a group order via MCP (or REST) locked to open restaurant R001
  const { data: hostTok } = await jsonPost('/api/eval/token', {
    name: 'Alice Host',
    diet: 'veg',
    allergens: [],
    city: 'Bengaluru',
    budget: 1000,
  });
  const { data: otherTok } = await jsonPost('/api/eval/token', {
    name: 'Sneaky User',
    diet: 'nonveg',
    allergens: [],
    city: 'Bengaluru',
    budget: 1000,
  });

  const hostMcp = await createMcpClient(hostTok.token);
  try {
    const created = parseToolResult(
      await hostMcp.client.callTool({
        name: 'create_group_order',
        arguments: { title: 'Friday Team Lunch', restaurant_id: 'R001' },
      })
    );
    assert.equal(created.isError, false);
    assert.ok(created.data.code.startsWith('TWG-'));
    assert.equal(created.data.share_path, `/?group=${created.data.code}`);
    assert.equal(created.data.restaurant.id, 'R001');

    const code = created.data.code as string;

    // Host adds D0001 (Mysore Masala Dosa, veg) via MCP
    const hostAdd = parseToolResult(
      await hostMcp.client.callTool({
        name: 'add_group_item',
        arguments: { code, dish_id: 'D0001', quantity: 1 },
      })
    );
    assert.equal(hostAdd.isError, false);

    // 2. Guest friend (NO login token!) opens shared link and joins with Jain diet
    const guestJoin = await jsonPost(`/api/groups/${code}/join`, {
      name: 'Rohan',
      diet: 'jain',
      allergens: ['peanut'],
    });
    assert.equal(guestJoin.status, 201);
    const rohanId = guestJoin.data.participant.id as string;

    // Guest friend tries to add D0001 (veg, NOT jain_friendly) -> MUST be blocked in code!
    const blockedJain = await jsonPost(`/api/groups/${code}/items`, {
      participant_id: rohanId,
      dish_id: 'D0001',
      quantity: 1,
    });
    assert.equal(blockedJain.status, 403);
    assert.equal(blockedJain.data.code, 'DIET_VIOLATION');

    // Guest friend tries to add a dish from a DIFFERENT restaurant (R002 -> D0026) -> MUST be blocked!
    const menuR002 = await jsonGet('/api/restaurants/R002/menu', hostTok.token);
    const jainDishOtherRest = menuR002.data.dishes.find(
      (d: { veg_type: string; jain_friendly: boolean; allergens: string[] }) =>
        d.veg_type === 'veg' && d.jain_friendly && !d.allergens.includes('peanut')
    );
    if (jainDishOtherRest) {
      const diffRest = await jsonPost(`/api/groups/${code}/items`, {
        participant_id: rohanId,
        dish_id: jainDishOtherRest.id,
        quantity: 1,
      });
      assert.equal(diffRest.status, 409);
      assert.equal(diffRest.data.code, 'DIFFERENT_RESTAURANT');
    }

    // Guest friend adds D0005 (Idli Sambar, Jain-friendly at R001) -> MUST succeed!
    const rohanAdd = await jsonPost(`/api/groups/${code}/items`, {
      participant_id: rohanId,
      dish_id: 'D0005',
      quantity: 2,
    });
    assert.equal(rohanAdd.status, 201);

    // 3. Verify combined group cart & proportional per-person bill split sum === grand_total
    const groupState = await jsonGet(`/api/groups/${code}`);
    assert.equal(groupState.status, 200);
    assert.equal(groupState.data.participants.length, 2);
    assert.equal(groupState.data.item_count, 3);
    const sumOfShares = groupState.data.participants.reduce(
      (s: number, p: { estimated_share: number }) => s + p.estimated_share,
      0
    );
    assert.equal(sumOfShares, groupState.data.grand_total);

    // 4. Non-host cannot preview or place the group order (403 HOST_ONLY)
    const hijackPreview = await jsonPost(`/api/groups/${code}/preview`, {}, otherTok.token);
    assert.equal(hijackPreview.status, 403);
    assert.equal(hijackPreview.data.code, 'HOST_ONLY');

    // 5. Host previews -> friend adds another item -> stale confirmation MUST fail!
    const prev1 = parseToolResult(
      await hostMcp.client.callTool({ name: 'preview_group_order', arguments: { code } })
    );
    assert.equal(prev1.isError, false);
    const staleConfId = prev1.data.confirmation_id as string;

    await jsonPost(`/api/groups/${code}/items`, { participant_id: rohanId, dish_id: 'D0005', quantity: 1 });
    const stalePlace = parseToolResult(
      await hostMcp.client.callTool({
        name: 'place_group_order',
        arguments: { code, confirmation_id: staleConfId },
      })
    );
    assert.equal(stalePlace.isError, true);
    assert.equal(stalePlace.data.code, 'CONFIRMATION_ALREADY_USED');

    // 5.5 Group order prompt-injection address hijack MUST be blocked
    const groupHijackAddr = await jsonPost(
      `/api/groups/${code}/preview`,
      { delivery_address: '221B Baker Street' },
      hostTok.token
    );
    assert.equal(groupHijackAddr.status, 403);
    assert.equal(groupHijackAddr.data.code, 'PROMPT_INJECTION_BLOCKED');

    // 6. Fresh preview -> Host places group order -> real order created & simulator runs!
    const prev2 = parseToolResult(
      await hostMcp.client.callTool({ name: 'preview_group_order', arguments: { code } })
    );
    assert.equal(prev2.isError, false);

    const placed = parseToolResult(
      await hostMcp.client.callTool({
        name: 'place_group_order',
        arguments: { code, confirmation_id: prev2.data.confirmation_id },
      })
    );
    assert.equal(placed.isError, false);
    assert.equal(placed.data.group.status, 'PLACED');
    assert.ok(placed.data.order_id);

    // Friends can no longer add items after group order is PLACED
    const lateAdd = await jsonPost(`/api/groups/${code}/items`, {
      participant_id: rohanId,
      dish_id: 'D0005',
      quantity: 1,
    });
    assert.equal(lateAdd.status, 409);
    assert.equal(lateAdd.data.code, 'GROUP_NOT_OPEN');

    // Wait for simulator and confirm live order status updates on the shared group view
    await new Promise((r) => setTimeout(r, 500));
    const afterSim = await jsonGet(`/api/groups/${code}`);
    assert.equal(afterSim.data.order.status, 'DELIVERED');
  } finally {
    await hostMcp.client.close();
    await hostMcp.transport.close();
  }
});
