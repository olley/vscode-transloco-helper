import * as path from 'path';
import * as vscode from 'vscode';
import { TranslationStore } from './translations';
import { findKeyUsages, KeyUsage } from './detector';

const SUPPORTED_LANGUAGE_IDS = new Set([
  'html',
  'angular',
  'typescript',
  'typescriptreact',
  'javascript',
  'javascriptreact',
]);

let outputChannel: vscode.OutputChannel;
let store: TranslationStore | undefined;
let storeAssetPath = '';
let storeRoot: string | undefined;
let lensProvider: TranslocoCodeLensProvider | undefined;
let jsonLensProvider: TranslocoJsonCodeLensProvider | undefined;

interface TranslocoConfig {
  assetPath: string;
  defaultLanguage: string;
}

function getConfig(): TranslocoConfig {
  const cfg = vscode.workspace.getConfiguration('translocoHelper');
  return {
    assetPath: cfg.get<string>('assetPath', 'src/assets/i18n'),
    defaultLanguage: cfg.get<string>('defaultLanguage', 'en'),
  };
}

function getStore(): TranslationStore {
  const { assetPath } = getConfig();
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!store || storeAssetPath !== assetPath || storeRoot !== root) {
    store = new TranslationStore(root, assetPath);
    storeAssetPath = assetPath;
    storeRoot = root;
  }
  return store;
}

function log(message: string): void {
  outputChannel?.appendLine(`[${new Date().toISOString()}] ${message}`);
}


/**
 * If the document is a Transloco language file (a .json file directly inside
 * the configured asset folder), return its language code and absolute path.
 */
function getTranslationFile(
  document: vscode.TextDocument,
): { language: string; filePath: string } | undefined {
  if (document.languageId !== 'json') return undefined;
  const { assetPath } = getConfig();
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!root) return undefined;
  const dir = path.isAbsolute(assetPath) ? assetPath : path.join(root, assetPath);
  const filePath = document.uri.fsPath;
  if (path.resolve(path.dirname(filePath)) !== path.resolve(dir)) return undefined;
  if (!filePath.toLowerCase().endsWith('.json')) return undefined;
  const language = path.basename(filePath, path.extname(filePath));
  return { language, filePath };
}

async function pickUsage(editor: vscode.TextEditor, usages: KeyUsage[]): Promise<KeyUsage | undefined> {
  const atCursor = usages.find((u) => u.range.contains(editor.selection.active));
  if (atCursor) return atCursor;
  if (usages.length === 1) return usages[0];

  const picked = await vscode.window.showQuickPick(
    usages.map((u) => ({
      label: u.key,
      description: `line ${u.range.start.line + 1} · ${u.kind}`,
      usage: u,
    })),
    { placeHolder: 'Select a translation key usage' },
  );
  return picked?.usage;
}

async function revealEntry(filePath: string, position: { line: number; column: number }): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(filePath);
  const pos = new vscode.Position(position.line, position.column);
  await vscode.window.showTextDocument(doc, {
    preview: false,
    selection: new vscode.Range(pos, pos),
  });
}

async function goToEntry(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showWarningMessage('No active editor.');
    return;
  }

  const usages = findKeyUsages(editor.document);
  if (usages.length === 0) {
    vscode.window.showWarningMessage('No Transloco key usage found in the active file.');
    return;
  }

  const usage = await pickUsage(editor, usages);
  if (!usage) return;

  const store = getStore();

  const languages = store.getLanguages();
  if (languages.length === 0) {
    vscode.window.showErrorMessage(
      'No language files found. Check the translocoHelper.assetPath setting.',
    );
    log('No language files found. Check translocoHelper.assetPath.');
    return;
  }
  const picked = await vscode.window.showQuickPick(languages, {
    placeHolder: 'Select a language',
    canPickMany: false,
  });
  if (!picked) return;
  const language = picked;

  const found = store.positionOf(language, usage.key);
  if (!found) {
    vscode.window.showWarningMessage(
      `Key '${usage.key}' not found in ${language}.json`,
    );
    log(`Key '${usage.key}' not found in ${language}.json`);
    return;
  }

  await revealEntry(found.filePath, found.position);
}

