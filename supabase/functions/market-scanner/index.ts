import { createClient } from 'npm:@supabase/supabase-js@2';

/**
 * Market Scanner — Tredzo SMC Edition with Auto-Trade
 * - Fetches top gainers & losers from Binance 24hr ticker
 * - Runs Tredzo Strategy scoring engine on each coin
 * - If auto_trade=true AND user's API keys are set:
 *   → Places MARKET order on Binance with dynamic SL/TP
 *   → Deduplicates (won't trade if open trade already exists for symbol)
 */

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const BINANCE_SPOT_BASE    = 'https://api.binance.com';
const BINANCE_FUTURES_BASE = 'https://fapi.binance.com';
const RECV_WINDOW = '5000';

// ─── Types ────────────────────────────────────────────────────────────────────

interface BinanceTicker {
  symbol: string; lastPrice: string; priceChangePercent: string;
  quoteVolume: string; highPrice: string; lowPrice: string; volume: string;
}

interface OHLCV { open: number; high: number; low: number; close: number; volume: number; }

interface ScanItem {
  id: string; symbol: string; price: number; change_pct_24h: number;
  volume_24h: number; scan_type: 'gainer' | 'loser';
  signal_direction: 'buy' | 'sell' | null;
  confidence: number; timeframe: string; scanned_at: string;
  tredzo_score: number; tredzo_reason: string; mandatory_ok: boolean;
  dynamic_sl?: number; dynamic_tp1?: number; dynamic_tp2?: number;
  used_strategy?: 'tredzo' | 'gravity' | 'nkb';
}

interface UserSettings {
  binance_api_key?: string | null;
  binance_api_secret?: string | null;
  trading_mode?: 'spot' | 'futures';
  use_testnet?: boolean;
  testnet_mode?: boolean;
  position_size_pct?: number;
  trade_amount_usdt?: number;
  trailing_sl_percent?: number;
  enable_nkb?: boolean;
  enable_gravity_hybrid?: boolean;
  enable_tredzo_smc?: boolean;
  take_profit_pct?: number;
  stop_loss_pct?: number;
  tredzo_timeframe?: string;
  tredzo_tp?: number;
  tredzo_sl?: number;
  gravity_timeframe?: string;
  gravity_tp?: number;
  gravity_sl?: number;
  nkb_timeframe?: string;
  nkb_tp?: number;
  nkb_sl?: number;
}

// ─── Binance Signing ──────────────────────────────────────────────────────────

async function hmacSha256(secret: string, msg: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(msg));
  return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function signedPost(base: string, path: string, apiKey: string, secret: string, params: Record<string, string>) {
  const ts = Date.now().toString();
  const all = { ...params, recvWindow: RECV_WINDOW, timestamp: ts };
  const qs = new URLSearchParams(all).toString();
  const sig = await hmacSha256(secret, qs);
  const res = await fetch(`${base}${path}?${qs}&signature=${sig}`, {
    method: 'POST',
    headers: { 'X-MBX-APIKEY': apiKey },
  });
  const j = await res.json();
  if (!res.ok) throw new Error(j.msg || `HTTP ${res.status}`);
  return j;
}

async function signedGet(base: string, path: string, apiKey: string, secret: string, params: Record<string, string>) {
  const ts = Date.now().toString();
  const all = { ...params, recvWindow: RECV_WINDOW, timestamp: ts };
  const qs = new URLSearchParams(all).toString();
  const sig = await hmacSha256(secret, qs);
  const res = await fetch(`${base}${path}?${qs}&signature=${sig}`, {
    method: 'GET',
    headers: { 'X-MBX-APIKEY': apiKey },
  });
  const j = await res.json();
  if (!res.ok) throw new Error(j.msg || `HTTP ${res.status}`);
  return j;
}

async function calcQty(base: string, prefix: string, sym: string, price: number, usdtAmount: number): Promise<number> {
  const rawQty = usdtAmount / price;
  try {
    const res = await fetch(`${base}${prefix}/exchangeInfo?symbol=${sym.toUpperCase()}`);
    const data = await res.json();
    const symbolData = data?.symbols?.find((s: any) => s.symbol === sym.toUpperCase());
    const filters = symbolData?.filters ?? [];
    const lot = filters.find((f: { filterType: string }) => f.filterType === 'LOT_SIZE');
    const step: string = lot?.stepSize ?? '1';
    const decimals = step.includes('.') ? step.split('.')[1].replace(/0+$/, '').length : 0;
    const factor = Math.pow(10, decimals);
    return Math.floor(rawQty * factor) / factor;
  } catch {
    if (price > 1000) return +rawQty.toFixed(5);
    if (price > 1)    return +rawQty.toFixed(3);
    return Math.floor(rawQty);
  }
}

