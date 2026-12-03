// pnpm --filter callwise-ens resolve [root]  -> prints resolveCallwise() as JSON (live, via the Universal Resolver).
import { resolveCallwise } from "./index.ts";

resolveCallwise(process.argv[2])
  .then((cw) => console.log(JSON.stringify(cw, null, 2)))
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
