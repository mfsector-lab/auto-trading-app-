/**
 * Natural-language → chart command interpreter.
 * Mirrors TradingView-style tool patterns the user requested:
 *   chart_set_symbol, chart_set_timeframe, chart_scroll_to_date,
 *   chart_manage_indicator, data_get_study_values,
 *   draw_shape, draw_clear, pine_set_source, pine_smart_compile,
 *   pane_set_layout, pane_set_symbol, replay_start, replay_step
 */

export type ChartCommand =
  | { op: 'chart_set_symbol'; symbol: string }
  | { op: 'chart_set_timeframe'; timeframe: string }
  | { op: 'chart_scroll_to_date'; date: string }
  | { op: 'chart_manage_indicator'; action: 'add' | 'remove' | 'clear'; indicator: string; period?: number }
  | { op: 'data_get_study_values'; indicator: string }
  | { op: 'draw_shape'; shape: 'hline' | 'trend' | 'box' | 'text'; price?: number; price2?: number; text?: string }
  | { op: 'draw_clear' }
  | { op: 'pine_set_source'; source: string }
  | { op: 'pine_smart_compile' }
  | { op: 'pine_get_errors' }
  | { op: 'pane_set_layout'; cols: number; rows: number; symbols: string[] }
  | { op: 'pane_set_symbol'; pane: number; symbol: string }
  | { op: 'replay_start'; date: string }
  | { op: 'replay_step' }
  | { op: 'unknown'; text: string };

const TF_MAP: Record<string, string> = {
  '1m': '1m', '5m': '5m', '15m': '15m', '15 minute': '15m', '30m': '30m',
  '1h': '1h', '1 hour': '1h', hourly: '1h',
  '4h': '4h', '4 hour': '4h', h4: '4h', h1: '1h',
  '1d': '1d', 'daily': '1d', '1 day': '1d',
  '1w': '1w', 'weekly': '1w', '1 week': '1w',
  month: '1M', monthly: '1M',
};

const INDICATORS = ['rsi', 'macd', 'ema', 'sma', 'bollinger', 'bb', 'atr', 'stochastic', 'volume'];

