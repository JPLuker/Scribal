// popup.js - Scribal popup. Lookups, in-popup spell check w/ suggestions, personal dictionary.
import db from './lib/db.js';
import { getSuggestions, tokenize } from './lib/spellcheck.js';
import { getContractionFix } from './lib/contractions.js';

let currentWord = '';

async function init() {
  await db.open();

  const wordlistInstalled = await db.isPackInstalled('wordlist');
  const dictInstalled = await db.isPackInstalled('dict');

  if (wordlistInstalled || dictInstalled) {
    showApp();
    await loadEnabledToggle();
  } else {
    showEmpty();
  }

  bindEvents();

  // Pre-fill word if context menu sent one
  try {
    const session = await chrome.storage.session.get('pendingLookup');
    if (session.pendingLookup) {
      document.getElementById('search-input').value = session.pendingLookup;
      await chrome.storage.session.remove('pendingLookup');
      if (wordlistInstalled || dictInstalled) doSearch();
    }
  } catch (_) {}
}

function showEmpty() {
  document.getElementById('empty-screen').classList.remove('hidden');
  document.getElementById('app-screen').classList.add('hidden');
}
function showApp() {
  document.getElementById('empty-screen').classList.add('hidden');
  document.getElementById('app-screen').classList.remove('hidden');
}
function openSetupTab() {
  chrome.tabs.create({ url: chrome.runtime.getURL('setup.html') });
  window.close();
}

async function loadEnabledToggle() {
  const res = await chrome.storage.local.get('scribalEnabled');
  document.getElementById('enabled-toggle').checked = res.scribalEnabled !== false;
}

function bindEvents() {
  document.getElementById('open-setup-btn').addEventListener('click', openSetupTab);
  document.getElementById('settings-btn').addEventListener('click', openSetupTab);

  document.getElementById('enabled-toggle').addEventListener('change', async (e) => {
    const enabled = e.target.checked;
    await chrome.storage.local.set({ scribalEnabled: enabled });
    chrome.tabs.query({}, (tabs) => {
      tabs.forEach(t => chrome.tabs.sendMessage(t.id, { type: 'TOGGLE_ENABLED', enabled }).catch(() => {}));
    });
  });

  document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.panel').forEach(p => p.classList.add('hidden'));
      tab.classList.add('active');
      document.getElementById('panel-' + tab.dataset.tab).classList.remove('hidden');

      if (tab.dataset.tab === 'personal') {
        loadPersonalList();
        loadPrefs();
      }
      if (currentWord) {
        if (tab.dataset.tab === 'define') showDefinition(currentWord);
        if (tab.dataset.tab === 'thesaurus') showThesaurus(currentWord);
      }
    });
  });

  const input = document.getElementById('search-input');
  document.getElementById('search-btn').addEventListener('click', doSearch);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });

  document.getElementById('spell-btn').addEventListener('click', doSpellCheck);
  document.getElementById('spell-clear').addEventListener('click', () => {
    document.getElementById('spell-textarea').value = '';
    document.getElementById('spell-results').innerHTML = '';
  });

  // Preference toggles
  document.getElementById('pref-didyoumean').addEventListener('change', async (e) => {
    await chrome.storage.local.set({ showDidYouMean: e.target.checked });
    notifyAllTabs('CACHE_INVALIDATE');
  });
  document.getElementById('pref-contractions').addEventListener('change', async (e) => {
    await chrome.storage.local.set({ flagContractions: e.target.checked });
    notifyAllTabs('CACHE_INVALIDATE');
  });
}

function notifyAllTabs(type) {
  chrome.tabs.query({}, (tabs) => {
    tabs.forEach(t => chrome.tabs.sendMessage(t.id, { type }).catch(() => {}));
  });
}

async function loadPrefs() {
  const prefs = await chrome.storage.local.get(['showDidYouMean', 'flagContractions']);
  document.getElementById('pref-didyoumean').checked = prefs.showDidYouMean !== false;
  document.getElementById('pref-contractions').checked = prefs.flagContractions !== false;
}

async function doSearch() {
  const word = document.getElementById('search-input').value.trim().toLowerCase();
  if (!word) return;
  currentWord = word;
  await showDefinition(word);
  await showThesaurus(word);
}