interface MenuArgs {
  key: string;
  line: number;
  character: number;
}

async function navigateToEntry(language: string, key: string): Promise<void> {
  const store = getStore();
  const { defaultLanguage } = getConfig();

  let found = store.positionOf(language, key);
  if (!found) {
    // Entry (or file) is missing — create it with the default language's value.
    const value = store.resolve(defaultLanguage, key) ?? '';
    const filePath = store.ensureEntry(language, key, value);
    if (!filePath) {
      vscode.window.showErrorMessage(
        `Could not create entry for '${key}' in ${language}.json`,
      );
      return;
    }
    log(`Created entry '${key}' in ${language}.json`);
    invalidateUsedKeysCache();
    found = store.positionOf(language, key);
  }

  if (!found) {
    vscode.window.showWarningMessage(`Key '${key}' not found in ${language}.json`);
    return;
  }

  await revealEntry(found.filePath, found.position);
}

async function openLanguageMenu(args?: MenuArgs): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return;

  const usages = findKeyUsages(editor.document);
  if (usages.length === 0) return;

  let usage: KeyUsage | undefined;
  if (args) {
    usage = usages.find(
      (u) =>
        u.key === args.key &&
        u.range.start.line === args.line &&
        u.range.start.character === args.character,
    );
  }
  if (!usage) usage = await pickUsage(editor, usages);
  if (!usage) return;

  const store = getStore();
  const { defaultLanguage } = getConfig();
  const files = store.getLanguages();
  const languages = new Set(files);
  languages.add(defaultLanguage);

  const items = [...languages].sort().map((lang) => {
    const fileExists = files.includes(lang);
    const hasEntry = fileExists && store.positionOf(lang, usage.key) !== undefined;
    return {
      label: lang,
      description: !fileExists ? 'file missing' : hasEntry ? '' : 'missing entry',
      language: lang,
    };
  });

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: 'Select a language to jump to',
    canPickMany: false,
  });
  if (!picked) return;

  await navigateToEntry(picked.language, usage.key);
}

async function createEntry(args?: MenuArgs): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return;

  const usages = findKeyUsages(editor.document);
  if (usages.length === 0) return;

  let usage: KeyUsage | undefined;
  if (args) {
    usage = usages.find(
      (u) =>
        u.key === args.key &&
        u.range.start.line === args.line &&
        u.range.start.character === args.character,
    );
  }
  if (!usage) usage = await pickUsage(editor, usages);
  if (!usage) return;

  const store = getStore();
  const { defaultLanguage } = getConfig();

  const existing = store.positionOf(defaultLanguage, usage.key);
  if (existing) {
    await revealEntry(existing.filePath, existing.position);
    return;
  }

  const value = await vscode.window.showInputBox({
    prompt: `Enter the translation for "${usage.key}"`,
    placeHolder: 'Translation value',
    ignoreFocusOut: true,
  });
  if (value === undefined) return; // cancelled

  const filePath = store.ensureEntry(defaultLanguage, usage.key, value);
  if (!filePath) {
    vscode.window.showErrorMessage(
      `Could not create entry for '${usage.key}' in ${defaultLanguage}.json`,
    );
    return;
  }
  log(`Created entry '${usage.key}' in ${defaultLanguage}.json`);
  invalidateUsedKeysCache();
  const found = store.positionOf(defaultLanguage, usage.key);
  if (found) await revealEntry(found.filePath, found.position);
}

/** Cache for the workspace-wide used-key scan. */
let usedKeysCache: { keys: Set<string>; promise: Promise<Set<string>> | undefined } | undefined;

function invalidateUsedKeysCache(): void {
  usedKeysCache = undefined;
}

/**
 * Collect every Transloco key used anywhere in the workspace.
 * Results are cached and invalidated on file save/change.
 */
