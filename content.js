(() => {
  'use strict';

  if (window.__GEMINI_BATCH_DELETE_LOADED__) {
    return;
  }
  window.__GEMINI_BATCH_DELETE_LOADED__ = true;

  // ---------------------------------------------------------------------------
  // Constants & Selectors
  // ---------------------------------------------------------------------------

  const IDS = {
    triggerWrap: 'gbd-sidebar-trigger-wrap',
    triggerBtn: 'gbd-sidebar-trigger',
    toolbar: 'gbd-toolbar',
    confirmOverlay: 'gbd-confirm-overlay',
    toast: 'gbd-toast',
  };

  const MAIN_AREA =
    'bard-sidenav-content, mat-sidenav-content, declared-route-island-page, [data-chat-island-root], [data-test-id="chat-container"], [data-chat-container], chat-window';
  const NAV = 'bard-sidenav, [data-test-id="side-nav"], sidenav-island-host, mat-sidenav';
  const LIST = 'conversations-list, .chat-history-list, .conversation-items-container';
  const SIDEBAR = NAV + ', ' + LIST;
  const CONVERSATION = '[data-test-id="conversation"]';
  const EXPLICIT_CANDIDATE = CONVERSATION + ', gem-nav-list-item[data-conversation-id]';
  const FALLBACK_CANDIDATE = 'a[href*="/app/"], a[href*="/gem/"]';
  const CANDIDATE = EXPLICIT_CANDIDATE + ', ' + FALLBACK_CANDIDATE;
  const TOGGLE = 'button[data-test-id="side-nav-menu-button"], button[data-test-id="side-nav-close-button"]';
  const OWN_UI = '#gbd-toolbar, #gbd-confirm-overlay, #gbd-sidebar-trigger-wrap, #gbd-toast, .gbd-checkbox-wrap';

  const DELETE_ICON_NAMES = new Set(['delete', 'delete_outline', 'delete_forever']);
  const DELETE_LABEL_RE =
    /^(delete|删除|刪除|削除|삭제|eliminar|supprimer|löschen|elimina|excluir|удалить)$/i;
  const DELETE_CHAT_RE =
    /删除(?:此|该|这条|这个|这段|该条)?(?:对话|聊天|会话)|刪除(?:此|這個|這段)?(?:對話|聊天)|delete (?:this |the )?(?:chat|conversation)\b|(?:チャット|会話).*削除|(?:채팅|대화).*삭제|(?:eliminar|supprimer|elimina|excluir|удалить).*(?:chat|convers|discussion|диалог)|(?:chat|unterhaltung).*löschen/i;
  const CANCEL_LABEL_RE =
    /^(cancel|取消|キャンセル|취소|cancelar|annuler|abbrechen|annulla|отмена|close|关闭)$/i;

  const TIMING = {
    observerDebounceMs: 120,
    actionsBtnTimeoutMs: 1000,
    menuTimeoutMs: 2500,
    confirmTimeoutMs: 2500,
    removalTimeoutMs: 5000,
    betweenItemsDelayMs: 260,
    pollIntervalMs: 50,
  };

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  const state = {
    selectMode: false,
    isDeleting: false,
    controller: null,
    confirming: false,
    selectedKeys: new Set(),
    lastToggledKey: null,
    toastTimer: null,
    syncTimer: null,
    progress: null,
  };

  // ---------------------------------------------------------------------------
  // Utilities
  // ---------------------------------------------------------------------------

  function sleep(ms, signal) {
    if (signal?.aborted) {
      return Promise.reject(signal.reason || new DOMException('Aborted', 'AbortError'));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      function onAbort() {
        clearTimeout(timer);
        reject(signal.reason || new DOMException('Aborted', 'AbortError'));
      }
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  function setText(el, value) {
    if (el.textContent !== value) el.textContent = value;
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected || el.closest('[hidden]')) return false;
    if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function isButtonEnabled(btn) {
    if (!btn || !btn.isConnected) return false;
    if (btn.disabled) return false;
    if (btn.getAttribute('aria-disabled') === 'true') return false;
    return true;
  }

  async function waitFor(predicate, timeoutMs, signal) {
    const deadline = Date.now() + timeoutMs;
    do {
      signal?.throwIfAborted();
      const result = predicate();
      if (result) return result;
      await sleep(TIMING.pollIntervalMs, signal);
    } while (Date.now() < deadline);
    signal?.throwIfAborted();
    return null;
  }

  function getCleanTextWithoutIcons(el) {
    if (!el) return '';
    const clone = el.cloneNode(true);
    clone
      .querySelectorAll(
        'mat-icon, svg, [aria-hidden="true"], .gbd-checkbox-wrap, .google-symbols, .google-material-icons, .material-icons, .material-icons-outlined, .material-symbols-outlined, .material-symbols-rounded'
      )
      .forEach((n) => {
        n.remove();
      });
    return (clone.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function syncTheme() {
    const root = document.documentElement;
    const islandRoot = document.querySelector('[data-root-style]');
    const islandTheme = islandRoot?.getAttribute('data-root-style');
    const surfaces = [document.body, root];
    let theme = islandTheme === 'dark' || islandTheme === 'light' ? islandTheme : undefined;
    for (const el of surfaces) {
      if (theme) break;
      if (el.classList.contains('dark-theme') || el.dataset.theme === 'dark') theme = 'dark';
      else if (el.classList.contains('light-theme') || el.dataset.theme === 'light') theme = 'light';
    }
    for (const el of surfaces) {
      if (theme) break;
      const bg = getComputedStyle(el).backgroundColor;
      const match = bg.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/);
      if (!match || Number(match[4]) === 0) continue;
      const [, r, g, b] = match;
      theme = 0.299 * r + 0.587 * g + 0.114 * b < 128 ? 'dark' : 'light';
    }
    theme ||= matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    if (root.dataset.gbdTheme !== theme) root.dataset.gbdTheme = theme;
  }

  function createSvgIcon(pathD, size = 16) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', pathD);
    svg.appendChild(path);
    return svg;
  }

  const ICONS = {
    checklist:
      'M22 7h-9v2h9V7zm0 8h-9v2h9v-2zM5.54 11 2 7.46l1.41-1.41 2.12 2.12 4.24-4.24 1.41 1.41L5.54 11zm0 8L2 15.46l1.41-1.41 2.12 2.12 4.24-4.24 1.41 1.41L5.54 19z',
    trash:
      'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z',
    close:
      'M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12 19 6.41z',
    stop: 'M6 6h12v12H6z',
  };

  // ---------------------------------------------------------------------------
  // Conversation Discovery & Identity
  // ---------------------------------------------------------------------------

  const RESERVED_APP_SLUGS = new Set(['download', 'settings', 'extensions', 'gems', 'updates', 'faq']);

  function normalizeId(value) {
    const id = value?.replace(/^c_/, '');
    if (!id || RESERVED_APP_SLUGS.has(id.toLowerCase())) return null;
    return /^[a-zA-Z0-9_-]{4,}$/.test(id) ? id : null;
  }

  function decodeJslogIds(jslog) {
    if (!jslog) return [];
    const found = [];
    for (const m of jslog.matchAll(/\bc_([\w-]{6,})(?![\w-])/g)) {
      const id = normalizeId(m[1]);
      if (id) found.push(id);
    }
    for (const m of jslog.matchAll(/BardVeMetadataKey:([A-Za-z0-9+/=_-]+)/g)) {
      try {
        const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
        const decoded = atob(b64);
        for (const dm of decoded.matchAll(/\bc_([\w-]{6,})(?![\w-])/g)) {
          const id = normalizeId(dm[1]);
          if (id) found.push(id);
        }
      } catch {
        // Ignore non-base64 jslog metadata.
      }
    }
    return found;
  }

  function routeId(href) {
    let url;
    try {
      url = new URL(href, location.href);
    } catch {
      return null;
    }
    if (url.origin !== location.origin) return null;
    const match = url.pathname.match(/^\/(?:u\/\d+\/)?(?:app|gem\/[^/]+)\/([\w-]+)\/?$/);
    return normalizeId(match?.[1]);
  }

  function getConversationKey(convEl, row) {
    // Each independent source must identify the same conversation.
    const ids = new Set();
    const nodes = new Set([row, convEl, ...row.querySelectorAll('a[href], [data-conversation-id]')]);
    for (const el of nodes) {
      if (el.matches('a[href]')) {
        const rid = routeId(el.href);
        if (rid) ids.add(rid);
      }
      if (el.hasAttribute('data-conversation-id')) {
        const did = normalizeId(el.dataset.conversationId);
        if (did) ids.add(did);
      }
      for (const jid of decodeJslogIds(el.getAttribute('jslog') || '')) {
        ids.add(jid);
      }
    }
    return ids.size === 1 ? [...ids][0] : null;
  }

  function isReasonableRowBox(el) {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 40 && rect.width <= 600 && rect.height >= 16 && rect.height <= 140;
  }

  function resolveSingleRowContainer(convEl) {
    let row = convEl;
    for (let depth = 0; depth < 4; depth++) {
      const parent = row.parentElement;
      if (!parent || parent.matches(MAIN_AREA) || parent.querySelector(MAIN_AREA)) break;
      if (parent.matches(SIDEBAR) && !parent.matches('.conversation-items-container')) break;
      if (parent.querySelector('conversations-list, .chat-history-list')) break;
      const rect = parent.getBoundingClientRect();
      if (rect.width > 600 || rect.height > 140) break;
      const candidates = parent.querySelectorAll(CANDIDATE);
      if (Array.from(candidates).some((el) => !el.contains(convEl) && !convEl.contains(el))) break;
      if (parent.matches('.conversation-items-container, li, conversation-item, gem-nav-list-item, [data-test-id="conversation-item"]') ||
          parent.querySelector('button[data-test-id="actions-menu-button"], button[aria-haspopup="menu"]')) {
        return parent;
      }
      row = parent;
    }
    return convEl;
  }

  function getConversationTitle(convEl, row) {
    const titleEl =
      convEl.querySelector('.conversation-title, [data-test-id="conversation-title"]') || convEl;
    const text = getCleanTextWithoutIcons(titleEl) || getCleanTextWithoutIcons(row);
    return text || '未命名对话';
  }

  function getVisibleConversations(includeHidden = false) {
    const items = new Map();
    const explicitNodes = Array.from(document.querySelectorAll(`:is(${SIDEBAR}) :is(${EXPLICIT_CANDIDATE})`))
      .filter((el) => !el.closest(MAIN_AREA));
    const sourceNodes = explicitNodes.length > 0
      ? explicitNodes
      : Array.from(document.querySelectorAll(`:is(${LIST}) :is(${FALLBACK_CANDIDATE})`))
          .filter((el) => !el.closest(MAIN_AREA));

    for (const el of sourceNodes) {
      if (el.closest(MAIN_AREA) || el.closest('[data-test-id="new-chat-button"]')) continue;
      if (!includeHidden && !isElementVisible(el)) continue;
      const convEl = el.closest(CONVERSATION) || el.querySelector(CONVERSATION) || el;
      if (convEl.closest(MAIN_AREA)) continue;
      if (!includeHidden && (!isElementVisible(convEl) || !isReasonableRowBox(convEl))) continue;
      const row = resolveSingleRowContainer(convEl);
      if (row.closest(MAIN_AREA) || (!includeHidden && !isReasonableRowBox(row))) continue;
      const key = getConversationKey(convEl, row);
      if (key && !items.has(key)) items.set(key, { key, row, convEl });
    }
    return [...items.values()];
  }

  // ---------------------------------------------------------------------------
  // Sidebar Trigger Button
  // ---------------------------------------------------------------------------

  function ensureSidebarTrigger() {
    const existing = document.getElementById(IDS.triggerWrap);
    const list = Array.from(document.querySelectorAll('conversations-list, .chat-history-list'))
      .find((el) => isElementVisible(el) && !el.closest(MAIN_AREA));
    const firstRow = getVisibleConversations()[0]?.row;
    const convNav = firstRow?.parentElement?.matches('nav') ? firstRow.parentElement : null;
    const insertBeforeNode = list || convNav || firstRow;
    if (!insertBeforeNode || !insertBeforeNode.parentElement) return;
    const anchorParent = insertBeforeNode.parentElement;
    if (existing) {
      if (existing.nextElementSibling !== insertBeforeNode) anchorParent.insertBefore(existing, insertBeforeNode);
      updateTriggerVisualState();
      return;
    }

    const wrap = document.createElement('div');
    wrap.id = IDS.triggerWrap;
    wrap.className = 'gbd-trigger-wrap';

    const btn = document.createElement('button');
    btn.id = IDS.triggerBtn;
    btn.type = 'button';
    btn.className = 'gbd-trigger-btn';
    btn.title = '多选并批量删除历史对话';

    const icon = createSvgIcon(ICONS.checklist, 15);
    const label = document.createElement('span');
    label.className = 'gbd-trigger-label';
    label.textContent = '批量删除';

    btn.appendChild(icon);
    btn.appendChild(label);
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleSelectMode();
    });

    wrap.appendChild(btn);
    anchorParent.insertBefore(wrap, insertBeforeNode);
    updateTriggerVisualState();
  }

  function updateTriggerVisualState() {
    const btn = document.getElementById(IDS.triggerBtn);
    if (!btn) return;
    btn.classList.toggle('gbd-active', state.selectMode);
    const label = btn.querySelector('.gbd-trigger-label');
    if (label) {
      setText(label, state.isDeleting ? '停止删除' : state.selectMode ? '退出批量删除' : '批量删除');
    }
  }

  function tryExpandSidebarIfCollapsed() {
    if (getVisibleConversations().length > 0) return;
    const menuBtn = document.querySelector(TOGGLE);
    if (menuBtn?.getAttribute('aria-expanded') === 'false' &&
        isElementVisible(menuBtn) && isButtonEnabled(menuBtn)) {
      menuBtn.click();
    }
  }

  // ---------------------------------------------------------------------------
  // Selection Mode & Checkboxes
  // ---------------------------------------------------------------------------

  function syncCheckboxesAndRows() {
    ensureSidebarTrigger();
    if (!state.selectMode) return;

    const items = getVisibleConversations();
    const active = new Set(items.map((item) => item.row));
    for (const row of document.querySelectorAll('.gbd-row')) {
      if (!active.has(row)) cleanupRow(row);
    }

    for (const { key, row, convEl } of items) {
      if (!row.classList.contains('gbd-row')) row.classList.add('gbd-row');
      if (!convEl.classList.contains('gbd-conv-target')) convEl.classList.add('gbd-conv-target');

      let checkboxWrap = convEl.querySelector(':scope > .gbd-checkbox-wrap');
      if (!checkboxWrap) {
        checkboxWrap = document.createElement('span');
        checkboxWrap.className = 'gbd-checkbox-wrap';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = 'gbd-checkbox';
        checkbox.tabIndex = 0;

        checkboxWrap.appendChild(checkbox);
        convEl.prepend(checkboxWrap);
      }

      const checkbox = checkboxWrap.querySelector('.gbd-checkbox');
      const isSelected = state.selectedKeys.has(key);
      if (checkbox) {
        const label = '选择 ' + getConversationTitle(convEl, row);
        if (checkbox.getAttribute('aria-label') !== label) checkbox.setAttribute('aria-label', label);
        checkbox.checked = isSelected;
        checkbox.disabled = state.isDeleting;
      }
      row.classList.toggle('gbd-selected', isSelected);
    }

    renderToolbar(items);
  }

  function cleanupRow(row) {
    row.querySelectorAll('.gbd-checkbox-wrap').forEach((el) => el.remove());
    row.classList.remove('gbd-row', 'gbd-selected', 'gbd-deleting', 'gbd-conv-target');
    row.querySelectorAll('.gbd-conv-target').forEach((el) => el.classList.remove('gbd-conv-target'));
  }

  function cleanupInjectedCheckboxes() {
    document.querySelectorAll('.gbd-row').forEach(cleanupRow);
    document.querySelectorAll('[data-gbd-key]').forEach((el) => el.removeAttribute('data-gbd-key'));
  }

  function enterSelectMode() {
    if (state.selectMode) return;
    syncTheme();
    tryExpandSidebarIfCollapsed();

    state.selectMode = true;
    state.selectedKeys.clear();
    state.lastToggledKey = null;
    document.documentElement.classList.add('gbd-select-mode');

    updateTriggerVisualState();
    mountToolbar();
    syncCheckboxesAndRows();

    // If sidebar was just expanded, re-sync shortly after animation finishes.
    setTimeout(() => {
      if (state.selectMode) syncCheckboxesAndRows();
    }, 350);
  }

  function exitSelectMode() {
    if (!state.selectMode) return;
    if (state.isDeleting) {
      requestStop();
      return;
    }

    state.selectMode = false;
    state.selectedKeys.clear();
    state.lastToggledKey = null;
    document.documentElement.classList.remove('gbd-select-mode');

    closeConfirmDialog();
    unmountToolbar();
    cleanupInjectedCheckboxes();
    updateTriggerVisualState();
  }

  function toggleSelectMode() {
    if (state.selectMode) {
      exitSelectMode();
    } else {
      enterSelectMode();
    }
  }

  function handleRowToggle(key, shiftKey) {
    if (state.isDeleting || state.confirming) return;
    const items = getVisibleConversations();
    const currentIndex = items.findIndex((item) => item.key === key);
    if (currentIndex === -1) return;

    const shouldSelect = !state.selectedKeys.has(key);

    if (shiftKey && state.lastToggledKey) {
      const lastIndex = items.findIndex((item) => item.key === state.lastToggledKey);
      if (lastIndex !== -1) {
        const start = Math.min(lastIndex, currentIndex);
        const end = Math.max(lastIndex, currentIndex);
        for (let i = start; i <= end; i++) {
          if (shouldSelect) {
            state.selectedKeys.add(items[i].key);
          } else {
            state.selectedKeys.delete(items[i].key);
          }
        }
        state.lastToggledKey = key;
        syncCheckboxesAndRows();
        return;
      }
    }

    if (shouldSelect) {
      state.selectedKeys.add(key);
    } else {
      state.selectedKeys.delete(key);
    }
    state.lastToggledKey = key;
    syncCheckboxesAndRows();
  }

  function selectAllVisible() {
    if (state.isDeleting || state.confirming) return;
    const items = getVisibleConversations();
    if (!items.length || items.every((item) => state.selectedKeys.has(item.key))) {
      state.selectedKeys.clear();
    } else {
      for (const item of items) {
        state.selectedKeys.add(item.key);
      }
    }
    state.lastToggledKey = null;
    syncCheckboxesAndRows();
  }

  function requestStop() {
    if (!state.isDeleting) return;
    state.controller.abort();
    renderToolbar();
  }

  function intercept(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function onDocumentClickCapture(event) {
    if (!state.selectMode || !(event.target instanceof Element)) return;
    const target = event.target;
    if (target.closest(`#${IDS.toolbar}, #${IDS.confirmOverlay}, #${IDS.triggerWrap}`)) return;
    if (state.isDeleting) {
      if (event.isTrusted && target.closest(SIDEBAR + ', ' + TOGGLE)) intercept(event);
      return;
    }
    if (event.type !== 'click' && event.type !== 'auxclick') return;
    const row = target.closest('.gbd-row');
    if (!row) return;
    intercept(event);
    if (state.confirming) return;
    const item = getVisibleConversations().find((entry) => entry.row === row);
    if (item) handleRowToggle(item.key, event.shiftKey);
    // A cancelled native checkbox click restores its old checked value.
    if (target.matches('.gbd-checkbox')) scheduleSync();
  }

  function onDocumentKeyDown(event) {
    if (!state.selectMode || event.isComposing) return;
    if (event.key === 'Escape') {
      intercept(event);
      if (event.repeat) return;
      if (state.confirming) closeConfirmDialog();
      else if (state.isDeleting) requestStop();
      else exitSelectMode();
      return;
    }
    if (!(event.target instanceof Element) || ![' ', 'Enter'].includes(event.key)) return;
    if (state.isDeleting && event.isTrusted && event.target.closest(SIDEBAR + ', ' + TOGGLE) &&
        !event.target.closest('#' + IDS.triggerWrap)) {
      intercept(event);
      return;
    }
    const row = event.target.closest('.gbd-row');
    if (!row || state.confirming || state.isDeleting) return;
    intercept(event);
    if (event.repeat) return;
    const item = getVisibleConversations().find((entry) => entry.row === row);
    if (item) handleRowToggle(item.key, event.shiftKey);
  }

  // ---------------------------------------------------------------------------
  // Floating Action Toolbar, Confirm Modal & Toast
  // ---------------------------------------------------------------------------

  function mountToolbar() {
    if (document.getElementById(IDS.toolbar)) return;

    const bar = document.createElement('div');
    bar.id = IDS.toolbar;
    bar.className = 'gbd-toolbar';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Gemini 批量删除工具栏');

    bar.innerHTML = `
      <div class="gbd-toolbar-main">
        <div class="gbd-toolbar-info">
          <span class="gbd-count" data-gbd="count">已选 0 条</span>
          <span class="gbd-hint" data-gbd="hint">点击对话多选 · 支持 Shift 区间选择</span>
        </div>
        <div class="gbd-toolbar-actions" data-gbd="actions">
          <button type="button" class="gbd-btn gbd-btn-ghost" data-gbd="select-all">全选</button>
          <button type="button" class="gbd-btn gbd-btn-danger" data-gbd="delete" disabled>
            <span data-gbd="delete-label">删除所选</span>
          </button>
          <button type="button" class="gbd-btn gbd-btn-icon" data-gbd="exit" title="退出批量删除 (Esc)" aria-label="退出批量删除"></button>
        </div>
      </div>
      <div class="gbd-progress-wrap" data-gbd="progress-wrap" hidden>
        <div class="gbd-progress-head">
          <span class="gbd-progress-text" data-gbd="progress-text">正在准备删除…</span>
          <button type="button" class="gbd-btn gbd-btn-stop" data-gbd="stop">
            <span data-gbd="stop-label">停止</span>
          </button>
        </div>
        <div class="gbd-progress-track" role="progressbar" aria-label="批量删除进度" aria-valuemin="0" aria-valuenow="0">
          <div class="gbd-progress-fill" data-gbd="progress-fill"></div>
        </div>
      </div>
    `;

    const exitBtn = bar.querySelector('[data-gbd="exit"]');
    exitBtn.appendChild(createSvgIcon(ICONS.close, 18));

    const deleteBtn = bar.querySelector('[data-gbd="delete"]');
    deleteBtn.prepend(createSvgIcon(ICONS.trash, 15));

    const stopBtn = bar.querySelector('[data-gbd="stop"]');
    stopBtn.prepend(createSvgIcon(ICONS.stop, 13));

    bar.querySelector('[data-gbd="select-all"]').addEventListener('click', () => {
      if (!state.isDeleting) selectAllVisible();
    });

    deleteBtn.addEventListener('click', () => {
      if (!state.isDeleting && state.selectedKeys.size > 0) {
        openConfirmDialog();
      }
    });

    exitBtn.addEventListener('click', () => {
      exitSelectMode();
    });

    stopBtn.addEventListener('click', requestStop);

    document.body.appendChild(bar);
  }

  function unmountToolbar() {
    document.getElementById(IDS.toolbar)?.remove();
  }

  function renderToolbar(items) {
    const bar = document.getElementById(IDS.toolbar);
    if (!bar) return;

    const mainEl = bar.querySelector('.gbd-toolbar-main');
    const progressWrap = bar.querySelector('[data-gbd="progress-wrap"]');
    const countEl = bar.querySelector('[data-gbd="count"]');
    const hintEl = bar.querySelector('[data-gbd="hint"]');
    const selectAllBtn = bar.querySelector('[data-gbd="select-all"]');
    const deleteBtn = bar.querySelector('[data-gbd="delete"]');

    if (state.isDeleting) {
      mainEl.hidden = true;
      progressWrap.hidden = false;

      const { completed, total, currentTitle } = state.progress;
      const stopping = state.controller.signal.aborted;
      const progressText = bar.querySelector('[data-gbd="progress-text"]');
      setText(progressText, `已处理 ${completed} / ${total}${currentTitle ? ' · ' + currentTitle : ''}`);
      const track = bar.querySelector('[role="progressbar"]');
      track.setAttribute('aria-valuemax', total);
      track.setAttribute('aria-valuenow', completed);
      bar.querySelector('[data-gbd="progress-fill"]').style.width = `${100 * completed / total}%`;
      bar.querySelector('[data-gbd="stop"]').disabled = stopping;
      setText(bar.querySelector('[data-gbd="stop-label"]'), stopping ? '正在停止…' : '停止');
      return;
    }

    mainEl.hidden = false;
    progressWrap.hidden = true;
    const selected = state.selectedKeys.size;
    const visibleSelected = items.filter((item) => state.selectedKeys.has(item.key)).length;
    const hidden = selected - visibleSelected;
    setText(countEl, `已选 ${selected} 条 · 可选 ${items.length} 条`);
    setText(hintEl, hidden ? `${hidden} 条暂不可见，请展开或滚动恢复` :
      items.length ? '点击或空格勾选 · Shift 区间选择' : '请展开侧栏或等待可识别的对话');
    selectAllBtn.disabled = !items.length && !selected;
    setText(selectAllBtn, selected && visibleSelected === items.length ? '取消全选' : '全选');
    deleteBtn.disabled = !selected || !!hidden;
    setText(bar.querySelector('[data-gbd="delete-label"]'), selected ? `删除所选 (${selected})` : '删除所选');
  }

  function openConfirmDialog() {
    if (state.confirming || state.isDeleting || !state.selectMode) return;
    const path = location.pathname;
    const current = routeId(location.href);
    const confirmedTargets = Object.freeze(getVisibleConversations()
      .filter(({ key }) => state.selectedKeys.has(key))
      .map(({ key, convEl, row }) => Object.freeze({ key, title: getConversationTitle(convEl, row) }))
      .sort((a, b) => Number(a.key === current) - Number(b.key === current)));
    const count = confirmedTargets.length;
    if (!count || count !== state.selectedKeys.size) {
      syncCheckboxesAndRows();
      showToast('所选对话已变化，请核对后重试', 'warn');
      return;
    }

    const previousFocus = document.activeElement;
    const overlay = document.createElement('dialog');
    overlay.id = IDS.confirmOverlay;
    overlay.className = 'gbd-modal-backdrop';
    overlay.setAttribute('aria-labelledby', 'gbd-confirm-title');

    overlay.innerHTML = `
      <div class="gbd-modal">
        <h3 id="gbd-confirm-title" class="gbd-modal-title">确认永久删除 ${count} 条对话？</h3>
        <p class="gbd-modal-desc">
          将通过 Gemini 逐条删除所选对话，无法撤销。停止可取消尚未提交的删除。
        </p>
        <div class="gbd-modal-actions">
          <button type="button" autofocus class="gbd-btn gbd-btn-ghost" data-gbd="modal-cancel">取消</button>
          <button type="button" class="gbd-btn gbd-btn-danger" data-gbd="modal-confirm">确认删除 (${count})</button>
        </div>
      </div>
    `;

    overlay.addEventListener('cancel', (event) => {
      event.preventDefault();
      closeConfirmDialog();
    });
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay || event.target.closest('[data-gbd="modal-cancel"]')) closeConfirmDialog();
    });
    overlay.querySelector('[data-gbd="modal-confirm"]').addEventListener('click', () => {
      if (!overlay.open || !state.confirming) return;
      closeConfirmDialog();
      if (location.pathname !== path) {
        showToast('页面已切换，请重新确认', 'warn');
        return;
      }
      runBatchDelete(confirmedTargets);
    });
    overlay.addEventListener('close', () => {
      if (overlay.isConnected) closeConfirmDialog();
      if (previousFocus?.isConnected && !state.isDeleting && !state.confirming) previousFocus.focus();
    }, { once: true });
    document.body.appendChild(overlay);
    state.confirming = true;
    try {
      overlay.showModal();
      overlay.querySelector('[data-gbd="modal-cancel"]').focus();
    } catch {
      closeConfirmDialog();
      showToast('无法打开确认框，请重试', 'warn');
    }
  }

  function closeConfirmDialog() {
    const dialog = document.getElementById(IDS.confirmOverlay);
    state.confirming = false;
    dialog?.close();
    dialog?.remove();
    if (state.selectMode) scheduleSync();
  }

  function showToast(message, variant = 'info') {
    if (state.toastTimer) {
      clearTimeout(state.toastTimer);
      state.toastTimer = null;
    }

    let toast = document.getElementById(IDS.toast);
    if (!toast) {
      toast = document.createElement('div');
      toast.id = IDS.toast;
      toast.className = 'gbd-toast';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      document.body.appendChild(toast);
    }

    toast.textContent = message;
    toast.dataset.variant = variant;
    toast.classList.add('gbd-toast-visible');

    state.toastTimer = setTimeout(() => {
      toast.classList.remove('gbd-toast-visible');
    }, 3600);
  }

  // ---------------------------------------------------------------------------
  // Automated Single-Conversation Deletion Engine
  // ---------------------------------------------------------------------------

  function simulateHover(el) {
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const opts = {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + Math.min(20, rect.width / 2),
      clientY: rect.top + rect.height / 2,
    };
    el.dispatchEvent(new PointerEvent('pointerenter', { ...opts, bubbles: false }));
    el.dispatchEvent(new PointerEvent('pointerover', opts));
    el.dispatchEvent(new MouseEvent('mouseenter', { ...opts, bubbles: false }));
    el.dispatchEvent(new MouseEvent('mouseover', opts));
    el.dispatchEvent(new MouseEvent('mousemove', opts));
  }

  function findActionsMenuButton(row) {
    if (!row || !row.isConnected) return null;

    const prioritySelectors = [
      'button[data-test-id="actions-menu-button"]',
      '.conversation-actions-container button',
      'button[aria-haspopup="menu"]',
      'button[aria-label*="More" i]',
      'button[aria-label*="Option" i]',
      'button[aria-label*="更多"]',
      'button[aria-label*="选项"]',
      'button[aria-label*="操作"]',
    ];

    for (const sel of prioritySelectors) {
      const buttons = Array.from(row.querySelectorAll(sel)).filter(isButtonEnabled);
      if (buttons.length) return buttons.length === 1 ? buttons[0] : null;
    }

    // Fallback: look for any button inside the row with a more_vert / more_horiz icon.
    const buttons = Array.from(row.querySelectorAll('button'));
    const more = buttons.filter((btn) => {
      if (!isButtonEnabled(btn)) return false;
      const icon = btn.querySelector('mat-icon');
      const iconName = (
        icon?.getAttribute('fonticon') ||
        icon?.getAttribute('data-mat-icon-name') ||
        icon?.textContent ||
        ''
      )
        .trim()
        .toLowerCase();
      return iconName === 'more_vert' || iconName === 'more_horiz';
    });
    return more.length === 1 ? more[0] : null;
  }

  const PORTAL = '[data-base-ui-portal], .cdk-overlay-pane, .cdk-overlay-container, message-dialog';
  const MENU =
    '[role="menu"], .mat-mdc-menu-panel, .mat-menu-panel, .cdk-overlay-pane:has([role="menuitem"], [data-test-id="delete-button"])';
  const DIALOG =
    '[role="dialog"], [role="alertdialog"], mat-dialog-container, message-dialog, dialog[open], .cdk-overlay-pane:has([data-test-id="confirm-button"])';
  const NOTICE = 'mat-snack-bar-container, [role="alert"], [role="status"]';
  const DELETE_WORD_RE = /删除|刪除|delete|削除|삭제|eliminar|supprimer|löschen|elimina|excluir|удалить/i;
  const BULK_HISTORY_RE =
    /\b(?:delete all|clear (?:all )?history|all activity)\b|删除全部(?:历史|对话|聊天)|删除所有(?:历史|对话|聊天)|清空(?:全部|所有)?历史|全部活动记录/i;
  const SUCCESS_RE = /^(?:已(?:成功)?删除(?:了)?(?:该)?(?:对话|聊天|会话)|(?:对话|聊天|会话)已(?:成功)?删除|已刪除(?:對話|聊天)|(?:chat|conversation) (?:was |has been )?(?:successfully )?deleted\b|(?:チャット|会話)を削除しました|(?:채팅|대화).*삭제되었습니다)/i;

  function overlays() {
    const combined = MENU + ', ' + DIALOG;
    const all = Array.from(document.querySelectorAll(combined)).filter((el) => !el.closest(OWN_UI));
    // Collapse nested wrapper + inner role="menu"/role="dialog" into a single outermost surface.
    return all.filter((el) => !el.parentElement?.closest(combined));
  }

  function newOverlay(before, selector, previous) {
    const opened = overlays().filter(
      (el) => el !== previous && !before.has(el) && isElementVisible(el)
    );
    if (!opened.length) return null;
    const matched = opened.filter((el) => el.matches(selector));
    if (matched.length === 1 && opened.length === 1) return matched[0];
    if (matched.length > 1 || opened.length > 1) throw new Error('overlay-conflict');
    return null;
  }

  function menuBelongsTo(button, menu) {
    const id = button.getAttribute('aria-controls');
    if (id) {
      const panel = document.getElementById(id);
      if (panel) {
        return panel === menu || panel.contains(menu) || menu.contains(panel);
      }
    }
    const btnLabel = (button.getAttribute('aria-label') || '').trim();
    const menuLabel = (menu.getAttribute('aria-label') || '').trim();
    if (btnLabel && menuLabel) {
      return btnLabel === menuLabel;
    }
    if (menu.closest(PORTAL)) return true;
    const br = button.getBoundingClientRect();
    const mr = menu.getBoundingClientRect();
    const dx = Math.max(0, mr.left - br.right, br.left - mr.right);
    const dy = Math.max(0, mr.top - br.bottom, br.top - mr.bottom);
    return dx < 420 && dy < 420;
  }

  function innermost(elements) {
    return elements.filter((el) => !elements.some((other) => other !== el && el.contains(other)));
  }

  function elementMatchesTargetIdIfEncoded(el, key) {
    const attrId = el.getAttribute('data-conversation-id');
    if (attrId && normalizeId(attrId) !== key) return false;
    const jsIds = decodeJslogIds(el.getAttribute('jslog') || '');
    if (jsIds.length > 0 && !jsIds.includes(key)) return false;
    return true;
  }

  function deleteItem(menu, key) {
    const items = Array.from(
      menu.querySelectorAll('button, [role="menuitem"], .mat-mdc-menu-item, [data-test-id="delete-button"]')
    ).filter(isElementVisible);
    const matches = innermost(
      items.filter((item) => {
        if (!elementMatchesTargetIdIfEncoded(item, key)) return false;
        if (item.matches('[data-test-id="delete-button"]')) {
          const label = getCleanTextWithoutIcons(item) || item.getAttribute('aria-label') || '';
          return !label || DELETE_LABEL_RE.test(label.trim()) || DELETE_WORD_RE.test(label.trim());
        }
        const icon = item.querySelector('mat-icon, .google-symbols, .material-symbols-outlined, .material-icons');
        const name = icon?.getAttribute('fonticon') || icon?.getAttribute('data-mat-icon-name') || icon?.textContent;
        const label = getCleanTextWithoutIcons(item) || item.getAttribute('aria-label');
        if (label) return DELETE_LABEL_RE.test(label.trim());
        return DELETE_ICON_NAMES.has(name?.trim().toLowerCase());
      })
    );
    if (matches.length > 1) throw new Error('overlay-conflict');
    if (matches.length && isButtonEnabled(matches[0])) return matches[0];
    return null;
  }

  function confirmButton(dialog, key) {
    if (!dialog.matches('mat-dialog-container, message-dialog, dialog[open], [role="dialog"][aria-modal="true"]') &&
        !dialog.closest(PORTAL)) return null;
    if (!elementMatchesTargetIdIfEncoded(dialog, key)) return null;
    const heading = dialog.querySelector('h1, h2, h3, [role="heading"], [mat-dialog-title], .mat-mdc-dialog-title');
    const headingText = getCleanTextWithoutIcons(heading) || dialog.getAttribute('aria-label') || '';
    const fullText = getCleanTextWithoutIcons(dialog);
    if (BULK_HISTORY_RE.test(headingText) || BULK_HISTORY_RE.test(fullText)) return null;
    if (!DELETE_CHAT_RE.test(headingText) && !DELETE_WORD_RE.test(fullText)) return null;

    const buttons = innermost(
      Array.from(dialog.querySelectorAll('button, [data-test-id="confirm-button"]')).filter((btn) => {
        if (!isElementVisible(btn) || !isButtonEnabled(btn)) return false;
        if (!elementMatchesTargetIdIfEncoded(btn, key)) return false;
        const label = getCleanTextWithoutIcons(btn);
        if (CANCEL_LABEL_RE.test(label)) return false;
        if (DELETE_LABEL_RE.test(label)) return true;
        return btn.matches('[data-test-id="confirm-button"]') && DELETE_WORD_RE.test(fullText);
      })
    );
    if (buttons.length > 1) throw new Error('overlay-conflict');
    return buttons[0] || null;
  }

  function snapshotNotices() {
    return new Map(Array.from(document.querySelectorAll(NOTICE), (el) => [el, el.textContent]));
  }

  const ERROR_NOTICE_RE = /(?:无法删除|删除失败|出错|失败|error|failed|unable to delete|couldn'?t delete|something went wrong)/i;

  async function removalConfirmed(target, before, beforeOverlays, dialog, menu, path, hadOtherItems, signal) {
    let acknowledged = false;
    let stableSince = 0;
    return waitFor(() => {
      for (const [el, text] of snapshotNotices()) {
        if (before.get(el) !== text && isElementVisible(el) && !el.closest(OWN_UI)) {
          const msg = getCleanTextWithoutIcons(el);
          if (ERROR_NOTICE_RE.test(msg)) throw new Error('delete-error-notice');
          if (SUCCESS_RE.test(msg)) acknowledged = true;
        }
      }
      const allowedRoute = location.pathname === path ||
        (routeId(path) === target.key && /^\/(?:u\/\d+\/)?app\/?$/.test(location.pathname));
      const unexpectedModal = overlays().some(
        (el) =>
          el !== dialog &&
          el !== menu &&
          !beforeOverlays.has(el) &&
          isElementVisible(el) &&
          el.matches('[aria-modal="true"], mat-dialog-container, message-dialog, dialog[open]')
      );
      if (!allowedRoute || unexpectedModal) {
        throw new Error('overlay-conflict');
      }
      if (isElementVisible(dialog)) {
        stableSince = 0;
        return false;
      }
      const remaining = getVisibleConversations(true);
      if (remaining.some((item) => item.key === target.key)) {
        stableSince = 0;
        return false;
      }
      const sidebarAlive = Array.from(document.querySelectorAll(SIDEBAR)).some(isElementVisible);
      if (!sidebarAlive) {
        stableSince = 0;
        return false;
      }
      if (acknowledged) {
        stableSince ||= Date.now();
        return Date.now() - stableSince >= 350;
      }
      // Fallback when Gemini does not show a snackbar: require stable absence with live sidebar/list.
      const listStable = hadOtherItems ? remaining.length > 0 : sidebarAlive;
      if (!listStable) {
        stableSince = 0;
        return false;
      }
      stableSince ||= Date.now();
      return Date.now() - stableSince >= 900;
    }, TIMING.removalTimeoutMs, signal);
  }

  async function deleteSingleConversation(target, signal) {
    const { key } = target;
    const path = location.pathname;
    const live = getVisibleConversations().find((item) => item.key === key);
    if (!live) return 'missing';
    const { row, convEl } = live;
    let button, menu, dialog;
    let requested = false;
    let submitted = false;

    function verifyTarget(allowInertModal = false) {
      signal.throwIfAborted();
      const rowOk = allowInertModal
        ? row.isConnected && convEl.isConnected && row.contains(convEl)
        : row.contains(convEl) && isElementVisible(row) && isElementVisible(convEl);
      if (location.pathname !== path || !rowOk || !row.closest(SIDEBAR) || getConversationKey(convEl, row) !== key ||
          (button && (!row.contains(button) || !isButtonEnabled(button)))) {
        throw new Error('target-changed');
      }
    }

    row.classList.add('gbd-deleting');
    try {
      verifyTarget();
      row.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      button = await waitFor(() => {
        verifyTarget();
        const existing = findActionsMenuButton(row);
        if (existing) return existing;
        simulateHover(row);
        if (row !== convEl) simulateHover(convEl);
        return findActionsMenuButton(row);
      }, TIMING.actionsBtnTimeoutMs, signal);
      if (!button) throw new Error('no-button');

      const beforeMenu = new Set(overlays().filter(isElementVisible));
      if (button.getAttribute('aria-expanded') === 'true' ||
          isElementVisible(document.getElementById(button.getAttribute('aria-controls') || ''))) {
        throw new Error('overlay-conflict');
      }
      verifyTarget();
      button.click();
      // Never toggle a slow-opening menu a second time.
      let populatedAt = 0;
      const item = await waitFor(() => {
        verifyTarget();
        const panel = newOverlay(beforeMenu, MENU);
        if (!panel || !menuBelongsTo(button, panel)) return null;
        if (menu && menu !== panel) throw new Error('overlay-conflict');
        menu = panel;
        const match = deleteItem(menu, key);
        if (!match && menu.querySelector('[role="menuitem"], button') && !menu.matches('[aria-busy="true"]')) {
          populatedAt ||= Date.now();
          if (Date.now() - populatedAt >= 350) throw new Error('no-delete');
        }
        return match;
      }, TIMING.menuTimeoutMs, signal);
      if (!item) throw new Error(menu ? 'no-delete' : 'no-menu');

      const beforeDialog = new Set(overlays().filter(isElementVisible));
      if (newOverlay(beforeMenu, MENU) !== menu || !menuBelongsTo(button, menu) || deleteItem(menu, key) !== item) {
        throw new Error('overlay-conflict');
      }
      verifyTarget();
      requested = true;
      item.click();
      const confirm = await waitFor(() => {
        const candidate = newOverlay(beforeDialog, DIALOG, menu);
        if (!candidate) return null;
        const btn = confirmButton(candidate, key);
        if (!btn) return null;
        verifyTarget(true);
        dialog = candidate;
        return btn;
      }, TIMING.confirmTimeoutMs, signal);
      if (!confirm || newOverlay(beforeDialog, DIALOG, menu) !== dialog || confirmButton(dialog, key) !== confirm) {
        throw new Error('no-confirm');
      }
      const beforeSubmit = snapshotNotices();
      const hadOtherItems = getVisibleConversations(true).some((item) => item.key !== key);
      verifyTarget(true);
      submitted = true;
      confirm.click();
      return await removalConfirmed(target, beforeSubmit, beforeDialog, dialog, menu, path, hadOtherItems, signal) ? 'deleted' : 'unknown';
    } catch (err) {
      if (signal.aborted) return submitted ? 'unknown' : 'cancelled';
      if (err.message === 'no-delete') {
        state.progress.reason = '菜单没有可用的删除项，请检查账号权限';
        state.controller.abort();
      }
      if (err.message === 'overlay-conflict' || err.message === 'target-changed' || err.message === 'no-menu') {
        state.progress.reason = `目标或菜单无法核实 (${err.message})，请检查当前页面`;
        state.controller.abort();
      }
      return requested ? 'unknown' : 'failed';
    } finally {
      row.classList.remove('gbd-deleting');
      // Never send a document-wide Escape or click an arbitrary CDK backdrop.
      if (!submitted && isElementVisible(dialog) && confirmButton(dialog, key)) {
        const cancel = Array.from(dialog.querySelectorAll('button')).filter((btn) =>
          isElementVisible(btn) && isButtonEnabled(btn) && CANCEL_LABEL_RE.test(getCleanTextWithoutIcons(btn)));
        if (cancel.length === 1) cancel[0].click();
      } else if (!requested && isElementVisible(menu) && menuBelongsTo(button, menu) &&
                 getConversationKey(convEl, row) === key && row.contains(button)) {
        button.click();
      }
    }
  }

  async function runBatchDelete(confirmedTargets) {
    if (state.isDeleting || !confirmedTargets.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    const path = location.pathname;
    const total = confirmedTargets.length;
    const counts = { deleted: 0, missing: 0, failed: 0, unknown: 0, cancelled: 0 };
    const progress = { completed: 0, total, currentTitle: '' };
    state.controller = controller;
    state.progress = progress;
    state.isDeleting = true;
    try {
      syncCheckboxesAndRows();
      document.querySelector('#gbd-toolbar [data-gbd="stop"]')?.focus();
      for (const target of confirmedTargets) {
        if (signal.aborted) break;
        if (location.pathname !== path) {
          progress.reason = '页面已切换，请重新确认';
          break;
        }
        progress.currentTitle = target.title;
        renderToolbar();
        const result = await deleteSingleConversation(target, signal);
        counts[result]++;
        if (result === 'deleted') state.selectedKeys.delete(target.key);
        if (result === 'cancelled') break;
        progress.completed++;
        progress.currentTitle = '';
        renderToolbar();
        if (result === 'unknown' || signal.aborted) break;
        if (progress.completed < total) {
          try {
            await sleep(TIMING.betweenItemsDelayMs, signal);
          } catch {
            break;
          }
        }
      }
    } catch {
      controller.abort();
      showToast('批次异常中止，请核对对话列表后再操作', 'warn');
      return;
    } finally {
      state.isDeleting = false;
      state.controller = null;
      state.progress = null;
      try {
        syncCheckboxesAndRows();
      } catch {
        exitSelectMode();
        showToast('侧栏已变化，已退出多选，请核对结果', 'warn');
      }
    }
    counts.cancelled = total - progress.completed;
    const summary = [`已删除 ${counts.deleted} 条`];
    if (counts.missing) summary.push(`未找到 ${counts.missing} 条`);
    if (counts.failed) summary.push(`失败 ${counts.failed} 条`);
    if (counts.unknown) summary.push('结果未知，请先核对');
    if (progress.reason) summary.push(progress.reason);
    if (counts.cancelled) summary.push(`已取消 ${counts.cancelled} 条`);
    showToast(summary.join('，'), counts.deleted === total ? 'success' : 'warn');
  }

  // ---------------------------------------------------------------------------
  // Observers & Messaging
  // ---------------------------------------------------------------------------

  function scheduleSync() {
    if (state.syncTimer) return;
    state.syncTimer = setTimeout(() => {
      state.syncTimer = null;
      syncTheme();
      if (state.selectMode) {
        syncCheckboxesAndRows();
      } else {
        ensureSidebarTrigger();
      }
    }, TIMING.observerDebounceMs);
  }

  function initObservers() {
    const sidebarObserver = new MutationObserver((records) => {
      for (const record of records) {
        if (record.target.closest(OWN_UI)) continue;
        if (record.attributeName === 'class' && !record.target.matches(SIDEBAR + ', ' + TOGGLE)) continue;
        if (record.type === 'childList' && [...record.addedNodes, ...record.removedNodes]
          .every((node) => node instanceof Element && node.matches(OWN_UI))) continue;
        scheduleSync();
        break;
      }
    });

    function watchSidebars() {
      sidebarObserver.disconnect();
      for (const root of document.querySelectorAll(SIDEBAR + ', ' + TOGGLE)) {
        if (root.parentElement?.closest(SIDEBAR)) continue;
        sidebarObserver.observe(root, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ['class', 'href', 'jslog', 'data-conversation-id', 'data-collapsed', 'data-root-style', 'aria-expanded', 'hidden', 'aria-hidden'],
        });
      }
    }
    watchSidebars();

    // Only rebind when the SPA adds or removes a sidebar, not on each chat token.
    const mounts = SIDEBAR + ', ' + TOGGLE;
    const mountObserver = new MutationObserver((records) => {
      for (const record of records) {
        if (record.target.closest(OWN_UI)) continue;
        if ([...record.addedNodes, ...record.removedNodes].some((node) =>
          node instanceof Element && !node.matches(OWN_UI) && (node.matches(mounts) || node.querySelector(mounts)))) {
          watchSidebars();
          scheduleSync();
          break;
        }
      }
    });
    mountObserver.observe(document.body, { childList: true, subtree: true });
    const themeObserver = new MutationObserver(syncTheme);
    for (const el of [document.documentElement, document.body]) {
      themeObserver.observe(el, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
    }
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncTheme);
    window.addEventListener('resize', scheduleSync);
    document.addEventListener('transitionend', (event) => {
      if (event.target.matches(SIDEBAR)) scheduleSync();
    });
  }

  function initMessageBridge() {
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
      chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if (message && message.type === 'GBD_TOGGLE_SELECT_MODE') {
          toggleSelectMode();
          sendResponse({ ok: true, selectMode: state.selectMode });
        }
      });
    }
  }

  function bootstrap() {
    syncTheme();
    for (const type of ['pointerdown', 'mousedown', 'click', 'auxclick']) {
      window.addEventListener(type, onDocumentClickCapture, true);
    }
    window.addEventListener('keydown', onDocumentKeyDown, true);
    initObservers();
    initMessageBridge();
    ensureSidebarTrigger();

    // Retry mounting sidebar trigger briefly while Angular hydrates initial sidebar.
    let attempts = 0;
    const initInterval = setInterval(() => {
      attempts += 1;
      syncTheme();
      ensureSidebarTrigger();
      if (document.getElementById(IDS.triggerWrap) || attempts >= 15) {
        clearInterval(initInterval);
      }
    }, 500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
  } else {
    bootstrap();
  }
})();
