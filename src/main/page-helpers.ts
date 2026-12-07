/**
 * The element-description helpers every injected preview script shares.
 *
 * Click, marquee, select-by-selector and the layer-tree snapshot must agree on
 * what an element's address and ancestry are — the breadcrumb, the tree and the
 * selection outline all compare their output. One string, injected into each
 * script, is cheaper to keep honest than four copies that drift.
 *
 * Pure by design (a template literal, no imports) so a Vitest suite can load it
 * without pulling the Electron main process in.
 */
export const PAGE_HELPERS = `
  function astraSelector(e) {
    if (!e || e === document.documentElement) return e && e.tagName ? e.tagName.toLowerCase() : '';
    var name = e.tagName.toLowerCase();
    if (e.id) return name + '#' + e.id;
    var p = e.parentElement;
    if (!p) return name;
    var idx = 1;
    var sib = e.previousElementSibling;
    while (sib) { if (sib.tagName === e.tagName) idx += 1; sib = sib.previousElementSibling; }
    return astraSelector(p) + ' > ' + name + ':nth-of-type(' + idx + ')';
  }
  function astraPath(e, acc) {
    if (!e) return acc;
    if (e === document.body || e === document.documentElement) {
      if (e.tagName) acc.unshift(e.tagName.toLowerCase());
      return acc;
    }
    acc.unshift(e.tagName.toLowerCase() + (e.id ? ('#' + e.id) : ''));
    return astraPath(e.parentElement, acc);
  }
  function astraMember(el) {
    var r = el.getBoundingClientRect();
    return {
      selector: astraSelector(el),
      tagName: el.tagName,
      id: el.id || null,
      className: el.getAttribute('class'),
      rect: { x: r.left, y: r.top, width: r.width, height: r.height },
      path: astraPath(el, [])
    };
  }
  function astraIsOverlay(el) {
    try { return el.closest('[data-astra-overlay]') !== null; } catch (e) { return false; }
  }
  function astraIsSkipped(el) {
    var tag = (el.tagName || '').toLowerCase();
    return tag === 'script' || tag === 'style' || tag === 'link' || tag === 'meta' || tag === 'head';
  }
  function astraIntersects(el, left, top, right, bottom) {
    var r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    var dl = r.left + window.scrollX;
    var dt = r.top + window.scrollY;
    var dr = dl + r.width;
    var db = dt + r.height;
    return !(dr <= left || dl >= right || db <= top || dt >= bottom);
  }
`;