export function interpret(input: string): ChartCommand[] {
  const t = input.toLowerCase().trim();
  const cmds: ChartCommand[] = [];

  // ── draw_clear ──
  if (/clear (all )?(drawings|drawing|lines|shapes)/.test(t))
    return [{ op: 'draw_clear' }];

  // ── pane layout: "2x2 layout with BTC, ETH, SOL" / "make a 2x2 grid of..." ──
  const layout = t.match(/(\d+)\s*[x×]\s*(\d+)\s*(layout|grid|panes)/);
  if (layout) {
    const withSyms = t.match(/(?:with|of)\s+([a-z0-9, \/and ]+)$/);
    const syms = withSyms
      ? withSyms[1].split(/,| and /).map((s) => s.trim().toUpperCase().replace(/\s+/g, '')).filter(Boolean)
      : [];
    return [{ op: 'pane_set_layout', cols: parseInt(layout[1], 10), rows: parseInt(layout[2], 10), symbols: syms }];
  }

  // ── pane_set_symbol: "set pane 2 to ETHUSD" ──
  const paneSym = t.match(/set pane (\d+) to ([a-z0-9 ]+)/);
  if (paneSym)
    return [{ op: 'pane_set_symbol', pane: parseInt(paneSym[1], 10), symbol: paneSym[2].replace(/\s+/g, '').toUpperCase() }];

  // ── chart_set_symbol: "change chart to BTCUSD" / "switch to XAUUSD" / "show me gold"
  if (/change|switch|show|load|open/.test(t) && !/timeframe|tf |indicator|add /.test(t)) {
    const sym = t.match(/(?:chart |chart to |to |pair )([a-z]{3}\s?\/?\s?[a-z]{3})/) ||
                t.match(/(xauusd|gbpjpy|eurusd|gbpusd|usdjpy|btcusd|ethusd|nzdusd|usdcad|audusd|eurjpy|gbpusd|gold|silver)[a-z]*/);
    if (sym) {
      const raw = sym[1].replace(/[\s\/]/g, '').toUpperCase();
      const mapped = raw === 'GOLD' ? 'XAUUSD' : raw === 'SILVER' ? 'XAGUSD' : raw;
      if (mapped.length >= 6) return [{ op: 'chart_set_symbol', symbol: mapped }];
    }
  }

  // ── timeframe: "set timeframe to 1h" / "switch to 4h"
  const tf = t.match(/(?:timeframe|time frame|tf|to)\s(?:to\s)?(1m|5m|15m|15 minute|30m|1h|1 hour|hourly|4h|4 hour|h4|h1|1d|daily|1 day|1w|weekly|1 week|month|monthly)/);
  if (tf) {
    const key = tf[1].toLowerCase();
    return [{ op: 'chart_set_timeframe', timeframe: TF_MAP[key] ?? key }];
  }

  // ── scroll to date: "go to january 2025" / "scroll to 2024-03-01"
  const dateM = t.match(/(?:go to|scroll to|jump to)\s+([a-z]+ \d{4}|\d{4}-\d{2}-\d{2})/);
  if (dateM) return [{ op: 'chart_scroll_to_date', date: dateM[1] }];

  // ── replay: "start replay at march 1" / "replay from ...", "step forward"
  const replayStart = t.match(/(?:start |begin )?replay (?:from |at )(.+)/);
  if (replayStart && /replay/.test(t)) return [{ op: 'replay_start', date: replayStart[1] }];
  if (/step (forward|next)/.test(t) || /^replay step/.test(t)) return [{ op: 'replay_step' }];

  // ── indicators: "add rsi 14" / "remove macd" / "clear indicators" / "what's my macd"
  if (/clear (all )?indicators/.test(t)) return [{ op: 'chart_manage_indicator', action: 'clear', indicator: 'all' }];
  const remInd = t.match(/remove (?:the )?(\w+)/);
  if (remInd && INDICATORS.some((i) => remInd[1].includes(i)))
    return [{ op: 'chart_manage_indicator', action: 'remove', indicator: remInd[1] }];
  const addInd = t.match(/add\s(?:the\s)?(\w+)/);
  if (addInd && INDICATORS.some((i) => addInd[1].includes(i))) {
    const period = t.match(/(\d{1,3})/);
    return [{ op: 'chart_manage_indicator', action: 'add', indicator: addInd[1], period: period ? parseInt(period[1], 10) : undefined }];
  }
  const readInd = t.match(/what(?:'| i)s (?:my |the )?(\w+)/) || t.match(/show (?:me )?(?:the )?(\w+) values/);
  if (readInd && INDICATORS.some((i) => readInd[1].includes(i)))
    return [{ op: 'data_get_study_values', indicator: readInd[1] }];

  // ── pine: "create ema crossover strategy" + lines that look like Pine code
  if (/pine|strategy\(|indicator\(/.test(t)) {
    if (t.includes('error')) return [{ op: 'pine_get_errors' }];
    if (/compile/.test(t)) return [{ op: 'pine_smart_compile' }];
    return [{ op: 'pine_set_source', source: input }];
  }
  if (/compile/.test(t)) return [{ op: 'pine_smart_compile' }];

  // ── drawing: "draw a horizontal line at 24500" / "draw trendline from ... to ..." / "draw box"
  if (/draw/.test(t)) {
    const hline = t.match(/(?:horizontal line|level|hline)\s(?:at |around )?(\d[\d,.]*)/);
    if (hline) return [{ op: 'draw_shape', shape: 'hline', price: parseFloat(hline[1].replace(/,/g, '')) }];
    const trend = t.match(/trend(?:line)?\s(?:from\s)?([\d,.]+)\s(?:to|→)\s([\d,.]+)/);
    if (trend) return [{ op: 'draw_shape', shape: 'trend', price: parseFloat(trend[1].replace(/,/g, '')), price2: parseFloat(trend[2].replace(/,/g, '')) }];
    const box = t.match(/(?:box|rectangle|zone)\s(?:from\s)?([\d,.]+)\s(?:to|down to)\s([\d,.]+)/);
    if (box) return [{ op: 'draw_shape', shape: 'box', price: parseFloat(box[1].replace(/,/g, '')), price2: parseFloat(box[2].replace(/,/g, '')) }];
    const text = t.match(/(?:text|label)\s["“](.+?)["”]/);
    if (text) return [{ op: 'draw_shape', shape: 'text', text: text[1] }];
    return [{ op: 'draw_shape', shape: 'hline', text: input }];
  }

  if (/support|resistance|levels|find.*level/.test(t))
    return [{ op: 'data_get_study_values', indicator: 'levels' }];

  return [{ op: 'unknown', text: input }];
}
