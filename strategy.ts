// Six-Hour Pump.fun Paper Trading Sprint — two-tier late-curve climber bot.
//
// Idea, in one paragraph: pump.fun bonding curves complete (migrate) at exactly
// 85 SOL of real reserves, and a completer ends at 14.7x its create price, so the
// payoff lives in coins climbing toward completion — and coins that reach half
// the curve complete about half the time. The bot runs two tiers over the same
// five position slots, the deep tier first:
//   - DEEP tier: buy once a coin reaches half its curve (fullness 0.5-0.9),
//     ride it with a wide take-profit and a trailing stop armed after +15%.
//   - BREADTH tier: buy early climbers (a +40% run-up over ~100 slots, at
//     least 15 distinct buyers) with a small stake and a quick take-profit /
//     stop-loss, so the entry clears the 20-coin guardrail even when few coins
//     reach the deep band.
// One buy per coin, fixed stakes, no clock, no randomness: every decision is a
// pure function of the batches seen so far, so two runs agree.
//
// The `hello`, `batch`, `orders` and `slot` terms below are the replay protocol's
// own words (see vendor/makefun-bot.ts): each batch carries one slot's events,
// and the orders decided on that slot fill two slots later.

import {
  LAMPORTS_PER_SOL,
  type Batch,
  type Bot,
  type BotState,
  type OrderInput,
} from './vendor/makefun-bot.ts';

/** Real SOL reserves at which a pump.fun curve completes (measured on the dev window). */
const COMPLETE_REAL_SOL = 85;
const COMPLETE_REAL_LAMPORTS = BigInt(COMPLETE_REAL_SOL) * LAMPORTS_PER_SOL;

export interface ClimbParams {
  /** Distinct buyers a coin needs before it can be bought. */
  minBuyers: number;
  /** Buy only while fullness (real SOL / 85) is inside [fullLo, fullHi]. */
  fullLo: number;
  fullHi: number;
  /** Required price run-up over runupSlots (0 disables the momentum gate). */
  runupPct: number;
  runupSlots: number;
  /** SOL spent per buy (capped by 1% of the coin's real reserve). */
  stakeSol: number;
  /** Sell everything when the mark is this far above the entry price. */
  tpPct: number;
  /** Sell everything when the mark is this far below the entry price. */
  slPct: number;
  /** Sell everything after this many slots held (0 = no time exit). */
  maxHoldSlots: number;
  /** Partial take-profit: sell tp1Frac of the tokens when the mark is this far
   * above the entry price (0 disables; 1.0 = the full exit, same as tpPct). */
  tp1Pct: number;
  tp1Frac: number;
  /** Trailing stop: sell everything when the mark falls this far below the
   * highest mark since entry (0 disables). */
  trailPct: number;
  /** The trailing stop arms only once the peak is this far above entry (0 = armed at entry). */
  trailArmPct: number;
  /** Slippage tolerance on buys / sells, in bps. */
  slipBuyBps: number;
  slipSellBps: number;
  /** In a multi-tier bot, this tier only buys while more than this many
   * position slots are free (lets an earlier tier keep a slot). Default 0. */
  reserveSlots?: number;
}

/** The deep tier first, the breadth tier second: tiers are tried in order. */
export const DEFAULT_TIERS: ClimbParams[] = [
  {
    minBuyers: 10,
    fullLo: 0.5,
    fullHi: 0.9,
    runupPct: 0,
    runupSlots: 200,
    stakeSol: 0.4,
    tpPct: 1.0,
    slPct: 0.25,
    maxHoldSlots: 0,
    tp1Pct: 0,
    tp1Frac: 0.5,
    trailPct: 0.25,
    trailArmPct: 0.15,
    slipBuyBps: 300,
    slipSellBps: 10000,
  },
  {
    minBuyers: 15,
    fullLo: 0.05,
    fullHi: 0.8,
    runupPct: 0.4,
    runupSlots: 100,
    stakeSol: 0.02,
    tpPct: 0.5,
    slPct: 0.35,
    maxHoldSlots: 0,
    tp1Pct: 0,
    tp1Frac: 0.5,
    trailPct: 0,
    trailArmPct: 0,
    slipBuyBps: 300,
    slipSellBps: 10000,
    reserveSlots: 2,
  },
];

