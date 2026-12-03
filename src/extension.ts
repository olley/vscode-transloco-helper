import { clearTimeout, setTimeout } from 'node:timers';
import * as path from 'path';
import * as vscode from 'vscode';
import { TranslationStore } from './translations';
import { TranslocoCompletionProvider } from './completions';
import { findKeyUsages, usageMatchesKey, KeyUsage } from './detector';
import { keyPositionAt, lineAndCharacter, parseJsonWithPositions } from './jsonParser';

const SUPPORTED_LANGUAGE_IDS = new Set([
  'html',
  'angular',
  'typescript',
  'typescriptreact',
  'javascript',
  'javascriptreact',
]);
const SUPPORTED_LANGUAGE_SELECTOR: vscode.DocumentSelector = [
  ...SUPPORTED_LANGUAGE_IDS,
].map((language) => ({ language }));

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

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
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

function selectUsage(
  editor: vscode.TextEditor,
  usages: KeyUsage[],
  args?: MenuArgs,
): KeyUsage | undefined {
  const staticUsages = usages.filter((u) => !u.dynamicPrefix);
  if (args) {
    const usage = staticUsages.find(
      (candidate) =>
        candidate.key === args.key &&
        candidate.range.start.line === args.line &&
        candidate.range.start.character === args.character,
    );
    if (usage) return usage;
  }
  const atCursor = staticUsages.find((u) => u.range.contains(editor.selection.active));
  if (atCursor) return atCursor;
  if (staticUsages.length === 1) return staticUsages[0];
  return undefined;
}

async function revealEntry(filePath: string, position: { line: number; column: number }): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(filePath);
  const pos = new vscode.Position(position.line, position.column);
  await vscode.window.showTextDocument(doc, {
    preview: false,
    selection: new vscode.Range(pos, pos),
  });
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

  const usage = selectUsage(editor, usages, args);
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

  const usage = selectUsage(editor, usages, args);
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
interface UsedKeys {
  keys: Set<string>;
  /** Literal prefixes from dynamic usages (e.g. "messages."). */
  prefixes: string[];
}

let usedKeysCache: { keys: UsedKeys; promise: Promise<UsedKeys> | undefined } | undefined;
let usedKeysGeneration = 0;

function invalidateUsedKeysCache(): void {
  usedKeysGeneration++;
  usedKeysCache = undefined;
  invalidateUsageIndex();
}

/**
 * Collect every Transloco key used anywhere in the workspace, plus the literal
 * prefixes from dynamic usages (e.g. `t("messages." + variable)`).
 * Results are cached and invalidated on source-file changes.
 */
async function collectUsedKeys(): Promise<UsedKeys> {
  if (usedKeysCache?.promise) return usedKeysCache.promise;
  if (usedKeysCache) return usedKeysCache.keys;

  const generation = usedKeysGeneration;
  const promise = (async (): Promise<UsedKeys> => {
    const keys = new Set<string>();
    const prefixes = new Set<string>();
    const files = await vscode.workspace.findFiles(
      '**/*.{html,angular,ts,tsx,js,jsx,mjs,cjs}',
      '{**/node_modules/**,**/dist/**,**/out/**,**/.angular/**,**/.next/**,**/.turbo/**,**/build/**,**/coverage/**}',
    );
    const batchSize = 32;
    for (let offset = 0; offset < files.length; offset += batchSize) {
      if (generation !== usedKeysGeneration) return collectUsedKeys();
      await Promise.all(
        files.slice(offset, offset + batchSize).map(async (uri) => {
          try {
            const doc = await vscode.workspace.openTextDocument(uri);
            for (const usage of findKeyUsages(doc)) {
              if (usage.dynamicPrefix) {
                prefixes.add(usage.dynamicPrefix);
              } else {
                keys.add(usage.key);
              }
            }
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            throw new Error(`Failed to scan ${uri.fsPath}: ${detail}`);
          }
        }),
      );
    }

    if (generation !== usedKeysGeneration) return collectUsedKeys();
    const result: UsedKeys = { keys, prefixes: [...prefixes] };
    usedKeysCache = { keys: result, promise: undefined };
    return result;
  })();

  usedKeysCache = { keys: { keys: new Set(), prefixes: [] }, promise };
  try {
    return await promise;
  } catch (err) {
    if (generation === usedKeysGeneration) usedKeysCache = undefined;
    throw err;
  }
}

/**
 * True when a leaf key is considered used: it matches a static usage or falls
 * under a dynamic prefix (e.g. "messages.foo" under "messages.").
 */
