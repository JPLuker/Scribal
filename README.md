# Scribal — Privacy First Spelling Extension

A fully-offline spell checker, dictionary, and thesaurus for Chrome.
**100% local. No telemetry, no network access, no analytics.**
You bring your own dictionary; Scribal just runs the engine.

## Features

- **Grammarly-style inline spell check** on any editable field (textareas, contenteditable elements)
- **Click misspellings** to see suggestions — also Define and Thesaurus tabs in the same popover
- **Replace all instances** option per correction
- **Personal dictionary** — add custom words that won't be flagged anywhere
- **Modular dictionaries** — pick from curated free sources or upload your own
- **Conversion guides** for Hunspell, WordNet, and Wiktionary formats

## Privacy Guarantees

- ✅ **No `host_permissions`** in the manifest — the extension cannot make network requests
- ✅ No external font CDNs, no analytics, no telemetry
- ✅ All dictionary data uploaded manually
- ✅ Everything stored locally in IndexedDB

You can verify all of this yourself by reading `manifest.json` and grepping the code.

## Installation

1. Open `chrome://extensions`
2. Enable **Developer Mode**
3. **Load Unpacked** and select this folder
4. The setup tab opens automatically — pick a word list and (optionally) a dictionary
5. Pin the Scribal icon to your toolbar

## How It Works

**On any webpage**, the inline checker activates when you focus an editable field. Misspellings get a wavy red underline. Click one to see:

- **Correct** tab — clickable suggestions (with optional "replace all" checkbox)
- **Dictionary** tab — definitions, synonyms, antonyms (if you've loaded a dictionary)
- **＋ Add to my dictionary** — never flag this word again
- **Ignore** — skip just this session

**In the popup** (toolbar icon):

- **Define** — full dictionary lookup
- **Thesaurus** — synonyms & antonyms with clickable chips
- **Spell Check** — paste text, get suggestions with replace buttons
- **My Words** — manage your personal dictionary

Toggle the switch in the header to enable/disable the inline checker.

## Dictionary Sources

The setup tab shows a curated catalog with download links. Top recommendations:

| What | Where | License |
|---|---|---|
| Word list (large, recommended) | [dwyl/english-words](https://github.com/dwyl/english-words) | MIT |
| Word list (curated) | [SCOWL](http://wordlist.aspell.net/) | BSD-style |
| Dictionary (definitions/thesaurus) | [Princeton WordNet](https://wordnet.princeton.edu/) | WordNet license (free) |
| Dictionary (massive) | [Wiktionary via Kaikki](https://kaikki.org/dictionary/English/) | CC BY-SA |

The catalog includes pros/cons for each so you can pick what fits your needs.

## File Structure

```
scribal-extension/
├── manifest.json            # Manifest V3, no host_permissions
├── popup.html / .js / .css  # Toolbar popup
├── setup.html / .js / .css  # Full-tab setup with catalog
├── content.js / .css        # Inline spell check on pages
├── background.js            # Service worker (DB & message router)
├── fonts.css                # System font stack
├── lib/
│   ├── db.js                # IndexedDB wrapper
│   ├── spellcheck.js        # Suggestion engine (Levenshtein-based)
│   ├── parsers.js           # File parsers (.txt, .dic, .json)
│   └── catalog.js           # Curated dictionary catalog
├── icons/
└── sample-*.{txt,json}      # Bundled samples for testing
```

## License

MIT.
