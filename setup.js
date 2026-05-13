// setup.js - Scribal setup tab.
import db from './lib/db.js';
import { readFileAsText, parseWordList, parseWordNetJson, detectFormat } from './lib/parsers.js';
import { CATALOG } from './lib/catalog.js';

async function init() {
  await db.open();
  renderCatalog();
  await refreshStatus();
  bindEvents();
}

// ── Compact catalog rendering ──
function renderCatalog() {
  document.getElementById('catalog-wordlists').innerHTML =
    CATALOG.wordlists.map(renderCard).join('');
  document.getElementById('catalog-dictionaries').innerHTML =
    CATALOG.dictionaries.map(renderCard).join('');
}

function renderCard(item) {
  const stats = [
    item.words || item.entries,
    item.size
  ].filter(Boolean);

  return `
    <div class="catalog-card tier-${escapeHtml(item.tier)}" data-id="${escapeHtml(item.id)}">
      <div class="catalog-name">${escapeHtml(item.name)}</div>
      <div class="catalog-tagline">${escapeHtml(item.tagline)}</div>
      <div class="catalog-stats">
        ${stats.map(s => `<span class="catalog-stat">${escapeHtml(s)}</span>`).join('')}
        <span class="catalog-stat license">${escapeHtml(item.license)}</span>
      </div>
      <div class="catalog-actions">
        <button class="catalog-link" data-show-instructions="${escapeHtml(item.id)}">How to install</button>
      </div>
    </div>
  `;
}

// ── Status ──
async function refreshStatus() {
  const wlInstalled = await db.isPackInstalled('wordlist');
  const wlStatus = document.getElementById('status-wordlist');
  const wlActions = document.getElementById('actions-wordlist');

  if (wlInstalled) {
    const count = await db.count('wordlist');
    wlStatus.classList.add('loaded');
    wlStatus.textContent = `✓ ${count.toLocaleString()} words`;
    wlActions.classList.remove('hidden');
  } else {
    wlStatus.classList.remove('loaded');
    wlStatus.textContent = 'Not loaded';
    wlActions.classList.add('hidden');
  }

  const dInstalled = await db.isPackInstalled('dict');
  const dStatus = document.getElementById('status-dict');
  const dActions = document.getElementById('actions-dict');

  if (dInstalled) {
    const defCount = await db.count('definitions');
    dStatus.classList.add('loaded');
    dStatus.textContent = `✓ ${defCount.toLocaleString()} entries`;
    dActions.classList.remove('hidden');
  } else {
    dStatus.classList.remove('loaded');
    dStatus.textContent = 'Not loaded';
    dActions.classList.add('hidden');
  }
}

// ── Events ──
function bindEvents() {
  setupDropzone('drop-wordlist', 'file-wordlist', handleWordlistUpload);
  setupDropzone('drop-dict', 'file-dict', handleDictUpload);

  document.getElementById('remove-wordlist').addEventListener('click', async () => {
    if (!confirm('Remove the word list?')) return;
    await db.removePack('wordlist', ['wordlist']);
    chrome.runtime.sendMessage({ type: 'CACHE_INVALIDATE' });
    await refreshStatus();
  });

  document.getElementById('remove-dict').addEventListener('click', async () => {
    if (!confirm('Remove the dictionary?')) return;
    await db.removePack('dict', ['definitions', 'thesaurus']);
    chrome.runtime.sendMessage({ type: 'CACHE_INVALIDATE' });
    await refreshStatus();
  });

  document.getElementById('close-tab-btn').addEventListener('click', () => window.close());

  // Delegate clicks for "How to install" buttons
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-show-instructions]');
    if (btn) {
      e.preventDefault();
      showInstructions(btn.dataset.showInstructions);
    }
  });

  // Modal close
  document.getElementById('modal-close').addEventListener('click', hideModal);
  document.getElementById('instructions-modal').addEventListener('click', (e) => {
    if (e.target.id === 'instructions-modal') hideModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hideModal();
  });
}

