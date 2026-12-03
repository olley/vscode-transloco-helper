import * as assert from 'assert';
import { parseJsonWithPositions, resolvePath, keyAtPosition } from '../../jsonParser';

suite('jsonParser', () => {
  test('parses nested object and records key positions', () => {
    const text = JSON.stringify({ a: { b: 'x' }, c: 'y' }, null, 2);
    const { data, positions } = parseJsonWithPositions(text);
    assert.deepStrictEqual(data, { a: { b: 'x' }, c: 'y' });
    assert.ok(positions.has('a'));
    assert.ok(positions.has('a.b'));
    assert.ok(positions.has('c'));
  });

  test('records line/column of each key', () => {
    const text = '{\n  "hello": "world"\n}';
    const { positions } = parseJsonWithPositions(text);
    const pos = positions.get('hello');
    assert.ok(pos);
    assert.strictEqual(pos!.line, 1);
  });

  test('resolvePath returns nested values', () => {
    const data = { a: { b: { c: 'deep' } }, list: [1, 2] };
    assert.strictEqual(resolvePath(data, 'a.b.c'), 'deep');
    assert.deepStrictEqual(resolvePath(data, 'list'), [1, 2]);
    assert.strictEqual(resolvePath(data, 'missing.path'), undefined);
    assert.strictEqual(resolvePath(data, 'a.b.c.d'), undefined);
  });

  test('resolvePath returns undefined for non-object intermediate', () => {
    const data = { a: 'string' };
    assert.strictEqual(resolvePath(data, 'a.b'), undefined);
  });
});

suite('keyAtPosition', () => {
  test('returns the key whose key string contains the position', () => {
    const text = '{\n  "greeting": "Hello",\n  "nested": {\n    "inner": "x"\n  }\n}';
    const { positions } = parseJsonWithPositions(text);
    const pos = positions.get('greeting');
    assert.ok(pos);
    // Cursor on the key string itself (column of the opening quote).
    assert.strictEqual(keyAtPosition(positions, pos!.line, pos!.column), 'greeting');
    // Cursor at the closing quote.
    assert.strictEqual(keyAtPosition(positions, pos!.line, pos!.column + '"greeting"'.length - 1), 'greeting');
    // Cursor past the key string (on the value) does not match.
    assert.strictEqual(keyAtPosition(positions, pos!.line, pos!.column + 20), undefined);
  });

  test('matches nested keys by their own position', () => {
    const text = '{\n  "nested": {\n    "inner": "x"\n  }\n}';
    const { positions } = parseJsonWithPositions(text);
    const pos = positions.get('nested.inner');
    assert.ok(pos);
    assert.strictEqual(keyAtPosition(positions, pos!.line, pos!.column), 'nested.inner');
  });

  test('returns undefined when the position is not on any key', () => {
    const text = '{\n  "a": "b"\n}';
    const { positions } = parseJsonWithPositions(text);
    assert.strictEqual(keyAtPosition(positions, 0, 0), undefined);
    assert.strictEqual(keyAtPosition(positions, 2, 0), undefined);
  });
});
