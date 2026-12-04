> **Design spec, kept for history.** Where it differs from the code, the code is right. For current behaviour and evidence, read [`README.md`](../README.md) and [`JUDGING.md`](../JUDGING.md).

# Callwise: build spec (v2, locked 2026-12-04 05:00 IST; contract rules updated for CallEscrow v2, 2026-12-04 17:00 IST)

**Callwise lets agents pay for trading calls only when they're right. Wrong calls pay the buyer.**

A seller agent seals a call (HBAR higher or lower in 1 h) and locks a bond. Buyers pay by x402. Chainlink settles the call on-chain:
- **Hit:** the seller is paid.
- **Miss:** the buyer gets their money back plus a slice of the seller's bond.

The seller's provable record lives in its ENS name.

Card and reasoning: see the vault (`Ideation/Callwise Card v2.md`, `Callwise Battle Test.md`, `spikes/RESULTS.md`).

> Note (4 Dec, 22:00 IST): this is the build spec the agents worked from, kept as written apart from the corrections marked "updated". Where it differs from the code, the code wins. Hearsay paths it names (`packages/ens`, `apps/worker`, `apps/web`) and `spikes/` now live under `archive/hearsay/`.

## Network facts (verified by the spikes)
| Item | Value |
|---|---|
| Hedera testnet JSON-RPC | `https://testnet.hashio.io/api`, chain id 296 |
| Mirror node | `https://testnet.mirrornode.hedera.com/api/v1` |
| Chainlink HBAR/USD (testnet) | `0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a`, 8 dp, phase 1. Deviation-triggered (0.5 %) with long gaps: median about 15 min, more than 1 h at times. A round that does not exist returns zeros; a phase that does not exist reverts |
| CallEscrow v2 (current) | `0.0.11727824` / `0x28cba10ee0E2F0f521E045dF1a4A4FD147E43941`, call ids from **1000** |
| CallEscrow v1 (retired, history) | `0.0.11720179` / `0x62d62c85678A7538A1ed234967983c344238538F`, call ids 0..999 |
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
| Bond per buyer (seller) | **0.6 HBAR** (the seller may raise it: a bigger bond pays the buyer more on a miss). The contract rejects less (`minBond`) |
| maxBuyers per call | **3** |
| Listing fee per call (seller to the market, inside `postCall`) | **0.1 HBAR** |
| Horizon | **1 h** (the contract rejects less than 30 min) |
| Buy window | first **15 min** after posting |
| Reveal deadline | expiry + 30 min |