// ── Instruction modal ──
function findItem(id) {
  return [...CATALOG.wordlists, ...CATALOG.dictionaries].find(x => x.id === id);
}

function showInstructions(id) {
  const item = findItem(id);
  if (!item) return;

  const steps = item.instructions || [];
  const stats = [item.words || item.entries, item.size].filter(Boolean);

  let html = `
    <div class="modal-eyebrow">${escapeHtml(item.tier === 'recommended' ? '★ Recommended' : 'Source')}</div>
    <div class="modal-title">${escapeHtml(item.name)}</div>
    <div class="modal-tagline">${escapeHtml(item.tagline)}</div>
    <div class="modal-meta">
      ${stats.map(s => `<span class="modal-meta-stat">${escapeHtml(s)}</span>`).join('')}
      <span class="modal-meta-stat license">${escapeHtml(item.license)}</span>
    </div>
  `;

  steps.forEach((step, i) => {
    html += `<div class="modal-step">
      <div class="modal-step-num">${i + 1}</div>
      <div class="modal-step-body">
        ${step.step ? `<div class="modal-step-title">${escapeHtml(step.step)}</div>` : ''}
        <div class="modal-step-text">${step.text || ''}</div>
        ${step.link ? `
          <div class="modal-step-link-row">
            <a href="${escapeHtml(step.link.url)}" target="_blank" rel="noopener" class="modal-step-link">
              ${escapeHtml(step.link.label)} ↗
            </a>
            <button class="modal-copy-btn" data-copy="${escapeHtml(step.link.url)}" title="Copy URL">Copy URL</button>
          </div>` : ''}
        ${step.code ? `
          <div class="modal-step-code-wrap">
            <button class="modal-copy-btn modal-copy-code" data-copy-code title="Copy code">Copy</button>
            <pre class="modal-step-code">${escapeHtml(step.code)}</pre>
          </div>` : ''}
      </div>
    </div>`;
  });

  // For the bundled sample, add a "Load now" action
  if (item.isBundled) {
    html += `<div class="modal-action">
      <button class="btn-primary" id="modal-load-sample">Load this sample now</button>
    </div>`;
  } else if (item.url) {
    html += `<div class="modal-action">
      <a href="${escapeHtml(item.url)}" target="_blank" rel="noopener" class="btn-primary">Open source page ↗</a>
    </div>`;
  }

  document.getElementById('modal-content').innerHTML = html;
  document.getElementById('instructions-modal').classList.remove('hidden');

  // Wire copy buttons
  document.querySelectorAll('.modal-copy-btn').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      let text;
      if (btn.hasAttribute('data-copy-code')) {
        text = btn.parentElement.querySelector('pre').textContent;
      } else {
        text = btn.dataset.copy;
      }
      try {
        await navigator.clipboard.writeText(text);
        const original = btn.textContent;
        btn.textContent = '✓ Copied';
        btn.classList.add('copied');
        setTimeout(() => {
          btn.textContent = original;
          btn.classList.remove('copied');
        }, 1500);
      } catch {
        alert('Copy failed — please copy manually.');
      }
    });
  });

  const sampleBtn = document.getElementById('modal-load-sample');
  if (sampleBtn) {
    sampleBtn.addEventListener('click', async () => {
      hideModal();
      await loadBundledSample('dict');
    });
  }
}

function hideModal() {
  document.getElementById('instructions-modal').classList.add('hidden');
}

async function loadBundledSample(type) {
  if (type === 'dict') {
    try {
      const url = chrome.runtime.getURL('sample-dictionary.json');
      const res = await fetch(url);
      const text = await res.text();
      await processDictText(text, 'sample-dictionary.json (bundled)');
    } catch (err) {
      alert('Could not load sample: ' + err.message);
    }
  }
}

function setupDropzone(zoneId, inputId, handler) {
  const zone = document.getElementById(zoneId);
  const input = document.getElementById(inputId);

  zone.addEventListener('click', () => input.click());
  input.addEventListener('change', (e) => {
    if (e.target.files[0]) handler(e.target.files[0]);
  });
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('dragover'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('dragover');
    const file = e.dataTransfer.files[0];
    if (file) handler(file);
  });
}

