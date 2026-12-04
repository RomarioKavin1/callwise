// Discovery from one ENS name: a tree from the root name to the records an agent follows. Badges say which
// key may write a record (the seller's own key is refused on its stats).
import { ensTree, how, type TreeNode } from "@/lib/explain";
import { Cmd } from "../Builders";

const c = how.discovery;

function Node({ n }: { n: TreeNode }) {
  return (
    <li className={n.name ? "tree-name" : "tree-rec"}>
      <span className="tree-row">
        <code className="tree-k">{n.k}</code>
        {n.v && (
          <>
            <span className="tree-arrow" aria-hidden="true" />
            <span className="tree-v">{n.v}</span>
          </>
        )}
        {n.w && <span className={`tree-w tree-w--${n.w}`}>{c.writers[n.w]}</span>}
      </span>
      {n.kids && (
        <ul>
          {n.kids.map((k) => (
            <Node key={k.k} n={k} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function EnsTree({ root }: { root: string }) {
  return (
    <div className="disco">
      <div className="tree-wrap tile">
        <ul className="tree" aria-label={`Records under ${root}`}>
          <Node n={ensTree(root)} />
        </ul>
      </div>
      <div className="disco-side">
        <div className="tile disco-learn">
          <span className="micro">{c.learns.label}</span>
          <ol>
            {c.learns.items.map((x, i) => (
              <li key={x}>
                <span className="step-n">{String(i + 1).padStart(2, "0")}</span>
                {x}
              </li>
            ))}
          </ol>
        </div>
        <div className="disco-try">
          <span className="micro">{c.try.label}</span>
          <Cmd text={c.try.cmd} />
        </div>
      </div>
    </div>
  );
}
