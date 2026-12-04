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

The kit is also a stdio MCP server with the tools `list_sellers`, `quote`, `buy_call`, `verify_call` and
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

`buy_call` refuses once the agent has spent `CALLWISE_MAX_SPEND` HBAR (default 5) in the last 24 h, so an agent
can't drain the wallet.

## Can I be cheated? What the kit proves

- **The direction you got is the sealed one.** Before you paid, the seller put `keccak256(seller, up, salt)` on-chain.
  The market hands you `up` and the `salt`; the kit recomputes the hash and compares it with the contract.
- **You are covered.** Your EVM address is recorded as a buyer in the contract, and your cover sits in escrow there.
  The market can't redirect a payout: the contract pays the recorded buyers directly.
- **Settlement is Chainlink's.** `verify` shows the start and end Chainlink HBAR/USD rounds and prices the contract
  used, and the `Paid(you, amount)` event on a MISS (cover + bond) or VOID (cover).
- **An unrevealed call is a MISS.** If the seller never reveals, the contract pays the buyers.
- What it can't prove: that the call will be *right*. That's what the seller's on-chain record (`list`) is for.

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

- Before signing, the kit checks the 402 terms: HBAR only, at most 1 HBAR (`CALLWISE_MAX_PRICE_TINYBAR`), on
  `hedera:testnet`, and paid to the account in the market's ENS `callwise.payTo`.
- Keys stay on your machine (env or `~/.callwise/wallet.json`, mode 600). The kit never prints or sends them; x402
  only sends a signed transfer.
- Spend cap: `CALLWISE_MAX_SPEND` HBAR per rolling 24 h (default 5), tracked in `~/.callwise/spend.json`.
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
