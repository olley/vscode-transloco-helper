import * as assert from 'assert';
import { findKeyUsages, usageMatchesKey } from '../../detector';

/** Minimal TextDocument-like fake implementing the methods detector.ts uses. */
class FakeDocument {
  languageId: string;
  text: string;
  constructor(languageId: string, text: string) {
    this.languageId = languageId;
    this.text = text;
  }
  getText(): string {
    return this.text;
  }
  positionAt(offset: number): { line: number; character: number } {
    const before = this.text.slice(0, offset);
    const lines = before.split('\n');
    return { line: lines.length - 1, character: lines[lines.length - 1].length };
  }
  offsetAt(position: { line: number; character: number }): number {
    const lines = this.text.split('\n');
    let offset = 0;
    for (let i = 0; i < position.line; i++) offset += lines[i].length + 1;
    return offset + position.character;
  }
}

function doc(languageId: string, text: string): any {
  return new FakeDocument(languageId, text);
}

suite('detector', () => {
  suite('html pipe usage', () => {
    test('finds a simple pipe usage', () => {
      const usages = findKeyUsages(doc('html', `<p>{{ 'some.key' | translate }}</p>`));
      assert.strictEqual(usages.length, 1);
      assert.strictEqual(usages[0].key, 'some.key');
      assert.strictEqual(usages[0].kind, 'pipe');
    });

    test('finds multiple pipe usages', () => {
      const usages = findKeyUsages(doc('html', `{{ 'a.b' | translate }} {{ 'c.d' | translate }}`));
      assert.strictEqual(usages.length, 2);
      assert.deepStrictEqual(usages.map((u) => u.key), ['a.b', 'c.d']);
    });
  });

  suite('html directive usage', () => {
    test('finds directive with prefix', () => {
      const text = `<ng-container *transloco="let t; prefix: 'pfx'">{{ t('inner.key') }}</ng-container>`;
      const usages = findKeyUsages(doc('html', text));
      assert.strictEqual(usages.length, 1);
      assert.strictEqual(usages[0].key, 'pfx.inner.key');
      assert.strictEqual(usages[0].kind, 'directive');
    });

    test('finds directive without prefix', () => {
      const text = `<div *transloco="let t">{{ t('a.b') }}</div>`;
      const usages = findKeyUsages(doc('html', text));
      assert.strictEqual(usages.length, 1);
      assert.strictEqual(usages[0].key, 'a.b');
    });

    test('finds directive with nested elements', () => {
      const text = `<div *transloco="let t"><span>{{ t('inner') }}</span></div>`;
      const usages = findKeyUsages(doc('html', text));
      assert.strictEqual(usages.length, 1);
      assert.strictEqual(usages[0].key, 'inner');
    });
  });

  suite('comment exclusion', () => {
    test('ignores usages inside html comments', () => {
      const text = `<!-- {{ 'x.y' | translate }} -->`;
      assert.strictEqual(findKeyUsages(doc('html', text)).length, 0);
    });

    test('ignores usages inside line comments (typescript)', () => {
      const text = `// this.translate.instant('x.y')\nthis.translate.instant('real.key')`;
      const usages = findKeyUsages(doc('typescript', text));
      assert.strictEqual(usages.length, 1);
      assert.strictEqual(usages[0].key, 'real.key');
    });

    test('ignores usages inside block comments (typescript)', () => {
      const text = `/* this.translate.instant('x.y') */\nthis.translate.instant('real.key')`;
      const usages = findKeyUsages(doc('typescript', text));
      assert.strictEqual(usages.length, 1);
      assert.strictEqual(usages[0].key, 'real.key');
    });

    test('does not treat // inside a string literal as a comment', () => {
      const text = `const s = "// not a comment";\nthis.translate.instant('real.key')`;
      const usages = findKeyUsages(doc('typescript', text));
      assert.strictEqual(usages.length, 1);
      assert.strictEqual(usages[0].key, 'real.key');
    });
  });

  suite('react-flavored language ids', () => {
    test('finds service calls in typescriptreact', () => {
      const usages = findKeyUsages(doc('typescriptreact', `this.translocoService.translate('some.key')`));
      assert.strictEqual(usages.length, 1);
      assert.strictEqual(usages[0].key, 'some.key');
    });

    test('finds service calls in javascriptreact', () => {
      const usages = findKeyUsages(doc('javascriptreact', `translate('some.key')`));
      assert.strictEqual(usages.length, 1);
      assert.strictEqual(usages[0].key, 'some.key');
    });

    test('finds inline template usage in typescriptreact', () => {
      const text = "@Component({ template: `<p>{{ 'a.b' | translate }}</p>` })";
      const usages = findKeyUsages(doc('typescriptreact', text));
      assert.strictEqual(usages.length, 1);
      assert.strictEqual(usages[0].key, 'a.b');
    });
  });

  suite('typescript service usage', () => {
    test('finds translate service call', () => {
      const usages = findKeyUsages(doc('typescript', `this.translocoService.translate('some.key')`));
      assert.strictEqual(usages.length, 1);
      assert.strictEqual(usages[0].key, 'some.key');
      assert.strictEqual(usages[0].kind, 'service');
    });

    test('finds instant service call', () => {
      const usages = findKeyUsages(doc('typescript', `this.translate.instant('some.key')`));
      assert.strictEqual(usages.length, 1);
      assert.strictEqual(usages[0].key, 'some.key');
    });
  });

  suite('inline template usage (typescript)', () => {
    test('finds directive inside inline template literal', () => {
      const text = "@Component({ template: `<ng-container *transloco=\"let t; prefix: 'pfx'\">{{ t('inner') }}</ng-container>` })";
      const usages = findKeyUsages(doc('typescript', text));
      assert.strictEqual(usages.length, 1);
      assert.strictEqual(usages[0].key, 'pfx.inner');
      assert.strictEqual(usages[0].kind, 'directive');
    });

    test('finds pipe inside inline template literal', () => {
      const text = "@Component({ template: `<p>{{ 'a.b' | translate }}</p>` })";
      const usages = findKeyUsages(doc('typescript', text));
      assert.strictEqual(usages.length, 1);
      assert.strictEqual(usages[0].key, 'a.b');
      assert.strictEqual(usages[0].kind, 'pipe');
    });

    test('ignores template literals without transloco', () => {
      const text = "const s = `plain template ${x}`;";
      assert.strictEqual(findKeyUsages(doc('typescript', text)).length, 0);
    });
  });

  suite('unsupported languages', () => {
    test('returns no usages for unsupported language', () => {
      assert.strictEqual(findKeyUsages(doc('json', `{ "a": "b" }`)).length, 0);
    });
  });
});

