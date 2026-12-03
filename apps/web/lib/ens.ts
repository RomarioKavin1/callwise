import { Contract, Interface, JsonRpcProvider, dnsEncode, namehash } from "ethers";
import { RECORD_KEYS, SEPOLIA_RPC, UNIVERSAL_RESOLVER } from "./config";

// Reads text records live through the ENSv2 Universal Resolver on Sepolia.
const urAbi = [
  "function resolve(bytes name, bytes data) view returns (bytes, address)",
  "function findResolver(bytes name) view returns (address, bytes32, uint256)",
];
const resolverIface = new Interface(["function text(bytes32 node, string key) view returns (string)"]);

let provider: JsonRpcProvider | null = null;
const getProvider = () => (provider ??= new JsonRpcProvider(SEPOLIA_RPC, 11155111, { staticNetwork: true }));

export type EnsRead = { name: string; resolver: string | null; records: { key: string; value: string | null; error?: string }[]; at: number };

export async function readEns(name: string): Promise<EnsRead> {
  const ur = new Contract(UNIVERSAL_RESOLVER, urAbi, getProvider());
  const dns = dnsEncode(name, 255);
  const node = namehash(name);
  const [resolver, ...records] = await Promise.all([
    ur.findResolver(dns).then((r: [string]) => r[0]).catch(() => null),
    ...RECORD_KEYS.map(async (key) => {
      try {
        const data = resolverIface.encodeFunctionData("text", [node, key]);
        const [result] = (await ur.resolve(dns, data)) as [string, string];
        return { key, value: resolverIface.decodeFunctionResult("text", result)[0] as string };
      } catch (e) {
        return { key, value: null, error: e instanceof Error ? e.message.slice(0, 80) : "read failed" };
      }
    }),
  ]);
  return { name, resolver: resolver as string | null, records: records as EnsRead["records"], at: Date.now() };
}
