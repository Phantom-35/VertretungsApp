import { parse, type DefaultTreeAdapterTypes } from "parse5";

export type HtmlNode = DefaultTreeAdapterTypes.Node;
export type HtmlElement = DefaultTreeAdapterTypes.Element;

/**
 * The few things the parser needs from an HTML page. All walks use their own
 * stack instead of recursion, so that a deeply nested page cannot overflow it.
 */
export function parseHtml(html: string): HtmlNode {
  return parse(html);
}

/** All nodes below `root`, in document order. */
function* descendants(root: HtmlNode): Generator<HtmlNode> {
  const stack: HtmlNode[] = [root];

  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node !== root) {
      yield node;
    }
    if ("childNodes" in node) {
      for (let index = node.childNodes.length - 1; index >= 0; index -= 1) {
        stack.push(node.childNodes[index]);
      }
    }
  }
}

/** The elements with one of these (lower case) tag names below `root`. */
export function findElements(root: HtmlNode, ...tagNames: string[]): HtmlElement[] {
  const found: HtmlElement[] = [];
  for (const node of descendants(root)) {
    if ("tagName" in node && tagNames.includes(node.tagName)) {
      found.push(node);
    }
  }
  return found;
}

export function findByClass(root: HtmlNode, className: string): HtmlElement | null {
  for (const node of descendants(root)) {
    if ("tagName" in node && hasClass(node, className)) {
      return node;
    }
  }
  return null;
}

export function getAttribute(element: HtmlElement, name: string): string | undefined {
  return element.attrs.find((attribute) => attribute.name === name)?.value;
}

export function hasClass(element: HtmlElement, className: string): boolean {
  return (getAttribute(element, "class") ?? "").split(/\s+/).includes(className);
}

/** The text below `root`; `lineBreak` stands for every `<br>`. */
export function textOf(root: HtmlNode, lineBreak = ""): string {
  let text = "";
  for (const node of descendants(root)) {
    if (node.nodeName === "#text") {
      text += (node as DefaultTreeAdapterTypes.TextNode).value;
    } else if (node.nodeName === "br") {
      text += lineBreak;
    }
  }
  return text;
}