async function roundToTickSize(base: string, prefix: string, sym: string, rawPrice: number): Promise<string> {
  try {
    const res = await fetch(`${base}${prefix}/exchangeInfo?symbol=${sym.toUpperCase()}`);
    const data = await res.json();
    const symbolData = data?.symbols?.find((s: any) => s.symbol === sym.toUpperCase());
    const filters = symbolData?.filters ?? [];
    const priceFilter = filters.find((f: { filterType: string }) => f.filterType === 'PRICE_FILTER');
    const tickSize: string = priceFilter?.tickSize ?? '0.001';
    
    const tick = parseFloat(tickSize);
    if (tick === 0) return String(rawPrice);
    
    const decimals = tickSize.includes('.') ? tickSize.split('.')[1].replace(/0+$/, '').length : 0;
    
    // Round precisely avoiding JS float issues by operating in string space if possible, 
    // or using toFixed after rounding.
    const rounded = Math.round(rawPrice / tick) * tick;
    return rounded.toFixed(decimals);
  } catch {
    // Dynamic decimal fallback to preserve correct precision for low-priced coins
    let decimals = 4;
    if (rawPrice >= 1000) decimals = 2;
    else if (rawPrice >= 1) decimals = 4;
    else if (rawPrice >= 0.1) decimals = 5;
    else if (rawPrice >= 0.01) decimals = 6;
    else if (rawPrice >= 0.001) decimals = 7;
    else decimals = 8;
    return rawPrice.toFixed(decimals);
  }
}

// ─── Neural Kernel Bands Helpers ────────────────────────────────────────────────
function calcEMAArray(vals: number[], period: number): number[] {
  const n = vals.length;
  const ema: number[] = new Array(n).fill(0);
  if (n < period) return ema;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += vals[i];
  ema[period - 1] = sum / period;
  for (let i = period; i < n; i++) {
    ema[i] = vals[i] * k + ema[i - 1] * (1 - k);
  }
  return ema;
}

function calcRollingStdev(vals: number[], period: number): number[] {
  const n = vals.length;
  const stdev: number[] = new Array(n).fill(0);
  if (n < period) return stdev;
  for (let i = period - 1; i < n; i++) {
    const slice = vals.slice(i - period + 1, i + 1);
    const mean = slice.reduce((a, b) => a + b, 0) / period;
    const sqDiffSum = slice.reduce((a, b) => a + Math.pow(b - mean, 2), 0);
    stdev[i] = Math.sqrt(sqDiffSum / period);
  }
  return stdev;
}

function calcNKB(candles: OHLCV[]): { upper: number; lower: number; kernel: number; signal: 'BUY' | 'SELL' | 'HOLD' } {
  const n = candles.length;
  const closes = candles.map(c => c.close);
  if (n < 100) return { upper: closes[n - 1], lower: closes[n - 1], kernel: closes[n - 1], signal: 'HOLD' };
  
  const atr = calcATR(candles, 55);
  const atrNorm = closes.map((c, i) => atr[i] / c);
  const atrFactor = calcEMAArray(atrNorm, 55);
  
  const hBase = 33.0;
  const kernelLookback = 33;
  
  const nwRaw: number[] = new Array(n).fill(0);
  for (let t = kernelLookback; t < n; t++) {
    const h = hBase * (1.0 + atrFactor[t] * 200.0);
    let nwSum = 0;
    let nwWeight = 0;
    
    for (let i = 0; i < kernelLookback; i++) {
      const u = i;
      const kw = Math.exp(-Math.pow(u, 2) / (2.0 * Math.pow(h, 2)));
      const priceAtIdx = closes[t - i];
      nwSum += kw * priceAtIdx;
      nwWeight += kw;
    }
    
    nwRaw[t] = nwWeight === 0 ? closes[t] : nwSum / nwWeight;
  }
  
  const kernelMA = calcEMAArray(nwRaw, 3);
  const residuals = closes.map((c, i) => c - kernelMA[i]);
  const sigmaRaw = calcRollingStdev(residuals, 24);
  const sigma = calcEMAArray(sigmaRaw, 5);
  
  const upperBand = new Array(n).fill(0);
  const lowerBand = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    upperBand[i] = kernelMA[i] + 3.3 * sigma[i];
    lowerBand[i] = kernelMA[i] - 3.3 * sigma[i];
  }
  
  const states: number[] = new Array(n).fill(0);
  for (let t = kernelLookback + 24; t < n; t++) {
    if (closes[t] > upperBand[t]) {
      states[t] = 1;
    } else if (closes[t] < lowerBand[t]) {
      states[t] = -1;
    } else {
      states[t] = states[t - 1];
    }
  }
  
  const currentState = states[n - 1];
  const previousState = states[n - 2];

  // Fire on ANY state change — matches TradingView NKB signal arrows exactly.
  // This includes first breakout from neutral (0 → ±1) and direction flips (±1 → ∓1).
  let signal: 'BUY' | 'SELL' | 'HOLD' = 'HOLD';
  if (currentState !== previousState) {
    if (currentState === 1)  signal = 'BUY';
    if (currentState === -1) signal = 'SELL';
  }
  
  return {
    upper: upperBand[n - 1],
    lower: lowerBand[n - 1],
    kernel: kernelMA[n - 1],
    signal
  };
}

// ─── Indicator Math ───────────────────────────────────────────────────────────

function calcSMA(vals: number[], period: number): number {
  if (vals.length < period) return vals[vals.length - 1] ?? 0;
  let s = 0;
  for (let i = vals.length - period; i < vals.length; i++) s += vals[i];
  return s / period;
}

function calcEMA(closes: number[], period: number): number {
  if (closes.length < period) return closes[closes.length - 1] ?? 0;
  const k = 2 / (period + 1);
  let ema = closes.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < closes.length; i++) ema = closes[i] * k + ema * (1 - k);
  return ema;
}

