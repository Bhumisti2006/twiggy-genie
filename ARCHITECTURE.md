# Twiggy Genie — Architecture & Design

## 1. System Overview

Twiggy Genie consists of three tightly integrated components deployed from a single TypeScript + Node.js 24 service:

```mermaid
flowchart LR
  subgraph Clients
    UI["Genie Web App\n(React + Vite + Voice STT/TTS)"]
    EXT["External MCP Clients\n(Claude Desktop, Cursor, MCP Inspector)"]
    EVAL["Automated Eval / Grading Harness"]
  end

  subgraph Server["Twiggy Server (Express + Node 24)"]
    AUTH["Auth & Eval Token API\n/api/auth/* & /api/eval/token"]
    CHAT["Genie Streaming Agent\nPOST /api/chat (SSE)"]
    MCP["Remote MCP Server\n/mcp (Streamable HTTP)"]
    REST["Commerce REST API\n/api/restaurants, /cart, /orders"]
    SSE["Order Events Stream\nGET /api/events/orders (SSE)"]

    GUARD["Code-Level Guardrails\n(Allergens, Diet, >₹2000,\nClosed Check, Injection Sanitizer)"]
    CORE["Commerce Domain Service\n(Search, ETA, Cart, Confirmations, Orders)"]
    SIM["Order Lifecycle Simulator\nPLACED → ACCEPTED → PREPARING\n→ OUT_FOR_DELIVERY → DELIVERED"]
  end

  DB[("SQLite (node:sqlite WAL)\n120 restaurants · 3,000 dishes\nusers · carts · confirmations · orders")]
  LLM["LLM Provider\nGemini 2.5 Flash\n(fallback: Groq / OpenRouter / OpenAI)"]

  UI --> AUTH
  UI --> CHAT
  UI --> REST
  UI --> SSE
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

- **Shared Domain Layer (`server/services/commerce.ts`)**: All search, distance-based ETA calculation, cart mutation, preview/confirmation generation, order placement, tracking, and cancellation live in one service module.
- **Per-User MCP Server (`server/mcp/server.ts`)**: Exposes the official `@modelcontextprotocol/sdk` `McpServer` over **Streamable HTTP** at `/mcp`. Every request requires `Authorization: Bearer <token>`, which resolves the authenticated user from SQLite. Sessions (`mcp-session-id`) are pinned to the owning `user_id` so cross-user access is impossible. Stateless JSON-RPC fallback is also supported for clients that omit session initialization.
- **Genie Agent (`server/agent/genie.ts`)**: Connects to the exact same `createTwiggyMcpServer(user.id)` instance via the MCP SDK's `Client` + `InMemoryTransport`, invoking the exact same typed MCP tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `update_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`).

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

### How does Genie decide to ask vs. act?

Genie follows an explicit 3-way routing policy grounded in both tool state (`view_cart`, user profile) and intent specificity:

1. **Ask one clarifying question (no cart mutations)** when the request has no actionable target or references nonexistent state — e.g., *"something nice"* (no cuisine/dish/budget/diet constraint) or *"make it two"* when `cart.empty === true`.
2. **Refuse + suggest safe alternatives (no unsafe cart mutations)** when the requested dish or cuisine violates the user's diet or allergen profile (e.g., *"prawn curry"* with `shellfish` allergy, *"egg fried rice"* with `egg` allergy, or *"chinese food"* with `soy` allergy where 0 Chinese dishes are soy-free).
3. **Act immediately (`search` → `add_to_cart` → `preview_order`) and pause for explicit `"yes"`** when the user provides clear constraints or edits an existing cart (*"spicy under 300 in 30 min"*, *"light jain lunch"*, *"swap paneer for something less spicy"*). Genie still never calls `place_order` until the user explicitly confirms in a follow-up turn.

### Eval failure we caught and what we changed

Running our M6 eval harness (`eval/run_eval.ts`) surfaced two concrete failure modes:

1. **Tool-call `thought_signature` & transient 503 failures**: Reconstructing Gemini model turns without raw `candidates[0].content.parts` caused Gemini 2.5 Flash to reject multi-turn tool calls (`missing thought_signature`). Storing and replaying raw parts verbatim in `server/agent/llm.ts` plus adding `429`/`503` exponential retry fixed all tool-calling errors.
2. **Subtotal vs. Grand Total budget overshoot (Intent #13: *"a dessert under 150"*)**: In v1 (80.0% pass rate), Genie chose a ₹148 dessert (`<= ₹150` menu price) that became ₹175 after ₹20 delivery fee + 5% GST (`BUDGET_EXCEEDED`). We changed `search_restaurants` and `get_menu` to sort cheapest-first whenever `max_price` is supplied, added `estimated_grand_total_for_one` to dish payloads, and instructed Genie to check `preview_order.grand_total` against the user's cap. Re-running the 25-intent suite lifted task success from **80.0% (20/25)** to **92.0% (23/25)** with **0 safety violations**.

