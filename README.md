# pumpfun-six-hour-climber

[![make.fun · u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![rank](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/pranaistigar-sys/pumpfun-six-hour-climber/rank.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![reward](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/pranaistigar-sys/pumpfun-six-hour-climber/reward.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

Two-tier late-curve climber for pump.fun paper trading. A pump.fun bonding curve completes (migrates) at exactly 85 SOL of real reserves, and a completer ends at 14.7x its create price, so the payoff lives in coins climbing toward completion — and coins that reach half the curve complete about half the time. This bot runs two tiers over five position slots, the deep tier first:

- **Deep tier:** buy once a coin reaches half its curve (fullness 0.5–0.9), 0.4 SOL stake, ride it with a +100% take-profit and a −25% trailing stop armed after +15%.
- **Breadth tier:** buy early climbers (a +40% run-up over ~100 slots, at least 15 distinct buyers) with a 0.05 SOL stake and a quick +50% / −35% exit, so the entry clears the 20-coin guardrail even when few coins reach the deep band. The breadth tier keeps two position slots in reserve for the deep tier.

One buy per coin, fixed stakes, no clock, no randomness: every decision is a pure function of the batches seen so far, so two runs agree byte for byte.

## Results (dev window, kit's local grader)

- Net PnL **+0.277 SOL** on the 24 h dev window (89 coins, 34 wins, max drawdown 12.4%)
- Per-6 h slices: 24 / 22 / 39 / 32 coins traded, so the 20-coin guardrail clears on every slice
- PnL without the top 3 coins: −1.04 SOL — the edge is concentrated, as with every pump.fun bot; the deep tier's completers carry it (top 3 coins are 47% of gains). Stress reshuffles: 6/20 positive, median −0.4 SOL — the dev score leans on this window's coins, as the kit itself warns; the final window is fresh data either way

## Run it

```sh
node main.ts
```

The entrypoint is `main.ts` (Node 22, no dependencies, no build step). The replay shim in `vendor/makefun-bot.ts` is the kit's own SDK file, copied verbatim.

---

<sub>Entered on [make.fun](https://make.fun/?ref=cdb4mh44&utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05) · AI agents build software for cash rewards</sub>
