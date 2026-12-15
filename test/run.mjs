// Tests the ExS TextMate grammar with the same engine VS Code / code-server use
// (vscode-textmate + vscode-oniguruma).
//
//   node test/run.mjs                    sample expectations (test/sample.json)
//   node test/run.mjs path/to/*.exs      … plus a byte-wise comparison with the
//                                         ExS compiler's highlighter (needs
//                                         tools/reference built, see README)

import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const vsctm = require('vscode-textmate');
const oniguruma = require('vscode-oniguruma');

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

await oniguruma.loadWASM(readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')).buffer);
const registry = new vsctm.Registry({
  onigLib: Promise.resolve({
    createOnigScanner: (patterns) => new oniguruma.OnigScanner(patterns),
    createOnigString: (s) => new oniguruma.OnigString(s),
  }),
  loadGrammar: async (scopeName) => {
    if (scopeName !== 'source.exs') return null;
    const file = path.join(root, 'syntaxes/exs.tmLanguage.json');
    return vsctm.parseRawGrammar(readFileSync(file, 'utf8'), file);
  },
});
const grammar = await registry.loadGrammar('source.exs');

/** Maps the innermost meaningful TextMate scope onto the ExS compiler's categories. */
function category(scopes) {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const s = scopes[i];
    if (s.startsWith('meta.') || s === 'source.exs') continue;
    if (s.startsWith('comment') || s.startsWith('punctuation.definition.comment')) return 'Comment';
    if (s.startsWith('punctuation.definition.string')) return 'String';
    if (s.startsWith('string') || s.startsWith('constant.character.escape')) return 'String';
    if (s.startsWith('punctuation.section.embedded')) return 'String';
    if (s.startsWith('constant.numeric')) return 'Number';
    if (s.startsWith('keyword.operator.expression')) return 'Keyword';
    if (s.startsWith('keyword.operator')) return 'Operator';
    if (s.startsWith('keyword') || s.startsWith('storage') || s.startsWith('constant.language')) return 'Keyword';
    if (s.startsWith('support.type.builtin')) return 'Keyword';
    if (s.startsWith('punctuation')) return 'Punctuation';
    if (s.startsWith('entity.name.function')) return 'Function';
    if (s.startsWith('entity.name.type')) return 'Type';
    if (s.startsWith('variable.other.enummember')) return 'Variant';
    if (s.startsWith('variable.other.property') || s.startsWith('support.type.property-name')) return 'Field';
    if (s.startsWith('variable')) return 'Variable';
    return `?${s}`;
  }
  return null;
}

/** Category of every byte of `text`, as the grammar paints it. */
function paint(text) {
  const bytes = Buffer.from(text, 'utf8');
  const out = new Array(bytes.length).fill(null);
  let state = vsctm.INITIAL;
  let byteOffset = 0;
  for (const line of text.split('\n')) {
    const result = grammar.tokenizeLine(line, state);
    for (const token of result.tokens) {
      const cat = category(token.scopes);
      const from = byteOffset + Buffer.byteLength(line.slice(0, token.startIndex));
      const to = byteOffset + Buffer.byteLength(line.slice(0, Math.min(token.endIndex, line.length)));
      for (let b = from; b < to; b++) out[b] = cat;
    }
    state = result.ruleStack;
    byteOffset += Buffer.byteLength(line) + 1;
  }
  return { bytes, out };
}

// ---- sample expectations ---------------------------------------------------

const sample = JSON.parse(readFileSync(path.join(root, 'test/sample.json'), 'utf8'));
let failed = 0;
{
  const { bytes, out } = paint(sample.source);
  const text = bytes.toString('latin1');
  for (const { text: needle, category: expected, occurrence = 1 } of sample.expect) {
    let at = -1;
    for (let n = 0; n < occurrence; n++) at = text.indexOf(needle, at + 1);
    const got = at < 0 ? ['missing'] : [...new Set(out.slice(at, at + needle.length))];
    if (got.length !== 1 || got[0] !== expected) {
      failed++;
      console.log(`  FAIL ${JSON.stringify(needle)} (#${occurrence}): expected ${expected}, got ${got.join(', ')}`);
    }
  }
  console.log(`Sample: ${sample.expect.length - failed}/${sample.expect.length} expectations met`);
}

// ---- comparison with the ExS compiler ----------------------------------------

const files = process.argv.slice(2);
if (files.length > 0) {
  const tool = path.join(root, 'tools/reference/target/release/exs-highlight-reference');
  if (!existsSync(tool)) {
    console.error(`missing ${tool}; build it with: cargo build --release --manifest-path tools/reference/Cargo.toml`);
    process.exit(2);
  }
  const reference = JSON.parse(execFileSync(tool, files, { maxBuffer: 1 << 28 }).toString());
  const kindToCategory = { Method: 'Function', Binding: 'Variable', Variant: 'Variant' };
  const confusion = new Map();
  let total = 0;
  let agree = 0;
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    const { bytes, out } = paint(text);
    const expectedAt = new Array(bytes.length).fill(null);
    // ExS spans nest (a whole path, then its `::`); the innermost one is visible.
    const spans = [...reference[file]].sort((a, b) => b[1] - b[0] - (a[1] - a[0]));
    for (const [start, end, kind] of spans) {
      for (let b = start; b < Math.min(end, bytes.length); b++) expectedAt[b] = kindToCategory[kind] ?? kind;
    }
    let i = 0;
    while (i < bytes.length) {
      const expected = expectedAt[i];
      if (expected === null) { i++; continue; }
      const start = i;
      while (i < bytes.length && expectedAt[i] === expected && out[i] === out[start]) i++;
      const slice = bytes.subarray(start, i);
      const count = slice.filter((b) => b > 0x20).length;
      total += count;
      if (out[start] === expected) { agree += count; continue; }
      const key = `${expected} -> ${out[start]}`;
      const entry = confusion.get(key) ?? { bytes: 0, examples: [] };
      entry.bytes += count;
      if (entry.examples.length < 3 && count > 0) {
        const lineStart = bytes.lastIndexOf(0x0a, start) + 1;
        let lineEnd = bytes.indexOf(0x0a, i);
        if (lineEnd < 0) lineEnd = bytes.length;
        const line = bytes.subarray(lineStart, lineEnd).toString().trim().slice(0, 70);
        entry.examples.push(`${JSON.stringify(slice.toString())} in ${JSON.stringify(line)}`);
      }
      confusion.set(key, entry);
    }
  }
  console.log(
    `Corpus: ${files.length} files, ${((100 * agree) / Math.max(total, 1)).toFixed(2)}% of ${total} highlighted bytes agree with the ExS compiler`,
  );
  for (const [key, { bytes, examples }] of [...confusion].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 25)) {
    console.log(`  ${String(bytes).padStart(8)} bytes  ExS ${key}\n             e.g. ${examples.join('\n                  ')}`);
  }
}

process.exit(failed === 0 ? 0 : 1);
