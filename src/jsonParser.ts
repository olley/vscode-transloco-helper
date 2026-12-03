import { parseTree, type Node } from 'jsonc-parser';

/**
 * Minimal JSON parser that records the line/column of every key.
 * Used to jump to a translation entry inside a nested JSON file.
 *
 * Built on top of the `jsonc-parser` package, which provides a full AST with
 * source locations for every node.
 */

export interface JsonKeyPosition {
  /** Dot-notation path of the key, e.g. "messages.loading" */
  path: string;
  /** 0-based line of the key string */
  line: number;
  /** 0-based character offset of the key string within the line */
  column: number;
  /** Offset just past the end of the value for leaf entries (primitive value).
   *  Undefined for non-leaf (object/array) entries. */
  entryEndOffset?: number;
}

export interface ParsedJson {
  data: unknown;
  positions: Map<string, JsonKeyPosition>;
}

/** Compute the 0-based line/column of an offset by scanning the text. */
export function lineAndCharacter(text: string, offset: number): { line: number; column: number } {
  let line = 0;
  let column = 0;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text.charCodeAt(i) === 10 /* \n */) {
      line++;
      column = 0;
    } else {
      column++;
    }
  }
  return { line, column };
}

export function parseJsonWithPositions(text: string): ParsedJson {
  const data = JSON.parse(text);
  const positions = new Map<string, JsonKeyPosition>();

  const walk = (node: Node, path: string): void => {
    if (node.type === 'object') {
      for (const property of node.children ?? []) {
        const keyNode = property.children?.[0];
        if (!keyNode || keyNode.type !== 'string') continue;
        const key = keyNode.value as string;
        const keyPath = path ? `${path}.${key}` : key;
        const { line, column } = lineAndCharacter(text, keyNode.offset);
        const valueNode = property.children?.[1];
        const isLeaf = valueNode && valueNode.type !== 'object' && valueNode.type !== 'array';
        const entryEndOffset = isLeaf ? valueNode.offset + valueNode.length : undefined;
        if (!positions.has(keyPath)) {
          positions.set(keyPath, { path: keyPath, line, column, entryEndOffset });
        }
        if (valueNode) walk(valueNode, keyPath);
      }
    } else if (node.type === 'array') {
      for (const child of node.children ?? []) {
        walk(child, path);
      }
    }
  };

  const ast = parseTree(text);
  if (ast) walk(ast, '');

  return { data, positions };
}


/**
 * Return the dot-notation key whose key string contains the given position,
 * or undefined when the position is not on a key. The key string spans
 * `column` .. `column + key.length + 2` (quotes included).
 */
export function keyAtPosition(
  positions: Map<string, JsonKeyPosition>,
  line: number,
  character: number,
): string | undefined {
  for (const [key, pos] of positions) {
    if (pos.line !== line) continue;
    const start = pos.column;
    const end = start + key.length + 2; // key string including quotes
    if (character >= start && character <= end) return key;
  }
  return undefined;
}

/**
 * Resolve a dot-notation path against a parsed JSON object.
 * Returns the value (usually a string) or undefined when missing.
 */
export function resolvePath(data: unknown, dotPath: string): unknown {
  const parts = dotPath.split('.');
  let current: unknown = data;
  for (const part of parts) {
    if (current === null || typeof current !== 'object') {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

/**
 * Return the key whose key string contains the given position, along with that
 * specific occurrence's line/column. Unlike `keyAtPosition`, this resolves the
 * exact occurrence (including duplicate keys) rather than the first stored one.
 */
export function keyPositionAt(
  positions: Map<string, JsonKeyPosition>,
  line: number,
  character: number,
): { key: string; line: number; column: number; entryEndOffset?: number } | undefined {
  for (const [key, pos] of positions) {
    if (pos.line !== line) continue;
    const start = pos.column;
    const end = start + key.length + 2;
    if (character >= start && character <= end) {
      return { key, line: pos.line, column: pos.column, entryEndOffset: pos.entryEndOffset };
    }
  }
  return undefined;
}
