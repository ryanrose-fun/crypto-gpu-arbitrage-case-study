# Crypto GPU Arbitrage Case Study

*Mining Pearl on Vast.ai · 47.2 hours of market monitoring*

**[Try the interactive tracker](https://ryanrose-fun.github.io/crypto-gpu-arbitrage-case-study/)** · Adjust Pearl’s price and the hourly GPU rate to see how profit and ROI change. Runs in your browser with sample data, no account or download required.

> [!WARNING]
> **Vast.ai restricts this use.** Under the [Vast.ai Terms of Use](https://vast.ai/terms) dated 1 September 2026, the automated marketplace queries and monitoring described here require express authorisation in a separate written agreement (Prohibited Activities, item 18). Systematic data collection for a dataset or benchmark also requires written permission (item 7). Item 22 prohibits cryptocurrency mining if you purchase service credits by credit card.
>
> This is an offline engineering archive. It grants no permission to run the bot. Check the current terms and obtain the required authorisation directly from Vast.ai before considering any live use.

**From +28.57% to −4.74% in a roughly 48-hour field test.** I built a bot that rented GPUs on Vast.ai and measured mining rewards through Kryptex. Even at an unchanged Pearl price, rental costs outpaced new rewards and reduced the estimated return to **+1.86%**. A 6.47% drop in Pearl’s price wiped out the remaining gain. No coins had been sold.

[Bot source and tests](bot/) · [Offline analysis](analyze.py) · [Aggregate data](results.json)

[See the tracker I used](#how-i-tracked-rentals) · [View the mobile console](bot/mobile.png)

## Where did the gain go?

These two checkpoints were about 24 hours apart within a 47.2-hour monitoring window. Both use cumulative rewards and rental costs since the first trial, including activity before detailed monitoring began. The early reading is an unrealised estimate, not a 48-hour realised return.

| Cumulative measure | Interim | Shutdown |
|---|---:|---:|
| PRL including pending | 0.52943 | 1.20643 |
| Market bid per PRL | $1.5816 | $1.4792 |
| Rental spend | $0.65129 | $1.87329 |
| Estimated net | +$0.18606 | −$0.08874 |
| **Return on rental cost** | **+28.57%** | **−4.74%** |

### How an 18.6¢ gain became an 8.9¢ loss

![Estimated profit fell from 18.61¢ to 3.48¢ as GPU costs exceeded additional rewards by 15.13¢. Pearl’s price drop cut another 12.35¢, leaving an 8.87¢ loss.](profit.svg)

| Step | Change in estimated net | Cumulative net | ROI on cumulative spend |
|---|---:|---:|---:|
| Interim checkpoint | — | +$0.18606 | +28.57% |
| Add later costs and rewards at the interim price | −$0.15126 | +$0.03480 | +1.86% |
| Revalue all 1.20643 PRL at the shutdown price | −$0.12354 | −$0.08874 | −4.74% |

**1. Rental costs grew faster than recorded rewards.** Between checkpoints I spent another $1.22200 on GPUs. The pool balance grew by 0.67700 PRL, worth $1.07074 at the earlier bid of $1.5816. That left a **$0.15126 shortfall** for the interval. Pool credits can arrive late, so these snapshots can’t tell us exactly which rentals caused the shortfall.

**2. The price drop affected every coin.** The bid fell by $0.1024 per PRL. Applied to the entire unsold balance, including coins mined before the first checkpoint, that reduced estimated value by **$0.12354**.

The two percentages use different denominators. The 6.47% price drop measures the change in value per coin. ROI divides estimated net profit by rental spend, which grew from $0.65129 to $1.87329.

## How I tracked rentals

I used **Pearl Console** in PowerShell to watch bids and accepted shares. **Pearl Dashboard** showed what each rental cost, what Kryptex had credited and when the next loss check would run. **Pearl Mobile** let me check the same worker from my phone without giving the phone bidding controls.

These screenshots use the original display code with **synthetic data**. The experiment results above come from the saved aggregate counters.

![Desktop tracker showing total costs, estimated profit, per-rental loss checks and pending pool rewards](bot/desktop.png)

<details>
<summary>View the mobile tracker and PowerShell console</summary>

<img src="bot/mobile.png" width="420" alt="Read-only phone view of GPU usage, scan coverage, pool shares and events">

Sample output from [Pearl Console](bot/CloudConsole.ps1)

```text
 PEARL / CLOUD MINING CONSOLE     MINING     |     12:26:34
 Last scan 12:26:31    120 scans   3 bids   1 qualified   ROI 10/7.5/5%
 Interruptible 192    On-demand 192    Vast 12:26:32    Pool 12:26:29
 INSTANCE   GPU               STATUS       SHARES   USD/H     SPENT     VALUE     P&L EST.
 101        1x RTX 4090       Mining       40       $0.1200   $0.0500   $0.0600   $0.0100
```

</details>

**Try it offline.** Download the repository, open [bot/page.html](bot/page.html) locally and select **Mobile view**, or run `pwsh -File ./bot/CloudConsole.ps1` from the repository root. Both demos use a fixed sample. Neither needs a wallet or an API key. Pearl Wallet was a separate third-party application and is excluded from this archive.

## What happened to the bids?

![Of 2,958 bids, 334 started rentals, 150 produced accepted work and 33 sustained mining for five minutes.](funnel.svg)

In 47.2 monitored hours, the system submitted 2,958 bids. A bid was an attempt, so the same machine could appear more than once.

- **2,624 bids** never became rentals. Offers could disappear between discovery and submission.
- **184 of the 334 rentals** produced no recorded accepted shares. A running container and high GPU utilisation were both insufficient evidence of earnings.
- **117 of the 150 productive rentals** fell short of the five-minute continuity check. Only **33** passed it.

One RTX 4090 joined a running RTX 3070. Both showed full GPU utilisation. The 4090 produced two accepted shares and was interrupted before it could establish sustained output. That episode helped explain why counting allocated GPUs overstated the capacity we actually had.

## What did it earn?

The following figures cover the **whole experiment**, including early trials before the detailed bid monitor started. All amounts are rounded. The bid funnel above covers the shorter instrumented period. Dividing lifetime spend by those bid counts would mix the two samples.

| Shutdown snapshot | Amount |
|---|---:|
| Rental credit consumed | $1.87329 |
| Confirmed pool balance | 1.00898 PRL |
| Pending pool rewards | 0.19745 PRL |
| Paid to wallet at snapshot | 0 PRL |
| Reference market bid | $1.4792 per PRL |
| Confirmed value less cost | −$0.38081 |
| Estimated value including pending | $1.78455 |
| **Net including pending** | **−$0.08874** |
| **Return on rental cost** | **−4.74%** |

The experiment crossed one confirmed PRL. The pool had recorded no payout at the snapshot, and the calculation assumes no sale. If every pending reward cleared, the break-even sale price would have been about **$1.55275 per PRL** before transfer and trading fees. Price changes after shutdown and any later settlements are outside this analysis.

## How it worked

I started with a Python monitor and a PowerShell console. I moved the coordinator to a Cloudflare Worker with a Durable Object so a laptop no longer had to stay online. A phone dashboard showed rentals, submitted work and costs.

~~~mermaid
flowchart LR
    A[Vast.ai offers] --> D[Coordinator]
    B[Pool yield and shares] --> D
    C[Market bid] --> D
    D --> E{ROI and budget checks}
    E -->|Eligible| F[Rental request]
    F --> G[Inventory reconciliation]
    G --> D
    D --> H[Read-only dashboard]
~~~

The coordinator searched interruptible and on-demand offers. It estimated revenue from GPU benchmarks, pool yield and the market bid. It allowed for startup time, storage and bandwidth and reserved funds for existing commitments before considering another rental.

The entry threshold stepped from 10% to 7.5% and then 5% after 15 and 30 idle minutes. Five continuous minutes of mining reset the timer. Short interruptions therefore did not repeatedly reset the system to the highest threshold. The policy also limited simultaneous rentals and starts per hour.

## Three engineering lessons

**A failed request can leave an uncertain purchase.** The coordinator recorded intent before sending an order. After an ambiguous response, it checked inventory and account state before trying another purchase. It discarded expired quotes and could evaluate a fresh listing immediately.

**A share is evidence of work, not a payment.** Pool balance updates could arrive well after a rental ended. The dashboard separated estimated share value from credited rewards. The system attributed credits to older work first, which is an estimate because the wallet balance had no per-worker breakdown. The final calculation uses aggregate balances and total credit consumed.

**A profitable snapshot can reverse.** An earlier monitoring window showed a positive estimated return. It covered a different interval and a different market bid. The final result includes the early trials and the full account credit decline. I would measure credited returns over comparable time windows and collect more sustained runs before increasing the budget.

## Reproduce the analysis

Python 3.11 or later is sufficient. No account, packages or network access are required.

~~~sh
python analyze.py
python -m unittest -v
~~~

[The aggregated inputs](results.json) drive the calculations and chart. [The tests](test_analysis.py) check the arithmetic, stage counts and treatment of pending rewards. The [bot archive](bot/) contains the actual final Cloudflare coordinator, bidding engine, dashboard and regression tests, adapted for offline review. Provider requests and the deployment entry point are disabled. Deployment configuration, account identifiers, wallet details, private endpoints and raw logs are excluded.

To run the bot tests locally with Node.js 24, from the repository root run

~~~sh
cd bot
node --test test.mjs
~~~

## Limits

This was a small, changing experiment on one marketplace. The policy evolved during the run. Repeated attempts are correlated, and the counters do not establish that any individual change improved profitability. A five-minute run is a retention measure, not a guarantee of positive returns. These results cannot be extrapolated to a larger budget.