function calcSMA_array(vals: number[], period: number): number[] {
  const result = new Array(vals.length).fill(NaN);
  if (vals.length < period) return result;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += vals[i];
  result[period - 1] = sum / period;
  for (let i = period; i < vals.length; i++) {
    sum = sum + vals[i] - vals[i - period];
    result[i] = sum / period;
  }
  return result;
}

function calcEMA_array(vals: number[], period: number): number[] {
  const result = new Array(vals.length).fill(NaN);
  if (vals.length < period) return result;
  const k = 2 / (period + 1);
  let ema = vals.slice(0, period).reduce((a, b) => a + b, 0) / period;
  result[period - 1] = ema;
  for (let i = period; i < vals.length; i++) {
    ema = vals[i] * k + ema * (1 - k);
    result[i] = ema;
  }
  return result;
}

function calcATR(candles: OHLCV[], period: number): number[] {
  const trs: number[] = [];
  for (let i = 0; i < candles.length; i++) {
    trs.push(i === 0 ? candles[i].high - candles[i].low : Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - candles[i - 1].close),
      Math.abs(candles[i].low  - candles[i - 1].close),
    ));
  }
  const atr = new Array(candles.length).fill(0);
  if (trs.length < period) return atr;
  let s = 0;
  for (let i = 0; i < period; i++) s += trs[i];
  atr[period - 1] = s / period;
  for (let i = period; i < trs.length; i++) atr[i] = (atr[i - 1] * (period - 1) + trs[i]) / period;
  return atr;
}

function calcADX(candles: OHLCV[], period: number): number {
  if (candles.length < period + 1) return 20;
  let plusDM = 0, minusDM = 0, trSum = 0;
  for (let i = candles.length - period; i < candles.length; i++) {
    const up = candles[i].high - candles[i - 1].high;
    const dn = candles[i - 1].low - candles[i].low;
    if (up > dn && up > 0) plusDM += up;
    if (dn > up && dn > 0) minusDM += dn;
    trSum += Math.max(candles[i].high - candles[i].low,
      Math.abs(candles[i].high - candles[i - 1].close),
      Math.abs(candles[i].low  - candles[i - 1].close));
  }
  if (trSum === 0) return 0;
  const pDI = 100 * plusDM / trSum, mDI = 100 * minusDM / trSum;
  if (pDI + mDI === 0) return 0;
  return 100 * Math.abs(pDI - mDI) / (pDI + mDI);
}

function calcPivotHighs(c: OHLCV[], len: number): number[] {
  const ph = new Array(c.length).fill(NaN);
  for (let i = len; i < c.length - len; i++) {
    let ok = true;
    for (let j = i - len; j <= i + len; j++) { if (j !== i && c[j].high >= c[i].high) { ok = false; break; } }
    if (ok) ph[i] = c[i].high;
  }
  return ph;
}

function calcPivotLows(c: OHLCV[], len: number): number[] {
  const pl = new Array(c.length).fill(NaN);
  for (let i = len; i < c.length - len; i++) {
    let ok = true;
    for (let j = i - len; j <= i + len; j++) { if (j !== i && c[j].low <= c[i].low) { ok = false; break; } }
    if (ok) pl[i] = c[i].low;
  }
  return pl;
}

// ─── Tredzo SMC Scoring ───────────────────────────────────────────────────────

interface TredzoResult {
  signal: 'BUY' | 'SELL' | 'HOLD';
  score: number; mandatoryOk: boolean; reason: string;
  dynamicSL?: number; dynamicTP1?: number; dynamicTP2?: number;
}

