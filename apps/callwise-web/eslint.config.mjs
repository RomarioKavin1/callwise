import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const config = [
  ...nextVitals,
  ...nextTs,
  // components/reactbits holds vendored React Bits source, kept unmodified (see its header).
  { ignores: [".next/**", "node_modules/**", "next-env.d.ts", ".impeccable/**", "components/reactbits/**"] },
];

export default config;
