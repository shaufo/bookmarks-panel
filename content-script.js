/* 内容脚本：页面顶部收藏栏条（受弹窗内「收藏栏」开关控制，默认隐藏）
   收藏夹面板本身由 action.default_popup 以原生弹窗形式弹出，无需在此注入。 */

(function () {
  if (window.__bmCsLoaded) return;
  window.__bmCsLoaded = true;

  let barEl = null;
  let popEl = null;
  let tree = [];

  const favicon = (url) => {
    try {
      const u = new URL(url);
      return `https://www.google.com/s2/favicons?domain=${u.hostname}&sz=32`;
    } catch {
      return '';
    }
  };

  async function ensureTree() {
    const res = await chrome.runtime.sendMessage({ type: 'GET_TREE' });
    tree = (res && res.tree) || [];
    return tree;
  }

  function rootByName() {
    const root = tree[0];
    return (root.children || []).find((r) => r.id === '1') || root.children[0];
  }

  function makeItem(node) {
    const item = document.createElement('div');
    item.className = 'bm-item';

    if (node.url) {
      const img = document.createElement('img');
      img.src = favicon(node.url);
      img.onerror = () => { img.style.visibility = 'hidden'; };
      item.appendChild(img);
    } else {
      const f = document.createElement('span');
      f.className = 'bm-folder-ico';
      item.appendChild(f);
    }

    const label = document.createElement('span');
    label.textContent = node.title || '未命名';
    label.title = node.url || node.title || '';
    item.appendChild(label);

    if (!node.url) {
      const arrow = document.createElement('span');
      arrow.className = 'bm-arrow';
      arrow.textContent = '▶';
      item.appendChild(arrow);
    }

    item.addEventListener('click', (e) => {
      e.stopPropagation();
      if (node.url) {
        window.open(node.url, '_blank');
      } else {
        togglePop(node, item);
      }
    });

    if (!node.url) {
      item.addEventListener('mouseenter', () => showPop(node, item));
    }
    return item;
  }

  function showPop(folder, itemEl) {
    removePop();
    popEl = document.createElement('div');
    popEl.id = 'bm360-pop';
    const children = folder.children || [];
    if (!children.length) {
      const empty = document.createElement('div');
      empty.className = 'bm-item';
      empty.textContent = '（空文件夹）';
      popEl.appendChild(empty);
    }
    children.forEach((c) => popEl.appendChild(makeItem(c)));

    const rect = itemEl.getBoundingClientRect();
    popEl.style.left = Math.min(rect.left, window.innerWidth - 240) + 'px';
    popEl.style.top = '34px';
    document.body.appendChild(popEl);

    popEl.addEventListener('mouseleave', removePop);
  }

  function togglePop(folder, itemEl) {
    if (popEl) { removePop(); return; }
    showPop(folder, itemEl);
  }

  function removePop() {
    if (popEl) { popEl.remove(); popEl = null; }
  }

  async function renderBar() {
    await ensureTree();
    if (!barEl) {
      barEl = document.createElement('div');
      barEl.id = 'bm360-bar';

      const toggle = document.createElement('div');
      toggle.className = 'bm-toggle';
      toggle.title = '折叠收藏栏';
      toggle.textContent = '—';
      toggle.addEventListener('click', () => {
        barEl.style.display = barEl.style.display === 'none' ? 'flex' : 'none';
      });
      barEl.appendChild(toggle);
      document.body.appendChild(barEl);
    }

    const bar = rootByName();
    [...barEl.querySelectorAll('.bm-item')].forEach((n) => n.remove());
    (bar?.children || []).forEach((n) => barEl.appendChild(makeItem(n)));
  }

  async function initBar() {
    const { showBar } = await chrome.storage.local.get({ showBar: false });
    if (showBar) {
      await renderBar();
    } else if (barEl) {
      barEl.remove();
      barEl = null;
      removePop();
    }
  }

  chrome.storage.local.onChanged.addListener((changes) => {
    if (changes.showBar) initBar();
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'TREE_CHANGED' && barEl) renderBar();
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initBar);
  } else {
    initBar();
  }
})();