async function showDefinition(word) {
  const empty = document.getElementById('define-empty');
  const result = document.getElementById('define-result');

  if (!(await db.isPackInstalled('dict'))) {
    empty.classList.remove('hidden');
    result.classList.add('hidden');
    empty.querySelector('.empty-text').innerHTML =
      'Load a dictionary in <a href="#" id="link-setup-1">Settings</a> to see definitions.';
    document.getElementById('link-setup-1')?.addEventListener('click', (e) => { e.preventDefault(); openSetupTab(); });
    return;
  }

  const data = await db.getDefinition(word);
  if (!data) {
    empty.classList.remove('hidden');
    result.classList.add('hidden');
    empty.querySelector('.empty-text').textContent = `No definition found for "${word}".`;
    return;
  }

  empty.classList.add('hidden');
  result.classList.remove('hidden');

  let html = `<div class="word-header">
    <div class="word-title">${escapeHtml(data.word)}</div>`;
  if (data.phonetic) {
    html += `<div class="word-meta"><span class="phonetic">${escapeHtml(data.phonetic)}</span></div>`;
  }
  html += '</div>';

  for (const entry of data.entries || []) {
    html += `<div class="pos-block">
      <div class="pos-label">${escapeHtml(entry.pos || '')}</div>`;
    (entry.definitions || []).forEach((def, i) => {
      html += `<div class="def-item">
        <div class="def-num">${i + 1}.</div>
        <div>
          <div class="def-text">${escapeHtml(def.text || '')}</div>
          ${def.example ? `<div class="def-example">${escapeHtml(def.example)}</div>` : ''}
        </div>
      </div>`;
    });
    html += '</div>';
  }
  result.innerHTML = html;
}

async function showThesaurus(word) {
  const empty = document.getElementById('thesaurus-empty');
  const result = document.getElementById('thesaurus-result');

  if (!(await db.isPackInstalled('dict'))) {
    empty.classList.remove('hidden');
    result.classList.add('hidden');
    empty.querySelector('.empty-text').innerHTML =
      'Load a dictionary in <a href="#" id="link-setup-2">Settings</a> to see thesaurus.';
    document.getElementById('link-setup-2')?.addEventListener('click', (e) => { e.preventDefault(); openSetupTab(); });
    return;
  }

  const data = await db.getThesaurus(word);
  if (!data || ((!data.synonyms?.length) && (!data.antonyms?.length))) {
    empty.classList.remove('hidden');
    result.classList.add('hidden');
    empty.querySelector('.empty-text').textContent = `No thesaurus data for "${word}".`;
    return;
  }

  empty.classList.add('hidden');
  result.classList.remove('hidden');

  let html = `<div class="word-header"><div class="word-title">${escapeHtml(data.word)}</div></div>`;
  if (data.synonyms?.length) {
    html += `<div class="section-head">Synonyms</div><div class="chips">`;
    data.synonyms.forEach(s => {
      html += `<div class="chip" data-word="${escapeHtml(s)}">${escapeHtml(s)}</div>`;
    });
    html += '</div>';
  }
  if (data.antonyms?.length) {
    html += `<div class="section-head">Antonyms</div><div class="chips">`;
    data.antonyms.forEach(a => {
      html += `<div class="chip antonym" data-word="${escapeHtml(a)}">${escapeHtml(a)}</div>`;
    });
    html += '</div>';
  }
  result.innerHTML = html;

  result.querySelectorAll('.chip').forEach(chip => {
    chip.addEventListener('click', () => {
      const w = chip.dataset.word;
      document.getElementById('search-input').value = w;
      currentWord = w;
      showDefinition(w);
      showThesaurus(w);
    });
  });
}

