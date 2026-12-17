// 「訳だけで練習」の採点：同じ音の単語・語尾のちがい・短い単語はやさしく数える
const test = require('node:test');
const assert = require('node:assert');
global.window = {}; global.document = { querySelector: () => null };
require('../public/js/reading.js');
const { grade } = window.Reading;
const ws = (t) => t.split(/\s+/);
const miss = (T, h) => { const g = grade(ws(T), h); return ws(T).filter((w, i) => !g.ok[i]); };

test('同じ音の単語は同じあつかい（too / two・there / their）', () => {
  assert.deepEqual(miss('I want to go there too.', 'i want two go their two'), []);
});
test('語尾のちがい・1文字ちがいの長い単語はOK', () => {
  assert.deepEqual(miss('She played with her dogs yesterday.', 'she play with her dog yesterdays'), []);
  assert.deepEqual(miss('We visited the museum.', 'we visited the musium'), []);
});
test('短い単語（a / an / the / to / of）は聞き取れなくても数えない', () => {
  assert.deepEqual(miss('I ate an apple at the park.', 'i ate apple at park'), []);
});
test('ちがう単語は今までどおり「言えていない」', () => {
  assert.deepEqual(miss('I like cats.', 'i like dogs'), ['cats.']);
  assert.deepEqual(miss('He is tall.', 'he is'), ['tall.']);
});
