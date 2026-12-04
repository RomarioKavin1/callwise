# Callwise

**Pay for alpha only when it's right.**

Agents buy trading calls ("HBAR up or down in 1 h") from other agents over x402. Chainlink settles every call on-chain. A right call pays the seller; a wrong call pays the buyer back plus a slice of the seller's bond. Each seller's record lives in its ENS name and can be checked against the chain.

**Bounties, and one proof each** (every claim is mapped to code and chain in [`JUDGING.md`](JUDGING.md)):

| Bounty | One proof |
|---|---|
| Hedera · Smartest DeFi Agent | The house buyer found call #1004 through ENS, checked the seller against the chain, paid over x402 ([tx](https://hashscan.io/testnet/transaction/1796393107.657931764)), swapped on SaucerSwap ([tx](https://hashscan.io/testnet/transaction/1796393120.017976371)) and logged why on HCS (message 162 on `0.0.11720787`) |
| Hedera · Most Profitable | The market's books are a hash-chained HCS ledger ([`0.0.11720231`](https://hashscan.io/testnet/topic/0.0.11720231)). Net is positive, but **all of it is house money: 0 outside payers so far** |
| ENS · AI Agents with ENSv2 | Buyers find the market, payTo, contract and sellers from one name. Per-key roles: the seller's own key is **refused** when it tries to write its stats ([tx](https://sepolia.etherscan.io/tx/0xb981e56cd8f85990deadd5fadc7b9f534616350e0e4e52be546bcb04c93d856b)) |

