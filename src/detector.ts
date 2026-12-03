import * as vscode from 'vscode';

interface CommentRange {
  start: number;
  end: number;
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
  const pipeRegex = /(['"])((?:[^'"\\\n]|\\.)+)\1((?:\s*\+[^|]*)?)\s*\|\s*translate\b/g;
  let match: RegExpExecArray | null;
  while ((match = pipeRegex.exec(segment)) !== null) {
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
  const directiveRegex = /\*transloco=(["'])((?:(?!\1)[\s\S])*)\1/g;
  while ((match = directiveRegex.exec(segment)) !== null) {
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

    const callRegex = new RegExp(`\\b${varName}\\(\\s*(['"])((?:[^'"\\\n]|\\.)+)\\1(\\s*\\+)?`, 'g');
    let callMatch: RegExpExecArray | null;
    while ((callMatch = callRegex.exec(content)) !== null) {
      const absoluteStart = baseOffset + searchStart + callMatch.index;
      const absoluteEnd = absoluteStart + callMatch[0].length;
      const innerKey = callMatch[2];
      const key = prefix ? `${prefix}.${innerKey}` : innerKey;
      if (callMatch[3]) {
        addUsage(document, usages, absoluteStart, absoluteEnd, key, 'directive', key);
      } else {
        addUsage(document, usages, absoluteStart, absoluteEnd, key, 'directive');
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
      const inner = text.slice(start, j);
      if (inner.includes('*transloco') || /\|\s*translate\b/.test(inner)) {
        findTemplateUsages(document, text, start, inner, usages);
      }
      i = j + 1;
      continue;
    }
    i++;
  }
}

function findServiceUsages(
  document: vscode.TextDocument,
  text: string,
  usages: KeyUsage[],
): void {
  const serviceRegex = /(?:\.|\b)(?:translate|instant)\(\s*(['"])((?:[^'"\\\n]|\\.)+)\1(\s*\+)?/g;
  let match: RegExpExecArray | null;
  while ((match = serviceRegex.exec(text)) !== null) {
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
): void {
  usages.push({
    range: new vscode.Range(document.positionAt(start), document.positionAt(end)),
    key,
    kind,
    ...(dynamicPrefix !== undefined ? { dynamicPrefix } : {}),
  });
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

  const tagRegex = new RegExp(`<(/?)${elementName}(?=[\\s/>])`, 'g');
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
    const re = /<!--[\s\S]*?-->/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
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
