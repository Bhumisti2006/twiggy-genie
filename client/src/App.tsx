import { useEffect, useRef, useState } from 'react';
import {
  Bot,
  LogOut,
  MapPin,
  MessageSquare,
  Mic,
  MicOff,
  RotateCcw,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  Store,
  Users,
  UtensilsCrossed,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { api, streamChat } from './api';
import { AuthView } from './components/AuthView';
import { CartPanel } from './components/CartPanel';
import { CatalogBrowser } from './components/CatalogBrowser';
import { GroupOrdersHub } from './components/GroupOrdersHub';
import { GroupOrderView } from './components/GroupOrderView';
import { ProfileModal } from './components/ProfileModal';
import { ToolTraceCard } from './components/ToolTraceCard';
import type { CartSummary, ChatMessage, OrderRecord, ToolTraceItem, UserPreferences, UserProfile } from './types';

interface SpeechRecognitionEventLike {
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

const STARTER_PROMPTS = [
  'Order something spicy under ₹300 that arrives in 30 minutes',
  'Get me a light Jain lunch',
  'Order 10 paneer biryanis for the office',
  'Kuch teekha snacks ₹250 ke andar dikhao',
  'Something nice',
];

function speakText(text: string) {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const clean = text
    .replace(/[#*_`>]/g, '')
    .replace(/₹(\d+)/g, '$1 rupees')
    .replace(/\n+/g, '. ')
    .slice(0, 600);
  const utter = new SpeechSynthesisUtterance(clean);
  utter.lang = 'en-IN';
  utter.rate = 1.05;
  window.speechSynthesis.speak(utter);
}

export function App() {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem('twiggy_token'));
  const [user, setUser] = useState<UserProfile | null>(null);
  const [preferences, setPreferences] = useState<UserPreferences | null>(null);
  const [cart, setCart] = useState<CartSummary | null>(null);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [statusText, setStatusText] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [activeTab, setActiveTab] = useState<'chat' | 'catalog' | 'group'>('chat');
  const [activeGroupCode, setActiveGroupCode] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const code = new URLSearchParams(window.location.search).get('group');
    return code ? code.trim().toUpperCase() : null;
  });
  const [showProfile, setShowProfile] = useState(false);
  const [llmInfo, setLlmInfo] = useState<{ provider: string; model: string } | null>(null);

  // Bonus: Voice Ordering (STT + TTS)
  const [voiceOutput, setVoiceOutput] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceSupported, setVoiceSupported] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    setVoiceSupported(Boolean(w.SpeechRecognition || w.webkitSpeechRecognition));
    api.getChatStatus().then(setLlmInfo).catch(() => {});
  }, []);

  // Load user session when token changes
  useEffect(() => {
    if (!token) return;
    let cancelled = false;

    const loadAll = async () => {
      try {
        const [profRes, cartRes, ordRes, histRes] = await Promise.all([
          api.getProfile(token),
          api.getCart(token),
          api.listOrders(token),
          api.getChatHistory(token),
        ]);
        if (cancelled) return;
        setUser(profRes.user);
        setPreferences(profRes.preferences);
        setCart(cartRes);
        setOrders(ordRes.orders);
        setMessages(
          histRes.messages.map((m) => ({
            id: String(m.id),
            role: m.role,
            content: m.content,
            toolCalls: m.toolCalls,
            created_at: m.created_at,
          }))
        );
      } catch {
        if (!cancelled) {
          localStorage.removeItem('twiggy_token');
          setToken(null);
          setUser(null);
        }
      }
    };

    void loadAll();
    return () => {
      cancelled = true;
    };
  }, [token]);

  // G3: Live order status updates pushed via SSE into both Order Tracker & Chat!
  useEffect(() => {
    if (!token || !user) return;
    const es = new EventSource(`/api/events/orders?token=${encodeURIComponent(token)}`);

    es.addEventListener('order_update', (evt) => {
      try {
        const data = JSON.parse((evt as MessageEvent).data) as {
          order_id: string;
          restaurant_name: string;
          status: OrderRecord['status'];
          note: string;
          estimated_remaining_minutes: number;
          timeline: OrderRecord['timeline'];
        };

        setOrders((prev) => {
          const exists = prev.some((o) => o.order_id === data.order_id);
          if (!exists) {
            api.listOrders(token).then((r) => setOrders(r.orders)).catch(() => {});
            return prev;
          }
          return prev.map((o) =>
            o.order_id === data.order_id
              ? {
                  ...o,
                  status: data.status,
                  estimated_remaining_minutes: data.estimated_remaining_minutes,
                  timeline: data.timeline,
                }
              : o
          );
        });

        // Push live tracking update right into Genie chat stream (G3)
        if (data.status !== 'PLACED') {
          const msgText = `Live update for ${data.restaurant_name} (${data.order_id.slice(0, 10)}): ${data.status.replace(/_/g, ' ')} — ${data.note}`;
          setMessages((prev) => [
            ...prev,
            {
              id: `sse_${Date.now()}_${Math.random()}`,
              role: 'system',
              content: msgText,
              created_at: new Date().toISOString(),
            },
          ]);
          if (voiceOutput) {
            speakText(msgText);
          }
        }
      } catch {
        // ignore parse error
      }
    });

    return () => es.close();
  }, [token, user?.id, voiceOutput]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, statusText]);

  const handleAuth = (u: UserProfile, t: string) => {
    localStorage.setItem('twiggy_token', t);
    setToken(t);
    setUser(u);
  };

  const handleLogout = () => {
    localStorage.removeItem('twiggy_token');
    setToken(null);
    setUser(null);
    setCart(null);
    setOrders([]);
    setMessages([]);
  };

  const handleResetChat = async () => {
    if (!token) return;
    await api.clearChatHistory(token);
    setMessages([]);
  };

  const sendMessage = async (textOverride?: string) => {
    const text = (textOverride ?? input).trim();
    if (!text || !token || sending) return;

    setInput('');
    setSending(true);
    setStatusText('Connecting to Genie...');
    setActiveTab('chat');

    const userMsgId = `u_${Date.now()}`;
    const assistantMsgId = `a_${Date.now() + 1}`;

    setMessages((prev) => [
      ...prev,
      { id: userMsgId, role: 'user', content: text, created_at: new Date().toISOString() },
      { id: assistantMsgId, role: 'assistant', content: '', toolCalls: [], streaming: true },
    ]);

    try {
      await streamChat(token, text, {
        onStatus: (s) => setStatusText(s),
        onToolCall: (call) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    toolCalls: [...(m.toolCalls || []), { ...call, pending: true } as ToolTraceItem],
                  }
                : m
            )
          );
        },
        onToolResult: (trace) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    toolCalls: (m.toolCalls || []).map((tc) => (tc.id === trace.id ? { ...trace, pending: false } : tc)),
                  }
                : m
            )
          );
        },
        onCartUpdate: (nextCart) => {
          setCart(nextCart);
        },
        onDelta: (chunk) => {
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantMsgId ? { ...m, content: m.content + chunk } : m))
          );
        },
        onDone: (payload) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId
                ? { ...m, content: payload.reply, toolCalls: payload.toolCalls, streaming: false }
                : m
            )
          );
          setCart(payload.cart);
          if (voiceOutput && payload.reply) {
            speakText(payload.reply);
          }
          // Refresh orders & preferences if an order was placed or cancelled
          if (payload.toolCalls.some((t) => t.name === 'place_order' || t.name === 'cancel_order')) {
            api.listOrders(token).then((r) => setOrders(r.orders)).catch(() => {});
            api.getProfile(token).then((r) => setPreferences(r.preferences)).catch(() => {});
          }
        },
        onError: (errMsg) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId ? { ...m, content: `⚠️ ${errMsg}`, streaming: false } : m
            )
          );
        },
      });
    } finally {
      setSending(false);
      setStatusText(null);
    }
  };

  const toggleVoiceInput = () => {
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const SpeechRec = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SpeechRec) return;

    const rec = new SpeechRec();
    rec.lang = 'en-IN';
    rec.interimResults = true;
    rec.continuous = false;

    let finalTranscript = '';
    rec.onresult = (event) => {
      let interim = '';
      for (let i = 0; i < event.results.length; i++) {
        const r = event.results[i];
        if (r.isFinal) finalTranscript += r[0].transcript;
        else interim += r[0].transcript;
      }
      setInput((finalTranscript || interim).trim());
    };
    rec.onerror = () => {
      setListening(false);
    };
    rec.onend = () => {
      setListening(false);
      if (finalTranscript.trim()) {
        void sendMessage(finalTranscript.trim());
      }
    };

    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  const openGroupOrder = (code: string) => {
    const clean = code.trim().toUpperCase();
    setActiveGroupCode(clean);
    const url = new URL(window.location.href);
    url.searchParams.set('group', clean);
    window.history.replaceState({}, '', url.toString());
  };

  const exitGroupOrder = () => {
    setActiveGroupCode(null);
    const url = new URL(window.location.href);
    url.searchParams.delete('group');
    window.history.replaceState({}, '', url.toString());
  };

  const handleStartGroupFromCart = async () => {
    if (!token) return;
    try {
      const created = await api.createGroupOrder(token, { import_cart: true });
      openGroupOrder(created.code);
    } catch {
      setActiveTab('group');
    }
  };

  // Shared-link Group Order view works for BOTH guest friends (no login needed) AND logged-in hosts!
  if (activeGroupCode) {
    return (
      <GroupOrderView
        code={activeGroupCode}
        token={token}
        user={user}
        standalone
        onExit={exitGroupOrder}
        onOrderPlaced={() => {
          if (token) {
            api.listOrders(token).then((r) => setOrders(r.orders)).catch(() => {});
          }
        }}
      />
    );
  }

  if (!token || !user) {
    return <AuthView onAuth={handleAuth} />;
  }

  return (
    <div className="h-screen flex flex-col bg-stone-100 overflow-hidden">
      {/* Top Navbar */}
      <header className="bg-white border-b border-stone-200 px-4 lg:px-6 h-14 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-xl bg-orange-500 text-white flex items-center justify-center shadow-xs">
            <UtensilsCrossed className="w-4 h-4" />
          </div>
          <div>
            <div className="font-bold text-sm text-stone-900 leading-tight flex items-center gap-2">
              Twiggy Genie
              <span className="px-1.5 py-0.5 rounded bg-orange-50 text-orange-700 text-[10px] font-semibold">
                MCP
              </span>
            </div>
            <div className="text-[11px] text-stone-500 flex items-center gap-1">
              <MapPin className="w-3 h-3 text-orange-500" />
              <span>{user.city}</span>
              <span>•</span>
              <span className="capitalize font-medium text-emerald-700">{user.diet}</span>
              {user.allergens.length > 0 && (
                <>
                  <span>•</span>
                  <span className="text-red-600 font-medium">No {user.allergens.join(', ')}</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="hidden sm:flex bg-stone-100 rounded-xl p-0.5">
            <button
              onClick={() => setActiveTab('chat')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition ${
                activeTab === 'chat' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-500'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" /> Genie Chat
            </button>
            <button
              onClick={() => setActiveTab('catalog')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition ${
                activeTab === 'catalog' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-500'
              }`}
            >
              <Store className="w-3.5 h-3.5" /> Explore Menus
            </button>
            <button
              onClick={() => setActiveTab('group')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition ${
                activeTab === 'group' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-500'
              }`}
            >
              <Users className="w-3.5 h-3.5" /> Group Order
            </button>
          </div>

          <button
            onClick={() => setVoiceOutput((v) => !v)}
            title={voiceOutput ? 'Voice replies ON (TTS)' : 'Enable spoken replies (TTS)'}
            className={`p-2 rounded-xl border text-xs transition cursor-pointer ${
              voiceOutput
                ? 'bg-orange-50 border-orange-300 text-orange-700'
                : 'bg-white border-stone-200 text-stone-500 hover:bg-stone-50'
            }`}
          >
            {voiceOutput ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          </button>

          <button
            onClick={() => setShowProfile(true)}
            className="px-3 py-1.5 rounded-xl border border-stone-200 hover:bg-stone-50 text-xs font-semibold text-stone-700 flex items-center gap-1.5 cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Profile &amp; MCP Token</span>
          </button>

          <button
            onClick={handleLogout}
            title="Log out"
            className="p-2 rounded-xl border border-stone-200 hover:bg-red-50 hover:text-red-600 text-stone-500 cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 grid lg:grid-cols-12 gap-4 p-4 min-h-0 overflow-hidden max-w-[1600px] w-full mx-auto">
        {/* Left: Chat, Catalog, or Group Orders */}
        <section className="lg:col-span-8 bg-white rounded-2xl border border-stone-200 shadow-xs flex flex-col min-h-0 overflow-hidden">
          {activeTab === 'catalog' ? (
            <CatalogBrowser token={token} city={user.city} onCartChange={setCart} />
          ) : activeTab === 'group' ? (
            <GroupOrdersHub token={token} user={user} cart={cart} onOpenGroup={openGroupOrder} />
          ) : (
            <>
              {/* Chat Header */}
              <div className="px-4 py-2.5 border-b border-stone-100 flex items-center justify-between bg-stone-50/70">
                <div className="flex items-center gap-2 text-xs">
                  <Sparkles className="w-4 h-4 text-orange-500" />
                  <span className="font-semibold text-stone-800">Genie AI Ordering Assistant</span>
                  {llmInfo && (
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-medium ${
                        llmInfo.provider === 'none'
                          ? 'bg-red-100 text-red-700'
                          : 'bg-emerald-50 text-emerald-700'
                      }`}
                    >
                      {llmInfo.provider === 'none' ? 'Add API key in .env' : `${llmInfo.provider} · ${llmInfo.model}`}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <span className="hidden sm:inline-flex items-center gap-1 text-[11px] text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full">
                    <ShieldCheck className="w-3 h-3" /> Guardrails Active
                  </span>
                  {messages.length > 0 && (
                    <button
                      onClick={handleResetChat}
                      className="text-xs text-stone-400 hover:text-stone-700 flex items-center gap-1 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" /> Reset
                    </button>
                  )}
                </div>
              </div>

              {/* Preference Memory Banner (G2) */}
              {preferences?.suggestion && (
                <div className="px-4 py-2 bg-amber-50 border-b border-amber-200/70 flex items-center justify-between gap-2 text-xs">
                  <span className="text-amber-900">
                    <strong>Genie remembers:</strong> {preferences.suggestion}
                  </span>
                  <button
                    onClick={() => sendMessage(`Order my usual: ${preferences.usual_dishes[0]?.name} from ${preferences.usual_dishes[0]?.restaurant_name}`)}
                    className="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-semibold text-[11px] shrink-0 cursor-pointer"
                  >
                    Order Usual
                  </button>
                </div>
              )}

              {/* Messages */}
              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                {messages.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center max-w-lg mx-auto py-8">
                    <div className="w-12 h-12 rounded-2xl bg-orange-100 text-orange-600 flex items-center justify-center mb-3">
                      <Bot className="w-6 h-6" />
                    </div>
                    <h2 className="text-lg font-bold text-stone-900 mb-1">
                      Hi {user.name.split(' ')[0]}, what are you craving in {user.city}?
                    </h2>
                    <p className="text-xs text-stone-500 mb-5 leading-relaxed">
                      Tell me by text or voice (English or Hinglish). I enforce your{' '}
                      <strong className="text-stone-700">{user.diet}</strong> diet
                      {user.allergens.length > 0 ? ` and block ${user.allergens.join(', ')}` : ''} automatically in code, and always ask before placing an order.
                    </p>
                    <div className="flex flex-wrap justify-center gap-2">
                      {STARTER_PROMPTS.map((p) => (
                        <button
                          key={p}
                          onClick={() => sendMessage(p)}
                          className="px-3 py-1.5 rounded-full bg-stone-100 hover:bg-orange-50 hover:text-orange-700 border border-stone-200 hover:border-orange-200 text-xs text-stone-700 transition cursor-pointer"
                        >
                          {p}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  messages.map((m) => {
                    if (m.role === 'system') {
                      return (
                        <div key={m.id} className="flex justify-center">
                          <div className="px-3.5 py-1.5 rounded-full bg-orange-50 border border-orange-200 text-orange-800 text-xs font-medium">
                            🛵 {m.content}
                          </div>
                        </div>
                      );
                    }

                    const isUser = m.role === 'user';
                    return (
                      <div key={m.id} className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
                        <div className={`max-w-[85%] space-y-2 ${isUser ? 'items-end' : 'items-start'}`}>
                          {!isUser && m.toolCalls && m.toolCalls.length > 0 && (
                            <div className="space-y-1.5">
                              {m.toolCalls.map((tc) => (
                                <ToolTraceCard key={tc.id} trace={tc} />
                              ))}
                            </div>
                          )}

                          {(m.content || m.streaming) && (
                            <div
                              className={`px-4 py-2.5 rounded-2xl text-sm whitespace-pre-wrap leading-relaxed ${
                                isUser
                                  ? 'bg-orange-500 text-white rounded-br-sm'
                                  : 'bg-stone-100 text-stone-800 rounded-bl-sm'
                              }`}
                            >
                              {m.content || (m.streaming ? statusText || 'Thinking...' : '')}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
                {statusText && sending && (
                  <div className="text-[11px] text-stone-400 flex items-center gap-1.5 pl-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-orange-500 animate-ping" />
                    {statusText}
                  </div>
                )}
                <div ref={chatEndRef} />
              </div>

              {/* Composer + Voice Ordering (Bonus) */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendMessage();
                }}
                className="p-3 border-t border-stone-200 bg-stone-50/70 flex items-center gap-2"
              >
                {voiceSupported && (
                  <button
                    type="button"
                    onClick={toggleVoiceInput}
                    disabled={sending}
                    title={listening ? 'Stop voice input' : 'Order by voice (Speech-to-Text)'}
                    className={`p-2.5 rounded-xl border transition cursor-pointer shrink-0 ${
                      listening
                        ? 'bg-red-500 border-red-600 text-white animate-pulse'
                        : 'bg-white border-stone-300 text-stone-600 hover:bg-orange-50 hover:text-orange-600'
                    }`}
                  >
                    {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                  </button>
                )}

                <input
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  disabled={sending}
                  placeholder={
                    listening
                      ? 'Listening... speak your order now'
                      : 'Ask Genie: "spicy veg under ₹300 in 30 min", "make it two", or "yes"...'
                  }
                  className="flex-1 px-4 py-2.5 rounded-xl border border-stone-300 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-orange-500 disabled:bg-stone-100"
                />

                <button
                  type="submit"
                  disabled={sending || !input.trim()}
                  className="px-4 py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-semibold text-sm flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50 shrink-0"
                >
                  <Send className="w-4 h-4" />
                  <span className="hidden sm:inline">Send</span>
                </button>
              </form>
            </>
          )}
        </section>

        {/* Right: Live Cart & Order Tracker */}
        <aside className="lg:col-span-4 min-h-0 overflow-hidden">
          <CartPanel
            token={token}
            cart={cart}
            orders={orders}
            onCartChange={setCart}
            onOrderPlaced={(ord) => {
              setOrders((prev) => [ord, ...prev]);
              api.getProfile(token).then((r) => setPreferences(r.preferences)).catch(() => {});
            }}
            onOrderUpdated={(ord) => {
              setOrders((prev) => prev.map((o) => (o.order_id === ord.order_id ? ord : o)));
            }}
            onStartGroupOrder={handleStartGroupFromCart}
          />
        </aside>
      </main>

      {showProfile && (
        <ProfileModal
          user={user}
          token={token}
          onClose={() => setShowProfile(false)}
          onUpdated={(u) => {
            setUser(u);
            api.getCart(token).then(setCart).catch(() => {});
          }}
        />
      )}
    </div>
  );
}
