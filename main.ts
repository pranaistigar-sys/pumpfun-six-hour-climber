// Six-Hour Pump.fun Paper Trading Sprint entry.
//
// Two-tier late-curve climber: a deep tier buys coins at half their curve and
// rides them toward completion (14.7x create price); a breadth tier buys early
// climbers with a small stake so the entry clears the 20-coin guardrail. The
// strategy lives in strategy.ts; this file only wires it to the replay protocol.
import { runBot } from './vendor/makefun-bot.ts';
import { DEFAULT_TIERS, createMultiBot } from './strategy.ts';

await runBot(createMultiBot(DEFAULT_TIERS));
