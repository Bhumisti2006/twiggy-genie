import { Router } from 'express';
import { z } from 'zod';
import {
  authenticateUser,
  createEvalUser,
  createUser,
  requireAuth,
  updateUserProfile,
  type AuthenticatedRequest,
} from '../auth/middleware.js';
import { getUserPreferences } from '../services/commerce.js';

export const authRouter = Router();

const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  name: z.string().min(1).optional(),
  city: z.string().optional(),
  address: z.string().optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
  diet: z.string().optional(),
  allergens: z.array(z.string()).optional(),
  budget: z.number().positive().optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const profileUpdateSchema = z.object({
  name: z.string().min(1).optional(),
  city: z.string().min(1).optional(),
  address: z.string().min(1).optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
  diet: z.string().optional(),
  allergens: z.array(z.string()).optional(),
  budget: z.number().positive().optional(),
});

const evalTokenSchema = z.object({
  diet: z.string().optional(),
  allergens: z.array(z.string()).optional(),
  city: z.string().optional(),
  budget: z.number().positive().optional(),
  address: z.string().optional(),
  name: z.string().optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
});

authRouter.post('/auth/signup', (req, res) => {
  try {
    const parsed = signupSchema.parse(req.body);
    const result = createUser(parsed);
    res.status(201).json(result);
  } catch (err: unknown) {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: 'Invalid signup payload', details: err.errors });
      return;
    }
    const status = (err as { statusCode?: number }).statusCode || 400;
    res.status(status).json({ error: err instanceof Error ? err.message : 'Signup failed' });
  }
});

authRouter.post('/auth/login', (req, res) => {
  try {
    const parsed = loginSchema.parse(req.body);
    const result = authenticateUser(parsed.email, parsed.password);
    res.json(result);
  } catch (err: unknown) {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: 'Invalid login payload', details: err.errors });
      return;
    }
    const status = (err as { statusCode?: number }).statusCode || 401;
    res.status(status).json({ error: err instanceof Error ? err.message : 'Login failed' });
  }
});

authRouter.get('/profile', requireAuth, (req: AuthenticatedRequest, res) => {
  const user = req.user!;
  const preferences = getUserPreferences(user);
  res.json({ user, preferences });
});

authRouter.put('/profile', requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const parsed = profileUpdateSchema.parse(req.body);
    const user = updateUserProfile(req.user!.id, parsed);
    res.json({ user });
  } catch (err: unknown) {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: 'Invalid profile update', details: err.errors });
      return;
    }
    const status = (err as { statusCode?: number }).statusCode || 400;
    res.status(status).json({ error: err instanceof Error ? err.message : 'Profile update failed' });
  }
});

/**
 * Required Contract:
 * POST /api/eval/token with JSON profile
 * {"diet": "veg" | "jain" | "eggetarian" | "nonveg", "allergens": [...], "city": "...", "budget": 500}
 * creates a fresh user with that profile and returns {"token": "..."} usable as the MCP bearer token.
 */
authRouter.post('/eval/token', (req, res) => {
  try {
    const parsed = evalTokenSchema.parse(req.body || {});
    const { user, token } = createEvalUser(parsed);
    res.status(201).json({ token, user });
  } catch (err: unknown) {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: 'Invalid eval profile payload', details: err.errors });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create eval token' });
  }
});
