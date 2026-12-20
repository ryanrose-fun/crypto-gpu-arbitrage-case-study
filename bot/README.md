# Pearl bot source archive

> [!WARNING]
> **Vast.ai restricts this use.** Under the [Vast.ai Terms of Use](https://vast.ai/terms) dated 1 September 2026, the automated marketplace queries and monitoring described here require express authorisation in a separate written agreement (Prohibited Activities, item 18). Systematic data collection for a dataset or benchmark also requires written permission (item 7). Item 22 prohibits cryptocurrency mining if you purchase service credits by credit card.
>
> This is an offline engineering archive. It grants no permission to run the bot. Check the current terms and obtain the required authorisation directly from Vast.ai before considering any live use.

This is the final Cloudflare implementation used in the [case study](../README.md), edited for offline review. The earlier desktop prototype and private deployment environment are outside this archive.

## Read the code

| File | What to look for |
| --- | --- |
| [engine.mjs](engine.mjs) | Offer valuation, budget reservations, competing bids and rolling loss checks |
| [worker.mjs](worker.mjs) | Durable Object state, market scans, inventory reconciliation, adaptive estimates, accounting and recovery |
| [page.html](page.html) | Dashboard rendering, worker status and estimated versus credited rewards |
| [test.mjs](test.mjs) | In-memory provider responses, simulated time, budget boundaries and regression cases |

Start with the offer lifecycle. The scanner calls `rank` to price an offer, then `plan` checks it against existing reservations. `submitPage` records the intended order before submission. The coordinator reconciles inventory on the next check. `applyPool` tracks share counts, while `evaluate` compares attributed rewards with charges.

## Run the tests

From this directory with Node.js 24, run

~~~sh
node --test test.mjs
~~~

There is no dependency installation. The tests load the coordinator in memory and substitute mock responses. No credentials or wallet are needed.

## Publication changes

- The default Worker handler returns HTTP 410 and has no scheduled export. Provider requests are disabled. Historical route code remains for inspection, with anonymous status access removed.
- The dashboard is source for review. It has no live login, polling or provider connection.
- A one-off rental review became a generic flag. Account-specific opening balances were replaced with initial state. Identifiers in regression scenarios were replaced and numerical fixtures were adapted.
- The archive excludes production bindings, deployment files, account state, wallet addresses, QR material, access keys and raw logs. Names of environment variables and public provider API paths remain so the code is understandable.

The test suite checks software behaviour. It does not establish that a future rental would be profitable or that provider APIs will keep the same behaviour.
