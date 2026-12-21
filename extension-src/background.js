// Le clic sur l'icône affiche ou cache le panneau flottant sur la page ouverte.
// Sur un site autorisé (au scan, ou « Garder le bac sur ce site »), le panneau revient tout seul après un changement de page.

const SCRIPT_ID = 'bac-overlay';

async function syncRegistration() {
  const { origins = [] } = await chrome.permissions.getAll();
  const sites = origins.filter((o) => /^https?:/.test(o));
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });
  if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
  if (sites.length) await chrome.scripting.registerContentScripts([{ id: SCRIPT_ID, matches: sites, js: ['content.js'], runAt: 'document_idle' }]);
}

chrome.runtime.onInstalled.addListener(syncRegistration);
chrome.runtime.onStartup.addListener(syncRegistration);
chrome.permissions.onAdded.addListener(syncRegistration);
chrome.permissions.onRemoved.addListener(syncRegistration);

chrome.action.onClicked.addListener(async (tab) => {
  // Pas de panneau sur les pages de Chrome lui-même : le bac complet s'ouvre dans un onglet.
  if (!/^https?:/.test(tab.url ?? '')) return chrome.tabs.create({ url: chrome.runtime.getURL('index.html') });
  try {
    const [{ result: present }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => !!globalThis.__bacOverlay });
    if (!present) await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: (fresh) => (fresh ? globalThis.__bacOverlay.show() : globalThis.__bacOverlay.toggle()), args: [!present] });
  } catch {
    chrome.tabs.create({ url: chrome.runtime.getURL('index.html') });
  }
});

// Le panneau demande d'ouvrir le bac complet dans un onglet.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg === 'open-full') chrome.tabs.create({ url: chrome.runtime.getURL('index.html') });
});
