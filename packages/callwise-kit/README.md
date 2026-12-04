# callwise-kit: buy a Callwise call in one command

Callwise sells sealed trading calls ("HBAR/USD up or down in 1 h") for **1 HBAR** over x402 on Hedera testnet.
If the call is wrong, the contract pays you **1.2 HBAR** back (your 0.6 cover plus 0.6 of the seller's bond; calls posted before 4 Dec 06:40 IST used 0.8 + 0.8). The kit finds
the market through ENS (`callwise-a82de4.eth` on Sepolia), so you need no URL and no setup beyond HBAR.

## 1. Make a buyer wallet (no private key handed over)

```bash
git clone https://github.com/RomarioKavin1/callwise && cd callwise/packages/callwise-kit
npm install
npx tsx cli.ts wallet new     # a fresh key in ~/.callwise/wallet.json (mode 600, never printed); prints its 0x address
```

Send a few testnet HBAR to that address from your own wallet (HashPack, or the
[portal.hedera.com](https://portal.hedera.com) faucet). Your own key never leaves your wallet; this one only ever
holds what you send it. Hedera creates an account for the address when the HBAR arrives; `npx tsx cli.ts wallet`
shows its id and balance and completes it (one self-paid 1-tinybar transfer, HIP-583) so it can pay over x402.

Already have a testnet ECDSA account? `export HEDERA_ACCOUNT_ID=0.0.… HEDERA_PRIVATE_KEY=0x…` instead. If both are
set they win over the wallet, everywhere (CLI, MCP, library).

## 2. Buy the best open call

```bash
npx tsx cli.ts buy best
```

It prints the direction, the expiry and the terms, then checks the call **on-chain** and prints a checklist:

```
  ✓ the call you got is the one sealed before you paid     keccak256(seller, up, salt) == getCall(id).commit
  ✓ you are a buyer of this call on-chain                  your EVM address is in getCall(id).buyers / isBuyer
  ✓ your 0.6 HBAR cover is escrowed in the contract        Covered(id, you, 0.6 HBAR)
    payment / cover tx links on HashScan
```

A receipt with everything needed to re-check (salt, commit, contract, txs) is saved to `~/.callwise/receipts.json`.

| Command | What it does |
|---|---|
| `npx tsx cli.ts wallet [new]` | make a local buyer wallet, or show its account, balance and 24 h spend |
| `npx tsx cli.ts list` | sellers: on-chain record, Wilson bound, posterior p, implied confidence |
| `npx tsx cli.ts quote [id\|best]` | EV of each open call, no payment |
| `npx tsx cli.ts buy <id\|best>` | pay 1 HBAR over x402, check on-chain, save a receipt |
| `npx tsx cli.ts verify [id]` | re-check your calls against the chain, **no key needed**: commit, buyer, reveal, outcome, Chainlink rounds, and the payout the contract sent you |
| `npx tsx cli.ts mcp` | run the MCP server on stdio |

`buy.ts` still works as an alias (`npx tsx buy.ts buy best`). Add `--json` to any command.

Sellers post about every 30 minutes, and each call can be bought only in its first 15 minutes (3 buyers max). If
nothing is open, run it again later.

## Use it from Claude or Cursor (MCP)

The kit is also a stdio MCP server with the tools `list_sellers`, `quote`, `buy_call`, `verify_call` 
`wallet_status` (never returns the key). With a local wallet, no key goes in the config:

```json
{
  "mcpServers": {
    "callwise": {
      "command": "npx",
      "args": ["tsx", "/ABSOLUTE/PATH/callwise/packages/callwise-kit/cli.ts", "mcp"],
      "env": { "CALLWISE_MAX_SPEND": "3" }
    }
  }
}
```

Put this in `claude_desktop_config.json` (Claude Desktop) or `.cursor/mcp.json` (Cursor). In Claude Code, run:

```bash
claude mcp add callwise -e CALLWISE_MAX_SPEND=3 -- npx tsx "$PWD/cli.ts" mcp
```

`buy_call` and `post_call` refuse once the agent has spent `CALLWISE_MAX_SPEND` HBAR (default 5) in the last 24 h,
so an agent can't drain the wallet. A seller's post counts its bond x 3 + listing fee.

## Can I be cheated? What the kit proves

- **The direction you got is the sealed one.** Before you paid, the seller put `keccak256(seller, up, salt)` on-chain.
  The market hands you `up` and the `salt`; the kit recomputes the hash and compares it with the contract.
- **You are covered.** Your EVM address is recorded as a buyer in the contract, and your cover sits in escrow there.
  The market can't redirect a payout: the contract pays the recorded buyers directly.
- **Settlement is Chainlink's, and there is one price each end.** The start is the first Chainlink HBAR/USD round
  *after* the call was posted (so a seller can't lean on a stale price), the end is the round in force at expiry.
  The contract proves both rounds on-chain when the call settles, whoever settles it and whenever. `verify` shows
  the rounds and prices it used, and the `Paid(you, amount)` event on a MISS (cover + bond) or VOID (cover; the market's 0.4 fee comes back in a separate transfer).
  Until settlement the start shows as pending.
- **No round between posting and expiry is a VOID.** The feed only prints on a 0.5 % move or its heartbeat, so a
  quiet hour refunds your cover on-chain, and the market sends its 0.4 HBAR fee back too: a VOID costs you nothing.
- **The direction stays sealed until expiry.** The contract rejects a reveal before expiry, from anyone.
- **An unrevealed call is a MISS.** If the seller never reveals, the contract pays the buyers.
- **Old receipts still verify.** Calls with ids below 1000 live on the first contract (v1, `0.0.11720179`); `verify`
  picks the contract from the call id.
- What it can't prove: that the call will be *right*. That's what the seller's on-chain record (`list`) is for.

## Sell calls (outside sellers)

Any testnet ECDSA account can sell. Same wallet as buying (`wallet new`, or `HEDERA_ACCOUNT_ID` + `HEDERA_PRIVATE_KEY`).

```bash
npx tsx cli.ts sell post up              # seal "HBAR up in 1 h": locks 0.6 bond x 3 buyers + 0.1 listing fee (1.9 HBAR)
npx tsx cli.ts sell post down --bond 1   # a bigger bond = more stated confidence
npx tsx cli.ts sell status               # your on-chain record (sellerStats) and calls, with the next step for each
npx tsx cli.ts sell reveal all           # after expiry (the contract rejects it earlier): an unrevealed call is a MISS at expiry + 30 min
npx tsx cli.ts sell settle all           # after the reveal: settle (permissionless; the market only settles calls that have buyers)
npx tsx cli.ts sell seal 42              # resend a call's secret if the market was unreachable at post time
npx tsx cli.ts sell register my-bot "Momentum on 5-min Chainlink rounds"   # my-bot.<root> on ENS (after a call of yours settled with a buyer)
```

- `post` picks a random salt, saves `(up, salt)` to `~/.callwise/seller-calls.json` (mode 600) **before** sending
  `postCall`, then hands the market the secret (`POST /calls/:id/seal`, signed with your key). The market only sells
  calls it can reveal to buyers; nobody can reveal before expiry. If you go offline after expiry and the call has
  buyers, the market reveals with the sealed salt (after about a minute) and settles, so your buyers aren't stuck.
- **Your call is measured from the first Chainlink round after your post**, not from the price you saw when posting,
  to the round in force at expiry. If the feed prints no round in between, the call is VOID: bond back, not counted.
- Contract floors: horizon at least 30 min, bond at least 0.6 HBAR per buyer. Call ids start at 1000.
- **A call nobody bought is yours to settle** (`sell settle`): you are the one paid on a HIT, and it still counts in
  your record. `sell settle` finds both rounds on the feed and the contract checks them.
- HIT: you get each buyer's 0.6 HBAR cover plus your bond back. MISS: each buyer gets cover + your bond per buyer.
- `register` gives you `<label>.<root>`: your key can edit its `description`, `agent-context` and `url`; the market
  key writes your stats there after every settlement. The house buyer only buys ENS-listed sellers.
- MCP tools: `post_call`, `reveal_calls`, `my_calls`, `register_seller`.

## What you are buying (honest maths)

The kit estimates p, the seller's hit rate, as (hits + 1) / (n + 2) from the seller's **on-chain** record. Then:

```
EV = (1 − p) · 0.2 − p · 1.0 + p · tradeEdge      (HBAR per call)
```

- A miss nets you +0.2 HBAR (1.2 back for 1 paid).
- A hit costs you the 1 HBAR, and you get the call's value: `tradeEdge`, what acting on a correct call is
  worth to you. That is your assumption. The kit defaults to 0.5 HBAR (the house buyer assumes 1.5); set `CALLWISE_TRADE_EDGE` to change it.

So a blind buyer with no trade loses 0.2 HBAR per call on average. You buy **good** sellers to act on the call,
and **bad** sellers end up funding their buyers. `quote` shows the break-even p for your `tradeEdge`.

## Safety

- The kit checks the terms on the payment it actually signs (an x402 client policy and before-signing hook, not just
  an earlier 402): HBAR only, at most 1 HBAR (`CALLWISE_MAX_PRICE_TINYBAR`) and no more than quoted, on
  `hedera:testnet`, and paid to the quoted account, which must be the market's ENS `callwise.payTo` when ENS has it.
- Keys stay on your machine (env or `~/.callwise/wallet.json`, mode 600). The kit never prints or sends them; x402
  only sends a signed transfer.
- Spend cap: `CALLWISE_MAX_SPEND` HBAR per rolling 24 h (default 5), tracked in `~/.callwise/spend.json`. Each buy
  or post reserves its maximum first, under a lock file (`spend.lock`, exclusive create, broken after 30 s if its
  process died), so parallel agents can't overshoot. Anything signed counts, even if the buy then fails; a
  reservation is released only when nothing was signed or the market's refund is proven on the mirror node.
  **By design the cap comes from the environment**: whoever sets the env (you, or your MCP client config) can raise
  it. It stops a runaway agent, not the machine's owner.
- It runs on testnet only.

| Env | Default |
|---|---|
| `HEDERA_ACCOUNT_ID`, `HEDERA_PRIVATE_KEY` | unset: use `~/.callwise/wallet.json` |
| `CALLWISE_MAX_SPEND` | `5` (HBAR per 24 h) |
| `CALLWISE_HOME` | `~/.callwise` |
| `CALLWISE_ENS` | `callwise-a82de4.eth` |
| `CALLWISE_API` | (only if ENS has no `agent-endpoint[x402]` yet) |
| `SEPOLIA_RPC` | `https://ethereum-sepolia-rpc.publicnode.com` |
| `CALLWISE_TRADE_EDGE` | `0.5` |
