/**
 * Minimal JSON parser that records the line/column of every key.
 * Used to jump to a translation entry inside a nested JSON file.
 */

export interface JsonKeyPosition {
  /** Dot-notation path of the key, e.g. "messages.loading" */
  path: string;
  /** 0-based line of the key string */
  line: number;
  /** 0-based character offset of the key string within the line */
  column: number;
}

export interface ParsedJson {
  data: unknown;
  positions: Map<string, JsonKeyPosition>;
}

export function parseJsonWithPositions(text: string): ParsedJson {
  let index = 0;
  const positions = new Map<string, JsonKeyPosition>();

  // Precompute the offset of every line start once, so each key lookup is
  // O(log n) instead of O(n) — keeps large JSON files fast to parse.
  const lineStarts: number[] = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10 /* \n */) lineStarts.push(i + 1);
  }

  const lineAndColumn = (pos: number): { line: number; column: number } => {
    // Binary search for the last line start <= pos.
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo, column: pos - lineStarts[lo] };
  };

  const skipWhitespace = () => {
    while (index < text.length) {
      const ch = text[index];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        index++;
      } else {
        break;
      }
    }
  };

  const parseString = (): string => {
    // text[index] === '"'
    index++; // opening quote
    let result = '';
    while (index < text.length) {
      const ch = text[index];
      if (ch === '"') {
        index++;
        return result;
      }
      if (ch === '\\') {
        const next = text[index + 1];
        switch (next) {
          case 'n': result += '\n'; break;
          case 't': result += '\t'; break;
          case 'r': result += '\r'; break;
          case 'b': result += '\b'; break;
          case 'f': result += '\f'; break;
          case 'u': {
            const hex = text.substring(index + 2, index + 6);
            let code = parseInt(hex, 16);
            // Handle UTF-16 surrogate pairs: high surrogate followed by \uXXXX low surrogate.
            if (code >= 0xd800 && code <= 0xdbff && text.startsWith('\\u', index + 6)) {
              const lowHex = text.substring(index + 8, index + 12);
              const low = parseInt(lowHex, 16);
              if (low >= 0xdc00 && low <= 0xdfff) {
                code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
                result += String.fromCodePoint(code);
                index += 4 + 6; // first hex + second \uXXXX escape
                break;
              }
            }
            result += String.fromCharCode(code);
            index += 4;
            break;
          }
          default: result += next ?? '';
        }
        index += 2;
        continue;
      }
      result += ch;
      index++;
    }
    throw new Error('Unterminated string');
  };

  const parseValue = (path: string): unknown => {
    skipWhitespace();
    const ch = text[index];
    if (ch === '{') {
      return parseObject(path);
    }
    if (ch === '[') {
      return parseArray(path);
    }
    if (ch === '"') {
      return parseString();
    }
    if (ch === '-' || (ch >= '0' && ch <= '9')) {
      return parseNumber();
    }
    if (text.startsWith('true', index)) {
      index += 4;
      return true;
    }
    if (text.startsWith('false', index)) {
      index += 5;
      return false;
    }
    if (text.startsWith('null', index)) {
      index += 4;
      return null;
    }
    throw new Error(`Unexpected character '${ch}' at index ${index}`);
  };

  const parseObject = (path: string): Record<string, unknown> => {
    index++; // '{'
    const obj: Record<string, unknown> = {};
    skipWhitespace();
    if (text[index] === '}') {
      index++;
      return obj;
    }
    for (;;) {
      skipWhitespace();
      if (text[index] !== '"') {
        throw new Error(`Expected string key at index ${index}`);
      }
      const keyStart = index;
      const key = parseString();
      const keyPath = path ? `${path}.${key}` : key;
      const { line, column } = lineAndColumn(keyStart);
      // Record the position of the key; first occurrence wins (duplicate keys are rare).
      if (!positions.has(keyPath)) {
        positions.set(keyPath, { path: keyPath, line, column });
      }
      skipWhitespace();
      if (text[index] !== ':') {
        throw new Error(`Expected ':' at index ${index}`);
      }
      index++;
      obj[key] = parseValue(keyPath);
      skipWhitespace();
      if (text[index] === ',') {
        index++;
        continue;
      }
      if (text[index] === '}') {
        index++;
        return obj;
      }
      throw new Error(`Expected ',' or '}' at index ${index}`);
    }
  };

  const parseArray = (path: string): unknown[] => {
    index++; // '['
    const arr: unknown[] = [];
    skipWhitespace();
    if (text[index] === ']') {
      index++;
      return arr;
    }
    for (;;) {
      arr.push(parseValue(path));
      skipWhitespace();
      if (text[index] === ',') {
        index++;
        continue;
      }
      if (text[index] === ']') {
        index++;
        return arr;
      }
      throw new Error(`Expected ',' or ']' at index ${index}`);
    }
  };

  const parseNumber = (): number => {
    const start = index;
    // Strict JSON number: -?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?
    const rest = text.slice(index);
    const match = rest.match(/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/);
    if (!match) {
      throw new Error(`Invalid number at index ${index}`);
    }
    index += match[0].length;
    return Number(match[0]);
  };

  const data = parseValue('');
  return { data, positions };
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
