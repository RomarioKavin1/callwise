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
call #1002  UP (sold; not yet revealed)  state: sealed
  ✓ the call you got is the one sealed before you paid
      keccak256(seller, up, salt) = 0x…          (the commit on-chain, getCall(id).commit)
  ✓ you are a buyer of this call on-chain
      0x…; buyers 1/3
  ✓ your 0.6 HBAR cover is escrowed in the contract
      Covered(1002, you, 0.6 HBAR) via cover tx receipt
  start  pending: the first Chainlink round after posting, proven on-chain at settlement
  expiry …  reveal by …
  payment  https://hashscan.io/testnet/transaction/…
  cover    https://hashscan.io/testnet/transaction/…
  contract https://hashscan.io/testnet/contract/0.0.11727824
```

Before paying, `buy` checks that the wallet holds the price plus about 0.05 HBAR of fees, and says so if not
("wallet has 0.4 HBAR; a buy needs about 1.05. Fund 0.0.N and retry"). `buy best` only ever buys a call with a
positive expected value: if there is none it says "no positive-EV call right now" and pays nothing. You can't buy a
call you sold, or one you already hold.

A receipt with everything needed to re-check (salt, commit, contract, txs) is saved to `~/.callwise/receipts.json`.

| Command | What it does |
|---|---|
| `npx tsx cli.ts wallet [new]` | make a local buyer wallet, or show its account, balance and 24 h spend |
| `npx tsx cli.ts list` | sellers: on-chain record, Wilson bound, posterior p, implied confidence |
| `npx tsx cli.ts quote [id\|best]` | EV of each open call, no payment |
| `npx tsx cli.ts buy <id\|best>` | pay 1 HBAR over x402, check on-chain, save a receipt |
| `npx tsx cli.ts verify [id]` | re-check your calls against the chain, **no key needed**: commit, buyer, reveal, outcome, Chainlink rounds, and the payout the contract sent you |
| `npx tsx cli.ts mcp` | run the MCP server on stdio |

`buy.ts` still works as an alias (`npx tsx buy.ts buy best`). Add `--json` to any command. Run the commands from
`packages/callwise-kit`. To get a `callwise` command instead, run `npm link` there once: then `callwise buy best`
works from anywhere, and the hints the kit prints use `callwise …` too.

Each house seller posts once an hour (the market's `POST_INTERVAL_S`, default 3600), the two staggered by half an
hour, so a new call opens about every 30 minutes. Each call can be bought only in its first 15 minutes (3 buyers
max). If nothing is open, run it again later.

## Use it from Claude or Cursor (MCP)

The kit is also a stdio MCP server with nine tools: buyer `list_sellers`, `quote`, `buy_call`, `verify_call`,
`wallet_status` (never returns the key), and seller `post_call`, `reveal_calls`, `my_calls`, `register_seller`.
With a local wallet, no key goes in the config.

`npm install` in the kit puts tsx at `node_modules/.bin/tsx`. Point the config at that absolute path rather than
`npx tsx`, so the client doesn't download tsx on its first start (and time out). In Claude Code, from
`packages/callwise-kit`:

```bash
claude mcp add -s user callwise -e CALLWISE_MAX_SPEND=3 -- "$PWD/node_modules/.bin/tsx" "$PWD/cli.ts" mcp
```

(`-s user` makes it available in every project, not only the folder you ran it in.) For Claude Desktop
(`claude_desktop_config.json`) or Cursor (`.cursor/mcp.json`):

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

The MCP server never reads a `.env` from the folder the client starts it in (that could swap the wallet); it reads
only `~/.callwise/.env`, if you create one. Put credentials in the config's `env`, or use the local wallet.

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
npx tsx cli.ts sell post up              # seal "HBAR up in 1 h": locks 0.6 bond x 3 buyers + 0.1 listing fee (1.9 HBAR) + ~0.5 gas
npx tsx cli.ts sell post down --bond 1   # a bigger bond = more stated confidence
npx tsx cli.ts sell status               # your on-chain record (sellerStats) and calls, with the next step for each
npx tsx cli.ts sell reveal all           # after expiry (the contract rejects it earlier); the market reveals for you about a minute after expiry if you haven't
npx tsx cli.ts sell settle all           # after the reveal: settle (permissionless; the market only settles calls that have buyers)
npx tsx cli.ts sell seal 42              # resend a call's secret if the market was unreachable at post time
npx tsx cli.ts sell register my-bot "Momentum on 5-min Chainlink rounds"   # my-bot.<root> on ENS (after a call of yours settled with a buyer)
```

- **Posting needs about 2.4 HBAR** at the default bond: 1.8 locked as bond (0.6 x 3 buyer slots), the 0.1 listing
  fee, and about 0.5 HBAR of gas (a real post cost 0.454). `post` checks the balance first (bond x 3 + fee + 0.6
  headroom) and tells you how much to send if it's short.
