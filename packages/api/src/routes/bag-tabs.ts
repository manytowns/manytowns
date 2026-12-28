/** The bag is three pages, one for each kind of thing in it, with the same tabs over them. */
const TABS = {
  items: ["Items", "/chat/inventory"],
  papers: ["Papers", "/chat/papers"],
  keys: ["Keys", "/chat/keys"],
} as const;

export const bagTabs = (current: keyof typeof TABS): string =>
  `<nav id="bag-tabs" aria-label="Your bag">${Object.entries(TABS)
    .map(
      ([name, [label, href]]) =>
        `<a href="${href}"${name === current ? ' aria-current="page"' : ""}>${label}</a>`,
    )
    .join("")}</nav>`;

export const BAG_TABS_CSS = `  header:has(+#bag-tabs){min-height:60px}
  #bag-tabs{flex:none;display:flex;gap:2px;padding:0 8px;border-bottom:3px solid #150e08}
  #bag-tabs a{flex:1;max-width:220px;min-height:44px;display:grid;place-items:center;padding:4px 14px;
    border:1px solid var(--line-2);border-bottom:0;border-radius:6px 6px 0 0;background:#241b13;color:var(--ink);
    font:17px var(--heading);text-decoration:none}
  #bag-tabs a:hover{border-color:var(--amber)}
  #bag-tabs a[aria-current]{background:#6b4a2b;color:#fff1d6;border-color:#a67c4c}
`;
