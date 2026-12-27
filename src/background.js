const MENU_ID = 'open-fbx-link';

function openViewer(src, openerTab) {
  const url = new URL(chrome.runtime.getURL('viewer.html'));
  if (src) url.searchParams.set('src', src);
  chrome.tabs.create({
    url: url.href,
    ...(openerTab?.id >= 0 && { index: openerTab.index + 1, openerTabId: openerTab.id }),
  });
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: 'Open in FBX Viewer',
      contexts: ['link'],
      // Match-pattern paths are case-sensitive.
      targetUrlPatterns: ['*://*/*.fbx*', '*://*/*.FBX*', '*://*/*.Fbx*'],
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU_ID && info.linkUrl) openViewer(info.linkUrl, tab);
});

chrome.action.onClicked.addListener((tab) => openViewer(null, tab));
