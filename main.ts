const STEP_MS = 900000;
const START = 1000000000000n;
const SCALE = 1000000000000n;
const FEE_NUM = 9970n;
const FEE_DEN = 10000n;
const ASSETS = ['ETH', 'SOL', 'RAY'];
// The bot's default joke: when the trend is unclear, it keeps its BTC and holds its tongue.
const HOLD = '{"action":"hold"}\n';

const state = Object.fromEntries(ASSETS.map(asset => [asset, {
  history: [], previousFast: null, previousSlow: null, latest: null,
  qty: 0n, entryPrice: null, highest: null,
  pending: null, lastT: null, opened: false
}]));
let btc = START;
let peakEquity = START;
let pauseUntilStep = -1;
let guardActive = false;
let anyPositionEverOpened = false;
let totalLines = 0;

function equity() {
  let e = btc;
  for (const asset of ASSETS) {
    const s = state[asset];
    if (s.qty > 0n && s.latest !== null) e += s.qty * s.latest / SCALE;
  }
  return e;
}
function ema(values, period) {
  if (values.length === 0) return 0;
  const alpha = 2 / (period + 1);
  let v = values[0];
  for (let i = 1; i < values.length; i++) v = alpha * values[i] + (1 - alpha) * v;
  return v;
}
function emit(obj) { return JSON.stringify(obj) + '\n'; }

function decide(line) {
  let c;
  try { c = JSON.parse(line); } catch { return HOLD; }
  if (!c || typeof c !== 'object' || Array.isArray(c)) return HOLD;
  const { asset, t, open, close, high, low, volume } = c;
  if (!ASSETS.includes(asset) || !Number.isSafeInteger(t) || t < 0 ||
      ![open, close, high, low].every(x => typeof x === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(x)) || volume !== '0' ||
      Object.keys(c).length !== 7) return HOLD;
  const s = state[asset];
  const o = BigInt(open), cl = BigInt(close);
  if (o <= 0n || cl <= 0n) return HOLD;

  // Resolve this asset's previous order at this candle's open, before marking the close.
  if (s.pending) {
    const p = s.pending;
    if (t === p.t + STEP_MS) {
      if (p.side === 'buy' && p.spend <= btc) {
        const bought = (p.spend * FEE_NUM / FEE_DEN) * SCALE / o;
        if (bought > 0n) {
          btc -= p.spend;
          s.qty += bought;
          s.entryPrice = o;
          s.highest = o;
          s.opened = true;
          anyPositionEverOpened = true;
        }
      } else if (p.side === 'sell' && s.qty > 0n) {
        const q = p.qty > s.qty ? s.qty : p.qty;
        const proceeds = (q * o / SCALE) * FEE_NUM / FEE_DEN;
        s.qty -= q;
        btc += proceeds;
        if (s.qty === 0n) { s.entryPrice = null; s.highest = null; s.opened = false; }
      }
    }
    s.pending = null;
  }

  s.latest = cl;
  s.lastT = t;
  totalLines++;
  const step = Math.floor(t / STEP_MS);
  const e = equity();
  if (e > peakEquity) peakEquity = e;
  const dd = peakEquity > 0n ? Number((peakEquity - e) * 10000n / peakEquity) / 10000 : 0;
  if (dd > 0.03 && !guardActive) {
    pauseUntilStep = step + 12;
    guardActive = true;
  }
  if (dd < 0.01) guardActive = false;

  const prevFast = s.previousFast, prevSlow = s.previousSlow;
  s.history.push(Number(cl));
  if (s.history.length > 40) s.history.shift();
  const fast = ema(s.history.slice(-6), 6);
  const slow = ema(s.history.slice(-18), 18);
  const crossedUp = prevFast !== null && prevSlow !== null && prevFast <= prevSlow && fast > slow;
  const crossedDown = prevFast !== null && prevSlow !== null && prevFast >= prevSlow && fast < slow;
  s.previousFast = fast;
  s.previousSlow = slow;

  if (s.qty > 0n) {
    if (s.highest === null || cl > s.highest) s.highest = cl;
  }

  // Protect peak equity by exiting every held asset as its next line arrives.
  const guardNow = (peakEquity - e) * 100n > peakEquity * 3n;
  const shouldSell = s.qty > 0n && !s.pending && (guardNow || step < pauseUntilStep || crossedDown ||
    (s.highest !== null && cl * 1000n < s.highest * 975n) ||
    (s.entryPrice !== null && cl * 100n > s.entryPrice * 104n));
  if (shouldSell) {
    const sellValue = e;
    let qty = sellValue * SCALE / cl;
    if (qty > s.qty) qty = s.qty;
    if (qty > 0n) {
      s.pending = { side: 'sell', t, qty };
      return emit({ action: 'sell', pct: 100 });
    }
  }

  const heldAssets = ASSETS.reduce((n, a) => n + (state[a].qty > 0n || state[a].pending?.side === 'buy' ? 1 : 0), 0);
  const inPause = step < pauseUntilStep;
  const trendEntry = crossedUp && cl > o && fast > slow * 1.002;
  let fallbackEntry = false;
  if (!anyPositionEverOpened && totalLines >= 200 && cl > o && s.history.length >= 12) {
    const momentum = (s.history[s.history.length - 1] / s.history[s.history.length - 13]) - 1;
    const best = ASSETS.map(a => {
      const h = state[a].history;
      return h.length >= 13 ? h[h.length - 1] / h[h.length - 13] - 1 : -Infinity;
    });
    fallbackEntry = momentum >= Math.max(...best) && momentum > 0;
  }
  if (!inPause && heldAssets < 2 && s.qty === 0n && s.pending?.side !== 'buy' && (trendEntry || fallbackEntry)) {
    const current = equity();
    let reserved = 0n;
    for (const a of ASSETS) if (state[a].pending?.side === 'buy') reserved += state[a].pending.spend;
    const available = btc - reserved;
    let pct = 30;
    while (pct >= 20 && current * BigInt(pct) / 100n > available) pct--;
    if (pct >= 20) {
      const spend = current * BigInt(pct) / 100n;
      if (spend > 0n) {
        s.pending = { side: 'buy', t, spend };
        return emit({ action: 'buy', pct });
      }
    }
  }
  return HOLD;
}

async function writeLine(text) {
  if (!process.stdout.write(text)) await new Promise(resolve => process.stdout.once('drain', resolve));
}
let buffer = '';
for await (const chunk of process.stdin) {
  buffer += chunk.toString('utf8');
  let idx;
  while ((idx = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, idx);
    buffer = buffer.slice(idx + 1);
    await writeLine(decide(line));
  }
}
if (buffer.length > 0) await writeLine(decide(buffer));
