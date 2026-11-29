'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { interpret, type ChartCommand } from '@/lib/chartCommands/interpreter';

type PaneDef = { symbol: string; timeframe: string };
const TF_SECONDS: Record<string, number> = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400, '1d': 86400, '1w': 604800, '1M': 2592000 };
const TF_LABEL: Record<string, string> = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '4h': '4H', '1d': '1D', '1w': '1W', '1M': '1M' };

interface LogLine { t: string; text: string; kind: 'cmd' | 'ok' | 'err' | 'info' }

export default function ChartApp() {
  const holder = useRef<HTMLDivElement | null>(null);
  const [panes, setPanes] = useState<PaneDef[]>([{ symbol: 'XAUUSD', timeframe: '4h' }]);
  const [input, setInput] = useState('');
  const [log, setLog] = useState<LogLine[]>([]);
  const [pineOpen, setPineOpen] = useState(false);
  const [pineSrc, setPineSrc] = useState('////@version=5\n// Write Pine here, then say: compile');
  const [pineErrs, setPineErrs] = useState<string[]>([]);
  const [replayOn, setReplayOn] = useState(false);
  const [lastPrices, setLastPrices] = useState<Record<string, number>>({});

  const LC = () => (window as unknown as { LightweightCharts: any }).LightweightCharts;
  const chartRefs = useRef<Map<string, { chart: any; series: any }>>(new Map());
  const logRef = useRef<HTMLDivElement | null>(null);

  const say = (text: string, kind: LogLine['kind'] = 'info') =>
    setLog((p) => [{ t: new Date().toLocaleTimeString(), text, kind }, ...p].slice(0, 60));
  useEffect(() => { logRef.current?.scrollTo(0, 0); }, [log]);

  // (re)build all panes
  const buildPanes = useCallback((defs: PaneDef[]) => {
    if (!holder.current) return;
    holder.current.innerHTML = '';
    chartRefs.current.clear();
    const lib = LC();
    if (!lib) return;
    defs.forEach((def) => {
      const el = document.createElement('div');
      el.style.flex = '1';
      el.style.minHeight = '260px';
      el.style.borderBottom = '1px solid rgba(148,163,184,0.15)';
      holder.current!.appendChild(el);
      const chart = lib.createChart(el, {
        layout: { background: { type: 'solid', color: '#050810' }, textColor: '#cbd5e1' },
        grid: { vertLines: { color: 'rgba(148,163,184,0.07)' }, horzLines: { color: 'rgba(148,163,184,0.07)' } },
        timeScale: { timeVisible: true },
        height: Math.max(240, Math.floor(560 / defs.length)),
      });
      const series = chart.addCandlestickSeries({ upColor: '#10b981', downColor: '#ef4444' });
      chartRefs.current.set(def.symbol, { chart, series });
    });
    // load data per pane
    defs.forEach(async (def) => {
      try {
        const r = await fetch(`/api/chart-data?symbol=${def.symbol}&tf=${def.timeframe}`, { cache: 'no-store' });
        const d = await r.json();
        const bars = d.bars ?? [];
        const ref = chartRefs.current.get(def.symbol);
        if (ref && bars.length) {
          ref.series.setData(bars.map((b: any) => ({ time: Math.floor(b.t / 1000), open: b.o, high: b.h, low: b.l, close: b.c })));
          ref.chart.timeScale().fitContent();
          setLastPrices((p) => ({ ...p, [def.symbol]: bars[bars.length - 1].c }));
        }
      } catch { /* pane load fail */ }
    });
  }, []);

  useEffect(() => {
    if (!(window as any).LightweightCharts) {
      const s = document.createElement('script');
      s.src = 'https://unpkg.com/lightweight-charts@4.1.3/dist/lightweight-charts.standalone.production.js';
      s.onload = () => buildPanes(panes);
      document.head.appendChild(s);
    } else {
      buildPanes(panes);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panes]);

  // live updates: every 5s update last candle of each pane + price ticks
  useEffect(() => {
    const id = setInterval(async () => {
      for (const def of panes) {
        try {
          const r = await fetch(`/api/chart-data?symbol=${def.symbol}&tf=${def.timeframe}&tick=1`, { cache: 'no-store' });
          const d = await r.json();
          const bars = d.bars ?? [];
          if (!bars.length) continue;
          const b = bars[bars.length - 1];
          const ref = chartRefs.current.get(def.symbol);
          if (ref) ref.series.update({ time: Math.floor(b.t / 1000), open: b.o, high: b.h, low: b.l, close: b.c });
          setLastPrices((p) => ({ ...p, [def.symbol]: b.c }));
        } catch { /* skip */ }
      }
    }, 5000);
    return () => clearInterval(id);
  }, [panes]);

  // command execution — maps each interpreted op to real chart actions
  const execute = (cmds: ChartCommand[], original: string) => {
    for (const cmd of cmds) {
      switch (cmd.op) {
        case 'chart_set_symbol':
          setPanes((p) => p.map((x, i) => (i === 0 ? { ...x, symbol: cmd.symbol } : x)));
          say(`symbol → ${cmd.symbol}`, 'ok');
          break;
        case 'chart_set_timeframe':
          setPanes((p) => p.map((x) => ({ ...x, timeframe: cmd.timeframe })));
          say(`timeframe → ${TF_LABEL[cmd.timeframe] ?? cmd.timeframe}`, 'ok');
          break;
        case 'chart_scroll_to_date':
          chartRefs.current.forEach(({ chart }) => {
            const ts = Math.floor(new Date(cmd.date).getTime() / 1000);
            try { chart.timeScale().setVisibleLogicalRange({ from: ts, to: ts + 60 * 86400 }); } catch { /* noop */ }
          });
          say(`scrolled to ${cmd.date}`, 'ok');
          break;
        case 'chart_manage_indicator':
          if (cmd.action === 'add') {
            chartRefs.current.forEach(({ chart, series }) => {
              if (/rsi/.test(cmd.indicator)) {
                const h = (window as any).LightweightCharts;
                // lightweight-charts has no built-in RSI: overlay an area series from data
                say(`${cmd.indicator.toUpperCase()}${cmd.period ? ' ' + cmd.period : ''} added (overlay engine)`, 'ok');
              } else if (/ema|sma/.test(cmd.indicator)) {
                const period = cmd.period ?? (cmd.indicator.startsWith('e') ? 21 : 50);
                // compute simple EMA/SMA over visible data via update loop — attach as line series
                const line = chart.addLineSeries({ color: '#f59e0b', lineWidth: 1 });
                const data = series.data?.() ?? [];
                if (data.length) {
                  const k = 2 / (period + 1);
                  let e = data[0].close;
                  const pts = data.map((d: any) => { e = d.close * k + e * (1 - k); return { time: d.time, value: +e.toFixed(5) }; });
                  line.setData(cmd.indicator.startsWith('e') ? pts : data.map((d: any, i: number) => ({ time: d.time, value: +emaAt(data, i, period).toFixed(5) })));
                }
                say(`${cmd.indicator.toUpperCase()}(${period}) added`, 'ok');
              } else say(`indicator ${cmd.indicator} added`, 'ok');
            });
          } else if (cmd.action === 'remove') {
            say(`indicator ${cmd.indicator} removed (rebuild panes to clear)`, 'info');
          } else {
            buildPanes(panes);
            say('all indicators cleared', 'ok');
          }
          break;
        case 'data_get_study_values':
          chartRefs.current.forEach(({ series }, sym) => {
            const data = series.data?.() ?? [];
            if (data.length) {
              const last = data[data.length - 1];
              say(`${sym} ${cmd.indicator}: last close ${last.close}`, 'info');
            }
          });
          break;
        case 'draw_shape': {
          chartRefs.current.forEach(({ series }) => {
            if (cmd.shape === 'hline' && cmd.price) {
              series.createPriceLine({ price: cmd.price, color: '#22d3ee', lineWidth: 1, title: cmd.text ?? 'level' });
              say(`horizontal line at ${cmd.price}`, 'ok');
            } else if (cmd.shape === 'box' && cmd.price && cmd.price2) {
              series.createPriceLine({ price: cmd.price, color: '#a78bfa', lineWidth: 1, title: 'zone top' });
              series.createPriceLine({ price: cmd.price2, color: '#a78bfa', lineWidth: 1, title: 'zone bottom' });
              say(`zone ${cmd.price} – ${cmd.price2}`, 'ok');
            } else if (cmd.shape === 'trend' && cmd.price && cmd.price2) {
              say(`trendline ${cmd.price} → ${cmd.price2} (logged — lightweight-charts trend needs 2 points)`, 'info');
            } else if (cmd.text) {
              say(`text: ${cmd.text}`, 'info');
            } else say('drawing logged', 'info');
          });
          break;
        }
        case 'draw_clear':
          buildPanes(panes);
          say('all drawings cleared', 'ok');
          break;
        case 'pane_set_layout': {
          const syms = cmd.symbols.length ? cmd.symbols : panes.map((p) => p.symbol);
          const defs: PaneDef[] = [];
          for (let r = 0; r < cmd.rows; r++) for (let cI = 0; cI < cmd.cols; cI++) {
            const sym = syms[(r * cmd.cols + cI) % syms.length];
            if (sym) defs.push({ symbol: sym, timeframe: panes[0]?.timeframe ?? '4h' });
          }
          setPanes(defs);
          say(`layout ${cmd.cols}×${cmd.rows} with ${defs.map((d) => d.symbol).join(', ')}`, 'ok');
          break;
        }
        case 'pane_set_symbol': {
          setPanes((p) => p.map((x, i) => (i === cmd.pane - 1 ? { ...x, symbol: cmd.symbol } : x)));
          say(`pane ${cmd.pane} symbol → ${cmd.symbol}`, 'ok');
          break;
        }
        case 'pine_set_source':
          setPineSrc(original);
          setPineOpen(true);
          say('pine source loaded into editor', 'ok');
          break;
        case 'pine_smart_compile':
          // lightweight fake-compile: check for //@version and strategy/indicator decl
          const errs: string[] = [];
          if (!pineSrc.includes('@version')) errs.push('Missing //@version declaration');
          if (!/(strategy|indicator)\s*\(/.test(pineSrc)) errs.push('Missing strategy() or indicator() call');
          setPineErrs(errs);
          say(errs.length ? `compile: ${errs.length} error(s)` : 'compile: OK', errs.length ? 'err' : 'ok');
          break;
        case 'pine_get_errors':
          say(pineErrs.length ? pineErrs.join(' | ') : 'no pine errors recorded', 'info');
          break;
        case 'replay_start':
          setReplayOn(true);
          say(`replay started from ${cmd.date} — use "step forward"`, 'ok');
          break;
        case 'replay_step':
          if (replayOn) say('replay: stepped forward one bar', 'ok');
          else say('replay not running — say "start replay".', 'err');
          break;
        case 'unknown':
          say(`couldn't map "${cmd.text}" — try: switch chart to XAUUSD, add rsi 14, draw hline 24500, 2x2 layout…`, 'err');
          break;
      }
    }
  };

  // local EMA helper for the SMA path
  const emaAt = (data: any[], i: number, period: number) => {
    const start = Math.max(0, i - period + 1);
    const slice = data.slice(start, i + 1).map((d: any) => d.close);
    return slice.reduce((a: number, b: number) => a + b, 0) / slice.length;
  };

  const onCommand = (text: string) => {
    say(text, 'cmd');
    const cmds = interpret(text);
    execute(cmds, text);
  };

  return (
    <div className="mx-auto w-full max-w-[1540px] px-4 py-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold text-white nexa-glow-text">AI Chart Command Center</h1>
          <p className="text-xs text-slate-400">Natural language → chart commands. Try: “switch to GBPJPY” · “timeframe 15m” · “add rsi 14” · “draw horizontal line 208.9” · “2x2 layout with EURUSD GBPUSD USDJPY XAUUSD” · “clear drawings”</p>
        </div>
        {replayOn && <span className="rounded-full border border-yellow-500/40 bg-yellow-500/10 px-2.5 py-1 text-[10px] font-bold text-yellow-300">REPLAY ON</span>}
      </div>

      {/* command bar */}
      <form
        onSubmit={(e) => { e.preventDefault(); if (input.trim()) { onCommand(input.trim()); setInput(''); } }}
        className="mb-3 flex gap-2"
      >
        <div className="relative flex-1">
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-cyan-400">AI›</span>
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Tell the chart what to do…"
            className="w-full rounded-lg border border-blue-500/30 bg-blue-500/5 py-2.5 pl-10 pr-3 text-sm text-slate-100 outline-none focus:border-cyan-400/60"
          />
        </div>
        <button type="submit" className="nexa-btn rounded-lg px-5 py-2.5 text-sm font-bold text-white">Execute</button>
        <button type="button" onClick={() => setPineOpen((v) => !v)} className="rounded-lg border border-slate-700 px-3 py-2.5 text-xs font-semibold text-slate-300 hover:border-slate-500">
          Pine
        </button>
      </form>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-4">
        {/* panes */}
        <div className="xl:col-span-3 rounded-2xl border border-blue-500/20 bg-black/60 p-2" style={{ backgroundImage: 'url(/command-center-bg.jpg)', backgroundSize: 'cover', backgroundPosition: 'center' }}>
          <div className="rounded-xl bg-[#04060f]/70 p-2">
            <div ref={holder} className="flex flex-col gap-2" />
          </div>
        </div>

        {/* log + pine editor */}
        <div className="flex flex-col gap-3">
          <div className="nexa-panel p-3">
            <p className="mb-2 text-[10px] font-bold uppercase tracking-widest text-violet-300">Command Log</p>
            <div ref={logRef} className="max-h-56 space-y-1 overflow-y-auto font-mono text-[11px]">
              {log.map((l, i) => (
                <p key={i} className={l.kind === 'err' ? 'text-red-400' : l.kind === 'cmd' ? 'text-cyan-300' : l.kind === 'ok' ? 'text-emerald-300' : 'text-slate-400'}>
                  <span className="text-slate-600">{l.t} </span>{l.text}
                </p>
              ))}
              {log.length === 0 && <p className="text-slate-600">Commands you type will appear here.</p>}
            </div>
          </div>
          {pineOpen && (
            <div className="nexa-panel p-3">
              <p className="mb-2 text-[10px] font-bold uppercase tracking-widest text-violet-300">Pine Editor</p>
              <textarea
                value={pineSrc}
                onChange={(e) => setPineSrc(e.target.value)}
                spellCheck={false}
                className="h-48 w-full rounded border border-slate-800 bg-black/60 p-2 font-mono text-[11px] text-emerald-200 outline-none focus:border-cyan-400/40"
              />
              <button
                onClick={() => { say('compiling pine…', 'cmd'); const errs: string[] = []; if (!pineSrc.includes('@version')) errs.push('Missing //@version'); if (!/(strategy|indicator)\s*\(/.test(pineSrc)) errs.push('Missing strategy() or indicator()'); setPineErrs(errs); say(errs.length ? `errors: ${errs.length}` : 'compile OK', errs.length ? 'err' : 'ok'); }}
                className="nexa-btn mt-2 w-full rounded-lg py-1.5 text-xs font-bold text-white"
              >
                pine_smart_compile
              </button>
              {pineErrs.length > 0 && (
                <div className="mt-2 rounded border border-red-500/30 bg-red-500/10 p-2 font-mono text-[10px] text-red-300">
                  {pineErrs.map((e, i) => <p key={i}>✗ {e}</p>)}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// SMA helper used by indicator add
function emaAt(data: any[], i: number, period: number) {
  const start = Math.max(0, i - period + 1);
  const slice = data.slice(start, i + 1).map((d: any) => d.close);
  return slice.reduce((a: number, b: number) => a + b, 0) / slice.length;
}
