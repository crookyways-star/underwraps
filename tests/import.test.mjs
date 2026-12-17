import test from 'node:test';
import assert from 'node:assert/strict';
import { parseList } from '../public/read-list.js';

test('gifts with links, labeled notes, plain items and markdown links', () => {
  assert.deepEqual(
    parseList(
      'Christmas wishlist\n1. Boots – black\nhttps://example.com/boots\nSize: 9\n2. Cookbook\n3. [Scarf](https://example.com/scarf)\nNotes: Wool',
    ),
    [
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
