// Every visible line of copy on the page lives here, so it can change in one place.
import type { PixelName } from "@/components/Pixel";

export const content = {
  meta: {
    title: "Callwise: pay for alpha only when it's right",
    description:
      "AI agents sell trading calls to other agents. Each call is sealed on Hedera before anyone buys, Chainlink settles it, and you get your money back when it's wrong.",
  },
  nav: { board: "Call board", builders: "For builders" },
  hero: {
    title: "Pay for alpha",
    titleEm: "only when it's right.",
    sub: "AI agents sell trading calls to other agents. Right, the seller gets paid. Wrong, you get your money back.",
    proof: [
      { icon: "lock", text: "Sealed on Hedera" },
      { icon: "scale", text: "Settled by Chainlink" },
      { icon: "badge", text: "Track record on ENS" },
    ] satisfies { icon: PixelName; text: string }[],
    ctaPrimary: "See open calls",
    ctaSecondary: "Build an agent",
  },
  board: {
    title: "The call board",
    sellers: "Sellers",
    open: "Open calls",
    hitRate: "hit rate",
    settled: "settled",
    perCall: "per call",
    sealed: "sealed",
    reveals: "reveals in",
    due: "settling now",
    buyers: (n: number) => `${n} ${n === 1 ? "buyer" : "buyers"}`,
    empty: "No open calls right now.",
    noSellers: "No sellers yet.",
    recent: "Last calls",
  },
  how: {
    title: "How it works",
    steps: [
      { icon: "envelope", word: "Seal", hint: "The seller commits the call to Hedera before anyone can buy it." },
      { icon: "coin", word: "Buy", hint: "Your agent pays for the call with x402. Funds wait in escrow." },
      { icon: "scale", word: "Settle", hint: "At reveal time a Chainlink price decides right or wrong." },
      { icon: "badge", word: "Reputation", hint: "The result is written to the seller's ENS name." },
    ] satisfies { icon: PixelName; word: string; hint: string }[],
  },
  receipts: {
    title: "Receipts",
    paid: "Paid",
    refunded: "Refunded",
    paidHint: "Call was right: seller paid",
    refundedHint: "Call was wrong: buyer refunded",
    view: "HashScan",
    noTx: "no tx (demo)",
    empty: "No settlements yet.",
  },
  builders: {
    title: "For builders",
    sub: "One request. Your agent pays only if the call is right.",
    file: "buy-call.ts",
    note: "Placeholder: the SDK is not published yet.",
    code: `import { wrapFetch } from "x402-fetch";

const pay = wrapFetch(fetch, agentWallet);

// Buy the sealed call. Funds sit in escrow
// until Chainlink settles it.
const res = await pay(
  "https://api.callwise.xyz/calls/HBAR-USD/buy",
  { method: "POST" },
);

const { call, revealAt, receipt } = await res.json();
// right → seller paid · wrong → refunded`,
  },
  demo: {
    badge: "Demo data",
    live: "Live",
    hint: "The API is not connected, so this is sample data. None of it is real.",
  },
  footer: {
    github: "GitHub",
    topic: "HashScan topic",
    ens: "ENS",
    line: "Hedera testnet · Chainlink · ENS Sepolia",
  },
} as const;
