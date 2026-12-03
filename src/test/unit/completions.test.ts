import * as assert from 'assert';
import { findCallContextAtPosition } from '../../completions';

/** Minimal TextDocument-like fake implementing the methods used by completions. */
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

function posOf(text: string, offset: number): any {
  const d = new FakeDocument('html', text);
  return d.positionAt(offset);
}

suite('completions', () => {
  suite('findCallContextAtPosition', () => {
    test('finds context inside a pipe usage key literal', () => {
      const text = `{{ 'some.key' | translate }}`;
      const d = doc('html', text);
      // cursor inside the key literal
      const offset = text.indexOf('some') + 2;
      const context = findCallContextAtPosition(d, d.positionAt(offset));
      assert.ok(context);
      assert.strictEqual(context.quote, "'");
      assert.strictEqual(text[context.literalStart], "'");
      assert.strictEqual(text[context.literalEnd], "'");
    });

    test('returns undefined when cursor is outside any call', () => {
      const text = `<p>hello</p>`;
      const d = doc('html', text);
      const context = findCallContextAtPosition(d, d.positionAt(3));
      assert.strictEqual(context, undefined);
    });

    test('returns undefined when cursor is in the pipe part of a usage', () => {
      const text = `{{ 'some.key' | translate }}`;
      const d = doc('html', text);
      // cursor on the word "translate" (outside the literal)
      const offset = text.indexOf('translate') + 2;
      const context = findCallContextAtPosition(d, d.positionAt(offset));
      assert.strictEqual(context, undefined);
    });

    test('finds context inside a directive call', () => {
      const text = `<ng-container *transloco="let t">{{ t('inner.key') }}</ng-container>`;
      const d = doc('html', text);
      const offset = text.indexOf('inner') + 1;
      const context = findCallContextAtPosition(d, d.positionAt(offset));
      assert.ok(context);
      assert.strictEqual(context.quote, "'");
    });

    test('finds context inside a service call', () => {
      const text = `this.translocoService.translate('some.key')`;
      const d = doc('typescript', text);
      const offset = text.indexOf('some') + 1;
      const context = findCallContextAtPosition(d, d.positionAt(offset));
      assert.ok(context);
      assert.strictEqual(context.quote, "'");
    });

    test('flags dynamic pipe usages with the literal prefix', () => {
      const text = `{{ 'messages.' + variable | translate }}`;
      const d = doc('html', text);
      const offset = text.indexOf('messages') + 2;
      const context = findCallContextAtPosition(d, d.positionAt(offset));
      assert.ok(context);
      assert.strictEqual(context.dynamicPrefix, 'messages.');
    });

    test('flags dynamic service usages with the literal prefix', () => {
      const text = `this.translate.instant('messages.' + variable)`;
      const d = doc('typescript', text);
      const offset = text.indexOf('messages') + 2;
      const context = findCallContextAtPosition(d, d.positionAt(offset));
      assert.ok(context);
      assert.strictEqual(context.dynamicPrefix, 'messages.');
    });

    test('finds context inside an inline template in a TS file', () => {
      const text = '@Component({ template: `<ng-container *transloco="let t">{{ t(\'inner.key\') }}</ng-container>` })';
      const d = doc('typescript', text);
      const offset = text.indexOf('inner') + 1;
      const context = findCallContextAtPosition(d, d.positionAt(offset));
      assert.ok(context);
    });

    test('exposes the directive prefix for a prefixed directive usage', () => {
      const text = `<ng-container *transloco="let t; prefix: 'b2b-account'">{{ t('some.key') }}</ng-container>`;
      const d = doc('html', text);
      const offset = text.indexOf('some') + 1;
      const context = findCallContextAtPosition(d, d.positionAt(offset));
      assert.ok(context);
      assert.strictEqual(context.prefix, 'b2b-account');
    });

    test('exposes the directive prefix for a dynamic directive usage', () => {
      const text = `<ng-container *transloco="let t; prefix: 'b2b-account'">{{ t('messages.' + variable) }}</ng-container>`;
      const d = doc('html', text);
      const offset = text.indexOf('messages') + 2;
      const context = findCallContextAtPosition(d, d.positionAt(offset));
      assert.ok(context);
      assert.strictEqual(context.prefix, 'b2b-account');
      assert.strictEqual(context.dynamicPrefix, 'b2b-account.messages.');
    });

    test('exposes the directive prefix inside an inline template', () => {
      const text = '@Component({ template: `<ng-container *transloco="let t; prefix: \'b2b-account\'">{{ t(\'inner.key\') }}</ng-container>` })';
      const d = doc('typescript', text);
      const offset = text.indexOf('inner') + 1;
      const context = findCallContextAtPosition(d, d.positionAt(offset));
      assert.ok(context);
      assert.strictEqual(context.prefix, 'b2b-account');
    });

    test('detects the directive prefix for an unclosed literal', () => {
      const text = `<ng-container *transloco="let t; prefix: 'b2b-account'">{{ t('mes`;
      const d = doc('html', text);
      const offset = text.length;
      const context = findCallContextAtPosition(d, d.positionAt(offset));
      assert.ok(context);
      assert.strictEqual(context.prefix, 'b2b-account');
    });

    test('handles unclosed literal at the end of the call', () => {
      const text = `this.translate.instant('mes`;
      const d = doc('typescript', text);
      const offset = text.length;
      const context = findCallContextAtPosition(d, d.positionAt(offset));
      assert.ok(context);
      assert.strictEqual(context.quote, "'");
    });
  });
});
