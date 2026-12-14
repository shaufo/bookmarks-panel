/* ============================================================
 * 收藏夹 —— 面板逻辑（级联 / 搜索 / 右键 / 拖拽 / 导入导出）
 * 数据来源：chrome.bookmarks API
 * 既可作为独立页面运行，也可被内容脚本注入到当前页的 Shadow DOM 中
 * ============================================================ */

(function () {
  if (window.__bmPanelLoaded) return;
  window.__bmPanelLoaded = true;

  let uiRoot = null; // 面板根容器（Shadow DOM 内的 .bm-root 或独立页面的 body）

  const $ = (id) => {
    const root = uiRoot || document;
    return root.querySelector('#' + id);
  };

  const state = {
    tree: [],
    rootMap: {},
    roots: [],
    activeRootId: null,
    searchMode: false,
    contextNode: null,
    dragId: null,
  };

  /* 根节点显示名（Chrome 根节点 id：1 收藏栏 / 2 其他 / 3 手机收藏） */
  const ROOT_NAMES = {
    '1': '收藏栏',
    '2': '其他收藏',
    '3': '手机收藏',
  };

  const DEFAULT_ICON =
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#cfd8dc"/><circle cx="8" cy="8" r="4" fill="#fff" opacity="0.85"/></svg>'
    );

  /* ---------------- 初始化 ---------------- */

  async function init() {
    await loadTree();
    bindRootSelect();
    bindHeader();
    bindImportExport();
    bindGlobalEvents();
    bindFlyoutDismiss();
    renderCascade();
  }

  async function loadTree() {
    const tree = await chrome.bookmarks.getTree();
    state.tree = tree;
    state.roots = (tree[0] && tree[0].children) || [];
    state.rootMap = {};
    const walk = (n) => {
      state.rootMap[n.id] = n;
      (n.children || []).forEach(walk);
    };
    state.roots.forEach(walk);
    const bar = state.roots.find((r) => r.id === '1') || state.roots[0];
    state.activeRootId = bar ? bar.id : null;
  }

  /* ---------------- 工具 ---------------- */

  function faviconUrl(url) {
    try {
      const u = new URL(url);
      if (!u.hostname) return DEFAULT_ICON;
      return 'https://www.google.com/s2/favicons?domain=' + u.hostname + '&sz=32';
    } catch {
      return DEFAULT_ICON;
    }
  }

  function nodeName(n) {
    return n.title || ROOT_NAMES[n.id] || '未命名';
  }

  function getPath(node) {
    const parts = [];
    let cur = node;
    while (cur && !ROOT_NAMES[cur.id] && cur.parentId) {
      parts.unshift(cur.title || '');
      cur = state.rootMap[cur.parentId];
    }
    if (cur && ROOT_NAMES[cur.id]) parts.unshift(ROOT_NAMES[cur.id]);
    return parts.filter(Boolean).join(' / ');
  }

  function toast(msg) {
    const t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => (t.hidden = true), 1800);
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  /* ---------------- 级联渲染 ---------------- */

  function renderCascade() {
    const box = $('cascade');
    if (!box) return;
    box.innerHTML = '';
    closeFlyouts(0);
    $('searchResult').hidden = true;
    box.hidden = false;

    const root = state.rootMap[state.activeRootId];
    if (!root) return;

    refreshRootLabel(root);
    fillColumns(box, root.children || []);
  }

  /* 固定三列流式排布：第 1 列排满 → 第 2 列 → 第 3 列，剩余内容在第 3 列内滚动 */
  const COL_COUNT = 3;
  const ROW_HEIGHT = 30;
  const COL_PADDING = 8; // 列的上下内边距合计

  function fillColumns(box, children) {
    if (!children.length) {
      const empty = document.createElement('div');
      empty.className = 'col-title';
      empty.style.padding = '14px 12px';
      empty.textContent = '（空文件夹）';
      box.appendChild(empty);
      return;
    }

    const boxH = box.clientHeight || 520;
    const perCol = Math.max(1, Math.floor((boxH - COL_PADDING) / ROW_HEIGHT));

    // 按容量切分成三组
    const groups = [[], [], []];
    children.forEach((n, i) => {
      const idx = Math.min(COL_COUNT - 1, Math.floor(i / perCol));
      groups[idx].push(n);
    });

    groups.forEach((list, idx) => {
      if (!list.length) return;
      const col = document.createElement('div');
      col.className = 'col' + (idx === COL_COUNT - 1 ? ' col-scroll' : '');
      list.forEach((n) => col.appendChild(makeRow(n, 0)));
      box.appendChild(col);
    });
  }

  function makeRow(node, level) {
    const row = document.createElement('div');
    row.className = 'row';
    row.dataset.id = node.id;
    row.dataset.type = node.url ? 'bookmark' : 'folder';

    if (node.url) {
      const img = document.createElement('img');
      img.className = 'favicon';
      img.src = faviconUrl(node.url);
      img.onerror = () => { img.src = DEFAULT_ICON; };
      row.appendChild(img);
    } else {
      const f = document.createElement('span');
      f.className = 'folder-ico';
      row.appendChild(f);
    }

    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = nodeName(node);
    label.title = node.url || node.title || '';
    row.appendChild(label);

    if (!node.url) {
      const cnt = (node.children || []).length;
      if (cnt > 0) {
        const c = document.createElement('span');
        c.className = 'count';
        c.textContent = cnt;
        row.appendChild(c);
      }
      const arrow = document.createElement('span');
      arrow.className = 'arrow';
      arrow.textContent = '▶';
      row.appendChild(arrow);
    }

    row.addEventListener('click', () => {
      if (node.url) openBookmark(node);
      else openFlyout(node, row, level);
    });

    row.addEventListener('auxclick', (e) => {
      if (e.button === 1 && node.url) {
        e.preventDefault();
        openBookmark(node, false);
      }
    });

    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      state.contextNode = node;
      showContextMenu(e.clientX, e.clientY, node);
    });

    // 悬停文件夹：在其右侧弹出子菜单
    row.addEventListener('mouseenter', () => {
      if (!node.url) openFlyout(node, row, level);
      else closeFlyouts(level + 1);
    });

    row.addEventListener('dragstart', (e) => {
      state.dragId = node.id;
      row.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', node.id);
    });
    row.addEventListener('dragend', () => row.classList.remove('dragging'));
    row.addEventListener('dragover', (e) => {
      e.preventDefault();
      row.classList.add('dragover');
    });
    row.addEventListener('dragleave', () => row.classList.remove('dragover'));
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      row.classList.remove('dragover');
      onDropNode(node);
    });

    return row;
  }

  /* ---------------- 文件夹悬浮子菜单 ---------------- */

  let flyouts = []; // [{ el, level }]

  function closeFlyouts(fromLevel) {
    flyouts = flyouts.filter((f) => {
      if (f.level >= fromLevel) {
        f.el.remove();
        return false;
      }
      return true;
    });
  }

  function openFlyout(folder, rowEl, level) {
    const nextLevel = level + 1;
    // 已有同层子菜单且锚定在同一行，则保持不动
    const exist = flyouts.find((f) => f.level === nextLevel);
    if (exist && exist.anchorId === folder.id) return;

    closeFlyouts(nextLevel);

    const el = document.createElement('div');
    el.className = 'flyout';
    const children = folder.children || [];
    if (!children.length) {
      const empty = document.createElement('div');
      empty.className = 'col-title';
      empty.style.padding = '8px 12px';
      empty.textContent = '（空文件夹）';
      el.appendChild(empty);
    } else {
      children.forEach((n) => el.appendChild(makeRow(n, nextLevel)));
    }

    document.body.appendChild(el);

    // 定位：贴在行的右侧，越界则翻到左侧 / 上移
    const rect = rowEl.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = rect.right + 2;
    if (left + w > window.innerWidth - 4) left = Math.max(4, rect.left - w - 2);
    let top = rect.top - 5;
    if (top + h > window.innerHeight - 4) top = Math.max(4, window.innerHeight - h - 4);
    el.style.left = left + 'px';
    el.style.top = top + 'px';

    flyouts.push({ el, level: nextLevel, anchorId: folder.id });
  }

  /* 鼠标离开整个面板区域时收起所有子菜单 */
  function bindFlyoutDismiss() {
    document.addEventListener('mousemove', (e) => {
      if (!flyouts.length) return;
      const inFlyout = flyouts.some((f) => f.el.contains(e.target));
      const cascade = $('cascade');
      const inCascade = cascade && cascade.contains(e.target);
      if (!inFlyout && !inCascade) closeFlyouts(1);
    });
  }

  /* ---------------- 打开书签 ---------------- */

  function openBookmark(node, foreground = true) {
    if (!node.url) return;
    chrome.tabs.create({ url: node.url, active: foreground });
    if (foreground) window.close();
  }

  function openFolderAll(folder) {
    const urls = [];
    const walk = (n) => {
      (n.children || []).forEach((c) => (c.url ? urls.push(c.url) : walk(c)));
    };
    walk(folder);
    if (!urls.length) { toast('文件夹内没有网页'); return; }
    urls.slice(0, 20).forEach((url, i) => {
      chrome.tabs.create({ url, active: i === 0 });
    });
    toast('已打开 ' + Math.min(urls.length, 20) + ' 个网页');
  }

  async function openIncognito(node) {
    try {
      await chrome.windows.create({ url: node.url, incognito: true });
    } catch {
      toast('无法在隐身窗口打开，请在扩展详情中允许隐身模式');
    }
  }

  function openManage() {
    chrome.tabs.create({ url: 'chrome://bookmarks' });
    window.close();
  }

  /* ---------------- 右键菜单 ---------------- */

  function showContextMenu(x, y, node) {
    const items = node.url ? bookmarkItems(node) : folderItems(node);
    renderMenu(x, y, items);
  }

  /* 通用下拉菜单（右键菜单与根目录切换共用） */
  function renderMenu(x, y, items) {
    const menu = $('ctxMenu');
    if (!menu) return;
    menu.innerHTML = '';

    items.forEach((it) => {
      if (it === 'sep') {
        const sep = document.createElement('div');
        sep.className = 'ctx-sep';
        menu.appendChild(sep);
        return;
      }
      const el = document.createElement('div');
      el.className = 'ctx-item';
      const ico = document.createElement('span');
      ico.className = 'ctx-ico';
      ico.textContent = it.icon || '';
      const txt = document.createElement('span');
      txt.textContent = it.label;
      el.appendChild(ico);
      el.appendChild(txt);
      el.addEventListener('click', () => {
        hideContextMenu();
        if (it.action) it.action();
      });
      menu.appendChild(el);
    });

    menu.hidden = false;
    const rect = menu.getBoundingClientRect();
    if (x + rect.width > window.innerWidth) x = window.innerWidth - rect.width - 4;
    if (y + rect.height > window.innerHeight) y = window.innerHeight - rect.height - 4;
    menu.style.left = x + 'px';
    menu.style.top = y + 'px';
  }

  function bookmarkItems(node) {
    const parent = state.rootMap[node.parentId];
    return [
      { icon: '↗', label: '在新标签页中打开', action: () => openBookmark(node) },
      { icon: '🕶', label: '在隐身窗口中打开', action: () => openIncognito(node) },
      { icon: '📋', label: '复制网址(C)', action: () => copyUrl(node) },
      'sep',
      { icon: '✏️', label: '修改(E)...', action: () => openEditBookmark(node) },
      { icon: '🗑', label: '删除(D)', action: () => removeNode(node) },
      'sep',
      { icon: '➕', label: '添加网页(G)...', action: () => openAddBookmark(parent) },
      { icon: '📁', label: '添加文件夹(F)...', action: () => openAddFolder(parent) },
      'sep',
      { icon: '↕️', label: '按名称排序', action: () => sortFolder(parent) },
      { icon: '⚙️', label: '管理收藏夹(B)', action: () => openManage() },
    ];
  }

  function folderItems(node) {
    return [
      { icon: '↗', label: '打开文件夹（全部网页）', action: () => openFolderAll(node) },
      'sep',
      { icon: '➕', label: '添加网页(G)...', action: () => openAddBookmark(node) },
      { icon: '📁', label: '添加文件夹(F)...', action: () => openAddFolder(node) },
      { icon: '✏️', label: '重命名', action: () => openRenameFolder(node) },
      { icon: '🗑', label: '删除', action: () => removeNode(node) },
      'sep',
      { icon: '↕️', label: '按名称排序', action: () => sortFolder(node) },
      { icon: '⚙️', label: '管理收藏夹(B)', action: () => openManage() },
    ];
  }

  function hideContextMenu() {
    const menu = $('ctxMenu');
    if (menu) menu.hidden = true;
  }

  function bindGlobalEvents() {
    // 点击空白处关闭右键菜单
    document.addEventListener('click', (e) => {
      const menu = $('ctxMenu');
      if (!menu || menu.hidden) return;
      if (!menu.contains(e.target)) hideContextMenu();
    });
    window.addEventListener('blur', hideContextMenu);

    // Esc 收起浮层（焦点在 iframe 内时也能生效）
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const menu = $('ctxMenu');
      if (menu && !menu.hidden) { hideContextMenu(); return; }
      const mask = $('modalMask');
      if (mask && !mask.hidden) { modalClose(); return; }
      requestClose();
    });

    const cancel = $('modalCancel');
    const mask = $('modalMask');
    if (cancel) cancel.onclick = modalClose;
    if (mask) {
      mask.addEventListener('click', (e) => {
        if (e.target === mask) modalClose();
      });
    }
  }

  async function copyUrl(node) {
    try {
      await navigator.clipboard.writeText(node.url);
      toast('网址已复制');
    } catch {
      toast('复制失败');
    }
  }

  async function removeNode(node) {
    if (node.url) {
      await chrome.bookmarks.remove(node.id);
    } else {
      await chrome.bookmarks.removeTree(node.id);
    }
    toast('已删除');
    await loadTree();
    renderCascade();
  }

  async function sortFolder(folder) {
    if (!folder || !folder.children) return;
    const sorted = [...folder.children].sort((a, b) =>
      (a.title || '').localeCompare(b.title || '', 'zh-CN')
    );
    for (let i = 0; i < sorted.length; i++) {
      await chrome.bookmarks.move(sorted[i].id, { parentId: folder.id, index: i });
    }
    toast('已按名称排序');
    await loadTree();
    renderCascade();
  }

  /* ---------------- 拖拽 ---------------- */

  async function onDropNode(target) {
    if (!state.dragId || state.dragId === target.id) return;
    const drag = state.rootMap[state.dragId];
    if (!drag) return;

    if (target.url) {
      const parent = state.rootMap[target.parentId];
      if (!parent) return;
      const idx = (parent.children || []).findIndex((c) => c.id === target.id);
      await chrome.bookmarks.move(drag.id, { parentId: parent.id, index: Math.max(0, idx) });
    } else {
      await chrome.bookmarks.move(drag.id, { parentId: target.id });
    }
    state.dragId = null;
    await loadTree();
    renderCascade();
  }

  /* ---------------- 对话框 ---------------- */

  function modalOpen(title, bodyHtml) {
    $('modalTitle').textContent = title;
    $('modalBody').innerHTML = bodyHtml;
    $('modalMask').hidden = false;
  }

  function modalClose() {
    const mask = $('modalMask');
    if (mask) mask.hidden = true;
  }

  function openEditBookmark(node) {
    modalOpen('修改书签',
      '<div class="form-row"><label>名称</label><input id="fTitle" type="text" value="' + escapeHtml(node.title || '') + '"></div>' +
      '<div class="form-row"><label>网址</label><input id="fUrl" type="text" value="' + escapeHtml(node.url || '') + '"></div>'
    );
    $('modalOk').onclick = async () => {
      const title = $('fTitle').value.trim();
      const url = $('fUrl').value.trim();
      if (!url) return toast('网址不能为空');
      await chrome.bookmarks.update(node.id, { title, url });
      modalClose();
      toast('已保存');
      await loadTree();
      renderCascade();
    };
  }

  function openAddBookmark(parent) {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const cur = (tabs && tabs[0]) || {};
      modalOpen('添加网页',
        '<div class="form-row"><label>名称</label><input id="fTitle" type="text" value="' +
          escapeHtml(cur.title || '') + '" placeholder="网页标题"></div>' +
        '<div class="form-row"><label>网址</label><input id="fUrl" type="text" value="' +
          escapeHtml(cur.url || '') + '" placeholder="https://"></div>' +
        '<div class="form-row"><label>保存到</label><input id="fParent" type="text" readonly value="' +
          escapeHtml(parent ? nodeName(parent) : '收藏栏') + '"></div>'
      );
      $('modalOk').onclick = async () => {
        const title = $('fTitle').value.trim();
        let url = $('fUrl').value.trim();
        if (!url) return toast('网址不能为空');
        if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
        await chrome.bookmarks.create({
          parentId: parent ? parent.id : state.activeRootId,
          title,
          url,
        });
        modalClose();
        toast('已添加到收藏夹');
        await loadTree();
        renderCascade();
      };
    });
  }

  function openAddFolder(parent) {
    modalOpen('新建文件夹',
      '<div class="form-row"><label>文件夹名称</label><input id="fName" type="text" placeholder="请输入名称"></div>'
    );
    $('modalOk').onclick = async () => {
      const name = $('fName').value.trim();
      if (!name) return toast('名称不能为空');
      await chrome.bookmarks.create({
        parentId: parent ? parent.id : state.activeRootId,
        title: name,
      });
      modalClose();
      toast('文件夹已创建');
      await loadTree();
      renderCascade();
    };
  }

  function openRenameFolder(node) {
    modalOpen('重命名文件夹',
      '<div class="form-row"><label>名称</label><input id="fName" type="text" value="' +
        escapeHtml(node.title || '') + '"></div>'
    );
    $('modalOk').onclick = async () => {
      const name = $('fName').value.trim();
      if (!name) return toast('名称不能为空');
      await chrome.bookmarks.update(node.id, { title: name });
      modalClose();
      toast('已重命名');
      await loadTree();
      renderCascade();
    };
  }

  /* ---------------- 搜索 ---------------- */

  function bindHeader() {
    const input = $('searchInput');
    if (!input) return;
    input.addEventListener('input', () => {
      const q = input.value.trim().toLowerCase();
      $('clearSearch').hidden = !q;
      if (!q) {
        state.searchMode = false;
        $('searchResult').hidden = true;
        $('cascade').hidden = false;
        return;
      }
      state.searchMode = true;
      doSearch(q);
    });
    $('clearSearch').addEventListener('click', () => {
      input.value = '';
      $('clearSearch').hidden = true;
      state.searchMode = false;
      $('searchResult').hidden = true;
      $('cascade').hidden = false;
      input.focus();
    });
  }

  /* 顶部根目录下拉：书签栏 / 其他书签 / 手机收藏 */
  function refreshRootLabel(root) {
    const btn = $('rootBtn');
    if (!btn) return;
    const r = root || state.rootMap[state.activeRootId];
    btn.textContent = nodeName(r || {}) + ' ▾';
  }

  function bindRootSelect() {
    const btn = $('rootBtn');
    if (!btn) return;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const rect = btn.getBoundingClientRect();
      const items = state.roots.map((r) => ({
        icon: r.id === state.activeRootId ? '✓' : '',
        label: nodeName(r) + '（' + ((r.children || []).length) + '）',
        action: () => {
          state.activeRootId = r.id;
          renderCascade();
        },
      }));
      renderMenu(rect.left, rect.bottom + 4, items);
    });
  }

  function doSearch(q) {
    const box = $('searchResult');
    box.innerHTML = '';
    closeFlyouts(0);
    $('cascade').hidden = true;
    box.hidden = false;

    const hits = [];
    const walk = (n) => {
      if (n.url) {
        if ((n.title || '').toLowerCase().includes(q) || (n.url || '').toLowerCase().includes(q)) {
          hits.push(n);
        }
      }
      (n.children || []).forEach(walk);
    };
    state.roots.forEach(walk);

    if (!hits.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.style.position = 'static';
      const f = document.createElement('div');
      f.className = 'empty-folder';
      f.textContent = '🔍';
      const p = document.createElement('p');
      p.textContent = '未找到与“' + q + '”相关的收藏';
      empty.appendChild(f);
      empty.appendChild(p);
      box.appendChild(empty);
      return;
    }

    hits.forEach((node) => {
      const row = document.createElement('div');
      row.className = 'sr-row';

      const img = document.createElement('img');
      img.className = 'favicon';
      img.src = faviconUrl(node.url);
      img.onerror = () => { img.src = DEFAULT_ICON; };
      row.appendChild(img);

      const title = document.createElement('span');
      title.className = 'sr-title';
      title.textContent = nodeName(node);
      title.title = node.url;
      row.appendChild(title);

      const path = document.createElement('span');
      path.className = 'sr-path';
      path.textContent = getPath(node);
      row.appendChild(path);

      row.addEventListener('click', () => openBookmark(node));
      row.addEventListener('auxclick', (e) => {
        if (e.button === 1) { e.preventDefault(); openBookmark(node, false); }
      });
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        state.contextNode = node;
        showContextMenu(e.clientX, e.clientY, node);
      });
      box.appendChild(row);
    });
  }

  /* ---------------- 导入 / 导出 / 收藏栏开关 ---------------- */

  async function refreshBarToggle() {
    const { showBar } = await chrome.storage.local.get({ showBar: false });
    const btn = $('barToggle');
    if (!btn) return;
    btn.classList.toggle('bar-on', showBar);
    btn.title = showBar ? '隐藏页面顶部收藏栏' : '在页面顶部显示收藏栏';
  }

  async function toggleBar() {
    const { showBar } = await chrome.storage.local.get({ showBar: false });
    await chrome.storage.local.set({ showBar: !showBar });
    refreshBarToggle();
    toast(!showBar ? '已在页面顶部显示收藏栏' : '已隐藏收藏栏');
  }

  function bindImportExport() {
    refreshBarToggle();

    const bar = $('barToggle');
    if (bar) bar.addEventListener('click', toggleBar);

    $('addCurrentBtn').addEventListener('click', () => {
      openAddBookmark(state.rootMap[state.activeRootId]);
    });
    $('addFolderBtn').addEventListener('click', () => {
      openAddFolder(state.rootMap[state.activeRootId]);
    });
    $('manageBtn').addEventListener('click', openManage);
    $('closeBtn').addEventListener('click', requestClose);
    $('exportBtn').addEventListener('click', exportHtml);
    $('importBtn').addEventListener('click', () => $('importFile').click());
    $('importFile').addEventListener('change', importHtml);
  }

  /* 关闭弹窗 */
  function requestClose() {
    window.close();
  }

  function exportHtml() {
    const lines = [
      '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
      '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
      '<TITLE>Bookmarks</TITLE>',
      '<H1>Bookmarks</H1>',
      '<DL><p>',
    ];

    const esc = (s) => escapeHtml(s || '');
    const renderNode = (n, indent) => {
      const pad = '    '.repeat(indent);
      if (n.url) {
        lines.push(pad + '<DT><A HREF="' + esc(n.url) + '">' + esc(n.title) + '</A>');
      } else {
        lines.push(pad + '<DT><H3>' + esc(n.title) + '</H3>');
        lines.push(pad + '<DL><p>');
        (n.children || []).forEach((c) => renderNode(c, indent + 1));
        lines.push(pad + '</DL><p>');
      }
    };
    state.roots.forEach((r) => renderNode(r, 1));
    lines.push('</DL><p>');

    const blob = new Blob([lines.join('\n')], { type: 'text/html;charset=utf-8' });
    const a = document.createElement('a');
    const d = new Date();
    const stamp = '' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
    a.href = URL.createObjectURL(blob);
    a.download = '收藏夹_' + stamp + '.html';
    a.click();
    URL.revokeObjectURL(a.href);
    toast('收藏夹已导出');
  }

  async function importHtml(e) {
    const file = e.target.files[0];
    if (!file) return;
    const text = await file.text();
    const doc = new DOMParser().parseFromString(text, 'text/html');
    const root = state.rootMap[state.activeRootId] || state.roots[0];

    let count = 0;
    const importList = async (listEl, parentId) => {
      const children = [...listEl.children];
      for (const el of children) {
        if (el.tagName === 'DT') {
          const a = el.querySelector('A');
          const h3 = el.querySelector('H3');
          const subDl = el.querySelector('DL');
          if (h3) {
            const folder = await chrome.bookmarks.create({ parentId, title: h3.textContent.trim() });
            if (subDl) await importList(subDl, folder.id);
          } else if (a) {
            await chrome.bookmarks.create({
              parentId,
              title: (a.textContent || '').trim(),
              url: a.getAttribute('HREF') || a.getAttribute('href') || '',
            });
            count++;
          }
        }
      }
    };

    const rootDl = doc.querySelector('DL');
    if (rootDl) await importList(rootDl, root.id);

    e.target.value = '';
    toast('导入完成，共 ' + count + ' 个网页');
    await loadTree();
    renderCascade();
  }

  /* ---------------- 对外暴露（供内容脚本调用） ---------------- */

  async function initPanel(rootEl) {
    uiRoot = rootEl || document.body;
    await init();
  }

  async function refreshPanel() {
    await loadTree();
    renderCascade();
  }

  window.__bmInitPanel = initPanel;
  window.__bmRefreshPanel = refreshPanel;

  // 本文件只被 bookmarks.html 引用：进入后直接初始化
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initPanel(document.body));
  } else {
    initPanel(document.body);
  }
})();