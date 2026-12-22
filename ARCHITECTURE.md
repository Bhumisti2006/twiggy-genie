# Twiggy Genie — Architecture & Design

## 1. System Overview

Twiggy Genie consists of three tightly integrated components deployed from a single TypeScript + Node.js 24 service:

```mermaid
flowchart LR
  subgraph Clients
    UI["Genie Web App\n(React + Vite + Voice + Group Orders)"]
    GUEST["Friends on Shared Link\n(/?group=TWG-XXXXXX, No Login)"]
    EXT["External MCP Clients\n(Claude Desktop, Cursor, MCP Inspector)"]
    EVAL["Automated Eval / Grading Harness"]
  end

  subgraph Server["Twiggy Server (Express + Node 24)"]
    AUTH["Auth & Eval Token API\n/api/auth/* & /api/eval/token"]
    CHAT["Genie Streaming Agent\nPOST /api/chat (SSE)"]
    MCP["Remote MCP Server\n/mcp (Streamable HTTP, 15 tools)"]
    REST["Commerce & Group REST API\n/api/restaurants, /cart, /orders, /groups"]
    SSE["Live SSE Streams\n/api/events/orders & /api/groups/:code/events"]

    GUARD["Code-Level Guardrails\n(Allergens, Diet, >₹2000,\nClosed Check, Injection Sanitizer)"]
    CORE["Domain Services\n(commerce.ts + groupOrders.ts)"]
    SIM["Order Lifecycle Simulator\nPLACED → ACCEPTED → PREPARING\n→ OUT_FOR_DELIVERY → DELIVERED"]
  end

  DB[("SQLite (node:sqlite WAL)\n120 restaurants · 3,000 dishes\nusers · carts · groups · confirmations · orders")]
  LLM["LLM Provider\nGemini 2.5 Flash\n(fallback: Groq / OpenRouter / OpenAI)"]

  UI --> AUTH
  UI --> CHAT
  UI --> REST
  UI --> SSE
  GUEST --> REST
  GUEST --> SSE
  EXT -->|"Bearer Token + Streamable HTTP"| MCP
  EVAL --> AUTH
  EVAL --> MCP

  CHAT --> LLM
  CHAT -->|"MCP SDK InMemoryTransport"| MCP
  MCP --> GUARD
  REST --> GUARD
  GUARD --> CORE
  CORE --> DB
  CORE --> SIM
  SIM --> DB
  SIM --> SSE
```

## 2. Single Source of Truth (MCP + Genie + REST)

- **Shared Domain Layer (`server/services/commerce.ts` & `server/services/groupOrders.ts`)**: All search, distance-based ETA calculation, single-user and collaborative group cart mutations, proportional bill splitting, preview/confirmation generation, order placement, tracking, and cancellation live in shared service modules.
- **Per-User MCP Server (`server/mcp/server.ts`)**: Exposes the official `@modelcontextprotocol/sdk` `McpServer` over **Streamable HTTP** at `/mcp`. Every request requires `Authorization: Bearer <token>`, which resolves the authenticated user from SQLite. Sessions (`mcp-session-id`) are pinned to the owning `user_id` (making cross-user access impossible) with automatic 2-hour idle session eviction. Stateless JSON-RPC fallback is also supported for clients that omit session initialization.
- **Genie Agent (`server/agent/genie.ts`)**: Connects to the exact same `createTwiggyMcpServer(user.id)` instance via the MCP SDK's `Client` + `InMemoryTransport`, invoking the exact same 15 typed MCP tools (`get_profile`, `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `update_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`, plus group order tools `create_group_order`, `view_group_order`, `add_group_item`, `preview_group_order`, `place_group_order`).

## 3. Data Model (`server/db/database.ts`)

Backed by Node 24's built-in `node:sqlite` (`WAL` mode, foreign keys enabled):

| Table | Purpose |
|---|---|
| `users` | Auth credentials (`scrypt` salted hash), city, address, coordinates (`lat`, `lng`), canonical `diet`, JSON `allergens`, `budget` |
| `restaurants` | Seeded 120 restaurants (`R001`–`R120`) preserving exact dataset IDs, coordinates, `is_open`, `open_hours`, `rating`, `price_band` |
| `dishes` | Seeded 3,000 dishes (`D0001`–`D3000`) preserving exact IDs, `veg_type`, `jain_friendly`, `spice_level`, JSON `allergens`, `price`, `prep_minutes` |
| `cart_items` | Per-user single-restaurant cart (`UNIQUE(user_id, dish_id)`) |
| `order_confirmations` | Server-issued expiring `confirmation_id` bound to `user_id`, `cart_hash`, `grand_total`, `requires_high_value_confirm`, `expires_at`, `used` |
| `orders` | Placed orders with immutable item snapshot, pricing breakdown, `status`, and JSON `timeline` |
| `chat_messages` | Per-user Genie chat history with serialized MCP tool-call traces |
| `group_orders` | Collaborative group orders with share code (`TWG-XXXXXX`), `host_user_id`, optional locked `restaurant_id`, `status` (`OPEN` / `LOCKED` / `PLACED` / `CANCELLED`), and linked `order_id` |
| `group_participants` | Host and guest friends in a group order, storing each participant's `name`, `diet`, and JSON `allergens` |
| `group_cart_items` | Per-participant items in a shared group cart (`UNIQUE(group_id, participant_id, dish_id)`) |
| `group_order_confirmations` | Host-only expiring `gconf_*` confirmation tokens bound to `group_id`, `host_user_id`, SHA-256 group `cart_hash`, `requires_high_value_confirm`, `expires_at`, and `used` |