// ─── Spell check with suggestions ───
async function doSpellCheck() {
  const text = document.getElementById('spell-textarea').value.trim();
  const resultsEl = document.getElementById('spell-results');
  if (!text) { resultsEl.innerHTML = ''; return; }

  if (!(await db.isPackInstalled('wordlist'))) {
    resultsEl.innerHTML = `<div class="spell-error">
      <div class="spell-error-word">No word list loaded</div>
      <div class="spell-error-note">Open ⚙ Settings to load one.</div>
    </div>`;
    return;
  }

  resultsEl.innerHTML = '<div class="not-found">Checking…</div>';

  const tokens = tokenize(text);
  const unique = [...new Set(tokens.map(t => t.word.toLowerCase()))];

  const errors = [];
  for (const word of unique) {
    if (word.length < 2) continue;

    const contractionFix = getContractionFix(word);
    const inWordlist = await db.checkWord(word);

    if (contractionFix) {
      // Check personal dict — if user explicitly added it, don't flag
      const isPersonal = await db.get('personal', word);
      if (isPersonal) continue;
      const spellSuggestions = inWordlist
        ? []
        : await getSuggestions(word, (w) => db.checkWord(w), 4);
      errors.push({
        word,
        suggestions: [contractionFix, ...spellSuggestions.filter(s => s !== contractionFix)],
        isContraction: true
      });
      continue;
    }

    if (!inWordlist) {
      const suggestions = await getSuggestions(word, (w) => db.checkWord(w), 5);
      errors.push({ word, suggestions });
    }
  }

  if (errors.length === 0) {
    resultsEl.innerHTML = `
      <div class="spell-summary">${unique.length} unique words checked</div>
      <div class="spell-ok">✓ No spelling errors found</div>`;
    return;
  }

  let html = `<div class="spell-summary">${errors.length} possible ${errors.length === 1 ? 'error' : 'errors'} in ${unique.length} unique words</div>
    <div class="spell-error-list">`;
  errors.forEach((e, idx) => {
    const suggestionHtml = e.suggestions.length
      ? `<div class="spell-suggestions">
          ${e.suggestions.map(s => `<button class="spell-suggest-chip" data-replace="${escapeHtml(e.word)}" data-with="${escapeHtml(s)}">${escapeHtml(s)}</button>`).join('')}
        </div>`
      : `<div class="spell-error-note">No suggestions</div>`;
    const badge = e.isContraction
      ? `<span class="spell-error-badge">missing '</span>`
      : '';
    html += `<div class="spell-error" data-idx="${idx}">
      <div class="spell-error-head">
        <div class="spell-error-word">✗ ${escapeHtml(e.word)} ${badge}</div>
        <button class="spell-add-btn" data-add="${escapeHtml(e.word)}">＋ Add</button>
      </div>
      ${suggestionHtml}
    </div>`;
  });
  html += '</div>';
  resultsEl.innerHTML = html;

  // Wire suggestion clicks → replace in textarea
  resultsEl.querySelectorAll('.spell-suggest-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      const from = btn.dataset.replace;
      const to = btn.dataset.with;
      const ta = document.getElementById('spell-textarea');
      const regex = new RegExp(`\\b${escapeRegex(from)}\\b`, 'gi');
      ta.value = ta.value.replace(regex, to);
      doSpellCheck();
    });
  });

  // Wire "Add" → personal dictionary
  resultsEl.querySelectorAll('.spell-add-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      await db.addPersonal(btn.dataset.add);
      chrome.runtime.sendMessage({ type: 'CACHE_INVALIDATE' });
      doSpellCheck();
    });
  });
}

// ─── Personal dictionary view ───
async function loadPersonalList() {
  const container = document.getElementById('personal-list');
  const items = await db.getAllPersonal();
  if (items.length === 0) {
    container.innerHTML = `<div class="empty-state">
      <div class="empty-icon">📝</div>
      <div class="empty-text">Your personal dictionary is empty. Add words via the spell checker or by clicking misspellings on any page.</div>
    </div>`;
    return;
  }
  items.sort((a, b) => a.word.localeCompare(b.word));
  container.innerHTML = `<div class="personal-grid">
    ${items.map(it => `
      <div class="personal-item">
        <span>${escapeHtml(it.word)}</span>
        <button class="personal-remove" data-word="${escapeHtml(it.word)}" title="Remove">×</button>
      </div>
    `).join('')}
  </div>`;

  container.querySelectorAll('.personal-remove').forEach(btn => {
    btn.addEventListener('click', async () => {
      await db.removePersonal(btn.dataset.word);
      chrome.runtime.sendMessage({ type: 'CACHE_INVALIDATE' });
      loadPersonalList();
    });
  });
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

init();