function isUsedKey(key: string, used: UsedKeys): boolean {
  if (used.keys.has(key)) return true;
  for (const prefix of used.prefixes) {
    const base = prefix.endsWith('.') ? prefix.slice(0, -1) : prefix;
    if (key === base || key.startsWith(prefix)) return true;
  }
  return false;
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

  let usedKeys: UsedKeys;
  try {
    usedKeys = await collectUsedKeys();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    log(`Failed to scan workspace for used translation keys: ${detail}`);
    vscode.window.showErrorMessage(
      'Could not scan every source file. No entries were removed. See the Transloco output for details.',
    );
    return;
  }

  const plan: Array<{ language: string; keys: string[] }> = [];
  for (const language of languages) {
    const leafPaths = store.getLeafPaths(language);
    const unused =
      language === defaultLanguage
        ? leafPaths.filter((key) => !isUsedKey(key, usedKeys))
        : leafPaths.filter((key) => store.resolve(defaultLanguage, key) === undefined && !isUsedKey(key, usedKeys));
    if (unused.length > 0) plan.push({ language, keys: unused });
  }

  if (plan.length === 0) {
    vscode.window.showInformationMessage('No unused entries found.');
    return;
  }

  const total = plan.reduce((sum, p) => sum + p.keys.length, 0);

  const picked = await vscode.window.showWarningMessage(
    `Remove ${countLabel(total, 'unused entry', 'unused entries')} from ${countLabel(plan.length, 'file', 'files')}?`,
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
  const summary = `Removed ${countLabel(total, 'unused entry', 'unused entries')} across ${countLabel(plan.length, 'file', 'files')}.`;
  log(summary);
  vscode.window.showInformationMessage(
    summary,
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
  const summary = `Created ${countLabel(missing.length, 'missing entry', 'missing entries')} in ${info.language}.json`;
  log(summary);
  vscode.window.showInformationMessage(
    summary,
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

  const usedKeys = await collectUsedKeys();
  if (info.language !== defaultLanguage) {
    missing = store.getMissingKeys(info.language, defaultLanguage);
    unused = leafPaths.filter((key) => store.resolve(defaultLanguage, key) === undefined && !isUsedKey(key, usedKeys));
  } else {
    // Default language: unused = never referenced in the workspace.
    unused = leafPaths.filter((key) => !isUsedKey(key, usedKeys));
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
        title: `+ Create ${countLabel(missing.length, 'missing entry', 'missing entries')} from ${defaultLanguage}.json`,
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
      if (usage.dynamicPrefix) continue;
      const translation = store.resolve(defaultLanguage, usage.key);
      if (translation !== undefined) {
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



/**
 * Find the translation key whose key string contains the given position in a
 * translation language file. Returns undefined when the position is not on a key.
 */
function keyAtPosition(
  document: vscode.TextDocument,
  position: vscode.Position,
): { key: string; line: number; column: number; entryEndOffset?: number; lineOffsets?: number[] } | undefined {
  const info = getTranslationFile(document);
  if (!info) return undefined;
  // Parse the live document (not the cached store) so the highlight tracks
  // unsaved edits and always points at the exact occurrence under the cursor.
  let parsed;
  try {
    parsed = parseJsonWithPositions(document.getText());
  } catch {
    return undefined;
  }
  const found = keyPositionAt(parsed.positions, position.line, position.character);
  if (!found) return undefined;
  return { 
    key: found.key, 
    line: found.line, 
    column: found.column, 
    entryEndOffset: found.entryEndOffset,
    lineOffsets: parsed.lineOffsets
  };
}

/**
 * Cache for the workspace-wide usage index. The index is built lazily and
 * invalidated on source-file changes so cmd+hover stays fast.
 */
interface WorkspaceUsageIndex {
  entries: Array<{ uri: vscode.Uri; usage: KeyUsage }>;
  promise: Promise<Array<{ uri: vscode.Uri; usage: KeyUsage }>> | undefined;
}

let usageIndexCache: WorkspaceUsageIndex | undefined;
let usageIndexGeneration = 0;

function invalidateUsageIndex(): void {
  usageIndexGeneration++;
  usageIndexCache = undefined;
}

async function collectWorkspaceUsages(): Promise<Array<{ uri: vscode.Uri; usage: KeyUsage }>> {
  if (usageIndexCache?.promise) return usageIndexCache.promise;
  if (usageIndexCache) return usageIndexCache.entries;

  const generation = usageIndexGeneration;
  const promise = (async (): Promise<Array<{ uri: vscode.Uri; usage: KeyUsage }>> => {
    const files = await vscode.workspace.findFiles(
      '**/*.{html,angular,ts,tsx,js,jsx,mjs,cjs}',
      '{**/node_modules/**,**/dist/**,**/out/**,**/.angular/**,**/.next/**,**/.turbo/**,**/build/**,**/coverage/**}',
    );
    const entries: Array<{ uri: vscode.Uri; usage: KeyUsage }> = [];
    for (const uri of files) {
      if (generation !== usageIndexGeneration) return collectWorkspaceUsages();
      let doc: vscode.TextDocument;
      try {
        doc = await vscode.workspace.openTextDocument(uri);
      } catch {
        continue;
      }
      for (const usage of findKeyUsages(doc)) {
        entries.push({ uri, usage });
      }
    }
    if (generation !== usageIndexGeneration) return collectWorkspaceUsages();
    usageIndexCache = { entries, promise: undefined };
    return entries;
  })();

  usageIndexCache = { entries: [], promise };
  try {
    return await promise;
  } catch (err) {
    if (generation === usageIndexGeneration) usageIndexCache = undefined;
    throw err;
  }
}

/**
 * Collect every workspace usage of a translation key, including usages whose
 * dynamic prefix matches the key (e.g. `t("messages." + variable)` matches
 * "messages.loading"). A parent key also matches usages of its subtree.
 */
async function findUsagesOfKey(
  key: string,
): Promise<Array<{ uri: vscode.Uri; usage: KeyUsage }>> {
  const all = await collectWorkspaceUsages();
  return all.filter(({ usage }) => usageMatchesKey(usage, key));
}

class TranslocoJsonUsageProvider implements vscode.DefinitionProvider {
  async provideDefinition(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.DefinitionLink[] | undefined> {
    const found = keyAtPosition(document, position);
    if (!found) return undefined;
    const { key, line, column, entryEndOffset, lineOffsets } = found;
    const usages = await findUsagesOfKey(key);
    // Highlight the whole entry for leafs (key through value); for non-leafs
    // highlight just the key string (including quotes) on Ctrl/Cmd+hover.
    let originSelectionRange: vscode.Range;
    if (entryEndOffset !== undefined && lineOffsets) {
      const end = lineAndCharacter(document.getText(), entryEndOffset, lineOffsets);
      originSelectionRange = new vscode.Range(line, column, end.line, end.column);
    } else {
      originSelectionRange = new vscode.Range(line, column, line, column + key.length + 2);
    }
    if (usages.length === 0) {
      // No usages: return a self-link so the key still highlights on
      // Ctrl/Cmd+hover. Cmd+click jumps to the same location (a no-op).
      return [
        {
          originSelectionRange,
          targetUri: document.uri,
          targetRange: originSelectionRange,
        },
      ];
    }
    return usages.map(({ uri, usage }) => ({
      originSelectionRange,
      targetUri: uri,
      targetRange: usage.range,
    }));
  }
}

class TranslocoDefinitionProvider implements vscode.DefinitionProvider {
  provideDefinition(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): vscode.Location[] | undefined {
    if (!SUPPORTED_LANGUAGE_IDS.has(document.languageId)) return undefined;

    const usages = findKeyUsages(document);
    const usage = usages.find((u) => !u.dynamicPrefix && u.range.contains(position));
    if (!usage) return undefined;

    const { defaultLanguage } = getConfig();
    const store = getStore();
    const found = store.positionOf(defaultLanguage, usage.key);
    if (!found) {
      log(`Key '${usage.key}' not found in ${defaultLanguage}.json`);
      return undefined;
    }

    const pos = new vscode.Position(found.position.line, found.position.column);
    return [
      new vscode.Location(
        vscode.Uri.file(found.filePath),
        new vscode.Range(pos, pos),
      ),
    ];
  }
}

export function activate(context: vscode.ExtensionContext): void {
  outputChannel = vscode.window.createOutputChannel('Transloco');
  context.subscriptions.push(outputChannel);

  lensProvider = new TranslocoCodeLensProvider();
  const lensRegistration = vscode.languages.registerCodeLensProvider(
    SUPPORTED_LANGUAGE_SELECTOR,
    lensProvider,
  );

  jsonLensProvider = new TranslocoJsonCodeLensProvider();
  const jsonLensRegistration = vscode.languages.registerCodeLensProvider(
    { language: 'json' },
    jsonLensProvider,
  );

  const completionRegistration = vscode.languages.registerCompletionItemProvider(
    SUPPORTED_LANGUAGE_SELECTOR,
    new TranslocoCompletionProvider(getStore, () => getConfig().defaultLanguage),
    '"',
    "'",
    '.',
  );

  const definitionRegistration = vscode.languages.registerDefinitionProvider(
    SUPPORTED_LANGUAGE_SELECTOR,
    new TranslocoDefinitionProvider(),
  );

  const jsonUsageRegistration = vscode.languages.registerDefinitionProvider(
    { language: 'json' },
    new TranslocoJsonUsageProvider(),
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
      store = undefined;
      jsonLensProvider?.refresh();
    }
    // Any source file save may change used keys.
    invalidateUsedKeysCache();
    lensProvider?.refresh();
  });
  const onDocumentChange = vscode.workspace.onDidChangeTextDocument(({ document }) => {
    if (SUPPORTED_LANGUAGE_IDS.has(document.languageId)) {
      invalidateUsedKeysCache();
    }
  });
  const onConfig = vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('translocoHelper')) {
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
    completionRegistration,
    lensRegistration,
    jsonLensRegistration,
    definitionRegistration,
    jsonUsageRegistration,
    openLanguageMenuCmd,
    createEntryCmd,
    createMissingEntriesCmd,
    removeUnusedEntriesCmd,
    onSave,
    onDocumentChange,
    onConfig,
    onActiveEditor,
  );

  log('Transloco Helper extension activated.');
  // Warm the workspace usage index in the background so cmd+hover on keys
  // is instant. Errors are ignored; the cache is rebuilt on demand.
  void collectWorkspaceUsages().catch(() => undefined);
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
