import { isValidElement, type ReactElement, type ReactNode } from "react";

/**
 * Every element of a rendered tree that matches, for tests that call a handler without a browser. The components in the
 * tree are looked into as well, so they must have no hooks.
 */
export function findInTree(node: ReactNode, match: (props: Record<string, unknown>) => boolean): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap((n) => findInTree(n, match));
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  const inside = typeof node.type === "function" ? (node.type as (props: unknown) => ReactNode)(node.props) : (node.props.children as ReactNode);
  return [...(match(node.props) ? [node] : []), ...findInTree(inside, match)];
}