async function collectUsedKeys(): Promise<Set<string>> {
  if (usedKeysCache?.promise) return usedKeysCache.promise;
  if (usedKeysCache) return usedKeysCache.keys;

  const promise = (async (): Promise<Set<string>> => {
    const used = new Set<string>();
    const files = await vscode.workspace.findFiles(
      '**/*.{html,angular,ts,tsx,js,jsx,mjs,cjs}',
      '{**/node_modules/**,**/dist/**,**/out/**,**/.angular/**,**/.next/**,**/.turbo/**,**/build/**,**/coverage/**}',
    );
    const results = await Promise.all(
      files.map(async (uri) => {
        try {
          const doc = await vscode.workspace.openTextDocument(uri);
          const keys: string[] = [];
          for (const usage of findKeyUsages(doc)) {
            keys.push(usage.key);
          }
          return keys;
        } catch {
          return [] as string[];
        }
      }),
    );
    for (const keys of results) {
      for (const k of keys) used.add(k);
    }
    return used;
  })();

  usedKeysCache = { keys: new Set(), promise };
  try {
    const keys = await promise;
    usedKeysCache = { keys, promise: undefined };
    return keys;
  } catch (err) {
    usedKeysCache = undefined;
    throw err;
  }
}

/**
 * Remove entries that are not used anywhere.
 *  - Default language file: entries never referenced in the workspace.
 *  - Other language files: entries missing from the default language file.
 * Shows a preview and asks for confirmation before rewriting files.
 */
async function removeUnusedEntries(): Promise<void> {
  const { defaultLanguage } = getConfig();
  const store = getStore();
  const languages = store.getLanguages();
  if (languages.length === 0) {
    vscode.window.showWarningMessage('No language files found. Check the translocoHelper.assetPath setting.');
    return;
  }

  const usedKeys = await collectUsedKeys();

  const plan: Array<{ language: string; keys: string[] }> = [];
  for (const language of languages) {
    const leafPaths = store.getLeafPaths(language);
    const unused =
      language === defaultLanguage
        ? leafPaths.filter((key) => !usedKeys.has(key))
        : leafPaths.filter((key) => store.resolve(defaultLanguage, key) === undefined);
    if (unused.length > 0) plan.push({ language, keys: unused });
  }

  if (plan.length === 0) {
    vscode.window.showInformationMessage('No unused entries found.');
    return;
  }

  const total = plan.reduce((sum, p) => sum + p.keys.length, 0);

  const picked = await vscode.window.showWarningMessage(
    `Remove ${total} unused ${total === 1 ? 'entry' : 'entries'} from ${plan.length} ${plan.length === 1 ? 'file' : 'files'}?`,
    { modal: true },
    'Remove',
  );
  if (picked !== 'Remove') return;

  const failures: string[] = [];
  for (const p of plan) {
    if (!store.removeEntries(p.language, p.keys)) failures.push(p.language);
  }

  invalidateUsedKeysCache();
  lensProvider?.refresh();
  jsonLensProvider?.refresh();

  if (failures.length > 0) {
    vscode.window.showErrorMessage(`Failed to remove entries in: ${failures.join(', ')}`);
    return;
  }
  log(`Removed ${total} unused ${total === 1 ? 'entry' : 'entries'} across ${plan.length} ${plan.length === 1 ? 'file' : 'files'}.`);
  vscode.window.showInformationMessage(
    `Removed ${total} unused ${total === 1 ? 'entry' : 'entries'} across ${plan.length} ${plan.length === 1 ? 'file' : 'files'}.`,
  );
}

/**
 * Create the entries missing from the active language file, using the values
 * from the default language file.
 */
