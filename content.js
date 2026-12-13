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

  const CONVERSATION_SELECTORS = [
    '[data-test-id="conversation"]',
    'conversations-list a[href*="/app/"]',
    'conversations-list a[href*="/gem/"]',
    '.conversation-items-container a[href*="/app/"]',
    '.conversation-items-container a[href*="/gem/"]',
    'bard-sidenav a[href*="/app/"]',
    'side-navigation-v2 a[href*="/app/"]',
    '[role="navigation"] a[href*="/app/"]',
  ];

  const DELETE_ICON_NAMES = new Set(['delete', 'delete_outline', 'delete_forever']);
  const DELETE_LABEL_RE =
    /^(delete|删除|刪除|削除|삭제|eliminar|supprimer|löschen|elimina|excluir|удалить)$/i;
  const CONFIRM_LABEL_RE =
    /^(delete|删除|刪除|削除|삭제|confirm|确认|確認|eliminar|supprimer|löschen|elimina|excluir|удалить)$/i;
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
    stopRequested: false,
    selectedKeys: new Set(),
    lastToggledKey: null,
    autoKeyCounter: 0,
    toastTimer: null,
    syncTimer: null,
    progress: {
      current: 0,
      total: 0,
      deleted: 0,
      failed: 0,
      currentTitle: '',
    },
  };

  // ---------------------------------------------------------------------------
  // Utilities
  // ---------------------------------------------------------------------------

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function isButtonEnabled(btn) {
    if (!btn || !btn.isConnected) return false;
    if (btn.disabled) return false;
    if (btn.getAttribute('aria-disabled') === 'true') return false;
    return true;
  }

  async function waitFor(predicate, timeoutMs, intervalMs = TIMING.pollIntervalMs) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const result = predicate();
      if (result) return result;
      await sleep(intervalMs);
    }
    return null;
  }

  function getCleanTextWithoutIcons(el) {
    if (!el) return '';
    const clone = el.cloneNode(true);
    clone.querySelectorAll('mat-icon, svg, [aria-hidden="true"], .gbd-checkbox-wrap').forEach((n) => {
      n.remove();
    });
    return (clone.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function detectDarkTheme() {
    const body = document.body;
    const root = document.documentElement;
    if (!body) return false;

    if (
      body.classList.contains('dark-theme') ||
      root.classList.contains('dark-theme') ||
      body.getAttribute('data-theme') === 'dark'
    ) {
      return true;
    }

    const bg = window.getComputedStyle(body).backgroundColor;
    const match = bg && bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (match) {
      const r = Number(match[1]);
      const g = Number(match[2]);
      const b = Number(match[3]);
      const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
      return luminance < 128;
    }

    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  function syncTheme() {
    document.documentElement.dataset.gbdTheme = detectDarkTheme() ? 'dark' : 'light';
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

  function isValidConversationNode(el) {
    if (!el || !el.isConnected) return false;
    if (el.closest(`#${IDS.toolbar}, #${IDS.confirmOverlay}, #${IDS.triggerWrap}`)) return false;
    if (el.closest('main, chat-window, .chat-history')) return false;
    if (el.matches('[data-test-id="new-chat-button"]')) return false;

    const href = el.getAttribute('href') || el.querySelector('a[href]')?.getAttribute('href') || '';
    if (href && /^\/app\/?(\?.*)?$/.test(href)) return false;

    const rect = el.getBoundingClientRect();
    return rect.width > 20 && rect.height > 12;
  }

  function queryRawConversationNodes() {
    for (const selector of CONVERSATION_SELECTORS) {
      const found = Array.from(document.querySelectorAll(selector)).filter(isValidConversationNode);
      if (found.length > 0) {
        return { nodes: found, selector };
      }
    }
    return { nodes: [], selector: CONVERSATION_SELECTORS[0] };
  }

  function resolveSingleRowContainer(convEl, selector) {
    const preferredCandidates = [
      convEl.closest('.conversation-items-container'),
      convEl.closest('[data-test-id="conversation-item"]'),
      convEl.closest('conversation-item'),
      convEl.closest('li'),
    ].filter(Boolean);

    for (const candidate of preferredCandidates) {
      if (candidate.querySelectorAll(selector).length === 1) {
        return candidate;
      }
    }

    // Walk up while parent still wraps strictly one conversation item and has an actions button sibling.
    let current = convEl;
    for (let depth = 0; depth < 3; depth++) {
      const parent = current.parentElement;
      if (!parent || parent === document.body) break;
      if (parent.tagName.toLowerCase() === 'conversations-list') break;
      const count = parent.querySelectorAll(selector).length;
      if (count !== 1) break;
      if (
        parent.querySelector(
          'button[data-test-id="actions-menu-button"], .conversation-actions-container, button[aria-haspopup="menu"]'
        )
      ) {
        return parent;
      }
      current = parent;
    }

    return convEl;
  }

  function getConversationKey(convEl, row) {
    const existing = row.dataset.gbdKey || convEl.dataset.gbdKey;
    if (existing) return existing;

    const link = convEl.matches('a[href]') ? convEl : convEl.querySelector('a[href]') || row.querySelector('a[href]');
    const href = link?.getAttribute('href') || '';
    const hrefMatch = href.match(/\/(?:app|gem\/[^/]+)\/([a-zA-Z0-9_-]{4,})/);
    if (hrefMatch) {
      return `href:${hrefMatch[1]}`;
    }

    const jslog = convEl.getAttribute('jslog') || row.getAttribute('jslog') || '';
    const jslogMatch = jslog.match(/(c_[a-zA-Z0-9_-]{6,})/);
    if (jslogMatch) {
      return `jslog:${jslogMatch[1]}`;
    }

    const convId =
      convEl.getAttribute('data-conversation-id') || row.getAttribute('data-conversation-id');
    if (convId) {
      return `attr:${convId}`;
    }

    state.autoKeyCounter += 1;
    return `dom:${state.autoKeyCounter}`;
  }

  function getConversationTitle(convEl, row) {
    const titleEl =
      convEl.querySelector('.conversation-title, [data-test-id="conversation-title"]') || convEl;
    const text = getCleanTextWithoutIcons(titleEl) || getCleanTextWithoutIcons(row);
    return text || '未命名对话';
  }

  function getVisibleConversations() {
    const { nodes, selector } = queryRawConversationNodes();
    const seenRows = new Set();
    const seenKeys = new Set();
    const items = [];

    for (const convEl of nodes) {
      const row = resolveSingleRowContainer(convEl, selector);
      if (seenRows.has(row)) continue;
      seenRows.add(row);

      let key = getConversationKey(convEl, row);
      if (seenKeys.has(key)) {
        state.autoKeyCounter += 1;
        key = `${key}#${state.autoKeyCounter}`;
      }
      seenKeys.add(key);

      row.dataset.gbdKey = key;
      convEl.dataset.gbdKey = key;

      items.push({
        key,
        row,
        convEl,
        title: getConversationTitle(convEl, row),
      });
    }

    return items;
  }

  function findLiveConversationByKey(key) {
    const items = getVisibleConversations();
    return items.find((item) => item.key === key) || null;
  }

  // ---------------------------------------------------------------------------
  // Sidebar Trigger Button
  // ---------------------------------------------------------------------------

  function ensureSidebarTrigger() {
    const existing = document.getElementById(IDS.triggerWrap);
    if (existing && existing.isConnected) {
      updateTriggerVisualState();
      return;
    }

    // Find best anchor inside the sidebar right above the conversations list.
    const convList = document.querySelector('conversations-list');
    let anchorParent = null;
    let insertBeforeNode = null;

    if (convList && convList.parentElement && isElementVisible(convList)) {
      anchorParent = convList.parentElement;
      insertBeforeNode = convList;
    } else {
      const items = getVisibleConversations();
      if (items.length > 0 && items[0].row.parentElement) {
        anchorParent = items[0].row.parentElement;
        insertBeforeNode = items[0].row;
      }
    }

    if (!anchorParent) return;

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
      label.textContent = state.selectMode ? '退出批量删除' : '批量删除';
    }
  }

  function tryExpandSidebarIfCollapsed() {
    if (getVisibleConversations().length > 0) return;
    const menuBtn = document.querySelector(
      'button[data-test-id="side-nav-menu-button"], button[aria-label*="Main menu" i], button[aria-label*="主菜单"], button[aria-label*="菜单"]'
    );
    if (menuBtn && isElementVisible(menuBtn) && isButtonEnabled(menuBtn)) {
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
    const visibleKeySet = new Set(items.map((i) => i.key));

    // Prune stale keys that are no longer in the DOM (e.g., deleted externally).
    for (const key of Array.from(state.selectedKeys)) {
      if (!visibleKeySet.has(key) && !state.isDeleting) {
        state.selectedKeys.delete(key);
      }
    }

    for (const { key, row, convEl } of items) {
      row.classList.add('gbd-row');
      convEl.classList.add('gbd-conv-target');

      let checkboxWrap = convEl.querySelector(':scope > .gbd-checkbox-wrap');
      if (!checkboxWrap) {
        checkboxWrap = document.createElement('span');
        checkboxWrap.className = 'gbd-checkbox-wrap';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = 'gbd-checkbox';
        checkbox.tabIndex = -1;
        checkbox.setAttribute('aria-label', '选择此对话');

        checkboxWrap.appendChild(checkbox);
        convEl.prepend(checkboxWrap);
      }

      const checkbox = checkboxWrap.querySelector('.gbd-checkbox');
      const isSelected = state.selectedKeys.has(key);
      if (checkbox) {
        checkbox.checked = isSelected;
        checkbox.disabled = state.isDeleting;
      }
      row.classList.toggle('gbd-selected', isSelected);
    }

    renderToolbar(items.length);
  }

  function cleanupInjectedCheckboxes() {
    document.querySelectorAll('.gbd-checkbox-wrap').forEach((el) => el.remove());
    document.querySelectorAll('.gbd-row').forEach((el) => {
      el.classList.remove('gbd-row', 'gbd-selected', 'gbd-deleting');
    });
    document.querySelectorAll('.gbd-conv-target').forEach((el) => {
      el.classList.remove('gbd-conv-target');
    });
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
      state.stopRequested = true;
      showToast('正在停止批量删除…');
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
    const items = getVisibleConversations();
    if (items.length === 0) return;

    const allSelected = items.every((item) => state.selectedKeys.has(item.key));
    if (allSelected) {
      state.selectedKeys.clear();
    } else {
      for (const item of items) {
        state.selectedKeys.add(item.key);
      }
    }
    state.lastToggledKey = null;
    syncCheckboxesAndRows();
  }

  // Capture-phase click interceptor: active ONLY in select mode while not running automated deletion.
  function onDocumentClickCapture(event) {
    if (!state.selectMode || state.isDeleting) return;

    const target = event.target;
    if (!(target instanceof Element)) return;

    // Allow clicks on our own UI controls.
    if (target.closest(`#${IDS.toolbar}, #${IDS.confirmOverlay}, #${IDS.triggerWrap}, #${IDS.toast}`)) {
      return;
    }

    const row = target.closest('.gbd-row');
    if (!row || !row.dataset.gbdKey) return;

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    handleRowToggle(row.dataset.gbdKey, event.shiftKey);
  }

  function onDocumentKeyDown(event) {
    if (!state.selectMode) return;
    if (event.key === 'Escape') {
      if (document.getElementById(IDS.confirmOverlay)) {
        event.preventDefault();
        closeConfirmDialog();
      } else if (!state.isDeleting) {
        event.preventDefault();
        exitSelectMode();
      }
    }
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
        <div class="gbd-progress-track">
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

    stopBtn.addEventListener('click', () => {
      if (!state.isDeleting) return;
      state.stopRequested = true;
      stopBtn.disabled = true;
      const stopLabel = stopBtn.querySelector('[data-gbd="stop-label"]');
      if (stopLabel) stopLabel.textContent = '正在停止…';
    });

    document.body.appendChild(bar);
  }

  function unmountToolbar() {
    document.getElementById(IDS.toolbar)?.remove();
  }

  function renderToolbar(totalVisible) {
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

      const { current, total, currentTitle } = state.progress;
      const pct = total > 0 ? Math.min(100, Math.round((current / total) * 100)) : 0;
      const truncatedTitle =
        currentTitle.length > 22 ? `${currentTitle.slice(0, 22)}…` : currentTitle;

      const progressText = bar.querySelector('[data-gbd="progress-text"]');
      const progressFill = bar.querySelector('[data-gbd="progress-fill"]');
      progressText.textContent = `正在删除 ${current} / ${total}${truncatedTitle ? `：${truncatedTitle}` : ''}`;
      progressFill.style.width = `${pct}%`;
      return;
    }

    mainEl.hidden = false;
    progressWrap.hidden = true;

    const selectedCount = state.selectedKeys.size;
    const visibleCount = typeof totalVisible === 'number' ? totalVisible : getVisibleConversations().length;

    countEl.textContent =
      visibleCount > 0 ? `已选 ${selectedCount} / ${visibleCount} 条` : '当前未检测到历史对话';

    hintEl.textContent =
      visibleCount > 0
        ? '点击对话多选 · 支持 Shift 区间选择'
        : '请先展开左侧边栏查看历史对话';

    const allSelected = visibleCount > 0 && selectedCount >= visibleCount;
    selectAllBtn.disabled = visibleCount === 0;
    selectAllBtn.textContent = allSelected ? '取消全选' : '全选';

    deleteBtn.disabled = selectedCount === 0;
    const deleteLabel = bar.querySelector('[data-gbd="delete-label"]');
    if (deleteLabel) {
      deleteLabel.textContent = selectedCount > 0 ? `删除所选 (${selectedCount})` : '删除所选';
    }

    // Reset stop button for next run.
    const stopBtn = bar.querySelector('[data-gbd="stop"]');
    const stopLabel = bar.querySelector('[data-gbd="stop-label"]');
    if (stopBtn) {
      stopBtn.disabled = false;
    }
    if (stopLabel) {
      stopLabel.textContent = '停止';
    }
  }

  function openConfirmDialog() {
    closeConfirmDialog();
    const count = state.selectedKeys.size;
    if (count === 0) return;

    const overlay = document.createElement('div');
    overlay.id = IDS.confirmOverlay;
    overlay.className = 'gbd-modal-backdrop';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'gbd-confirm-title');

    overlay.innerHTML = `
      <div class="gbd-modal">
        <h3 id="gbd-confirm-title" class="gbd-modal-title">确认永久删除 ${count} 条对话？</h3>
        <p class="gbd-modal-desc">
          将依次通过 Gemini 原生删除流程永久移除选中的对话记录。此操作无法撤销，删除过程中可随时点击「停止」。
        </p>
        <div class="gbd-modal-actions">
          <button type="button" class="gbd-btn gbd-btn-ghost" data-gbd="modal-cancel">取消</button>
          <button type="button" class="gbd-btn gbd-btn-danger" data-gbd="modal-confirm">确认删除 (${count})</button>
        </div>
      </div>
    `;

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeConfirmDialog();
    });

    overlay.querySelector('[data-gbd="modal-cancel"]').addEventListener('click', () => {
      closeConfirmDialog();
    });

    overlay.querySelector('[data-gbd="modal-confirm"]').addEventListener('click', () => {
      closeConfirmDialog();
      runBatchDelete();
    });

    document.body.appendChild(overlay);
    overlay.querySelector('[data-gbd="modal-confirm"]').focus();
  }

  function closeConfirmDialog() {
    document.getElementById(IDS.confirmOverlay)?.remove();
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
      const btn = row.querySelector(sel);
      if (btn && isButtonEnabled(btn) && !btn.closest('.gbd-checkbox-wrap')) {
        return btn;
      }
    }

    // Fallback: look for any button inside the row with a more_vert / more_horiz icon.
    const buttons = Array.from(row.querySelectorAll('button'));
    for (const btn of buttons) {
      if (!isButtonEnabled(btn) || btn.closest('.gbd-checkbox-wrap')) continue;
      const icon = btn.querySelector('mat-icon');
      const iconName = (
        icon?.getAttribute('fonticon') ||
        icon?.getAttribute('data-mat-icon-name') ||
        icon?.textContent ||
        ''
      )
        .trim()
        .toLowerCase();
      if (iconName === 'more_vert' || iconName === 'more_horiz') {
        return btn;
      }
    }

    return null;
  }

  function findDeleteMenuItem() {
    // Priority 1: Gemini's official test id.
    const direct = Array.from(document.querySelectorAll('button[data-test-id="delete-button"]')).find(
      (el) => isElementVisible(el) && isButtonEnabled(el) && !el.closest(`#${IDS.confirmOverlay}`)
    );
    if (direct) return direct;

    // Priority 2: Look inside Angular Material overlay menus.
    const menuItems = Array.from(
      document.querySelectorAll(
        '.cdk-overlay-container [role="menuitem"], .cdk-overlay-container .mat-mdc-menu-item, [role="menu"] button'
      )
    ).filter((el) => isElementVisible(el) && isButtonEnabled(el) && !el.closest(`#${IDS.confirmOverlay}`));

    // Match by Material icon name first (100% locale-independent).
    for (const item of menuItems) {
      const icons = item.querySelectorAll('mat-icon');
      for (const icon of icons) {
        const iconName = (
          icon.getAttribute('fonticon') ||
          icon.getAttribute('data-mat-icon-name') ||
          icon.textContent ||
          ''
        )
          .trim()
          .toLowerCase();
        if (DELETE_ICON_NAMES.has(iconName)) {
          return item;
        }
      }
    }

    // Match by exact multi-language label.
    for (const item of menuItems) {
      const label = getCleanTextWithoutIcons(item);
      if (DELETE_LABEL_RE.test(label)) {
        return item;
      }
    }

    return null;
  }

  function findConfirmDeleteButton() {
    // Priority 1: Gemini's official test id.
    const direct = Array.from(document.querySelectorAll('button[data-test-id="confirm-button"]')).find(
      (el) => isElementVisible(el) && isButtonEnabled(el) && !el.closest(`#${IDS.confirmOverlay}`)
    );
    if (direct) return direct;

    // Priority 2: Search buttons inside active native dialog containers.
    const dialogs = Array.from(
      document.querySelectorAll('mat-dialog-container, [role="dialog"], [role="alertdialog"]')
    ).filter((d) => isElementVisible(d) && d.id !== IDS.confirmOverlay && !d.closest(`#${IDS.confirmOverlay}`));

    for (const dialog of dialogs) {
      const buttons = Array.from(dialog.querySelectorAll('button')).filter(
        (b) => isElementVisible(b) && isButtonEnabled(b)
      );
      for (const btn of buttons) {
        const label = getCleanTextWithoutIcons(btn);
        if (CANCEL_LABEL_RE.test(label)) continue;
        if (CONFIRM_LABEL_RE.test(label)) {
          return btn;
        }
      }
    }

    return null;
  }

  function hasNativeOverlayOpen() {
    const dialogs = Array.from(
      document.querySelectorAll('mat-dialog-container, .cdk-overlay-container [role="menu"], .cdk-overlay-container .mat-mdc-menu-panel')
    ).filter((el) => isElementVisible(el) && !el.closest(`#${IDS.confirmOverlay}`));
    return dialogs.length > 0;
  }

  async function dismissNativeOverlays() {
    if (!hasNativeOverlayOpen()) return;

    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true })
    );
    const backdrop = document.querySelector('.cdk-overlay-backdrop-showing');
    if (backdrop instanceof HTMLElement) {
      backdrop.click();
    }
    await waitFor(() => !hasNativeOverlayOpen(), 800);
  }

  async function deleteSingleConversation(target) {
    await dismissNativeOverlays();

    const live = findLiveConversationByKey(target.key);
    if (!live) {
      // Already absent from DOM.
      return { status: 'already_gone' };
    }

    const { row, convEl } = live;
    row.classList.add('gbd-deleting');

    try {
      row.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      await sleep(60);

      // Reveal hover-mounted action buttons.
      simulateHover(row);
      simulateHover(convEl);

      const actionsBtn = await waitFor(() => {
        simulateHover(row);
        return findActionsMenuButton(row);
      }, TIMING.actionsBtnTimeoutMs);

      if (!actionsBtn) {
        throw new Error('找不到更多操作按钮');
      }

      // Open actions menu (with one retry in case hover animation delayed click readiness).
      actionsBtn.click();
      let deleteMenuItem = await waitFor(findDeleteMenuItem, 1200);
      if (!deleteMenuItem) {
        simulateHover(row);
        actionsBtn.click();
        deleteMenuItem = await waitFor(findDeleteMenuItem, TIMING.menuTimeoutMs);
      }

      if (!deleteMenuItem) {
        throw new Error('菜单中找不到删除选项');
      }

      deleteMenuItem.click();

      // Wait for either confirmation dialog button OR immediate removal (in case Gemini skips confirm).
      const confirmOrGone = await waitFor(() => {
        const confirmBtn = findConfirmDeleteButton();
        if (confirmBtn) return { type: 'confirm', btn: confirmBtn };
        if (!row.isConnected || !findLiveConversationByKey(target.key)) {
          return { type: 'gone' };
        }
        return null;
      }, TIMING.confirmTimeoutMs);

      if (!confirmOrGone) {
        throw new Error('未出现删除确认弹窗');
      }

      if (confirmOrGone.type === 'confirm') {
        confirmOrGone.btn.click();
        const removed = await waitFor(
          () => !findConfirmDeleteButton() && (!row.isConnected || !findLiveConversationByKey(target.key)),
          TIMING.removalTimeoutMs
        );
        if (!removed) {
          throw new Error('等待对话从列表移除超时');
        }
      }

      return { status: 'deleted' };
    } finally {
      if (row.isConnected) {
        row.classList.remove('gbd-deleting');
      }
    }
  }

  async function runBatchDelete() {
    if (state.isDeleting) return;

    const visibleItems = getVisibleConversations();
    const queue = visibleItems
      .filter((item) => state.selectedKeys.has(item.key))
      .map(({ key, title }) => ({ key, title }));

    if (queue.length === 0) {
      showToast('请先选择要删除的对话', 'warn');
      return;
    }

    state.isDeleting = true;
    state.stopRequested = false;
    state.progress = {
      current: 0,
      total: queue.length,
      deleted: 0,
      failed: 0,
      currentTitle: '',
    };

    syncCheckboxesAndRows();
    renderToolbar();

    for (let i = 0; i < queue.length; i++) {
      if (state.stopRequested) break;

      const target = queue[i];
      state.progress.current = i + 1;
      state.progress.currentTitle = target.title;
      renderToolbar();

      try {
        await deleteSingleConversation(target);
        state.selectedKeys.delete(target.key);
        state.progress.deleted += 1;
      } catch (err) {
        state.progress.failed += 1;
        console.warn('[Gemini Batch Delete] Failed to delete conversation:', target.title, err);
        await dismissNativeOverlays();
      }

      if (!state.stopRequested && i < queue.length - 1) {
        await sleep(TIMING.betweenItemsDelayMs);
      }
    }

    const { deleted, failed, total } = state.progress;
    const wasStopped = state.stopRequested;

    state.isDeleting = false;
    state.stopRequested = false;

    syncCheckboxesAndRows();
    renderToolbar();

    if (wasStopped) {
      const remaining = total - deleted - failed;
      showToast(`已停止：成功删除 ${deleted} 条，未处理 ${remaining} 条${failed > 0 ? `，失败 ${failed} 条` : ''}`, 'warn');
    } else if (failed > 0) {
      showToast(`批量删除完成：成功 ${deleted} 条，失败 ${failed} 条（失败项仍保留勾选）`, 'warn');
    } else {
      showToast(`已成功删除 ${deleted} 条对话`, 'success');
    }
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
    const domObserver = new MutationObserver(() => {
      scheduleSync();
    });

    if (document.body) {
      domObserver.observe(document.body, {
        childList: true,
        subtree: true,
      });
    }

    const themeObserver = new MutationObserver(() => {
      syncTheme();
    });

    if (document.body) {
      themeObserver.observe(document.body, {
        attributes: true,
        attributeFilter: ['class', 'style', 'data-theme'],
      });
    }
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
    document.addEventListener('click', onDocumentClickCapture, true);
    document.addEventListener('keydown', onDocumentKeyDown, true);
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