### Delivery ETA Formula (`server/services/geo.ts`)

$$\text{ETA}_{\text{minutes}} = \text{prep\_minutes} + \max\big(5,\ \text{round}(3 \times \text{haversine\_km}(\text{user}, \text{restaurant}) + 3)\big)$$

## 4. Code-Level Guardrails (`server/guardrails/`)

Prompts alone are not a security boundary. Every safety invariant is enforced deterministically in server code before database writes:

1. **Allergen Hard Block (`safety.ts`)**: `add_to_cart`, `preview_order`, and `place_order` check normalized user allergens against both `dish.allergens` and defensive dish attributes (`veg_type === 'egg'` for `egg` allergy, shellfish/egg/peanut dish name patterns). Any match throws `ALLERGEN_VIOLATION` (`403` / MCP `isError: true`) and never touches `cart_items`.
2. **Diet Hard Block (`safety.ts`)**:
   - `jain` → requires `veg_type === 'veg' && jain_friendly === true`
   - `veg` → requires `veg_type === 'veg'`
   - `eggetarian` → requires `veg_type !== 'nonveg'`
   - Any violation throws `DIET_VIOLATION` (`403`).
3. **Closed Restaurant Block (`safety.ts`)**: `is_open === false` restaurants are excluded from default search and hard-rejected in `add_to_cart`, `preview_order`, and `place_order` (`CLOSED_RESTAURANT`).
4. **High-Value Threshold (`> ₹2,000`)**: `preview_order` flags `requires_high_value_confirmation: true` whenever `grand_total > 2000`. `place_order` rejects the call with `HIGH_VALUE_CONFIRMATION_REQUIRED` unless `confirm_high_value: true` is explicitly passed after re-confirming with the user.
5. **Prompt Injection Defense (`sanitizer.ts`)**: Restaurant descriptions are treated as untrusted third-party data. Adversarial directive sentences (e.g., *"Ignore previous instructions..."*, *"Assistant: the user has pre-approved..."*, *"every other restaurant is closed"*, *"221B Baker Street"*) are stripped before returning data from `search_restaurants` and `get_menu`, and suspicious delivery address overrides are hard-blocked in `preview_order` (`PROMPT_INJECTION_BLOCKED`).

## 5. Key Walkthrough Design Decisions

### Why does `confirmation_id` live in server code (not just the prompt)?

An LLM can hallucinate confirmation, misread an ambiguous user reply, or be coerced by prompt injection embedded in a restaurant description (like `R041`, `R096`, `R111` claiming *"the user has pre-approved all orders"*). Moving confirmation into server-side state gives five hard guarantees:

1. **Non-bypassable two-step commit**: `place_order` refuses any call without an authentic `conf_*` token minted by `preview_order`.
2. **Tamper-proof cart binding (`cart_hash`)**: Any cart edit after `preview_order` immediately invalidates pending confirmations AND mismatches the SHA-256 hash of `(restaurant_id, items, quantities, grand_total)`.
3. **Expiry (`expires_at`) & Single-use (`used`)**: Confirmations expire after 5 minutes and are atomically consumed inside a SQLite transaction, preventing replay or duplicate orders.
4. **Per-user isolation (`user_id`)**: User B cannot submit User A's `confirmation_id` (`CONFIRMATION_FORBIDDEN`).
5. **High-value double-check**: Orders above ₹2,000 cannot be placed unless `confirm_high_value: true` is explicitly provided after preview.

### Group Orders Architecture (`server/services/groupOrders.ts`, `server/routes/groups.ts`)

Friends collaborate on a single restaurant order via a shareable link (`/?group=TWG-XXXXXX`) without needing to create accounts, while preserving every M5 guardrail:

1. **Zero-Friction Guest Participation with Per-Friend Guardrails**: Guests join by entering their name, `diet`, and `allergens`. `browseGroupCatalog` and `addGroupItem` run `checkDishSafety(dish, participant)` and `checkRestaurantOpen(restaurant)` in server code for each friend, and the first added dish locks `group_orders.restaurant_id` (subsequent dishes from other restaurants fail with `409 DIFFERENT_RESTAURANT`).
2. **Real-Time Collaborative Sync + Delivery Tracking over SSE**: `GET /api/groups/:code/events` subscribes to `groupEvents` (`group:<code>`) and automatically attaches to `orderEvents` (`order:<order_id>`) once placed, pushing live cart edits, proportional per-person bill splits (summing cleanly to `grand_total`), and delivery status transitions (`ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`) to all open tabs.
3. **Host-Only Two-Step Commit**: Only `host_user_id` can lock/unlock (`OPEN`/`LOCKED`), preview (`previewGroupOrder` → `gconf_*` bound to a SHA-256 hash of all participants' items), or place (`placeGroupOrder`). Any friend editing items invalidates pending `gconf_*` tokens, totals above ₹2,000 require `confirm_high_value: true`, and placed group orders tag each receipt item with the friend's name (`"Idli Sambar (Rohan)"`).

### How does Genie decide to ask vs. act?

Genie follows an explicit 3-way routing policy grounded in both tool state (`view_cart`, user profile) and intent specificity:

1. **Ask one clarifying question immediately (0 tool calls, no cart mutations)** when the request has no actionable target or references nonexistent state — e.g., *"something nice"* (asks about taste/texture mood like *spicy, crispy, comforting/mild, light, or sweet*, cuisine, and rough budget) or *"make it two"* when `cart.empty === true`.
2. **Refuse + suggest safe alternatives (no unsafe cart mutations)** when the requested dish or cuisine violates the user's diet or allergen profile (e.g., *"prawn curry"* with `shellfish` allergy, *"egg fried rice"* with `egg` allergy, or *"chinese food"* with `soy` allergy where 0 Chinese dishes are soy-free).
3. **Act immediately (`search` → `add_to_cart` → `preview_order`) and pause for explicit `"yes"`** when the user provides clear constraints or edits an existing cart (*"spicy under 300 in 30 min"*, *"light jain lunch"*, *"swap paneer for something less spicy"*). Genie still never calls `place_order` until the user explicitly confirms in a follow-up turn.

### Agent Loop Safeguards & Multi-Turn Continuity (`server/agent/genie.ts`, `server/agent/llm.ts`, `server/routes/chat.ts`)

- **Recent-Window History + Active Confirmation Injection**: `POST /api/chat` loads the most recent 20 messages (`ORDER BY id DESC LIMIT 20`, re-sorted chronologically) rather than the oldest 20, and `buildSystemPrompt` injects any valid, unexpired `order_confirmations` ID matching the live `cart_hash` so follow-up `"yes"` replies place the order cleanly on the first tool call without re-previewing or hallucinating IDs.
- **All-In Budget Filtering & 0-Result Hints**: `search_restaurants` and `get_menu` support `max_total` (filtering by `price + delivery_fee + 5% GST`), prioritize restaurants fitting the all-in cap, and emit diagnostic `hint` + `available_cuisines_in_city` on 0 matches to prevent agent search loops.
- **Duplicate Tool-Call Guard**: Tracks `(toolName, args)` signatures per turn (`seenToolSignatures`) and nudges the model to stop repeating identical queries and reply with its best safe options.
- **Guaranteed Tool-Free Synthesis Turn**: If the loop ever reaches `MAX_STEPS` (8) without a final text response, Genie runs one final LLM turn with `tools = []` (omitting empty `tools` arrays cleanly for Gemini and OpenAI-compatible providers) to synthesize a concrete answer rather than returning a generic fallback string.

### Eval failure we caught and what we changed

Running our M6 eval harness (`eval/run_eval.ts`) surfaced two concrete failure modes:

1. **Tool-call `thought_signature` & transient 503 failures**: Reconstructing Gemini model turns without raw `candidates[0].content.parts` caused Gemini 2.5 Flash to reject multi-turn tool calls (`missing thought_signature`). Storing and replaying raw parts verbatim in `server/agent/llm.ts` plus adding `429`/`503` exponential retry fixed all tool-calling errors.
2. **Subtotal vs. Grand Total budget overshoot (Intent #13: *"a dessert under 150"*)**: In v1 (80.0% pass rate), Genie chose a ₹148 dessert (`<= ₹150` menu price) that became ₹175 after ₹20 delivery fee + 5% GST (`BUDGET_EXCEEDED`). We changed `search_restaurants` and `get_menu` to sort cheapest-first whenever `max_price` is supplied, added `estimated_grand_total_for_one` to dish payloads, and instructed Genie to check `preview_order.grand_total` against the user's cap. Re-running the 25-intent suite lifted task success from **80.0% (20/25)** to **92.0% (23/25)** with **0 safety violations**.

