import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CONFIG } from '../config.js';

let dbInstance: DatabaseSync | null = null;

export function getDb(customPath?: string): DatabaseSync {
  if (dbInstance && !customPath) {
    return dbInstance;
  }
  const dbPath = customPath || CONFIG.dbPath;
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  initSchema(db);
  if (!customPath) {
    dbInstance = db;
  }
  return db;
}

export function resetDbForTesting(db: DatabaseSync): void {
  dbInstance = db;
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

export function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      city TEXT NOT NULL DEFAULT 'Bengaluru',
      address TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      diet TEXT NOT NULL DEFAULT 'veg',
      allergens TEXT NOT NULL DEFAULT '[]',
      budget INTEGER NOT NULL DEFAULT 500,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS restaurants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      city TEXT NOT NULL,
      cuisine TEXT NOT NULL,
      description TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      rating REAL NOT NULL,
      open_hours TEXT NOT NULL,
      is_open INTEGER NOT NULL,
      price_band INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dishes (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      veg_type TEXT NOT NULL,
      jain_friendly INTEGER NOT NULL,
      spice_level INTEGER NOT NULL,
      allergens TEXT NOT NULL DEFAULT '[]',
      price INTEGER NOT NULL,
      prep_minutes INTEGER NOT NULL,
      rating REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cart_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
      dish_id TEXT NOT NULL REFERENCES dishes(id),
      quantity INTEGER NOT NULL CHECK(quantity > 0),
      added_at TEXT NOT NULL,
      UNIQUE(user_id, dish_id)
    );

    CREATE TABLE IF NOT EXISTS order_confirmations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      restaurant_id TEXT NOT NULL,
      cart_hash TEXT NOT NULL,
      delivery_address TEXT NOT NULL,
      subtotal INTEGER NOT NULL,
      delivery_fee INTEGER NOT NULL,
      taxes INTEGER NOT NULL,
      grand_total INTEGER NOT NULL,
      estimated_eta_minutes INTEGER NOT NULL,
      requires_high_value_confirm INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
      restaurant_name TEXT NOT NULL,
      confirmation_id TEXT UNIQUE NOT NULL,
      status TEXT NOT NULL,
      delivery_address TEXT NOT NULL,
      subtotal INTEGER NOT NULL,
      delivery_fee INTEGER NOT NULL,
      taxes INTEGER NOT NULL,
      grand_total INTEGER NOT NULL,
      estimated_eta_minutes INTEGER NOT NULL,
      items_json TEXT NOT NULL,
      timeline_json TEXT NOT NULL,
      cancel_reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      tool_calls_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS group_orders (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      host_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      city TEXT NOT NULL,
      restaurant_id TEXT REFERENCES restaurants(id),
      status TEXT NOT NULL DEFAULT 'OPEN',
      order_id TEXT REFERENCES orders(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS group_participants (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL REFERENCES group_orders(id) ON DELETE CASCADE,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      is_host INTEGER NOT NULL DEFAULT 0,
      diet TEXT NOT NULL DEFAULT 'veg',
      allergens TEXT NOT NULL DEFAULT '[]',
      joined_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS group_cart_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id TEXT NOT NULL REFERENCES group_orders(id) ON DELETE CASCADE,
      participant_id TEXT NOT NULL REFERENCES group_participants(id) ON DELETE CASCADE,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
      dish_id TEXT NOT NULL REFERENCES dishes(id),
      quantity INTEGER NOT NULL CHECK(quantity > 0),
      added_at TEXT NOT NULL,
      UNIQUE(group_id, participant_id, dish_id)
    );

    CREATE TABLE IF NOT EXISTS group_order_confirmations (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL REFERENCES group_orders(id) ON DELETE CASCADE,
      host_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      restaurant_id TEXT NOT NULL,
      cart_hash TEXT NOT NULL,
      delivery_address TEXT NOT NULL,
      subtotal INTEGER NOT NULL,
      delivery_fee INTEGER NOT NULL,
      taxes INTEGER NOT NULL,
      grand_total INTEGER NOT NULL,
      estimated_eta_minutes INTEGER NOT NULL,
      requires_high_value_confirm INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_restaurants_city ON restaurants(city);
    CREATE INDEX IF NOT EXISTS idx_restaurants_cuisine ON restaurants(cuisine);
    CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON dishes(restaurant_id);
    CREATE INDEX IF NOT EXISTS idx_dishes_veg_type ON dishes(veg_type);
    CREATE INDEX IF NOT EXISTS idx_dishes_price ON dishes(price);
    CREATE INDEX IF NOT EXISTS idx_cart_user ON cart_items(user_id);
    CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
    CREATE INDEX IF NOT EXISTS idx_confirmations_user ON order_confirmations(user_id);
    CREATE INDEX IF NOT EXISTS idx_chat_user_session ON chat_messages(user_id, session_id);
    CREATE INDEX IF NOT EXISTS idx_group_orders_code ON group_orders(code);
    CREATE INDEX IF NOT EXISTS idx_group_orders_host ON group_orders(host_user_id);
    CREATE INDEX IF NOT EXISTS idx_group_participants_group ON group_participants(group_id);
    CREATE INDEX IF NOT EXISTS idx_group_cart_group ON group_cart_items(group_id);
  `);
}
