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
  /** Pre-computed offsets where each line starts (for O(log n) line lookups) */
  lineOffsets: number[];
}

/** Compute the 0-based line/column of an offset by binary search on pre-computed line offsets. */
export function lineAndCharacter(text: string, offset: number, lineOffsets: number[]): { line: number; column: number } {
  // Binary search to find the line
  let low = 0;
  let high = lineOffsets.length - 1;
  while (low < high) {
    const mid = Math.floor((low + high + 1) / 2);
    if (lineOffsets[mid] <= offset) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  const line = low;
  const column = offset - lineOffsets[low];
  return { line, column };
}

export function parseJsonWithPositions(text: string): ParsedJson {
  const data = JSON.parse(text);
  const positions = new Map<string, JsonKeyPosition>();
  
  // Pre-compute line offsets for O(log n) line lookups
  const lineOffsets: number[] = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10 /* \n */) {
      lineOffsets.push(i + 1);
    }
  }

  const walk = (node: Node, path: string): void => {
    if (node.type === 'object') {
      for (const property of node.children ?? []) {
        const keyNode = property.children?.[0];
        if (!keyNode || keyNode.type !== 'string') continue;
        const key = keyNode.value as string;
        const keyPath = path ? `${path}.${key}` : key;
        const { line, column } = lineAndCharacter(text, keyNode.offset, lineOffsets);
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

  return { data, positions, lineOffsets };
}
/**
 * Find the position on a specific line. Returns the matching position or undefined.
 * This is a helper to consolidate logic shared by keyAtPosition and keyPositionAt.
 */
function findPositionOnLine(
  positions: Map<string, JsonKeyPosition>,
  line: number,
  character: number,
): { key: string; pos: JsonKeyPosition } | undefined {
  for (const [key, pos] of positions) {
    if (pos.line !== line) continue;
    const start = pos.column;
    const end = start + key.length + 2; // key string including quotes
    if (character >= start && character <= end) {
      return { key, pos };
    }
  }
  return undefined;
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
  return findPositionOnLine(positions, line, character)?.key;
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
  const result = findPositionOnLine(positions, line, character);
  if (!result) return undefined;
  const { key, pos } = result;
  return { key, line: pos.line, column: pos.column, entryEndOffset: pos.entryEndOffset };
}
