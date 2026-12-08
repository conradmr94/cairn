// The kit's (web/kit/): building elements with createElement and textContent only. Session text is never given to the browser
// as HTML. A missing kid (null, undefined, false) is left out: append(null) would write the text "null".

/** A DOM node. `class`, `text`, and any property of the element (type, hidden, href, disabled...) or attribute. */
export function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) node.append(kid);
  return node;
}

/** Appends the kids that exist (a missing one is null) and returns the node. */
export function put(node, ...kids) {
  for (const kid of kids) if (kid) node.append(kid);
  return node;
}
