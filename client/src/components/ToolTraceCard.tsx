import { useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronRight, Loader2, ShieldAlert, Wrench } from 'lucide-react';
import type { ToolTraceItem } from '../types';

export function ToolTraceCard({ trace }: { trace: ToolTraceItem }) {
  const [open, setOpen] = useState(false);

  return (
    <div
      className={`rounded-xl border text-xs overflow-hidden ${
        trace.isError
          ? 'bg-red-50/70 border-red-200'
          : trace.pending
            ? 'bg-amber-50/70 border-amber-200'
            : 'bg-stone-50 border-stone-200'
      }`}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-3 py-2 flex items-center justify-between gap-2 hover:bg-black/5 transition cursor-pointer text-left"
      >
        <div className="flex items-center gap-2 min-w-0">
          {trace.pending ? (
            <Loader2 className="w-3.5 h-3.5 text-amber-600 animate-spin shrink-0" />
          ) : trace.isError ? (
            <ShieldAlert className="w-3.5 h-3.5 text-red-600 shrink-0" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          )}
          <Wrench className="w-3 h-3 text-stone-400 shrink-0" />
          <span className="font-mono font-semibold text-stone-800">{trace.name}</span>
          <span className="font-mono text-[11px] text-stone-500 truncate">
            ({Object.entries(trace.args || {})
              .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
              .join(', ')})
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {typeof trace.durationMs === 'number' && (
            <span className="text-[10px] text-stone-400 font-mono">{trace.durationMs}ms</span>
          )}
          {trace.isError && (
            <span className="px-1.5 py-0.5 rounded bg-red-100 text-red-700 font-semibold text-[10px]">BLOCKED</span>
          )}
          {open ? <ChevronDown className="w-3.5 h-3.5 text-stone-400" /> : <ChevronRight className="w-3.5 h-3.5 text-stone-400" />}
        </div>
      </button>

      {open && (
        <div className="px-3 pb-3 pt-1 border-t border-stone-200/70 space-y-2 bg-white/70">
          <div>
            <div className="text-[10px] uppercase tracking-wider font-semibold text-stone-400 mb-0.5">Arguments</div>
            <pre className="text-[11px] font-mono bg-stone-900 text-stone-100 p-2 rounded-lg overflow-x-auto max-h-36">
              {JSON.stringify(trace.args, null, 2)}
            </pre>
          </div>
          {trace.result !== undefined && (
            <div>
              <div className="text-[10px] uppercase tracking-wider font-semibold text-stone-400 mb-0.5">MCP Output</div>
              <pre className="text-[11px] font-mono bg-stone-900 text-stone-100 p-2 rounded-lg overflow-x-auto max-h-56">
                {typeof trace.result === 'string' ? trace.result : JSON.stringify(trace.result, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
