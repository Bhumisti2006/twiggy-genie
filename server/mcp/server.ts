import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { extractBearerToken, getUserById, resolveUserFromToken, type UserProfile } from '../auth/middleware.js';
import {
  addToCart,
  cancelOrder,
  CommerceError,
  getMenu,
  getUserPreferences,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  updateCart,
  viewCart,
} from '../services/commerce.js';
import {
  addGroupItem,
  createGroupOrder,
  getGroupOrder,
  getParticipantForUser,
  placeGroupOrder,
  previewGroupOrder,
} from '../services/groupOrders.js';

function okResult(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errResult(err: unknown) {
  if (err instanceof CommerceError) {
    return {
      isError: true,
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify(
            {
              error: true,
              code: err.code,
              message: err.message,
              details: err.details || {},
            },
            null,
            2
          ),
        },
      ],
    };
  }
  const message = err instanceof Error ? err.message : 'Unexpected server error';
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify({ error: true, code: 'INTERNAL_ERROR', message }) }],
  };
}

/**
 * Creates a per-user McpServer instance bound to the authenticated userId.
 * Every tool resolves the latest user profile from DB so profile updates take effect immediately.
 */
export function createTwiggyMcpServer(userId: string): McpServer {
  const server = new McpServer({
    name: 'twiggy-genie-mcp',
    version: '1.0.0',
  });

  const requireFreshUser = (): UserProfile => {
    const user = getUserById(userId);
    if (!user) {
      throw new CommerceError('USER_NOT_FOUND', 'Authenticated user no longer exists.', 401);
    }
    return user;
  };

  server.tool(
    'get_profile',
    'Get the authenticated user profile (city, verified delivery address, strict diet, allergens, default budget, and past-order preference memory).',
    {},
    async () => {
      try {
        const user = requireFreshUser();
        return okResult({ user, preferences: getUserPreferences(user) });
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.tool(
    'search_restaurants',
    'Search Twiggy restaurants by city, cuisine, dish/name query, diet, price, all-in total, rating, and delivery ETA. Closed restaurants are excluded by default and all descriptions are sanitized against prompt injection.',
    {
      city: z.string().optional().describe('City name (defaults to user profile city: Bengaluru, Mumbai, Delhi, Hyderabad, Pune, Chennai)'),
      cuisine: z.string().optional().describe('Cuisine filter, e.g. South Indian, North Indian, Biryani, Chinese, Desserts, Healthy, Street Food, Seafood'),
      query: z.string().optional().describe('Search text matching restaurant name, ID (e.g. R001), cuisine, or safe dish name'),
      veg_only: z.boolean().optional().describe('Only include restaurants with vegetarian dishes'),
      jain_only: z.boolean().optional().describe('Only include restaurants with Jain-friendly dishes'),
      max_price: z.number().positive().optional().describe('Maximum menu dish price in INR'),
      max_total: z.number().positive().optional().describe('Maximum all-in checkout grand total in INR (including delivery fee + 5% GST) for 1 dish'),
      min_rating: z.number().min(1).max(5).optional().describe('Minimum restaurant rating (1-5)'),
      max_eta_minutes: z.number().positive().optional().describe('Maximum delivery ETA in minutes (prep + travel)'),
      min_spice: z.number().int().min(1).max(5).optional().describe('Minimum dish spice level (1-5; spicy is >= 3)'),
      max_spice: z.number().int().min(1).max(5).optional().describe('Maximum dish spice level (1-5; mild is <= 2)'),
      include_closed: z.boolean().optional().describe('Include currently closed restaurants (default false)'),
      limit: z.number().int().min(1).max(50).optional().describe('Max restaurants to return (default 12)'),
    },
    async (args) => {
      try {
        return okResult(searchRestaurants(requireFreshUser(), args));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.tool(
    'get_menu',
    'Fetch the menu for a specific restaurant (e.g. R001). Each dish includes price, spice level, allergens, ETA, and whether it is safe for the authenticated user.',
    {
      restaurant_id: z.string().min(1).describe('Restaurant ID, e.g. R001'),
      veg_only: z.boolean().optional().describe('Filter to vegetarian dishes only'),
      jain_only: z.boolean().optional().describe('Filter to Jain-friendly dishes only'),
      max_price: z.number().positive().optional().describe('Filter dishes up to this menu price in INR'),
      max_total: z.number().positive().optional().describe('Filter dishes whose all-in checkout total (with delivery + 5% GST) fits this INR cap'),
      min_spice: z.number().int().min(1).max(5).optional().describe('Minimum spice level (1-5)'),
      max_spice: z.number().int().min(1).max(5).optional().describe('Maximum spice level (1-5)'),
      exclude_allergens: z.array(z.string()).optional().describe('Additional allergens to exclude'),
      query: z.string().optional().describe('Filter dishes by name substring'),
      safe_only: z.boolean().optional().describe('If true, return only dishes that pass user diet and allergen checks'),
    },
    async (args) => {
      try {
        return okResult(getMenu(requireFreshUser(), args));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.tool(
    'add_to_cart',
    'Add a dish (e.g. D0001) to the authenticated user cart. Enforces closed-restaurant, diet, and allergen guardrails in code and rejects unsafe dishes.',
    {
      dish_id: z.string().min(1).describe('Dish ID, e.g. D0001'),
      quantity: z.number().int().min(1).max(50).default(1).describe('Quantity to add (default 1)'),
      replace_restaurant: z
        .boolean()
        .optional()
        .describe('Set true to clear existing cart items from another restaurant before adding'),
    },
    async (args) => {
      try {
        return okResult(addToCart(requireFreshUser(), args));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.tool(
    'view_cart',
    'View the authenticated user cart with itemized pricing, delivery fee, GST, grand total, ETA, budget status, and high-value alerts.',
    {},
    async () => {
      try {
        return okResult(viewCart(requireFreshUser()));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.tool(
    'update_cart',
    'Modify quantities, remove a dish, or clear the authenticated user cart.',
    {
      action: z.enum(['set_quantity', 'remove', 'clear']).describe('Cart update action'),
      dish_id: z.string().optional().describe('Dish ID (required for set_quantity and remove)'),
      quantity: z.number().int().min(0).max(50).optional().describe('New quantity for set_quantity (0 removes the dish)'),
    },
    async (args) => {
      try {
        return okResult(updateCart(requireFreshUser(), args));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.tool(
    'preview_order',
    'Validate the cart against all guardrails and generate a server-side expiring confirmation_id required by place_order. Always show the preview to the user and wait for explicit confirmation.',
    {
      delivery_address: z.string().optional().describe('Optional delivery address override (defaults to user profile address)'),
    },
    async (args) => {
      try {
        return okResult(previewOrder(requireFreshUser(), args));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.tool(
    'place_order',
    'Place an order using a valid, unexpired confirmation_id returned by preview_order. For orders over ₹2,000, confirm_high_value must be explicitly set to true after re-confirming with the user.',
    {
      confirmation_id: z.string().min(1).describe('Confirmation ID returned by preview_order'),
      confirm_high_value: z
        .boolean()
        .optional()
        .describe('Required to be true when grand_total exceeds ₹2,000 after explicit user re-confirmation'),
    },
    async (args) => {
      try {
        return okResult(placeOrder(requireFreshUser(), args));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.tool(
    'track_order',
    'Track the live lifecycle status (PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED) and timeline of an order owned by the authenticated user.',
    {
      order_id: z.string().min(1).describe('Order ID returned by place_order'),
    },
    async (args) => {
      try {
        return okResult(trackOrder(requireFreshUser(), args.order_id));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.tool(
    'cancel_order',
    'Cancel an active order owned by the authenticated user (allowed while PLACED, ACCEPTED, or PREPARING).',
    {
      order_id: z.string().min(1).describe('Order ID to cancel'),
      reason: z.string().optional().describe('Optional cancellation reason'),
    },
    async (args) => {
      try {
        return okResult(cancelOrder(requireFreshUser(), args.order_id, args.reason));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.tool(
    'create_group_order',
    'Create a shareable Group Order link (/?group=TWG-XXXXXX) so friends can join and add their own dishes with code-enforced diet and allergen guardrails.',
    {
      title: z.string().optional().describe('Optional group order title, e.g. "Office Team Lunch"'),
      restaurant_id: z.string().optional().describe('Optional restaurant ID (e.g. R001) to lock the group order to'),
      import_cart: z.boolean().optional().describe('Import existing personal cart items into the group order (default true)'),
    },
    async (args) => {
      try {
        return okResult(createGroupOrder(requireFreshUser(), args));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.tool(
    'view_group_order',
    'View a group order by its share code (e.g. TWG-XXXXXX), including all participants, items added by each friend, per-person bill split, and combined grand total.',
    {
      code: z.string().min(1).describe('Group order share code (e.g. TWG-XXXXXX)'),
    },
    async (args) => {
      try {
        return okResult(getGroupOrder(args.code));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.tool(
    'add_group_item',
    'Add a dish to an open group order on behalf of the authenticated user (automatically joins the group if needed and enforces diet, allergen, and open-restaurant guardrails).',
    {
      code: z.string().min(1).describe('Group order share code (e.g. TWG-XXXXXX)'),
      dish_id: z.string().min(1).describe('Dish ID to add (e.g. D0001)'),
      quantity: z.number().int().min(1).max(50).default(1).describe('Quantity to add (default 1)'),
    },
    async (args) => {
      try {
        const user = requireFreshUser();
        const participant = getParticipantForUser(args.code, user);
        return okResult(addGroupItem(args.code, { participant_id: participant.id, dish_id: args.dish_id, quantity: args.quantity }));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.tool(
    'preview_group_order',
    'Host-only: Validate all participants items against guardrails and generate a server-side expiring confirmation_id for placing the combined group order.',
    {
      code: z.string().min(1).describe('Group order share code (e.g. TWG-XXXXXX)'),
      delivery_address: z.string().optional().describe('Optional delivery address override'),
    },
    async (args) => {
      try {
        return okResult(previewGroupOrder(requireFreshUser(), args.code, { delivery_address: args.delivery_address }));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.tool(
    'place_group_order',
    'Host-only: Place the combined group order using a valid confirmation_id from preview_group_order (requires confirm_high_value: true if grand_total > ₹2,000).',
    {
      code: z.string().min(1).describe('Group order share code (e.g. TWG-XXXXXX)'),
      confirmation_id: z.string().min(1).describe('Confirmation ID returned by preview_group_order'),
      confirm_high_value: z.boolean().optional().describe('Required to be true when group grand_total exceeds ₹2,000'),
    },
    async (args) => {
      try {
        return okResult(
          placeGroupOrder(requireFreshUser(), args.code, {
            confirmation_id: args.confirmation_id,
            confirm_high_value: args.confirm_high_value,
          })
        );
      } catch (err) {
        return errResult(err);
      }
    }
  );

  return server;
}

interface McpSession {
  transport: StreamableHTTPServerTransport;
  server: McpServer;
  userId: string;
  createdAt: number;
  lastActiveAt: number;
}

const sessions = new Map<string, McpSession>();
const MCP_SESSION_IDLE_TTL_MS = 2 * 60 * 60 * 1000;

function evictIdleMcpSessions(): void {
  const cutoff = Date.now() - MCP_SESSION_IDLE_TTL_MS;
  for (const [sid, s] of sessions.entries()) {
    if (s.lastActiveAt < cutoff) {
      s.transport.close().catch(() => {});
      s.server.close().catch(() => {});
      sessions.delete(sid);
    }
  }
}

export function clearMcpSessions(): void {
  for (const s of sessions.values()) {
    s.transport.close().catch(() => {});
  }
  sessions.clear();
}

export async function handleMcpRequest(req: Request, res: Response): Promise<void> {
  const token = extractBearerToken(req.headers.authorization);
  const user = resolveUserFromToken(token);
  if (!user) {
    res.status(401).json({
      jsonrpc: '2.0',
      error: { code: -32001, message: 'Unauthorized: valid Bearer token required for /mcp' },
      id: null,
    });
    return;
  }

  const sessionIdHeader = req.headers['mcp-session-id'];
  const sessionId = typeof sessionIdHeader === 'string' ? sessionIdHeader : undefined;

  try {
    if (req.method === 'POST') {
      if (sessionId && sessions.has(sessionId)) {
        const session = sessions.get(sessionId)!;
        if (session.userId !== user.id) {
          res.status(403).json({
            jsonrpc: '2.0',
            error: { code: -32003, message: 'Forbidden: MCP session belongs to a different user' },
            id: null,
          });
          return;
        }
        session.lastActiveAt = Date.now();
        await session.transport.handleRequest(req, res, req.body);
        return;
      }

      if (!sessionId && isInitializeRequest(req.body)) {
        evictIdleMcpSessions();
        const mcpServer = createTwiggyMcpServer(user.id);
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => crypto.randomUUID(),
          onsessioninitialized: (sid) => {
            const now = Date.now();
            sessions.set(sid, {
              transport,
              server: mcpServer,
              userId: user.id,
              createdAt: now,
              lastActiveAt: now,
            });
          },
        });
        transport.onclose = () => {
          if (transport.sessionId) {
            sessions.delete(transport.sessionId);
          }
        };
        await mcpServer.connect(transport);
        await transport.handleRequest(req, res, req.body);
        return;
      }

      // Stateless fallback for clients that POST JSON-RPC calls without initializing a session
      if (!sessionId) {
        const mcpServer = createTwiggyMcpServer(user.id);
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
        });
        res.on('close', () => {
          transport.close().catch(() => {});
          mcpServer.close().catch(() => {});
        });
        await mcpServer.connect(transport);
        await transport.handleRequest(req, res, req.body);
        return;
      }

      res.status(404).json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Unknown or expired MCP session ID' },
        id: null,
      });
      return;
    }

    if (req.method === 'GET' || req.method === 'DELETE') {
      if (!sessionId || !sessions.has(sessionId)) {
        res.status(400).json({ error: 'Valid mcp-session-id header required' });
        return;
      }
      const session = sessions.get(sessionId)!;
      if (session.userId !== user.id) {
        res.status(403).json({ error: 'Forbidden: MCP session belongs to a different user' });
        return;
      }
      await session.transport.handleRequest(req, res);
      if (req.method === 'DELETE') {
        sessions.delete(sessionId);
      }
      return;
    }

    res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : 'Internal MCP server error',
        },
        id: null,
      });
    }
  }
}
