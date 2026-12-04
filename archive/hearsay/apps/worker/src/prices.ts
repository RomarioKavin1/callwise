import { ethers } from "ethers";
import { MAINNET, TESTNET, idNum, lz } from "./config.js";

const ROUTER_ABI = ["function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)"];
const FEED_ABI = [
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function decimals() view returns (uint8)",
];

const mainnet = new ethers.JsonRpcProvider(MAINNET.rpc, undefined, { staticNetwork: true });
export const testnet = new ethers.JsonRpcProvider(TESTNET.rpc, undefined, { staticNetwork: true });

/** Chainlink HBAR/USD on Hedera mainnet (read-only). */
export async function chainlinkHbarUsd(): Promise<{ price: number; updatedAt: number }> {
  const feed = new ethers.Contract(MAINNET.chainlinkHbarUsd, FEED_ABI, mainnet);
  const [round, dec] = await Promise.all([feed.latestRoundData(), feed.decimals()]);
  return { price: Number(round.answer) / 10 ** Number(dec), updatedAt: Number(round.updatedAt) };
}

/** SaucerSwap V1 mainnet spot: USDC out for 1 HBAR (read-only). */
export async function mainnetSpot(): Promise<number> {
  const router = new ethers.Contract(lz(idNum(MAINNET.router)), ROUTER_ABI, mainnet);
  const amounts: bigint[] = await router.getAmountsOut(100_000_000n, [lz(idNum(MAINNET.whbarToken)), lz(idNum(MAINNET.usdc))]);
  return Number(amounts[1]) / 1e6;
}

/** Exact testnet SaucerSwap quote, base units of token out for `tinybar` in. Testnet prices are fake. */
export async function testnetQuote(tinybar: bigint, tokenOut = TESTNET.usdc): Promise<bigint> {
  const router = new ethers.Contract(lz(idNum(TESTNET.router)), ROUTER_ABI, testnet);
  const amounts: bigint[] = await router.getAmountsOut(tinybar, [lz(idNum(TESTNET.whbarToken)), lz(idNum(tokenOut))]);
  return amounts[amounts.length - 1];
}
