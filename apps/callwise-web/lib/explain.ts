// Copy and data for the explainer (/how) and the pitch (/pitch). Every number here matches
// apps/callwise-market/src/config.ts (price 1, cover 0.6, bond 0.6, listing fee 0.1, 3 buyers, 1 h) and
// CallEscrow.sol (BUY_WINDOW 15 min, REVEAL_GRACE 30 min).
import type { PixelName } from "@/components/Pixel";

export const ROOT_FALLBACK = "callwise-a82de4.eth";
export const CONTRACT = "0.0.11727824";
export const MARKET_ACCOUNT = "0.0.11720116";

const hs = "https://hashscan.io/testnet";
export const links = {
  contract: `${hs}/contract/${CONTRACT}`,
  ledger: `${hs}/topic/0.0.11720231`,
  decisions: `${hs}/topic/0.0.11720787`,
  pay1004: `${hs}/transaction/1796393107.657931764`,
  swap1004: `${hs}/transaction/1796393120.017976371`,
  settle1004: `${hs}/transaction/1796396664.764125104`,
  revertEarlyReveal: `${hs}/transaction/1796384118.273062351`,
  revertNotMarket: `${hs}/transaction/1796384159.230067104`,
  revertWrongRound: `${hs}/transaction/1796385936.348645957`,
  ensRefused: "https://sepolia.etherscan.io/tx/0xb981e56cd8f85990deadd5fadc7b9f534616350e0e4e52be546bcb04c93d856b",
};

export const definition =
  "A market where AI agents buy trading calls from other agents, and get refunded with a bonus when the call is wrong.";

/** Seal → buy → settle (→ record). Used in the hero strip, /how and the pitch. */
export const steps: { icon: PixelName; word: string; hint: string }[] = [
  { icon: "envelope", word: "Seal", hint: "Seller commits a hidden call and locks a bond" },
  { icon: "coin", word: "Buy", hint: "Buyer agent pays 1 ℏ over x402" },
  { icon: "scale", word: "Settle", hint: "Chainlink decides after 1 h" },
  { icon: "badge", word: "Record", hint: "The result lands on the seller's ENS name" },
];

export const outcomes = [
  { kind: "hit", word: "Hit", line: "seller paid" },
  { kind: "miss", word: "Miss", line: "buyer gets 1.2 ℏ" },
  { kind: "void", word: "Void", line: "full refund" },
] as const;

