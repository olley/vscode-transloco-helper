import * as fs from 'fs';
import * as path from 'path';
import { parseJsonWithPositions, resolvePath, JsonKeyPosition } from './jsonParser';

/** Validate a language code: alphanumeric, dot, dash, underscore only. */
function isValidLanguageCode(language: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(language);
}

export interface LoadedLanguageFile {
  language: string;
  filePath: string;
  data: unknown;
  positions: Map<string, JsonKeyPosition>;
}

export class TranslationStore {
  private cache = new Map<string, LoadedLanguageFile>();

  constructor(
    private readonly workspaceRoot: string | undefined,
    private readonly assetPath: string,
  ) {}

  private getAssetDir(): string | undefined {
    if (!this.assetPath) return undefined;
    if (path.isAbsolute(this.assetPath)) return this.assetPath;
    if (!this.workspaceRoot) return undefined;
    return path.join(this.workspaceRoot, this.assetPath);
  }

  /** List the language codes available (filename without extension). */
  getLanguages(): string[] {
    const dir = this.getAssetDir();
    if (!dir) return [];
    try {
      return fs
        .readdirSync(dir)
        .filter((f) => f.toLowerCase().endsWith('.json'))
        .map((f) => f.replace(/\.json$/i, ''))
        .sort();
    } catch {
      return [];
    }
  }

  /** Load (and cache) a language file. Returns undefined when missing/invalid. */
  load(language: string): LoadedLanguageFile | undefined {
    if (!isValidLanguageCode(language)) return undefined;
    const cached = this.cache.get(language);
    if (cached) return cached;

    const dir = this.getAssetDir();
    if (!dir) return undefined;

    const filePath = path.join(dir, `${language}.json`);
    let text: string;
    try {
      text = fs.readFileSync(filePath, 'utf8');
    } catch {
      return undefined;
    }

    let parsed;
    try {
      parsed = parseJsonWithPositions(text);
    } catch {
      return undefined;
    }

    const loaded: LoadedLanguageFile = {
      language,
      filePath,
      data: parsed.data,
      positions: parsed.positions,
    };
    this.cache.set(language, loaded);
    return loaded;
  }

  /** Resolve a dot-notation key to its raw value. */
  getRawValue(language: string, dotPath: string): unknown {
    const loaded = this.load(language);
    if (!loaded) return undefined;
    return resolvePath(loaded.data, dotPath);
  }

  /** Resolve a dot-notation key to its translated value (string). */
  resolve(language: string, dotPath: string): string | undefined {
    const loaded = this.load(language);
    if (!loaded) return undefined;
    const value = resolvePath(loaded.data, dotPath);
    if (value === undefined || value === null) return undefined;
    if (typeof value === 'string') return value;
    return String(value);
  }

  /** Locate the position of a key inside a language file. */
  positionOf(language: string, dotPath: string): { filePath: string; position: JsonKeyPosition } | undefined {
    const loaded = this.load(language);
    if (!loaded) return undefined;
    const position = loaded.positions.get(dotPath);
    if (!position) return undefined;
    return { filePath: loaded.filePath, position };
  }

  /** Drop the cache (e.g. after a file change). */
  invalidate(): void {
    this.cache.clear();
  }

  /**
   * Ensure the dot-notation key exists in the language file, creating the file
   * (and any intermediate objects) when missing. The value is written as-is.
   * Returns the absolute file path, or undefined when the asset dir is unknown.
   */
  ensureEntry(language: string, dotPath: string, value: string): string | undefined {
    return this.ensureEntries(language, [{ dotPath, value }]);
  }

