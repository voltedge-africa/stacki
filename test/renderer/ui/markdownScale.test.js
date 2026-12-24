// Goal: the Markdown editor reads a body of any length block by block. It used to
// keep a body past a million characters or fifty thousand lines as one opaque
// block; now every block of a long document is a block of its own and the document
// prints back byte for byte.
// Method: bodies are generated in memory at sizes a fixed cap would have refused
// (past 50,000 lines and 1,000,000 characters) and read with parseMarkdown. The
// block count and the byte-for-byte print are asserted. The time is printed through
// measureOperation and never asserted: it depends on the machine.

import { test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const loadRenderer = require('../../helpers/rendererModule.js');
const { measureOperation, scaleMegabytes } = loadRenderer('test/helpers/scaleFixtures.ts');
const markdown = loadRenderer('src/ui/markdownBlocks.ts');

function body(blockCount) {
  const parts = [];
  for (let index = 0; index < blockCount; index++) {
    parts.push(
      index % 50 === 0
        ? `# Heading ${index}\n`
        : index % 7 === 0
          ? `- item *${index}*\n- second [link](https://example.com/${index})\n`
          : `Paragraph ${index} with **bold** text and \`code\`.\n`,
    );
  }
  return parts.join('\n');
}

test('a body past the old caps is read into one block per paragraph, list and heading', async () => {
  const blockCount = Math.floor(scaleMegabytes() * 8_000);
  const text = body(blockCount);
  assert.ok(text.length > 1_000_000, 'the body is past the old character cap');
  assert.ok(text.split('\n').length > 50_000, 'the body is past the old line cap');
  const read = await measureOperation('markdown-parse', `${text.length} chars, ${blockCount} blocks`, async () => markdown.parseMarkdown(text));
  assert.equal(read.value.blocks.length, blockCount);
  assert.equal(markdown.printDocument(read.value), text, 'the document prints back byte for byte');
});
