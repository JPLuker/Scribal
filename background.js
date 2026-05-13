// background.js - Scribal service worker.
// Centralized DB access so content scripts on every tab can query without
// each one opening its own connection.

import db from './lib/db.js';
import { getSuggestions } from './lib/spellcheck.js';
import { getContractionFix, isContractionTypo } from './lib/contractions.js';

let dbReady = null;
function ensureDb() {
  if (!dbReady) dbReady = db.open();
  return dbReady;
}

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    chrome.tabs.create({ url: chrome.runtime.getURL('setup.html') });
  }
  chrome.contextMenus.create({
    id: 'scribal-lookup',
    title: 'Look up "%s" in Scribal',
    contexts: ['selection']
  });
  chrome.contextMenus.create({
    id: 'scribal-toggle',
    title: 'Toggle Scribal on this page',
    contexts: ['action']
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === 'scribal-lookup' && info.selectionText) {
    const word = info.selectionText.trim().split(/\s+/)[0];
    await chrome.storage.session.set({ pendingLookup: word });
    if (chrome.action.openPopup) {
      try { await chrome.action.openPopup(); } catch (_) {}
    }
  }
  if (info.menuItemId === 'scribal-toggle') {
    const res = await chrome.storage.local.get('scribalEnabled');
    const enabled = res.scribalEnabled === false ? true : false;
    await chrome.storage.local.set({ scribalEnabled: enabled });
    chrome.tabs.query({}, (tabs) => {
      tabs.forEach(t => {
        chrome.tabs.sendMessage(t.id, { type: 'TOGGLE_ENABLED', enabled }).catch(() => {});
      });
    });
  }
});

// Message router
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleMessage(msg, sender)
    .then(sendResponse)
    .catch((err) => {
      console.error('Scribal message error:', err);
      sendResponse({ ok: true, error: err.message });
    });
  return true; // async
});

async function handleMessage(msg, sender) {
  await ensureDb();

  switch (msg.type) {
    case 'CHECK_WORD': {
      const word = (msg.word || '').toLowerCase();
      if (!word || !await db.isPackInstalled('wordlist')) {
        return { ok: true, suggestions: [] };
      }

      // Read user prefs (default: both features on)
      const prefs = await chrome.storage.local.get(['flagContractions', 'showDidYouMean']);
      const flagContractions = prefs.flagContractions !== false;
      const showDidYouMean = prefs.showDidYouMean !== false;

      // First: check if this looks like a contraction missing its apostrophe.
      // We flag these even when the word IS in the wordlist, because contractions
      // are what users almost always mean.
      const contractionFix = flagContractions ? getContractionFix(word) : null;
      const inWordlist = await db.checkWord(word);

      if (contractionFix) {
        // If the user has added this to their personal dictionary, treat as OK.
        const isPersonal = await db.get('personal', word);
        if (isPersonal) return { ok: true, suggestions: [] };

        const spellSuggestions = inWordlist
          ? []
          : await getSuggestions(word, (w) => db.checkWord(w), 4);
        return {
          ok: false,
          isContraction: true,
          showDidYouMean,
          suggestions: [contractionFix, ...spellSuggestions.filter(s => s !== contractionFix)]
        };
      }

      if (inWordlist) return { ok: true, suggestions: [] };
      const suggestions = await getSuggestions(word, (w) => db.checkWord(w), 5);
      return { ok: false, showDidYouMean, suggestions };
    }

    case 'GET_DEFINITION': {
      const word = (msg.word || '').toLowerCase();
      if (!await db.isPackInstalled('dict')) return null;
      return await db.getDefinition(word);
    }

    case 'GET_THESAURUS': {
      const word = (msg.word || '').toLowerCase();
      if (!await db.isPackInstalled('dict')) return null;
      return await db.getThesaurus(word);
    }

    case 'DICT_AVAILABLE': {
      return { available: await db.isPackInstalled('dict') };
    }

    case 'WORDLIST_AVAILABLE': {
      return { available: await db.isPackInstalled('wordlist') };
    }

    case 'ADD_PERSONAL': {
      if (msg.word) await db.addPersonal(msg.word);
      // Notify all tabs to refresh
      chrome.tabs.query({}, (tabs) => {
        tabs.forEach(t => chrome.tabs.sendMessage(t.id, { type: 'CACHE_INVALIDATE' }).catch(() => {}));
      });
      return { ok: true };
    }

    case 'REMOVE_PERSONAL': {
      if (msg.word) await db.removePersonal(msg.word);
      chrome.tabs.query({}, (tabs) => {
        tabs.forEach(t => chrome.tabs.sendMessage(t.id, { type: 'CACHE_INVALIDATE' }).catch(() => {}));
      });
      return { ok: true };
    }

    case 'LOOKUP_WORD': {
      if (msg.word) await chrome.storage.session.set({ pendingLookup: msg.word });
      return { ok: true };
    }

    case 'OPEN_SETUP': {
      chrome.tabs.create({ url: chrome.runtime.getURL('setup.html') });
      return { ok: true };
    }

    default:
      return { ok: true };
  }
}
