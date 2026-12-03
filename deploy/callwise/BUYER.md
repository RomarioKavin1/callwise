# Callwise buyer side: run commands

**House buyer** (`apps/callwise-buyer`, account `CW_BUYER_*` from the repo `.env`):

```bash
pnpm --filter callwise-buyer dry      # one cycle, decide only (no payment, swap or HCS)
pnpm --filter callwise-buyer once     # one live cycle: buy the best positive-EV call, swap, log
pnpm --filter callwise-buyer start    # every CALLWISE_BUYER_EVERY_MIN (default 15) minutes
pnpm --filter callwise-buyer test
```

Docker (opt-in overlay; the buyer key goes in `~/callwise/buyer.env`, never in the market's `.env`):

```bash
docker compose -f docker-compose.yml -f docker-compose.buyer.yml up -d --build buyer
```

**Buyer kit** (`packages/callwise-kit`) is a CLI and a stdio MCP server, not a daemon, so it has no service here.
See `packages/callwise-kit/README.md`: `npx tsx buy.ts buy best`.
