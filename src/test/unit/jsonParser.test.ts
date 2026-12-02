import * as assert from 'assert';
import { parseJsonWithPositions, resolvePath } from '../../jsonParser';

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
