import * as vscode from 'vscode';
import { findKeyUsages, findDirectivePrefixAtOffset } from './detector';
import type { TranslationStore } from './translations';

/**
 * Describes the translation call enclosing the cursor, used to offer
 * translation-key completions.
 */
export interface CallContext {
  /** The quote character used in the key literal (' or "). */
  quote: string;
  /** Offset of the opening quote. */
  literalStart: number;
  /** Offset of the closing quote, or the end of the call match when the
   *  literal is unclosed (e.g. cursor at the end of a freshly opened call). */
  literalEnd: number;
  /** Literal prefix for dynamic usages (e.g. "messages."). Undefined for
   *  static usages. */
  dynamicPrefix?: string;
  /** Directive prefix from the enclosing `*transloco` directive
   *  (e.g. "b2b-account"). Undefined for pipe/service usages. */
  prefix?: string;
}

/**
 * Find the translation call enclosing the given position. Returns undefined
 * when the position is not inside a key literal.
 */
export function findCallContextAtPosition(
  document: vscode.TextDocument,
  position: vscode.Position,
): CallContext | undefined {
  const offset = document.offsetAt(position);
  const text = document.getText();
  const usages = findKeyUsages(document);

  for (const usage of usages) {
    const start = document.offsetAt(usage.range.start);
    const end = document.offsetAt(usage.range.end);
    if (offset < start || offset > end) continue;

    const segment = text.slice(start, end);
    const quoteMatch = segment.match(/['"]/);
    if (!quoteMatch || quoteMatch.index === undefined) continue;
    const quote = quoteMatch[0];
    const literalStart = start + quoteMatch.index;

    // Find the closing quote within the call match.
    let literalEnd = -1;
    for (let i = literalStart + 1; i < end; i++) {
      if (text[i] === quote) {
        literalEnd = i;
        break;
      }
    }
    if (literalEnd === -1) {
      // Unclosed literal — the literal runs to the end of the call match.
      literalEnd = end;
    }

    // Cursor must be inside the literal (between the quotes).
    if (offset < literalStart + 1 || offset > literalEnd) continue;

    return {
      quote,
      literalStart,
      literalEnd,
      ...(usage.dynamicPrefix !== undefined ? { dynamicPrefix: usage.dynamicPrefix } : {}),
      ...(usage.prefix !== undefined ? { prefix: usage.prefix } : {}),
    };
  }
  return findUnclosedCallContext(document, offset);
}

/**
 * Fallback for the case where the key literal is unclosed (e.g. the user just
 * typed `t('`). The detector's regexes require a closing quote, so this scans
 * for the last quote before the cursor and checks that it sits inside a
 * translation-call context.
 */
function findUnclosedCallContext(
  document: vscode.TextDocument,
  offset: number,
): CallContext | undefined {
  const text = document.getText();

  // Find the last quote before the cursor, not crossing a newline.
  let quoteIndex = -1;
  let quote = '';
  for (let i = offset - 1; i >= 0; i--) {
    const ch = text[i];
    if (ch === '\n') break;
    if (ch === "'" || ch === '"') {
      quoteIndex = i;
      quote = ch;
      break;
    }
  }
  if (quoteIndex === -1) return undefined;

  // The quote must sit inside a translation call. Accept:
  //  - service calls:  .translate(' / .instant(' / translate(' / instant('
  //  - directive calls: t(' / any identifier followed by '('
  //  - pipe start:     {{ '
  const lineStart = text.lastIndexOf('\n', quoteIndex - 1) + 1;
  const before = text.slice(lineStart, quoteIndex);
  const inCall =
    /(?:\.|\b)(?:translate|instant)\s*\(\s*$/.test(before) ||
    /\b[A-Za-z_$][\w$]*\s*\(\s*$/.test(before) ||
    /\{\{\s*$/.test(before);
  if (!inCall) return undefined;

  const prefix = findDirectivePrefixAtOffset(document, quoteIndex);
  return {
    quote,
    literalStart: quoteIndex,
    literalEnd: offset,
    ...(prefix !== undefined ? { prefix } : {}),
  };
}

/**
 * Offer translation-key completions inside translation calls
 * (`t('...')`, `{{ '...' | translate }}`, `.translate('...')`, etc.).
 */
export class TranslocoCompletionProvider implements vscode.CompletionItemProvider {
  constructor(
    private readonly getStore: () => TranslationStore,
    private readonly getDefaultLanguage: () => string,
  ) {}

  provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): vscode.CompletionList | undefined {
    const context = findCallContextAtPosition(document, position);
    if (!context) return undefined;

    const store = this.getStore();
    const defaultLanguage = this.getDefaultLanguage();
    const leafPaths = store.getLeafPaths(defaultLanguage);

    const items: vscode.CompletionItem[] = [];
    const prefix = context.prefix;
    for (const key of leafPaths) {
      if (context.dynamicPrefix) {
        const base = context.dynamicPrefix.endsWith('.')
          ? context.dynamicPrefix.slice(0, -1)
          : context.dynamicPrefix;
        if (key !== base && !key.startsWith(context.dynamicPrefix)) continue;
      } else if (prefix) {
        if (key !== prefix && !key.startsWith(prefix + '.')) continue;
      }

      const value = store.resolve(defaultLanguage, key);
      // The label shows the full file key (prefix included); the inserted
      // text is the relative key, since the directive applies the prefix.
      const relativeKey = prefix ? key.slice(prefix.length + 1) : key;
      const item = new vscode.CompletionItem(key, vscode.CompletionItemKind.Value);
      item.insertText = relativeKey;
      item.detail = value;
      item.documentation = value;

      // Replace the current literal content: from after the opening quote to
      // the closing quote (when the literal is closed) or to the cursor.
      const startPos = document.positionAt(context.literalStart + 1);
      const text = document.getText();
      const isClosed = context.literalEnd > context.literalStart + 1 && text[context.literalEnd] === context.quote;
      const endOffset = isClosed ? context.literalEnd : document.offsetAt(position);
      const endPos = document.positionAt(endOffset);
      item.range = new vscode.Range(startPos, endPos);

      items.push(item);
    }

    return new vscode.CompletionList(items, false);
  }
}
