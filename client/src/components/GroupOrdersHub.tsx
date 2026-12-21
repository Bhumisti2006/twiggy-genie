import { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, Plus, Share2, Users } from 'lucide-react';
import { api } from '../api';
import type { CartSummary, GroupOrderSummary, UserProfile } from '../types';

interface Props {
  token: string;
  user: UserProfile;
  cart: CartSummary | null;
  onOpenGroup: (code: string) => void;
}

export function GroupOrdersHub({ token, user, cart, onOpenGroup }: Props) {
  const [groups, setGroups] = useState<GroupOrderSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState('');
  const [importCart, setImportCart] = useState(true);
  const [joinCode, setJoinCode] = useState('');
  const [creating, setCreating] = useState(false);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadGroups = async () => {
    setLoading(true);
    try {
      const res = await api.listGroupOrders(token);
      setGroups(res.groups);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load group orders');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadGroups();
  }, [token]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setError(null);
    try {
      const created = await api.createGroupOrder(token, {
        title: title.trim() || undefined,
        import_cart: importCart,
      });
      setTitle('');
      onOpenGroup(created.code);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create group order');
    } finally {
      setCreating(false);
    }
  };

  const handleJoinByCode = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = joinCode.trim();
    if (!raw) return;
    // Accept either a raw code like "TWG-A7K2M9" or a full shared URL ".../?group=TWG-A7K2M9"
    const match = raw.match(/group=([A-Za-z0-9-]+)/i);
    const code = (match ? match[1] : raw).toUpperCase();
    onOpenGroup(code);
  };

  const copyLink = (code: string) => {
    const url = `${window.location.origin}/?group=${code}`;
    navigator.clipboard.writeText(url);
    setCopiedCode(code);
    setTimeout(() => setCopiedCode(null), 2000);
  };

  return (
    <div className="flex flex-col h-full overflow-y-auto p-5 space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-bold text-base text-stone-900 flex items-center gap-2">
            <Users className="w-4 h-4 text-orange-500" /> Group Orders (Shared Link)
          </h2>
          <p className="text-xs text-stone-500 mt-0.5">
            Create a shareable link so friends can join from any tab or phone, add their own safe dishes, and split the bill live.
          </p>
        </div>
      </div>

      {error && (
        <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs">{error}</div>
      )}

      <div className="grid md:grid-cols-2 gap-4">
        {/* Create Group Order Card */}
        <form onSubmit={handleCreate} className="p-4 rounded-2xl border border-orange-200 bg-orange-50/40 space-y-3">
          <div className="font-bold text-sm text-stone-900 flex items-center gap-1.5">
            <Plus className="w-4 h-4 text-orange-600" /> Host a New Group Order
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-stone-600 mb-1">Group Name (optional)</label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={`${user.name.split(' ')[0]}'s Office Lunch`}
              className="w-full px-3 py-2 rounded-xl border border-stone-300 bg-white text-xs focus:outline-none focus:ring-2 focus:ring-orange-500"
            />
          </div>

          {cart && !cart.empty && cart.restaurant && (
            <label className="flex items-center gap-2 text-xs text-stone-700 cursor-pointer">
              <input
                type="checkbox"
                checked={importCart}
                onChange={(e) => setImportCart(e.target.checked)}
              />
              <span>
                Import my current cart ({cart.item_count} item{cart.item_count === 1 ? '' : 's'} from{' '}
                <strong>{cart.restaurant.name}</strong>)
              </span>
            </label>
          )}

          <button
            type="submit"
            disabled={creating}
            className="w-full py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Share2 className="w-3.5 h-3.5" />
            {creating ? 'Creating invite link...' : 'Create Shareable Group Link'}
          </button>
        </form>

        {/* Join via Code / Link Card */}
        <form onSubmit={handleJoinByCode} className="p-4 rounded-2xl border border-stone-200 bg-stone-50/60 space-y-3 flex flex-col justify-between">
          <div className="space-y-3">
            <div className="font-bold text-sm text-stone-900">Join a Friend&apos;s Group Order</div>
            <div>
              <label className="block text-[11px] font-semibold text-stone-600 mb-1">Invite Code or Shared Link</label>
              <input
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value)}
                placeholder="Paste TWG-XXXXXX or full link..."
                className="w-full px-3 py-2 rounded-xl border border-stone-300 bg-white text-xs font-mono focus:outline-none focus:ring-2 focus:ring-orange-500"
              />
            </div>
          </div>
          <button
            type="submit"
            disabled={!joinCode.trim()}
            className="w-full py-2.5 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-40"
          >
            Open Group Order
          </button>
        </form>
      </div>

      {/* Hosted Group Orders List */}
      <div className="space-y-2.5">
        <div className="text-xs font-bold text-stone-700 uppercase tracking-wider">Your Hosted Group Orders</div>
        {loading ? (
          <div className="py-8 text-center text-xs text-stone-400">Loading...</div>
        ) : groups.length === 0 ? (
          <div className="py-8 text-center text-xs text-stone-400 border border-dashed border-stone-200 rounded-2xl">
            No group orders yet. Create one above and open the link in another browser tab to test as a friend!
          </div>
        ) : (
          <div className="space-y-2">
            {groups.map((g) => (
              <div
                key={g.id}
                className="p-3.5 rounded-2xl border border-stone-200 bg-white flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="font-bold text-sm text-stone-900 flex items-center gap-2">
                    <span>{g.title}</span>
                    <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-stone-100 text-stone-700">
                      {g.code}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        g.status === 'OPEN'
                          ? 'bg-emerald-100 text-emerald-700'
                          : g.status === 'LOCKED'
                            ? 'bg-amber-100 text-amber-800'
                            : g.status === 'PLACED'
                              ? 'bg-orange-100 text-orange-700'
                              : 'bg-red-100 text-red-700'
                      }`}
                    >
                      {g.status}
                    </span>
                  </div>
                  <div className="text-xs text-stone-500 mt-0.5">
                    {g.restaurant ? g.restaurant.name : 'Any open restaurant'} • {g.participants.length} participant
                    {g.participants.length === 1 ? '' : 's'} • {g.item_count} item{g.item_count === 1 ? '' : 's'} •{' '}
                    <strong className="text-stone-800">₹{g.grand_total}</strong>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => copyLink(g.code)}
                    className="px-2.5 py-1.5 rounded-xl border border-stone-200 hover:bg-stone-50 text-xs font-semibold text-stone-700 flex items-center gap-1 cursor-pointer"
                  >
                    {copiedCode === g.code ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedCode === g.code ? 'Copied' : 'Copy Link'}
                  </button>
                  <button
                    onClick={() => onOpenGroup(g.code)}
                    className="px-3 py-1.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    Open <ExternalLink className="w-3 h-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
