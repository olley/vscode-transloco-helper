import * as vscode from 'vscode';


interface CommentRange {
  start: number;
  end: number;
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

export interface KeyUsage {
  /** Range of the key string literal (including quotes). */
  range: vscode.Range;
  /** Resolved dot-notation key (prefix applied for the *transloco directive). */
  key: string;
  kind: 'pipe' | 'directive' | 'service';
}

/**
 * Find all Transloco key usages in a document.
 *
 * Supported patterns:
 *  - Template pipe:        {{ 'some.key' | translate }}
 *  - Transloco directive:  <ng-container *transloco="let t; prefix: 'pfx'">{{ t("inner.key") }}</ng-container>
 *  - Service call:         this.translocoService.translate('some.key')
 *                         this.translate.instant('some.key')
 */
export function findKeyUsages(document: vscode.TextDocument): KeyUsage[] {
  const languageId = document.languageId;
  const text = document.getText();
  const usages: KeyUsage[] = [];

  if (languageId === 'html' || languageId === 'angular') {
    findTemplateUsages(document, text, usages);
  } else if (
    languageId === 'typescript' ||
    languageId === 'typescriptreact' ||
    languageId === 'javascript' ||
    languageId === 'javascriptreact'
  ) {
    findServiceUsages(document, text, usages);
  }

  const commentRanges = findCommentRanges(languageId, text);
  if (commentRanges.length === 0) return usages;
  return usages.filter((u) => !isInComment(document.offsetAt(u.range.start), commentRanges));
}

function findTemplateUsages(
  document: vscode.TextDocument,
  text: string,
  usages: KeyUsage[],
): void {
  // 1) Pipe usage: 'key' | translate
  const pipeRegex = /(['"])([^'"\n]+)\1\s*\|\s*translate\b/g;
  let match: RegExpExecArray | null;
  while ((match = pipeRegex.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    const key = match[2];
    const startPos = document.positionAt(start);
    const endPos = document.positionAt(end);
    usages.push({ range: new vscode.Range(startPos, endPos), key, kind: 'pipe' });
  }

  // 2) Directive usage: *transloco="let t; prefix: 'pfx'" ... t('inner')
  const directiveRegex = /\*transloco=(["'])((?:(?!\1)[\s\S])*)\1/g;
  while ((match = directiveRegex.exec(text)) !== null) {
    const attr = match[2];
    const varMatch = attr.match(/let\s+([A-Za-z_$][\w$]*)/);
    if (!varMatch) continue;
    const varName = varMatch[1];
    const prefixMatch = attr.match(/prefix:\s*(['"])([^'"]+)\1/);
    const prefix = prefixMatch ? prefixMatch[2] : undefined;

    // Locate the opening tag that carries the directive so we can find its
    // matching closing tag. Nested elements (e.g. <i>) must not truncate the
    // search for the t('...') calls.
    const before = text.substring(0, match.index);
    const lastLt = before.lastIndexOf('<');
    let elementName: string | undefined;
    if (lastLt !== -1) {
      const openTagMatch = before.slice(lastLt).match(/^<([A-Za-z][\w-]*)/);
      elementName = openTagMatch ? openTagMatch[1] : undefined;
    }

    const searchStart = match.index + match[0].length;
    let searchEnd = text.length;
    if (elementName) {
      const tagRegex = new RegExp(`<(/?)${elementName}(?=[\\s/>])`, 'g');
      tagRegex.lastIndex = searchStart;
      let depth = 1; // the opening tag itself
      let tagMatch: RegExpExecArray | null;
      while ((tagMatch = tagRegex.exec(text)) !== null) {
        if (tagMatch[1] === '/') {
          depth--;
          if (depth === 0) {
            searchEnd = tagMatch.index;
            break;
          }
        } else {
          // Ignore self-closing tags (<tag ... />).
          const closeBracket = text.indexOf('>', tagMatch.index);
          const isSelfClosing = closeBracket !== -1 && text[closeBracket - 1] === '/';
          if (!isSelfClosing) depth++;
        }
      }
    } else {
      const closingTagIndex = text.indexOf('</', searchStart);
      if (closingTagIndex !== -1) searchEnd = closingTagIndex;
    }
    const segment = text.substring(searchStart, searchEnd);

    const callRegex = new RegExp(`\\b${varName}\\(\\s*(['"])([^'"\\n]+)\\1`, 'g');
    let callMatch: RegExpExecArray | null;
    while ((callMatch = callRegex.exec(segment)) !== null) {
      const absoluteStart = searchStart + callMatch.index;
      const absoluteEnd = absoluteStart + callMatch[0].length;
      const innerKey = callMatch[2];
      const key = prefix ? `${prefix}.${innerKey}` : innerKey;
      const startPos = document.positionAt(absoluteStart);
      const endPos = document.positionAt(absoluteEnd);
      usages.push({ range: new vscode.Range(startPos, endPos), key, kind: 'directive' });
    }
  }
}

function findServiceUsages(
  document: vscode.TextDocument,
  text: string,
  usages: KeyUsage[],
): void {
  const serviceRegex = /(?:\.|\b)(?:translate|instant)\(\s*(['"])([^'"\n]+)\1/g;
  let match: RegExpExecArray | null;
  while ((match = serviceRegex.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    const key = match[2];
    const startPos = document.positionAt(start);
    const endPos = document.positionAt(end);
    usages.push({ range: new vscode.Range(startPos, endPos), key, kind: 'service' });
  }
}
