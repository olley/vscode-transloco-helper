import * as vscode from 'vscode';

interface CommentRange {
  start: number;
  end: number;
}

// Cached regexes compiled once at module load
const PIPE_REGEX = /(['"])((?:[^'"\\\n]|\\.)+)\1((?:\s*\+[^|]*)?)\s*\|\s*translate\b/g;
const DIRECTIVE_REGEX = /\*transloco=(["'])((?:(?!\1)[\s\S])*)\1/g;
const SERVICE_REGEX = /(?:\.|\b)(?:translate|instant)\(\s*(['"])((?:[^'"\\\n]|\\.)+)\1(\s*\+)?/g;
const HTML_COMMENT_REGEX = /<!--[\s\S]*?-->/g;
const TAG_REGEX_TEMPLATE = (name: string) => new RegExp(`<(/?)${name}(?=[\\s/>])`, 'g');

// Cache for directive call regexes to avoid recreating them per directive
const directiveCallRegexCache = new Map<string, RegExp>();

function getDirectiveCallRegex(varName: string): RegExp {
  if (!directiveCallRegexCache.has(varName)) {
    directiveCallRegexCache.set(
      varName,
      new RegExp(`\\b${varName}\\(\\s*(['"])((?:[^'"\\\n]|\\.)+)\\1(\\s*\\+)?`, 'g')
    );
  }
  return directiveCallRegexCache.get(varName)!;
}

function* extractTemplateLiterals(text: string): Generator<{ start: number; end: number; content: string }> {
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    // Skip single/double-quoted strings (they cannot contain a template literal).
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      while (i < n) {
        const c = text[i];
        if (c === '\\') { i += 2; continue; }
        if (c === quote) { i++; break; }
        i++;
      }
      continue;
    }
    if (ch === '`') {
      const start = i + 1;
      let j = start;
      while (j < n) {
        const c = text[j];
        if (c === '\\') { j += 2; continue; }
        if (c === '`') break;
        j++;
      }
      yield { start, end: j, content: text.slice(start, j) };
      i = j + 1;
      continue;
    }
    i++;
  }
}

export interface KeyUsage {
  /** Range of the key string literal (including quotes). */
  range: vscode.Range;
  /** Resolved dot-notation key (prefix applied for the *transloco directive).
   *  For dynamic usages this is the literal prefix (e.g. "messages."). */
  key: string;
  kind: 'pipe' | 'directive' | 'service';
  /** When set, the key is built dynamically (e.g. `t("messages." + variable)`).
   *  The value is the literal prefix (including trailing dot) that must be
   *  retained when pruning unused entries. */
  dynamicPrefix?: string;
  /** Directive prefix (e.g. "b2b-account") from the enclosing
   *  `*transloco="let t; prefix: 'pfx'"`. Undefined for pipe/service usages. */
  prefix?: string;
}

/**
 * Find all Transloco key usages in a document.
 *
 * Supported patterns:
 *  - Template pipe:        {{ 'some.key' | translate }}
 *  - Transloco directive:  <ng-container *transloco="let t; prefix: 'pfx'">{{ t("inner.key") }}</ng-container>
 *  - Service call:         this.translocoService.translate('some.key')
 *                         this.translate.instant('some.key')
 *  - Inline templates:     @Component({ template: `<ng-container *transloco="let t; prefix: 'pfx'">{{ t("inner.key") }}</ng-container>` })
 */
/**
 * True when a usage matches a translation key query:
 *  - static usage: exact match, or the query is a parent of the usage key
 *    (clicking "greeting" also matches "greeting.hello").
 *  - dynamic usage (prefix): the query equals the literal base or falls under
 *    the literal prefix (e.g. t("messages." + x) matches "messages.loading").
 */
export function usageMatchesKey(usage: KeyUsage, key: string): boolean {
  if (usage.dynamicPrefix) {
    const base = usage.dynamicPrefix.endsWith('.')
      ? usage.dynamicPrefix.slice(0, -1)
      : usage.dynamicPrefix;
    return key === base || key.startsWith(usage.dynamicPrefix) || key.startsWith(`${base}.`);
  }
  return usage.key === key || usage.key.startsWith(`${key}.`);
}

/**
 * Determine whether to scan for comments in this document.
 *
 * For HTML: always check (regex is fast).
 * otherwise only check if the file contains comment markers (// or /*).
 *
 * This avoids expensive character-by-character scanning while maintaining safety.
 */
function shouldCheckComments(text: string, languageId: string): boolean {
  if (languageId === 'html' || languageId === 'angular') {
    return true;
  }

  if (!text.includes('//') && !text.includes('/*')) {
    return false;
  }

  return true;
}

export function findKeyUsages(document: vscode.TextDocument): KeyUsage[] {
  const languageId = document.languageId;
  const text = document.getText();
  const usages: KeyUsage[] = [];

  if (languageId === 'html' || languageId === 'angular') {
    findTemplateUsages(document, text, 0, text, usages);
  } else if (
    languageId === 'typescript' ||
    languageId === 'typescriptreact' ||
    languageId === 'javascript' ||
    languageId === 'javascriptreact'
  ) {
    findServiceUsages(document, text, usages);
    findInlineTemplateUsages(document, text, usages);
  }

  // Lazy-load: only scan for comments if necessary
  if (usages.length === 0 || !shouldCheckComments(text, languageId)) {
    return usages;
  }

  const commentRanges = findCommentRanges(languageId, text);
  if (commentRanges.length === 0) return usages;
  return usages.filter((u) => !isInComment(document.offsetAt(u.range.start), commentRanges));
}

function findTemplateUsages(
  document: vscode.TextDocument,
  text: string,
  baseOffset: number,
  segment: string,
  usages: KeyUsage[],
): void {
  // 1) Pipe usage: 'key' | translate
  PIPE_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PIPE_REGEX.exec(segment)) !== null) {
    const start = baseOffset + match.index;
    const end = start + match[0].length;
    const key = match[2];
    if (match[3]) {
      addUsage(document, usages, start, end, key, 'pipe', key);
    } else {
      addUsage(document, usages, start, end, key, 'pipe');
    }
  }

  // 2) Directive usage: *transloco="let t; prefix: 'pfx'" ... t('inner')
  DIRECTIVE_REGEX.lastIndex = 0;
  while ((match = DIRECTIVE_REGEX.exec(segment)) !== null) {
    const attr = match[2];
    const varMatch = attr.match(/let\s+([A-Za-z_$][\w$]*)/);
    if (!varMatch) continue;
    const varName = varMatch[1];
    const prefixMatch = attr.match(/prefix:\s*(['"])([^'"]+)\1/);
    const prefix = prefixMatch ? prefixMatch[2] : undefined;

    // Locate the opening tag that carries the directive so we can find its
    // matching closing tag. Nested elements (e.g. <i>) must not truncate the
    // search for the t('...') calls.
    const lastLt = segment.lastIndexOf('<', match.index);
    let elementName: string | undefined;
    if (lastLt !== -1) {
      const openTagMatch = segment.slice(lastLt, match.index).match(/^<([A-Za-z][\w-]*)/);
      elementName = openTagMatch ? openTagMatch[1] : undefined;
    }

    const searchStart = match.index + match[0].length;
    const searchEnd = findDirectiveContentEnd(segment, elementName, searchStart);
    const content = segment.slice(searchStart, searchEnd);

    const callRegex = getDirectiveCallRegex(varName);
    let callMatch: RegExpExecArray | null;
    while ((callMatch = callRegex.exec(content)) !== null) {
      const absoluteStart = baseOffset + searchStart + callMatch.index;
      const absoluteEnd = absoluteStart + callMatch[0].length;
      const innerKey = callMatch[2];
      const key = prefix ? `${prefix}.${innerKey}` : innerKey;
      if (callMatch[3]) {
        addUsage(document, usages, absoluteStart, absoluteEnd, key, 'directive', key, prefix);
      } else {
        addUsage(document, usages, absoluteStart, absoluteEnd, key, 'directive', undefined, prefix);
      }
    }
  }
}

/**
 * Find Transloco usages inside inline templates — template literals in
 * TypeScript/JavaScript files (e.g. @Component({ template: `...` })).
 */
function findInlineTemplateUsages(
  document: vscode.TextDocument,
  text: string,
  usages: KeyUsage[],
): void {
  for (const { start, content } of extractTemplateLiterals(text)) {
    if (content.includes('*transloco') || /\|\s*translate\b/.test(content)) {
      findTemplateUsages(document, text, start, content, usages);
    }
  }
}

function findServiceUsages(
  document: vscode.TextDocument,
  text: string,
  usages: KeyUsage[],
): void {
  SERVICE_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SERVICE_REGEX.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    const key = match[2];
    if (match[3]) {
      addUsage(document, usages, start, end, key, 'service', key);
    } else {
      addUsage(document, usages, start, end, key, 'service');
    }
  }
}


function addUsage(
  document: vscode.TextDocument,
  usages: KeyUsage[],
  start: number,
  end: number,
  key: string,
  kind: KeyUsage['kind'],
  dynamicPrefix?: string,
  prefix?: string,
): void {
  usages.push({
    range: new vscode.Range(document.positionAt(start), document.positionAt(end)),
    key,
    kind,
    ...(dynamicPrefix !== undefined ? { dynamicPrefix } : {}),
    ...(prefix !== undefined ? { prefix } : {}),
  });
}


/**
 * Return the directive prefix enclosing the given offset, or undefined when
 * the offset is not inside a `*transloco` directive's content. Handles both
 * top-level templates (html/angular) and inline templates in TS/JS files.
 * When nested directives enclose the offset, the innermost one wins.
 */
export function findDirectivePrefixAtOffset(
  document: vscode.TextDocument,
  offset: number,
): string | undefined {
  const languageId = document.languageId;
  const text = document.getText();

  if (languageId === 'html' || languageId === 'angular') {
    return directivePrefixInSegment(text, offset);
  }

  // TS/JS: find template literals containing the offset.
  for (const { start, end, content } of extractTemplateLiterals(text)) {
    if (offset >= start && offset < end) {
      const prefix = directivePrefixInSegment(content, offset - start);
      if (prefix !== undefined) return prefix;
    }
  }
  return undefined;
}

function directivePrefixInSegment(
  segment: string,
  offset: number,
): string | undefined {
  DIRECTIVE_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  let bestResult: { prefix?: string; searchStart: number } | undefined;
  
  while ((match = DIRECTIVE_REGEX.exec(segment)) !== null) {
    const attr = match[2];
    const prefixMatch = attr.match(/prefix:\s*(['"])([^'"]+)\1/);
    const prefix = prefixMatch ? prefixMatch[2] : undefined;

    const lastLt = segment.lastIndexOf('<', match.index);
    let elementName: string | undefined;
    if (lastLt !== -1) {
      const openTagMatch = segment.slice(lastLt, match.index).match(/^<([A-Za-z][\w-]*)/);
      elementName = openTagMatch ? openTagMatch[1] : undefined;
    }

    const searchStart = match.index + match[0].length;
    const searchEnd = findDirectiveContentEnd(segment, elementName, searchStart);
    if (offset >= searchStart && offset < searchEnd) {
      // Track the innermost (most recently encountered) directive that contains the offset
      if (!bestResult || searchStart > bestResult.searchStart) {
        bestResult = { prefix, searchStart };
      }
    }
  }
  return bestResult?.prefix;
}

function findDirectiveContentEnd(
  text: string,
  elementName: string | undefined,
  start: number,
): number {
  if (!elementName) {
    const closingTagIndex = text.indexOf('</', start);
    return closingTagIndex === -1 ? text.length : closingTagIndex;
  }

  const tagRegex = TAG_REGEX_TEMPLATE(elementName);
  tagRegex.lastIndex = start;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(text)) !== null) {
    if (match[1] === '/') {
      depth--;
      if (depth === 0) return match.index;
      continue;
    }

    const closeBracket = text.indexOf('>', match.index);
    const isSelfClosing = closeBracket !== -1 && text[closeBracket - 1] === '/';
    if (!isSelfClosing) depth++;
  }
  return text.length;
}


/**
 * Return the absolute offset ranges of comments in the given document.
 * String-aware: `//` or `/*` inside a string literal does not open a comment.
 */
function findCommentRanges(languageId: string, text: string): CommentRange[] {
  const ranges: CommentRange[] = [];
  if (languageId === 'html' || languageId === 'angular') {
    HTML_COMMENT_REGEX.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = HTML_COMMENT_REGEX.exec(text)) !== null) {
      ranges.push({ start: m.index, end: m.index + m[0].length });
    }
    return ranges;
  }

  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    // String literals (single, double, template)
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i++;
      while (i < n) {
        const c = text[i];
        if (c === '\\') { i += 2; continue; }
        if (c === quote) { i++; break; }
        i++;
      }
      continue;
    }
    // Line comment
    if (ch === '/' && text[i + 1] === '/') {
      const start = i;
      while (i < n && text[i] !== '\n') i++;
      ranges.push({ start, end: i });
      continue;
    }
    // Block comment
    if (ch === '/' && text[i + 1] === '*') {
      const start = i;
      i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i = Math.min(i + 2, n);
      ranges.push({ start, end: i });
      continue;
    }
    i++;
  }
  return ranges;
}

function isInComment(offset: number, ranges: CommentRange[]): boolean {
  // Ranges are produced in scan order (sorted by start), so binary search.
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ranges[mid].start <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  // lo is the first range with start > offset; check the one before it.
  if (lo > 0) {
    const r = ranges[lo - 1];
    if (offset >= r.start && offset < r.end) return true;
  }
  return false;
}
