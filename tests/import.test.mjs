import test from 'node:test';
import assert from 'node:assert/strict';
import { parseList, pdfLines } from '../public/read-list.js';

test('gifts with links, labeled notes, plain items and markdown links', () => {
  assert.deepEqual(
    parseList(
      'Christmas wishlist\n1. Boots – black\nhttps://example.com/boots\nSize: 9\n2. Cookbook\n3. [Scarf](https://example.com/scarf)\nNotes: Wool',
    ),
    [
      {
        item_name: 'Christmas wishlist',
        product_url: '',
        notes: '',
        possibleHeading: true,
      },
      {
        item_name: 'Boots',
        product_url: 'https://example.com/boots',
        notes: 'black\nSize: 9',
      },
      { item_name: 'Cookbook', product_url: '', notes: '' },
      {
        item_name: 'Scarf',
        product_url: 'https://example.com/scarf',
        notes: 'Wool',
      },
    ],
  );
});
test('plain lists keep separate items and preserve additional links', () => {
  assert.equal(parseList('Puzzle\nWallet\nNotebook').length, 3);
  assert.equal(
    parseList('Wallet https://example.com/1 https://example.com/2')[0].notes,
    'https://example.com/2',
  );
});

const token = (str, x, y, width = 90) => ({
  str,
  transform: [12, 0, 0, 12, x, y],
  height: 12,
  width,
});
const annotation = (id, x, y, width = 90, height = 16) => ({
  url: 'https://example.com/' + id,
  rect: [x, y - 4, x + width, y - 4 + height],
});
test('PDF groups wrapped titles, ignores empty linked space and keeps size notes', () => {
  const lines = pdfLines(
    [
      token('Draft', 10, 200),
      token('Soft Bamboo', 10, 170),
      token('Toothbrush', 10, 153),
      token('Tea', 10, 120, 24),
      token('Any clothes', 10, 90),
      token('Size: L', 10, 70),
      token('Shoe size: 13', 10, 54),
    ],
    [
      annotation('brush', 10, 170),
      annotation('brush', 10, 153),
      annotation('tea', 10, 120, 24),
      annotation('brush', 34, 120),
    ],
  );
  assert.deepEqual(parseList(lines.join('\n')), [
    { item_name: 'Draft', product_url: '', notes: '', possibleHeading: true },
    {
      item_name: 'Soft Bamboo Toothbrush',
      product_url: 'https://example.com/brush',
      notes: '',
    },
    { item_name: 'Tea', product_url: 'https://example.com/tea', notes: '' },
    {
      item_name: 'Any clothes',
      product_url: '',
      notes: 'Size: L\nShoe size: 13',
    },
  ]);
});
test('PDF aligns detached bullets, ignores image links and keeps distinct variants', () => {
  const lines = pdfLines(
    [
      token('–', 5, 200, 5),
      token('–', 5, 140, 5),
      token('–', 5, 124, 5),
      token('–', 5, 108, 5),
      token('Travel', 20, 200),
      token('music stand |', 20, 184),
      token('black', 20, 168),
      token('Blue shirt', 20, 140),
      token('Red shirt', 20, 124),
      token('Socks', 20, 108),
    ],
    [
      annotation('stand', 20, 200),
      annotation('stand', 20, 184),
      annotation('stand', 20, 168),
      annotation('stand', 20, 90, 100, 70),
      annotation('shirt', 20, 140),
      annotation('shirt', 20, 124),
    ],
  );
  const gifts = parseList(lines.join('\n'));
  assert.deepEqual(
    gifts.map((g) => g.item_name),
    ['Travel music stand', 'Blue shirt', 'Red shirt', 'Socks'],
  );
  assert.equal(gifts[0].notes, 'black');
  assert.equal(gifts.at(-1).product_url, '');
});
test('link-only first row and long names remain editable', () => {
  const gifts = parseList('https://example.com/a\n' + 'Long title '.repeat(14));
  assert.equal(gifts[0].product_url, 'https://example.com/a');
  assert.ok(gifts[1].item_name.length <= 120);
  assert.equal(
    gifts[1].item_name + ' ' + gifts[1].notes,
    'Long title '.repeat(14).trim(),
  );
});
test('first gifts survive all-linked, all-plain and mixed lists', () => {
  for (const list of [
    'Book\nScarf',
    'Book https://example.com/book\nScarf https://example.com/scarf',
    'Book\nScarf https://example.com/scarf',
    'Draft\nhttps://example.com/book\nScarf',
    '1. Draft\n2. Socks',
    'Draft',
  ]) {
    const first = parseList(list)[0];
    assert.match(first.item_name, /^(Book|Draft)$/);
    assert.equal(first.possibleHeading, undefined);
  }
  assert.deepEqual(
    parseList('Scarf\nGifts').map((item) => item.item_name),
    ['Scarf', 'Gifts'],
  );
});
