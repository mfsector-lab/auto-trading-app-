import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const YF_HOSTS = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
const TICKER: Record<string, string> = {
  EURUSD: 'EURUSD=X', GBPUSD: 'GBPUSD=X', USDJPY: 'JPY=X', USDCHF: 'CHF=X',
  USDCAD: 'CAD=X', AUDUSD: 'AUDUSD=X', NZDUSD: 'NZDUSD=X',
  EURJPY: 'EURJPY=X', GBPJPY: 'GBPJPY=X', AUDJPY: 'AUDJPY=X', NZDJPY: 'NZDJPY=X',
  CADJPY: 'CADJPY=X', CHFJPY: 'CHFJPY=X', EURAUD: 'EURAUD=X', GBPAUD: 'GBPAUD=X',
  AUDCAD: 'AUDCAD=X', AUDCHF: 'AUDCHF=X', EURNZD: 'EURNZD=X', GBPNZD: 'GBPNZD=X',
  AUDNZD: 'AUDNZD=X', NZDCAD: 'NZDCAD=X', NZDCHF: 'NZDCHF=X', XAUUSD: 'GC=F',
  USDSEK: 'USDSEK=X', USDNOK: 'USDNOK=X', USDMXN: 'USDMXN=X', USDZAR: 'USDZAR=X',
  USDSGD: 'USDSGD=X', USDPLN: 'USDPLN=X', USDTRY: 'USDTRY=X', USDHUF: 'USDHUF=X',
  EURSEK: 'EURSEK=X', EURNOK: 'EURNOK=X', EURPLN: 'EURPLN=X', EURHUF: 'EURHUF=X',
  EURTRY: 'EURTRY=X', EURZAR: 'EURZAR=X', EURSGD: 'EURSGD=X', GBPSEK: 'GBPSEK=X',
  GBPNOK: 'GBPNOK=X', GBPZAR: 'GBPZAR=X', GBPSGD: 'GBPSGD=X', CADCHF: 'CADCHF=X',
  AUDSGD: 'AUDSGD=X', NZDSGD: 'NZDSGD=X', CHFPLN: 'CHFPLN=X',
  BTCUSD: 'BTC-USD', ETHUSD: 'ETH-USD', SOLUSD: 'SOL-USD', AVAXUSD: 'AVAX-USD',
};

const YF_INTERVAL: Record<string, string> = {
  '1m': '5m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h', '4h': '1h', '1d': '1d', '1w': '1wk', '1M': '1mo',
};

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const symbol = (url.searchParams.get('symbol') ?? 'XAUUSD').toUpperCase().replace(/[^A-Z]/g, '');
  const tf = url.searchParams.get('tf') ?? '4h';
  const ticker = TICKER[symbol] ?? symbol;
  const interval = YF_INTERVAL[tf] ?? '1h';
  const range = interval === '5m' || interval === '15m' ? '60d' : interval === '30m' ? '3mo' : interval === '1h' ? '730d' : interval === '1d' ? '10y' : '2y';

  for (const host of YF_HOSTS) {
    try {
      const u = `https://${host}/v8/finance/chart/${encodeURIComponent(ticker)}?interval=${interval}&range=${range}`;
      const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0' }, cache: 'no-store' });
      if (!r.ok) continue;
      const j = await r.json();
      const res = (j?.chart?.result ?? [])[0] ?? {};
      const ts: number[] = res.timestamp ?? [];
      const q = res.indicators?.quote?.[0] ?? {};
      const bars: Array<{ t: number; o: number; h: number; l: number; c: number }> = [];
      for (let i = 0; i < ts.length; i++) {
        const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
        if (o == null || h == null || l == null || c == null) continue;
        bars.push({ t: ts[i] * 1000, o, h, l, c });
      }
      // aggregate up to target timeframe (e.g. 1h → 4h)
      const agg = tf === '4h' ? 4 : tf === '1M' ? 20 : tf === '1w' ? 5 : 1;
      const out: typeof bars = [];
      if (agg > 1) {
        for (let i = 0; i < bars.length; i += agg) {
          const chunk = bars.slice(i, i + agg);
          if (!chunk.length) continue;
          out.push({ t: chunk[0].t, o: chunk[0].o, h: Math.max(...chunk.map((b) => b.h)), l: Math.min(...chunk.map((b) => b.l)), c: chunk[chunk.length - 1].c });
        }
      } else out.push(...bars);
      return NextResponse.json({ ok: true, symbol, tf, bars: out }, { headers: { 'Cache-Control': 'no-store' } });
    } catch {
      continue;
    }
  }
  return NextResponse.json({ ok: false, bars: [] }, { status: 502 });
}
