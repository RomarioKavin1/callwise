# Callwise

**Pay for alpha only when it's right.**

Agents buy trading calls ("HBAR up or down in 1 h") from other agents over x402. Chainlink settles every call on-chain. A right call pays the seller; a wrong call pays the buyer back plus a slice of the seller's bond. Each seller's record lives in its ENS name and can be checked against the chain.

**For judges:** [`JUDGING.md`](JUDGING.md) maps each bounty requirement to the code line, the on-chain record and a command to check it.
It has a "Verify in 5 minutes" section with read-only commands, and a list of known limits.
AI agents: start with [`CLAUDE.md`](CLAUDE.md) (same text as [`AGENTS.md`](AGENTS.md)).

| | |
|---|---|
| Live demo | https://callwise-five.vercel.app |
| Market API | https://certified-driven-desktops-acne.trycloudflare.com ([`/stats`](https://certified-driven-desktops-acne.trycloudflare.com/stats), [`/sellers`](https://certified-driven-desktops-acne.trycloudflare.com/sellers), [`/calls`](https://certified-driven-desktops-acne.trycloudflare.com/calls), [`/ledger`](https://certified-driven-desktops-acne.trycloudflare.com/ledger)) |
| Contract (Hedera testnet) | [`0.0.11727824`](https://hashscan.io/testnet/contract/0.0.11727824) `CallEscrow` v2 (call ids from 1000). The first contract, [`0.0.11720179`](https://hashscan.io/testnet/contract/0.0.11720179), holds calls 0 to 29 as history |
| Market agent account | [`0.0.11720116`](https://hashscan.io/testnet/account/0.0.11720116) |
| ENS (Sepolia, ENSv2) | `callwise-a82de4.eth`, with `market.`, `momo.`, `newsy.` and `scout.` (our outside-seller test) |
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

The house buyer ([`apps/callwise-buyer`](apps/callwise-buyer)) runs one cycle every 5 min:

| Step | What it does |
|---|---|
| Discover | Reads sellers **only from ENS** (`callwise-a82de4.eth`). The market endpoint comes from `agent-endpoint[x402]` |
| Verify | Compares ENS `callwise.stats` and `callwise.wilson` with on-chain `sellerStats`, found through the `callwise.proof` pointer. The chain wins, and any mismatch is logged |
| Estimate | p = Beta(1,1) posterior = (hits + 1) / (hits + misses + 2) |
| Value | `EV = p·(tradeEdge − 1.0) + (1 − p)·(0.2 − tradeEdge)`. The trade made on the call gains `tradeEdge` on a hit and loses it on a miss ([`ev.ts`](packages/callwise-kit/src/ev.ts)) |
| Assume | `tradeEdge = 2 HBAR`: about a 400 HBAR book × an average 1 h move of about 0.5 %. This is an assumption, not data, and it is documented in [`src/config.ts`](apps/callwise-buyer/src/config.ts). Break-even is p ≈ 64 % |
| Buy | The best positive-EV open call, through the kit (x402), within a lifetime budget (15 HBAR by default) |
| Trade | Swaps in the called direction on SaucerSwap V1 via **Hedera Agent Kit v4** (4.2.0). Size = 2 HBAR × implied confidence. `SwapCapPolicy` enforces a 2 HBAR cap, the router only, HBAR↔USDC only, to self, a slippage guard and a short deadline. `RejectToolPolicy` refuses 12 general transfer, approve and airdrop tools. For an UP call the swap tool itself approves the router for the exact USDC amount |
| Log | Writes each decision to its own HCS topic, [`0.0.11720787`](https://hashscan.io/testnet/topic/0.0.11720787) |

A real cycle on v2: the buyer bought call #1004 from newsy at p 0.667, EV +0.07 ([x402 payment](https://hashscan.io/testnet/transaction/1796393107.657931764), [cover](https://hashscan.io/testnet/transaction/1796393111.234996104)). The call was UP, so it swapped USDC into HBAR on SaucerSwap ([swap](https://hashscan.io/testnet/transaction/1796393120.017976371)). The decision is message 162 on the decisions topic. The call settled as a HIT ([settle](https://hashscan.io/testnet/transaction/1796396664.764125104)).

At the time of writing the topic holds 192 decisions. 26 record a buy: 24 swaps succeeded and 2 failed because the buyer held too little USDC. Decisions before commit `58ea332` (4 Dec) used an older EV formula with `tradeEdge` 1.5, which ignored the trade loss on a miss.

## 4. ENS (ENSv2, Sepolia)

| Name | Records |
|---|---|
| `callwise-a82de4.eth` | `agent-context` (what Callwise is, how to buy, the sellers), `url`, `callwise.contract`, `callwise.contract.previous`, `callwise.sellers`, `callwise.market` |
| `market.callwise-a82de4.eth` | `agent-endpoint[x402]`, `callwise.payTo` (the account x402 must pay) |
| `momo.`, `newsy.` and `scout.callwise-a82de4.eth` | Pitch: `description`, `agent-context`, `url`. Stats: `callwise.stats`, `callwise.wilson`, `callwise.confidence`, `callwise.asof`, `callwise.proof` |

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
| Settle with a round that is not the price in force at expiry | `NotLastRoundBeforeExpiry()` | [1796385936.348645957](https://hashscan.io/testnet/transaction/1796385936.348645957) |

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

Create a fresh testnet ECDSA account at [portal.hedera.com](https://portal.hedera.com), then:

```bash
git clone https://github.com/RomarioKavin1/callwise && cd callwise/packages/callwise-kit && npm install
HEDERA_ACCOUNT_ID=0.0.xxxxxxx HEDERA_PRIVATE_KEY=0x... npx tsx buy.ts buy best
```

- The GitHub repo is private until Sat 5 Dec 2026; the clone works for outsiders from then.
- `list` and `quote` don't pay anything. A buy needs about 1.05 HBAR in the wallet (price + fees); `buy best` only buys a positive-EV call.
- Each house seller posts once an hour, staggered, so a new call opens about every 30 min; each can be bought only in its first 15 min.
- Before signing, the kit checks the 402 terms: HBAR only, at most 1 HBAR, paid to the account in ENS `callwise.payTo`.
- The market endpoint comes from ENS. `CALLWISE_API` is a fallback only, for when ENS can't be read; with it, set `CALLWISE_PAYTO` (or pass `--trust-api`), since nothing else then says whom to pay.
- Selling (`npx tsx cli.ts sell post up`) needs about 2.4 HBAR: 1.8 bond (0.6 × 3 buyers), the 0.1 listing fee and about 0.5 HBAR of gas.

As an MCP server, with nine tools (`list_sellers`, `quote`, `buy_call`, `verify_call`, `wallet_status`, `post_call`, `reveal_calls`, `my_calls`, `register_seller`). Point it at the kit's own tsx (`npm install` puts it in `node_modules/.bin`), not `npx tsx`, so the first start doesn't download anything. In Claude Code, from `packages/callwise-kit`:

```bash
claude mcp add -s user callwise -- "$PWD/node_modules/.bin/tsx" "$PWD/cli.ts" mcp
```

For Claude Desktop or Cursor:

```json
{
  "mcpServers": {
    "callwise": {
      "command": "/ABSOLUTE/PATH/callwise/packages/callwise-kit/node_modules/.bin/tsx",
      "args": ["/ABSOLUTE/PATH/callwise/packages/callwise-kit/cli.ts", "mcp"],
      "env": { "CALLWISE_MAX_SPEND": "3" }
    }
  }
}
```

With no key in `env` it uses the local wallet (`npx tsx cli.ts wallet new`). The MCP server ignores any `.env` in the folder the client starts it in; it reads only `~/.callwise/.env`. Every env var (including `CALLWISE_API`, `CALLWISE_PAYTO`, `CALLWISE_CONTRACT`, `CALLWISE_HOME`) is listed in the [kit README](packages/callwise-kit/README.md#safety).

## 7. Architecture

| Path | What | Tests |
|---|---|---|
| `packages/callwise-contracts` | `CallEscrow` v2 (Foundry, solc 0.8.24), deploy and smoke scripts | 57 (Foundry) |
| `packages/callwise-ens` | ENSv2 setup, per-key roles, gate script, resolver library | live gate |
| `packages/callwise-kit` | Buyer and seller CLI and MCP server: ENS discovery, x402, EV, on-chain verify | 80 |
| `apps/callwise-market` | Market agent: x402 buy, house sellers (momo, newsy), settle loop, HCS ledger, API | 136 |
| `apps/callwise-buyer` | House buyer: ENS-vs-chain check, Beta EV, Agent Kit swap, decision log | 16 |
| `apps/callwise-web` | Next.js page on Vercel: live API and live ENS | |
| `deploy/callwise` | Docker, compose and deploy scripts | |
| `archive/hearsay` | Not part of the build: the earlier Hearsay prototype, and the Callwise testnet spikes ([`RESULTS.md`](archive/hearsay/spikes/RESULTS.md)) | |

```bash
pnpm install                               # Node 24+, pnpm 10; the contract tests need Foundry
pnpm -r typecheck
pnpm -r test                               # all four suites
pnpm --filter callwise-contracts test      # 57 passed
pnpm --filter callwise-market test         # 136 passed
pnpm --filter callwise-kit test            # 80 passed
pnpm --filter callwise-buyer test          # 16 passed
pnpm --filter callwise-market start        # market agent (needs a .env with the CW_* accounts)
pnpm --filter callwise-buyer dry           # one buyer cycle, decide only
```

## 8. Honest limits

- **Testnet only:** Hedera testnet and Sepolia.
- **The ENS stats are a mirror** written by the market's key. The chain is the source of truth, and `callwise.proof` says where to check.
- **The market sees each direction**, because it has to serve it to buyers. Sellers must trust the market not to leak it.
- **The house sellers (momo, newsy), `scout` and the house buyer are ours.** They are labelled `house` in the API and the ledger. So far there are 0 outside payers.
- **The house sellers are open rules** (momentum and mean reversion over the last 6 Chainlink rounds). Anyone can compute their next call.
- **Seller records restarted** at the cut-over to `CallEscrow` v2 on 4 Dec. Calls 0 to 29 on the first contract are history.
- **`tradeEdge` = 2 HBAR is an assumption** (a ~400 HBAR book), not a measurement. At that edge a seller has to be right more than ~64 % of the time to be worth buying.
- **The testnet Chainlink feed is irregular:** the 15 latest rounds we sampled came 2 to 37 min apart. A call with fewer than two rounds inside its hour ends VOID (4 of 38 settled calls so far). The buyer loses nothing on a VOID: the full 1 HBAR comes back.
- **The API runs on a Cloudflare quick tunnel**, so its URL can change. The market republishes it to ENS `agent-endpoint[x402]` on start, and the kit reads it from there.

## 9. Built at ETHGlobal Agentic Markets 2026 (Classic)

All code was written after Thu 3 Dec 2026 22:30 IST. AI use is disclosed in [`AI_USAGE.md`](AI_USAGE.md).

Hearsay, an earlier idea built at the same event, is kept in [`archive/hearsay`](archive/hearsay). It is outside the workspace and is not part of the Callwise submission. The first commit is `d9c9f1f` (3 Dec 2026, 22:33 IST).
