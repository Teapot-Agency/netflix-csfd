// Adds ČSFD rating badges to Netflix and HBO Max tiles and hides films under a chosen
// rating (60 % by default). Grid pages (search) get a bar to sort by rating;
// pages of rows get a dock with the same switch and a chart of the page.
(() => {
  const VERSION = chrome.runtime.getManifest().version;
  document.documentElement.dataset.ncsfdVersion = VERSION; // lets you check which build runs

  const cacheKey = globalThis.ncsfdCacheKey; // from normalize.js, same key as the service worker
  const BADGE = 'ncsfd-badge';
  const CSFD_HOME = 'https://www.csfd.cz/';
  const MAX_ATTEMPTS = 3;
  const SETTINGS_KEY = 'ncsfd:settings';
  const YEARS_KEY = 'ncsfd:hbo-years';

  // Netflix 2026 UI: a[data-uia="standard-card"|"progress-card"][aria-label="<title>"]
  //   > [data-uia="card-image-focus-host"] > div > img
  // Older UI: .title-card-container > .title-card > a[aria-label] (+ .fallback-text).
  const NETFLIX_TILES = [
    'a[data-uia="standard-card"][aria-label]',
    'a[data-uia="progress-card"][aria-label]',
    '.title-card-container'
  ].join(',');

  // HBO Max 2026 UI: section > [data-testid="tileList"] > flex track
  //   > tile wrapper > a[data-testid="<uuid>_tile"][aria-label] > image container.
  // Search uses the same markup with a wrapping track. Class names are hashed
  // except their "Styled..." prefix.
  const HBO_TILES = ['movie', 'show', 'mini-series', 'standalone', 'topical']
    .map((type) => `a[data-testid$="_tile"][href*="/${type}/"]`)
    .join(',');

  const IS_HBO = /(^|\.)hbomax\.com$/.test(location.hostname);
  const SITE = IS_HBO ? 'HBO Max' : 'Netflix';
  const TILE_SELECTOR = IS_HBO ? HBO_TILES : NETFLIX_TILES;
  document.documentElement.dataset.ncsfdSite = IS_HBO ? 'hbo' : 'netflix';

  // Everything this tab knows: cache key -> data ({status, rating, ...}).
  // Seeded from storage once, then kept current by storage.onChanged, so a
  // rating fetched in any tab shows up here without asking the service worker.
  const known = new Map();
  const stale = new Set(); // keys whose stored entry is past its freshness date
  const requested = new Set(); // keys asked of the service worker and not answered yet
  const attempts = new Map(); // key -> failed tries in this tab
  const settings = { sort: 'netflix', hideBelow: 60 };
  let ready = false; // nothing is requested before the stored cache is in `known`

  // HBO Max shows a film's year in search only. Remember it by title ID, so the
  // same film gets the right namesake in rows too.
  const years = new Map();
  let yearsTimer = null;

  function hboYear(titleId, label) {
    const year = globalThis.ncsfdHboYear(label);
    if (!titleId || !year) return years.get(titleId) ?? null;
    if (years.get(titleId) !== year) {
      years.set(titleId, year);
      clearTimeout(yearsTimer);
      yearsTimer = setTimeout(() => {
        chrome.storage.local.set({ [YEARS_KEY]: Object.fromEntries(years) });
      }, 1000);
    }
    return year;
  }

  // ---------- tiles and badges ----------

  function tileTitle(container) {
    if (IS_HBO) return globalThis.ncsfdHboTitle(container.getAttribute('aria-label'));
    const label =
      container.getAttribute('aria-label')?.trim() ||
      container.querySelector('a[aria-label]')?.getAttribute('aria-label')?.trim();
    if (label) return label;
    return container.querySelector('.fallback-text')?.textContent?.trim() || null;
  }

  function tileIdentity(container) {
    const link = container.matches('a') ? container : container.querySelector('a[href]');
    const href = link?.getAttribute('href');
    if (IS_HBO) return globalThis.ncsfdHboTile(href) ?? { id: null, kind: null };
    return { id: globalThis.ncsfdNetflixId(href), kind: null };
  }

  function badgeHost(container) {
    const host =
      (IS_HBO && container.querySelector('[class*="StyledTileImageContainer"]')) ||
      container.querySelector('[data-uia="card-image-focus-host"]') ||
      container.querySelector('.boxart-container') ||
      container.querySelector('.title-card') ||
      container;
    host.classList.add('ncsfd-host');
    return host;
  }

  function makeBadge(host) {
    let badge = host.querySelector(`:scope > .${BADGE}`);
    if (badge) return badge;
    // A span, not a link: the tile itself is an <a>, and links must not nest.
    badge = document.createElement('span');
    badge.className = BADGE;
    badge.setAttribute('role', 'link');
    // Keep Netflix from opening its own preview when the badge is clicked.
    for (const ev of ['mousedown', 'pointerdown', 'mouseup', 'pointerup']) {
      badge.addEventListener(ev, (e) => e.stopPropagation(), true);
    }
    badge.addEventListener(
      'click',
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (badge.dataset.href) window.open(badge.dataset.href, '_blank', 'noopener');
      },
      true
    );
    host.appendChild(badge);
    return badge;
  }

  function render(badge, title, data) {
    const sig = data ? `${data.status}|${data.rating}|${data.color}|${data.confident}|${data.url}|${data.year}` : 'loading';
    if (badge.dataset.sig === sig && badge.dataset.for === title) return;
    badge.dataset.sig = sig;
    badge.dataset.for = title;
    badge.className = BADGE;
    delete badge.dataset.href;

    if (!data) {
      badge.classList.add(`${BADGE}--loading`);
      badge.textContent = 'ČSFD …';
      badge.title = `ČSFD: načítavam „${title}“`;
      return;
    }
    if (data.status === 'error') {
      badge.classList.add(`${BADGE}--muted`);
      badge.textContent = 'ČSFD ×';
      badge.title = `ČSFD: chyba pri načítaní „${title}“${data.reason ? ` (${data.reason})` : ''}`;
      return;
    }
    if (data.status === 'verify') {
      badge.classList.add(`${BADGE}--muted`);
      badge.textContent = 'ČSFD ↻';
      badge.title = `ČSFD chce overiť prehliadač. Klikni, nechaj csfd.cz dokončiť overenie a obnov ${SITE}.`;
      badge.dataset.href = CSFD_HOME;
      return;
    }
    if (data.status === 'missing') {
      badge.classList.add(`${BADGE}--muted`);
      badge.textContent = 'ČSFD –';
      badge.title = `„${title}“ sa na ČSFD nenašiel`;
      return;
    }
    if (data.rating == null) {
      // ČSFD itself shows "? %" until a film has enough ratings.
      badge.classList.add(`${BADGE}--muted`);
      badge.textContent = 'ČSFD ?';
      badge.title = `ČSFD: ${data.title}${data.year ? ` (${data.year})` : ''} – zatiaľ málo hodnotení, ČSFD priemer neukazuje.`;
      badge.dataset.href = data.url;
      return;
    }
    badge.classList.add(`${BADGE}--${data.color}`);
    if (!data.confident) badge.classList.add(`${BADGE}--guess`);
    const value = data.rating != null ? `${data.rating} %` : '? %';
    badge.textContent = (data.confident ? '' : '~') + value;
    const votes = data.votes ? `, ${data.votes.toLocaleString('sk-SK')} hodnotení` : '';
    const guess = data.confident ? '' : '\nNázov sa presne nezhoduje, film môže byť iný.';
    badge.title = `ČSFD: ${data.title}${data.year ? ` (${data.year})` : ''} – ${value}${votes}${guess}`;
    badge.dataset.href = data.url;
  }

  function tileLookup(container) {
    const title = tileTitle(container);
    if (!title) return null;
    const { id: titleId, kind } = tileIdentity(container);
    const year = IS_HBO ? hboYear(titleId, container.getAttribute('aria-label')) : null;
    return { title, titleId, kind, year, key: cacheKey(title, titleId, kind, year) };
  }

  function paint(container, { title, key }) {
    container.dataset.ncsfdKey = key;
    render(makeBadge(badgeHost(container)), title, known.get(key));
  }

  function needsRequest(key) {
    if (requested.has(key)) return false;
    const data = known.get(key);
    if (!data) return true;
    if (stale.has(key)) return true; // service worker answers from cache and refreshes quietly
    if (data.status === 'error' || data.status === 'verify') return (attempts.get(key) ?? 0) < MAX_ATTEMPTS;
    return false;
  }

  // At most MAX_IN_FLIGHT questions to the service worker at a time, on-screen
  // tiles first. Sending hundreds at once let Chrome stop the idle service
  // worker mid-queue, which dropped every pending answer together.
  const MAX_IN_FLIGHT = 8;
  const waiting = { high: [], low: [] };
  let inFlight = 0;
  const resent = new Map(); // key -> resends after a dropped answer

  function request({ key, title, titleId, kind, year }, priority) {
    if (!needsRequest(key)) return;
    requested.add(key);
    stale.delete(key);
    waiting[priority === 'low' ? 'low' : 'high'].push({ key, title, titleId, kind, year, priority });
    drain();
  }

  function drain() {
    while (inFlight < MAX_IN_FLIGHT) {
      const job = waiting.high.shift() ?? waiting.low.shift();
      if (!job) return;
      inFlight++;
      ask(job).finally(() => {
        inFlight--;
        drain();
      });
    }
  }

  async function ask({ key, title, titleId, kind, year, priority }) {
    let data;
    try {
      data = await chrome.runtime.sendMessage({ type: 'csfd-rating', title, titleId, kind, year, priority });
    } catch {
      if (chrome.runtime?.id) {
        // The service worker was stopped and restarted; ask again shortly.
        // This is not the title's fault, so it does not count as an attempt.
        const retries = (resent.get(key) ?? 0) + 1;
        resent.set(key, retries);
        if (retries <= 5) {
          setTimeout(() => {
            waiting[priority === 'low' ? 'low' : 'high'].push({ key, title, titleId, kind, year, priority });
            drain();
          }, 1000);
          return;
        }
        data = { status: 'error', reason: 'rozšírenie neodpovedá' };
      } else {
        data = { status: 'error', reason: 'rozšírenie sa aktualizovalo, obnov stránku' };
      }
    }
    data ??= { status: 'error', reason: 'bez odpovede' };
    requested.delete(key);
    if (data.status === 'error' || data.status === 'verify') {
      attempts.set(key, (attempts.get(key) ?? 0) + 1);
      // Do not overwrite a rating we already show with a failed refresh.
      if (!known.has(key) || known.get(key).status === 'error' || known.get(key).status === 'verify') {
        known.set(key, data);
      }
    } else {
      known.set(key, data);
    }
    schedule();
  }

  function inViewport(el, margin = 200) {
    const r = el.getBoundingClientRect();
    return r.bottom > -margin && r.top < innerHeight + margin && r.right > -margin && r.left < innerWidth + margin;
  }

  // Tiles in rows load when they scroll into view; tiles of a grid page all
  // load (off-screen ones in the low lane), since sorting needs every rating.
  const visible = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting || !ready) continue;
        const lookup = tileLookup(entry.target);
        if (lookup) request(lookup, 'high');
      }
    },
    { rootMargin: '200px' }
  );

  const watched = new WeakSet();

  function scan() {
    if (!ready) return;
    const grid = findGrid();
    rowsHidden = 0;
    for (const container of document.querySelectorAll(TILE_SELECTOR)) {
      const lookup = tileLookup(container);
      if (!lookup) continue;
      const { key } = lookup;
      paint(container, lookup);
      if (!watched.has(container)) {
        watched.add(container);
        visible.observe(container);
      }
      const inGrid = !!grid?.grid.contains(container);
      if (!inGrid) {
        remember(container, key);
        hideRowTile(container, known.get(key));
      }
      if (inGrid && needsRequest(key)) {
        request(lookup, inViewport(container) ? 'high' : 'low');
      } else if (needsRequest(key) && inViewport(container, 0)) {
        // Netflix recycles tile nodes; the observer will not fire again for those.
        request(lookup, 'high');
      }
    }
    updateGrid(grid);
    updateChart(grid);
  }

  let pending = null;
  function schedule() {
    if (pending) return;
    pending = setTimeout(() => {
      pending = null;
      scan();
    }, 150);
  }

  // ---------- hiding below a threshold ----------

  // "Skryť pod" control: 60 / 65 / 70 / off, default 60. Films with a ČSFD
  // average under it, or with no average yet ("ČSFD ?"), are hidden, in rows
  // and in grids alike. Films still loading or not found stay visible, and so does
  // "Continue watching" (progress cards).
  const THRESHOLDS = [60, 65, 70, 0];

  function isHidden(tile, data) {
    if (!settings.hideBelow) return false;
    if (tile.matches('a[data-uia="progress-card"]')) return false;
    // "ČSFD ?" (film found, too few ratings for an average) counts as under.
    return data?.status === 'ok' && (data.rating == null || data.rating < settings.hideBelow);
  }

  function thresholdControl() {
    const group = document.createElement('div');
    group.className = 'ncsfd-bar__group';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Skryť filmy s hodnotením pod');
    const label = document.createElement('span');
    label.className = 'ncsfd-bar__label';
    label.textContent = 'Skryť pod';
    for (const value of THRESHOLDS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.hide = String(value);
      btn.textContent = value ? `${value} %` : 'vypnuté';
      btn.addEventListener('click', () => {
        settings.hideBelow = value;
        saveSettings();
        chartSig = '';
        scan();
      });
      group.appendChild(btn);
    }
    const wrap = document.createElement('div');
    wrap.className = 'ncsfd-bar__threshold';
    wrap.append(label, group);
    return wrap;
  }

  function syncControls(root) {
    root.querySelectorAll('[data-hide]').forEach((btn) =>
      btn.setAttribute('aria-pressed', String(+btn.dataset.hide === settings.hideBelow))
    );
    root.querySelectorAll('[data-sort]').forEach((btn) =>
      btn.setAttribute('aria-pressed', String(btn.dataset.sort === settings.sort))
    );
  }

  function stopNetflixHandlers(el) {
    // Keep Netflix's own key and click handlers out of our controls.
    for (const ev of ['keydown', 'keyup', 'mousedown', 'pointerdown', 'click', 'wheel']) {
      el.addEventListener(ev, (e) => e.stopPropagation());
    }
  }

  function saveSettings() {
    chrome.storage.local.set({ [SETTINGS_KEY]: { ...settings } });
  }

  // ---------- grid pages (search, My List): bar with sort + hide ----------

  // The search page is one CSS grid inside [data-uia="gallery"]. Sorting uses
  // CSS `order` on the grid items and hiding an attribute, so Netflix's React
  // keeps owning the nodes; nothing is moved in the DOM.
  function findGrid() {
    if (IS_HBO) return findHboGrid();
    const gallery = document.querySelector('[data-uia="gallery"]');
    const card = gallery?.querySelector(TILE_SELECTOR);
    if (!card) return null;
    let item = card;
    while (item.parentElement && item.parentElement !== gallery) {
      if (getComputedStyle(item.parentElement).display.includes('grid')) {
        return { gallery, grid: item.parentElement };
      }
      item = item.parentElement;
    }
    return null;
  }

  // HBO Max grids are flex tracks that wrap; its rows are tracks that do not.
  function findHboGrid() {
    for (const list of document.querySelectorAll('[data-testid="tileList"]')) {
      const grid = list.querySelector(TILE_SELECTOR)?.parentElement?.parentElement;
      if (grid && getComputedStyle(grid).flexWrap === 'wrap') {
        return { gallery: list.closest('section') ?? list, grid };
      }
    }
    return null;
  }

  let bar = null;

  function buildBar() {
    bar = document.createElement('div');
    bar.className = 'ncsfd-bar';
    bar.innerHTML = `
      <span class="ncsfd-bar__brand">ČSFD</span>
      <div class="ncsfd-bar__group" role="group" aria-label="Poradie">
        <button type="button" data-sort="netflix">${IS_HBO ? 'Poradie HBO Max' : 'Poradie Netflixu'}</button>
        <button type="button" data-sort="rating">Podľa hodnotenia</button>
      </div>
      <span class="ncsfd-bar__status" aria-live="polite"></span>`;
    bar.querySelector('.ncsfd-bar__group').after(thresholdControl());
    stopNetflixHandlers(bar);
    bar.querySelectorAll('[data-sort]').forEach((btn) =>
      btn.addEventListener('click', () => {
        settings.sort = btn.dataset.sort;
        saveSettings();
        scan();
      })
    );
  }

  // Groups in sorted mode: rated films by rating, then films still loading
  // (they move up once rated), then films without a ČSFD average.
  function sortGroup(data) {
    if (data?.status === 'ok' && data.rating != null) return 100 - data.rating;
    if (!data || data.status === 'error' || data.status === 'verify') return 200;
    return 300;
  }

  function updateGrid(found) {
    if (!found) {
      bar?.remove();
      return;
    }
    const { gallery, grid } = found;
    if (!bar) buildBar();
    if (bar.nextElementSibling !== gallery) gallery.parentElement.insertBefore(bar, gallery);
    const navHeight = document.querySelector(IS_HBO ? 'nav' : '[data-uia="navigation"]')?.getBoundingClientRect().height;
    const top = `${Math.round(navHeight || 0)}px`;
    if (navHeight && bar.style.top !== top) bar.style.top = top;

    let total = 0;
    let rated = 0;
    let loading = 0;
    let hidden = 0;
    for (const item of grid.children) {
      const tile = item.matches(TILE_SELECTOR) ? item : item.querySelector(TILE_SELECTOR);
      if (!tile) {
        // Sport and single videos on HBO Max have no rating: last when sorted.
        const last = settings.sort === 'rating' ? '400' : '';
        if (item.style.order !== last) item.style.order = last;
        continue;
      }
      total++;
      const data = known.get(tile.dataset.ncsfdKey);
      if (data?.status === 'ok' && data.rating != null) rated++;
      else if (!data || requested.has(tile.dataset.ncsfdKey)) loading++;

      const order = settings.sort === 'rating' ? String(sortGroup(data)) : '';
      if (item.style.order !== order) item.style.order = order;

      const hide = isHidden(tile, data);
      if (hide) hidden++;
      if (hide !== item.hasAttribute('data-ncsfd-hidden')) item.toggleAttribute('data-ncsfd-hidden', hide);
    }

    syncControls(bar);
    const parts = [`hodnotenia ${rated} / ${total}`];
    if (loading) parts.push(`načítavam ${loading}`);
    if (hidden) parts.push(`skrytých ${hidden}`);
    if (settings.sort === 'rating' && loading) parts.push('nenačítané sú zatiaľ na konci');
    bar.querySelector('.ncsfd-bar__status').textContent = parts.join(' · ');
  }

  // ---------- pages of rows (home, Movies, Shows): hide + page chart ----------

  // Netflix rows loop, keep hidden "peek" tiles on the left and fill in as you
  // page, so reordering them puts the best tiles off screen. Rows keep
  // Netflix's order; hiding works, because paging just shows the next tiles.
  const rowItems = new WeakMap();

  // The flex item of the row track that holds this tile.
  function rowItem(tile) {
    if (rowItems.has(tile)) return rowItems.get(tile);
    let item = tile;
    for (let i = 0; i < 6 && item.parentElement; i++) {
      const parent = item.parentElement;
      if (getComputedStyle(parent).display === 'flex' && parent.children.length > 3) break;
      item = parent;
    }
    rowItems.set(tile, item);
    return item;
  }

  let rowsHidden = 0;

  function hideRowTile(container, data) {
    const item = rowItem(container);
    const hide = isHidden(container, data);
    if (hide) rowsHidden++;
    if (hide !== item.hasAttribute('data-ncsfd-hidden')) item.toggleAttribute('data-ncsfd-hidden', hide);
  }

  // Titles seen on this page, newest data wins: key -> { title, href, img }.
  const seen = new Map();
  let seenPage = location.pathname + location.search;

  function remember(container, key) {
    const page = location.pathname + location.search;
    if (page !== seenPage) {
      seen.clear();
      seenPage = page;
    }
    const link = container.matches('a') ? container : container.querySelector('a[href]');
    const img = container.querySelector('img');
    const prev = seen.get(key);
    seen.set(key, {
      title: tileTitle(container),
      href: link?.getAttribute('href') || prev?.href || null,
      img: img?.currentSrc || img?.src || prev?.img || null
    });
  }

  let chart = null;
  let chartOpen = false;
  let chartSig = '';

  function buildChart() {
    chart = document.createElement('div');
    chart.className = 'ncsfd-chart';
    chart.innerHTML = `
      <div class="ncsfd-chart__dock">
        <span class="ncsfd-bar__brand">ČSFD</span>
        <button type="button" class="ncsfd-chart__toggle" aria-expanded="false">
          Rebríček <span class="ncsfd-chart__count"></span>
        </button>
      </div>
      <div class="ncsfd-chart__panel" hidden>
        <div class="ncsfd-chart__head">
          <strong>Najlepšie na tejto stránke</strong>
          <button type="button" class="ncsfd-chart__close" aria-label="Zavrieť rebríček">×</button>
        </div>
        <p class="ncsfd-chart__note"></p>
        <ol class="ncsfd-chart__list"></ol>
      </div>`;
    chart.querySelector('.ncsfd-chart__dock .ncsfd-bar__brand').after(thresholdControl());
    stopNetflixHandlers(chart);
    const setOpen = (open) => {
      chartOpen = open;
      chart.querySelector('.ncsfd-chart__panel').hidden = !open;
      chart.querySelector('.ncsfd-chart__toggle').setAttribute('aria-expanded', String(open));
      chartSig = '';
      scan();
    };
    chart.querySelector('.ncsfd-chart__toggle').addEventListener('click', () => setOpen(!chartOpen));
    chart.querySelector('.ncsfd-chart__close').addEventListener('click', () => setOpen(false));
    const list = chart.querySelector('.ncsfd-chart__list');
    list.addEventListener('click', (e) => {
      const li = e.target.closest('li[data-key]');
      if (!li) return;
      // Let Netflix open its own detail if the tile is still on the page.
      const tile = document.querySelector(`[data-ncsfd-key="${CSS.escape(li.dataset.key)}"]`);
      if (tile) tile.click();
      else if (li.dataset.href) location.assign(li.dataset.href);
    });
    list.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('li[data-key]')) {
        e.preventDefault();
        e.target.click();
      }
    });
    document.body.appendChild(chart);
  }

  function updateChart(grid) {
    // Grid pages have the bar; the dock and chart are for pages made of rows.
    if (grid || !seen.size) {
      chart?.remove();
      chart = null;
      chartOpen = false;
      return;
    }
    if (!chart) buildChart();
    if (!chart.isConnected) document.body.appendChild(chart);
    syncControls(chart);

    const entries = [...seen.entries()].map(([key, info]) => ({ key, ...info, data: known.get(key) }));
    const rated = entries
      .filter((e) => e.data?.status === 'ok' && e.data.rating != null)
      .filter((e) => !settings.hideBelow || e.data.rating >= settings.hideBelow)
      .sort((a, b) => b.data.rating - a.data.rating || (b.data.votes ?? 0) - (a.data.votes ?? 0));
    const loading = entries.filter((e) => !e.data || requested.has(e.key)).length;
    chart.querySelector('.ncsfd-chart__count').textContent = `(${rated.length})`;
    chart.querySelector('.ncsfd-chart__dock').title = rowsHidden
      ? `V riadkoch je skrytých ${rowsHidden} dlaždíc pod ${settings.hideBelow} %`
      : '';
    if (!chartOpen) return;

    const sig = `${settings.hideBelow}|${loading}|${rated.map((e) => e.key + e.data.rating).join(',')}`;
    if (sig === chartSig) return;
    chartSig = sig;

    chart.querySelector('.ncsfd-chart__note').textContent =
      `Zo ${entries.length} titulov, ktoré sa na stránke doteraz načítali` +
      (loading ? ` (${loading} sa ešte načítava)` : '') +
      '. Ďalšie pribudnú, keď zoscrolluješ alebo posunieš riadky.';
    list().replaceChildren(
      ...rated.map((e) => {
        const li = document.createElement('li');
        li.dataset.key = e.key;
        if (e.href) li.dataset.href = e.href;
        li.tabIndex = 0;
        li.title = `${e.title} – ČSFD: ${e.data.title}${e.data.year ? ` (${e.data.year})` : ''}`;
        if (e.img) {
          const img = document.createElement('img');
          img.src = e.img;
          img.alt = '';
          img.loading = 'lazy';
          li.appendChild(img);
        }
        const name = document.createElement('span');
        name.className = 'ncsfd-chart__name';
        name.textContent = e.title;
        const rating = document.createElement('span');
        rating.className = `ncsfd-badge ncsfd-badge--${e.data.color}${e.data.confident ? '' : ' ncsfd-badge--guess'}`;
        rating.textContent = `${e.data.confident ? '' : '~'}${e.data.rating} %`;
        li.append(name, rating);
        return li;
      })
    );
    if (!rated.length) {
      const li = document.createElement('li');
      li.className = 'ncsfd-chart__empty';
      li.textContent = loading ? 'Načítavam hodnotenia…' : 'Nič nespĺňa zvolenú hranicu.';
      list().appendChild(li);
    }

    function list() {
      return chart.querySelector('.ncsfd-chart__list');
    }
  }

  // ---------- start ----------

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    let touched = false;
    for (const [key, change] of Object.entries(changes)) {
      if (key === YEARS_KEY) {
        for (const [id, year] of Object.entries(change.newValue ?? {})) years.set(id, year);
      }
      if (key.startsWith('v2:') && change.newValue?.data) {
        known.set(key, change.newValue.data);
        stale.delete(key);
        touched = true;
      }
    }
    if (touched) schedule();
  });

  new MutationObserver(schedule).observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['href', 'aria-label']
  });

  chrome.storage.local.get(null).then((all) => {
    const now = Date.now();
    for (const [key, entry] of Object.entries(all)) {
      if (key === YEARS_KEY) {
        for (const [id, year] of Object.entries(entry ?? {})) years.set(id, year);
      } else if (key === SETTINGS_KEY) {
        if (entry?.sort) settings.sort = entry.sort;
        if (THRESHOLDS.includes(entry?.hideBelow)) settings.hideBelow = entry.hideBelow;
      }
      else if (key.startsWith('v2:') && entry?.data) {
        known.set(key, entry.data);
        if (entry.expires <= now || entry.match !== globalThis.ncsfdMatchVersion) stale.add(key);
      }
    }
    ready = true;
    scan();
  });
})();