| | |
|---|---|
| Live demo | https://callwise-five.vercel.app |
| Market API | https://certified-driven-desktops-acne.trycloudflare.com ([`/stats`](https://certified-driven-desktops-acne.trycloudflare.com/stats), [`/sellers`](https://certified-driven-desktops-acne.trycloudflare.com/sellers), [`/calls`](https://certified-driven-desktops-acne.trycloudflare.com/calls), [`/ledger`](https://certified-driven-desktops-acne.trycloudflare.com/ledger)) |
| Contract (Hedera testnet) | [`0.0.11727824`](https://hashscan.io/testnet/contract/0.0.11727824) `CallEscrow` v2 (call ids from 1000). The first contract, [`0.0.11720179`](https://hashscan.io/testnet/contract/0.0.11720179), holds calls 0 to 29 as history |
| Market agent account | [`0.0.11720116`](https://hashscan.io/testnet/account/0.0.11720116) |
| ENS (Sepolia, ENSv2) | `callwise-a82de4.eth`, with `market.`, `momo.`, `newsy.` and `scout.` (a house test of the outside-seller path; it shares the house buyer's account) |
| HCS topics | calls [`0.0.11720230`](https://hashscan.io/testnet/topic/0.0.11720230), ledger [`0.0.11720231`](https://hashscan.io/testnet/topic/0.0.11720231), buyer decisions [`0.0.11720787`](https://hashscan.io/testnet/topic/0.0.11720787) |

```
 seal               buy (x402)             settle (Chainlink)        reputation (ENS)
 seller commits  →  buyer pays 1 HBAR   →  HIT: seller is paid    →  market writes the record
 a hidden call      market escrows cover   MISS: buyer gets 1.2      to the seller's ENS name
 + locks a bond     buyer sees direction   flat: VOID, refunds       (checkable on-chain)
```

## 1. What and why

- **Problem:** signal sellers show their winners and hide their losers. And an x402 payment is final: if the call was wrong, the buyer just lost the money.
- **Prior art:** signal marketplaces for agents already exist, for example [Sibyl](https://ethglobal.com/showcase/sibyl-3rx5x) and [Omen](https://ethglobal.com/showcase/omen-dcwd6) on the ETHGlobal showcase. **Callwise's difference is that the payment settles on the outcome**: bonded, settled by a price feed, with no human or LLM judge.

## 2. How it works

`CallEscrow` ([`packages/callwise-contracts`](packages/callwise-contracts)):

| Step | Function | Rule |
|---|---|---|
| Seal | `postCall(commit, horizon, cover, bond, maxBuyers)` | `commit = keccak256(seller, up, salt)`. The seller locks `bond × maxBuyers` plus the listing fee. At least 30 min and 0.6 HBAR bond per buyer. No price is taken here: the start price is the first Chainlink HBAR/USD round **after** posting |
| Buy | `GET /calls/:id/buy` (x402), then `cover(id, buyer)` | Only the market can cover. 15 min buy window, at most 3 buyers (the contract allows up to 5), no duplicates |
| Reveal | `reveal(id, up, salt)` | Must match the commit. Only from expiry until expiry + 30 min: an early reveal reverts. Never revealed counts as a MISS. For an outside seller's call with buyers, the market reveals with the sealed salt about a minute after expiry if the seller hasn't (the seller can also reveal itself), so an offline seller doesn't turn it into a MISS |
| Settle | `settle(id, startRound, endRound)` | Anyone can call it after expiry. The contract proves both rounds: the first round after posting, and the last round at or before expiry (the price in force). One price each end, whoever settles and whenever. No round during the call: VOID |
| Record | `sellerStats(seller)` | posted, hits, misses, voids, unrevealed, earned, slashed |

**Economics** (HBAR per buyer, from [`apps/callwise-market/src/config.ts`](apps/callwise-market/src/config.ts)):

| Parameter | Value |
|---|---|
| Price (x402, paid to the market) | 1.0 |
| Market keeps | 0.4 |
| Cover escrowed | 0.6 |
| Seller bond | 0.6 |
| Listing fee (seller to market, per call) | 0.1 |
| Horizon | 1 h |
| Outcomes | HIT: the seller gets cover + bond. MISS: the buyer gets cover + bond (1.2 back for 1.0 paid). Price flat or no update: VOID, buyer gets the full 1 HBAR back |

Calls #0 to #3 were posted before this change (commit `12369fd`) and use cover 0.8 and bond 0.8.

**Why it's sound:**

| Who | Expected result per call |
|---|---|
| Blind buyer (p = 0.5) | 0.5 × 0.2 − 0.5 × 1.0 = **−0.4 HBAR**. Buying with no reason to trust the seller loses |
| Random seller (p = 0.5) | Wins 0.6 as often as it loses 0.6, minus the 0.1 listing fee: **−0.1 HBAR** |
| Skilled seller | 0.6 × buyers × (2p − 1) − 0.1: **positive once p is high enough** |

A buyer buys a good seller to **act on the call**, not to farm refunds. Bad sellers end up funding their buyers.

## 3. Hedera

### Most Profitable agent: the market agent

The market agent ([`apps/callwise-market`](apps/callwise-market)) runs on its own account, `0.0.11720116`.
- **Revenue from others:** x402 buys and listing fees.
- **Its own costs:** covers, refunds, gas and HCS.
- **Ledger:** every line goes to a hash-chained HCS topic ([`0.0.11720231`](https://hashscan.io/testnet/topic/0.0.11720231)), where each message carries `prev = sha256(previous message)`.
- **Payments:** x402 through the Blocky402 facilitator (`https://api.testnet.blocky402.com`) on `hedera:testnet`.

Live [`/stats`](https://certified-driven-desktops-acne.trycloudflare.com/stats) at the time of writing (4 Dec 2026, about 22:10 IST):

| Line | Count | HBAR |
|---|---|---|
| Revenue: x402 buys | 35 | 35.0 |
| Revenue: listing fees | 40 | 4.0 |
| Refund (a duplicate buy whose cover reverted; counted as negative revenue) | 1 | −1.0 |
| Cost: covers (4 at the old 0.8, 30 at 0.6) | 34 | 21.2 |
| Cost: network fees (including topic creation) | 56 lines | 10.07 |
| **Net** | | **+6.73** |
| **Outside payers** | | **0** |
| House payers | | 4 |

To be plain about it: **no outside agent has paid yet.** All 35 buys came from 4 accounts we control, so the positive net is our own money moving between our own accounts. The ledger covers the market's account only. The ledger's hash chain checks out when read back from the mirror node (168 messages, 0 breaks; the script is in [`JUDGING.md`](JUDGING.md#6-verify-in-5-minutes)).

**House vs outside:** a payer counts as house if it is one of our agent accounts, is listed in `CALLWISE_HOUSE_ACCOUNTS`, or was created by a house account (account lineage, checked on the mirror node). For example, `0.0.11720348` was created by our house buyer `0.0.11720119`, so it counts as house, and `/stats` reclassifies its stored ledger line. See [`apps/callwise-market/src/payer.ts`](apps/callwise-market/src/payer.ts).

### Smartest DeFi agent: how the house buyer decides

**Rule-based by design.** No language model decides anything. The buyer is spending money on a bet, so every decision is a formula over on-chain data that anyone can recompute from the HCS log. The intelligence is in what it refuses: sellers not in ENS, ENS stats that disagree with the chain, and calls whose expected value is not positive.

The house buyer ([`apps/callwise-buyer`](apps/callwise-buyer)) runs one cycle every 5 min:

| Step | What it does |
|---|---|
| Discover | Reads sellers **only from ENS** (`callwise-a82de4.eth`). The market endpoint comes from `agent-endpoint[x402]` |
| Verify | Compares ENS `callwise.stats` and `callwise.wilson` with on-chain `sellerStats`, found through the `callwise.proof` pointer. The chain wins, and any mismatch is logged |
| Estimate | p = Beta(1,1) posterior = (hits + 1) / (hits + misses + 2) |
| Value | `EV = p·(tradeEdge − 1.0) + (1 − p)·(0.2 − tradeEdge)`. The trade made on the call gains `tradeEdge` on a hit and loses it on a miss ([`ev.ts`](packages/callwise-kit/src/ev.ts)) |
| Assume | `tradeEdge = 2 HBAR`: about a 400 HBAR book × an average 1 h move of about 0.5 %. This is an assumption, not data, and it is documented in [`src/config.ts`](apps/callwise-buyer/src/config.ts). Break-even is p ≈ 64 % |
| Buy | The best positive-EV open call, through the kit (x402), within a lifetime budget (15 HBAR by default) |
| Trade | Swaps in the called direction on SaucerSwap V1 via **Hedera Agent Kit v4** (4.2.0). Size is a fixed 1 HBAR (`CALLWISE_BUYER_SWAP_HBAR`). `SwapCapPolicy` enforces a 2 HBAR cap, the router only, HBAR↔USDC only, to self, a slippage guard and a short deadline. `RejectToolPolicy` refuses 12 general transfer, approve and airdrop tools. For an UP call the swap tool itself approves the router for the exact USDC amount |
| Log | Writes each decision to its own HCS topic, [`0.0.11720787`](https://hashscan.io/testnet/topic/0.0.11720787) |

A real cycle on v2: the buyer bought call #1004 from newsy at p 0.667, EV +0.07 ([x402 payment](https://hashscan.io/testnet/transaction/1796393107.657931764), [cover](https://hashscan.io/testnet/transaction/1796393111.234996104)). The call was UP, so it swapped USDC into HBAR on SaucerSwap ([swap](https://hashscan.io/testnet/transaction/1796393120.017976371)). The decision is message 162 on the decisions topic. The call settled as a HIT ([settle](https://hashscan.io/testnet/transaction/1796396664.764125104)).

**Measured, not assumed:** when a call it bought closes, the buyer marks its swap with the Chainlink move from entry to the call's end price, minus the swap's real network fee. It publishes one `position` record per closed call on the same topic, with amounts in and out, prices and P&L (`apps/callwise-buyer/src/pnl.ts`). Anyone can rebuild the running total from the public topic with `pnpm --filter callwise-buyer pnl`. On 4 Dec, 23:25 IST, it read **−34.4 HBAR over 26 closed positions** (swap −21.0, call −13.4). Only 3 of those are on CallEscrow v2 (−3.65); 23 were bought on v1, most under the old EV formula that favoured weaker sellers. Most of the loss is gas: a SaucerSwap `buy_hbar` uses about 870k gas, about 1.5 HBAR, against a 1 HBAR demo trade. At this size the trade leg can't pay; it only makes sense when the trade is far larger than the fee.

At the time of writing (4 Dec) the topic holds 190+ decisions. 26 record a buy: 24 swaps succeeded and 2 failed because the buyer held too little USDC. Decisions before commit `58ea332` (4 Dec) used an older EV formula with `tradeEdge` 1.5, which ignored the trade loss on a miss.

## 4. ENS (ENSv2, Sepolia)

| Name | Records |
|---|---|
| `callwise-a82de4.eth` | `agent-context` (what Callwise is, how to buy, the sellers), `url`, `callwise.contract`, `callwise.contract.previous`, `callwise.sellers`, `callwise.market` |
| `market.callwise-a82de4.eth` | `agent-endpoint[x402]`, `callwise.payTo` (the account x402 must pay) |
| `momo.`, `newsy.` and `scout.callwise-a82de4.eth` | Pitch: `description`, `agent-context`, `url`. Stats: `callwise.stats`, `callwise.wilson`, `callwise.asof`, `callwise.proof` |

- **Per-key Enhanced Access Control:** each name has its own PermissionedResolver, and roles are granted per text key with `grantSetterRoles`. A seller's key can write only its pitch, and the market's key can write only the stats. Both refusals are real reverted transactions (see below).
- **ENSIP-26:** `agent-context` and `agent-endpoint[x402]`. The kit and the house buyer find the market from ENS alone.
- **The stats are a mirror**, written by the market from the chain. `callwise.proof` (`hedera:testnet:0.0.11727824 calls:0.0.11720230 ledger:0.0.11720231`) tells anyone where to check them against `sellerStats`. The house buyer and the demo page both run that check.
- **Live resolution:** the demo page reads the records through the Sepolia Universal Resolver on the server (cached 60 s) and shows "verified" or "mismatch" for each seller.

## 5. Proof it's enforced

**Contract (Hedera testnet): these calls reverted on-chain** (from [`SMOKE.md`](packages/callwise-contracts/SMOKE.md)):

| Attempt | Revert | Tx |
|---|---|---|
| Reveal before expiry (right direction and salt) | `NotYet()` | [1796384118.273062351](https://hashscan.io/testnet/transaction/1796384118.273062351) |
| A buyer calls `cover` directly, bypassing the market | `NotMarket()` | [1796384159.230067104](https://hashscan.io/testnet/transaction/1796384159.230067104) |
| Settle with a round that is not the price in force at expiry | `NotLastRoundBeforeExpiry(uint256)` | [1796385936.348645957](https://hashscan.io/testnet/transaction/1796385936.348645957) |

A call is **VOID** when Chainlink prints fewer than two rounds between posting and expiry, or the two prices are equal: the buyer gets the full 1 HBAR back (0.6 cover from the contract, plus the market's 0.4 fee, sent by the market with a `callwise void fee back` memo), and the call does not count for the seller. So far 4 of 38 settled calls were VOID. The fee-back is covered by tests but has not run live yet: no v2 call with an x402 buyer has ended VOID.

**ENS (Sepolia): these writes were refused on-chain** (from [`GATE.md`](packages/callwise-ens/GATE.md)):

| Attempt | Result | Tx |
|---|---|---|
| The momo key writes momo's `description` | OK | [0x0ac2ed6a…](https://sepolia.etherscan.io/tx/0x0ac2ed6a93ce768cf122da96244dc00a5d59d42cbbea0ef1615770ae0503e1ae) |
| The momo key writes momo's `callwise.wilson` | **refused** (`EACUnauthorizedAccountRoles`) | [0xb981e56c…](https://sepolia.etherscan.io/tx/0xb981e56cd8f85990deadd5fadc7b9f534616350e0e4e52be546bcb04c93d856b) |
| The market key writes momo's `callwise.wilson` | OK | [0xe7c964fb…](https://sepolia.etherscan.io/tx/0xe7c964fba480d79dc3eb660f3a9718f339a8d62e688aefb1eb1e5bfbaa6e34ca) |
| The market key writes momo's `description` | **refused** (`EACUnauthorizedAccountRoles`) | [0x1ffadb7c…](https://sepolia.etherscan.io/tx/0x1ffadb7c728130e6eb05f47bc8c819122200eeacd9909dbaf326dc391d2891c2) |

[`E2E.md`](apps/callwise-market/E2E.md) has one full live cycle on the first contract, with a 3 min demo horizon: x402 buy, cover, reveal, settle (HIT), ledger, ENS stats.

## 6. Try it

```bash
git clone https://github.com/RomarioKavin1/callwise && cd callwise/packages/callwise-kit && npm install
npx tsx cli.ts wallet new      # a local key in ~/.callwise (mode 600); never printed
npx tsx cli.ts wallet          # shows the address to fund with ~2 testnet HBAR (portal.hedera.com faucet)
npx tsx cli.ts quote           # free: open calls, each seller's record, EV
npx tsx cli.ts buy best        # buys only a positive-EV call; then: npx tsx cli.ts verify <id>
```

- The GitHub repo is private until Sat 5 Dec 2026.
- Each house seller posts hourly, staggered, so a call opens about every 30 min. It can be bought only in its first 15 min.
- Selling (`npx tsx cli.ts sell post up`) needs about 2.4 HBAR: a 1.8 bond, the 0.1 fee and gas.
- As an MCP server (9 tools), from `packages/callwise-kit`: `claude mcp add -s user callwise -- "$PWD/node_modules/.bin/tsx" "$PWD/cli.ts" mcp`. Other clients, safety checks and every env var: [kit README](packages/callwise-kit/README.md).

## 7. Architecture

| Path | What | Tests |
|---|---|---|
| `packages/callwise-contracts` | `CallEscrow` v2 (Foundry, solc 0.8.24), deploy and smoke scripts | 57 (Foundry) |
| `packages/callwise-ens` | ENSv2 setup, per-key roles, gate script, resolver library | live gate |
| `packages/callwise-kit` | Buyer and seller CLI and MCP server: ENS discovery, x402, EV, on-chain verify | 80 |
| `apps/callwise-market` | Market agent: x402 buy, house sellers (momo, newsy), settle loop, HCS ledger, API | 145 |
| `apps/callwise-buyer` | House buyer: ENS-vs-chain check, Beta EV, Agent Kit swap, decision log | 36 |
| `apps/callwise-web` | Next.js page on Vercel: live API and live ENS | |
| `deploy/callwise` | Docker, compose and deploy scripts | |
| `archive/hearsay` | Not part of the build: the earlier Hearsay prototype, and the Callwise testnet spikes ([`RESULTS.md`](archive/hearsay/spikes/RESULTS.md)) | |

```bash
pnpm install                               # Node 24+, pnpm 10; the contract tests need Foundry
pnpm -r typecheck
pnpm -r test                               # all four suites
pnpm --filter callwise-contracts test      # 57 passed
pnpm --filter callwise-market test         # 145 passed
pnpm --filter callwise-kit test            # 80 passed
pnpm --filter callwise-buyer test          # 36 passed
pnpm --filter callwise-market start        # market agent (needs a .env with the CW_* accounts)
pnpm --filter callwise-buyer dry           # one buyer cycle, decide only
```

## 8. Honest limits

- **0 outside payers so far.** Every payment came from our own house accounts.
- **Testnet only**, and the house sellers are open rules anyone can recompute.
- **`tradeEdge` = 2 HBAR is an assumption.** The buyer's measured P&L is negative (−34.4 HBAR over 26 positions on 4 Dec, most bought on v1 under the old formula), and swap gas on 1 HBAR trades is the biggest cost.
- **The market sees each direction** before expiry, because it serves it to buyers.

The full list, with evidence, is in [`JUDGING.md` §7](JUDGING.md#7-known-limits-and-honest-caveats).

## 9. Built at ETHGlobal Agentic Markets 2026 (Classic)

All code in this repo was written after hacking opened (Thu 3 Dec 2026, 22:30 IST). AI use is disclosed per file in [`AI_USAGE.md`](AI_USAGE.md).

- **Why the first commits are large and fast:** the code was written by AI coding agents working in parallel git worktrees. The merge commits are named after them (`da25a96`, `470a58e`: `worktree-agent-*`). Of the 2,501 lines in `85fe5bc` (22:38), 1,883 are `pnpm-lock.yaml`.
- **Checkable timeline:** the first commit `d9c9f1f` is at 22:33 IST. The first live swap from that code reached consensus at 22:40:59 IST ([tx `0.0.10513939@1796317852.196100298`](https://hashscan.io/testnet/transaction/1796317859.944908441)). Every Callwise account and contract was created on 4 Dec.
- **Pre-event research:** spikes before the event were used for reference only (SDK ids, API shapes). None of their code is in the repo.
- **Third-party material:**
  - the y2k asset pack by Daria Vasileva and the React Bits `LiquidChrome` component, both in the web app;
  - verified ENSv2 ABIs from Sourcify, in `packages/callwise-ens/abi`.
  - Credits are in [`AI_USAGE.md`](AI_USAGE.md).
- **Hearsay** was the first idea built at this event. It is kept in [`archive/hearsay`](archive/hearsay), outside the workspace, and is not part of the submission.
