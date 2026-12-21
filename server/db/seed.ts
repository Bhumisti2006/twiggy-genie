import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { CONFIG } from '../config.js';
import { getDb } from './database.js';

export interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export function seedDatabase(db: DatabaseSync = getDb(), force = false): { restaurants: number; dishes: number } {
  const existingRow = db.prepare('SELECT COUNT(*) as count FROM restaurants').get() as { count: number };
  if (existingRow.count > 0 && !force) {
    const dishRow = db.prepare('SELECT COUNT(*) as count FROM dishes').get() as { count: number };
    return { restaurants: existingRow.count, dishes: dishRow.count };
  }

  const restaurantsPath = path.join(CONFIG.datasetDir, 'restaurants.json');
  const dishesPath = path.join(CONFIG.datasetDir, 'dishes.json');

  if (!fs.existsSync(restaurantsPath) || !fs.existsSync(dishesPath)) {
    throw new Error(`Dataset files not found in ${CONFIG.datasetDir}`);
  }

  const restaurants = JSON.parse(fs.readFileSync(restaurantsPath, 'utf8')) as RawRestaurant[];
  const dishes = JSON.parse(fs.readFileSync(dishesPath, 'utf8')) as RawDish[];

  const insertRestaurant = db.prepare(`
    INSERT OR REPLACE INTO restaurants
      (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertDish = db.prepare(`
    INSERT OR REPLACE INTO dishes
      (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  db.exec('BEGIN TRANSACTION;');
  try {
    for (const r of restaurants) {
      insertRestaurant.run(
        r.id,
        r.name,
        r.city,
        r.cuisine,
        r.description,
        r.lat,
        r.lng,
        r.rating,
        r.open_hours,
        r.is_open ? 1 : 0,
        r.price_band
      );
    }

    for (const d of dishes) {
      insertDish.run(
        d.id,
        d.restaurant_id,
        d.name,
        d.veg_type,
        d.jain_friendly ? 1 : 0,
        d.spice_level,
        JSON.stringify(d.allergens || []),
        d.price,
        d.prep_minutes,
        d.rating
      );
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return { restaurants: restaurants.length, dishes: dishes.length };
}

// Allow running directly via `npm run seed`
const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (isDirectRun) {
  const result = seedDatabase(getDb(), true);
  console.log(`Seeded Twiggy DB: ${result.restaurants} restaurants, ${result.dishes} dishes.`);
}