function runTredzoScoring(candles: OHLCV[], scanType: 'gainer' | 'loser', options?: { easyWickReject?: boolean; optionalSweep?: boolean }): TredzoResult {
  const HOLD = (r: string): TredzoResult => ({ signal: 'HOLD', score: 0, mandatoryOk: false, reason: r });
  if (candles.length < 60) return HOLD('Not enough data');

  const closes  = candles.map(c => c.close);
  const volumes = candles.map(c => c.volume);
  const atrs    = calcATR(candles, 14);
  const atr     = atrs[atrs.length - 1] ?? 0;
  const atrMa   = calcSMA(atrs.filter(v => v > 0), 50);
  const adx     = calcADX(candles, 14);
  const ema200  = calcEMA(closes, Math.min(200, closes.length - 1));
  const volMa   = calcSMA(volumes, 20);
  const currVol = volumes[volumes.length - 1] ?? 0;
  const price   = closes[closes.length - 1];

  // Pump/Dump (lookback 50)
  const lbIdx   = Math.max(0, candles.length - 51);
  const lbClose = candles[lbIdx]?.close ?? price;
  const pctChg  = ((price - lbClose) / lbClose) * 100;
  const isPump  = pctChg >= 8;
  const isDump  = pctChg <= -8;

  // Zones via Pivot H/L
  const phs = calcPivotHighs(candles, 6);
  const pls = calcPivotLows(candles, 6);
  let bullZone: { top: number; bot: number } | null = null;
  let bearZone: { top: number; bot: number } | null = null;
  for (let i = candles.length - 7; i >= 0; i--) {
    if (!bearZone && !isNaN(phs[i])) bearZone = { top: phs[i], bot: phs[i] - (atrs[i] ?? atr) * 0.35 };
    if (!bullZone && !isNaN(pls[i])) bullZone = { top: pls[i] + (atrs[i] ?? atr) * 0.35, bot: pls[i] };
    if (bullZone && bearZone) break;
  }

  const curr = candles[candles.length - 1];
  const body  = Math.abs(curr.close - curr.open);
  const safe  = body === 0 ? 0.00001 : body;
  const uWick = curr.high - Math.max(curr.open, curr.close);
  const lWick = Math.min(curr.open, curr.close) - curr.low;

  const rejectMultiplier = 1.4;
  const bullTouch  = bullZone ? curr.high >= bullZone.bot && curr.low <= bullZone.top : false;
  const bullSweep  = bullZone ? curr.low < bullZone.bot && curr.close > bullZone.bot : false;
  const bullReject = lWick / safe >= rejectMultiplier;
  const bearTouch  = bearZone ? curr.high >= bearZone.bot && curr.low <= bearZone.top : false;
  const bearSweep  = bearZone ? curr.high > bearZone.top && curr.close < bearZone.top : false;
  const bearReject = uWick / safe >= rejectMultiplier;

  const adxOk  = adx > 25;
  const atrOk  = atr > atrMa * 0.9;
  const volOk  = currVol > volMa * 1.2;
  const bTrend = price > ema200;
  const sTrend = price < ema200;

  if (!adxOk || !atrOk) return HOLD(`No-Trade: ADX=${adx.toFixed(1)}`);

  // Bull score
  let bullScore = 0;
  if (isDump)     bullScore += 15;
  if (bullTouch)  bullScore += 20;
  if (bullSweep)  bullScore += 20;
  if (bullReject) bullScore += 15;
  if (volOk)      bullScore += 10;
  if (scanType === 'loser' ? sTrend : bTrend) bullScore += 10;
  if (adxOk)      bullScore += 5;
  if (atrOk)      bullScore += 5;

  const bullSweepOk = bullSweep;
  if (scanType === 'loser' && bullScore >= 80 && bullTouch && bullSweepOk && bullReject) {
    const sl   = bullZone!.bot - atr * 0.5;
    const risk = price - sl;
    const parts = [
      isDump      && `Dump ${pctChg.toFixed(1)}%`,
      bullSweep   && 'Liq.Sweep',
      bullReject  && 'Rejection',
      volOk       && 'Vol Spike',
    ].filter(Boolean).join(' · ');
    return { signal: 'BUY', score: bullScore, mandatoryOk: true, reason: parts,
      dynamicSL: sl, dynamicTP1: price + risk, dynamicTP2: price + risk * 2 };
  }

  // Bear score
  let bearScore = 0;
  if (isPump)     bearScore += 15;
  if (bearTouch)  bearScore += 20;
  if (bearSweep)  bearScore += 20;
  if (bearReject) bearScore += 15;
  if (volOk)      bearScore += 10;
  if (scanType === 'gainer' ? bTrend : sTrend) bearScore += 10;
  if (adxOk)      bearScore += 5;
  if (atrOk)      bearScore += 5;

  const bearSweepOk = bearSweep;
  if (scanType === 'gainer' && bearScore >= 80 && bearTouch && bearSweepOk && bearReject) {
    const sl   = bearZone!.top + atr * 0.5;
    const risk = sl - price;
    const parts = [
      isPump      && `Pump ${pctChg.toFixed(1)}%`,
      (!options?.optionalSweep && bearSweep) && 'Liq.Sweep',
      bearReject  && 'Rejection',
      volOk       && 'Vol Spike',
    ].filter(Boolean).join(' · ');
    return { signal: 'SELL', score: bearScore, mandatoryOk: true, reason: parts,
      dynamicSL: sl, dynamicTP1: price - risk, dynamicTP2: price - risk * 2 };
  }

  const best = Math.max(bullScore, bearScore);
  return HOLD(`Score: ${best}/100 — No full setup`);
}

// ─── Gravity Hybrid Scoring ───────────────────────────────────────────────────