async function createMissingEntries(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return;

  const info = getTranslationFile(editor.document);
  if (!info) {
    vscode.window.showWarningMessage('The active file is not a Transloco language file.');
    return;
  }

  const { defaultLanguage } = getConfig();
  const store = getStore();
  const missing = store.getMissingKeys(info.language, defaultLanguage);
  if (missing.length === 0) {
    vscode.window.showInformationMessage(`No missing entries in ${info.language}.json`);
    return;
  }

  const entries = missing.map((key) => ({
    dotPath: key,
    value: store.getRawValue(defaultLanguage, key) ?? '',
  }));
  const filePath = store.ensureEntries(info.language, entries);
  if (!filePath) {
    vscode.window.showErrorMessage(
      `Could not create missing entries in ${info.language}.json`,
    );
    return;
  }
  invalidateUsedKeysCache();
  log(`Created ${missing.length} missing ${missing.length === 1 ? 'entry' : 'entries'} in ${info.language}.json`);
  vscode.window.showInformationMessage(
    `Created ${missing.length} missing ${missing.length === 1 ? 'entry' : 'entries'} in ${info.language}.json`,
  );
  jsonLensProvider?.refresh();
}

/**
 * Show a single combined hint when a language file becomes active.
 * Reports missing entries (non-default languages) and unused entries.
 */
async function showLanguageFileHints(document: vscode.TextDocument): Promise<void> {
  const info = getTranslationFile(document);
  if (!info) return;

  const { defaultLanguage } = getConfig();
  const store = getStore();
  const leafPaths = store.getLeafPaths(info.language);

  let missing: string[] = [];
  let unused: string[] = [];

  if (info.language !== defaultLanguage) {
    missing = store.getMissingKeys(info.language, defaultLanguage);
    unused = leafPaths.filter((key) => store.resolve(defaultLanguage, key) === undefined);
  } else {
    // Default language: unused = never referenced in the workspace.
    const usedKeys = await collectUsedKeys();
    unused = leafPaths.filter((key) => !usedKeys.has(key));
  }

  if (missing.length === 0 && unused.length === 0) return;

  const parts: string[] = [];
  if (missing.length > 0) {
    parts.push(`${missing.length} missing vs ${defaultLanguage}.json`);
  }
  if (unused.length > 0) {
    parts.push(`${unused.length} unused`);
  }

  const buttons: string[] = [];
  if (missing.length > 0) buttons.push('Create missing entries');
  if (unused.length > 0) buttons.push('Remove unused entries');

  const picked = await vscode.window.showInformationMessage(
    `${parts.join(' · ')} in ${info.language}.json`,
    ...buttons,
  );

  if (picked === 'Create missing entries') {
    await createMissingEntries();
  } else if (picked === 'Remove unused entries') {
    await removeUnusedEntries();
  }
}

class TranslocoJsonCodeLensProvider implements vscode.CodeLensProvider {
  private readonly _onDidChangeCodeLenses = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this._onDidChangeCodeLenses.event;

  refresh(): void {
    this._onDidChangeCodeLenses.fire();
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    const info = getTranslationFile(document);
    if (!info) return [];

    const { defaultLanguage } = getConfig();
    if (info.language === defaultLanguage) return [];

    const store = getStore();
    const missing = store.getMissingKeys(info.language, defaultLanguage);
    if (missing.length === 0) return [];

    return [
      new vscode.CodeLens(new vscode.Range(0, 0, 0, 0), {
        title: `+ Create ${missing.length} missing ${missing.length === 1 ? 'entry' : 'entries'} from ${defaultLanguage}.json`,
        command: 'translocoHelper.createMissingEntries',
      }),
    ];
  }
}

class TranslocoCodeLensProvider implements vscode.CodeLensProvider {
  private readonly _onDidChangeCodeLenses = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this._onDidChangeCodeLenses.event;

  refresh(): void {
    this._onDidChangeCodeLenses.fire();
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (!SUPPORTED_LANGUAGE_IDS.has(document.languageId)) return [];

    const { defaultLanguage } = getConfig();
    const store = getStore();
    const usages = findKeyUsages(document);
    const lenses: vscode.CodeLens[] = [];

    for (const usage of usages) {
      const translation = store.resolve(defaultLanguage, usage.key);
      if (translation) {
        lenses.push(
          new vscode.CodeLens(usage.range, {
            title: `→  ${translation}`,
            command: 'translocoHelper.openLanguageMenu',
            arguments: [
              {
                key: usage.key,
                line: usage.range.start.line,
                character: usage.range.start.character,
              },
            ],
          }),
        );
      } else {
        lenses.push(
          new vscode.CodeLens(usage.range, {
            title: `+ Create "${usage.key}" in ${defaultLanguage}.json`,
            command: 'translocoHelper.createEntry',
            arguments: [
              {
                key: usage.key,
                line: usage.range.start.line,
                character: usage.range.start.character,
              },
            ],
          }),
        );
      }
    }

    return lenses;
  }
}

