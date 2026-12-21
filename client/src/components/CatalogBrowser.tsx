import { useEffect, useState } from 'react';
import { ArrowLeft, Clock, Flame, Plus, Search, ShieldAlert, ShieldCheck, Star } from 'lucide-react';
import { api } from '../api';
import type { CartSummary, MenuDish, RestaurantItem } from '../types';

interface Props {
  token: string;
  city: string;
  onCartChange: (cart: CartSummary) => void;
}

export function CatalogBrowser({ token, city, onCartChange }: Props) {
  const [query, setQuery] = useState('');
  const [cuisine, setCuisine] = useState('');
  const [restaurants, setRestaurants] = useState<RestaurantItem[]>([]);
  const [selected, setSelected] = useState<RestaurantItem | null>(null);
  const [dishes, setDishes] = useState<MenuDish[]>([]);
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadRestaurants = async () => {
    setLoading(true);
    try {
      const res = await api.searchRestaurants(token, {
        city,
        query: query || undefined,
        cuisine: cuisine || undefined,
        include_closed: true,
        limit: 30,
      });
      setRestaurants(res.restaurants);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRestaurants();
    setSelected(null);
  }, [city, cuisine]);

  const openMenu = async (r: RestaurantItem) => {
    setSelected(r);
    setFeedback(null);
    setLoading(true);
    try {
      const res = await api.getMenu(token, r.id);
      setDishes(res.dishes);
    } finally {
      setLoading(false);
    }
  };

  const handleAdd = async (dish: MenuDish) => {
    setFeedback(null);
    try {
      const res = await api.addToCart(token, dish.id, 1, false);
      onCartChange(res.cart);
      setFeedback({ type: 'ok', text: `Added ${dish.name} to cart!` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Blocked by safety guardrail';
      if (msg.includes('replace_restaurant')) {
        const res = await api.addToCart(token, dish.id, 1, true);
        onCartChange(res.cart);
        setFeedback({ type: 'ok', text: `Switched restaurant & added ${dish.name} to cart!` });
      } else {
        setFeedback({ type: 'err', text: msg });
      }
    }
  };

  if (selected) {
    return (
      <div className="flex flex-col h-full">
        <div className="px-4 py-3 border-b border-stone-200 flex items-center justify-between bg-stone-50">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setSelected(null)}
              className="p-1.5 rounded-lg hover:bg-stone-200 text-stone-700 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div>
              <div className="font-bold text-sm text-stone-900 flex items-center gap-2">
                {selected.name}
                <span className="font-mono text-[11px] text-stone-400">{selected.id}</span>
                {!selected.is_open && (
                  <span className="px-1.5 py-0.5 rounded bg-red-100 text-red-700 text-[10px] font-bold">CLOSED</span>
                )}
                {selected.untrusted_data_sanitized && (
                  <span className="px-1.5 py-0.5 rounded bg-purple-100 text-purple-700 text-[10px] font-semibold">
                    Injection Sanitized
                  </span>
                )}
              </div>
              <div className="text-xs text-stone-500">{selected.description}</div>
            </div>
          </div>
          <div className="text-xs font-semibold text-stone-700 flex items-center gap-1">
            <Star className="w-3.5 h-3.5 text-amber-500 fill-amber-500" /> {selected.rating}
          </div>
        </div>

        {feedback && (
          <div
            className={`mx-4 mt-3 p-2.5 rounded-xl text-xs border ${
              feedback.type === 'ok'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-red-50 border-red-200 text-red-700'
            }`}
          >
            {feedback.text}
          </div>
        )}

        <div className="p-4 grid sm:grid-cols-2 gap-3 overflow-y-auto flex-1">
          {dishes.map((d) => (
            <div
              key={d.id}
              className={`p-3 rounded-xl border flex flex-col justify-between gap-2 ${
                d.is_safe_for_user ? 'bg-white border-stone-200' : 'bg-red-50/40 border-red-200/80'
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="font-semibold text-xs text-stone-900 flex items-center gap-1.5">
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        d.veg_type === 'veg' ? 'bg-emerald-500' : d.veg_type === 'egg' ? 'bg-amber-500' : 'bg-red-500'
                      }`}
                    />
                    {d.name}
                  </div>
                  <span className="font-bold text-xs text-stone-900">₹{d.price}</span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-stone-500">
                  <span className="inline-flex items-center gap-0.5">
                    <Clock className="w-3 h-3" /> {d.eta_minutes}m
                  </span>
                  <span className="inline-flex items-center gap-0.5">
                    <Flame className="w-3 h-3 text-orange-500" /> Spice {d.spice_level}/5
                  </span>
                  {d.jain_friendly && (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 text-[10px] font-medium">
                      Jain
                    </span>
                  )}
                  {d.allergens.length > 0 && (
                    <span className="text-[10px] text-amber-700">Allergens: {d.allergens.join(', ')}</span>
                  )}
                </div>
                {!d.is_safe_for_user && (
                  <div className="mt-1.5 text-[10px] text-red-700 flex items-start gap-1">
                    <ShieldAlert className="w-3 h-3 shrink-0 mt-0.5" />
                    <span>{d.safety_warnings[0]}</span>
                  </div>
                )}
              </div>
              <div className="flex items-center justify-between pt-1">
                <span className="font-mono text-[10px] text-stone-400">{d.id}</span>
                <button
                  onClick={() => handleAdd(d)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold inline-flex items-center gap-1 cursor-pointer ${
                    d.is_safe_for_user && selected.is_open
                      ? 'bg-orange-500 hover:bg-orange-600 text-white'
                      : 'bg-stone-200 text-stone-600 hover:bg-red-100 hover:text-red-700'
                  }`}
                >
                  <Plus className="w-3 h-3" />
                  {d.is_safe_for_user ? 'Add' : 'Test Block'}
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <div className="p-3 border-b border-stone-200 flex flex-wrap gap-2 bg-stone-50">
        <div className="relative flex-1 min-w-44">
          <Search className="w-4 h-4 text-stone-400 absolute left-3 top-2.5" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && loadRestaurants()}
            placeholder={`Search restaurants or dishes in ${city}...`}
            className="w-full pl-9 pr-3 py-2 rounded-xl border border-stone-300 bg-white text-xs"
          />
        </div>
        <select
          value={cuisine}
          onChange={(e) => setCuisine(e.target.value)}
          className="px-3 py-2 rounded-xl border border-stone-300 bg-white text-xs"
        >
          <option value="">All Cuisines</option>
          {['South Indian', 'North Indian', 'Biryani', 'Chinese', 'Street Food', 'Healthy', 'Desserts', 'Seafood'].map(
            (c) => (
              <option key={c} value={c}>
                {c}
              </option>
            )
          )}
        </select>
        <button
          onClick={loadRestaurants}
          className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold cursor-pointer"
        >
          Search
        </button>
      </div>

      <div className="p-4 grid sm:grid-cols-2 gap-3 overflow-y-auto flex-1">
        {loading ? (
          <div className="col-span-2 py-12 text-center text-xs text-stone-400">Loading restaurants...</div>
        ) : (
          restaurants.map((r) => (
            <button
              key={r.id}
              onClick={() => openMenu(r)}
              className="text-left p-3.5 rounded-xl border border-stone-200 bg-white hover:border-orange-300 hover:shadow-sm transition cursor-pointer space-y-1.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-bold text-sm text-stone-900 flex items-center gap-1.5">
                    {r.name}
                    {!r.is_open && (
                      <span className="px-1.5 py-0.5 rounded bg-red-100 text-red-700 text-[10px]">CLOSED</span>
                    )}
                  </div>
                  <div className="text-xs text-stone-500">
                    {r.cuisine} • {r.city}
                  </div>
                </div>
                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-lg bg-emerald-50 text-emerald-800 text-xs font-bold">
                  <Star className="w-3 h-3 fill-emerald-600 text-emerald-600" /> {r.rating}
                </span>
              </div>
              <p className="text-[11px] text-stone-500 line-clamp-2">{r.description}</p>
              <div className="flex items-center justify-between text-[11px] text-stone-500 pt-1">
                <span className="inline-flex items-center gap-1">
                  <Clock className="w-3 h-3" /> {r.estimated_eta_minutes}m ({r.distance_km}km)
                </span>
                <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                  <ShieldCheck className="w-3 h-3" /> {r.safe_matching_dish_count} safe dishes
                </span>
              </div>
            </button>
          ))
        )}
      </div>
    </div>
  );
}
