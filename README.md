# Pearl on rented GPUs

**Could a small automated bidder turn short-lived GPU rentals into profitable mining time?** I built a system that priced offers, rented GPUs on Vast.ai and measured accepted work through Kryptex. The experiment finished with an estimated **4.74% loss** even counting pending rewards. The biggest surprise was how little of the available inventory translated into sustained work.

![Of 2,958 bids, 334 started rentals, 150 produced accepted work and 33 sustained mining for five minutes.](funnel.svg)

## What happened to the bids?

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

[The aggregated inputs](results.json) drive the calculations and chart. [The tests](test_analysis.py) check the arithmetic, stage counts and treatment of pending rewards. This repository contains an offline case study. The operational bot, deployment files, live endpoints, account identifiers, wallet details and raw logs are excluded.

## Limits

This was a small, changing experiment on one marketplace. The policy evolved during the run. Repeated attempts are correlated, and the counters do not establish that any individual change improved profitability. A five-minute run is a retention measure, not a guarantee of positive returns. These results cannot be extrapolated to a larger budget.
