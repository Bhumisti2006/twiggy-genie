import { useState } from 'react';
import {
  AlertTriangle,
  Bike,
  CheckCircle2,
  Clock,
  MapPin,
  Minus,
  Package,
  Plus,
  ShoppingBag,
  Trash2,
  Users,
  XCircle,
} from 'lucide-react';
import { api } from '../api';
import type { CartSummary, OrderPreview, OrderRecord, OrderStatus } from '../types';

interface Props {
  token: string;
  cart: CartSummary | null;
  orders: OrderRecord[];
  onCartChange: (cart: CartSummary) => void;
  onOrderPlaced: (order: OrderRecord) => void;
  onOrderUpdated: (order: OrderRecord) => void;
  onStartGroupOrder?: () => void;
}

const STEPS: OrderStatus[] = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

export function CartPanel({ token, cart, orders, onCartChange, onOrderPlaced, onOrderUpdated, onStartGroupOrder }: Props) {
  const [preview, setPreview] = useState<OrderPreview | null>(null);
  const [highValueChecked, setHighValueChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleQty = async (dishId: string, nextQty: number) => {
    setError(null);
    setPreview(null);
    try {
      const updated = await api.updateCart(token, nextQty <= 0 ? 'remove' : 'set_quantity', dishId, nextQty);
      onCartChange(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cart update failed');
    }
  };

  const handleClear = async () => {
    setError(null);
    setPreview(null);
    const updated = await api.updateCart(token, 'clear');
    onCartChange(updated);
  };

  const handlePreview = async () => {
    setError(null);
    setBusy(true);
    setHighValueChecked(false);
    try {
      const p = await api.previewOrder(token);
      setPreview(p);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Preview failed');
    } finally {
      setBusy(false);
    }
  };

  const handlePlace = async () => {
    if (!preview) return;
    setError(null);
    setBusy(true);
    try {
      const order = await api.placeOrder(token, preview.confirmation_id, highValueChecked);
      setPreview(null);
      setHighValueChecked(false);
      onOrderPlaced(order);
      const freshCart = await api.getCart(token);
      onCartChange(freshCart);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Order placement failed');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    try {
      const updated = await api.cancelOrder(token, orderId);
      onOrderUpdated(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel order');
    }
  };

  return (
    <div className="flex flex-col h-full gap-4">
      {/* Live Cart Card */}
      <div className="bg-white rounded-2xl border border-stone-200 shadow-xs flex flex-col overflow-hidden">
        <div className="px-4 py-3 border-b border-stone-100 flex items-center justify-between bg-stone-50/70">
          <div className="flex items-center gap-2">
            <ShoppingBag className="w-4 h-4 text-orange-500" />
            <h2 className="font-bold text-sm text-stone-900">Live Cart</h2>
            {cart && !cart.empty && (
              <span className="px-2 py-0.5 rounded-full bg-orange-100 text-orange-700 text-xs font-semibold">
                {cart.item_count}
              </span>
            )}
          </div>
          {cart && !cart.empty && (
            <button
              onClick={handleClear}
              className="text-xs text-stone-400 hover:text-red-600 flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" /> Clear
            </button>
          )}
        </div>

        <div className="p-4 space-y-3">
          {error && (
            <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs">{error}</div>
          )}

          {!cart || cart.empty ? (
            <div className="py-8 text-center text-stone-400 text-xs">
              <ShoppingBag className="w-8 h-8 mx-auto mb-2 opacity-30" />
              Your cart is empty. Ask Genie to find something delicious!
            </div>
          ) : (
            <>
              {cart.restaurant && (
                <div className="flex items-center justify-between pb-2 border-b border-stone-100">
                  <div>
                    <div className="font-semibold text-sm text-stone-900">{cart.restaurant.name}</div>
                    <div className="text-[11px] text-stone-500 flex items-center gap-2">
                      <span>{cart.restaurant.cuisine}</span>
                      <span>•</span>
                      <span className="inline-flex items-center gap-0.5">
                        <Clock className="w-3 h-3" /> {cart.estimated_eta_minutes} min
                      </span>
                    </div>
                  </div>
                  <span className="text-[11px] font-mono text-stone-400">{cart.restaurant.id}</span>
                </div>
              )}

              <div className="space-y-2.5 max-h-52 overflow-y-auto pr-1">
                {cart.items.map((item) => (
                  <div key={item.dish_id} className="flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-medium text-stone-800 truncate flex items-center gap-1.5">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            item.veg_type === 'veg'
                              ? 'bg-emerald-500'
                              : item.veg_type === 'egg'
                                ? 'bg-amber-500'
                                : 'bg-red-500'
                          }`}
                        />
                        {item.name}
                      </div>
                      <div className="text-[11px] text-stone-400">
                        ₹{item.unit_price} × {item.quantity} = ₹{item.line_total}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 border border-stone-200 rounded-lg px-1 py-0.5 shrink-0">
                      <button
                        onClick={() => handleQty(item.dish_id, item.quantity - 1)}
                        className="p-0.5 hover:bg-stone-100 rounded cursor-pointer"
                      >
                        <Minus className="w-3 h-3 text-stone-600" />
                      </button>
                      <span className="w-5 text-center font-semibold text-stone-800">{item.quantity}</span>
                      <button
                        onClick={() => handleQty(item.dish_id, item.quantity + 1)}
                        className="p-0.5 hover:bg-stone-100 rounded cursor-pointer"
                      >
                        <Plus className="w-3 h-3 text-stone-600" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Warnings */}
              {cart.warnings.length > 0 && (
                <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-[11px] space-y-1">
                  {cart.warnings.map((w, i) => (
                    <div key={i} className="flex items-start gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Totals */}
              <div className="pt-2 border-t border-stone-100 space-y-1 text-xs">
                <div className="flex justify-between text-stone-500">
                  <span>Subtotal</span>
                  <span>₹{cart.subtotal}</span>
                </div>
                <div className="flex justify-between text-stone-500">
                  <span>Delivery fee</span>
                  <span>{cart.delivery_fee === 0 ? 'FREE' : `₹${cart.delivery_fee}`}</span>
                </div>
                <div className="flex justify-between text-stone-500">
                  <span>GST (5%)</span>
                  <span>₹{cart.taxes}</span>
                </div>
                <div className="flex justify-between font-bold text-sm text-stone-900 pt-1 border-t border-stone-100">
                  <span>Grand Total</span>
                  <span>₹{cart.grand_total}</span>
                </div>
                <div className="text-[11px] text-stone-400 flex items-center gap-1 pt-1">
                  <MapPin className="w-3 h-3 shrink-0" />
                  <span className="truncate">{cart.delivery_address}</span>
                </div>
              </div>

              {/* Preview & Confirm flow */}
              {!preview ? (
                <div className="space-y-2">
                  <button
                    onClick={handlePreview}
                    disabled={busy}
                    className="w-full py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold transition cursor-pointer disabled:opacity-60"
                  >
                    {busy ? 'Generating preview...' : 'Preview & Confirm Order'}
                  </button>
                  {onStartGroupOrder && (
                    <button
                      onClick={onStartGroupOrder}
                      className="w-full py-2 rounded-xl border border-orange-200 bg-orange-50/70 hover:bg-orange-100 text-orange-700 text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer"
                    >
                      <Users className="w-3.5 h-3.5" /> Share as Group Order Link
                    </button>
                  )}
                </div>
              ) : (
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 space-y-2.5">
                  <div className="text-xs font-semibold text-emerald-900 flex items-center justify-between">
                    <span>Confirmation Ready</span>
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
                        I explicitly confirm placing this high-value order of <strong>₹{preview.grand_total}</strong> (&gt; ₹2,000).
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
                      {busy ? 'Placing...' : `Place Order (₹${preview.grand_total})`}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Live Order Tracker (G3) */}
      <div className="bg-white rounded-2xl border border-stone-200 shadow-xs flex-1 flex flex-col overflow-hidden min-h-0">
        <div className="px-4 py-3 border-b border-stone-100 flex items-center justify-between bg-stone-50/70">
          <div className="flex items-center gap-2">
            <Bike className="w-4 h-4 text-orange-500" />
            <h2 className="font-bold text-sm text-stone-900">Live Order Tracker</h2>
          </div>
          <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" /> SSE Live
          </span>
        </div>

        <div className="p-4 space-y-3 overflow-y-auto flex-1">
          {orders.length === 0 ? (
            <div className="py-6 text-center text-stone-400 text-xs">
              <Package className="w-7 h-7 mx-auto mb-1.5 opacity-30" />
              No orders yet. Placed orders progress live here!
            </div>
          ) : (
            orders.map((ord) => {
              const stepIdx = STEPS.indexOf(ord.status);
              const isCancelled = ord.status === 'CANCELLED';
              const canCancel = ['PLACED', 'ACCEPTED', 'PREPARING'].includes(ord.status);

              return (
                <div key={ord.order_id} className="p-3 rounded-xl border border-stone-200 bg-stone-50/50 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-semibold text-xs text-stone-900">{ord.restaurant_name}</div>
                      <div className="text-[10px] font-mono text-stone-400">{ord.order_id}</div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        isCancelled
                          ? 'bg-red-100 text-red-700'
                          : ord.status === 'DELIVERED'
                            ? 'bg-emerald-100 text-emerald-700'
                            : 'bg-orange-100 text-orange-700'
                      }`}
                    >
                      {ord.status.replace(/_/g, ' ')}
                    </span>
                  </div>

                  {!isCancelled && (
                    <div className="grid grid-cols-5 gap-1">
                      {STEPS.map((s, idx) => (
                        <div key={s} className="space-y-1">
                          <div
                            className={`h-1.5 rounded-full transition-all duration-500 ${
                              idx <= stepIdx ? 'bg-orange-500' : 'bg-stone-200'
                            }`}
                          />
                          <div className="text-[9px] text-center text-stone-500 truncate">
                            {s === 'OUT_FOR_DELIVERY' ? 'ON WAY' : s}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="text-[11px] text-stone-600 flex items-center justify-between">
                    <span>
                      {ord.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')}
                    </span>
                    <span className="font-bold text-stone-900 shrink-0 ml-2">₹{ord.grand_total}</span>
                  </div>

                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-stone-500 flex items-center gap-1">
                      {ord.status === 'DELIVERED' ? (
                        <>
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> Delivered!
                        </>
                      ) : isCancelled ? (
                        <>
                          <XCircle className="w-3.5 h-3.5 text-red-500" /> {ord.cancel_reason || 'Cancelled'}
                        </>
                      ) : (
                        <>
                          <Clock className="w-3.5 h-3.5 text-orange-500" /> ~{ord.estimated_remaining_minutes} min left
                        </>
                      )}
                    </span>
                    {canCancel && (
                      <button
                        onClick={() => handleCancelOrder(ord.order_id)}
                        className="text-red-600 hover:underline font-medium cursor-pointer"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