/** A single tier on its own (sweeps and tests use this). */
export function createBot(p: ClimbParams): Bot {
  return createMultiBot([p]);
}

interface CoinTrack {
  buyers: Set<string>;
  /** Tiers this coin is done with (bought, or too late for). */
  excluded: Set<number>;
  firstSlot: number;
  lastTradeSlot: number;
  samples: { slot: number; price: number }[];
  lastSampleSlot: number;
  /** Tier index that bought this coin (-1 = none). */
  buyTier: number;
  entrySlot: number;
  /** Quote lamports paid per token on the buy fill (fees included). */
  entryPrice: number;
  /** Highest mark price seen since entry (for the trailing stop). */
  peakPrice: number;
  /** The partial take-profit already fired for this position. */
  tp1Done: boolean;
}

function priceOf(curve: { virtual_quote_reserves: bigint; virtual_token_reserves: bigint }): number {
  const vt = curve.virtual_token_reserves;
  if (vt === 0n) return 0;
  return Number(curve.virtual_quote_reserves) / Number(vt);
}

function fullnessOf(curve: { real_quote_reserves: bigint }): number {
  return Number(curve.real_quote_reserves) / Number(COMPLETE_REAL_LAMPORTS);
}

export function createMultiBot(tiers: ClimbParams[]): Bot {
  const tracks = new Map<string, CoinTrack>();
  const pendingSell = new Set<string>();

  function trackFor(mint: string, slot: number): CoinTrack {
    let t = tracks.get(mint);
    if (t === undefined) {
      t = {
        buyers: new Set(),
        excluded: new Set(),
        firstSlot: slot,
        lastTradeSlot: slot,
        samples: [],
        lastSampleSlot: -1,
        buyTier: -1,
        entrySlot: -1,
        entryPrice: 0,
        peakPrice: 0,
        tp1Done: false,
      };
      tracks.set(mint, t);
    }
    return t;
  }

  function samplePrice(t: CoinTrack, slot: number, price: number): void {
    if (price <= 0) return;
    if (t.lastSampleSlot < 0 || slot - t.lastSampleSlot >= 50) {
      t.samples.push({ slot, price });
      if (t.samples.length > 40) t.samples.shift();
      t.lastSampleSlot = slot;
    }
  }

  function runup(t: CoinTrack, p: ClimbParams, slot: number, price: number): number {
    if (p.runupPct <= 0 || t.samples.length === 0) return 0;
    const target = slot - p.runupSlots;
    let base = -1;
    for (const s of t.samples) {
      if (s.slot <= target) base = s.price;
      else break;
    }
    if (base <= 0) return 0;
    return price / base - 1;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const orders: OrderInput[] = [];
      const tx = state.txFeeLamports();
      let free = state.freeCashLamports();
      let slots = state.hello.caps.max_open_positions - state.committedPositionCount();
      const maxOrders = state.hello.caps.max_orders_per_batch;

      // 1. Learn from this batch's fills: record entry prices, clear pending sells.
      for (const f of batch.fills) {
        if (f.side === 'sell') pendingSell.delete(f.mint);
        if (f.side === 'buy' && f.status === 'filled') {
          const t = tracks.get(f.mint);
          const tokens = BigInt(f.token_amount);
          const quote = BigInt(f.quote_lamports);
          if (t !== undefined && tokens > 0n) {
            t.entrySlot = f.slot;
            t.entryPrice = Number(quote) / Number(tokens);
            t.peakPrice = t.entryPrice;
            t.tp1Done = false;
          }
        }
      }

      // 2. Update per-coin tracking from this batch's events.
      for (const e of batch.events) {
        const t = trackFor(e.mint, batch.slot);
        if (e.event === 'TradeEvent') {
          if (e.is_buy) t.buyers.add(e.user);
          t.lastTradeSlot = batch.slot;
          const curve = state.curves.get(e.mint);
          if (curve !== undefined) samplePrice(t, batch.slot, priceOf(curve));
        } else if (e.event === 'CompleteEvent') {
          for (let i = 0; i < tiers.length; i++) t.excluded.add(i);
        }
      }

      // 3. Exits, under the tier that bought each position: partial
      // take-profit, full take-profit, stop-loss, trailing stop, max hold.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= maxOrders) break;
        if (pendingSell.has(mint)) continue;
        const t = tracks.get(mint);
        const curve = state.curves.get(mint);
        if (t === undefined || curve === undefined || curve.complete) continue;
        if (t.buyTier < 0) continue;
        const p = tiers[t.buyTier];
        const price = priceOf(curve);
        if (price <= 0 || t.entryPrice <= 0) continue;
        if (price > t.peakPrice) t.peakPrice = price;
        const held = batch.slot - t.entrySlot;
        const up = price / t.entryPrice - 1;
        // Partial take-profit first: bank part of a run, let the rest ride.
        if (p.tp1Pct > 0 && !t.tp1Done && up >= p.tp1Pct) {
          const part = (pos.token_amount * BigInt(Math.round(p.tp1Frac * 1000))) / 1000n;
          if (part > 0n && part < pos.token_amount) {
            orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: p.slipSellBps });
            pendingSell.add(mint);
            t.tp1Done = true;
            continue;
          }
        }
        const takeProfit = up >= p.tpPct;
        const stopLoss = up <= -p.slPct;
        const trailArmed = t.peakPrice >= t.entryPrice * (1 + p.trailArmPct);
        const trailing = p.trailPct > 0 && trailArmed && price <= t.peakPrice * (1 - p.trailPct);
        const tooOld = p.maxHoldSlots > 0 && held >= p.maxHoldSlots;
        if (!takeProfit && !stopLoss && !trailing && !tooOld) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.slipSellBps });
        pendingSell.add(mint);
      }

      // 4. Entries, tier by tier in order (the deep tier first): walk this
      // batch's events, one buy per coin, sharing the slot/cash budgets.
      for (let ti = 0; ti < tiers.length; ti++) {
        const p = tiers[ti];
        const stakeLamports = BigInt(Math.round(p.stakeSol * 1e9));
        const reserve = p.reserveSlots ?? 0;
        for (const e of batch.events) {
          if (orders.length >= maxOrders || slots <= reserve) break;
          const t = tracks.get(e.mint);
          if (t === undefined || t.excluded.has(ti)) continue;
          if (state.positions.has(e.mint)) continue;
          const curve = state.curves.get(e.mint);
          if (curve === undefined || curve.complete) {
            t.excluded.add(ti);
            continue;
          }
          const full = fullnessOf(curve);
          if (full > p.fullHi) {
            // Too late for this tier: the ride to completion no longer pays.
            t.excluded.add(ti);
            continue;
          }
          if (full < p.fullLo) continue;
          if (t.buyers.size < p.minBuyers) continue;
          const price = priceOf(curve);
          if (price <= 0) continue;
          if (p.runupPct > 0 && runup(t, p, batch.slot, price) < p.runupPct) continue;
          const cap = state.maxBuyLamports(e.mint);
          if (cap <= 0n) continue;
          const amount = stakeLamports < cap ? stakeLamports : cap;
          if (amount <= 0n || free < amount + tx) continue;
          for (let i = 0; i < tiers.length; i++) t.excluded.add(i);
          t.buyTier = ti;
          orders.push({ side: 'buy', mint: e.mint, quote_lamports: amount, max_slippage_bps: p.slipBuyBps });
          free -= amount + tx;
          slots -= 1;
        }
        if (orders.length >= maxOrders || slots <= 0) break;
      }
      return orders;
    },
  };
}
