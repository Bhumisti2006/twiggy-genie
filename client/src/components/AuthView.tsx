import { useState } from 'react';
import { ShieldCheck, Sparkles, UtensilsCrossed } from 'lucide-react';
import { ALLERGENS, api, CITIES, DIETS } from '../api';
import type { UserProfile } from '../types';

interface Props {
  onAuth: (user: UserProfile, token: string) => void;
}

export function AuthView({ onAuth }: Props) {
  const [mode, setMode] = useState<'login' | 'signup'>('signup');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [city, setCity] = useState<string>('Bengaluru');
  const [address, setAddress] = useState('');
  const [diet, setDiet] = useState<string>('veg');
  const [allergens, setAllergens] = useState<string[]>(['peanut']);
  const [budget, setBudget] = useState<number>(500);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res =
        mode === 'login'
          ? await api.login(email, password)
          : await api.signup({
              email,
              password,
              name: name || email.split('@')[0],
              city,
              address: address || undefined,
              diet,
              allergens,
              budget,
            });
      onAuth(res.user, res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  const handleQuickDemo = async () => {
    setError(null);
    setLoading(true);
    try {
      const res = await api.quickDemo({
        name: 'Aarav (Demo)',
        city,
        diet,
        allergens,
        budget,
      });
      onAuth(res.user, res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Demo login failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-orange-50 via-stone-50 to-amber-50 flex items-center justify-center p-4">
      <div className="w-full max-w-4xl grid md:grid-cols-5 bg-white rounded-3xl shadow-xl border border-stone-200 overflow-hidden">
        {/* Left brand panel */}
        <div className="md:col-span-2 bg-gradient-to-b from-orange-500 to-orange-600 text-white p-8 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-2.5 mb-6">
              <div className="w-10 h-10 rounded-xl bg-white/20 backdrop-blur flex items-center justify-center">
                <UtensilsCrossed className="w-6 h-6" />
              </div>
              <div>
                <h1 className="text-xl font-bold tracking-tight">Twiggy Genie</h1>
                <p className="text-xs text-orange-100">MCP-Powered Food Assistant</p>
              </div>
            </div>
            <h2 className="text-2xl font-bold leading-snug mb-3">
              Order food safely from Genie or any MCP AI assistant.
            </h2>
            <p className="text-sm text-orange-100 leading-relaxed">
              120 restaurants &amp; 3,000 dishes across 6 Indian cities with code-enforced allergen, diet, budget, and confirmation guardrails.
            </p>
          </div>

          <div className="space-y-3 mt-8 text-xs text-orange-50">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>Code-level allergen, diet &amp; prompt-injection protection</span>
            </div>
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 shrink-0" />
              <span>Streaming tool-call trace, live cart, SSE tracker &amp; voice</span>
            </div>
          </div>
        </div>

        {/* Right form panel */}
        <div className="md:col-span-3 p-8">
          <div className="flex items-center justify-between mb-6">
            <div className="inline-flex bg-stone-100 rounded-xl p-1">
              <button
                type="button"
                onClick={() => setMode('signup')}
                className={`px-4 py-1.5 rounded-lg text-sm font-medium transition ${
                  mode === 'signup' ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-600'
                }`}
              >
                Sign Up
              </button>
              <button
                type="button"
                onClick={() => setMode('login')}
                className={`px-4 py-1.5 rounded-lg text-sm font-medium transition ${
                  mode === 'login' ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-600'
                }`}
              >
                Log In
              </button>
            </div>
            <button
              type="button"
              onClick={handleQuickDemo}
              disabled={loading}
              className="text-xs font-semibold text-orange-600 hover:text-orange-700 bg-orange-50 hover:bg-orange-100 px-3 py-1.5 rounded-lg transition cursor-pointer"
            >
              ⚡ Instant Demo User
            </button>
          </div>

          {error && (
            <div className="mb-4 p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'signup' && (
              <div>
                <label className="block text-xs font-semibold text-stone-600 mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Aarav Sharma"
                  className="w-full px-3.5 py-2 rounded-xl border border-stone-300 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>
            )}

            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-stone-600 mb-1">Email</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full px-3.5 py-2 rounded-xl border border-stone-300 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-600 mb-1">Password</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••"
                  className="w-full px-3.5 py-2 rounded-xl border border-stone-300 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>
            </div>

            {mode === 'signup' && (
              <>
                <div className="grid sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-stone-600 mb-1">City</label>
                    <select
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl border border-stone-300 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-500"
                    >
                      {CITIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-stone-600 mb-1">Default Budget (₹)</label>
                    <input
                      type="number"
                      min={100}
                      max={10000}
                      value={budget}
                      onChange={(e) => setBudget(Number(e.target.value))}
                      className="w-full px-3.5 py-2 rounded-xl border border-stone-300 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-stone-600 mb-1">Delivery Address (optional)</label>
                  <input
                    type="text"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder={`Leave blank for central ${city}`}
                    className="w-full px-3.5 py-2 rounded-xl border border-stone-300 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-stone-600 mb-1.5">Diet Preference</label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {DIETS.map((d) => (
                      <button
                        key={d.value}
                        type="button"
                        onClick={() => setDiet(d.value)}
                        className={`px-2.5 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                          diet === d.value
                            ? 'bg-emerald-50 border-emerald-500 text-emerald-800'
                            : 'bg-white border-stone-200 text-stone-600 hover:bg-stone-50'
                        }`}
                      >
                        {d.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-stone-600 mb-1.5">
                    Allergens (hard-blocked in code)
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {ALLERGENS.map((a) => {
                      const active = allergens.includes(a);
                      return (
                        <button
                          key={a}
                          type="button"
                          onClick={() => toggleAllergen(a)}
                          className={`px-2.5 py-1 rounded-full text-xs font-medium border transition cursor-pointer ${
                            active
                              ? 'bg-red-50 border-red-400 text-red-700'
                              : 'bg-stone-50 border-stone-200 text-stone-600 hover:bg-stone-100'
                          }`}
                        >
                          {active ? '✕ ' : '+ '}
                          {a.replace('_', ' ')}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-semibold text-sm shadow-sm transition disabled:opacity-60 cursor-pointer"
            >
              {loading ? 'Please wait...' : mode === 'login' ? 'Log In to Twiggy Genie' : 'Create Profile & Start Ordering'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