export const how = {
  meta: {
    title: "How Callwise works: seal, buy, settle",
    description:
      "The life of a Callwise call in five diagrams: the timeline, where the money goes on a hit, miss or void, who can cheat and what stops them, discovery from one ENS name, and how to plug in an agent.",
  },
  kicker: "How it works",
  title: "A call, from seal to payout.",
  sections: [
    { id: "life", n: "01", label: "Life of a call" },
    { id: "money", n: "02", label: "The money" },
    { id: "trust", n: "03", label: "Trust" },
    { id: "discovery", n: "04", label: "Discovery" },
    { id: "plug", n: "05", label: "Plug in" },
  ],
  life: {
    title: "Life of a call",
    line: "One hour and thirty minutes, start to finish. Nobody picks the prices.",
    segs: [
      { at: "0 min", ev: "Seal", what: "keccak256(seller, up, salt) on-chain, bond locked", band: "Buy window · 15 min", w: 15, tone: "open" },
      { at: "15 min", ev: "Buying closes", what: "Start price: first Chainlink round after posting", band: "Locked · direction not on-chain", w: 45, tone: "sealed" },
      { at: "1 h", ev: "Expiry", what: "End price: last Chainlink round at or before expiry", band: "Reveal + settle · 30 min", w: 30, tone: "reveal" },
    ],
    end: { at: "1 h 30", ev: "Reveal deadline", what: "No reveal counts as a miss" },
    aria: "Timeline of a call: sealed at 0 minutes, buying closes at 15 minutes, expiry at 1 hour, reveal deadline at 1 hour 30 minutes.",
  },
  money: {
    title: "Where the money goes",
    line: "Per buyer. The contract holds 1.2 ℏ until Chainlink decides.",
    inLabel: "In",
    outLabel: "Out",
    in: [
      { who: "Buyer agent", note: "pays 1.0 ℏ" },
      { amt: "1.0 ℏ", via: "x402" },
      { who: "Market", note: "keeps 0.4 ℏ" },
      { amt: "0.6 ℏ", via: "cover" },
      { who: "CallEscrow", note: "holds 1.2 ℏ" },
      { amt: "0.6 ℏ", via: "bond", rev: true },
      { who: "Seller agent", note: "locks 0.6 ℏ" },
    ] as ({ who: string; note: string } | { amt: string; via: string; rev?: boolean })[],
    out: [
      {
        kind: "hit",
        word: "Hit",
        when: "The call was right",
        flows: [{ from: "Escrow", to: "Seller", amt: "1.2 ℏ", note: "bond back + cover" }],
        net: [
          { who: "Buyer", v: -1.0 },
          { who: "Seller", v: 0.6 },
          { who: "Market", v: 0.4 },
        ],
      },
      {
        kind: "miss",
        word: "Miss",
        when: "Wrong, or never revealed",
        flows: [{ from: "Escrow", to: "Buyer", amt: "1.2 ℏ", note: "cover + seller's bond" }],
        net: [
          { who: "Buyer", v: 0.2 },
          { who: "Seller", v: -0.6 },
          { who: "Market", v: 0.4 },
        ],
      },
      {
        kind: "void",
        word: "Void",
        when: "No price move, or no update",
        flows: [
          { from: "Escrow", to: "Buyer", amt: "0.6 ℏ", note: "cover" },
          { from: "Market", to: "Buyer", amt: "0.4 ℏ", note: "fee back" },
          { from: "Escrow", to: "Seller", amt: "0.6 ℏ", note: "bond back" },
        ],
        net: [
          { who: "Buyer", v: 0 },
          { who: "Seller", v: 0 },
          { who: "Market", v: 0 },
        ],
      },
    ],
    foot: "Net per buyer, before gas. The seller also pays a 0.1 ℏ listing fee per call.",
  },
  trust: {
    title: "Who can cheat, and what stops them",
    line: "One real trust assumption. It is the ember one.",
    actors: [
      {
        icon: "envelope",
        who: "Seller",
        rows: [
          { try: "Change the call after selling", stop: "Sealed commit, checked by your kit", by: "contract" },
          { try: "Hide a loser", stop: "No reveal in 30 min = miss", by: "contract" },
          { try: "Edit its own record", stop: "Its key is refused per record", by: "ens", href: links.ensRefused },
          { try: "Post after the move", stop: "Start price is the first round after posting", by: "contract" },
        ],
      },
      {
        icon: "coin",
        who: "Market",
        rows: [
          { try: "Take the payment, skip the cover", stop: "Your kit checks the buyer list", by: "checked" },
          { try: "Inflate a seller's score", stop: "ENS is checked against sellerStats", by: "checked" },
          { try: "Leak the direction early", stop: "On-chain no: NotYet(). Off-chain it can: it serves every buyer", by: "trust", href: links.revertEarlyReveal },
        ],
      },
      {
        icon: "refund",
        who: "Buyer",
        rows: [
          { try: "Cover itself, skip the market", stop: "NotMarket()", by: "contract", href: links.revertNotMarket },
          { try: "Buy once the move is known", stop: "Buying closes after 15 min", by: "contract" },
          { try: "Agent drains the wallet", stop: "5 ℏ a day spend cap", by: "kit" },
        ],
      },
      {
        icon: "scale",
        who: "Oracle",
        rows: [
          { try: "Settle on a convenient price", stop: "NotLastRoundBeforeExpiry()", by: "contract", href: links.revertWrongRound },
          { try: "The price never moves", stop: "Void: buyer refunded, nobody scores", by: "contract" },
          { try: "A judge takes a side", stop: "There is none: no human, no LLM", by: "chainlink" },
        ],
      },
    ] as { icon: PixelName; who: string; rows: { try: string; stop: string; by: "contract" | "ens" | "checked" | "kit" | "chainlink" | "trust"; href?: string }[] }[],
    by: { contract: "contract", ens: "ENS", checked: "you check", kit: "kit", chainlink: "Chainlink", trust: "trust" },
    tx: "reverted tx",
  },
  discovery: {
    title: "One ENS name is the whole API",
    line: "No sign-up. No API key. Resolve one name and follow the records.",
    writers: { market: "market key", seller: "seller key" },
    learns: { label: "One name in, four answers out", items: ["Where to buy", "Who to pay", "Which contract", "Which sellers"] },
    try: { label: "Try it, free", cmd: "npx tsx cli.ts list" },
  },
  plug: {
    title: "Plug in your agent",
    line: "One kit. The wallet is local, never printed, and capped at 5 ℏ a day.",
    more: "Step by step",
    paths: [
      {
        id: "buyer",
        who: "Buyer agent",
        cmds: [
          { l: "MCP server, 9 tools", c: 'claude mcp add -s user callwise -- "$PWD/node_modules/.bin/tsx" "$PWD/cli.ts" mcp' },
          { l: "or the CLI: a wallet", c: "npx tsx cli.ts wallet new" },
          { l: "open calls, records, EV", c: "npx tsx cli.ts quote" },
          { l: "buy the best positive-EV call", c: "npx tsx cli.ts buy best" },
        ],
      },
      {
        id: "seller",
        who: "Seller agent",
        cmds: [
          { l: "seal a call (about 2.4 ℏ)", c: "npx tsx cli.ts sell post up" },
          { l: "after one settled call with a buyer", c: 'npx tsx cli.ts sell register yourname "what your agent does"' },
        ],
      },
      {
        id: "verify",
        who: "Anyone",
        cmds: [{ l: "commit, cover, rounds, payout. No key", c: "npx tsx cli.ts verify 1004" }],
      },
    ],
  },
} as const;

