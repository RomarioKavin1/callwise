# Callwise: build spec (v2, locked 2026-12-04 05:00 IST)

**Callwise lets agents pay for trading calls only when they're right. Wrong calls pay the buyer.**

A seller agent seals a call (HBAR higher or lower in 1 h) and locks a bond. Buyers pay by x402. Chainlink settles the call on-chain:
- **Hit:** the seller is paid.
- **Miss:** the buyer gets their money back plus a slice of the seller's bond.

The seller's provable record lives in its ENS name.

Card and reasoning: see the vault (`Ideation/Callwise Card v2.md`, `Callwise Battle Test.md`, `spikes/RESULTS.md`).

## Network facts (verified by the spikes)
| Item | Value |
|---|---|
| Hedera testnet JSON-RPC | `https://testnet.hashio.io/api`, chain id 296 |
| Mirror node | `https://testnet.mirrornode.hedera.com/api/v1` |
| Chainlink HBAR/USD (testnet) | `0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a`, 8 dp, irregular updates (median about 5 min, up to about 50 min) |
| x402 facilitator | `https://api.testnet.blocky402.com`, network `hedera:testnet`, fee payer `0.0.7162784` |

- **Units:** JSON-RPC `value` is in **weibar (1e18 per HBAR)**; `msg.value` and balances inside the EVM are in **tinybar (1e8 per HBAR)**. Never use sub-tinybar values.
- **hashio `eth_call`:** the block timestamp lags a few seconds, so simulate settle at least 10 s after expiry.
- **Fees:** about 0.06–0.34 HBAR per contract call, about 1 HBAR per account create, about 1.8 HBAR to deploy. Hedera charges at least 80 % of the gas limit, so don't over-pad it.

## Accounts (`.env`, gitignored; never print keys)
- **`HEDERA_OPERATOR_ID` / `HEDERA_OPERATOR_KEY`:** the deployer. It is also the Hearsay account, so don't use it for Callwise P&L.
- **`CW_MARKET_ID|KEY|EVM`:** the market agent's own account (0.0.11720116). It is the Most Profitable agent.
- **`CW_MOMO_*`, `CW_NEWSY_*`:** the house seller agents.
- **`CW_BUYER_*`:** the house buyer agent.
- **`CW_{MARKET,MOMO,NEWSY}_SEPOLIA_KEY|ADDR`:** Sepolia wallets for ENS writes.
- `SEPOLIA_OWNER_KEY` owns the ENS root; `SEPOLIA_RPC` is set.

All Hedera keys are ECDSA with an EVM alias. Each agent's EVM address is `CW_*_EVM`.

