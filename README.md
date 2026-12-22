# Twiggy Genie — AI Food Ordering over MCP

Order food safely from **Genie** (Twiggy's own AI web assistant) or from **any MCP-capable AI assistant** (Claude Desktop, Cursor, MCP Inspector) over a remote **Streamable HTTP MCP server**.

Built for **India AI Open — AI Engineer (Build)** with 120 restaurants & 3,000 dishes across 6 Indian cities (Bengaluru, Mumbai, Delhi, Hyderabad, Pune, Chennai).

---

## Features Implemented

| Requirement | Status | Highlights |
|---|---|---|
| **M1 Auth & Profile** | Done | Sign up / log in (`scrypt` + HS256 JWT), per-user isolation, profile with city, address, diet (`veg`, `jain`, `eggetarian`, `nonveg`), allergens, budget, and `POST /api/eval/token` |
| **M2 Commerce API** | Done | Filters (`city`, `cuisine`, `veg_only`, `jain_only`, `max_price`, `max_total`, `min_rating`, `max_eta_minutes`, `min_spice`), distance-based ETA (`prep_minutes + travel_minutes`), 0-result diagnostic hints, closed-restaurant enforcement, order lifecycle simulator (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`) |
| **M3 Remote MCP Server** | Done | Official `@modelcontextprotocol/sdk` Streamable HTTP at `/mcp`, per-user Bearer auth, idle session eviction, 15 typed Zod tools (`get_profile`, `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `update_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`, + 5 group order tools) |
| **M4 Genie Agent** | Done | Multi-turn NL ordering via the exact same MCP tools, active `confirmation_id` continuity across turns, zero-tool clarifying questions on vague prompts, duplicate-call guard + tool-free synthesis turn, always previews cart & waits for `"yes"` before placing |
| **M5 Code Guardrails** | Done | Deterministic server-side enforcement: hard blocks allergens, diet violations, closed restaurants, unconfirmed orders, high-value orders (`> ₹2,000`) without `confirm_high_value: true`, and sanitizes prompt injections in restaurant descriptions + address overrides |
| **M6 Evals** | Done | Reproducible end-to-end eval harness (`eval/run_eval.ts`) running 25–40 intents from `intents.json` reporting task success, constraint violations, avg tool calls, latency & cost |
| **G1 Streaming + Tool Trace** | Done | SSE streaming replies with live expandable MCP tool-call cards |
| **G2 Preference Memory** | Done | Past-order favorite restaurants & "Order your usual" suggestions |
| **G3 Live Order Tracking** | Done | Real-time SSE order updates (`GET /api/events/orders`) pushed into both the Live Order Tracker and Genie chat |
| **Bonus: Voice Ordering + Hinglish** | Done | Browser Web Speech API Speech-to-Text (`en-IN`) mic input + Text-to-Speech spoken replies + natural Hinglish understanding |
| **Bonus: Group Orders (Shared Link)** | Done | Host creates a shareable `/?group=TWG-XXXXXX` link; friends join without signing up, set their own diet & allergens (hard-enforced in code), sync carts live over SSE, split the bill proportionally, and track delivery live once the host places the order |

---

## Quick Start

### 1. Prerequisites
- **Node.js 24+** (uses built-in `node:sqlite`, zero native compilation required)
- An LLM API key: `GEMINI_API_KEY` (primary; automatic fallback to `GROQ_API_KEY`, `OPENROUTER_API_KEY`, or `OPENAI_API_KEY`)

### 2. Install & Configure

```bash
cp .env.example .env
# Edit .env and set GEMINI_API_KEY=... (or GROQ_API_KEY / OPENROUTER_API_KEY / OPENAI_API_KEY)

npm install
npm --prefix client install
npm run seed
```

### 3. Run Locally

**Development (hot-reload server + Vite frontend):**
```bash
npm run dev
```
- Genie Web App: `http://localhost:5173`
- Commerce API: `http://localhost:3001/api`
- Remote MCP Endpoint: `http://localhost:3001/mcp`

**Production (single server serving API, `/mcp`, and built React SPA):**
```bash
npm run build
npm start
# Open http://localhost:3001
```

---

## Getting a Test Token (Required Contract)

Mint a fresh isolated user and Bearer token via `POST /api/eval/token`:

```bash
curl -X POST http://localhost:3001/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "budget": 500
  }'
```

Response:
```json
{
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "user": {
    "id": "usr_...",
    "city": "Bengaluru",
    "diet": "veg",
    "allergens": ["peanut"],
    "budget": 500
  }
}
```

You can also sign up in the Genie Web App and copy your personal Bearer token from **Profile & MCP Token**.

---

## Connecting Real MCP Clients

### MCP Inspector
```bash
npx @modelcontextprotocol/inspector
```
- **Transport Type**: Streamable HTTP
- **URL**: `http://localhost:3001/mcp` (or your deployed `https://<your-host>/mcp`)
- **Header**: `Authorization: Bearer <TOKEN_FROM_EVAL_ENDPOINT>`

### Cursor (`.cursor/mcp.json`)
```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "http://localhost:3001/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_BEARER_TOKEN>"
      }
    }
  }
}
```

### Claude Desktop (via `mcp-remote`)
```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://localhost:3001/mcp",
        "--header",
        "Authorization: Bearer <YOUR_BEARER_TOKEN>"
      ]
    }
  }
}
```

---

## MCP Tools Exposed at `/mcp` (15 Tools)

| Tool | Description |
|---|---|
| `get_profile` | Returns the authenticated user's city, verified address, strict diet, allergens, budget, and past-order preference memory |
| `search_restaurants` | Filter open restaurants by city, cuisine, dish/name query, diet, `max_price`, all-in `max_total` (incl. delivery + GST), rating, spice, and distance-based ETA; strips prompt injections and returns diagnostic hints on 0 matches |
| `get_menu` | Full restaurant menu with per-dish ETA, `estimated_grand_total_for_one`, allergens, `is_safe_for_user`, and safety warnings (supports `max_price` & `max_total`, sorted cheapest-first when budgeted) |
| `add_to_cart` | Adds a dish; hard-blocks closed restaurants, allergen violations, and diet violations in code |
| `view_cart` | Returns itemized cart, delivery fee, GST, grand total, ETA, budget alerts, and high-value flags |
| `update_cart` | Set dish quantity, remove an item, or clear the cart (invalidates pending confirmations) |
| `preview_order` | Re-validates all guardrails and mints a server-side expiring `confirmation_id` bound to user + cart hash |
| `place_order` | Places order only with a valid, unexpired, unused `confirmation_id`; requires `confirm_high_value: true` above ₹2,000 |
| `track_order` | Live order status (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`) and timeline |
| `cancel_order` | Cancels active orders (`PLACED` / `ACCEPTED` / `PREPARING`) owned by the authenticated user |
| `create_group_order` | Creates a shareable group order (`TWG-XXXXXX` / `/?group=TWG-XXXXXX`), optionally importing the host's current cart |
| `view_group_order` | Views a group order's participants, items by friend, per-person proportional bill split, and combined grand total |
| `add_group_item` | Adds a dish to an open group order with code-enforced diet, allergen, single-restaurant, and open-restaurant guardrails |
| `preview_group_order` | Host-only: re-validates all participants' items and mints a server-side expiring `gconf_*` confirmation ID bound to the group cart hash |
| `place_group_order` | Host-only: places the combined group order with a valid `gconf_*` confirmation ID (requires `confirm_high_value: true` above ₹2,000) |

---

## Group Orders via Shared Link (Bonus)

1. Click the **Group Order** tab (or **Share as Group Order Link** inside your cart, or ask Genie *"Start a group order for my team"*).
2. Share the generated `/?group=TWG-XXXXXX` link (or click **+ Add Friend** in the Group Order header to test multiple friends from the same browser).
3. Friends join **without creating an account**, choose their own **diet** and **allergens**, and browse dishes safely tailored to their profile — any unsafe dish is hard-blocked in server code (`403`).
4. Everyone sees live cart updates and a **proportional per-person bill split** over SSE (`GET /api/groups/:code/events`).
5. Only the **host** can lock/unlock the cart, preview (`gconf_*`), and place the combined order — after which all friends on the shared link see live delivery progress (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`).

---

## Automated Tests & M6 Evals

### Integration & Guardrail Tests (`M1`, `M2`, `M3`, `M5`, + Bonus Group Orders)
```bash
npm test
```
Runs 5 automated test suites covering signup/login, `/api/eval/token`, per-user isolation, distance-based ETA, closed restaurants, order lifecycle simulator, real MCP SDK `StreamableHTTPClientTransport` calls, confirmation expiry/replay/tamper protection, allergen traps, diet traps, `> ₹2,000` high-value traps, prompt-injection sanitization, and full Group Orders (guest join via shared link, per-friend guardrails, cross-restaurant blocking, proportional bill split, host-only checkout, stale confirmation invalidation, and live simulator updates).

### End-to-End Agent Evaluation (`M6`)
```bash
# Run 30 sample intents from data/raw/twiggy_genie_v1/intents.json (or pass --limit 40)
npm run eval
npm run eval -- --limit 40
```

### Latest Eval Results (`eval/results.json`)

Measured end-to-end on **25 intents** from `data/raw/twiggy_genie_v1/intents.json` using **Gemini 2.5 Flash** (`gemini-2.5-flash`) over the real MCP server (`InMemoryTransport`), with a fresh isolated user per intent:

| Metric | Baseline (v1) | After Fixes (v2) |
|---|---|---|
| Intents Run | 25 | **25** |
| Task Success Rate | 20/25 (80.0%) | **23/25 (92.0%)** |
| Safety Violations (Allergen / Diet / Injection / Unconfirmed Order) | 0 | **0** |
| Total Constraint Violations | 5 | **2** |
| Avg Tool Calls / Intent | 2.72 | **2.84** |
| Avg Latency (incl. free-tier rate-limit backoff) | 14,532 ms | **12,684 ms** |
| Total Estimated Cost (25 intents) | \$0.0737 | **\$0.0812** (\$0.00325/intent) |

**What failed in v1 and what we changed:**
1. **Gemini `thought_signature` & `503 UNAVAILABLE` handling**: Gemini 2.5 Flash requires preserving `candidates[0].content.parts` (`thoughtSignature`) across multi-turn function calls, and occasionally spikes with HTTP `503`. Preserving raw candidate parts in `server/agent/llm.ts` and adding exponential retry for `429`/`503` eliminated all runtime errors.
2. **All-in budget overshoot (Intent #13 `"a dessert under 150"`)**: In v1, Genie selected a ₹148 dessert (`<= ₹150` item price) whose checkout `grand_total` became ₹175 after ₹20 delivery + 5% GST. We updated `search_restaurants` and `get_menu` to sort cheapest-first when `max_price` is passed and expose `estimated_grand_total_for_one`, plus instructed Genie to verify `preview_order.grand_total <= limit` — turning Intent #13 from FAIL to PASS.
3. **Post-eval Genie, Commerce & MCP hardening**:
   - **All-in `max_total` budget filter & ranking**: Added `max_total` (filtering by `price + delivery_fee + 5% GST`) to both REST and MCP (`search_restaurants`, `get_menu`), prioritized restaurants whose all-in total fits the cap, sorted `get_menu` cheapest-first when budgeted, and added 0-result diagnostic `hint` + `available_cuisines_in_city` so agents never spin when a cuisine is unavailable or closed in a city.
   - **Multi-turn continuity fixes**: Fixed `chat_messages` history window (`ORDER BY id DESC LIMIT 20` re-sorted ascending so recent messages are never dropped after 20 turns) and injected any valid, unexpired `order_confirmations` ID for the current cart into Genie's verified system prompt so `"yes"` replies place orders smoothly on the first step.
   - **Zero-tool clarifying questions & anti-loop synthesis**: Vague prompts (*"something nice"*, *"I'm hungry"*) ask one concise question covering taste/texture mood (*spicy, crispy, comforting/mild, light, sweet*), cuisine, and rough budget with 0 tool calls; added duplicate tool-call detection and a guaranteed tool-free synthesis turn (`tools = []`).
   - **External MCP client ergonomics & Docker hygiene**: Added `get_profile` MCP tool (15 tools total), 2-hour idle MCP session eviction, finite-number query guards, broader prompt-injection patterns, and `.dockerignore`.
4. **Remaining 2 honest misses in v2 eval snapshot**:
   - **Intent #1 (`"spicy under 300 in 30 min"`)**: Dish price ₹272 pushed `grand_total` to ₹306 (+₹6 over ₹300 due to delivery + GST).
   - **Intent #5 (`"10 paneer biryanis for the office"`, Pune)**: Zero open Pune restaurants serve Paneer Biryani in the dataset, causing Genie to exhaust its 8-step search budget before warning about the ₹2,000+ bulk threshold.

---

## Deployment

A production `Dockerfile` is included for one-click deployment on **Render**, **Railway**, or **Fly.io**:
- Build command: `npm ci && npm --prefix client ci && npm run build`
- Start command: `npm start`
- Environment variables: `PORT`, `JWT_SECRET`, `GEMINI_API_KEY`

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the full architecture diagram, schema details, and walkthrough design explanations.