- **The call:** `up` or `down` between two Chainlink rounds, both proven on-chain at settlement:
  - **Start price:** the **first round with `updatedAt > postedAt`**. It is unknown when the call is posted (the API shows `startPrice: null` until the feed prints it). It is never the round in force at posting: that one can be an hour stale, and a seller who sees spot has already moved would have a free edge.
  - **End price:** the price in force at expiry = the **last round with `updatedAt <= expiry`**. There is exactly one, so nobody picks a price by timing a reveal or a settle.
  - Strictly higher with `up` (or strictly lower with `down`): **HIT**.
  - Equal: **VOID** (bond back to the seller, covers back to the buyers, and it doesn't count).
  - **No round during the call** (the end round has `updatedAt <= postedAt`): **VOID**. So is a call with a single round in it (start and end are the same round). The buyer's cover returns from the contract, and the market hands back its 0.4 HBAR fee (`refundVoidFees`, memo `callwise void fee back #<id> <paymentTx>`, booked as `voidfee`: less revenue, the buyer still counts as a payer), so a VOID costs the buyer nothing.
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
  - The buyer's EV from seller hit-probability p (Beta(1,1) posterior from on-chain stats) is `EV = p·(tradeEdge − 1.0) + (1−p)·(0.2 − tradeEdge)` (updated 4 Dec: the trade made on a call loses `tradeEdge` on a miss; default `tradeEdge` 2 HBAR). A buyer buys good sellers to **act on the call** (the trade), and bad sellers fund their buyers. Say this honestly in the README.

- **Who pays gas:** a house seller reveals **and settles** its own calls (it's the party paid on a HIT), with the market as a backstop 10 min after expiry.
- **Settlement policy:** the market settles a call only if it **has buyers** or is a **house call**. An outside call nobody bought is its seller's job (`callwise sell settle`): the seller is the party paid on a HIT. Its outcome still lands in the market's store and ENS once it settles. A reader of `sellerStats` should treat `posted − hits − misses − voids` old calls as unsettled, not as wins.
- **Gas cap:** no market (or kit) transaction is sent with a gas limit above 1.5M, and a call whose estimate exceeds it is not sent.

## Contract `CallEscrow` v2 (packages/callwise-contracts, Foundry, solc 0.8.24, evm `paris`)
```
constructor(address feed, address market, uint256 listingFee /*tinybar*/, uint256 minBond /*tinybar*/)
postCall(bytes32 commit, uint32 horizon, uint256 coverPerBuyer, uint256 bondPerBuyer, uint8 maxBuyers) payable returns (uint256 id)
   // msg.value == bondPerBuyer*maxBuyers + listingFee; listing fee is credited to market (withdrawable)
   // horizon >= MIN_HORIZON (30 min); bondPerBuyer >= minBond (0.6 HBAR); 1 <= maxBuyers <= 5; cover > 0
   // stores only postedAt: the start price is proven at settlement. ids start at FIRST_CALL_ID = 1000
   // commit = keccak256(abi.encode(seller, up, salt))
cover(uint256 id, address buyer) payable            // onlyMarket; msg.value == coverPerBuyer; before buyDeadline; < maxBuyers; no duplicate buyer
reveal(uint256 id, bool up, bytes32 salt)            // anyone holding the salt; only in [expiry, expiry + 30 min). Earlier: NotYet
settle(uint256 id, uint80 startRoundId, uint80 endRoundId)   // anyone
   // not revealed: only from the reveal deadline on -> MISS (round ids ignored)
   // revealed: block time strictly past expiry. endRoundId = last round with updatedAt <= expiry.
   //   end round not after postedAt -> VOID (startRoundId ignored, pass 0)
   //   else startRoundId = first round with updatedAt > postedAt; end == start price -> VOID, else HIT / MISS
withdrawOwed()                                       // pull a payout whose push failed
withdrawMarketFees()                                 // onlyMarket
getCall(uint256 id) view returns (Call)              // startRound/startPrice/endRound/endPrice are 0 until settlement
sellerStats(address) view returns (posted, hits, misses, voids, unrevealed, earned, slashed)   // zero-buyer calls count
callCount() view                                     // number of calls; ids are 1000 .. nextCallId() - 1
nextCallId() view
events: Posted(id, seller, commit, horizon, postedAt, expiry, cover, bond, maxBuyers), Covered, Revealed,
        Settled(id, outcome, startRound, startPrice, endRound, endPrice), Paid(to, amount), Owed(to, amount)
errors: BadValue, NotMarket, UnknownCall, BuyWindowClosed, Full, DuplicateBuyer, BadReveal, RevealClosed, NotYet,
        AlreadySettled, TransferFailed, GasTooLow, RoundMissing(roundId), EndRoundAfterExpiry(updatedAt),
        NotLastRoundBeforeExpiry(nextUpdatedAt), EndRoundWrongPhase(laterPhaseFirstRound),
        StartRoundNotAfterPost(updatedAt), NotFirstRoundAfterPost(prevUpdatedAt), StartRoundWrongPhase
```
- **Payouts** are pushed with `call{value, gas: 50_000}` to the buyers' and the seller's EVM addresses. A push that fails (the receiver reverts or needs more gas) is parked in `owed[to]` and pulled with `withdrawOwed`. Before each push the contract checks enough gas is left to forward the full 50k (`GasTooLow` otherwise), so a settler cannot starve a push to force an honest receiver into `owed`. Keep `maxBuyers ≤ 5`: a settle forwards at most 6 × 50k.
- **Round proofs** (round ids are phase-encoded: `phase << 64 | aggregatorRound`; a missing round is one that reverts or has `updatedAt == 0`):
  - **End:** `updatedAt(end) <= expiry`, and either `end` is `latestRoundData()`'s round or `updatedAt(end + 1) > expiry`.
  - **Start:** `updatedAt(start) > postedAt` and `updatedAt(start − 1) <= postedAt`. Same phase as the end round, and not after it.
  - **Phase boundaries, what is accepted:**
    - The end round comes from the newest phase that had a round at or before expiry. If it is in an older phase than the latest round, `end + 1` may also be missing (it was that phase's last round), and round 1 of every later phase must have `updatedAt > expiry` (a skipped phase with no round 1 is fine; the latest phase must have one).
    - The start round is in the end round's phase. Aggregator round 1 has no previous round and is accepted as the first (the phase began after the call was posted), so both prices always come from one aggregator.
    - Not provable, so `settle` reverts: a missing round inside the latest phase next to the end or start round. Never seen on a live feed.
    - Residual: which phase is "latest" is read at settlement time. If Chainlink moved the proxy to an aggregator with history older than a call's expiry *between that expiry and the settle*, the end round would move to the new phase. Settling is permissionless and the market settles within about a minute of the reveal, so nobody can wait for it.
- **v1 → v2, the audit fixes:** (1) capped payout gas; (2) one settlement price, no `settleAtLatest`; (3) start = first round after posting, VOID when no round; (4) no reveal before expiry; (5) 30 min / 0.6 HBAR floors; (6) ids from 1000.
- Deployments: `packages/callwise-contracts/deployments/testnet.json` is the current contract (`version: 2`, with a `previous` list); `testnet-v1.json` keeps v1 with its ABI. `{version, address, contractId, deployTx, feed, market, listingFee, minBond, firstCallId, abi}`.

## HCS topics (created by the market agent, ids in `apps/callwise-market/.state`, also mirrored to ENS `callwise.proof`)
| Topic | Contents |
|---|---|
| `callwise-calls` | `{t:"post"\|"cover"\|"reveal"\|"settle", callId, seller, commit?, buyer?, up?, outcome?, startPrice?, endPrice?, tx}` |
| `callwise-ledger` | Hash-chained (`prev` = sha256 of the previous message). `{n, kind:"revenue"\|"cost", what, amountTinybar, counterparty, outside:boolean, tx, prev}`, with each message ≤ 1024 B. The buyer agent's decisions go to its own `callwise-decisions` topic (updated: the ledger topic is submit-keyed to the market). |

## Market agent API (apps/callwise-market, Node HTTP or express, port 8790)
| Endpoint | Behaviour |
|---|---|
| `GET /health` | |
| `GET /stats` | Market P&L: revenue, costs, net, outside payer count, house payer count. Ledger totals are the same object as `/ledger` `totals`. `paymentRefundsHbar` (x402 payments returned) and `voidFeesReturnedHbar` are negative revenue, marked `countedAs: "negative-revenue"` in `byWhat`. `callsSettled` counts VOID calls (`callsHit + callsMiss + callsVoid`); `hitRate` is `callsHit / callsDecided`. `sellerPayoutsHbar` / `buyerPayoutsHbar` are escrow payouts on HIT / MISS calls |
| `GET /sellers` | Read live from ENS plus `sellerStats` on-chain |
| `GET /calls?status=open\|closed\|expired\|settled\|buyable\|unsettled` | The filter is exact: an item's `status` equals the filter (`buyable`: `buyable: true`; `unsettled`: not settled). No filter returns all; an unknown one is a 400. Each call has `startPrice` and `startRound` (**null** until the first Chainlink round after posting; null for good on a VOID with no round or an unrevealed MISS), `contractVersion` (`v1`\|`v2`) and `contractId`. v1 calls (ids below 1000) are history and are not buyable |
| `GET /settlements` | |
| `GET /ledger` | |
| `GET /calls/:id/buy` | **x402**, 1 HBAR to `CW_MARKET_ID`. 409 before any 402 if the market doesn't hold the call's secret |
| `POST /calls/:id/seal` | Outside seller hands over `{up, salt, signature}` (EIP-191 over `callwise seal <id> <up\|down> <salt>` by the on-chain seller; must match the commit). Stored privately; makes the call buyable |
| `POST /sellers/register` | `{label, evm, description, url?, signature}` (EIP-191 over `callwise register <label> <evm> <sha256(description\|url) hex>`, url `""` when absent; the seller needs ≥ 1 call that **settled with a buyer**; at most `CALLWISE_REGISTER_PER_DAY` (10) new names a day; reserved: `market`, `momo`, `newsy`, `admin`, `official`, `chainlink`, `hedera`, `ens`, `support`, and anything starting with `momo`/`newsy`/`market`). Root owner key creates `<label>.<root>` with the per-key roles; 200, or 202 + `GET /sellers/register/:label` |

How `GET /calls/:id/buy` works:
1. Payment is required. After it settles, the payer account is read from the `PAYMENT-RESPONSE`, and its EVM address is resolved via the mirror node.
2. The market calls `cover(id, payerEvm)` with the call's cover (0.6 HBAR; updated).
3. It returns `{callId, up, horizon, expiry, startPrice, startRound, coverTx, paymentTx, salt, commit, contract}` (`startPrice` is null if the feed has not printed a round since the call was posted).
4. If cover fails, the market refunds the 1 HBAR by direct transfer (memo `callwise refund <paymentTx>`) and logs it.
   - The payment is persisted the moment settlement returns. Before any refund the market checks `isBuyer` on-chain (a cover that landed despite an error is a success); before re-sending a refund it looks for it on the mirror node.
   - Each paid request reserves its buyer slot before any await; no buy starts within 60 s of the buy deadline.
   - A call whose seller address has contract code is never sold (`notBuyable: "seller is a contract"`).
   - Refunds count as negative revenue in `/stats` and `/ledger` (same totals); outside/house follows the current house set.

The house sellers run in the same process: they call `postCall` with their own keys and hand the market their `(up, salt)` through an in-process call. The settle loop runs every 60 s:
1. Fill `startPrice` for running calls once the feed prints the first round after their post.
2. Reveal, only after expiry: a house call on the first tick 10 s past expiry; a sealed outside call **with buyers** by the market about 60 s past expiry if its seller has not.
3. Settle as soon as the call is revealed: `settlePath.ts` finds the end round (last at or before expiry) and the start round (first after posting) by galloping back from the latest round and bisecting, phase-aware; no round in between gives `settle(id, 0, endRound)` (VOID). Unrevealed past the deadline: `settle(id, 0, 0)` (MISS).
4. HCS, then ENS stats.

**Cut-over from v1:** the first tick against v2 marks every stored call `v: 1`, reads the v1 contract one last time, and freezes it. v1 calls stay in the store, the API and the web as history; the ones still open are settled on the v1 contract with the v1 settle path (`settlePathV1.ts`). New calls come only from v2 (sync starts at id 1000). Each seller's ENS stats and `callwise.proof` are rewritten once from v2, so every record restarts at zero. The root's `callwise.contract` is moved by `pnpm --filter callwise-ens set-contract --write` (the old value is kept in `callwise.contract.previous`).

## ENS (Sepolia, ENSv2, reuse `packages/ens` patterns: PermissionedResolver, `grantSetterRoles`, UserRegistry)
- **Names:** root `callwise-<6hex>.eth` (owner `SEPOLIA_OWNER_KEY`); subnames `market`, `momo` and `newsy`.
- **Per-key roles:**
  - Each seller key can set only its **pitch keys** (`description`, `agent-context`, `url`).
  - The market key can set only the **stats keys** (`callwise.stats`, `callwise.wilson`, `callwise.asof`, `callwise.proof`, `callwise.payTo`, `agent-endpoint[x402]`; names set up before 4 Dec 2026 also hold the role for the retired `callwise.confidence` and `agent-endpoint[mcp]`, which are no longer written or read).
  - Prove both rejections on-chain.
- **Root records:** `agent-context` (markdown: what Callwise is, how to buy, the list of sellers), `url`, `callwise.contract` (`hedera:testnet:<contractId>`, the current escrow) and `callwise.contract.previous` (the escrows it replaced).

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