function runGravityHybridScoring(candles: OHLCV[], scanType: 'gainer' | 'loser', threshold = 0.5): TredzoResult {
  const HOLD = (r: string): TredzoResult => ({ signal: 'HOLD', score: 0, mandatoryOk: false, reason: r });
  if (candles.length < 50) return HOLD('Not enough data');

  const closes  = candles.map(c => c.close);
  const volumes = candles.map(c => c.volume);
  const dollarVol = closes.map((c, i) => c * volumes[i]);

  const basis = calcEMA_array(closes, 14);
  const sma24 = calcSMA_array(closes, 24);
  const madArray = closes.map((c, i) => isNaN(sma24[i]) ? 0 : Math.abs(c - sma24[i]));
  const mad = calcSMA_array(madArray, 24);
  const avgDollar = calcSMA_array(dollarVol, 50);

  const vel = basis.map((b, i) => (i >= 19 && !isNaN(b) && !isNaN(basis[i - 19])) ? b - basis[i - 19] : 0);
  const accel = vel.map((v, i) => (i >= 1 && !isNaN(v) && !isNaN(vel[i - 1])) ? v - vel[i - 1] : 0);

  const gravityArray = new Array(candles.length).fill(0);
  for (let i = 0; i < candles.length; i++) {
    const m = isNaN(mad[i]) ? 0 : mad[i];
    const a = accel[i] ?? 0;
    const normA = m > 0 ? (a / m) : 0;
    let g = i > 0 ? gravityArray[i - 1] : 0;
    if (Math.abs(normA) > 0.01) {
      g = Math.max(-2, Math.min(normA * 8, 2));
    } else {
      g = g * 0.96;
    }
    gravityArray[i] = g;
  }

  const currIdx = candles.length - 1;
  const curr = candles[currIdx];
  const g = gravityArray[currIdx];
  const m = isNaN(mad[currIdx]) ? 0 : mad[currIdx];
  const b = basis[currIdx] ?? 0;

  const upper = b + m * (1.8 - 0.8 * Math.min(Math.abs(g) / 1.5, 1));
  const lower = b - m * (1.8 - 0.8 * Math.min(Math.abs(g) / 1.5, 1));

  const strongVol = dollarVol[currIdx] > (avgDollar[currIdx] ?? 0) * 1.5;

  const ph = calcPivotHighs(candles, 6);
  const pl = calcPivotLows(candles, 6);

  let lastHighPool = NaN;
  let lastLowPool = NaN;
  for (let i = currIdx - 6; i >= 0; i--) {
    if (isNaN(lastLowPool) && !isNaN(pl[i])) lastLowPool = pl[i];
    if (isNaN(lastHighPool) && !isNaN(ph[i])) lastHighPool = ph[i];
    if (!isNaN(lastLowPool) && !isNaN(lastHighPool)) break;
  }

  const bullPropulsion = curr.close > lower && curr.low < lastLowPool && curr.close > lastLowPool && strongVol && g > threshold;
  const bearPropulsion = curr.close < upper && curr.high > lastHighPool && curr.close < lastHighPool && strongVol && g < -threshold;

  if (bullPropulsion && scanType === 'loser') {
    const sl = Math.min(lastLowPool, curr.low) * 0.998;
    const risk = curr.close - sl;
    return { signal: 'BUY', score: 95, mandatoryOk: true, reason: 'Gravity Hybrid (Sweep + Strong Vol)', dynamicSL: sl, dynamicTP1: curr.close + risk, dynamicTP2: curr.close + risk * 2 };
  }
  
  if (bearPropulsion && scanType === 'gainer') {
    const sl = Math.max(lastHighPool, curr.high) * 1.002;
    const risk = sl - curr.close;
    return { signal: 'SELL', score: 95, mandatoryOk: true, reason: 'Gravity Hybrid (Sweep + Strong Vol)', dynamicSL: sl, dynamicTP1: curr.close - risk, dynamicTP2: curr.close - risk * 2 };
  }

  return HOLD('No Gravity setup');
}

// ─── Fetch klines ─────────────────────────────────────────────────────────────

async function fetchKlines(symbol: string, interval: string): Promise<OHLCV[]> {
  try {
    const res = await fetch(
      `${BINANCE_FUTURES_BASE}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=300`,
      { signal: AbortSignal.timeout(8_000) }
    );
    if (!res.ok) return [];
    const raw: unknown[][] = await res.json();
    return raw.map(c => ({
      open: parseFloat(c[1] as string), high: parseFloat(c[2] as string),
      low:  parseFloat(c[3] as string), close: parseFloat(c[4] as string),
      volume: parseFloat(c[5] as string),
    }));
  } catch { return []; }
}

// ─── Auto Trade Execution ─────────────────────────────────────────────────────

