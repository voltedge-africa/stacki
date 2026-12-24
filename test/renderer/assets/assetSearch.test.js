// Goal: the Assets panel's search finds exactly the files a person means, across the whole project,
// by name and by path, ignoring case and accents, however many
// files there are.
// Methodology: run the real module (src/features/assets/assetSearch.ts) through the app's bundler on
// hand-made listings: names, folders, several words, accents in the file and in the query, an empty
// query and a query of spaces, folders left out, the pick filter, and a listing of 5,000 files. Nothing is timed:
// a speed verdict would depend on the machine.
import { test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const search = require('../../helpers/rendererModule')('src/features/assets/assetSearch.ts');

const folder = (rel) => ({ rel, name: rel.split('/').at(-1), parent: rel.split('/').slice(0, -1).join('/'), root: rel.split('/')[0], isDir: true });
const file = (rel, extra = {}) => ({
  rel,
  name: rel.split('/').at(-1),
  parent: rel.split('/').slice(0, -1).join('/'),
  root: rel.split('/')[0],
  isDir: false,
  size: 10,
  ...extra,
});
const accept = () => true;
const rels = (files) => files.map((entry) => entry.rel);
const find = (entries, query) => rels(search.searchAssets(search.buildAssetIndex(entries, accept), query));

const PROJECT = [
  folder('public'),
  folder('src'),
  folder('src/assets/images'),
  file('public/logo.svg'),
  file('src/assets/images/Hero.PNG'),
  file('src/assets/images/hero-small.webp'),
  file('src/assets/logo.svg'),
  file('src/assets/images/Éclair.jpg'),
  file('src/assets/fonts/inter.woff2'),
];

test('a name is found anywhere in it, whatever the case', () => {
  assert.deepEqual(find(PROJECT, 'hero'), ['src/assets/images/Hero.PNG', 'src/assets/images/hero-small.webp']);
  assert.deepEqual(find(PROJECT, 'HERO.png'), ['src/assets/images/Hero.PNG']);
  assert.deepEqual(find(PROJECT, 'small'), ['src/assets/images/hero-small.webp']);
});

test('the whole project is searched, and equal names in different folders are all found', () => {
  assert.deepEqual(find(PROJECT, 'logo'), ['public/logo.svg', 'src/assets/logo.svg']);
});

test('a path is searched too, and several words must all be there', () => {
  assert.deepEqual(find(PROJECT, 'fonts'), ['src/assets/fonts/inter.woff2']);
  assert.deepEqual(find(PROJECT, 'images hero'), ['src/assets/images/Hero.PNG', 'src/assets/images/hero-small.webp']);
  assert.deepEqual(find(PROJECT, 'images logo'), []);
  assert.deepEqual(find(PROJECT, 'public/logo'), ['public/logo.svg']);
});

test('accents do not matter in the file or in the query', () => {
  assert.deepEqual(find(PROJECT, 'eclair'), ['src/assets/images/Éclair.jpg']);
  assert.deepEqual(find(PROJECT, 'ÉCLAIR'), ['src/assets/images/Éclair.jpg']);
  assert.deepEqual(find([file('public/café.png')], 'café'), ['public/café.png']);
  assert.equal(search.foldSearchText('Éclair'), 'eclair');
});

test('an empty query, or one of spaces, finds nothing and is not a search', () => {
  assert.deepEqual(find(PROJECT, ''), []);
  assert.deepEqual(find(PROJECT, '   '), []);
  assert.equal(search.isSearching(''), false);
  assert.equal(search.isSearching(' \t '), false);
  assert.equal(search.isSearching(' a '), true);
});

test('a query with no match finds nothing, and a match is never a folder', () => {
  assert.deepEqual(find(PROJECT, 'zzz'), []);
  assert.deepEqual(find(PROJECT, 'images'), rels(PROJECT.filter((entry) => !entry.isDir && entry.rel.includes('images'))));
  assert.equal(search.buildAssetIndex(PROJECT, accept).files.length, 6);
});

test('the pick filter keeps other kinds out of the index', () => {
  const images = search.buildAssetIndex(PROJECT, (entry) => /\.(png|jpg|svg)$/i.test(entry.name));
  assert.deepEqual(rels(search.searchAssets(images, 'logo')), ['public/logo.svg', 'src/assets/logo.svg']);
  assert.deepEqual(rels(search.searchAssets(images, 'inter')), []);
});

test('an empty listing and the empty index are safe', () => {
  assert.deepEqual(find([], 'a'), []);
  assert.deepEqual(rels(search.searchAssets(search.EMPTY_ASSET_INDEX, 'a')), []);
});

test('results keep the listing order and the input is not changed', () => {
  const entries = [file('public/b-logo.svg'), file('public/a-logo.svg')];
  const copy = [...entries];
  assert.deepEqual(find(entries, 'logo'), ['public/b-logo.svg', 'public/a-logo.svg']);
  assert.deepEqual(entries, copy);
});

function listing(count) {
  const entries = [];
  for (let index = 0; index < count; index += 1) {
    entries.push(file(`src/assets/images/group-${index % 50}/asset-${String(index).padStart(4, '0')}.${index % 2 === 0 ? 'png' : 'svg'}`));
  }
  return entries;
}

test('every one of 5,000 files is searchable, the last included', () => {
  const big = listing(5000);
  const bigIndex = search.buildAssetIndex(big, accept);
  assert.equal(search.searchAssets(bigIndex, 'asset').length, 5000);
  assert.deepEqual(rels(search.searchAssets(bigIndex, 'asset-4999')), [big[4999].rel]);
});

test('building the index folds every path once and keeps one text per file', () => {
  const index = search.buildAssetIndex(listing(5000), accept);
  assert.equal(index.files.length, 5000);
  assert.equal(index.haystacks.length, 5000);
  assert.equal(index.haystacks[0], 'src/assets/images/group-0/asset-0000.png');
});
