/**
 * Minimal stub of the 'vscode' module for headless unit tests.
 * Loaded via mocha --require. Only implements what detector.ts uses:
 * Range (with start/end and contains) and Position-like plain objects.
 */
const Module = require('module');

class Range {
  constructor(a, b, c, d) {
    if (a && typeof a === 'object' && 'line' in a) {
      this.start = a;
      this.end = b;
    } else {
      this.start = { line: a, character: b };
      this.end = { line: c, character: d };
    }
  }
  contains(position) {
    const { start, end } = this;
    if (position.line < start.line || position.line > end.line) return false;
    if (position.line === start.line && position.character < start.character) return false;
    if (position.line === end.line && position.character > end.character) return false;
    return true;
  }
}

const vscodeStub = { Range };

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return vscodeStub;
  return originalLoad.apply(this, arguments);
};
