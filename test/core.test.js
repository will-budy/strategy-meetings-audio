import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transcriptNames, transcript, prepare, chunks, quote } from '../src/core.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'transcripts');
test('indexes and prepares all seven dated transcripts', () => {
  const names = transcriptNames(root);
  assert.deepEqual(names, ['9.17.md','9.24.md','10.13.md','10.15.md','10.28.md','11.5.md','11.30.md']);
  for (const name of names) {
    const source = transcript(root, name);
    const spoken = prepare(source);
    assert.ok(spoken.length > 1000);
    assert.ok(chunks(spoken).every(x => x.length <= 1800));
  }
  assert.throws(() => transcript(root, '../.env'));
});
test('light cleanup and pronunciation are explicit', () => {
  const source = '# Heading\n[12:34] Um, Budy is here.\n';
  assert.match(prepare(source), /Um, Budy/);
  assert.match(prepare(source, 'light', 'Budy => buddy'), /buddy is here/);
  assert.doesNotMatch(prepare(source, 'light'), /12:34|Um,/);
});
test('quotes include rate and retry allowance', () => {
  const result = quote('A short sentence.', { usdPerMillionChars: 10, source: 'https://example.com', checkedAt: '2026-12-15' });
  assert.equal(result.price.usd, .0002);
  assert.equal(quote('Hello', null).price, null);
});