suite('dynamic prefix usage', () => {
  test('detects dynamic directive call with prefix', () => {
    const text = `<ng-container *transloco="let t; prefix: 'pfx'">{{ t("messages." + someVariable) }}</ng-container>`;
    const usages = findKeyUsages(doc('html', text));
    assert.strictEqual(usages.length, 1);
    assert.strictEqual(usages[0].key, 'pfx.messages.');
    assert.strictEqual(usages[0].dynamicPrefix, 'pfx.messages.');
    assert.strictEqual(usages[0].kind, 'directive');
  });

  test('detects dynamic pipe usage', () => {
    const text = `{{ 'messages.' + someVariable | translate }}`;
    const usages = findKeyUsages(doc('html', text));
    assert.strictEqual(usages.length, 1);
    assert.strictEqual(usages[0].key, 'messages.');
    assert.strictEqual(usages[0].dynamicPrefix, 'messages.');
    assert.strictEqual(usages[0].kind, 'pipe');
  });

  test('detects dynamic service call', () => {
    const usages = findKeyUsages(doc('typescript', `this.translocoService.translate("messages." + someVariable)`));
    assert.strictEqual(usages.length, 1);
    assert.strictEqual(usages[0].key, 'messages.');
    assert.strictEqual(usages[0].dynamicPrefix, 'messages.');
    assert.strictEqual(usages[0].kind, 'service');
  });

  test('detects dynamic instant call', () => {
    const usages = findKeyUsages(doc('typescript', `translate.instant('messages.' + someVariable)`));
    assert.strictEqual(usages.length, 1);
    assert.strictEqual(usages[0].dynamicPrefix, 'messages.');
  });

  test('static usage has no dynamicPrefix', () => {
    const usages = findKeyUsages(doc('html', `{{ 'some.key' | translate }}`));
    assert.strictEqual(usages[0].dynamicPrefix, undefined);
  });
});

suite('usageMatchesKey', () => {
  const staticUsage = (key: string) => ({ key, kind: 'pipe' as const, range: undefined as any });

  test('matches an exact static key', () => {
    assert.strictEqual(usageMatchesKey(staticUsage('a.b'), 'a.b'), true);
  });

  test('matches a parent key query against a subtree usage', () => {
    assert.strictEqual(usageMatchesKey(staticUsage('a.b.c'), 'a.b'), true);
    assert.strictEqual(usageMatchesKey(staticUsage('a.b.c'), 'a'), true);
  });

  test('does not match unrelated keys', () => {
    assert.strictEqual(usageMatchesKey(staticUsage('a.b'), 'a.c'), false);
    assert.strictEqual(usageMatchesKey(staticUsage('a.b'), 'b'), false);
    assert.strictEqual(usageMatchesKey(staticUsage('a.b'), 'a.b.c'), false);
  });

  test('matches dynamic prefix usages', () => {
    const dynamic = { key: 'messages.', dynamicPrefix: 'messages.', kind: 'service' as const, range: undefined as any };
    assert.strictEqual(usageMatchesKey(dynamic, 'messages'), true);
    assert.strictEqual(usageMatchesKey(dynamic, 'messages.loading'), true);
    assert.strictEqual(usageMatchesKey(dynamic, 'other.loading'), false);
  });

  test('matches dynamic prefix usages without trailing dot', () => {
    const dynamic = { key: 'messages', dynamicPrefix: 'messages', kind: 'service' as const, range: undefined as any };
    assert.strictEqual(usageMatchesKey(dynamic, 'messages'), true);
    assert.strictEqual(usageMatchesKey(dynamic, 'messages.loading'), true);
  });
});