async function executeAutoTrade(
  item: ScanItem,
  settings: UserSettings,
  userId: string,
  sb: ReturnType<typeof createClient>,
  tpRoiPct: number,
  slRoiPct: number
): Promise<{ success: boolean; msg: string }> {
  try {
    const { binance_api_key: apiKey, binance_api_secret: apiSecret } = settings;
    if (!apiKey || !apiSecret) return { success: false, msg: 'No Binance API keys' };

    // Market Scanner is strictly a Futures bot (needs SL/TP closePosition='true')
    const isFutures = true;
    const isTestnet = settings.use_testnet ?? settings.testnet_mode ?? false;
    const base   = isFutures
      ? (isTestnet ? 'https://testnet.binancefuture.com' : BINANCE_FUTURES_BASE)
      : (isTestnet ? 'https://testnet.binance.vision' : BINANCE_SPOT_BASE);
    const prefix = isFutures ? '/fapi/v1' : '/api/v3';

    const side      = item.signal_direction === 'buy' ? 'BUY' : 'SELL';
    const closeSide = side === 'BUY' ? 'SELL' : 'BUY';
    const symbol    = item.symbol.toUpperCase();

    // Dedup: check for existing open trade on this symbol
    const { data: existingTrade } = await sb
      .from('trades')
      .select('id')
      .eq('user_id', userId)
      .eq('symbol', symbol)
      .eq('status', 'open')
      .maybeSingle();

    if (existingTrade) return { success: false, msg: `Open trade already exists for ${symbol}` };

    // Extra safety: Check Binance API directly to prevent duplicate trades
    if (isFutures) {
      try {
        const positions = await signedGet(base, `${prefix}/positionRisk`, apiKey, apiSecret, { symbol });
        if (positions && positions.length > 0) {
          const amt = Math.abs(parseFloat(positions[0].positionAmt));
          if (amt > 0) {
            return { success: false, msg: `Position already open on Binance for ${symbol}` };
          }
        }
      } catch (e) {
        console.warn(`[market-scanner] Could not check position risk for ${symbol}:`, (e as Error).message);
      }
    }

    // Auto-Set Leverage (Futures only)
    if (isFutures) {
      try {
        await signedPost(base, `${prefix}/leverage`, apiKey, apiSecret, {
          symbol, leverage: '10'
        });
      } catch (e) {
        console.warn(`[market-scanner] Could not set leverage for ${symbol}, it might already be set:`, (e as Error).message);
      }
      try {
        await signedPost(base, `${prefix}/marginType`, apiKey, apiSecret, {
          symbol, marginType: 'ISOLATED'
        });
      } catch (e: any) {
        console.log(`[market-scanner] MarginType Info: ${e.message}`);
      }
    }

    // Calculate budget
    const usdtBudget = settings.trade_amount_usdt
      ?? (settings.position_size_pct ? 1000 * settings.position_size_pct / 100 : 10);

    const qty = await calcQty(base, prefix, symbol, item.price, usdtBudget);
    if (qty <= 0) return { success: false, msg: 'Qty too small (Try increasing Trade Amount in Settings)' };

    // Place market order
    let order;
    try {
      order = await signedPost(base, `${prefix}/order`, apiKey, apiSecret, {
        symbol, side, type: 'MARKET', quantity: String(qty),
      });
    } catch (e) {
      return { success: false, msg: `Market Order Error: ${(e as Error).message}` };
    }

    // Dynamic ROI TP and SL
    if (isFutures) {
      // Direct price percentage movement (e.g. 15% input means 15% price movement)
      const tpMovePercent = tpRoiPct / 100;
      const slMovePercent = slRoiPct / 100;
      
      const tpOffset = item.price * tpMovePercent;
      const slOffset = item.price * slMovePercent;
      
      const rawTpPrice = side === 'BUY' ? item.price + tpOffset : item.price - tpOffset;
      const rawSlPrice = side === 'BUY' ? item.price - slOffset : item.price + slOffset;

      const tpPrice = await roundToTickSize(base, prefix, symbol, rawTpPrice);
      const slPrice = await roundToTickSize(base, prefix, symbol, rawSlPrice);

      // 1. Place TP Order
      try {
        await signedPost(base, `${prefix}/order`, apiKey, apiSecret, {
          symbol,
          side: closeSide,
          type: 'TAKE_PROFIT_MARKET',
          stopPrice: String(tpPrice),
          closePosition: 'true',
        });
      } catch (e) {
        console.error(`[market-scanner] TP order failed: ${(e as Error).message}`);
      }

      // 2. Place SL Order
      try {
        await signedPost(base, `${prefix}/order`, apiKey, apiSecret, {
          symbol,
          side: closeSide,
          type: 'STOP_MARKET',
          stopPrice: String(slPrice),
          closePosition: 'true',
        });
      } catch (e) {
        console.error(`[market-scanner] SL order failed: ${(e as Error).message}`);
      }
    }


    // Log to trades table (store full qty; individual TP/TSL handled separately)
    await sb.from('trades').insert({
      user_id:          userId,
      symbol,
      direction:        side === 'BUY' ? 'buy' : 'sell',
      entry_price:      item.price,
      quantity:         qty,
      stop_loss:        item.dynamic_sl ?? null,
      take_profit:      item.dynamic_tp1 ?? null,
      status:           'open',
      binance_order_id: String(order.orderId ?? ''),
      opened_at:        new Date().toISOString(),
    });

    return { success: true, msg: `${side} ${qty} ${symbol} @ $${item.price} [Score: ${item.tredzo_score}]` };
  } catch (e) {
    return { success: false, msg: (e as Error).message };
  }
}