  /**
   * Ensure multiple dot-notation keys exist in the language file in a single
   * read/write cycle. Values are written as-is.
   * Returns the absolute file path, or undefined when the asset dir is unknown.
   */
  ensureEntries(
    language: string,
    entries: Array<{ dotPath: string; value: unknown }>,
  ): string | undefined {
    if (entries.length === 0) return undefined;
    if (!isValidLanguageCode(language)) return undefined;
    const dir = this.getAssetDir();
    if (!dir) return undefined;
    const filePath = path.join(dir, `${language}.json`);

    let data: Record<string, unknown> = {};
    let fileExists = false;
    try {
      const text = fs.readFileSync(filePath, 'utf8');
      fileExists = true;
      const parsed = parseJsonWithPositions(text);
      if (parsed.data === null || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) {
        // Existing file is not a JSON object — refuse to overwrite it.
        return undefined;
      }
      data = parsed.data as Record<string, unknown>;
    } catch (err) {
      if (fileExists) {
        // File exists but is unreadable/invalid — refuse to overwrite it.
        return undefined;
      }
      // File does not exist yet — start from an empty object.
      data = {};
    }

    for (const { dotPath, value } of entries) {
      const parts = dotPath.split('.');
      let current = data;
      for (let i = 0; i < parts.length - 1; i++) {
        const part = parts[i];
        const next = current[part];
        if (next === null || typeof next !== 'object' || Array.isArray(next)) {
          current[part] = {};
        }
        current = current[part] as Record<string, unknown>;
      }
      current[parts[parts.length - 1]] = value;
    }

    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
    this.cache.delete(language);
    return filePath;
  }

  /**
   * Collect the dot-notation paths of all leaf values (strings, numbers, booleans,
   * null, and arrays) in a language file. Intermediate object keys are excluded.
   */
  getLeafPaths(language: string): string[] {
    const loaded = this.load(language);
    if (!loaded) return [];
    const paths: string[] = [];
    const walk = (node: unknown, path: string): void => {
      if (node === null || typeof node !== 'object') {
        if (path) paths.push(path);
        return;
      }
      if (Array.isArray(node)) {
        if (path) paths.push(path);
        return;
      }
      for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
        walk(value, path ? `${path}.${key}` : key);
      }
    };
    walk(loaded.data, '');
    return paths;
  }

  /**
   * Return the leaf keys present in the default language file but missing from
   * the given language file.
   */
  getMissingKeys(language: string, defaultLanguage: string): string[] {
    if (language === defaultLanguage) return [];
    const defaultKeys = this.getLeafPaths(defaultLanguage);
    return defaultKeys.filter((key) => this.resolve(language, key) === undefined);
  }

  /**
   * Remove the given dot-notation leaf paths from a language file.
   * Intermediate objects that become empty are pruned. Returns true when the
   * file was rewritten.
   */
  removeEntries(language: string, dotPaths: string[]): boolean {
    if (dotPaths.length === 0) return true;
    if (!isValidLanguageCode(language)) return false;
    const dir = this.getAssetDir();
    if (!dir) return false;
    const filePath = path.join(dir, `${language}.json`);

    let data: Record<string, unknown>;
    try {
      const text = fs.readFileSync(filePath, 'utf8');
      const parsed = parseJsonWithPositions(text);
      if (parsed.data === null || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) {
        return false;
      }
      data = parsed.data as Record<string, unknown>;
    } catch {
      return false;
    }

    for (const dotPath of dotPaths) {
      deletePath(data, dotPath.split('.'));
    }
    pruneEmptyObjects(data);

    fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
    this.cache.delete(language);
    return true;
  }
}

/**
 * Delete a dot-notation leaf path from a parsed JSON object.
 * Returns the (possibly pruned) object. Intermediate objects that become
 * empty are removed recursively.
 */
function deletePath(data: Record<string, unknown>, parts: string[]): void {
  if (parts.length === 0) return;
  const [head, ...rest] = parts;
  if (rest.length === 0) {
    delete data[head];
    return;
  }
  const next = data[head];
  if (next === null || typeof next !== 'object' || Array.isArray(next)) return;
  deletePath(next as Record<string, unknown>, rest);
  // Prune intermediate objects that became empty.
  if (Object.keys(next as Record<string, unknown>).length === 0) {
    delete data[head];
  }
}

/** Remove empty intermediate objects (arrays are kept as leaves). */
function pruneEmptyObjects(node: Record<string, unknown>): void {
  for (const key of Object.keys(node)) {
    const value = node[key];
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      pruneEmptyObjects(value as Record<string, unknown>);
      if (Object.keys(value as Record<string, unknown>).length === 0) {
        delete node[key];
      }
    }
  }
}
