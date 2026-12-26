// ============================================================
// TAB - motion. Runs in <head>, before first paint. Goes with css/motion.css.
// 1. Page changes: tabs slide sideways, going deeper moves forward, forms rise up, a tapped photo grows into the page.
// 2. Content that replaces a loading skeleton, or was hidden, settles in once. Later refreshes never move anything.
// 3. Taps answer: sliding selection, popping chips.
// Everything is decoration: with "reduce motion" on, or in a browser without these features, pages work the same, still.
// ============================================================
const Motion = (() => {
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  const can = () => !calm.matches && 'animate' in Element.prototype;
  const OUT = 'cubic-bezier(.22, 1, .36, 1)', POP = 'cubic-bezier(.34, 1.56, .64, 1)';
  const store = { get: k => { try { return sessionStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { sessionStorage.setItem(k, v); } catch { /* private mode */ } }, del: k => { try { sessionStorage.removeItem(k); } catch { /* private mode */ } } };

  // ── Page changes ──────────────────────────────────────────
  // The browser drops a page change if it looks at the styles before this rule is there, so it goes in first.
  document.head.insertAdjacentHTML('beforeend', '<style>@media (prefers-reduced-motion: no-preference) { @view-transition { navigation: auto; } }</style>');
  const page = p => '/' + (p.split('/')[1] || '').replace(/\.html$/, '').replace(/^index$/, '');
  const TABS = ['/guide', '/dashboard', '/profile'], FORMS = ['/log', '/setup'];
  const DEPTH = { '/places': 2, '/tonight': 2, '/map': 3, '/share': 2, '/insights': 2, '/review': 3, '/group': 2, '/admin': 2, '/privacy': 2, '/recap': 3, '/place': 3, '/bill': 3, '/visit': 4 };
  function kind(from, to) {
    const a = page(from), b = page(to), ta = TABS.indexOf(a), tb = TABS.indexOf(b);
    if (a === b || a === '/' || b === '/') return 'fade';
    if (FORMS.includes(b)) return 'rise';
    if (FORMS.includes(a)) return 'sink';
    if (ta >= 0 && tb >= 0) return tb > ta ? 'right' : 'left';
    const da = ta >= 0 ? 1 : DEPTH[a] || 2, db = tb >= 0 ? 1 : DEPTH[b] || 2;
    return db > da ? 'forward' : db < da ? 'back' : 'fade';
  }

  // The photo someone tapped on the way to a restaurant, so that page can open with it already in place.
  let arrived = null;
  try { arrived = JSON.parse(store.get('tab_hero')); } catch { /* nothing kept */ }
  store.del('tab_hero');
  if (arrived?.path !== location.pathname) arrived = null;

  let named = null;
  const name = el => { if (named) named.style.viewTransitionName = ''; named = el; if (el) el.style.viewTransitionName = 'tab-photo'; };
  document.addEventListener('click', e => {
    const a = e.target.closest?.('a[href^="/place/"]');
    if (!a || e.ctrlKey || e.metaKey || e.shiftKey || !can()) return;
    const hero = a.closest('.hero'), pic = hero || a.querySelector('.ph'), img = hero ? hero.querySelector('img') : pic?.matches('img') ? pic : null;
    const title = a.querySelector('h1, .row-name')?.textContent;
    if (!pic || !title) return;
    name(pic);
    store.set('tab_hero', JSON.stringify({ path: new URL(a.href).pathname, name: title, src: img?.currentSrc || '' }));
  }, true);

  window.addEventListener('pageswap', e => {
    if (!can()) e.viewTransition?.skipTransition();
    store.set('tab_from', location.pathname);
    // Going back from a restaurant: its photo shrinks into the row it came from.
    if (e.viewTransition && page(location.pathname) === '/place' && e.activation?.navigationType === 'traverse' && scrollY < 300) name(document.querySelector('.hero'));
  });
  let ready = false;
  window.addEventListener('pagereveal', e => {
    const from = store.get('tab_from'), vt = e.viewTransition;
    requestAnimationFrame(() => { ready = true; });
    if (!vt) { document.querySelectorAll('main').forEach(m => { if (!m.querySelector('.skeleton')) settle(m); }); return; }
    if (!can()) return vt.skipTransition();
    if (from) vt.types?.add(kind(from, location.pathname));
    if (arrived) name(document.querySelector('.hero'));
    vt.ready.catch(() => {}); // skipped: the new page simply appears
    vt.finished.catch(() => {}).then(() => name(null));
  });
  window.addEventListener('load', () => { ready = true; });

  // Hold the first paint until the page is drawn, but only when coming from another Tab page (its code is already
  // cached). Someone opening a link for the first time still sees the page as early as possible.
  if (document.readyState === 'loading' && can() && 'onpagereveal' in window && document.referrer.startsWith(location.origin + '/'))
    document.write('<link rel="expect" href="#page-end" blocking="render">');

  // A back button returns to the page as it was left (same place in the list) when that is where it leads anyway.
  function goBack(a) {
    const nav = window.navigation, at = nav?.currentEntry?.index;
    const prev = at > 0 && nav.entries()[at - 1]?.url;
    if (!prev) return false;
    const p = new URL(prev), t = new URL(a.href);
    // A restaurant or a visit is opened from many lists: back returns to whichever one it was, with its filters and place in the list.
    if (/^\/(place|visit)\//.test(location.pathname) && p.origin === location.origin && /^\/(guide|places|map|tonight|insights|review|share|place\/|visit\/)/.test(p.pathname) && p.pathname !== location.pathname) { history.back(); return true; }
    if (p.pathname.replace('.html', '') !== t.pathname.replace('.html', '') || (p.search && t.search && p.searchParams.get('city') !== t.searchParams.get('city'))) return false;
    history.back();
    return true;
  }
  document.addEventListener('click', e => {
    const a = e.target.closest?.('a[data-back]');
    if (a && !e.defaultPrevented && !e.ctrlKey && !e.metaKey && !e.shiftKey && goBack(a)) e.preventDefault();
  });

  // ── Settling in ───────────────────────────────────────────
  const rise = (el, i = 0, by = 10) => el.animate([{ opacity: 0, translate: `0 ${by}px` }, { opacity: 1, translate: '0 0' }], { duration: 340, delay: Math.min(i, 6) * 22, easing: OUT, fill: 'backwards' });
  function pieces(root) {
    const main = root.matches('main') ? root : root.querySelector('main') || root, out = [];
    for (const el of main.children) {
      if (el.matches('section, .stack, [data-rows], #content, #bill-view > *') && el.children.length > 1 && el.offsetHeight > 200) out.push(...el.children); else out.push(el);
    }
    return out.filter(el => {
      const r = el.getBoundingClientRect();
      return r.height && r.top < innerHeight + 80 && r.bottom > 0 && !/sticky|fixed/.test(getComputedStyle(el).position);
    }).slice(0, 14);
  }
  function settle(root) {
    if (!can() || !root.isConnected) return;
    pieces(root).forEach((el, i) => rise(el, i));
    root.querySelectorAll('.bar > i, .summary-bar-fill').forEach(b => { b.style.transformOrigin = 'left'; b.animate([{ scale: '0 1' }, { scale: '1 1' }], { duration: 600, delay: 80, easing: OUT, fill: 'backwards' }); });
    root.querySelectorAll('.who .n').forEach(countUp);
    if (!arrived) root.querySelector('.hero > img')?.animate([{ scale: 1.05 }, { scale: 1 }], { duration: 800, easing: OUT });
  }
  // A full-screen photo page (Tonight): the photo eases in and the words follow.
  function show(hero) {
    if (!can() || !hero) return;
    hero.querySelector('img')?.animate([{ opacity: .2, scale: 1.09 }, { opacity: 1, scale: 1 }], { duration: 700, easing: OUT });
    hero.querySelectorAll('.hero-text .hero-text > *, .hero-text > .btns').forEach((el, i) => rise(el, i + 1));
  }
  // Ratings only. Money is never shown at a value it does not have.
  function countUp(el) {
    const text = el.textContent, end = Number(text);
    if (!(end > 0)) return;
    const t0 = performance.now() + 60;
    (function step(now) {
      const t = Math.min(1, Math.max(0, (now - t0) / 500));
      el.textContent = t < 1 ? Math.round(end * (1 - (1 - t) ** 3)) : text;
      if (t < 1 && el.isConnected) requestAnimationFrame(step);
    })(performance.now());
  }

  const amounts = new WeakMap(); // last text of each running total
  new MutationObserver(list => {
    if (!can()) return;
    const fresh = new Set(), shown = new Set();
    for (const m of list) {
      const t = m.target;
      if (m.type === 'childList') {
        if (t.matches?.('.footer-amount')) {
          const was = amounts.get(t), now = t.textContent;
          amounts.set(t, now);
          if (was !== undefined && was !== now) t.animate([{ opacity: .2, translate: '0 10px' }, { opacity: 1, translate: '0 0' }], { duration: 420, easing: OUT });
        } else for (const n of m.removedNodes) if (n.nodeType === 1 && (n.matches('.skeleton') || n.querySelector('.skeleton'))) { fresh.add(t); break; }
      } else if (ready) {
        const was = m.attributeName === 'hidden' ? m.oldValue !== null : / ?\bhidden\b/.test(m.oldValue || '');
        const is = m.attributeName === 'hidden' ? t.hidden : t.classList.contains('hidden');
        if (was && !is) shown.add(t);
      }
    }
    for (const t of fresh) if (t.isConnected && !t.querySelector('.skeleton')) settle(t);
    for (const t of shown) {
      if (!t.isConnected || [...fresh].some(f => f.contains(t)) || [...shown].some(s => s !== t && s.contains(t)) || t.closest('.dialog')) continue;
      if (t.offsetHeight > 260 && !t.closest('.sheet, dialog')) settle(t); else if (t.offsetHeight) rise(t, 0, 8);
    }
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['class', 'hidden'] });

  // ── Taps ──────────────────────────────────────────────────
  // Screens redraw their buttons, so the button is looked up again under the finger after the click was handled.
  const SEG = '.segmented, .toggle-group, .dash-tab-bar, .tabs', ON = '[aria-pressed="true"], [aria-selected="true"], .active';
  const at = (e, sel) => (e.target.isConnected ? e.target : document.elementFromPoint(e.clientX, e.clientY))?.closest?.(sel);
  document.addEventListener('click', e => {
    if (!can() || !e.target.closest) return;
    const seg = e.target.closest(SEG), old = seg?.querySelector(ON)?.getBoundingClientRect();
    const btn = e.target.closest('button[aria-pressed]'), was = btn?.getAttribute('aria-pressed');
    if (!seg && !btn) return;
    requestAnimationFrame(() => {
      if (seg) {
        const now = at(e, SEG)?.querySelector(ON), r = now?.getBoundingClientRect();
        if (old && r?.width && Math.abs(old.left - r.left) > 1) now.animate([{ translate: `${old.left - r.left}px 0`, width: `${old.width}px` }, { translate: '0 0', width: `${r.width}px` }], { duration: 300, easing: OUT, pseudoElement: '::before' });
        return;
      }
      const now = at(e, 'button[aria-pressed]');
      if (!now || was === 'true' || now.getAttribute('aria-pressed') !== 'true') return;
      (now.querySelector('.chip-avatar, .av') || now.matches('.fills') && now.querySelector('.icon') || now).animate([{ scale: .7 }, { scale: 1.14, offset: .5 }, { scale: 1 }], { duration: 440, easing: POP });
    });
  }, true);
  document.addEventListener('touchstart', () => {}, { passive: true }); // iPhones only show the pressed state when someone listens

  // ── For the screens ───────────────────────────────────────
  // Plays a dialog out before it is closed. Always resolves, even if the animation is cut short.
  function leave(el) {
    if (!can() || !el.isConnected) return Promise.resolve();
    el.classList.add('leaving');
    return Promise.race([Promise.allSettled(el.getAnimations().map(a => a.finished)), new Promise(r => setTimeout(r, 260))]);
  }
  // Runs a change (such as light to dark) as a soft cross-fade.
  function fade(change) {
    if (!can() || !document.startViewTransition) return change();
    const vt = document.startViewTransition(change);
    vt.ready.catch(() => {}); vt.finished.catch(() => {});
  }
  // Moves an element from where it just was to where it is now.
  function from(el, y) { if (el && can() && Math.abs(y) > 1) el.animate([{ translate: `0 ${y}px` }, { translate: '0 0' }], { duration: 480, easing: OUT }); }

  return { arrived: () => arrived, leave, fade, from, settle, show, kind };
})();
