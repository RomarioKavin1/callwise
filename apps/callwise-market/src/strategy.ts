// House seller strategies over recent Chainlink HBAR/USD rounds (oldest first).
import { AbiCoder, keccak256 } from "ethers";

/** momo: momentum. Up if the last N rounds rose overall (ties: the last step decides; flat: up). */
export function momo(prices: bigint[]): { up: boolean; why: string } {
  if (prices.length < 2) return { up: true, why: "not enough rounds: default up" };
  const first = prices[0], last = prices[prices.length - 1];
  if (last !== first) return { up: last > first, why: `momentum ${last > first ? "+" : "-"} over ${prices.length} rounds` };
  const step = last - prices[prices.length - 2];
  return { up: step >= 0n, why: `flat over ${prices.length} rounds; last step ${step >= 0n ? "up" : "down"}` };
}

/** newsy: mean reversion. Down if the latest price is above the N-round mean, up if below (equal: up). */
export function newsy(prices: bigint[]): { up: boolean; why: string } {
  if (prices.length < 2) return { up: true, why: "not enough rounds: default up" };
  const sum = prices.reduce((a, b) => a + b, 0n);
  const n = BigInt(prices.length);
  const last = prices[prices.length - 1];
  // compare last*n with sum to avoid integer-division bias
  const above = last * n > sum;
  return { up: !above, why: `reversion: last ${above ? "above" : "at/below"} the ${prices.length}-round mean` };
}

/** commit = keccak256(abi.encode(seller, up, salt)), as in the spec. */
export function commitOf(sellerEvm: string, up: boolean, salt: string): string {
  return keccak256(AbiCoder.defaultAbiCoder().encode(["address", "bool", "bytes32"], [sellerEvm, up, salt]));
}