// ─── Main Handler ─────────────────────────────────────────────────────────────

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  try {
    const body        = await req.json().catch(() => ({}));
    const topN        = body.top_n ?? 15;
    const autoTrade   = body.auto_trade === true;
    const customTradeAmount = body.trade_amount_usdt ? Number(body.trade_amount_usdt) : null;

    // Decode JWT token early
    const authHeader = req.headers.get('Authorization') || req.headers.get('authorization') || '';
    const token = authHeader.replace('Bearer ', '');
    if (!token) {
      return new Response(JSON.stringify({ error: 'Missing authorization token' }), {
        status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    let userId = '';
    try {
      const payload = JSON.parse(atob(token.split('.')[1]));
      userId = payload.sub;
    } catch {
      return new Response(JSON.stringify({ error: 'Invalid token' }), {
        status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const sbAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    const { data: settings, error: settingsError } = await sbAdmin
      .from('user_settings')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle() as { data: UserSettings | null; error: any };

    if (settingsError) {
      console.error('[market-scanner] Settings query error:', settingsError);
    }

    const useTredzo   = settings?.enable_tredzo_smc !== false;
    const useGravity  = settings?.enable_gravity_hybrid !== false;
    const useNKB      = settings?.enable_nkb !== false;
    const gravityThreshold = settings?.gravity_threshold ? Number(settings.gravity_threshold) : 0.5;

    const tredzoTimeframe = settings?.tredzo_timeframe || '1h';
    const gravityTimeframe = settings?.gravity_timeframe || '15m';
    const nkbTimeframe = settings?.nkb_timeframe || '15m';

    // 1. Fetch all USDT tickers from Binance Futures
    let tickers: BinanceTicker[] = [];
    try {
      const res = await fetch(`${BINANCE_FUTURES_BASE}/fapi/v1/ticker/24hr`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`Binance HTTP ${res.status}`);
      tickers = await res.json();
    } catch (e) {
      return new Response(
        JSON.stringify({ error: `Binance API unreachable: ${(e as Error).message}` }),
        { status: 502, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // 2. Filter and sort
    const usdt = tickers.filter(t =>
      t.symbol.endsWith('USDT') &&
      !t.symbol.includes('UP') && !t.symbol.includes('DOWN') &&
      !t.symbol.includes('BEAR') && !t.symbol.includes('BULL') &&
      parseFloat(t.quoteVolume) > 2_000_000
    );
    const sorted = [...usdt].sort((a, b) => parseFloat(b.priceChangePercent) - parseFloat(a.priceChangePercent));
    const topGainers = sorted.slice(0, topN);
    const topLosers  = sorted.slice(-topN).reverse();
    const allPairs   = [
      ...topGainers.map(t => ({ ticker: t, type: 'gainer' as const })),
      ...topLosers.map(t  => ({ ticker: t, type: 'loser'  as const })),
    ];

    const scannedAt = new Date().toISOString();

    // 3. Fetch klines + run strategy scoring in parallel
    const results = await Promise.allSettled(
      allPairs.map(async ({ ticker, type }, idx) => {
        const price     = parseFloat(ticker.lastPrice);
        const changePct = parseFloat(ticker.priceChangePercent);
        const volume    = parseFloat(ticker.quoteVolume);

        const candlesCache: Record<string, OHLCV[]> = {};
        const getCandles = async (tf: string) => {
          if (!candlesCache[tf]) {
            candlesCache[tf] = await fetchKlines(ticker.symbol, tf);
          }
          return candlesCache[tf];
        };

        let bestSignal: {
          signal: string;
          score: number;
          mandatoryOk: boolean;
          reason: string;
          dynamicSL?: number;
          dynamicTP1?: number;
          dynamicTP2?: number;
          used_strategy?: 'tredzo' | 'gravity' | 'nkb';
        } = {
          signal: 'HOLD',
          score: 0,
          mandatoryOk: false,
          reason: 'Strategy Disabled'
        };

        if (useTredzo) {
          const candles = await getCandles(tredzoTimeframe);
          const tredzo = runTredzoScoring(candles, type);
          if (tredzo.mandatoryOk) {
            bestSignal = {
              signal: tredzo.signal,
              score: tredzo.score,
              mandatoryOk: true,
              reason: tredzo.reason,
              dynamicSL: tredzo.dynamicSL,
              dynamicTP1: tredzo.dynamicTP1,
              dynamicTP2: tredzo.dynamicTP2,
              used_strategy: 'tredzo'
            };
          }
        }

        if (useGravity) {
          const candles = await getCandles(gravityTimeframe);
          const gravity = runGravityHybridScoring(candles, type, gravityThreshold);
          if (gravity.mandatoryOk || (!useTredzo)) {
            bestSignal = {
              signal: gravity.signal,
              score: gravity.score,
              mandatoryOk: true,
              reason: gravity.reason,
              dynamicSL: gravity.dynamicSL,
              dynamicTP1: gravity.dynamicTP1,
              dynamicTP2: gravity.dynamicTP2,
              used_strategy: 'gravity'
            };
          }
        }

        if (useNKB) {
          const candles = await getCandles(nkbTimeframe);
          const nkb = calcNKB(candles);
          if (nkb.signal !== 'HOLD') {
             bestSignal = {
               signal: nkb.signal,
               score: 90,
               mandatoryOk: true,
               reason: `Neural Kernel Bands Breakout (${nkb.signal})`,
               dynamicSL: nkb.signal === 'BUY' ? nkb.lower : nkb.upper,
               dynamicTP1: nkb.signal === 'BUY' ? nkb.upper : nkb.lower,
               dynamicTP2: undefined,
               used_strategy: 'nkb'
             };
          }
        }

        const tfUsed = bestSignal.used_strategy === 'tredzo' 
          ? tredzoTimeframe 
          : bestSignal.used_strategy === 'gravity' 
            ? gravityTimeframe 
            : bestSignal.used_strategy === 'nkb'
              ? nkbTimeframe
              : '1h';

        const item: ScanItem = {
          id: `${type}-${idx}`, symbol: ticker.symbol,
          price, change_pct_24h: +changePct.toFixed(2), volume_24h: +volume.toFixed(0),
          scan_type: type,
          signal_direction: bestSignal.signal === 'HOLD' ? null : (bestSignal.signal === 'BUY' ? 'buy' : 'sell'),
          confidence: bestSignal.score, timeframe: tfUsed, scanned_at: scannedAt,
          tredzo_score: bestSignal.score, tredzo_reason: bestSignal.reason,
          mandatory_ok: bestSignal.mandatoryOk,
          dynamic_sl:   bestSignal.dynamicSL,
          dynamic_tp1:  bestSignal.dynamicTP1,
          dynamic_tp2:  bestSignal.dynamicTP2,
          used_strategy: bestSignal.used_strategy
        };
        return item;
      })
    );

    const allItems: ScanItem[] = results
      .filter((r): r is PromiseFulfilledResult<ScanItem> => r.status === 'fulfilled')
      .map(r => r.value);

    const gainers = allItems.filter(i => i.scan_type === 'gainer').sort((a, b) => b.tredzo_score - a.tredzo_score);
    const losers  = allItems.filter(i => i.scan_type === 'loser').sort((a, b) => b.tredzo_score - a.tredzo_score);
    let signals = allItems.filter(i => i.signal_direction !== null && i.mandatory_ok);

    // 4. Auto-Trade execution
    const tradeResults: Array<{ symbol: string; success: boolean; msg: string }> = [];

    // --- 24 HOUR COOLDOWN LOGIC ---
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data: recentSignals } = await sbAdmin
      .from('signals')
      .select('symbol')
      .eq('user_id', userId)
      .gte('created_at', oneDayAgo);
    
    const cooldownSymbols = new Set((recentSignals ?? []).map(s => s.symbol.toUpperCase()));
    
    // Filter out signals that are under cooldown
    signals = signals.filter(s => !cooldownSymbols.has(s.symbol.toUpperCase()));
    
    // Strip signal flags from gainers/losers for UI
    for (const g of gainers) {
      if (cooldownSymbols.has(g.symbol.toUpperCase())) {
        g.signal_direction = null;
        g.mandatory_ok = false;
        g.tredzo_reason = 'Cooldown (24h)';
      }
    }
    for (const l of losers) {
      if (cooldownSymbols.has(l.symbol.toUpperCase())) {
        l.signal_direction = null;
        l.mandatory_ok = false;
        l.tredzo_reason = 'Cooldown (24h)';
      }
    }
    // ------------------------------

    // 1. ALWAYS LOG THE SIGNALS for this user
    for (const signal of signals) {
      try {
        await sbAdmin.from('signals').insert({
          user_id:     userId,
          symbol:      signal.symbol.toUpperCase(),
          direction:   signal.signal_direction,
          entry_price: signal.price,
          confidence:  signal.tredzo_score,
          timeframe:   signal.timeframe,
          stop_loss:   signal.dynamic_sl ?? null,
          take_profit: signal.dynamic_tp1 ?? null,
          status:      autoTrade && settings?.binance_api_key ? 'executed' : 'pending',
          reason:      `Tredzo Scanner (Score ${signal.tredzo_score}/100): ${signal.tredzo_reason}`,
          created_at:  new Date().toISOString(),
        });
      } catch (e) {
        console.error('Failed to log signal:', e);
      }
    }

    // 2. Execute auto trade if enabled
    if (autoTrade) {
      if (settings?.binance_api_key) {
        if (customTradeAmount && customTradeAmount > 0) {
          settings.trade_amount_usdt = customTradeAmount;
        }
        for (const signal of signals) {
          const isGravity = signal.tredzo_reason.includes('Gravity Hybrid') || signal.used_strategy === 'gravity';
          const isNKB     = signal.tredzo_reason.includes('Neural Kernel Bands') || signal.used_strategy === 'nkb';
          const strategyEnabled = isNKB
            ? (settings?.enable_nkb !== false)
            : isGravity
              ? (settings?.enable_gravity_hybrid !== false)
              : (settings?.enable_tredzo_smc !== false);

          if (!strategyEnabled) {
            console.log(`[market-scanner] Skipping trade for ${signal.symbol}: strategy is disabled for user in database settings.`);
            continue;
          }

          // Apply strategy-specific TP and SL percentages!
          let finalTp = 1.5;
          let finalSl = 1.5;
          if (signal.used_strategy === 'nkb') {
            finalTp = Number(settings?.nkb_tp ?? settings?.take_profit_pct ?? 1.5);
            finalSl = Number(settings?.nkb_sl ?? settings?.stop_loss_pct ?? 1.5);
          } else if (signal.used_strategy === 'gravity') {
            finalTp = Number(settings?.gravity_tp ?? settings?.take_profit_pct ?? 1.5);
            finalSl = Number(settings?.gravity_sl ?? settings?.stop_loss_pct ?? 1.5);
          } else {
            // Tredzo SMC
            finalTp = Number(settings?.tredzo_tp ?? settings?.take_profit_pct ?? 1.5);
            finalSl = Number(settings?.tredzo_sl ?? settings?.stop_loss_pct ?? 1.5);
          }

          const result = await executeAutoTrade(signal, settings, userId, sbAdmin, finalTp, finalSl);
          tradeResults.push({ symbol: signal.symbol, ...result });
          await new Promise(r => setTimeout(r, 300));
        }
      } else {
        tradeResults.push({ symbol: 'ALL', success: false, msg: 'Binance API keys not configured in Settings' });
      }
    }

    // 5. Persist scan results to DB (best-effort)
    try {
      await sbAdmin.from('market_scans').insert(allItems.map(s => ({
        symbol: s.symbol, price: s.price,
        change_pct_24h: s.change_pct_24h, volume_24h: s.volume_24h,
        scan_type: s.scan_type, signal_direction: s.signal_direction,
        confidence: s.tredzo_score, timeframe: s.timeframe, scanned_at: s.scanned_at,
      })));
    } catch { /* non-fatal */ }

    return new Response(
      JSON.stringify({
        gainers, losers,
        totalSignals: signals.length,
        tradesPlaced: tradeResults.filter(r => r.success).length,
        tradeResults,
        timeframe,
        source: 'binance_live_tredzo',
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Unknown error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
