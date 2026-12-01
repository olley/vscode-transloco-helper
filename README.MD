# Transloco Helper

A VSCode extension for Transloco I18N in Angular applications.

## Features

- **Jump to the translation entry** — from a key usage in a template or TypeScript file, jump straight to the matching `.json` entry (in a selected language).
- **Clickable translation preview** — a code lens above each key usage shows the translated string for your preferred language. Clicking it opens a quick pick of all known languages (every `.json` file in the asset folder, plus the configured default language) and jumps to the matching entry. If the entry (or the whole language file) does not exist yet, it is created on the spot — with the value copied from the default language.
- **Missing entries hint** — when a language file is opened, an information message suggests creating the entries missing compared to the default language file (also available as a code lens at the top of the file and via the `Transloco Helper: Create Missing Entries` command). Entries are created with the default language's values.

## Supported usage patterns

Templates (`.html`, `.angular`):

```html
<!-- translate pipe -->
{{ 'greeting' | translate }}

<!-- *transloco structural directive (prefix applied) -->
<ng-container *transloco="let t; prefix: 'feat-1'">
  {{ t("messages.loading") }}
</ng-container>
```

TypeScript (`.ts`, `.tsx`) and JavaScript (`.js`, `.jsx`, `.mjs`, `.cjs`):

```ts
import { translate, TranslocoModule } from "@jsverse/transloco";
translate('some.key');
```

## Configuration

| Setting | Default | Description |
| --- | --- | --- |
| `translocoHelper.assetPath` | `src/assets/i18n` | Folder (relative to the workspace root) containing one JSON file per language. The filename without extension is the language code. |
| `translocoHelper.defaultLanguage` | `en` | Default language used for the inline preview and the default jump target. |

Translation JSON files use nested keys (dot-notation):

```json
{
  "feat-1": {
    "messages": {
      "loading": "Loading..."
    }
  }
}
```

## Commands

- `Transloco Helper: Go to Translation Entry` — pick a language, then jump to the key entry in that language's JSON file. (The clickable translation preview lens does the same, but also creates missing entries/files.)
- `Transloco Helper: Create Missing Entries` — in the language file currently open, create the entries that are missing compared to the default language file (values are copied from the default language).
- `Transloco Helper: Remove Unused Entries` — remove entries that are not used anywhere. The default language file has entries removed when they are never referenced in the workspace; every other language file has entries removed when they are missing from the default language file. A preview and confirmation are shown before any file is rewritten.

If the active file contains multiple key usages, a quick pick lets you choose which one to jump from (the usage under the cursor is used automatically when applicable).

## Installation

Build the extension and install the generated `.vsix`:

```bash
npm install
npm run compile
npx vsce package --no-dependencies
code --install-extension transloco-helper-0.1.0.vsix
```

## References

- https://code.visualstudio.com/api
- https://github.com/jsverse/transloco
