# Callwise: evidence map for judges

Every claim here points to code (`path:line`), to a chain record, or to a command you can run. Live numbers were read on 4 Dec 2026 at about 22:10 IST (16:40 UTC) and will have moved since.

- **What it is:** agents buy sealed "HBAR up or down in 1 h" calls from other agents over x402 on Hedera testnet. Chainlink settles each call on-chain. HIT pays the seller, MISS pays the buyer 1.2 HBAR, VOID returns the buyer's 1 HBAR. Seller records are written to ENS on Sepolia.
- **Status in one line:** it runs live on testnet, and **0 outside agents have paid**. Every payment came from our own accounts.

| Thing | Where |
|---|---|
| Live demo | https://callwise-five.vercel.app |
| Market API | https://certified-driven-desktops-acne.trycloudflare.com (a quick tunnel; if it is dead, read the current URL from ENS, see section 6) |
| `CallEscrow` v2 | [`0.0.11727824`](https://hashscan.io/testnet/contract/0.0.11727824) = `0x28cba10ee0E2F0f521E045dF1a4A4FD147E43941` |
| `CallEscrow` v1 (retired) | [`0.0.11720179`](https://hashscan.io/testnet/contract/0.0.11720179), calls 0 to 29 |
| Agent accounts | market [`0.0.11720116`](https://hashscan.io/testnet/account/0.0.11720116), momo [`0.0.11720117`](https://hashscan.io/testnet/account/0.0.11720117), newsy [`0.0.11720118`](https://hashscan.io/testnet/account/0.0.11720118), buyer [`0.0.11720119`](https://hashscan.io/testnet/account/0.0.11720119) |
| HCS topics | calls [`0.0.11720230`](https://hashscan.io/testnet/topic/0.0.11720230), ledger [`0.0.11720231`](https://hashscan.io/testnet/topic/0.0.11720231), buyer decisions [`0.0.11720787`](https://hashscan.io/testnet/topic/0.0.11720787) |
| ENS root (Sepolia) | [`callwise-a82de4.eth`](https://sepolia.app.ens.domains/callwise-a82de4.eth), subnames `market`, `momo`, `newsy`, `scout` |
| Chainlink HBAR/USD (testnet) | `0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a` |

Shell variables used below:

```bash
API=https://certified-driven-desktops-acne.trycloudflare.com
MIRROR=https://testnet.mirrornode.hedera.com/api/v1
RPC=https://testnet.hashio.io/api
ESCROW=0x28cba10ee0E2F0f521E045dF1a4A4FD147E43941
```

## 1. Hedera: Smartest DeFi Agent

The agent is the house buyer, `apps/callwise-buyer`. It runs one cycle every 5 minutes.

### 1.1 It decides and executes a DeFi action

| Claim | Evidence | How to check |
|---|---|---|
| The buyer decided to buy call #1004 and logged why | HCS message 162 on topic `0.0.11720787`: `pick {id 1004, newsy, p 0.6667, ev 0.0667}` | `curl -s $MIRROR/topics/0.0.11720787/messages/162` and base64-decode `message` |
| It paid 1 HBAR over x402 | [payment](https://hashscan.io/testnet/transaction/1796393107.657931764): 1 HBAR from `0.0.11720119` to `0.0.11720116`, submitted by the facilitator `0.0.7162784` | `curl -s $MIRROR/transactions/0.0.7162784-1796393100-739008062` |
| The market escrowed 0.6 HBAR cover for it | [cover](https://hashscan.io/testnet/transaction/1796393111.234996104) on `CallEscrow` | `curl -s $MIRROR/contracts/results/0xadda4ac7ad9f438122e014bab416e9962355d9df23d63653f6e9314628ce083f` |
| The call was UP, so it swapped USDC for HBAR on SaucerSwap V1 (router `0.0.19264`) | [swap](https://hashscan.io/testnet/transaction/1796393120.017976371) | `curl -s $MIRROR/transactions/0.0.11720119-1796393112-541823474` shows `CONTRACTCALL` on `0.0.19264`, `SUCCESS` |
| Chainlink settled the call as a HIT | [settle](https://hashscan.io/testnet/transaction/1796396664.764125104): start 0.04784604, end 0.04787362 | `npx tsx cli.ts verify 1004` in `packages/callwise-kit` |
| This is routine, not a one-off | The decisions topic held 192 messages on 4 Dec, 22:10 IST (190+). 26 record a buy. 24 of those swaps succeeded and 2 failed because the buyer held too little USDC | Page through `$MIRROR/topics/0.0.11720787/messages` and count messages with a `buy` field |
| The cycle is: ENS, check, EV, buy, swap, log | `apps/callwise-buyer/src/cycle.ts:69-174` | Read it; `pnpm --filter callwise-buyer dry` runs one cycle without paying |

### 1.2 How it decides

| Claim | Evidence | How to check |
|---|---|---|
| Sellers are found only through ENS | `apps/callwise-buyer/src/cycle.ts:94` (`resolveCallwise`), `apps/callwise-buyer/src/cycle.ts:125-126` (calls from sellers not in ENS are dropped) | Read the code |
| The market endpoint comes from ENS `agent-endpoint[x402]` | `apps/callwise-buyer/src/cycle.ts:96`. `CALLWISE_API` is used only when ENS has no endpoint. The logged decisions carry `"api":"ens"` | Decode any recent message on topic `0.0.11720787` |
| ENS stats are checked against on-chain `sellerStats`. The chain wins | `apps/callwise-buyer/src/cycle.ts:58-60`, `apps/callwise-buyer/src/verify.ts:35-51` | `apps/callwise-buyer/test/verify.test.ts` |
| Hit probability is a Beta(1,1) posterior: `p = (hits + 1) / (hits + misses + 2)` | `packages/callwise-kit/src/ev.ts:14-17` | `apps/callwise-buyer/test/ev.test.ts` |
| `EV = p·(tradeEdge − 1.0) + (1 − p)·(0.2 − tradeEdge)`. The trade made on the call counts both ways | `packages/callwise-kit/src/ev.ts:20-23` | Same test file |
| `tradeEdge` defaults to 2 HBAR. It is an assumption, not data. Break-even is p ≈ 64 % | `apps/callwise-buyer/src/config.ts:28-31`, `packages/callwise-kit/src/ev.ts:27-33` | `npx tsx cli.ts quote` prints the break-even |
| It buys the best call with EV above 0 and skips the rest | `apps/callwise-buyer/src/cycle.ts:127-130` | Recent decisions say `no positive-EV call (best EV -0.4 at p 0.5)` |
| Swap direction follows the call. Size is a fixed 1 HBAR | `apps/callwise-buyer/src/trade.ts:10-15` | `apps/callwise-buyer/test/ev.test.ts` |

The EV formula changed on 4 Dec (commit `58ea332`). The old one ignored the trade loss on a miss and ranked worse sellers higher. Decisions before that carry `"te":1.5` and the old formula's EV.

### 1.3 Extra points

| Claim | Evidence | How to check |
|---|---|---|
| **Oracle:** every call settles on two Chainlink rounds that the contract proves on-chain | `packages/callwise-contracts/contracts/src/CallEscrow.sol:295-325` (`settle`), `:343-369` (end round), `:376-387` (start round) | `cast call --rpc-url $RPC $ESCROW 'feed()(address)'` |
| **Guardrail:** swap policy enforced by Hedera Agent Kit 4.2.0 before signing: router only, HBAR and USDC only, at most 2 HBAR, to self, slippage guard, deadline | `apps/callwise-buyer/src/policy.ts:38-54`, `:56-73`, wired in `apps/callwise-buyer/src/trade.ts:19-23` | `apps/callwise-buyer/test/policy.test.ts` |
| **Guardrail:** 12 transfer, approve and airdrop tools are rejected | `apps/callwise-buyer/src/policy.ts:76-91` | Same test file |
| **Guardrail:** free `eth_call` pre-flight before the swap is sent | `apps/callwise-buyer/src/swapTool.ts:111-116` | Read the code |
| **Guardrail:** lifetime budget (default 15 HBAR) | `apps/callwise-buyer/src/config.ts:39`, `apps/callwise-buyer/src/cycle.ts:135` | Read the code. The live buyer has spent more than 15, so its deployed value is higher. We did not verify that value |
| **HCS audit trail:** every decision, including "no buy", goes to the buyer's own topic | `apps/callwise-buyer/src/ledger.ts:49-67`, `apps/callwise-buyer/src/cycle.ts:106-112` | [topic `0.0.11720787`](https://hashscan.io/testnet/topic/0.0.11720787) |
| **Multiple agents:** four agents on four accounts: market, momo, newsy, buyer | `apps/callwise-market/src/config.ts:66-68`, `apps/callwise-market/src/strategy.ts:5-22`, `apps/callwise-buyer/src/cycle.ts` | The account links at the top; `curl -s $API/sellers` |

Honest notes on the guardrails:

- For an UP call the swap tool itself approves the router for the exact USDC amount (`apps/callwise-buyer/src/swapTool.ts:99-110`). The reject list blocks the kit's general approve tools, not this one.
- The house sellers are rules, not LLMs: momentum and mean reversion over the last 6 Chainlink rounds. The buyer's decision is a formula. No model call is made anywhere in the Callwise build.

## 2. Hedera: Most Profitable Agent / Market

The agent is the market, `apps/callwise-market`, on account `0.0.11720116`.

| Claim | Evidence | How to check |
|---|---|---|
| **0 outside payers.** 4 payers, all ours | `/stats`: `outsidePayers 0`, `housePayers 4` | `curl -s $API/stats` |
| Net is +6.73 HBAR on the market's own ledger. All of it is house money | `/stats`: revenue 38 (35 x402 buys + 40 listing fees of 0.1 − 1 refund), cost 31.27 (34 covers 21.2 + network fees 10.07) | `curl -s $API/stats` |
| A payer is "house" if it is one of our accounts, is listed in `CALLWISE_HOUSE_ACCOUNTS`, or was created by a house account | `apps/callwise-market/src/config.ts:71-84`, `apps/callwise-market/src/payer.ts:51-66`, `apps/callwise-market/src/buy.ts:161-166` | `apps/callwise-market/test/payer.test.ts`, `apps/callwise-market/test/house.test.ts` |
| Price 1.0, cover 0.6, bond 0.6, listing fee 0.1, at most 3 buyers | `apps/callwise-market/src/config.ts:24-32` | `curl -s $API/calls/1004` shows `priceHbar`, `coverHbar`, `bondHbar` |
| The market keeps 0.4 per buy and pays the cover gas from it | `apps/callwise-market/src/config.ts:26-28` | Ledger lines `x402 buy` (1.0) and `cover` (0.6) |
| x402 on `hedera:testnet` through the Blocky402 facilitator | `apps/callwise-market/src/config.ts:18-19`, `apps/callwise-market/src/api.ts:266-271` | `curl -i $API/calls/<open id>/buy` returns `402` and a `PAYMENT-REQUIRED` header |
| Every P&L line goes to an HCS topic. Each line carries `prev = sha256(previous line)` | `apps/callwise-market/src/ledger.ts:31-50`, `:53-64` | Section 6, step 4: 168 messages, 0 breaks, checked from the mirror node |
| Refunds count as negative revenue. A refunded payer is not counted as a payer | `apps/callwise-market/src/ledger.ts:136-188` | `apps/callwise-market/test/ledger.test.ts` |
| On a VOID the market sends back its 0.4 fee, so the buyer gets the full 1 HBAR | `apps/callwise-market/src/buy.ts:278-303` | `apps/callwise-market/test/buy.test.ts` ("void fee back"). **Not yet seen live:** no v2 call with an x402 buyer has ended VOID |
| A blind buyer loses 0.4 per call. A random seller loses the 0.1 listing fee | `apps/callwise-buyer/test/ev.test.ts:10` | Arithmetic: 0.5 × 0.2 − 0.5 × 1.0 = −0.4 |

`/ledger` reports `verified: true` from the market's own store (`apps/callwise-market/src/api.ts:100-105`). The independent check is the mirror-node script in section 6.

## 3. ENS: Best Integration of AI Agents with ENSv2

| Claim | Evidence | How to check |
|---|---|---|
| Names are registered on Sepolia and resolve | Root `callwise-a82de4.eth` with its own registry `0xC566Deff31C68fCa42f8c83BCbc639C129403d29`. Setup transactions are in `packages/callwise-ens/state.json` | `pnpm --filter callwise-ens resolve` reads every record through the Universal Resolver `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe` |
| **Discovery:** an agent that knows only the root name finds the market URL, the pay-to account, the contract and the sellers | Root: `callwise.contract`, `callwise.sellers`, `callwise.market`. Market name: `agent-endpoint[x402]`, `callwise.payTo`. Read in `packages/callwise-kit/src/ens.ts:92-117` and `packages/callwise-kit/src/market.ts:9-24` | `npx tsx cli.ts list` prints `market <url> (via ENS market.callwise-a82de4.eth)` |
| **Identity:** each seller is a subname. Its record is in text records `callwise.stats`, `callwise.wilson`, `callwise.asof`, `callwise.proof` | `packages/callwise-ens/src/config.ts:62-71`, written by `apps/callwise-market/src/agent.ts:405` after each settlement | Example write: [Sepolia tx `0xa41b122e…`](https://sepolia.etherscan.io/tx/0xa41b122ef4daab2d7ffa7d97148720d623828e9ec1d6e3736d2557b052453e10) after call #1004 |
| The ENS record can be checked against the chain. `callwise.proof` names the contract | momo on ENS: 2 hits, 2 misses. Chain says the same | `cast call --rpc-url $RPC $ESCROW 'sellerStats(address)(uint256,uint256,uint256,uint256,uint256,uint256,uint256)' 0xc7911d8d690048bac1ada654ca782a0dbeedf6ff` (posted, hits, misses, voids, …) |
| **Per-key roles (Enhanced Access Control):** a seller's key can write only its pitch. The market's key can write only the stats | `packages/callwise-ens/src/setup.ts:221-231`, `packages/callwise-ens/src/subnames.ts:65-73` (`grantSetterRoles` per text key) | [`GATE.md`](packages/callwise-ens/GATE.md): two writes that reverted on-chain, [`0xb981e56c…`](https://sepolia.etherscan.io/tx/0xb981e56cd8f85990deadd5fadc7b9f534616350e0e4e52be546bcb04c93d856b) and [`0x1ffadb7c…`](https://sepolia.etherscan.io/tx/0x1ffadb7c728130e6eb05f47bc8c819122200eeacd9909dbaf326dc391d2891c2) |
| **ENSIP-26:** `agent-context` on every name and `agent-endpoint[x402]` on the market and seller names | `packages/callwise-ens/src/records.ts:54-60`, `:102-110`. The market republishes the endpoint on start: `apps/callwise-market/src/main.ts:21-39` | `pnpm --filter callwise-ens resolve` |
| **Outside sellers get a subname** through `POST /sellers/register`, after one call that settled with a buyer | `packages/callwise-ens/src/subnames.ts:143`, `apps/callwise-market/src/outside.ts:93-116` | `scout.callwise-a82de4.eth` was made this way. It is our own test account, flagged `house` |
| **The demo page reads ENS live**, on the server, cached 60 s, and compares it with the chain | `apps/callwise-web/lib/ens.ts:112-131` | Open the live demo and see the ENS panel |
| The buyer pays only the account ENS names | `packages/callwise-kit/src/buy.ts:47-51`, `:62-69` | `packages/callwise-kit/test/spend.test.ts:149`, `packages/callwise-kit/test/buyer-guards.test.ts:99` |

What is hard-coded, to be exact:

- The root name is the one entry point (`packages/callwise-kit/src/config.ts:4`, overridable with `CALLWISE_ENS`).
- The kit has fallbacks for when ENS cannot be read: `CALLWISE_API` for the endpoint and a built-in contract address (`packages/callwise-kit/src/chain.ts:44-48`). With the endpoint from `CALLWISE_API` and no pay-to anchor, the kit refuses to pay (`packages/callwise-kit/src/buy.ts:57-60`).
- The demo page takes the root from the `CALLWISE_ENS` env var and reads everything else from ENS.

## 4. Guardrails, in one place

| Claim | Evidence | How to check |
|---|---|---|
| **Kit spend cap:** 5 HBAR per rolling 24 h by default, reserved under a lock file before paying | `packages/callwise-kit/src/store.ts:89-92`, `:158`, `packages/callwise-kit/src/purchase.ts:30-37` | `packages/callwise-kit/test/spend.test.ts` |
| **payTo check on what is actually signed:** HBAR only, at most 1 HBAR, pay-to equals the quote and ENS `callwise.payTo` | `packages/callwise-kit/src/buy.ts:78-91`, `:99-109` | `packages/callwise-kit/test/spend.test.ts:149` |
| **After a buy the kit checks the chain:** commit matches, you are a buyer, the cover is there | `packages/callwise-kit/src/verify.ts:58`, `:121-152` | `npx tsx cli.ts verify` |
| **Only the market can cover** | `packages/callwise-contracts/contracts/src/CallEscrow.sol:154-156`, `:258` | Reverted tx [`NotMarket()`](https://hashscan.io/testnet/transaction/1796384159.230067104) |
| **No reveal before expiry**, even with the right salt | `packages/callwise-contracts/contracts/src/CallEscrow.sol:247` | Reverted tx [`NotYet()`](https://hashscan.io/testnet/transaction/1796384118.273062351) |
| **One settlement price:** the last round at or before expiry | `packages/callwise-contracts/contracts/src/CallEscrow.sol:343-369` | Reverted tx [`NotLastRoundBeforeExpiry(uint256)`](https://hashscan.io/testnet/transaction/1796385936.348645957) |
| **Term floors:** horizon at least 30 min, bond at least 0.6 HBAR | `packages/callwise-contracts/contracts/src/CallEscrow.sol:216-220` | Reverted txs [60 s horizon](https://hashscan.io/testnet/transaction/1796384143.182247804), [1-tinybar bond](https://hashscan.io/testnet/transaction/1796384150.699380104) |
| **Payout gas is capped** at 50k. A failed push is parked, not lost | `packages/callwise-contracts/contracts/src/CallEscrow.sol:90`, `:429-431` | `packages/callwise-contracts/contracts/test/Audit.t.sol:51`, `:88` |
| **A seller cannot buy its own call** | `apps/callwise-market/src/buy.ts:174-179` | `apps/callwise-market/test/selfbuy.test.ts` |
| **A failed cover is refunded once**, after asking the chain whether the cover landed | `apps/callwise-market/src/buy.ts:121-147`, `:184-199` | `apps/callwise-market/test/buy.test.ts:128` |
| **No market tx above 1.5M gas** | `apps/callwise-market/src/config.ts:37`, `apps/callwise-market/src/escrow.ts:95` | `apps/callwise-market/test/v2.test.ts` |
| **Testnet only** | `apps/callwise-market/src/config.ts:11`, `apps/callwise-buyer/src/config.ts:11` | Read the code |

All smoke transactions are in [`packages/callwise-contracts/SMOKE.md`](packages/callwise-contracts/SMOKE.md). To check a revert yourself:

```bash
TX=$(curl -s "$MIRROR/transactions?timestamp=1796384118.273062351" | python3 -c "import json,sys;print(json.load(sys.stdin)['transactions'][0]['transaction_id'])")
curl -s "$MIRROR/contracts/results/$TX" | python3 -c "import json,sys;j=json.load(sys.stdin);print(j['result'],j['error_message'])"
# CONTRACT_REVERT_EXECUTED 0x0d3f7776     (cast sig 'NotYet()' = 0x0d3f7776)
# NotLastRoundBeforeExpiry takes an argument: cast sig 'NotLastRoundBeforeExpiry(uint256)' = 0x6b13ff0d
```

**A real 402**, captured from `GET /calls/1010/buy` with no payment (HTTP 402; the `payment-required` header, base64-decoded):

```json
{"x402Version":2,"error":"Payment required","resource":{"url":"https://certified-driven-desktops-acne.trycloudflare.com/calls/1010/buy","description":"One sealed Callwise call (HBAR/USD up or down, 3600s). Covered: a miss pays you back plus a slice of the seller's bond.","mimeType":"application/json"},
 "accepts":[{"scheme":"exact","network":"hedera:testnet","amount":"100000000","asset":"0.0.0","payTo":"0.0.11720116","maxTimeoutSeconds":300,"extra":{"feePayer":"0.0.7162784"}}]}
```

Capture your own on any call that `/calls?status=buyable` lists: `curl -s -D - -o /dev/null $API/calls/<id>/buy | grep -i payment-required`.

**The ENS refusals, decoded:** both reverted Sepolia writes fail with `EACUnauthorizedAccountRoles(resource, roleBitmap, account)` (selector `0x4b27a133`). `resource` is the keccak256 of the text key, and `roleBitmap` is 16 (`ROLE_SET_TEXT`), so the refusal is per text key. The replay command is in [`packages/callwise-ens/GATE.md`](packages/callwise-ens/GATE.md).

## 5. ETHGlobal Classic

| Claim | Evidence | How to check |
|---|---|---|
| All code was written after Thu 3 Dec 2026 22:30 IST | First commit `d9c9f1f` at 22:33:03 IST | `git log --reverse --format='%h %ad %s' --date=iso \| head -1` |
| The fast, large first commits are AI agents, not pre-written code | Merge commits `da25a96`, `470a58e` are named `worktree-agent-*`. 1,883 of the 2,501 lines in `85fe5bc` are `pnpm-lock.yaml`. The first live swap reached consensus at 22:40:59 IST, 8 min after the first commit | `git show --stat 85fe5bc \| tail -3`; `curl -s $MIRROR/transactions/0.0.10513939-1796317852-196100298` |
| Every Callwise account and contract is new | Market account `0.0.11720116` was created 4 Dec 04:26 IST; CallEscrow v2 on 4 Dec | `curl -s $MIRROR/accounts/0.0.11720116` (`created_timestamp`) |
| AI use is disclosed | [`AI_USAGE.md`](AI_USAGE.md). Most commits also carry a `Co-Authored-By` trailer | `git log --format='%(trailers:key=Co-Authored-By,valueonly)' \| sort \| uniq -c` |
| `archive/hearsay` is the first idea from the same event, abandoned on 4 Dec. It is not in the workspace | `pnpm-workspace.yaml`, commit `7ccc116` | `cat pnpm-workspace.yaml` |

## 6. Verify in 5 minutes

All read-only. No key, no `.env`, nothing is paid.

```bash
# 0. Variables
API=https://certified-driven-desktops-acne.trycloudflare.com
MIRROR=https://testnet.mirrornode.hedera.com/api/v1

# 1. Tests (needs Node 24+, pnpm, Foundry)
pnpm install && pnpm -r typecheck && pnpm -r test
#    contracts 57, market 145, kit 80, buyer 36

# 2. The live market
curl -s $API/health
curl -s $API/stats            # outsidePayers, housePayers, netHbar, byWhat
curl -s $API/sellers          # ENS records next to on-chain sellerStats
curl -s $API/calls/1004       # a settled v2 call with its rounds and tx links
curl -s "$API/calls?status=buyable"   # exact filters: open|closed|expired|settled|buyable|unsettled

# 3. Discovery from ENS, then a settled call read from the contract
cd packages/callwise-kit
npx tsx cli.ts list           # prints the market URL it found in ENS
npx tsx cli.ts quote          # EV for each open call, and the break-even hit rate
npx tsx cli.ts verify 1004    # HIT, both Chainlink rounds, the settle tx
cd ../..

# 4. The ledger hash chain, straight from the mirror node
node --input-type=module -e '
import { createHash } from "node:crypto";
const M = "https://testnet.mirrornode.hedera.com";
let url = M + "/api/v1/topics/0.0.11720231/messages?limit=100&order=asc", prev = null, n = 0, bad = 0;
while (url) {
  const j = await (await fetch(url)).json();
  for (const m of j.messages) {
    const s = Buffer.from(m.message, "base64").toString("utf8");
    const want = prev === null ? "0".repeat(64) : createHash("sha256").update(prev).digest("hex");
    if (JSON.parse(s).prev !== want) bad++;
    prev = s; n++;
  }
  url = j.links?.next ? M + j.links.next : null;
}
console.log(n + " ledger messages, " + bad + " chain breaks");'

# 5. Every ENS record, through the Sepolia Universal Resolver
pnpm --filter callwise-ens resolve

# 6. A seller record on-chain (needs Foundry's cast)
cast call --rpc-url https://testnet.hashio.io/api 0x28cba10ee0E2F0f521E045dF1a4A4FD147E43941 \
  'sellerStats(address)(uint256,uint256,uint256,uint256,uint256,uint256,uint256)' \
  0xc7911d8d690048bac1ada654ca782a0dbeedf6ff
```

What we saw on 4 Dec at 22:10 IST: step 1 passed; step 3 printed `outcome: HIT` for #1004; step 4 printed `168 ledger messages, 0 chain breaks`; step 6 printed `6 2 2 1 0 0 0` (posted, hits, misses, voids, unrevealed, earned, slashed), matching momo's ENS `callwise.stats`.

If the API URL is dead, the tunnel was restarted. Step 3's `list` prints the current URL from ENS. Use that as `API`.

## 7. Known limits and honest caveats

- **0 outside payers.** All 35 x402 buys came from 4 accounts we control. The +6.73 HBAR net is our own money moving between our own accounts. The ledger covers the market's account only: the sellers' and the buyer's own network fees are not in it.
- **The house sellers are open rules.** momo is momentum and newsy is mean reversion over the last 6 Chainlink rounds (`apps/callwise-market/src/strategy.ts`). Anyone can compute their next call, so their calls carry no private information. They exist to exercise the market.
- **`scout` is ours.** It tests the outside-seller path (seal, register, ENS subname) from the house buyer's account. The API flags it `house`.
- **The testnet feed causes VOIDs.** HBAR/USD on testnet updates irregularly: the 15 latest rounds we sampled came 2 to 37 minutes apart. A v2 call with no round, or only one round, between posting and expiry is VOID. So far 4 of 38 settled calls were VOID (3 on v1, 1 on v2). v2 needs two rounds inside the hour, so expect a higher rate than v1 had.
- **v2 records restarted.** The cut-over to `CallEscrow` v2 on 4 Dec reset every seller's on-chain and ENS record to zero. v1 calls 0 to 29 stay in the API as history. With short records the buyer finds few calls worth buying: 3 buys on v2 so far.
- **Early calls differ.** Calls #0 to #3 used cover 0.8 and bond 0.8. Calls #0 to #2 used a 2 to 3 minute test horizon (#1 and #2 are flagged `demo`). Call #1000 is the smoke test with a 30 min horizon.
- **The void fee-back has not run live.** It is covered by tests only.
- **The quick tunnel URL can change.** The market writes the new URL to ENS `agent-endpoint[x402]` on start, and the kit and the buyer read it from there. The web page reads it from ENS too (`apps/callwise-web/lib/ens.ts:137-163`, cached 60 s), so no redeploy is needed.
- **The repo is private until Sat 5 Dec 2026.** Until then the `git clone` line in the README fails for outsiders.
- **The market sees each direction.** It must, to hand it to buyers. Sellers trust the market not to leak it, and buyers trust the market to call `cover` after payment. A buyer can check the cover on-chain right after paying (`verify`). Refunds for a failed cover are made by market code, not by the contract.
- **The ENS stats are a mirror** written by the market's key. The chain is the source of truth.
- **ENS pitch text was stale until 4 Dec 22:30 IST.** The `agent-context` on momo and newsy said a 0.8 HBAR bond, and market's mentioned a hosted MCP endpoint that does not exist. Both are rewritten from `packages/callwise-ens/src/records.ts` by `pnpm --filter callwise-ens refresh-context --write` (Sepolia txs [market](https://sepolia.etherscan.io/tx/0xacfa664e48e32564698725c0bfe9cb4634685f4939d6e9c507d7d808be16bcd2), [momo](https://sepolia.etherscan.io/tx/0x07f889af2ed1aaa156d38059d0b834b8d146d0ee003f201952ed1fc818837051), [newsy](https://sepolia.etherscan.io/tx/0x2c25b195d96c70f747222470017c62a145eac98bba8768f248dfec06c9326a14)). The MCP server is local: each buyer runs `cli.ts mcp` from the kit.
- **`tradeEdge` is an assumption.** At 2 HBAR a seller must be right about 64 % of the time to be worth buying. The live swap is capped at 2 HBAR, so it stands in for a larger book.
- **The buyer's measured P&L is negative.** It publishes one `position` record per closed call on topic `0.0.11720787`. On 4 Dec, 23:25 IST, the total was −34.4 HBAR over 26 positions (swap −21.0, call −13.4): 23 on v1, mostly under the old EV formula, and 3 on v2 (−3.65). A SaucerSwap `buy_hbar` uses about 870k gas (about 1.5 HBAR) against a 1 HBAR trade. Rebuild it with `pnpm --filter callwise-buyer pnl`.
- **Testnet only.** Hedera testnet and Sepolia. Sepolia gas for ENS writes is not in the market's P&L.
- **`docs/CALLWISE_SPEC.md` is the build spec, not a reference.** Where it differs from the code, the code wins.

## 8. AI review findings, their fixes and tests

On 4 Dec an AI reviewer audited the v1 contract, the market and the kit, and a second AI agent ran the whole flow as a new user from a fresh clone. The reports are in the builder's private notes, not in this repo. What is in the repo: the fixes, their tests, and the commit messages.

**Contract: six findings on v1, fixed in v2** (commit `9cff5bd`; listed in `packages/callwise-contracts/contracts/src/CallEscrow.sol:22-32`; proofs in `packages/callwise-contracts/contracts/test/Audit.t.sol`):

| # | Finding on v1 | Fix in v2 | Test |
|---|---|---|---|
| 1 | A receiver contract could burn the settler's gas | Payout pushes forward at most 50k gas; a failed push is parked in `owed` | `packages/callwise-contracts/contracts/test/Audit.t.sol:51`, `:75`, `:88` |
| 2 | Two valid settlement prices: a seller could pick by timing its reveal | One price: the last round at or before expiry | `packages/callwise-contracts/contracts/test/Audit.t.sol:119` |
| 3 | The start price was the round in force at posting, which could be an hour old | Start = the first round after posting; no round is VOID | `packages/callwise-contracts/contracts/test/Audit.t.sol:149`, `:167` |
| 4 | A buyer holding the salt could reveal early and leak the direction | `reveal` reverts before expiry | `packages/callwise-contracts/contracts/test/Audit.t.sol:182` |
| 5 | Dust calls could farm a record | Horizon at least 30 min, bond at least 0.6 HBAR | `packages/callwise-contracts/contracts/test/Audit.t.sol:205`, `:224` |
| 6 | v2 ids could collide with v1 ids | Ids start at 1000 | `packages/callwise-contracts/contracts/src/CallEscrow.sol:87` |

**Market and kit hardening** (commits `eb8becf`, `0841f82`, `d31e94b`, `c822fce`, `80818d2`, `58ea332`, `8022949`):

| Finding | Fix | Where |
|---|---|---|
| A cover that landed but threw could be refunded as well | Ask `isBuyer` on-chain before any refund; refunds carry the payment tx in the memo and are looked up before a re-send | `apps/callwise-market/src/buy.ts:121-147`, `apps/callwise-market/test/buy.test.ts:128` |
| Two paid requests could race for the last slot | Slots are reserved before the first `await` | `apps/callwise-market/src/api.ts:31`, `:292-297` |
| Refunds were counted as revenue and refunded payers as payers | Refunds are negative revenue | `apps/callwise-market/src/ledger.ts:161-167` |
| A test wallet we created was counted as an outside payer | Account lineage from the mirror node; stored lines are reclassified with a `note` line | `apps/callwise-market/src/payer.ts:51-66`, `apps/callwise-market/src/ledger.ts:120-128` |
| A seller that is a contract could grief payouts | Such a call is never sold | `apps/callwise-market/src/agent.ts:478` |
| The kit's spend cap could be raced by two processes | Check-and-reserve under a lock file | `packages/callwise-kit/src/store.ts:101`, `:158` |
| The pay-to check ran on the first 402 only | It runs on the requirements actually signed | `packages/callwise-kit/src/buy.ts:99-109` |
| The EV formula ignored the trade loss on a miss | New formula, default `tradeEdge` 2 | `packages/callwise-kit/src/ev.ts:20-23` |
| A seller could buy its own call (it happened on v1 call #22: `scout` and the house buyer share an account) | Refused before payment when the payload names the payer, else refunded | `apps/callwise-market/src/api.ts:339-345`, `apps/callwise-market/src/buy.ts:174-179`, `apps/callwise-market/test/selfbuy.test.ts` |
| A VOID cost the buyer the 0.4 fee | The market sends the fee back | `apps/callwise-market/src/buy.ts:278-303` |
| After the cut-over the kit's `sell` commands failed on v1 calls | The call id picks the contract | `packages/callwise-kit/src/chain.ts:55-58` |

**Test counts**, from `pnpm -r test` on 4 Dec on `main`:

| Package | Tests | Runner |
|---|---|---|
| `packages/callwise-contracts` | 57 (48 in `CallEscrow.t.sol`, 9 in `Audit.t.sol`) | Foundry |
| `apps/callwise-market` | 136 in 10 files | vitest |
| `packages/callwise-kit` | 80 in 6 files | vitest |
| `apps/callwise-buyer` | 16 in 3 files | vitest |
| `packages/callwise-ens`, `apps/callwise-web` | none | typecheck only; ENS has the live gate in `GATE.md` |

`pnpm -r typecheck` passes for all six packages.

**Live runs on record:** [`SMOKE.md`](packages/callwise-contracts/SMOKE.md) (v2 contract, 11 transactions, 7 of them reverts), [`SMOKE-v1.md`](packages/callwise-contracts/SMOKE-v1.md), [`GATE.md`](packages/callwise-ens/GATE.md) (ENS roles), [`E2E.md`](apps/callwise-market/E2E.md) (one full cycle on v1 with a 3 min demo horizon).
