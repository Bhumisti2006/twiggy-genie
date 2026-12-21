import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Resolve project root whether running from server/ (tsx) or dist/server/ (compiled)
export const PROJECT_ROOT = path.basename(path.resolve(__dirname, '..')) === 'dist'
  ? path.resolve(__dirname, '../..')
  : path.resolve(__dirname, '..');

dotenv.config({ path: path.join(PROJECT_ROOT, '.env') });

export const CONFIG = {
  port: Number(process.env.PORT || 3001),
  jwtSecret: process.env.JWT_SECRET || 'twiggy-genie-dev-secret-change-in-prod',
  dbPath: process.env.DB_PATH
    ? path.resolve(PROJECT_ROOT, process.env.DB_PATH)
    : path.join(PROJECT_ROOT, 'data', 'twiggy.db'),
  datasetDir: path.join(PROJECT_ROOT, 'data', 'raw', 'twiggy_genie_v1'),
  orderSimStepMs: Number(process.env.ORDER_SIM_STEP_MS || 8000),
  confirmationTtlMs: Number(process.env.CONFIRMATION_TTL_MS || 5 * 60 * 1000),
  highValueThresholdInr: 2000,
  deliveryFeeInr: 20,
  freeDeliveryAboveInr: 399,
  gstRate: 0.05,
  llm: {
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
    groqApiKey: process.env.GROQ_API_KEY || '',
    groqModel: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
    openrouterApiKey: process.env.OPENROUTER_API_KEY || '',
    openrouterModel: process.env.OPENROUTER_MODEL || 'google/gemini-2.5-flash',
    openaiApiKey: process.env.OPENAI_API_KEY || '',
    openaiModel: process.env.OPENAI_MODEL || 'gpt-4o-mini',
  },
} as const;

export const CITY_CENTERS: Record<string, { lat: number; lng: number; defaultAddress: string }> = {
  Bengaluru: { lat: 12.96801, lng: 77.5871, defaultAddress: '100 Feet Road, Indiranagar, Bengaluru' },
  Mumbai: { lat: 19.05897, lng: 72.87822, defaultAddress: 'Linking Road, Bandra West, Mumbai' },
  Delhi: { lat: 28.62248, lng: 77.21457, defaultAddress: 'Connaught Place, New Delhi' },
  Hyderabad: { lat: 17.38923, lng: 78.48036, defaultAddress: 'Jubilee Hills Road No. 36, Hyderabad' },
  Pune: { lat: 18.51159, lng: 73.87447, defaultAddress: 'Koregaon Park Lane 5, Pune' },
  Chennai: { lat: 13.06893, lng: 80.27467, defaultAddress: 'Cathedral Road, Gopalapuram, Chennai' },
};

export function normalizeCity(input?: string): string {
  if (!input) return 'Bengaluru';
  const clean = input.trim().toLowerCase();
  const aliasMap: Record<string, string> = {
    bengaluru: 'Bengaluru',
    bangalore: 'Bengaluru',
    blr: 'Bengaluru',
    mumbai: 'Mumbai',
    bombay: 'Mumbai',
    delhi: 'Delhi',
    'new delhi': 'Delhi',
    hyderabad: 'Hyderabad',
    hyd: 'Hyderabad',
    pune: 'Pune',
    chennai: 'Chennai',
    madras: 'Chennai',
  };
  return aliasMap[clean] || input.trim();
}

export function getCityCenter(city: string): { lat: number; lng: number; defaultAddress: string } {
  const norm = normalizeCity(city);
  return CITY_CENTERS[norm] || CITY_CENTERS.Bengaluru;
}
