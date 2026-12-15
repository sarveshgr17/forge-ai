import type { TreeNode } from "@forge/common";

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function sortTreeNodes(nodes: TreeNode[]): TreeNode[] {
  nodes.sort((a, b) => {
    if (a.type !== b.type) {
      return a.type === "dir" ? -1 : 1;
    }
    return compareCodeUnits(a.name, b.name);
  });

  for (const node of nodes) {
    if (node.type === "dir" && node.children) {
      sortTreeNodes(node.children);
    }
  }
  return nodes;
}

/**
 * Builds a sorted TreeNode[] hierarchy from project_files paths (§8.1).
 * Directories come before files; each level is sorted by plain code-unit order.
 */
export function buildFileTree(paths: string[]): TreeNode[] {
  const roots: TreeNode[] = [];
  const dirMap = new Map<string, TreeNode>();

  for (const rawPath of paths) {
    const segments = rawPath.split("/");
    let currentChildren = roots;
    let currentPath = "";

    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i]!;
      currentPath = currentPath ? `${currentPath}/${segment}` : segment;
      const isFile = i === segments.length - 1;

      if (isFile) {
        currentChildren.push({ name: segment, path: currentPath, type: "file" });
      } else {
        let dirNode = dirMap.get(currentPath);
        if (!dirNode) {
          dirNode = { name: segment, path: currentPath, type: "dir", children: [] };
          dirMap.set(currentPath, dirNode);
          currentChildren.push(dirNode);
        }
        currentChildren = dirNode.children!;
      }
    }
  }

  return sortTreeNodes(roots);
}
