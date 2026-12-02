import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { TranslationStore } from '../../translations';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'transloco-test-'));
}

function writeJson(dir: string, language: string, data: unknown): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${language}.json`), JSON.stringify(data, null, 2), 'utf8');
}

suite('TranslationStore', () => {
  let dir: string;
  let store: TranslationStore;

  setup(() => {
    dir = makeTempDir();
    store = new TranslationStore(dir, 'i18n');
  });

  teardown(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('getLanguages lists json files sorted, excluding non-json', () => {
    writeJson(path.join(dir, 'i18n'), 'en', { a: '1' });
    writeJson(path.join(dir, 'i18n'), 'de', { a: '1' });
    fs.writeFileSync(path.join(dir, 'i18n', 'readme.txt'), 'x');
    assert.deepStrictEqual(store.getLanguages(), ['de', 'en']);
  });

  test('getLanguages returns empty when asset dir missing', () => {
    assert.deepStrictEqual(store.getLanguages(), []);
  });

  test('resolve returns string values and undefined for missing', () => {
    writeJson(path.join(dir, 'i18n'), 'en', { greeting: 'Hello', nested: { deep: 'World' } });
    assert.strictEqual(store.resolve('en', 'greeting'), 'Hello');
    assert.strictEqual(store.resolve('en', 'nested.deep'), 'World');
    assert.strictEqual(store.resolve('en', 'missing'), undefined);
    assert.strictEqual(store.resolve('missing-lang', 'greeting'), undefined);
  });

  test('resolve stringifies non-string leaf values', () => {
    writeJson(path.join(dir, 'i18n'), 'en', { count: 42, flag: true });
    assert.strictEqual(store.resolve('en', 'count'), '42');
    assert.strictEqual(store.resolve('en', 'flag'), 'true');
  });

  test('positionOf returns file path and position', () => {
    writeJson(path.join(dir, 'i18n'), 'en', { greeting: 'Hello' });
    const found = store.positionOf('en', 'greeting');
    assert.ok(found);
    assert.strictEqual(found!.filePath, path.join(dir, 'i18n', 'en.json'));
    assert.strictEqual(found!.position.path, 'greeting');
  });

  test('ensureEntry creates file and nested intermediate objects', () => {
    const filePath = store.ensureEntry('fr', 'a.b.c', 'value');
    assert.ok(filePath);
    const data = JSON.parse(fs.readFileSync(filePath!, 'utf8'));
    assert.deepStrictEqual(data, { a: { b: { c: 'value' } } });
    assert.strictEqual(store.resolve('fr', 'a.b.c'), 'value');
  });

  test('ensureEntries writes multiple entries in one cycle', () => {
    store.ensureEntries('en', [
      { dotPath: 'a', value: '1' },
      { dotPath: 'b.c', value: '2' },
    ]);
    const data = JSON.parse(fs.readFileSync(path.join(dir, 'i18n', 'en.json'), 'utf8'));
    assert.deepStrictEqual(data, { a: '1', b: { c: '2' } });
  });

  test('ensureEntry rejects invalid language codes', () => {
    assert.strictEqual(store.ensureEntry('bad/lang', 'a', '1'), undefined);
    assert.strictEqual(store.ensureEntry('..', 'a', '1'), undefined);
  });

  test('getLeafPaths collects leaf paths excluding intermediate objects', () => {
    writeJson(path.join(dir, 'i18n'), 'en', { a: { b: 'x', c: 'y' }, d: 'z', list: [1, 2] });
    const leaves = store.getLeafPaths('en').sort();
    assert.deepStrictEqual(leaves, ['a.b', 'a.c', 'd', 'list']);
  });

  test('getMissingKeys returns default keys missing in target language', () => {
    writeJson(path.join(dir, 'i18n'), 'en', { a: '1', b: '2', c: '3' });
    writeJson(path.join(dir, 'i18n'), 'de', { a: '1' });
    assert.deepStrictEqual(store.getMissingKeys('de', 'en').sort(), ['b', 'c']);
    assert.deepStrictEqual(store.getMissingKeys('en', 'en'), []);
  });

  test('removeEntries deletes keys and prunes empty intermediates', () => {
    writeJson(path.join(dir, 'i18n'), 'en', { a: { b: 'x', c: 'y' }, d: 'z' });
    assert.strictEqual(store.removeEntries('en', ['a.b', 'a.c']), true);
    const data = JSON.parse(fs.readFileSync(path.join(dir, 'i18n', 'en.json'), 'utf8'));
    assert.deepStrictEqual(data, { d: 'z' });
  });

  test('removeEntries returns false for invalid language', () => {
    assert.strictEqual(store.removeEntries('bad/lang', ['a']), false);
  });

  test('removeEntries returns true for empty dotPaths', () => {
    assert.strictEqual(store.removeEntries('en', []), true);
  });
});