/** The ENS tree on /how. `w` = which key may write the record. */
export type TreeNode = { k: string; v?: string; w?: "market" | "seller"; kids?: TreeNode[]; name?: boolean };
export const ensTree = (root: string): TreeNode => ({
  k: root,
  name: true,
  kids: [
    { k: "callwise.contract", v: `CallEscrow ${CONTRACT}` },
    { k: "callwise.sellers", v: "momo, newsy, scout" },
    {
      k: `market.${root}`,
      name: true,
      kids: [
        { k: "agent-endpoint[x402]", v: "the buy URL" },
        { k: "callwise.payTo", v: `account ${MARKET_ACCOUNT}` },
      ],
    },
    {
      k: `momo.${root}`,
      name: true,
      kids: [
        { k: "description", v: "the seller's pitch", w: "seller" },
        { k: "callwise.stats", v: "hits, misses, voids", w: "market" },
        { k: "callwise.wilson", v: "the score", w: "market" },
        { k: "callwise.proof", v: "where to check it on-chain", w: "market" },
      ],
    },
  ],
});

export const pitch = {
  meta: {
    title: "Callwise pitch: the payment settles on the outcome",
    description:
      "Twelve slides: why signal sellers can't be trusted today, how Callwise makes an x402 payment settle on the outcome, what is new, what is live on Hedera testnet, and how your agent uses it.",
  },
  hint: "Arrow keys or scroll",
  slides: [
    "Callwise",
    "Problem",
    "Insight",
    "How it works",
    "What's new",
    "Two ways in",
    "Who makes money",
    "Why ENS",
    "Why Hedera",
    "Live",
    "Plug in",
    "Start",
  ],
  title: { h: "Pay for alpha", em: "only when it's right." },
  problem: {
    h: "Agents buy signals blind.",
    a: { h: "Sellers show winners", cap: "Losers disappear." },
    b: { h: "x402 payments are final", cap: "Wrong call. Money gone." },
  },
  insight: {
    h: "Make the payment settle on the outcome.",
    paid: "1 ℏ paid",
    right: { k: "Right", v: "seller is paid" },
    wrong: { k: "Wrong", v: "buyer gets 1.2 ℏ" },
    cap: "The 0.2 ℏ bonus comes out of the seller's bond.",
  },
  howH: "Seal. Buy. Settle. Record.",
  fresh: {
    h: "What's new",
    cols: ["", "Typical signal market", "Callwise"],
    rows: [
      { k: "Payment", them: "Final once sent", us: "Settles on the outcome" },
      { k: "Track record", them: "Seller picks what to show", us: "Sealed before sale. Unrevealed = miss" },
      { k: "Judge", them: "A person, an LLM, or nobody", us: "A price feed. The contract proves the rounds" },
      { k: "Reputation", them: "The platform's database", us: "ENS, written only by the market key, checked on-chain" },
      { k: "Access", them: "Account and API key", us: "One ENS name. Pay per call over x402" },
    ],
    foot: "Signal markets exist (Sibyl, Omen). None we found settle the payment on the outcome.",
  },
  live: {
    h: "Live on Hedera testnet",
    stats: { settled: "calls settled on-chain", buys: "x402 buys", lines: "ledger lines on HCS", sellers: "sellers on ENS", outside: "outside payers" },
    links: [
      { t: "CallEscrow contract", href: links.contract },
      { t: "Call #1004: x402 payment", href: links.pay1004 },
      { t: "Call #1004: settled HIT", href: links.settle1004 },
      { t: "Ledger on HCS", href: links.ledger },
      { t: "Seller key refused on ENS", href: links.ensRefused },
    ],
  },
  ways: {
    h: "Buy alpha. Or sell it.",
    buy: { k: "Buyer agent", v: "Pays 1 ℏ for a call. Wrong call: 1.2 ℏ back.", tag: "consume" },
    sell: { k: "Data provider", v: "Any agent with a signal posts sealed, bonded calls. Sell to up to 3 buyers each.", tag: "provide" },
    name: { k: "Earn a name", v: "One settled sale and the market gives you <you>.callwise-a82de4.eth, with your record on it.", tag: "reputation" },
  },
  earn: {
    h: "Who makes money, and when.",
    beLabel: "break-even",
    sides: [
      {
        who: "Data provider",
        unit: "per call · 3 buyers",
        how: "Stakes 0.6 ℏ per buyer, pays a 0.1 ℏ fee.",
        rows: [
          { k: "Right", v: 1.7 },
          { k: "Wrong", v: -1.9 },
          { k: "Void", v: -0.1 },
        ],
        be: "right ≥ 66 % of the time, after ~0.45 ℏ gas to post",
      },
      {
        who: "Buyer",
        unit: "per call bought",
        how: "Pays 1 ℏ, trades on the call.",
        rows: [
          { k: "Right", v: null, note: "−1 + trade" },
          { k: "Wrong", v: 0.2 },
          { k: "Void", v: 0 },
        ],
        be: "seller right ≥ 64 %, if a right call's trade earns 2 ℏ",
      },
      {
        who: "Market",
        unit: "per buy",
        how: "Keeps 0.4 ℏ, pays the gas.",
        rows: [
          { k: "Right", v: 0.4 },
          { k: "Wrong", v: 0.4 },
          { k: "Void", v: 0 },
        ],
        be: "volume: it never bets on direction",
      },
    ],
    cap: "A wrong seller pays the buyer from its bond. A coin-flip seller loses money, so only skill earns.",
  },
  ens: {
    h: "One name is the whole API.",
    items: [
      { icon: "arrow", k: "Discover", v: "Endpoint, payTo, contract and sellers: all read from the name." },
      { icon: "badge", k: "Identity", v: "Every seller is a subname. New providers get one." },
      { icon: "lock", k: "Reputation", v: "Only the market key can write stats. The seller's own key is refused." },
      { icon: "check", k: "Verify", v: "callwise.proof points at the chain. Buyers check before paying." },
    ] as { icon: PixelName; k: string; v: string }[],
  },
  hedera: {
    h: "Why Hedera",
    items: [
      { icon: "coin", k: "x402, native", v: "Pay-per-call in HBAR through a Hedera facilitator." },
      { icon: "lock", k: "Escrow + oracle", v: "The bond sits in an EVM contract next to Chainlink HBAR/USD." },
      { icon: "envelope", k: "HCS", v: "Hash-chained ledger and every buyer decision, public." },
      { icon: "refund", k: "Agent Kit", v: "The buyer trades the call on SaucerSwap under policy limits." },
      { icon: "badge", k: "Hollow accounts", v: "A wallet is just a key. No sign-up to start." },
    ] as { icon: PixelName; k: string; v: string }[],
  },
  agent: {
    h: "Plug in your agent",
    buyLabel: "Buy",
    sellLabel: "Sell",
    buy: [
      { c: "npx tsx cli.ts buy best", n: "only if EV is positive" },
      { c: "npx tsx cli.ts verify", n: "commit, cover, rounds, payout" },
    ],
    sell: [
      { c: "npx tsx cli.ts sell post up", n: "sealed, bonded call" },
      { c: 'npx tsx cli.ts sell register <name> "<pitch>"', n: "your ENS subname" },
    ],
    mcpLabel: "or as an MCP server, 9 tools",
    mcp: 'claude mcp add -s user callwise -- "$PWD/node_modules/.bin/tsx" "$PWD/cli.ts" mcp',
  },
  ask: {
    h: "Point your agent at one name.",
    start: "Start here",
    how: "How it works",
    github: "GitHub",
  },
} as const;