export function activate(context: vscode.ExtensionContext): void {
  outputChannel = vscode.window.createOutputChannel('Transloco');
  context.subscriptions.push(outputChannel);

  lensProvider = new TranslocoCodeLensProvider();
  const lensRegistration = vscode.languages.registerCodeLensProvider(
    [
      { language: 'html' },
      { language: 'angular' },
      { language: 'typescript' },
      { language: 'typescriptreact' },
      { language: 'javascript' },
      { language: 'javascriptreact' },
    ],
    lensProvider,
  );

  jsonLensProvider = new TranslocoJsonCodeLensProvider();
  const jsonLensRegistration = vscode.languages.registerCodeLensProvider(
    { language: 'json' },
    jsonLensProvider,
  );

  const goToEntryCmd = vscode.commands.registerCommand('translocoHelper.goToEntry', () =>
    goToEntry(),
  );
  const openLanguageMenuCmd = vscode.commands.registerCommand(
    'translocoHelper.openLanguageMenu',
    (args?: MenuArgs) => openLanguageMenu(args),
  );
  const createEntryCmd = vscode.commands.registerCommand(
    'translocoHelper.createEntry',
    (args?: MenuArgs) => createEntry(args),
  );
  const createMissingEntriesCmd = vscode.commands.registerCommand(
    'translocoHelper.createMissingEntries',
    () => createMissingEntries(),
  );
  const removeUnusedEntriesCmd = vscode.commands.registerCommand(
    'translocoHelper.removeUnusedEntries',
    () => removeUnusedEntries(),
  );

  const onSave = vscode.workspace.onDidSaveTextDocument((doc) => {
    const info = getTranslationFile(doc);
    if (info) {
      if (store) store.invalidate();
      jsonLensProvider?.refresh();
    }
    // Any source file save may change used keys.
    invalidateUsedKeysCache();
    lensProvider?.refresh();
  });
  const onConfig = vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('translocoHelper')) {
      if (store) store.invalidate();
      store = undefined;
      invalidateUsedKeysCache();
      lensProvider?.refresh();
      jsonLensProvider?.refresh();
    }
  });

  // Show a hint when a translation language file becomes active.
  // Debounced to avoid firing on rapid focus changes.
  let hintTimer: ReturnType<typeof setTimeout> | undefined;
  const onActiveEditor = vscode.window.onDidChangeActiveTextEditor((editor) => {
    if (hintTimer) clearTimeout(hintTimer);
    if (!editor) return;
    hintTimer = setTimeout(() => {
      hintTimer = undefined;
      void showLanguageFileHints(editor.document);
    }, 400);
  });

  context.subscriptions.push(
    lensRegistration,
    jsonLensRegistration,
    goToEntryCmd,
    openLanguageMenuCmd,
    createEntryCmd,
    createMissingEntriesCmd,
    removeUnusedEntriesCmd,
    onSave,
    onConfig,
    onActiveEditor,
  );

  log('Transloco Helper extension activated.');
  const { assetPath, defaultLanguage } = getConfig();
  log(`assetPath: ${assetPath} · defaultLanguage: ${defaultLanguage}`);
  const activeStore = getStore();
  log(`Languages found: ${activeStore.getLanguages().join(', ') || '(none)'}`);

  // Surface the hint immediately if a language file is already active.
  const activeEditor = vscode.window.activeTextEditor;
  if (activeEditor) {
    void showLanguageFileHints(activeEditor.document);
  }
}

export function deactivate(): void {
  // CodeLens providers are disposed via context.subscriptions.
}
