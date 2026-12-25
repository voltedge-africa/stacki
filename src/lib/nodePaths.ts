// A node named by where it stands in a tree, which a fresh parse of the same text keeps: what the editor's rest
// records instead of ids, which are one page's own (src/app/state/appRest.ts, the Navigator's opened rows).

interface TreeNode {
  readonly id: string;
  readonly children?: readonly TreeNode[] | undefined;
}

/** The index path of every node, by id. Iterative: a tree is as deep as the person wrote it. */
export function nodePaths(nodes: readonly TreeNode[]): ReadonlyMap<string, readonly number[]> {
  const found = new Map<string, readonly number[]>();
  const open: { readonly list: readonly TreeNode[]; readonly prefix: readonly number[] }[] = [{ list: nodes, prefix: [] }];
  for (let next = open.pop(); next !== undefined; next = open.pop()) {
    const { list, prefix } = next;
    list.forEach((node, index) => {
      const path = [...prefix, index];
      found.set(node.id, path);
      if (node.children !== undefined) {
        open.push({ list: node.children, prefix: path });
      }
    });
  }
  return found;
}

export function nodeIdAt(nodes: readonly TreeNode[], indexes: readonly number[]): string | undefined {
  let list: readonly TreeNode[] | undefined = nodes;
  let node: TreeNode | undefined;
  for (const index of indexes) {
    node = list?.[index];
    if (node === undefined) {
      return undefined;
    }
    list = node.children;
  }
  return node?.id;
}