## Economics (all in HBAR; the page shows a USD hint via Chainlink)
| Parameter | Default |
|---|---|
| Price per buyer (x402 to the market) | **1.0 HBAR** |
| Market fee kept | **0.4 HBAR** (pays the ~0.2 HBAR cover gas; changed 06:40 after live P&L showed a loss) |
| Cover escrowed per buyer | **0.6 HBAR** |
| Bond per buyer (seller) | **0.6 HBAR** (the seller may raise it; it's the stated confidence) |
| maxBuyers per call | **3** |
| Listing fee per call (seller to the market, inside `postCall`) | **0.1 HBAR** |
| Horizon | **1 h** |
| Buy window | first **15 min** after posting |
| Reveal deadline | expiry + 30 min |

- **The call:** `up` or `down` versus the start price, at the Chainlink price in force at expiry.
  - Strictly higher with `up` (or strictly lower with `down`): **HIT**.
  - Equal: **VOID** (everyone made whole, and it doesn't count).
  - Otherwise: **MISS**.
  - Never revealed by the deadline: **MISS**.
- **Outcomes:**
  - HIT: seller receives covers + bond back.
  - MISS: each buyer gets cover + bondPerBuyer, and the unsold bond returns to the seller.
  - VOID: refunds both ways.
- **Why it's sound:**
  - A blind buyer at 50 % loses 0.4 per call on average: 0.5 × (0.6 + 0.6 − 1.0) − 0.5 × 1.0.
  - A random seller loses the listing fee on average.
  - A skilled seller earns.
  - The buyer's EV from seller hit-probability p (Beta(1,1) posterior from on-chain stats) is `EV = (1−p)·0.2 − p·1.0 + p·tradeEdge`. A buyer buys good sellers to **act on the call** (the trade), and bad sellers fund their buyers. Say this honestly in the README.
- **Implied confidence** shown in ENS and on the page: `bond / (bond + cover)`.

- **Who pays gas:** a house seller reveals **and settles** its own calls (it's the party paid on a HIT). The market settles only as a backstop, 10 min after expiry, or for calls without a house seller.

## Contract `CallEscrow` (packages/callwise-contracts, Foundry, solc 0.8.24, evm `paris`)
```
constructor(address feed, address market, uint256 listingFee /*tinybar*/)
postCall(bytes32 commit, uint32 horizon, uint256 coverPerBuyer, uint256 bondPerBuyer, uint8 maxBuyers) payable returns (uint256 id)
   // msg.value == bondPerBuyer*maxBuyers + listingFee; listing fee is credited to market (withdrawable); snapshots startRound/startPrice
   // commit = keccak256(abi.encode(seller, up, salt))
cover(uint256 id, address buyer) payable            // onlyMarket; msg.value == coverPerBuyer; before buyDeadline; < maxBuyers; no duplicate buyer
reveal(uint256 id, bool up, bytes32 salt)            // anyone holding the salt; before revealDeadline
settle(uint256 id, uint80 roundId)                   // anyone; after expiry; round must be the first with updatedAt >= expiry (prev round < expiry)
settleAtLatest(uint256 id)                           // anyone; after expiry; only when latest.updatedAt < expiry (price in force at expiry)
withdrawMarketFees()                                 // onlyMarket
getCall(uint256 id) view returns (Call)              // private array + getter (stack too deep otherwise)
sellerStats(address) view returns (posted, hits, misses, voids, unrevealed, earned, slashed)
callCount() view
events: Posted, Covered, Revealed, Settled(id, outcome, endRound, endPrice), Paid(to, amount)
custom errors for every rejected path: BadValue, NotMarket, BuyWindowClosed, Full, DuplicateBuyer, BadReveal, RevealClosed, NotYet, RoundTooEarly, NotFirstRound, UseRoundProof, AlreadySettled
```
- Payouts are pushed with `call{value}` to the buyers' EVM addresses. Keep `maxBuyers ≤ 5` so the loop stays small.
- If a round-ID edge case appears at a phase boundary, fall back to `settleAtLatest`.
- Write the deployment to `packages/callwise-contracts/deployments/testnet.json`: `{address, contractId, deployTx, feed, market, listingFee, abi}`.

## HCS topics (created by the market agent, ids in `apps/callwise-market/.state`, also mirrored to ENS `callwise.proof`)
| Topic | Contents |
|---|---|
| `callwise-calls` | `{t:"post"\|"cover"\|"reveal"\|"settle", callId, seller, commit?, buyer?, up?, outcome?, startPrice?, endPrice?, tx}` |
| `callwise-ledger` | Hash-chained (`prev` = sha256 of the previous message). `{n, kind:"revenue"\|"cost", what, amountTinybar, counterparty, outside:boolean, tx, prev}`, with each message ≤ 1024 B. The buyer agent's decisions go here too, as `kind:"decision"`. |

## Market agent API (apps/callwise-market, Node HTTP or express, port 8790)
| Endpoint | Behaviour |
|---|---|
| `GET /health` | |
| `GET /stats` | Market P&L: revenue, costs, net, outside payer count, house payer count |
| `GET /sellers` | Read live from ENS plus `sellerStats` on-chain |
| `GET /calls?status=open\|settled` | |
| `GET /settlements` | |
| `GET /ledger` | |
| `GET /calls/:id/buy` | **x402**, 1 HBAR to `CW_MARKET_ID`. 409 before any 402 if the market doesn't hold the call's secret |
| `POST /calls/:id/seal` | Outside seller hands over `{up, salt, signature}` (EIP-191 over `callwise seal <id> <up\|down> <salt>` by the on-chain seller; must match the commit). Stored privately; makes the call buyable |
| `POST /sellers/register` | `{label, evm, description, url?, signature}` (EIP-191 over `callwise register <label> <evm> <sha256(description\|url) hex>`, url `""` when absent; the seller needs ≥ 1 call that **settled with a buyer**; at most `CALLWISE_REGISTER_PER_DAY` (10) new names a day; reserved: `market`, `momo`, `newsy`, `admin`, `official`, `chainlink`, `hedera`, `ens`, `support`, and anything starting with `momo`/`newsy`/`market`). Root owner key creates `<label>.<root>` with the per-key roles; 200, or 202 + `GET /sellers/register/:label` |

How `GET /calls/:id/buy` works:
1. Payment is required. After it settles, the payer account is read from the `PAYMENT-RESPONSE`, and its EVM address is resolved via the mirror node.
2. The market calls `cover(id, payerEvm)` with 0.8 HBAR.
3. It returns `{callId, up, horizon, expiry, startPrice, coverTx, paymentTx}`.
4. If cover fails, the market refunds the 1 HBAR by direct transfer (memo `callwise refund <paymentTx>`) and logs it.
   - The payment is persisted the moment settlement returns. Before any refund the market checks `isBuyer` on-chain (a cover that landed despite an error is a success); before re-sending a refund it looks for it on the mirror node.
   - Each paid request reserves its buyer slot before any await; no buy starts within 60 s of the buy deadline.
   - A call whose seller address has contract code is never sold (`notBuyable: "seller is a contract"`).
   - Refunds count as negative revenue in `/stats` and `/ledger` (same totals); outside/house follows the current house set.

The house sellers run in the same process: they call `postCall` with their own keys and hand the market their `(up, salt)` through an in-process call. The settle loop runs every 60 s: reveal, then `settle` or `settleAtLatest`, then HCS, then ENS stats.

## ENS (Sepolia, ENSv2, reuse `packages/ens` patterns: PermissionedResolver, `grantSetterRoles`, UserRegistry)
- **Names:** root `callwise-<6hex>.eth` (owner `SEPOLIA_OWNER_KEY`); subnames `market`, `momo` and `newsy`.
- **Per-key roles:**
  - Each seller key can set only its **pitch keys** (`description`, `agent-context`, `url`).
  - The market key can set only the **stats keys** (`callwise.stats`, `callwise.wilson`, `callwise.confidence`, `callwise.asof`, `callwise.proof`, `callwise.payTo`, `agent-endpoint[x402]`, `agent-endpoint[mcp]`).
  - Prove both rejections on-chain.
- **Root records:** `agent-context` (markdown: what Callwise is, how to buy, the list of sellers), `url`, and `callwise.contract` (`hedera:testnet:<contractId>`).

## Buyer kit (packages/callwise-kit) and house buyer (apps/callwise-buyer)
- **Kit:** `npx tsx buy.ts` or an MCP stdio server exposing `list_sellers`, `quote` and `buy_call`.
  - Inputs: `HEDERA_ACCOUNT_ID` and `HEDERA_PRIVATE_KEY` from a **fresh faucet account**.
  - It resolves the market via ENS, buys via x402, and prints the call and links.
  - It must work for an outside team in one command.
- **House buyer:**
  1. Discovers sellers **only via ENS**, verifying `callwise.wilson` against on-chain `sellerStats` through `callwise.proof`.
  2. Ranks by EV and buys.
  3. Trades the called direction on SaucerSwap through Hedera Agent Kit with a capped policy (reuse the Hearsay swap tool and `RouterCapPolicy`).
  4. Logs its decision to the ledger.

## Rules
- **Classic track:** all code written after Thu 22:30 IST. Disclose AI help in `AI_USAGE.md`.
- **Testnet only.** Never print or commit keys.
- **Don't touch** Hearsay's `HCS_TOPIC_ID`, `apps/worker`, or `apps/web`.
