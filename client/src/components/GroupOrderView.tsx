import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Bike,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Crown,
  Flame,
  Lock,
  MapPin,
  Minus,
  Plus,
  Search,
  Share2,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  Star,
  Unlock,
  Users,
  UtensilsCrossed,
} from 'lucide-react';
import { ALLERGENS, api, DIETS } from '../api';
import type {
  GroupOrderPreview,
  GroupOrderSummary,
  MenuDish,
  OrderStatus,
  RestaurantItem,
  UserProfile,
} from '../types';

interface Props {
  code: string;
  token: string | null;
  user: UserProfile | null;
  standalone?: boolean;
  onExit: () => void;
  onOrderPlaced?: () => void;
}

const STEPS: OrderStatus[] = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

export function GroupOrderView({ code, token, user, standalone = false, onExit, onOrderPlaced }: Props) {
  const [group, setGroup] = useState<GroupOrderSummary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [participantId, setParticipantId] = useState<string | null>(() =>
    sessionStorage.getItem(`twiggy_group_part_${code.toUpperCase()}`)
  );
  const [forceJoinForm, setForceJoinForm] = useState(false);

  // Join form state (for friends opening the shared link)
  const [joinName, setJoinName] = useState(user?.name || '');
  const [joinDiet, setJoinDiet] = useState<string>(user?.diet || 'veg');
  const [joinAllergens, setJoinAllergens] = useState<string[]>(user?.allergens || []);
  const [joining, setJoining] = useState(false);

  // Catalog browsing state
  const [catalogMode, setCatalogMode] = useState<'restaurants' | 'menu'>('restaurants');
  const [restaurants, setRestaurants] = useState<RestaurantItem[]>([]);
  const [browsingRestaurant, setBrowsingRestaurant] = useState<RestaurantItem | null>(null);
  const [dishes, setDishes] = useState<MenuDish[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [cuisineFilter, setCuisineFilter] = useState('');
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Host checkout state
  const [preview, setPreview] = useState<GroupOrderPreview | null>(null);
  const [highValueChecked, setHighValueChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const isHost = Boolean(user && group && user.id === group.host_user_id);

  // Auto-resolve participant if logged-in user is already in this group (only when tab hasn't picked a friend yet)
  useEffect(() => {
    if (!group || !user || participantId || forceJoinForm) return;
    const match = group.participants.find((p) => p.user_id === user.id);
    if (match) {
      setParticipantId(match.id);
      sessionStorage.setItem(`twiggy_group_part_${group.code}`, match.id);
    }
  }, [group, user, participantId, forceJoinForm]);

  // Live SSE subscription for the shared group order
  useEffect(() => {
    let closed = false;
    setLoadError(null);

    api
      .getGroupOrder(code)
      .then((g) => {
        if (!closed) setGroup(g);
      })
      .catch((err) => {
        if (!closed) setLoadError(err instanceof Error ? err.message : 'Group order not found');
      });

    const es = new EventSource(`/api/groups/${encodeURIComponent(code)}/events`);
    es.addEventListener('group_update', (evt) => {
      try {
        const next = JSON.parse((evt as MessageEvent).data) as GroupOrderSummary;
        setGroup(next);
      } catch {
        // ignore
      }
    });

    return () => {
      closed = true;
      es.close();
    };
  }, [code]);

  const currentParticipant = group?.participants.find((p) => p.id === participantId) || null;

  // Load restaurants or menu whenever joined or locked restaurant changes
  const loadCatalog = async (overrideRestId?: string) => {
    if (!group || !currentParticipant) return;
    setCatalogLoading(true);
    try {
      const res = await api.browseGroupCatalog(group.code, {
        participant_id: currentParticipant.id,
        cuisine: cuisineFilter || undefined,
        query: searchQuery || undefined,
        restaurant_id: overrideRestId,
      });
      if (res.mode === 'menu') {
        setCatalogMode('menu');
        setBrowsingRestaurant(res.restaurant);
        setDishes(res.dishes);
      } else {
        setCatalogMode('restaurants');
        setBrowsingRestaurant(null);
        setRestaurants(res.restaurants);
      }
    } finally {
      setCatalogLoading(false);
    }
  };

  useEffect(() => {
    if (group && currentParticipant && group.status !== 'PLACED') {
      void loadCatalog(group.restaurant?.id || browsingRestaurant?.id);
    }
  }, [group?.code, group?.restaurant?.id, currentParticipant?.id, cuisineFilter]);

  const shareUrl =
    typeof window !== 'undefined' && group
      ? `${window.location.origin}/?group=${group.code}`
      : `/?group=${code}`;

  const copyShareLink = () => {
    navigator.clipboard.writeText(shareUrl);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  };

  const toggleAllergen = (a: string) => {
    setJoinAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!joinName.trim()) return;
    setJoining(true);
    setFeedback(null);
    try {
      const res = await api.joinGroupOrder(
        code,
        { name: joinName.trim(), diet: joinDiet, allergens: joinAllergens },
        forceJoinForm ? null : token
      );
      setGroup(res.group);
      setParticipantId(res.participant.id);
      setForceJoinForm(false);
      sessionStorage.setItem(`twiggy_group_part_${res.group.code}`, res.participant.id);
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Could not join group order' });
    } finally {
      setJoining(false);
    }
  };

  const handleAddDish = async (dish: MenuDish) => {
    if (!group || !currentParticipant) return;
    setFeedback(null);
    setPreview(null);
    try {
      const res = await api.addGroupItem(
        group.code,
        { participant_id: currentParticipant.id, dish_id: dish.id, quantity: 1 },
        token
      );
      setGroup(res.group);
      setFeedback({ type: 'ok', text: `Added ${dish.name} for ${currentParticipant.name}!` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Blocked by safety guardrail' });
    }
  };

  const handleUpdateQty = async (targetParticipantId: string, dishId: string, nextQty: number) => {
    if (!group) return;
    setFeedback(null);
    setPreview(null);
    try {
      const updated = await api.updateGroupItem(
        group.code,
        { participant_id: targetParticipantId, dish_id: dishId, quantity: nextQty },
        token
      );
      setGroup(updated);
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Could not update item' });
    }
  };

  const handleToggleLock = async () => {
    if (!group || !token || !isHost) return;
    setBusy(true);
    setFeedback(null);
    try {
      const next = group.status === 'OPEN' ? 'LOCKED' : 'OPEN';
      const updated = await api.setGroupStatus(token, group.code, next);
      setGroup(updated);
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to update status' });
    } finally {
      setBusy(false);
    }
  };

  const handlePreview = async () => {
    if (!group || !token || !isHost) return;
    setBusy(true);
    setFeedback(null);
    setHighValueChecked(false);
    try {
      const p = await api.previewGroupOrder(token, group.code);
      setPreview(p);
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Preview failed' });
    } finally {
      setBusy(false);
    }
  };

  const handlePlace = async () => {
    if (!group || !token || !preview) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.placeGroupOrder(token, group.code, preview.confirmation_id, highValueChecked);
      setGroup(res.group);
      setPreview(null);
      setHighValueChecked(false);
      onOrderPlaced?.();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to place group order' });
    } finally {
      setBusy(false);
    }
  };

  if (loadError) {
    return (
      <div className="min-h-screen bg-stone-100 flex items-center justify-center p-4">
        <div className="bg-white rounded-2xl border border-stone-200 shadow-sm p-6 max-w-md w-full text-center space-y-3">
          <div className="w-10 h-10 rounded-xl bg-red-100 text-red-600 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <h2 className="font-bold text-stone-900">Group Order Not Found</h2>
          <p className="text-xs text-stone-500">{loadError}</p>
          <button
            onClick={onExit}
            className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold cursor-pointer"
          >
            Go to Twiggy Genie
          </button>
        </div>
      </div>
    );
  }

  if (!group) {
    return (
      <div className="h-full min-h-[300px] flex items-center justify-center text-xs text-stone-400">
        Loading group order {code}...
      </div>
    );
  }

  // Friend Join Screen (before joining, unless group is already placed so they can still view tracker)
  if (!currentParticipant && group.status !== 'PLACED') {
    return (
      <div className={`${standalone ? 'min-h-screen bg-gradient-to-br from-orange-50 via-stone-50 to-amber-50' : 'h-full'} flex items-center justify-center p-4 overflow-y-auto`}>
        <div className="bg-white rounded-3xl border border-stone-200 shadow-lg max-w-lg w-full overflow-hidden">
          <div className="bg-gradient-to-r from-orange-500 to-amber-500 text-white p-6">
            <div className="flex items-center justify-between mb-3">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold bg-white/20 px-2.5 py-1 rounded-full">
                <Users className="w-3.5 h-3.5" /> Group Order Invite
              </span>
              <span className="font-mono text-xs bg-black/20 px-2 py-0.5 rounded">{group.code}</span>
            </div>
            <h1 className="text-xl font-bold">{group.title}</h1>
            <p className="text-xs text-orange-50 mt-1">
              Hosted by <strong>{group.host_name}</strong> • {group.city}
              {group.restaurant ? ` • Ordering from ${group.restaurant.name}` : ' • Pick any open restaurant'}
            </p>
          </div>

          <form onSubmit={handleJoin} className="p-6 space-y-4">
            <div className="text-xs text-stone-500 flex items-center gap-1.5 bg-stone-50 p-2.5 rounded-xl border border-stone-200">
              <MapPin className="w-3.5 h-3.5 text-orange-500 shrink-0" />
              <span>Delivering to: <strong className="text-stone-700">{group.delivery_address}</strong></span>
            </div>

            {feedback && (
              <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs">{feedback.text}</div>
            )}

            <div>
              <label className="block text-xs font-semibold text-stone-600 mb-1">Your Name</label>
              <input
                type="text"
                required
                value={joinName}
                onChange={(e) => setJoinName(e.target.value)}
                placeholder="e.g. Rohan, Priya..."
                className="w-full px-3.5 py-2 rounded-xl border border-stone-300 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-stone-600 mb-1.5">Your Diet (enforced in code)</label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {DIETS.map((d) => (
                  <button
                    key={d.value}
                    type="button"
                    onClick={() => setJoinDiet(d.value)}
                    className={`px-2 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer ${
                      joinDiet === d.value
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
              <label className="block text-xs font-semibold text-stone-600 mb-1.5">Your Allergens (hard-blocked)</label>
              <div className="flex flex-wrap gap-1.5">
                {ALLERGENS.map((a) => {
                  const active = joinAllergens.includes(a);
                  return (
                    <button
                      key={a}
                      type="button"
                      onClick={() => toggleAllergen(a)}
                      className={`px-2.5 py-1 rounded-full text-xs font-medium border cursor-pointer ${
                        active ? 'bg-red-50 border-red-400 text-red-700' : 'bg-stone-50 border-stone-200 text-stone-600'
                      }`}
                    >
                      {active ? '✕ ' : '+ '}
                      {a.replace('_', ' ')}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  if (forceJoinForm) {
                    setForceJoinForm(false);
                  } else {
                    onExit();
                  }
                }}
                className="px-4 py-2.5 rounded-xl border border-stone-200 text-xs font-semibold text-stone-600 hover:bg-stone-50 cursor-pointer"
              >
                {forceJoinForm ? 'Cancel' : 'Back'}
              </button>
              <button
                type="submit"
                disabled={joining || group.status !== 'OPEN'}
                className="flex-1 py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-sm font-semibold shadow-xs cursor-pointer disabled:opacity-50"
              >
                {group.status !== 'OPEN'
                  ? `Group is ${group.status}`
                  : joining
                    ? 'Joining...'
                    : 'Join & Add My Items'}
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className={`${standalone ? 'h-screen bg-stone-100' : 'h-full'} flex flex-col overflow-hidden`}>
      {/* Group Order Header */}
      <header className="bg-white border-b border-stone-200 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            onClick={onExit}
            title="Back"
            className="p-1.5 rounded-lg hover:bg-stone-100 text-stone-600 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="w-8 h-8 rounded-xl bg-orange-500 text-white flex items-center justify-center shrink-0">
            <Users className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="font-bold text-sm text-stone-900 flex items-center gap-2 truncate">
              <span>{group.title}</span>
              <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-stone-100 text-stone-700">
                {group.code}
              </span>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                  group.status === 'OPEN'
                    ? 'bg-emerald-100 text-emerald-700'
                    : group.status === 'LOCKED'
                      ? 'bg-amber-100 text-amber-800'
                      : group.status === 'PLACED'
                        ? 'bg-orange-100 text-orange-700'
                        : 'bg-red-100 text-red-700'
                }`}
              >
                {group.status}
              </span>
            </div>
            <div className="text-[11px] text-stone-500 flex items-center gap-1.5 truncate">
              <span>Host: {group.host_name}</span>
              <span>•</span>
              <span>{group.participants.length} friend{group.participants.length === 1 ? '' : 's'}</span>
              {currentParticipant && (
                <>
                  <span>•</span>
                  <span className="text-emerald-700 font-medium">
                    You: {currentParticipant.name} ({currentParticipant.diet}
                    {currentParticipant.allergens.length > 0 ? `, no ${currentParticipant.allergens.join(', ')}` : ''})
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-1 rounded-full">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" /> Live Sync
          </span>
          {group.status === 'OPEN' && (
            <button
              onClick={() => {
                setJoinName('');
                setJoinDiet('veg');
                setJoinAllergens([]);
                setForceJoinForm(true);
                setParticipantId(null);
              }}
              className="px-2.5 py-1.5 rounded-xl border border-stone-200 hover:bg-stone-50 text-stone-700 text-xs font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Add Friend
            </button>
          )}
          <button
            onClick={copyShareLink}
            className="px-3 py-1.5 rounded-xl bg-orange-50 hover:bg-orange-100 border border-orange-200 text-orange-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Share2 className="w-3.5 h-3.5" />}
            {copiedLink ? 'Link Copied!' : 'Copy Invite Link'}
          </button>
        </div>
      </header>

      {/* Main 2-column collaborative workspace */}
      <div className="flex-1 grid lg:grid-cols-12 gap-4 p-4 min-h-0 overflow-hidden max-w-[1600px] w-full mx-auto">
        {/* Left: Menu Picker or Placed Live Order Tracker */}
        <section className="lg:col-span-7 bg-white rounded-2xl border border-stone-200 shadow-xs flex flex-col min-h-0 overflow-hidden">
          {group.status === 'PLACED' && group.order ? (
            <div className="p-6 flex-1 overflow-y-auto space-y-5">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-emerald-100 text-emerald-700 flex items-center justify-center">
                  <Bike className="w-6 h-6" />
                </div>
                <div>
                  <h2 className="font-bold text-base text-stone-900">Group Order Placed!</h2>
                  <p className="text-xs text-stone-500">
                    {group.restaurant?.name} • Order <span className="font-mono">{group.order.order_id}</span>
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-5 gap-2">
                {STEPS.map((s, idx) => {
                  const activeIdx = STEPS.indexOf(group.order!.status);
                  return (
                    <div key={s} className="space-y-1.5">
                      <div
                        className={`h-2 rounded-full transition-all duration-500 ${
                          idx <= activeIdx ? 'bg-orange-500' : 'bg-stone-200'
                        }`}
                      />
                      <div className="text-[10px] text-center font-semibold text-stone-600">
                        {s === 'OUT_FOR_DELIVERY' ? 'ON WAY' : s}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="p-3.5 rounded-xl bg-orange-50 border border-orange-200 text-xs text-orange-900 flex items-center justify-between">
                <span className="font-semibold flex items-center gap-1.5">
                  {group.order.status === 'DELIVERED' ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" /> Delivered! Enjoy your meal together!
                    </>
                  ) : (
                    <>
                      <Clock className="w-4 h-4 text-orange-600" /> Current status: {group.order.status.replace(/_/g, ' ')}
                    </>
                  )}
                </span>
                {group.order.status !== 'DELIVERED' && (
                  <span className="font-bold">~{group.order.estimated_remaining_minutes} min left</span>
                )}
              </div>

              <div className="space-y-2">
                <h3 className="text-xs font-bold text-stone-700 uppercase tracking-wider">Live Timeline</h3>
                {group.order.timeline.map((t, i) => (
                  <div key={i} className="flex items-start gap-2.5 text-xs p-2.5 rounded-xl bg-stone-50 border border-stone-100">
                    <span className="w-2 h-2 rounded-full bg-orange-500 mt-1 shrink-0" />
                    <div className="flex-1">
                      <div className="font-semibold text-stone-800">{t.status.replace(/_/g, ' ')}</div>
                      <div className="text-stone-500">{t.note}</div>
                    </div>
                    <span className="text-[10px] text-stone-400 font-mono">
                      {new Date(t.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <>
              {/* Catalog Header */}
              <div className="p-3 border-b border-stone-200 bg-stone-50 flex flex-wrap items-center gap-2">
                {catalogMode === 'menu' && !group.restaurant && (
                  <button
                    onClick={() => {
                      setBrowsingRestaurant(null);
                      void loadCatalog();
                    }}
                    className="p-1.5 rounded-lg hover:bg-stone-200 text-stone-700 cursor-pointer"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                )}
                {catalogMode === 'menu' && browsingRestaurant ? (
                  <div className="flex-1 min-w-0">
                    <div className="font-bold text-sm text-stone-900 flex items-center gap-2 truncate">
                      <UtensilsCrossed className="w-3.5 h-3.5 text-orange-500 shrink-0" />
                      <span>{browsingRestaurant.name}</span>
                      {group.restaurant && (
                        <span className="px-1.5 py-0.5 rounded bg-orange-100 text-orange-700 text-[10px] font-semibold">
                          Group Restaurant
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-stone-500 truncate">{browsingRestaurant.description}</div>
                  </div>
                ) : (
                  <div className="text-xs font-semibold text-stone-700">
                    Pick a restaurant in {group.city} (first added dish locks the group restaurant)
                  </div>
                )}

                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <div className="relative flex-1 sm:w-48">
                    <Search className="w-3.5 h-3.5 text-stone-400 absolute left-2.5 top-2.5" />
                    <input
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && loadCatalog(group.restaurant?.id || browsingRestaurant?.id)}
                      placeholder={catalogMode === 'menu' ? 'Filter dishes...' : 'Search restaurants...'}
                      className="w-full pl-8 pr-2.5 py-1.5 rounded-xl border border-stone-300 bg-white text-xs"
                    />
                  </div>
                  {catalogMode === 'restaurants' && (
                    <select
                      value={cuisineFilter}
                      onChange={(e) => setCuisineFilter(e.target.value)}
                      className="px-2.5 py-1.5 rounded-xl border border-stone-300 bg-white text-xs"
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
                  )}
                  <button
                    onClick={() => loadCatalog(group.restaurant?.id || browsingRestaurant?.id)}
                    className="px-3 py-1.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold cursor-pointer"
                  >
                    Go
                  </button>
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

              {group.status === 'LOCKED' && (
                <div className="mx-4 mt-3 p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs flex items-center gap-2">
                  <Lock className="w-4 h-4 shrink-0" />
                  <span>The host has locked this group cart for checkout. No new items can be added right now.</span>
                </div>
              )}

              <div className="p-4 grid sm:grid-cols-2 gap-3 overflow-y-auto flex-1">
                {catalogLoading ? (
                  <div className="col-span-2 py-12 text-center text-xs text-stone-400">Loading menu...</div>
                ) : catalogMode === 'restaurants' ? (
                  restaurants.map((r) => (
                    <button
                      key={r.id}
                      onClick={() => void loadCatalog(r.id)}
                      className="text-left p-3.5 rounded-xl border border-stone-200 bg-white hover:border-orange-300 hover:shadow-xs transition cursor-pointer space-y-1.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="font-bold text-sm text-stone-900">{r.name}</div>
                          <div className="text-xs text-stone-500">{r.cuisine}</div>
                        </div>
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-lg bg-emerald-50 text-emerald-800 text-xs font-bold">
                          <Star className="w-3 h-3 fill-emerald-600 text-emerald-600" /> {r.rating}
                        </span>
                      </div>
                      <p className="text-[11px] text-stone-500 line-clamp-2">{r.description}</p>
                      <div className="flex items-center justify-between text-[11px] text-stone-500 pt-1">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" /> {r.estimated_eta_minutes}m
                        </span>
                        <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                          <ShieldCheck className="w-3 h-3" /> {r.safe_matching_dish_count} safe for you
                        </span>
                      </div>
                    </button>
                  ))
                ) : (
                  dishes.map((d) => (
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
                          onClick={() => handleAddDish(d)}
                          disabled={group.status !== 'OPEN'}
                          className={`px-2.5 py-1 rounded-lg text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 ${
                            d.is_safe_for_user
                              ? 'bg-orange-500 hover:bg-orange-600 text-white'
                              : 'bg-stone-200 text-stone-600 hover:bg-red-100 hover:text-red-700'
                          }`}
                        >
                          <Plus className="w-3 h-3" />
                          {d.is_safe_for_user ? 'Add' : 'Test Block'}
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </section>

        {/* Right: Shared Live Cart, Per-Friend Split & Host Checkout */}
        <aside className="lg:col-span-5 bg-white rounded-2xl border border-stone-200 shadow-xs flex flex-col min-h-0 overflow-hidden">
          <div className="px-4 py-3 border-b border-stone-100 bg-stone-50/70 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShoppingBag className="w-4 h-4 text-orange-500" />
              <h2 className="font-bold text-sm text-stone-900">Shared Group Cart</h2>
              <span className="px-2 py-0.5 rounded-full bg-orange-100 text-orange-700 text-xs font-semibold">
                {group.item_count} item{group.item_count === 1 ? '' : 's'}
              </span>
            </div>
            {isHost && group.status !== 'PLACED' && group.status !== 'CANCELLED' && (
              <button
                onClick={handleToggleLock}
                disabled={busy}
                className="text-xs font-semibold text-stone-600 hover:text-orange-600 flex items-center gap-1 cursor-pointer"
              >
                {group.status === 'OPEN' ? (
                  <>
                    <Lock className="w-3.5 h-3.5" /> Lock Cart
                  </>
                ) : (
                  <>
                    <Unlock className="w-3.5 h-3.5" /> Unlock
                  </>
                )}
              </button>
            )}
          </div>

          {/* Share Link Strip */}
          <div className="px-4 py-2 bg-orange-50/70 border-b border-orange-100 flex items-center justify-between gap-2 text-[11px]">
            <div className="truncate font-mono text-orange-900">{shareUrl}</div>
            <button
              onClick={copyShareLink}
              className="text-orange-700 hover:text-orange-900 font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer"
            >
              {copiedLink ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
              {copiedLink ? 'Copied' : 'Copy'}
            </button>
          </div>

          {/* Participants & Items */}
          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {group.participants.map((p) => {
              const canEdit =
                group.status === 'OPEN' && (isHost || (currentParticipant && currentParticipant.id === p.id));
              return (
                <div key={p.id} className="rounded-xl border border-stone-200 bg-stone-50/50 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-bold text-xs text-stone-900 truncate">{p.name}</span>
                      {p.is_host && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-semibold">
                          <Crown className="w-2.5 h-2.5" /> Host
                        </span>
                      )}
                      <span className="text-[10px] capitalize text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded">
                        {p.diet}
                      </span>
                      {p.allergens.length > 0 && (
                        <span className="text-[10px] text-red-700 bg-red-50 px-1.5 py-0.5 rounded truncate">
                          No {p.allergens.join(', ')}
                        </span>
                      )}
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-xs font-bold text-stone-900">₹{p.estimated_share}</div>
                      <div className="text-[9px] text-stone-400">est. split</div>
                    </div>
                  </div>

                  {p.items.length === 0 ? (
                    <div className="text-[11px] text-stone-400 italic">Choosing dishes...</div>
                  ) : (
                    <div className="space-y-1.5 pt-1 border-t border-stone-200/70">
                      {p.items.map((item) => (
                        <div key={`${p.id}_${item.dish_id}`} className="flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <div className="font-medium text-stone-800 truncate">{item.name}</div>
                            <div className="text-[10px] text-stone-400">
                              ₹{item.unit_price} × {item.quantity} = ₹{item.line_total}
                            </div>
                          </div>
                          {canEdit && (
                            <div className="flex items-center gap-1 border border-stone-200 bg-white rounded-lg px-1 py-0.5 shrink-0">
                              <button
                                onClick={() => handleUpdateQty(p.id, item.dish_id, item.quantity - 1)}
                                className="p-0.5 hover:bg-stone-100 rounded cursor-pointer"
                              >
                                <Minus className="w-3 h-3 text-stone-600" />
                              </button>
                              <span className="w-5 text-center font-semibold text-stone-800">{item.quantity}</span>
                              <button
                                onClick={() => handleUpdateQty(p.id, item.dish_id, item.quantity + 1)}
                                className="p-0.5 hover:bg-stone-100 rounded cursor-pointer"
                              >
                                <Plus className="w-3 h-3 text-stone-600" />
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Footer: Warnings, Totals & Host Checkout */}
          <div className="p-4 border-t border-stone-200 bg-stone-50/70 space-y-3 shrink-0">
            {group.warnings.length > 0 && (
              <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-[11px] space-y-1">
                {group.warnings.map((w, i) => (
                  <div key={i} className="flex items-start gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600" />
                    <span>{w}</span>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-1 text-xs">
              <div className="flex justify-between text-stone-500">
                <span>Combined Subtotal</span>
                <span>₹{group.subtotal}</span>
              </div>
              <div className="flex justify-between text-stone-500">
                <span>Delivery Fee (free at ₹399+)</span>
                <span>{group.delivery_fee === 0 && group.subtotal > 0 ? 'FREE' : `₹${group.delivery_fee}`}</span>
              </div>
              <div className="flex justify-between text-stone-500">
                <span>GST (5%)</span>
                <span>₹{group.taxes}</span>
              </div>
              <div className="flex justify-between font-bold text-sm text-stone-900 pt-1 border-t border-stone-200">
                <span>Group Grand Total</span>
                <span>₹{group.grand_total}</span>
              </div>
              {group.estimated_eta_minutes > 0 && (
                <div className="text-[11px] text-stone-500 flex items-center justify-between pt-0.5">
                  <span className="flex items-center gap-1 truncate">
                    <MapPin className="w-3 h-3 shrink-0" /> {group.delivery_address}
                  </span>
                  <span className="shrink-0 font-medium">~{group.estimated_eta_minutes}m ETA</span>
                </div>
              )}
            </div>

            {group.status === 'PLACED' ? (
              <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold text-center">
                Order placed! Split shares shown above per friend.
              </div>
            ) : isHost ? (
              !preview ? (
                <button
                  onClick={handlePreview}
                  disabled={busy || group.item_count === 0}
                  className="w-full py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {busy ? 'Validating all friends items...' : 'Preview & Confirm Group Order'}
                </button>
              ) : (
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 space-y-2.5">
                  <div className="text-xs font-semibold text-emerald-900 flex items-center justify-between">
                    <span>Group Confirmation Ready</span>
                    <span className="font-mono text-[10px] text-emerald-700">{preview.confirmation_id.slice(0, 14)}…</span>
                  </div>
                  {preview.requires_high_value_confirmation && (
                    <label className="flex items-start gap-2 text-[11px] text-amber-900 bg-amber-100/70 p-2 rounded-lg cursor-pointer">
                      <input
                        type="checkbox"
                        checked={highValueChecked}
                        onChange={(e) => setHighValueChecked(e.target.checked)}
                        className="mt-0.5"
                      />
                      <span>
                        I explicitly confirm placing this high-value group order of <strong>₹{preview.grand_total}</strong> (&gt; ₹2,000).
                      </span>
                    </label>
                  )}
                  <div className="flex gap-2">
                    <button
                      onClick={() => setPreview(null)}
                      className="flex-1 py-2 rounded-xl border border-stone-300 bg-white text-xs font-medium text-stone-700 cursor-pointer"
                    >
                      Back
                    </button>
                    <button
                      onClick={handlePlace}
                      disabled={busy || (preview.requires_high_value_confirmation && !highValueChecked)}
                      className="flex-1 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                    >
                      {busy ? 'Placing...' : `Place Group Order (₹${preview.grand_total})`}
                    </button>
                  </div>
                </div>
              )
            ) : (
              <div className="p-2.5 rounded-xl bg-stone-100 border border-stone-200 text-stone-600 text-xs text-center">
                Waiting for host <strong>{group.host_name}</strong> to review &amp; place the order.
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