async function handleWordlistUpload(file) {
  const progress = setupProgress('wordlist');
  try {
    progress(5, 'Reading file…');
    const text = await readFileAsText(file);

    progress(15, 'Parsing words…');
    await yieldToUI();
    const items = parseWordList(text);

    if (items.length === 0) {
      alert('No words found in that file.');
      hideProgress('wordlist');
      return;
    }

    progress(25, `Found ${items.length.toLocaleString()} words. Clearing old data…`);
    await yieldToUI();
    await db.clear('wordlist');

    progress(30, 'Storing in local database…');
    await db.bulkPut('wordlist', items, (done, total) => {
      const pct = 30 + Math.round((done / total) * 65);
      progress(pct, `Storing ${done.toLocaleString()} / ${total.toLocaleString()}`);
    });

    await db.markPackInstalled('wordlist', { name: file.name, count: items.length });
    chrome.runtime.sendMessage({ type: 'CACHE_INVALIDATE' });
    progress(100, 'Done');
    await sleep(500);
    hideProgress('wordlist');
    await refreshStatus();
  } catch (err) {
    alert('Failed: ' + err.message);
    hideProgress('wordlist');
  }
}

async function handleDictUpload(file) {
  try {
    const text = await readFileAsText(file);
    await processDictText(text, file.name);
  } catch (err) {
    alert('Failed: ' + err.message);
    hideProgress('dict');
  }
}

async function processDictText(text, name) {
  const progress = setupProgress('dict');
  try {
    progress(5, 'Reading file…');

    if (detectFormat(text) !== 'json') {
      alert('Dictionary must be a JSON file.');
      hideProgress('dict');
      return;
    }

    progress(15, 'Parsing JSON…');
    await yieldToUI();
    const { definitions, thesaurus } = parseWordNetJson(text);

    if (definitions.length === 0 && thesaurus.length === 0) {
      alert('No usable entries found in that JSON file.');
      hideProgress('dict');
      return;
    }

    progress(25, `Found ${definitions.length.toLocaleString()} entries. Clearing…`);
    await yieldToUI();
    await db.clear('definitions');
    await db.clear('thesaurus');

    if (definitions.length) {
      progress(30, 'Storing definitions…');
      await db.bulkPut('definitions', definitions, (done, total) => {
        const pct = 30 + Math.round((done / total) * 35);
        progress(pct, `Definitions: ${done.toLocaleString()} / ${total.toLocaleString()}`);
      });
    }

    if (thesaurus.length) {
      progress(65, 'Storing thesaurus…');
      await db.bulkPut('thesaurus', thesaurus, (done, total) => {
        const pct = 65 + Math.round((done / total) * 30);
        progress(pct, `Thesaurus: ${done.toLocaleString()} / ${total.toLocaleString()}`);
      });
    }

    await db.markPackInstalled('dict', {
      name,
      definitions: definitions.length,
      thesaurus: thesaurus.length
    });
    chrome.runtime.sendMessage({ type: 'CACHE_INVALIDATE' });
    progress(100, 'Done');
    await sleep(500);
    hideProgress('dict');
    await refreshStatus();
  } catch (err) {
    alert('Failed: ' + err.message);
    hideProgress('dict');
  }
}

function setupProgress(packId) {
  const wrap = document.getElementById(`progress-${packId}`);
  wrap.classList.remove('hidden');
  return (pct, stage) => {
    document.getElementById(`progress-${packId}-fill`).style.width = pct + '%';
    document.getElementById(`progress-${packId}-pct`).textContent = pct + '%';
    document.getElementById(`progress-${packId}-stage`).textContent = stage;
  };
}
function hideProgress(packId) {
  document.getElementById(`progress-${packId}`).classList.add('hidden');
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function yieldToUI() { return new Promise(r => setTimeout(r, 0)); }
function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

init();
