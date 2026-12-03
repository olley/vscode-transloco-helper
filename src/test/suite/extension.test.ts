import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

suite('Extension smoke tests', () => {
  test('extension is present and activates', async () => {
    const extension = vscode.extensions.getExtension('Olley.transloco-helper');
    assert.ok(extension, 'Extension should be present');
    await extension.activate();
    assert.strictEqual(extension.isActive, true);
  });

  test('commands are registered', async () => {
    const commands = await vscode.commands.getCommands(true);
    assert.ok(commands.includes('translocoHelper.createMissingEntries'));
    assert.ok(commands.includes('translocoHelper.removeUnusedEntries'));
  });

  test('configuration defaults are readable', () => {
    const config = vscode.workspace.getConfiguration('translocoHelper');
    assert.strictEqual(config.get<string>('assetPath'), 'src/assets/i18n');
    assert.strictEqual(config.get<string>('defaultLanguage'), 'en');
  });
});

suite('Extension Test Suite', () => {
  let fixtureDir: string;
  let assetDir: string;
  let previousAssetPath: string | undefined;
  let previousDefaultLanguage: string | undefined;
  const windowOverrides = new Map<string, PropertyDescriptor>();

  function overrideWindow(name: keyof typeof vscode.window, implementation: unknown): void {
    if (!windowOverrides.has(name)) {
      const descriptor = Object.getOwnPropertyDescriptor(vscode.window, name);
      assert.ok(descriptor, `Missing window API: ${name}`);
      windowOverrides.set(name, descriptor);
    }
    Object.defineProperty(vscode.window, name, { configurable: true, value: implementation });
  }

  function writeFile(relativePath: string, content: string): string {
    const filePath = path.join(fixtureDir, relativePath);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
    return filePath;
  }

  function writeLanguage(language: string, data: unknown): string {
    return writeFile(`i18n/${language}.json`, JSON.stringify(data, null, 2) + '\n');
  }

  function readLanguage(language: string): unknown {
    return JSON.parse(fs.readFileSync(path.join(assetDir, `${language}.json`), 'utf8'));
  }

  async function showFile(filePath: string): Promise<vscode.TextDocument> {
    const document = await vscode.workspace.openTextDocument(filePath);
    await vscode.window.showTextDocument(document);
    return document;
  }

  async function lenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    return (await vscode.commands.executeCommand<vscode.CodeLens[]>(
      'vscode.executeCodeLensProvider', document.uri,
    )) ?? [];
  }

  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension('Olley.transloco-helper');
    assert.ok(extension, 'Extension should be present');
    await extension.activate();
    assert.strictEqual(extension.isActive, true);
  });

  setup(async () => {
    const workspace = vscode.workspace.workspaceFolders?.[0];
    assert.ok(workspace, 'Integration tests require a workspace');
    fixtureDir = fs.mkdtempSync(path.join(workspace.uri.fsPath, 'transloco-test-'));
    assetDir = path.join(fixtureDir, 'i18n');

    const config = vscode.workspace.getConfiguration('translocoHelper');
    previousAssetPath = config.inspect<string>('assetPath')?.globalValue;
    previousDefaultLanguage = config.inspect<string>('defaultLanguage')?.globalValue;
    await config.update('assetPath', assetDir, vscode.ConfigurationTarget.Global);
    await config.update('defaultLanguage', 'en', vscode.ConfigurationTarget.Global);
    overrideWindow('showInformationMessage', () => Promise.resolve(undefined));
  });

  teardown(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const config = vscode.workspace.getConfiguration('translocoHelper');
    await config.update('assetPath', previousAssetPath, vscode.ConfigurationTarget.Global);
    await config.update('defaultLanguage', previousDefaultLanguage, vscode.ConfigurationTarget.Global);
    for (const [name, descriptor] of windowOverrides) {
      Object.defineProperty(vscode.window, name, descriptor);
    }
    windowOverrides.clear();
    fs.rmSync(fixtureDir, { recursive: true, force: true });
  });

  test('previews and navigates template and TypeScript usages', async () => {
    const translationFile = writeLanguage('en', { greeting: { hello: 'Hello' } });
    const template = await showFile(writeFile('component.html', "{{ 'greeting.hello' | translate }}"));
    const typescript = await showFile(writeFile('component.ts', "translate('greeting.hello');"));

    for (const document of [template, typescript]) {
      const preview = (await lenses(document)).find((lens) =>
        lens.command?.command === 'translocoHelper.openLanguageMenu');
      assert.strictEqual(preview?.command?.title, '→  Hello');
      const position = document.positionAt(document.getText().indexOf('greeting.hello'));
      const definitions = await vscode.commands.executeCommand<vscode.Location[]>(
        'vscode.executeDefinitionProvider', document.uri, position,
      );
      const definition = definitions?.find((location) => location.uri.fsPath === translationFile);
      assert.ok(definition, 'Expected a definition in the default language file');
      const target = await vscode.workspace.openTextDocument(definition.uri);
      assert.strictEqual(target.lineAt(definition.range.start.line).text.trim(), '"hello": "Hello"');
    }
  });

  test('language picker opens an existing entry or creates a missing entry', async () => {
    writeLanguage('en', { greeting: { hello: 'Hello' } });
    const germanFile = writeLanguage('de', { greeting: { hello: 'Hallo' } });
    const frenchFile = writeLanguage('fr', {});
    const sourceFile = writeFile('component.html', "{{ 'greeting.hello' | translate }}");

    for (const [language, expectedDescription, targetFile] of [
      ['de', '', germanFile],
      ['fr', 'missing entry', frenchFile],
    ]) {
      const source = await showFile(sourceFile);
      const preview = (await lenses(source)).find((lens) =>
        lens.command?.command === 'translocoHelper.openLanguageMenu');
      assert.ok(preview?.command);
      overrideWindow('showQuickPick', async (items: Array<{ label: string; description: string }>) => {
        const selected = items.find((item) => item.label === language);
        assert.ok(selected);
        assert.strictEqual(selected.description, expectedDescription);
        return selected;
      });
      await vscode.commands.executeCommand(preview.command.command, ...preview.command.arguments ?? []);
      assert.strictEqual(vscode.window.activeTextEditor?.document.uri.fsPath, targetFile);
      assert.strictEqual(
        vscode.window.activeTextEditor?.document.lineAt(vscode.window.activeTextEditor.selection.active.line).text.trim(),
        language === 'de' ? '"hello": "Hallo"' : '"hello": "Hello"',
      );
    }
    assert.deepStrictEqual(readLanguage('fr'), { greeting: { hello: 'Hello' } });
  });

  test('creates a new default-language entry from a missing-key lens', async () => {
    writeLanguage('en', { existing: 'Preserved' });
    const source = await showFile(writeFile('component.html', "{{ 'new.key' | translate }}"));
    const create = (await lenses(source)).find((lens) =>
      lens.command?.command === 'translocoHelper.createEntry');
    assert.strictEqual(create?.command?.title, '+ Create "new.key" in en.json');
    overrideWindow('showInputBox', async () => 'New translation');
    assert.ok(create?.command);
    await vscode.commands.executeCommand(create.command.command, ...create.command.arguments ?? []);
    assert.deepStrictEqual(readLanguage('en'), { existing: 'Preserved', new: { key: 'New translation' } });
    assert.strictEqual(vscode.window.activeTextEditor?.document.uri.fsPath, path.join(assetDir, 'en.json'));
  });

  test('creates missing entries from the language-file code lens', async () => {
    writeLanguage('en', { greeting: 'Hello', nested: { count: 2, message: 'Welcome' } });
    const germanFile = writeLanguage('de', { greeting: 'Hallo' });
    const document = await showFile(germanFile);
    const create = (await lenses(document)).find((lens) =>
      lens.command?.command === 'translocoHelper.createMissingEntries');
    assert.strictEqual(create?.command?.title, '+ Create 2 missing entries from en.json');
    assert.ok(create?.command);
    await vscode.commands.executeCommand(create.command.command);
    assert.deepStrictEqual(readLanguage('de'), {
      greeting: 'Hallo', nested: { count: 2, message: 'Welcome' },
    });
    assert.ok(!(await lenses(document)).some((lens) =>
      lens.command?.command === 'translocoHelper.createMissingEntries'));
  });

  test('removes unused default entries and obsolete translations after confirmation', async () => {
    writeLanguage('en', { used: 'Used', unused: 'Unused' });
    writeLanguage('de', { used: 'Benutzt', obsolete: 'Obsolete' });
    await showFile(writeFile('component.html', "{{ 'used' | translate }}"));
    let confirmed = false;
    overrideWindow('showWarningMessage', async (message: string, options: { modal: boolean }, action: string) => {
      assert.strictEqual(message, 'Remove 2 unused entries from 2 files?');
      assert.strictEqual(options.modal, true);
      assert.strictEqual(action, 'Remove');
      confirmed = true;
      return action;
    });
    await vscode.commands.executeCommand('translocoHelper.removeUnusedEntries');
    assert.ok(confirmed);
    assert.deepStrictEqual(readLanguage('en'), { used: 'Used' });
    assert.deepStrictEqual(readLanguage('de'), { used: 'Benutzt' });
  });

  test('cmd+click on a translation key shows usages in the workspace', async () => {
    const translationFile = writeLanguage('en', { greeting: { hello: 'Hello', bye: 'Bye' } });
    const templateFile = writeFile('component.html', "{{ 'greeting.hello' | translate }}");
    const serviceFile = writeFile('component.ts', "translate('greeting.bye');");

    const document = await showFile(translationFile);
    const text = document.getText();
    const keyOffset = text.indexOf('"hello"');
    const position = document.positionAt(keyOffset + 1); // inside the key string

    const definitions = await vscode.commands.executeCommand<vscode.DefinitionLink[]>(
      'vscode.executeDefinitionProvider', document.uri, position,
    );
    assert.ok(definitions && definitions.length > 0, 'Expected usages for the key');
    const files = definitions.map((d) => d.targetUri.fsPath);
    assert.ok(files.includes(templateFile), 'Expected the template usage');
    assert.ok(!files.includes(serviceFile), 'Should not include unrelated usages');
  });

  test('cmd+click on a parent key shows usages of its subtree', async () => {
    const translationFile = writeLanguage('en', { greeting: { hello: 'Hello', bye: 'Bye' } });
    const templateFile = writeFile('component.html', "{{ 'greeting.hello' | translate }}");

    const document = await showFile(translationFile);
    const text = document.getText();
    const keyOffset = text.indexOf('"greeting"');
    const position = document.positionAt(keyOffset + 1);

    const definitions = await vscode.commands.executeCommand<vscode.DefinitionLink[]>(
      'vscode.executeDefinitionProvider', document.uri, position,
    );
    assert.ok(definitions && definitions.length > 0, 'Expected usages for the parent key');
    const files = definitions.map((d) => d.targetUri.fsPath);
    assert.ok(files.includes(templateFile), 'Expected the nested usage');
  });

  test('completions inside a plain directive usage suggest file keys', async () => {
    writeLanguage('en', { greeting: { hello: 'Hello' }, other: 'Other' });
    const source = await showFile(writeFile('component.html',
      `<ng-container *transloco="let t">{{ t('greeting.hello') }}</ng-container>`));
    const text = source.getText();
    const position = source.positionAt(text.indexOf('greeting') + 2);
    const list = await vscode.commands.executeCommand<vscode.CompletionList>(
      'vscode.executeCompletionItemProvider', source.uri, position,
    );
    const labels = (list?.items ?? []).map((item) => item.label);
    assert.ok(labels.includes('greeting.hello'), `Expected greeting.hello in ${labels}`);
    assert.ok(labels.includes('other'), `Expected other in ${labels}`);
    const item = (list?.items ?? []).find((i) => i.label === 'greeting.hello');
    assert.strictEqual(item?.insertText, 'greeting.hello');
  });

  test('completions inside a prefixed directive show full keys and insert relative keys', async () => {
    writeLanguage('en', {
      'b2b-account': { some: { key: 'Value' }, other: { key: 'Other' } },
      unrelated: 'Unrelated',
    });
    const source = await showFile(writeFile('component.html',
      `<ng-container *transloco="let t; prefix: 'b2b-account'">{{ t('some.key') }}</ng-container>`));
    const text = source.getText();
    const position = source.positionAt(text.indexOf('some.key') + 2);
    const list = await vscode.commands.executeCommand<vscode.CompletionList>(
      'vscode.executeCompletionItemProvider', source.uri, position,
    );
    const labels = (list?.items ?? []).map((item) => item.label);
    assert.ok(labels.includes('b2b-account.some.key'), `Expected b2b-account.some.key in ${labels}`);
    assert.ok(labels.includes('b2b-account.other.key'), `Expected b2b-account.other.key in ${labels}`);
    assert.ok(!labels.includes('unrelated'), 'Should not suggest keys outside the directive prefix');
    const item = (list?.items ?? []).find((i) => i.label === 'b2b-account.some.key');
    assert.strictEqual(item?.insertText, 'some.key', 'Inserted text must not include the directive prefix');
  });

  test('completions inside a dynamic prefixed directive filter to the dynamic prefix', async () => {
    writeLanguage('en', {
      'b2b-account': {
        messages: { loading: 'Loading', error: 'Error' },
        other: 'Other',
      },
    });
    const source = await showFile(writeFile('component.html',
      `<ng-container *transloco="let t; prefix: 'b2b-account'">{{ t('messages.' + variable) }}</ng-container>`));
    const text = source.getText();
    const position = source.positionAt(text.indexOf('messages') + 2);
    const list = await vscode.commands.executeCommand<vscode.CompletionList>(
      'vscode.executeCompletionItemProvider', source.uri, position,
    );
    const labels = (list?.items ?? []).map((item) => item.label);
    assert.ok(labels.includes('b2b-account.messages.loading'), `Expected b2b-account.messages.loading in ${labels}`);
    assert.ok(labels.includes('b2b-account.messages.error'), `Expected b2b-account.messages.error in ${labels}`);
    assert.ok(!labels.includes('b2b-account.other'), 'Should not suggest keys outside the dynamic prefix');
    const item = (list?.items ?? []).find((i) => i.label === 'b2b-account.messages.loading');
    assert.strictEqual(item?.insertText, 'messages.loading', 'Inserted text must not include the directive prefix');
  });

  test('completions inside an unclosed literal in a prefixed directive', async () => {
    writeLanguage('en', {
      'b2b-account': { some: { key: 'Value' } },
      unrelated: 'Unrelated',
    });
    const source = await showFile(writeFile('component.html',
      `<ng-container *transloco="let t; prefix: 'b2b-account'">{{ t('`));
    const position = source.positionAt(source.getText().length);
    const list = await vscode.commands.executeCommand<vscode.CompletionList>(
      'vscode.executeCompletionItemProvider', source.uri, position,
    );
    const labels = (list?.items ?? []).map((item) => item.label);
    assert.ok(labels.includes('b2b-account.some.key'), `Expected b2b-account.some.key in ${labels}`);
    assert.ok(!labels.includes('unrelated'), 'Should not suggest keys outside the directive prefix');
    const item = (list?.items ?? []).find((i) => i.label === 'b2b-account.some.key');
    assert.strictEqual(item?.insertText, 'some.key', 'Inserted text must not include the directive prefix');
  });

  test('cmd+hover on a key with no usages still returns a self-link', async () => {
    const translationFile = writeLanguage('en', { unused: 'Unused' });
    const document = await showFile(translationFile);
    const text = document.getText();
    const keyOffset = text.indexOf('"unused"');
    const position = document.positionAt(keyOffset + 1);

    const definitions = await vscode.commands.executeCommand<vscode.DefinitionLink[]>(
      'vscode.executeDefinitionProvider', document.uri, position,
    );
    assert.ok(definitions && definitions.length > 0, 'Expected a self-link so the key highlights on cmd+hover');
    assert.strictEqual(definitions[0].targetUri.fsPath, translationFile);
    assert.ok(definitions[0].originSelectionRange, 'Expected an origin selection range for the highlight');
  });
});