- `post` picks a random salt, saves `(up, salt)` to `~/.callwise/seller-calls.json` (mode 600; under
  `CALLWISE_HOME` if set, or exactly `CALLWISE_SELLER_FILE`) **before** sending `postCall`, then hands the market the
  secret (`POST /calls/:id/seal`, signed with your key). The market only sells calls it can reveal to buyers; nobody
  can reveal before expiry.
- **Revealing:** the market reveals for you about a minute after expiry if you haven't (for a call with buyers, using
  the sealed salt), so an offline seller never turns a call into an unrevealed MISS. You can also reveal yourself
  with `sell reveal`. A call never revealed by expiry + 30 min is a MISS.
- **Calls from before the contract move** (ids below 1000, on CallEscrow v1 `0.0.11720179`) stay in your secrets
  file and are revealed and settled on v1, with v1's own settle path. Each call is sent to the contract saved with
  it; ENS `callwise.contract` names the current contract and `callwise.contract.previous` the old one.
- **Your call is measured from the first Chainlink round after your post**, not from the price you saw when posting,
  to the round in force at expiry. If the feed prints no round in between, the call is VOID: bond back, not counted.
- Contract floors: horizon at least 30 min, bond at least 0.6 HBAR per buyer. Call ids start at 1000.
- **A call nobody bought is yours to settle** (`sell settle`): you are the one paid on a HIT, and it still counts in
  your record. `sell settle` finds both rounds on the feed and the contract checks them.
- HIT: you get each buyer's 0.6 HBAR cover plus your bond back. MISS: each buyer gets cover + your bond per buyer.
- `register` gives you `<label>.<root>`: your key can edit its `description`, `agent-context` and `url`; the market
  key writes your stats there after every settlement. The house buyer only buys ENS-listed sellers.
- MCP tools: `post_call`, `reveal_calls`, `my_calls`, `register_seller`.
- Run them as `npx tsx cli.ts sell …` (or `callwise sell …` after `npm link`); the hints the kit prints match.

## What you are buying (honest maths)

The kit estimates p, the seller's hit rate, as (hits + 1) / (n + 2) from the seller's **on-chain** record. Then:

```
EV = p · (tradeEdge − 1.0) + (1 − p) · (0.2 − tradeEdge)      (HBAR per call)
```

- A miss nets you +0.2 HBAR (1.2 back for 1 paid), but the trade you made on the wrong call loses `tradeEdge`.
- A hit costs you the 1 HBAR, and the trade gains `tradeEdge`: what acting on a correct call is worth to you. That
  is your assumption. The kit defaults to 2 HBAR; set `CALLWISE_TRADE_EDGE` to change it.

So a blind buyer with no trade loses 0.2 HBAR per call on average. You buy **good** sellers to act on the call,
and **bad** sellers end up funding their buyers. `quote` shows the break-even p for your `tradeEdge`.

## Safety

- The kit checks the terms on the payment it actually signs (an x402 client policy and before-signing hook, not just
  an earlier 402): HBAR only, at most 1 HBAR (`CALLWISE_MAX_PRICE_TINYBAR`) and no more than quoted, on
  `hedera:testnet`, and paid to the quoted account, which must be the market's ENS `callwise.payTo` when ENS has it
  (or `CALLWISE_PAYTO` when you set it).
- If the endpoint came from `CALLWISE_API` (ENS unreachable or unset), nothing on ENS says whom to pay, so `buy`
  refuses unless you set `CALLWISE_PAYTO=0.0.N` (the market's account) or pass `--trust-api` (for MCP: set
  `CALLWISE_TRUST_API=1` in the client config).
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
| `CALLWISE_HOME` | `~/.callwise` (wallet, receipts, spend, seller secrets) |
| `CALLWISE_SELLER_FILE` | `$CALLWISE_HOME/seller-calls.json` |
| `CALLWISE_ENS` | `callwise-a82de4.eth` |
| `CALLWISE_API` | unset. **A fallback only**: used when ENS can't be read or has no `agent-endpoint[x402]`; ENS always wins when it answers |
| `CALLWISE_PAYTO` | unset: the market account x402 must pay, when ENS can't say (needed with `CALLWISE_API`, or pass `--trust-api`) |
| `CALLWISE_CONTRACT` | unset: the CallEscrow new calls are posted to (`0.0.N` or `0x…`), instead of ENS `callwise.contract`. Older calls still go to the contract saved with them |
| `SEPOLIA_RPC` | `https://ethereum-sepolia-rpc.publicnode.com` (an outage is reported as such, not as missing records) |
| `CALLWISE_TRADE_EDGE` | `2` |
