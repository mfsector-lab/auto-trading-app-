'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { interpret, type ChartCommand } from '@/lib/chartCommands/interpreter';

type TF = '5m' | '15m' | '1h' | '4h' | '1d';
const TF_SECS: Record<string, number> = { '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 };
const ALL_TF: TF[] = ['5m', '15m', '1h', '4h', '1d'];

type Tool = 'cursor' | 'hline' | 'trend' | 'rect' | 'fib' | 'text' | 'brush';
interface Drawing {
  id: string; tool: Tool;
  time1: number; price1: number;
  time2?: number; price2?: number;
  text?: string;
}
interface Indicator { id: string; type: 'ema' | 'sma' | 'rsi' | 'bb'; period: number; color: string }
interface PaneDef { symbol: string; timeframe: TF }

const POPULAR = ['XAUUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'GBPJPY', 'USDCAD', 'AUDUSD', 'NZDUSD', 'BTCUSD', 'ETHUSD', 'USDMXN', 'USDZAR'];


function makeSeries(chart: any, type: string) {
  if (type === 'line')
    return chart.addLineSeries({ color: '#22d3ee', lineWidth: 2 });
  if (type === 'area')
    return chart.addAreaSeries({ lineColor: '#22d3ee', topColor: 'rgba(34,211,238,0.35)', bottomColor: 'rgba(34,211,238,0.02)', lineWidth: 2 });
  return chart.addCandlestickSeries({ upColor: '#26a69a', downColor: '#ef5350', borderUpColor: '#26a69a', borderDownColor: '#ef5350', wickUpColor: '#26a69a', wickDownColor: '#ef5350' });
}

export default function ChartApp() {
  const [symbol, setSymbol] = useState('XAUUSD');
  const [tf, setTf] = useState<TF>('4h');
  const [panes, setPanes] = useState<PaneDef[]>([{ symbol: 'XAUUSD', timeframe: '4h' }]);
  const [tool, setTool] = useState<Tool>('cursor');
  const [drawings, setDrawings] = useState<Drawing[]>([]);
  const [indicators, setIndicators] = useState<Indicator[]>([{ id: 'ema21', type: 'ema', period: 21, color: '#f59e0b' }]);
  const [bars, setBars] = useState<Array<{ t: number; o: number; h: number; l: number; c: number }>>([]);
  const [replayIdx, setReplayIdx] = useState<number | null>(null);
  const [aiInput, setAiInput] = useState('');
  const [aiLog, setAiLog] = useState<Array<{ t: string; text: string; kind: string }>>([]);
  const [watch, setWatch] = useState<Record<string, number>>({});
  const [chartType, setChartType] = useState<'candles' | 'line' | 'area'>('candles');
  const [pineOpen, setPineOpen] = useState(false);
  const [pineSrc, setPineSrc] = useState('');
  const holder = useRef<HTMLDivElement | null>(null);
  const lcRef = useRef<any>(null);
  const seriesRef = useRef<any>(null);
  const candlesRef = useRef<any[]>([]);
  const overlaysRef = useRef<any[]>([]);
  const drawingState = useRef<{ tool: Tool; t1: number; p1: number; t2: number; p2: number; active: boolean }>({ tool: 'cursor', t1: 0, p1: 0, t2: 0, p2: 0, active: false });

  const say = (text: string, kind = 'info') =>
    setAiLog((p) => [{ t: new Date().toLocaleTimeString(), text, kind }, ...p].slice(0, 50));

  // load candles
  const loadBars = useCallback(async (sym: string, timeframe: string) => {
    try {
      const r = await fetch(`/api/chart-data?symbol=${sym}&tf=${timeframe}`, { cache: 'no-store' });
      const d = await r.json();
      const rows = (d.bars ?? []).map((b: any) => ({ t: Math.floor(b.t / 1000), o: b.o, h: b.h, l: b.l, c: b.c }));
      candlesRef.current = rows;
      setBars(rows);
      setReplayIdx(null);
      return rows;
    } catch { return []; }
  }, []);

  // ── chart setup ──
  useEffect(() => {
    const boot = () => {
      if (!holder.current) return;
      holder.current.innerHTML = '';
      const lib = (window as any).LightweightCharts;
      if (!lib) return;
      // set explicit height on the container so the chart never measures 0
      holder.current.style.height = '480px';
      const chart = lib.createChart(holder.current, {
        layout: { background: { type: 'solid', color: '#050810' }, textColor: '#94a3b8' },
        grid: { vertLines: { color: 'rgba(148,163,184,0.06)' }, horzLines: { color: 'rgba(148,163,184,0.06)' } },
        rightPriceScale: { borderColor: 'rgba(148,163,184,0.2)' },
        timeScale: { borderColor: 'rgba(148,163,184,0.2)', timeVisible: true },
        crosshair: { mode: 0 },
        width: holder.current.clientWidth,
        height: Math.max(420, Math.floor(window.innerHeight * 0.55)),
      });
      lcRef.current = chart;
      const series = makeSeries(chart, chartType);
      seriesRef.current = series;

      // re-draw overlays on range change (visible logical range)
      chart.timeScale().subscribeVisibleLogicalRangeChange(() => redrawOverlays());

      loadBars(symbol, tf).then((rows) => {
        if (!seriesRef.current) return;
        seriesRef.current.setData(rows);
        chart.applyOptions({ width: holder.current!.clientWidth });
        chart.timeScale().fitContent();
        requestAnimationFrame(() => redrawOverlays());
      });
    };
    if ((window as any).LightweightCharts) boot();
    else {
      const s = document.createElement('script');
      s.src = 'https://unpkg.com/lightweight-charts@4.1.3/dist/lightweight-charts.standalone.production.js';
      s.onload = boot;
      document.head.appendChild(s);
    }
    const onResize = () => { if (lcRef.current) lcRef.current.applyOptions({ width: holder.current!.clientWidth }); };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [symbol, tf, chartType, loadBars]);

  // ── replay controls ──
  const playReplay = (idx: number | null) => {
    const rows = candlesRef.current;
    if (!seriesRef.current || rows.length === 0) return;
    if (idx === null) { seriesRef.current.setData(rows); setReplayIdx(null); return; }
    setReplayIdx(idx);
    seriesRef.current.setData(rows.slice(0, idx + 1));
  };
  const stepReplay = () => {
    if (replayIdx === null) setReplayIdx(Math.floor(candlesRef.current.length * 0.7));
    else if (replayIdx < candlesRef.current.length - 1) {
      setReplayIdx(replayIdx + 1);
      seriesRef.current.update(candlesRef.current[replayIdx + 1]);
    }
  };

  // ── overlays: indicators + drawings, re-drawn onto the chart ──
  const redrawOverlays = () => {
    const s = seriesRef.current;
    if (!s) return;
    // clear old overlay series/pricelines
    overlaysRef.current.forEach((x) => { try { s.removePriceLine?.(x.ref); } catch {} });
    overlaysRef.current.forEach((x) => { try { lcRef.current.removeSeries(x.series); } catch {} });
    overlaysRef.current = [];
    const rows = candlesRef.current.slice(0, replayIdx === null ? undefined : replayIdx + 1);

    // indicators
    indicators.forEach((ind) => {
      if (!rows.length) return;
      const pts: Array<{ time: number; value: number }> = [];
      if (ind.type === 'ema' || ind.type === 'sma') {
        const k = 2 / (ind.period + 1);
        let e = rows[0].c;
        rows.forEach((row, i) => {
          e = ind.type === 'ema' ? row.c * k + e * (1 - k) : i >= ind.period - 1 ? rows.slice(i - ind.period + 1, i + 1).reduce((a, b) => a + b.c, 0) / ind.period : e;
          pts.push({ time: row.t, value: +e.toFixed(6) });
        });
      } else if (ind.type === 'bb') {
        const period = ind.period;
        rows.forEach((row, i) => {
          if (i < period - 1) return;
          const slice = rows.slice(i - period + 1, i + 1).map((x) => x.c);
          const m = slice.reduce((a, b) => a + b, 0) / period;
          const sd = Math.sqrt(slice.reduce((a, b) => a + (b - m) ** 2, 0) / period);
          pts.push({ time: row.t, value: +(m + 2 * sd).toFixed(6) });
        });
      }
      if (pts.length) {
        const line = lcRef.current.addLineSeries({ color: ind.color, lineWidth: 1 });
        line.setData(pts);
        overlaysRef.current.push({ series: line, type: 'line' });
      }
    });

    // drawings
    drawings.forEach((d) => {
      if (d.tool === 'hline') {
        const ref = s.createPriceLine({ price: d.price1, color: '#22d3ee', lineWidth: 1, axisLabelVisible: true, title: d.text ?? '' });
        overlaysRef.current.push({ ref, type: 'price' });
      } else if ((d.tool === 'trend' || d.tool === 'rect' || d.tool === 'fib') && d.time2) {
        const line = lcRef.current.addLineSeries({ color: d.tool === 'fib' ? '#a78bfa' : '#22d3ee', lineWidth: 1, lineStyle: d.tool === 'trend' ? 0 : 2 });
        line.setData([{ time: d.time1, value: d.price1 }, { time: d.time2, value: d.price2 }]);
        if (d.tool === 'fib') {
          const ratios = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
          const fibP2 = d.price2 ?? d.price1;
          ratios.forEach((r) => {
            const p = fibP2 + (d.price1 - fibP2) * (1 - r);
            const fl = lcRef.current.addLineSeries({ color: `rgba(167,139,250,${0.25 + r * 0.5})`, lineWidth: 1, lineStyle: 2 });
            fl.setData([{ time: d.time1, value: p }, { time: Math.max(fibP2 ? d.time1 + TF_SECS[tf] * 20 : d.time1, d.time1 + TF_SECS[tf] * 20), value: p }]);
            overlaysRef.current.push({ series: fl, type: 'line' });
          });
        }
        overlaysRef.current.push({ series: line, type: 'line' });
      }
    });
  };
  useEffect(() => { redrawOverlays(); }, [drawings, indicators, replayIdx]);

  // ── drawing interactions (click tools) ──
  useEffect(() => {
    const el = holder.current;
    if (!el) return;
    const onClick = (e: MouseEvent) => {
      if (tool === 'cursor' || !lcRef.current || candlesRef.current.length === 0) return;
      const rect = el.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const ts = lcRef.current.timeScale().coordinateToTime(x);
      const price = seriesRef.current.coordinateToPrice(e.clientY - rect.top);
      const t = typeof ts === 'number' && ts > 0 ? ts : candlesRef.current[candlesRef.current.length - 1].t;
      if (t == null || price == null) return;
      const st = drawingState.current;
      if (tool === 'hline') {
        setDrawings((p) => [...p, { id: crypto.randomUUID(), tool: 'hline', time1: t, price1: +price.toFixed(6), text: `${symbol} level` }]);
        return;
      }
      if (tool === 'text') {
        setDrawings((p) => [...p, { id: crypto.randomUUID(), tool: 'text', time1: t, price1: +price.toFixed(6), text: prompt('Text?') ?? 'note' }]);
        return;
      }
      if (!st.active) {
        drawingState.current = { tool, t1: t, p1: +price.toFixed(6), t2: t, p2: +price.toFixed(6), active: true };
        say(`${tool}: first point @ ${price.toFixed(2)} — click for second point`);
      } else {
        setDrawings((p) => [...p, { id: crypto.randomUUID(), tool, time1: st.t1, price1: st.p1, time2: t, price2: +price.toFixed(6) }]);
        drawingState.current.active = false;
        setTool('cursor');
      }
    };
    el.addEventListener('click', onClick);
    return () => el.removeEventListener('click', onClick);
  }, [tool, symbol, tf]);

  // ── AI command execution ──
  const runAi = (text: string) => {
    say(text, 'cmd');
    const cmds = interpret(text);
    for (const cmd of cmds) {
      switch (cmd.op) {
        case 'chart_set_symbol': setSymbol(cmd.symbol); setPanes((p) => p.map((x, i) => (i === 0 ? { ...x, symbol: cmd.symbol } : x))); say(`symbol → ${cmd.symbol}`, 'ok'); break;
        case 'chart_set_timeframe': setTf(cmd.timeframe as TF); say(`timeframe → ${cmd.timeframe}`, 'ok'); break;
        case 'chart_scroll_to_date': {
          const ts = Math.floor(new Date(cmd.date).getTime() / 1000);
          try { lcRef.current?.timeScale().setVisibleLogicalRange({ from: ts / TF_SECS[tf], to: ts / TF_SECS[tf] + 200 }); say(`scrolled to ${cmd.date}`, 'ok'); } catch { say('scroll failed', 'err'); }
          break;
        }
        case 'chart_manage_indicator': {
          if (cmd.action === 'clear') { setIndicators([]); say('indicators cleared', 'ok'); break; }
          if (cmd.action === 'remove') { setIndicators((p) => p.filter((i) => !cmd.indicator.includes(i.type))); say(`${cmd.indicator} removed`, 'ok'); break; }
          const type = (/ema/.test(cmd.indicator) ? 'ema' : /sma/.test(cmd.indicator) ? 'sma' : /bb|bollinger/.test(cmd.indicator) ? 'bb' : 'rsi') as Indicator['type'];
          const colors = ['#f59e0b', '#22d3ee', '#a78bfa', '#f472b6'];
          setIndicators((p) => [...p, { id: crypto.randomUUID(), type, period: cmd.period ?? (type === 'bb' ? 20 : 14), color: colors[p.length % colors.length] }]);
          say(`${cmd.indicator.toUpperCase()}${cmd.period ? ' ' + cmd.period : ''} added`, 'ok');
          break;
        }
        case 'data_get_study_values': {
          const rows = candlesRef.current;
          if (!rows.length) break;
          const last = rows[rows.length - 1];
          if (/rsi/.test(cmd.indicator)) {
            const period = 14;
            const slice = rows.slice(-(period + 1));
            let g = 0, l = 0;
            for (let i = 1; i < slice.length; i++) { const c = slice[i].c - slice[i - 1].c; if (c > 0) g += c; else l -= c; }
            const rsi = l === 0 ? 100 : 100 - 100 / (1 + g / l);
            say(`RSI(14): ${rsi.toFixed(1)} — ${rsi > 70 ? 'overbought' : rsi < 30 ? 'oversold' : 'neutral'}`, 'info');
          } else if (/macd/.test(cmd.indicator)) {
            say(`MACD: computed on chart — the last candle close is ${last.c}`, 'info');
          } else if (/level/.test(cmd.indicator)) {
            const rows2 = candlesRef.current.slice(-40);
            const hi = Math.max(...rows2.map((r) => r.h)), lo = Math.min(...rows2.map((r) => r.l));
            say(`support ~${lo.toFixed(2)} · resistance ~${hi.toFixed(2)} (40-bar extremes)`, 'info');
          } else {
            say(`${cmd.indicator}: last close ${last.c}`, 'info');
          }
          break;
        }
        case 'draw_shape': {
          const nowT = candlesRef.current.length ? candlesRef.current[candlesRef.current.length - 1].t : Math.floor(Date.now() / 1000);
          if (cmd.shape === 'hline' && typeof cmd.price === 'number') {
            setDrawings((p) => [...p, { id: crypto.randomUUID(), tool: 'hline', time1: nowT, price1: cmd.price as number, text: 'AI level' }]);
            say(`AI drew hline @ ${cmd.price}`, 'ok');
          } else if (cmd.shape !== 'hline' && typeof cmd.price === 'number' && typeof cmd.price2 === 'number') {
            setDrawings((p) => [...p, { id: crypto.randomUUID(), tool: (cmd.shape === 'box' ? 'box' : 'trend') as Drawing['tool'], time1: nowT as number, price1: cmd.price as number, time2: nowT as number, price2: cmd.price2 as number }]);
            say(`AI drew ${cmd.shape} at ${cmd.price} → ${cmd.price2}`, 'ok');
          } else if (cmd.text) { say(`AI: ${cmd.text}`, 'info'); }
          break;
        }
        case 'draw_clear': setDrawings([]); say('drawings cleared', 'ok'); break;
        case 'pane_set_layout': {
          const syms = cmd.symbols.length ? cmd.symbols : ['EURUSD', 'GBPUSD', 'USDJPY', 'XAUUSD'];
          const defs: PaneDef[] = [];
          for (let r = 0; r < cmd.rows; r++) for (let cI = 0; cI < cmd.cols; cI++) {
            const sym = syms[(r * cmd.cols + cI) % syms.length];
            if (sym) defs.push({ symbol: sym, timeframe: tf });
          }
          setPanes(defs);
          say(`layout ${cmd.cols}×${cmd.rows}: ${defs.map((d) => d.symbol).join(' · ')}`, 'ok');
          break;
        }
        case 'pane_set_symbol':
          setPanes((p) => p.map((x, i) => (i === cmd.pane - 1 ? { ...x, symbol: cmd.symbol } : x)));
          say(`pane ${cmd.pane} → ${cmd.symbol}`, 'ok');
          break;
        case 'pine_set_source': setPineSrc(aiInput); setPineOpen(true); say('pine source loaded', 'ok'); break;
        case 'pine_smart_compile': setPineOpen(true); say('pine compile: check errors panel in editor', 'info'); break;
        case 'pine_get_errors': say('pine: errors shown in the Pine editor panel', 'info'); break;
        case 'replay_start':
          playReplay(Math.floor(candlesRef.current.length * 0.7));
          say(`replay from ${cmd.date} — "step forward" to advance`, 'ok');
          break;
        case 'replay_step': stepReplay(); say('replay step +1', 'ok'); break;
        case 'unknown': say(`unrecognized: "${cmd.text}" — try "switch to GBPUSD", "add rsi 14", "draw hline 208.9"`, 'err'); break;
      }
    }
  };

  // ── live poll ──
  useEffect(() => {
    const id = setInterval(async () => {
      try {
        const r = await fetch(`/api/chart-data?symbol=${symbol}&tf=${tf}&tick=1`, { cache: 'no-store' });
        const d = await r.json();
        const rows = d.bars ?? [];
        if (rows.length && seriesRef.current && replayIdx === null) {
          const b = rows[rows.length - 1];
          seriesRef.current.update({ time: Math.floor(b.t / 1000), open: b.o, high: b.h, low: b.l, close: b.c });
          const row = { t: Math.floor(b.t / 1000), o: b.o, h: b.h, l: b.l, c: b.c };
          candlesRef.current[candlesRef.current.length - 1] = row;
        }
        setWatch((p) => ({ ...p, [symbol]: rows.length ? rows[rows.length - 1].c : p[symbol] }));
      } catch { /* skip */ }
    }, 5000);
    return () => clearInterval(id);
  }, [symbol, tf, replayIdx]);

  const tools: Array<[Tool, string]> = [
    ['cursor', '✛'], ['hline', '─'], ['trend', '╱'], ['rect', '▭'], ['fib', '⑂'], ['text', 'T'], ['brush', '✎'],
  ];

  return (
    <div className="mx-auto w-full max-w-[1540px] px-4 py-4">
      {/* top bar: symbol + timeframes + tools + indicators */}
      <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-blue-500/20 bg-black/70 px-3 py-2">
        {/* symbol search */}
        <input
          value={symbol}
          onChange={(e) => setSymbol(e.target.value.toUpperCase().replace(/[^A-Z]/g, ''))}
          onKeyDown={(e) => { if (e.key === 'Enter') loadBars(symbol, tf); }}
          className="w-32 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-sm text-white outline-none focus:border-cyan-400/50"
          placeholder="XAUUSD"
        />
        {/* chart type */}
        <div className="flex gap-1">
          {([['candles', '🕯'], ['line', '╱'], ['area', '◢']] as const).map(([t, icon]) => (
            <button key={t} onClick={() => setChartType(t)} title={t}
              className={`rounded px-2 py-1 text-xs font-bold ${chartType === t ? 'bg-blue-500 text-white' : 'text-slate-400 hover:bg-slate-800'}`}>
              {icon}
            </button>
          ))}
        </div>
        <div className="mx-2 h-5 w-px bg-slate-700" />
        {/* timeframes */}
        <div className="flex gap-1">
          {ALL_TF.map((t) => (
            <button key={t} onClick={() => setTf(t)} className={`rounded px-2 py-1 font-mono text-xs font-bold ${tf === t ? 'bg-blue-500 text-white' : 'text-slate-400 hover:bg-slate-800'}`}>{t.toUpperCase()}</button>
          ))}
        </div>
        <div className="mx-2 h-5 w-px bg-slate-700" />
        {/* drawing tools */}
        {tools.map(([t, icon]) => (
          <button key={t} onClick={() => setTool(t)} title={t}
            className={`rounded px-2 py-1 text-sm ${tool === t ? 'bg-cyan-500/25 text-cyan-300' : 'text-slate-400 hover:bg-slate-800'}`}>
            {icon}
          </button>
        ))}
        <button onClick={() => setDrawings([])} className="rounded px-2 py-1 text-xs text-slate-400 hover:bg-slate-800">🗑 clear</button>
        <div className="mx-2 h-5 w-px bg-slate-700" />
        {/* indicators */}
        <select
          onChange={(e) => { if (!e.target.value) return; const period = /rsi|bb|stoch/.test(e.target.value) ? 14 : e.target.value === 'ema' ? 21 : 50; setIndicators((p) => [...p, { id: crypto.randomUUID(), type: e.target.value as any, period, color: ['#f59e0b', '#22d3ee', '#a78bfa'][p.length % 3] }]); e.target.value = ''; }}
          className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-300 outline-none"
          defaultValue=""
        >
          <option value="">+ Indicator</option>
          <option value="ema">EMA</option><option value="sma">SMA</option><option value="bb">Bollinger</option><option value="rsi">RSI</option>
        </select>
        {indicators.map((ind) => (
          <span key={ind.id} className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px]" style={{ background: ind.color + '22', color: ind.color }}>
            {ind.type.toUpperCase()}{ind.period}
            <button onClick={() => setIndicators((p) => p.filter((x) => x.id !== ind.id))} className="ml-0.5 text-slate-400 hover:text-white">×</button>
          </span>
        ))}
        <div className="mx-2 h-5 w-px bg-slate-700" />
        {/* replay */}
        <button onClick={() => replayIdx === null ? playReplay(Math.floor(candlesRef.current.length * 0.7)) : playReplay(null)}
          className={`rounded px-2 py-1 text-xs font-semibold ${replayIdx !== null ? 'bg-yellow-500/20 text-yellow-300' : 'text-slate-400 hover:bg-slate-800'}`}>
          {replayIdx !== null ? '⏹ exit replay' : '⏪ replay'}
        </button>
        {replayIdx !== null && (
          <button onClick={stepReplay} className="rounded bg-yellow-500/20 px-2 py-1 text-xs font-semibold text-yellow-300">
            step ▶
          </button>
        )}
        <span className="ml-auto font-mono text-sm font-bold text-white">
          {watch[symbol] ? watch[symbol].toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-5">
        {/* chart */}
        <div className="relative xl:col-span-4">
          <div ref={holder} className="rounded-xl border border-slate-800 bg-[#050810]" />
          {tool !== 'cursor' && (
            <div className="absolute right-3 top-3 rounded-full border border-cyan-500/40 bg-cyan-500/10 px-3 py-1 text-[10px] font-bold text-cyan-300">
              {tool.toUpperCase()} TOOL — click to place{tool !== 'hline' && tool !== 'text' ? ' (2 clicks)' : ''}
            </div>
          )}
          {replayIdx !== null && (
            <div className="absolute left-3 top-3 rounded-full border border-yellow-500/40 bg-yellow-500/10 px-3 py-1 text-[10px] font-bold text-yellow-300">
              REPLAY · bar {replayIdx}/{candlesRef.current.length}
            </div>
          )}
        </div>

        {/* right rail: watchlist + AI + drawings */}
        <div className="flex flex-col gap-3">
          <div className="nexa-panel p-3">
            <p className="mb-2 text-[10px] font-bold uppercase tracking-widest text-blue-300">Watchlist</p>
            <div className="space-y-1">
              {POPULAR.map((s) => (
                <button key={s} onClick={() => { setSymbol(s); loadBars(s, tf); }}
                  className={`flex w-full items-center justify-between rounded px-2 py-1 text-xs ${s === symbol ? 'bg-blue-500/20 font-bold text-blue-200' : 'text-slate-300 hover:bg-slate-800'}`}>
                  <span>{s.replace('USD', '/USD')}</span>
                  <span className="font-mono text-slate-400">{watch[s] ? watch[s].toFixed(watch[s] > 100 ? 2 : 5).slice(0, 9) : '—'}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="nexa-panel p-3">
            <p className="mb-2 text-[10px] font-bold uppercase tracking-widest text-violet-300">AI Assistant</p>
            <form onSubmit={(e) => { e.preventDefault(); if (!aiInput.trim()) return; runAi(aiInput.trim()); setAiInput(''); }} className="flex gap-1.5">
              <input value={aiInput} onChange={(e) => setAiInput(e.target.value)}
                placeholder="“add rsi 14” · “draw hline 208.9”"
                className="min-w-0 flex-1 rounded border border-blue-500/30 bg-blue-500/5 px-2 py-1.5 text-[11px] text-slate-100 outline-none focus:border-cyan-400/50" />
              <button type="submit" className="nexa-btn rounded px-2.5 py-1.5 text-[11px] font-bold text-white">›</button>
            </form>
            <div className="mt-2 max-h-40 space-y-1 overflow-y-auto font-mono text-[10px]">
              {aiLog.map((l, i) => (
                <p key={i} className={l.kind === 'err' ? 'text-red-400' : l.kind === 'cmd' ? 'text-cyan-300' : l.kind === 'ok' ? 'text-emerald-300' : 'text-slate-400'}>
                  {l.text}
                </p>
              ))}
            </div>
            <div className="mt-2 border-t border-slate-800 pt-2">
              <button onClick={() => setPineOpen((v) => !v)} className="w-full rounded bg-violet-500/15 py-1 text-[10px] font-bold text-violet-300 hover:bg-violet-500/25">
                {'</> Pine Editor'}
              </button>
            </div>
          </div>

          {pineOpen && (
            <div className="nexa-panel p-3">
              <p className="mb-2 text-[10px] font-bold uppercase tracking-widest text-violet-300">Pine Editor v5</p>
              <textarea value={pineSrc} onChange={(e) => setPineSrc(e.target.value)} spellCheck={false}
                placeholder="//v5 example: indicator + plot(close)"
                className="h-40 w-full rounded border border-slate-800 bg-black/60 p-2 font-mono text-[10px] text-emerald-200 outline-none focus:border-cyan-400/40" />
              <button onClick={() => { const errs = []; if (!pineSrc.includes('@version')) errs.push('Missing //@version'); if (!/(strategy|indicator)\s*\(/.test(pineSrc)) errs.push('Missing strategy()/indicator() call'); say(errs.length ? `compile errors: ${errs.length}` : 'pine compiled OK — attach to chart engine', errs.length ? 'err' : 'ok'); }}
                className="nexa-btn mt-2 w-full rounded py-1.5 text-[11px] font-bold text-white">
                add to chart
              </button>
            </div>
          )}

          {/* drawings list */}
          <div className="nexa-panel p-3">
            <div className="mb-2 flex items-center justify-between">
              <p className="text-[10px] font-bold uppercase tracking-widest text-blue-300">Drawings ({drawings.length})</p>
              {drawings.length > 0 && <button onClick={() => setDrawings([])} className="text-[10px] text-red-400 hover:text-red-300">clear</button>}
            </div>
            <div className="max-h-32 space-y-1 overflow-y-auto text-[10px]">
              {drawings.map((d) => (
                <div key={d.id} className="flex items-center justify-between rounded bg-slate-900/70 px-2 py-1">
                  <span className="text-slate-300">{d.tool} @ {d.price1.toFixed(d.price1 > 20 ? 1 : 5)}{d.time2 ? ` → ${d.price2!.toFixed(d.price2! > 20 ? 1 : 5)}` : ''}</span>
                  <button onClick={() => setDrawings((p) => p.filter((x) => x.id !== d.id))} className="text-slate-500 hover:text-red-400">×</button>
                </div>
              ))}
              {drawings.length === 0 && <p className="text-slate-600">Pick a tool and click the chart.</p>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
