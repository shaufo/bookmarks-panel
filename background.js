/* Service Worker：扩展初始化
   工具栏图标点击后由 action.default_popup 直接弹出 bookmarks.html，
   原生弹窗会自动紧贴图标正下方显示，因此这里不再处理点击事件。 */

chrome.runtime.onInstalled.addListener(async () => {
  const storage = await chrome.storage.local.get({ showBar: false, barFolder: null });
  await chrome.storage.local.set(storage);
});

/* 内容脚本无法直接访问 chrome.bookmarks，由后台代取书签树 */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'GET_TREE') {
    chrome.bookmarks.getTree().then((tree) => sendResponse({ tree }));
    return true; // 异步应答
  }
  return false;
});

/* 书签变动时通知各页刷新顶部收藏栏 */
function broadcastTreeChanged() {
  chrome.tabs.query({}, (tabs) => {
    (tabs || []).forEach((t) => {
      if (t.id == null) return;
      chrome.tabs.sendMessage(t.id, { type: 'TREE_CHANGED' }).catch(() => {});
    });
  });
}

['onCreated', 'onRemoved', 'onChanged', 'onMoved', 'onChildrenReordered'].forEach((ev) => {
  const api = chrome.bookmarks[ev];
  if (api && api.addListener) api.addListener(broadcastTreeChanged);
});