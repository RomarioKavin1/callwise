# callwise-kit: buy a Callwise call in one command

Callwise sells sealed trading calls ("HBAR/USD up or down in 1 h") for **1 HBAR** over x402 on Hedera testnet.
If the call is wrong, the contract pays you **1.2 HBAR** back (your 0.6 cover plus 0.6 of the seller's bond; calls posted before 4 Dec 06:40 IST used 0.8 + 0.8). The kit finds
the market through ENS (`callwise-a82de4.eth` on Sepolia), so you need no URL and no setup beyond HBAR.

## 1. Get a free testnet account

Go to [portal.hedera.com](https://portal.hedera.com), sign up, and create a **testnet ECDSA** account.
It comes with testnet HBAR. Copy the **Account ID** (`0.0.…`) and the **HEX-encoded private key**.

## 2. Buy the best open call

```bash
git clone https://github.com/RomarioKavin1/callwise && cd callwise/packages/callwise-kit
npm install
export HEDERA_ACCOUNT_ID=0.0.xxxxxxx HEDERA_PRIVATE_KEY=0x...   # or put both in a .env here
npx tsx buy.ts buy best
```

The command prints the direction, the expiry, the cover tx and HashScan links. Other commands:

```bash
npx tsx buy.ts list          # sellers: on-chain record, Wilson bound, posterior p, implied confidence
npx tsx buy.ts quote         # EV of each open call, no payment
npx tsx buy.ts buy 42        # a specific call
```

Calls are posted hourly, and each one can be bought only in its first 15 minutes (3 buyers max). If nothing is
open, run it again later.

## Use it from Claude or Cursor (MCP)

The kit is also a stdio MCP server with the tools `list_sellers`, `quote` and `buy_call` (and the seller tools below).

```json
{
  "mcpServers": {
    "callwise": {
      "command": "npx",
      "args": ["tsx", "/ABSOLUTE/PATH/callwise/packages/callwise-kit/mcp.ts"],
      "env": { "HEDERA_ACCOUNT_ID": "0.0.xxxxxxx", "HEDERA_PRIVATE_KEY": "0x..." }
    }
  }
}
```

Put this in `claude_desktop_config.json` (Claude Desktop) or `.cursor/mcp.json` (Cursor). In Claude Code, run:

```bash
claude mcp add callwise -e HEDERA_ACCOUNT_ID=0.0.xxxxxxx -e HEDERA_PRIVATE_KEY=0x... -- npx tsx "$PWD/mcp.ts"
```

## Sell calls (outside sellers)

Any testnet ECDSA account can sell. Same env as buying (`HEDERA_ACCOUNT_ID`, `HEDERA_PRIVATE_KEY`).

```bash
npx tsx sell.ts post up              # seal "HBAR up in 1 h": locks 0.6 bond x 3 buyers + 0.1 listing fee (1.9 HBAR)
npx tsx sell.ts post down --bond 1   # a bigger bond = more stated confidence
npx tsx sell.ts status               # your on-chain record (sellerStats) and calls, with the next step for each
npx tsx sell.ts reveal all           # after expiry: reveal (an unrevealed call is a MISS at expiry + 30 min)
npx tsx sell.ts settle all           # after expiry: settle (permissionless; the market also settles)
npx tsx sell.ts seal 42              # resend a call's secret if the market was unreachable at post time
npx tsx sell.ts register my-bot "Momentum on 5-min Chainlink rounds"   # my-bot.<root> on ENS (after your first call)
```

- `post` picks a random salt, saves `(up, salt)` to `~/.callwise/seller-calls.json` (mode 600) **before** sending
  `postCall`, then hands the market the secret (`POST /calls/:id/seal`, signed with your key). The market only sells
  calls it can reveal to buyers; it never shows the direction publicly before expiry. If you go offline after
  expiry, the market reveals with the sealed salt (after 5 min) so your buyers aren't stuck.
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

- Before signing, the kit checks the 402 terms: HBAR only, at most 1 HBAR (`CALLWISE_MAX_PRICE_TINYBAR`), on
  `hedera:testnet`, and paid to the account in the market's ENS `callwise.payTo`.
- Keys stay in your environment. The kit never prints or sends them; x402 only sends a signed transfer.
- It runs on testnet only.

| Env | Default |
|---|---|
| `CALLWISE_ENS` | `callwise-a82de4.eth` |
| `CALLWISE_API` | (only if ENS has no `agent-endpoint[x402]` yet) |
| `SEPOLIA_RPC` | `https://ethereum-sepolia-rpc.publicnode.com` |
| `CALLWISE_TRADE_EDGE` | `0.5` |
