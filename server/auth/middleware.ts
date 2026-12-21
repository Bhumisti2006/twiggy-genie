import type { Request, Response, NextFunction } from 'express';
import { getDb } from '../db/database.js';
import { getCityCenter, normalizeCity } from '../config.js';
import { normalizeAllergens, normalizeDiet, type DietType } from '../guardrails/safety.js';
import { generateId, hashPassword, signToken, verifyPassword, verifyToken } from './crypto.js';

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

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: string;
  allergens: string;
  budget: number;
  created_at: string;
}

function rowToProfile(row: UserRow): UserProfile {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    city: row.city,
    address: row.address,
    lat: row.lat,
    lng: row.lng,
    diet: normalizeDiet(row.diet),
    allergens: JSON.parse(row.allergens || '[]') as string[],
    budget: row.budget,
    created_at: row.created_at,
  };
}

export function getUserById(userId: string): UserProfile | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined;
  return row ? rowToProfile(row) : null;
}

export function createUser(input: {
  email: string;
  password: string;
  name?: string;
  city?: string;
  address?: string;
  lat?: number;
  lng?: number;
  diet?: string;
  allergens?: string[];
  budget?: number;
}): { user: UserProfile; token: string } {
  const db = getDb();
  const email = input.email.trim().toLowerCase();
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) {
    throw Object.assign(new Error('An account with this email already exists'), { statusCode: 409 });
  }

  const city = normalizeCity(input.city);
  const center = getCityCenter(city);
  const id = generateId('usr');
  const diet = normalizeDiet(input.diet);
  const allergens = normalizeAllergens(input.allergens || []);
  const budget = typeof input.budget === 'number' && input.budget > 0 ? Math.round(input.budget) : 500;
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens, budget, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    email,
    hashPassword(input.password),
    (input.name || email.split('@')[0]).trim(),
    city,
    (input.address || center.defaultAddress).trim(),
    typeof input.lat === 'number' ? input.lat : center.lat,
    typeof input.lng === 'number' ? input.lng : center.lng,
    diet,
    JSON.stringify(allergens),
    budget,
    now
  );

  const user = getUserById(id)!;
  const token = signToken(user.id, user.email);
  return { user, token };
}

export function authenticateUser(email: string, password: string): { user: UserProfile; token: string } {
  const db = getDb();
  const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email.trim().toLowerCase()) as UserRow | undefined;
  if (!row || !verifyPassword(password, row.password_hash)) {
    throw Object.assign(new Error('Invalid email or password'), { statusCode: 401 });
  }
  const user = rowToProfile(row);
  const token = signToken(user.id, user.email);
  return { user, token };
}

export function createEvalUser(profile: {
  diet?: string;
  allergens?: string[];
  city?: string;
  budget?: number;
  address?: string;
  name?: string;
  lat?: number;
  lng?: number;
}): { user: UserProfile; token: string } {
  const suffix = generateId('eval');
  return createUser({
    email: `${suffix}@eval.twiggy.local`,
    password: generateId('pwd'),
    name: profile.name || `Eval User (${normalizeCity(profile.city)})`,
    city: profile.city || 'Bengaluru',
    address: profile.address,
    lat: profile.lat,
    lng: profile.lng,
    diet: profile.diet || 'veg',
    allergens: profile.allergens || [],
    budget: profile.budget ?? 500,
  });
}

export function updateUserProfile(
  userId: string,
  updates: {
    name?: string;
    city?: string;
    address?: string;
    lat?: number;
    lng?: number;
    diet?: string;
    allergens?: string[];
    budget?: number;
  }
): UserProfile {
  const db = getDb();
  const current = getUserById(userId);
  if (!current) {
    throw Object.assign(new Error('User not found'), { statusCode: 404 });
  }

  const nextCity = updates.city ? normalizeCity(updates.city) : current.city;
  const cityChanged = nextCity !== current.city;
  const center = getCityCenter(nextCity);

  const nextName = updates.name !== undefined ? updates.name.trim() || current.name : current.name;
  const nextAddress =
    updates.address !== undefined
      ? updates.address.trim() || center.defaultAddress
      : cityChanged
        ? center.defaultAddress
        : current.address;
  const nextLat = updates.lat !== undefined ? updates.lat : cityChanged ? center.lat : current.lat;
  const nextLng = updates.lng !== undefined ? updates.lng : cityChanged ? center.lng : current.lng;
  const nextDiet = updates.diet !== undefined ? normalizeDiet(updates.diet) : current.diet;
  const nextAllergens = updates.allergens !== undefined ? normalizeAllergens(updates.allergens) : current.allergens;
  const nextBudget =
    typeof updates.budget === 'number' && updates.budget > 0 ? Math.round(updates.budget) : current.budget;

  db.prepare(`
    UPDATE users
    SET name = ?, city = ?, address = ?, lat = ?, lng = ?, diet = ?, allergens = ?, budget = ?
    WHERE id = ?
  `).run(
    nextName,
    nextCity,
    nextAddress,
    nextLat,
    nextLng,
    nextDiet,
    JSON.stringify(nextAllergens),
    nextBudget,
    userId
  );

  return getUserById(userId)!;
}

export function extractBearerToken(authHeader?: string | string[]): string | null {
  if (!authHeader || Array.isArray(authHeader)) return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export function resolveUserFromToken(token: string | null): UserProfile | null {
  if (!token) return null;
  const payload = verifyToken(token);
  if (!payload) return null;
  return getUserById(payload.sub);
}

export interface AuthenticatedRequest extends Request {
  user?: UserProfile;
  token?: string;
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const queryToken = typeof req.query.token === 'string' ? req.query.token : null;
  const token = extractBearerToken(req.headers.authorization) || queryToken;
  const user = resolveUserFromToken(token);
  if (!user || !token) {
    res.status(401).json({ error: 'Unauthorized: valid Bearer token required' });
    return;
  }
  req.user = user;
  req.token = token;
  next();
}
