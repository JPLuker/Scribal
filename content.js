// content.js - Scribal inline spell check.
// Architecture notes:
//   - Uses `pointerdown` instead of `mousedown` so we run before editors that
//     hook mousedown to manipulate selection (ProseMirror, Lexical, etc).
//   - Saves the active field at popover-show time. Don't trust `activeField`
//     at replace-time; the editor may have stolen focus and changed it.
//   - Uses event delegation on the popover root for all interactions.
//   - For contenteditable, manipulates the DOM directly with a Range and
//     dispatches a beforeinput event so frameworks pick up the change.
(() => {
  if (window.__scribalLoaded) return;
  window.__scribalLoaded = true;

  let enabled = true;
  let cache = new Map();
  let activeField = null;
  let popoverState = null; // { field, miss }
  let popover = null;
  let overlay = null;
  let checkTimer = null;
  const mirrorCache = new WeakMap();

  // ── Setup ──
  function createOverlay() {
    const el = document.createElement('div');
    el.className = 'scribal-overlay';
    document.documentElement.appendChild(el);
    return el;
  }

  function createPopover() {
    const el = document.createElement('div');
    el.className = 'scribal-popover';
    el.style.display = 'none';
    document.documentElement.appendChild(el);

    // Log any click that touches the popover for debugging
    el.addEventListener('click', (e) => {
    }, true);

    // Delegated handler for tabs and footer actions (suggestions have their
    // own direct handlers attached when rendered)
    el.addEventListener('click', handlePopoverClick, false);

    return el;
  }

  function handlePopoverClick(e) {
    if (!popoverState) {
      return;
    }

    // Tab switching
    const tab = e.target.closest('.scribal-tab');
    if (tab) {
      const tabName = tab.dataset.tab;
      popover.querySelectorAll('.scribal-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      const body = popover.querySelector('.scribal-pop-body');
      body.innerHTML = '';
      if (tabName === 'correct') renderCorrectPanel(body, popoverState.miss);
      else if (tabName === 'dict') renderDictPanel(body, popoverState.miss.word);
      return;
    }

    // Suggestion clicked
    const suggest = e.target.closest('.scribal-suggest');
    if (suggest) {
      const replacement = suggest.dataset.word;
      const replaceAll = popover.querySelector('#scribal-replace-all')?.checked;
      doReplace(popoverState.field, popoverState.miss, replacement, replaceAll);
      hidePopover();
      return;
    }

    // Footer actions
    const action = e.target.closest('[data-action]');
    if (action) {
      const what = action.dataset.action;
      if (what === 'add') {
        sendMsg('ADD_PERSONAL', { word: popoverState.miss.word });
        cache.set(popoverState.miss.word.toLowerCase(), { ok: true, suggestions: [] });
      } else if (what === 'ignore') {
        cache.set(popoverState.miss.word.toLowerCase(), { ok: true, suggestions: [] });
      }
      hidePopover();
      scheduleRecheck();
      return;
    }
  }

  function hidePopover() {
    if (popover) popover.style.display = 'none';
    popoverState = null;
  }

  // Click-outside-to-dismiss. We listen on click (not pointerdown) so we
  // don't fight with the popover's own click handlers.
  document.addEventListener('click', (e) => {
    if (!popover || popover.style.display === 'none') return;
    if (popover.contains(e.target)) return;
    if (e.target.classList && e.target.classList.contains('scribal-underline')) return;
    hidePopover();
  }, false);

  // ── Background communication ──
  function check(word) {
    if (cache.has(word)) return Promise.resolve(cache.get(word));
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: 'CHECK_WORD', word }, (res) => {
          if (chrome.runtime.lastError || !res) {
            resolve({ ok: true, suggestions: [] });
            return;
          }
          cache.set(word, res);
          resolve(res);
        });
      } catch {
        resolve({ ok: true, suggestions: [] });
      }
    });
  }

  function sendMsg(type, payload = {}) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type, ...payload }, (res) => resolve(res || null));
      } catch { resolve(null); }
    });
  }

  // ── Field detection ──
  function isEditable(el) {
    if (!el) return false;
    if (el.isContentEditable) return true;
    const tag = el.tagName;
    if (tag === 'TEXTAREA') return true;
    if (tag === 'INPUT') {
      const t = (el.type || 'text').toLowerCase();
      return ['text', 'search', 'email', 'url', 'tel', ''].includes(t);
    }
    return false;
  }

  function getFieldText(el) {
    return el.isContentEditable ? (el.innerText || '') : (el.value || '');
  }

  function tokenize(text) {
    const tokens = [];
    const regex = /\b[a-zA-Z][a-zA-Z']*\b/g;
    let m;
    while ((m = regex.exec(text)) !== null) {
      tokens.push({ word: m[0], start: m.index, end: m.index + m[0].length });
    }
    return tokens;
  }

  // ── Spell-check current field ──
  async function checkField(field) {
    if (!enabled) { clearOverlay(); return; }
    if (!field || !document.body.contains(field)) return;

    const text = getFieldText(field);
    const tokens = tokenize(text);
    const misspellings = [];

    for (const t of tokens.slice(0, 500)) {
      const lower = t.word.toLowerCase();
      if (lower.length < 2) continue;
      const res = await check(lower);
      if (!res.ok) misspellings.push({
        ...t,
        suggestions: res.suggestions || [],
        isContraction: !!res.isContraction,
        showDidYouMean: res.showDidYouMean !== false
      });
    }

    paintUnderlines(field, misspellings);
  }

  function clearOverlay() {
    if (overlay) overlay.innerHTML = '';
  }

  function paintUnderlines(field, misspellings) {
    if (!overlay) overlay = createOverlay();
    overlay.innerHTML = '';
    if (!misspellings.length) return;
    if (field.isContentEditable) paintContentEditable(field, misspellings);
    else paintTextarea(field, misspellings);
  }

  function paintContentEditable(field, misspellings) {
    const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT, null);
    const textNodes = [];
    let n;
    while ((n = walker.nextNode())) textNodes.push(n);

    for (const miss of misspellings) {
      const range = findRange(textNodes, miss.start, miss.end);
      if (!range) continue;
      const rects = range.getClientRects();
      for (const r of rects) addUnderline(r, miss, field);
    }
  }

  function findRange(textNodes, start, end) {
    let pos = 0;
    let startNode = null, startOffset = 0, endNode = null, endOffset = 0;
    for (const node of textNodes) {
      const len = node.textContent.length;
      if (startNode === null && pos + len >= start) {
        startNode = node;
        startOffset = start - pos;
      }
      if (endNode === null && pos + len >= end) {
        endNode = node;
        endOffset = end - pos;
        break;
      }
      pos += len;
    }
    if (!startNode || !endNode) return null;
    try {
      const r = document.createRange();
      r.setStart(startNode, startOffset);
      r.setEnd(endNode, endOffset);
      return r;
    } catch { return null; }
  }

  function paintTextarea(field, misspellings) {
    let mirror = mirrorCache.get(field);
    if (!mirror) {
      mirror = document.createElement('div');
      mirror.className = 'scribal-mirror';
      document.documentElement.appendChild(mirror);
      mirrorCache.set(field, mirror);
    }

    const cs = window.getComputedStyle(field);
    const props = [
      'fontFamily','fontSize','fontWeight','fontStyle','letterSpacing','textTransform',
      'lineHeight','padding','border','boxSizing','wordWrap','wordBreak','textIndent'
    ];
    for (const p of props) mirror.style[p] = cs[p];
    mirror.style.width = field.clientWidth + 'px';
    mirror.style.height = field.clientHeight + 'px';
    mirror.style.whiteSpace = 'pre-wrap';
    mirror.style.wordWrap = 'break-word';

    const rect = field.getBoundingClientRect();
    mirror.style.left = (rect.left + window.scrollX) + 'px';
    mirror.style.top = (rect.top + window.scrollY) + 'px';

    const text = field.value;
    mirror.innerHTML = '';

    let pos = 0;
    for (const miss of misspellings) {
      mirror.appendChild(document.createTextNode(text.slice(pos, miss.start)));
      const span = document.createElement('span');
      span.textContent = text.slice(miss.start, miss.end);
      span.dataset.misspelling = '1';
      mirror.appendChild(span);
      pos = miss.end;
    }
    mirror.appendChild(document.createTextNode(text.slice(pos)));

    const scrollTop = field.scrollTop;
    const scrollLeft = field.scrollLeft;

    const spans = mirror.querySelectorAll('[data-misspelling]');
    spans.forEach((span, i) => {
      const rects = span.getClientRects();
      for (const r of rects) {
        addUnderline({
          left: r.left - scrollLeft,
          top: r.top - scrollTop,
          width: r.width,
          height: r.height,
          bottom: r.bottom - scrollTop,
          right: r.right - scrollLeft
        }, misspellings[i], field);
      }
    });
  }

  function addUnderline(rect, miss, field) {
    const u = document.createElement('div');
    u.className = 'scribal-underline';
    u.style.left = (rect.left + window.scrollX) + 'px';
    u.style.top = (rect.top + window.scrollY) + 'px';
    u.style.width = rect.width + 'px';
    u.style.height = rect.height + 'px';
    u.title = `"${miss.word}" — click for suggestions`;

    // CRITICAL: Open the popover on CLICK (not pointerdown).
    // If we open on pointerdown, the click sequence that follows
    // (pointerup + click) targets the popover, not the underline,
    // which confuses the browser's click-dispatch logic and prevents
    // suggestion buttons from receiving the click.
    // By the time `click` fires here, the pointer sequence is complete,
    // and any subsequent click on the popover starts fresh.
    u.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      showPopover(rect, miss, field);
    }, true);

    // Also prevent mousedown from moving focus away from the field.
    // We do NOT preventDefault here — that would block the click.
    // We just stopPropagation so the field's own mousedown doesn't fire.
    u.addEventListener('mousedown', (e) => {
      e.stopPropagation();
    }, true);

    overlay.appendChild(u);
  }

  // ── Popover ──
  async function showPopover(rect, miss, field) {
    if (!popover) popover = createPopover();
    popover.innerHTML = '';
    popoverState = { field, miss };

    const dictAvail = (await sendMsg('DICT_AVAILABLE'))?.available || false;
    const label = miss.isContraction ? 'Missing apostrophe' : 'Possible misspelling';

    const header = document.createElement('div');
    header.className = 'scribal-pop-header';
    header.innerHTML = `
      <div class="scribal-pop-title">
        <span class="scribal-pop-error">${escapeHtml(miss.word)}</span>
        <span class="scribal-pop-label">${label}</span>
      </div>
      <div class="scribal-pop-tabs">
        <button class="scribal-tab active" data-tab="correct" type="button">Correct</button>
        ${dictAvail ? '<button class="scribal-tab" data-tab="dict" type="button">Dictionary</button>' : ''}
      </div>
    `;
    popover.appendChild(header);

    const body = document.createElement('div');
    body.className = 'scribal-pop-body';
    popover.appendChild(body);

    const footer = document.createElement('div');
    footer.className = 'scribal-pop-footer';
    footer.innerHTML = `
      <button class="scribal-link-btn" data-action="add" type="button">＋ Add to my dictionary</button>
      <button class="scribal-link-btn" data-action="ignore" type="button">Ignore</button>
    `;
    popover.appendChild(footer);

    renderCorrectPanel(body, miss);

    // Position
    popover.style.display = 'block';
    popover.style.left = '0px';
    popover.style.top = '0px';
    const popRect = popover.getBoundingClientRect();

    let left = rect.left + window.scrollX;
    let top = rect.bottom + window.scrollY + 6;

    if (left + popRect.width > window.innerWidth + window.scrollX - 8) {
      left = window.innerWidth + window.scrollX - popRect.width - 8;
    }
    if (left < window.scrollX + 8) left = window.scrollX + 8;
    if (top + popRect.height > window.innerHeight + window.scrollY - 8) {
      top = rect.top + window.scrollY - popRect.height - 6;
    }
    popover.style.left = left + 'px';
    popover.style.top = top + 'px';
  }

  function renderCorrectPanel(body, miss) {
    if (!miss.suggestions || miss.suggestions.length === 0) {
      body.innerHTML = `<div class="scribal-empty">No suggestions found</div>`;
      return;
    }

    const showPrompt = miss.showDidYouMean !== false;

    if (!showPrompt) {
      // User disabled the "did you mean" prompt — show the old flat list
      body.innerHTML = `<div class="scribal-suggestions">
        ${miss.suggestions.map(s => `<button class="scribal-suggest" data-word="${escapeHtml(s)}" type="button">${escapeHtml(s)}</button>`).join('')}
      </div>
      <div class="scribal-replace-all-row">
        <label class="scribal-checkbox">
          <input type="checkbox" id="scribal-replace-all"/>
          <span>Replace all instances in this field</span>
        </label>
      </div>`;
      wireSuggestionButtons(body);
      return;
    }

    const [top, ...rest] = miss.suggestions;
    const prompt = miss.isContraction
      ? 'Did you forget an apostrophe?'
      : 'Did you mean this?';

    const restHtml = rest.length
      ? `<div class="scribal-other-label">Other suggestions</div>
         <div class="scribal-suggestions">
           ${rest.map(s => `<button class="scribal-suggest" data-word="${escapeHtml(s)}" type="button">${escapeHtml(s)}</button>`).join('')}
         </div>`
      : '';

    const disableLink = miss.isContraction
      ? '<button class="scribal-disable-hint" data-disable="contractions" type="button">Stop flagging missing apostrophes</button>'
      : '<button class="scribal-disable-hint" data-disable="didyoumean" type="button">Hide "Did you mean" prompts</button>';

    body.innerHTML = `
      <div class="scribal-prompt">${escapeHtml(prompt)}</div>
      <button class="scribal-suggest scribal-suggest-primary" data-word="${escapeHtml(top)}" type="button">
        <span class="scribal-suggest-primary-word">${escapeHtml(top)}</span>
        <span class="scribal-suggest-primary-action">Apply</span>
      </button>
      <div class="scribal-disable-row">${disableLink}</div>
      ${restHtml}
      <div class="scribal-replace-all-row">
        <label class="scribal-checkbox">
          <input type="checkbox" id="scribal-replace-all"/>
          <span>Replace all instances in this field</span>
        </label>
      </div>
    `;

    wireSuggestionButtons(body);

    // Wire the "disable this hint" button
    const disableBtn = body.querySelector('.scribal-disable-hint');
    if (disableBtn) {
      disableBtn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const what = disableBtn.dataset.disable;
        if (what === 'contractions') {
          await chrome.storage.local.set({ flagContractions: false });
        } else if (what === 'didyoumean') {
          await chrome.storage.local.set({ showDidYouMean: false });
        }
        sendMsg('CACHE_INVALIDATE');
        hidePopover();
      });
    }
  }

  function wireSuggestionButtons(body) {
    body.querySelectorAll('.scribal-suggest').forEach(btn => {
      const replacement = btn.dataset.word;
      ['click', 'mouseup', 'pointerup'].forEach(evt => {
        btn.addEventListener(evt, (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (evt === 'click' || evt === 'mouseup') {
            if (btn.dataset.fired) return;
            btn.dataset.fired = '1';
            const replaceAll = body.querySelector('#scribal-replace-all')?.checked;
            doReplace(popoverState.field, popoverState.miss, replacement, replaceAll);
            hidePopover();
          }
        }, true);
      });
    });
  }

  async function renderDictPanel(body, word) {
    body.innerHTML = `<div class="scribal-loading">Looking up…</div>`;
    const def = await sendMsg('GET_DEFINITION', { word });
    const thes = await sendMsg('GET_THESAURUS', { word });

    if (!def && !thes) {
      body.innerHTML = `<div class="scribal-empty">No dictionary entry for "${escapeHtml(word)}"</div>`;
      return;
    }

    let html = '';
    if (def) {
      if (def.phonetic) html += `<div class="scribal-phonetic">${escapeHtml(def.phonetic)}</div>`;
      for (const entry of def.entries || []) {
        html += `<div class="scribal-pos">${escapeHtml(entry.pos || '')}</div>`;
        (entry.definitions || []).slice(0, 2).forEach((d, i) => {
          html += `<div class="scribal-def">
            <span class="scribal-def-num">${i + 1}.</span>
            <span>${escapeHtml(d.text || '')}</span>
          </div>`;
        });
      }
    }
    if (thes) {
      if (thes.synonyms?.length) {
        html += `<div class="scribal-thes-label">Synonyms</div>
          <div class="scribal-chips">${thes.synonyms.slice(0, 8).map(s => `<span class="scribal-chip">${escapeHtml(s)}</span>`).join('')}</div>`;
      }
      if (thes.antonyms?.length) {
        html += `<div class="scribal-thes-label">Antonyms</div>
          <div class="scribal-chips">${thes.antonyms.slice(0, 8).map(a => `<span class="scribal-chip scribal-chip-ant">${escapeHtml(a)}</span>`).join('')}</div>`;
      }
    }
    body.innerHTML = html || `<div class="scribal-empty">No entry found</div>`;
  }

  // ── Replace word ──
  function doReplace(field, miss, replacement, replaceAll) {
    if (!field) {
      return;
    }
    if (field.isContentEditable) {
      replaceContentEditable(field, miss, replacement, replaceAll);
    } else {
      replaceTextarea(field, miss, replacement, replaceAll);
    }
    cache.set(miss.word.toLowerCase(), { ok: true, suggestions: [] });
    scheduleRecheck();
  }

  function replaceTextarea(field, miss, replacement, replaceAll) {
    field.focus();
    const text = field.value;
    let newText;
    let caret;
    if (replaceAll) {
      const regex = new RegExp(`\\b${escapeRegex(miss.word)}\\b`, 'gi');
      newText = text.replace(regex, replacement);
      caret = newText.length;
    } else {
      newText = text.slice(0, miss.start) + replacement + text.slice(miss.end);
      caret = miss.start + replacement.length;
    }

    // Try execCommand first (works in most editors, triggers native input pipeline)
    try {
      if (!replaceAll) {
        field.setSelectionRange(miss.start, miss.end);
        if (document.execCommand('insertText', false, replacement)) return;
      }
    } catch {}

    // Fallback: set value via prototype setter to bypass React readonly checks
    const proto = field.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(field, newText);
    else field.value = newText;

    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    try {
      field.setSelectionRange(caret, caret);
    } catch {}
  }

  function replaceContentEditable(field, miss, replacement, replaceAll) {
    // Strategy: For ProseMirror/Lexical/Slate (the common contenteditable editors),
    // the most reliable way is to:
    //   1) Focus the field
    //   2) Select the exact misspelled range
    //   3) Use execCommand('insertText') which dispatches a proper beforeinput
    //      event that these editors listen for.

    field.focus();

    if (replaceAll) {
      // Replace-all is trickier in rich editors. Loop, finding and replacing
      // one match at a time.
      let safety = 100;
      while (safety-- > 0) {
        const fullText = field.innerText;
        const regex = new RegExp(`\\b${escapeRegex(miss.word)}\\b`, 'i');
        const match = regex.exec(fullText);
        if (!match) break;
        const start = match.index;
        const end = start + match[0].length;
        if (!selectRangeInField(field, start, end)) break;
        if (!tryInsertText(replacement)) break;
      }
      return;
    }

    // Single replacement
    if (!selectRangeInField(field, miss.start, miss.end)) {
      // Couldn't find the range — fallback to text replacement
      field.innerText = field.innerText.slice(0, miss.start) + replacement + field.innerText.slice(miss.end);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }

    if (!tryInsertText(replacement)) {
      // execCommand failed — do a manual replacement via the Range
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        range.deleteContents();
        const node = document.createTextNode(replacement);
        range.insertNode(node);
        range.setStartAfter(node);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      // Dispatch input event for frameworks
      field.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        cancelable: false,
        inputType: 'insertReplacementText',
        data: replacement
      }));
    }
  }

  function selectRangeInField(field, start, end) {
    const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT, null);
    const textNodes = [];
    let n;
    while ((n = walker.nextNode())) textNodes.push(n);
    const range = findRange(textNodes, start, end);
    if (!range) return false;
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    return true;
  }

  function tryInsertText(text) {
    try {
      // Dispatch a beforeinput event manually first — some editors require it
      const target = document.activeElement;
      if (target) {
        target.dispatchEvent(new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertReplacementText',
          data: text
        }));
      }
      return document.execCommand('insertText', false, text);
    } catch {
      return false;
    }
  }

  // ── Scheduling ──
  function scheduleRecheck() {
    if (!activeField) return;
    clearTimeout(checkTimer);
    checkTimer = setTimeout(() => checkField(activeField), 250);
  }

  function attachToField(field) {
    if (field.dataset.scribalAttached) return;
    field.dataset.scribalAttached = '1';
    field.addEventListener('input', () => { activeField = field; scheduleRecheck(); });
    field.addEventListener('focus', () => { activeField = field; scheduleRecheck(); });
    field.addEventListener('scroll', () => scheduleRecheck());
  }

  document.addEventListener('focusin', (e) => {
    if (isEditable(e.target)) {
      activeField = e.target;
      attachToField(e.target);
      scheduleRecheck();
    }
  });

  window.addEventListener('resize', () => scheduleRecheck());
  window.addEventListener('scroll', () => scheduleRecheck(), true);

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }
  function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'TOGGLE_ENABLED') {
      enabled = msg.enabled;
      if (!enabled) { clearOverlay(); hidePopover(); }
      else scheduleRecheck();
    }
    if (msg.type === 'CACHE_INVALIDATE') {
      cache.clear();
      scheduleRecheck();
    }
    sendResponse({ ok: true });
  });

  chrome.storage.local.get('scribalEnabled', (res) => {
    enabled = res.scribalEnabled !== false;
  });
})();
