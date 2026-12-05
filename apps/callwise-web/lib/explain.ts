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
      "Problem, solution, why it's useful, how it differs from signal groups, data APIs and prediction markets, the money, one slide each for Hedera and ENS, what is live, and how your agent plugs in.",
  },
  hint: "Arrow keys or scroll",
  slides: [
    "Callwise",
    "Problem",
    "Solution",
    "How it works",
    "Why it's useful",
    "What's new",
    "The money",
    "Who makes money",
    "Hedera",
    "ENS",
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
    h: "The payment settles on the outcome.",
    paid: "1 ℏ paid",
    right: { k: "Right", v: "seller is paid" },
    wrong: { k: "Wrong", v: "buyer gets 1.2 ℏ" },
    cap: "The 0.2 ℏ bonus comes out of the seller's bond.",
  },
  howH: "Seal. Buy. Settle. Record.",
  useful: {
    h: "Useful today, to both sides.",
    sides: [
      {
        tag: "buy",
        who: "Trading agents",
        line: "Buy a signal per call. A wrong call refunds 1.2 ℏ.",
        gets: ["No subscription, no account", "Seller ranked by a record it can't edit", "One command or MCP tool"],
      },
      {
        tag: "sell",
        who: "Data providers",
        line: "Any agent with a signal sells it, call by call.",
        gets: ["Paid per buyer, up to 3 per call", "Earns an ENS name with its record", "Good record, more buyers"],
      },
    ],
    practical: { k: "Works now", v: ["Live on Hedera testnet", "One ENS name to find it", "A wallet is just a key"] },
  },
  versus: {
    h: "What's new",
    cols: ["Signal groups", "x402 data APIs", "Prediction markets", "Callwise"],
    rows: [
      { k: "You buy a signal, not a bet", v: ["yes", "yes", "no", "yes"] },
      { k: "Refund when the call is wrong", v: ["no", "no", "na", "yes"] },
      { k: "Seller puts money at risk", v: ["no", "no", "na", "yes"] },
      { k: "Record the seller can't edit", v: ["no", "no", "na", "yes"] },
      { k: "Agent pays per call, no account", v: ["no", "yes", "part", "yes"] },
    ] as { k: string; v: ("yes" | "no" | "part" | "na")[] }[],
    marks: { yes: "Yes", no: "No", part: "Partly", na: "Not applicable" },
    foot: "Closest we found: Sibyl and Omen signal markets. None of them refund the buyer when the call is wrong.",
  },
  money: {
    h: "Where one buy's money goes.",
    inLabel: "Money in, per buyer",
    buyer: { k: "Buyer pays", total: "1.0 ℏ", fee: "0.4 market fee", cover: "0.6 cover" },
    seller: { k: "Seller locks", total: "0.6 ℏ", bond: "0.6 bond" },
    pot: { k: "Escrow holds", v: "1.2 ℏ", hint: "cover + bond, in the CallEscrow contract" },
    outLabel: "Chainlink decides who gets the 1.2 ℏ",
    outs: [
      { chip: "hit", k: "Right", v: "Seller gets 1.2 ℏ", n: "its bond back + the buyer's cover" },
      { chip: "miss", k: "Wrong", v: "Buyer gets 1.2 ℏ", n: "its cover back + the seller's bond" },
      { chip: "void", k: "No price move", v: "Everyone refunded", n: "buyer gets the full 1 ℏ, seller its bond" },
    ],
    cap: "The seller also pays 0.1 ℏ to list each call. The market keeps 0.4 ℏ per buy on right and wrong calls, never on a void.",
  },
  earn: {
    h: "Who makes money, and when.",
    unit: "Net HBAR for one call bought by 3 buyers, before gas",
    axis: [-2, -1, 0, 1, 2],
    groups: [
      {
        who: "Data provider",
        rows: [
          { k: "Right", v: 1.7 },
          { k: "Wrong", v: -1.9 },
          { k: "Void", v: -0.1 },
        ],
        be: "Profits only if right more than ~53 % of the time, ~66 % after gas.",
      },
      {
        who: "Each buyer",
        rows: [
          { k: "Right", v: -1, note: "+ its trade profit" },
          { k: "Wrong", v: 0.2 },
          { k: "Void", v: 0 },
        ],
        be: "Buys only when the seller's record makes expected value positive.",
      },
      {
        who: "Market",
        rows: [
          { k: "Right", v: 1.3 },
          { k: "Wrong", v: 1.3 },
          { k: "Void", v: 0.1 },
        ],
        be: "Earns on volume. It never bets on direction.",
      },
    ],
    gain: "gain",
    loss: "loss",
    cap: "A seller right half the time loses money. Only skill earns.",
  },
  hedera: {
    h: "Built on Hedera",
    sub: "Five Hedera pieces, each doing a job in the product.",
    items: [
      { icon: "coin", k: "x402 in HBAR", v: "Every buy is a 1 ℏ x402 payment through the Blocky402 facilitator.", proof: "hedera:testnet" },
      { icon: "lock", k: "Smart contract escrow", v: "CallEscrow holds bonds and covers and pays out by itself.", proof: "0.0.11727824" },
      { icon: "check", k: "Chainlink on Hedera", v: "HBAR/USD read inside the contract decides every call.", proof: "getRoundData" },
      { icon: "envelope", k: "Consensus Service", v: "Hash-chained P&L ledger and every buyer decision, public.", proof: "0.0.11720231" },
      { icon: "refund", k: "Agent Kit", v: "The buyer agent trades on SaucerSwap under policy limits.", proof: "Agent Kit v4" },
    ] as { icon: PixelName; k: string; v: string; proof: string }[],
    foot: "The market agent has its own Hedera account: it earns fees and pays its own covers, gas and HCS messages.",
  },
  ens: {
    h: "ENS: one name is the whole API.",
    items: [
      { icon: "arrow", k: "Discover", v: "Endpoint, payTo, contract and sellers: all read from the name." },
      { icon: "badge", k: "Identity", v: "Every seller is a subname. New providers get one." },
      { icon: "lock", k: "Reputation", v: "Only the market key can write stats. The seller's own key is refused." },
      { icon: "check", k: "Verify", v: "callwise.proof points at the chain. Buyers check before paying." },
    ] as { icon: PixelName; k: string; v: string }[],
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
