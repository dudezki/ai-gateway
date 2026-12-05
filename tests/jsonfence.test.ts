import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FenceStripper, stripJsonFence, wantsJson } from '../server/jsonfence.ts';

test('wantsJson', () => {
  assert.equal(wantsJson({ response_format: { type: 'json_object' } }), true);
  assert.equal(wantsJson({ response_format: { type: 'json_schema' } }), true);
  assert.equal(wantsJson({ response_format: { type: 'text' } }), false);
  assert.equal(wantsJson({}), false);
});

test('stripJsonFence unwraps fenced JSON only', () => {
  assert.equal(stripJsonFence('```json\n{"a": 1}\n```'), '{"a": 1}');
  assert.equal(stripJsonFence('  ```\n[1, 2]\n```\n'), '[1, 2]');
  assert.equal(stripJsonFence('{"a": 1}'), '{"a": 1}');
  assert.equal(stripJsonFence('```json\nnot json\n```'), '```json\nnot json\n```', 'invalid JSON inside is left alone');
  assert.equal(stripJsonFence('Here:\n```json\n{"a":1}\n```'), 'Here:\n```json\n{"a":1}\n```', 'text before the fence is left alone');
});

// Feeds text to the stripper in pieces of every size from 1 to 7 and returns what comes out.
function streamed(text: string) {
  const outputs = new Set<string>();
  for (let size = 1; size <= 7; size++) {
    const stripper = new FenceStripper();
    let out = '';
    for (let i = 0; i < text.length; i += size) out += stripper.push(text.slice(i, i + size));
    outputs.add(out + stripper.end());
  }
  assert.equal(outputs.size, 1, 'same result whatever the piece size');
  return [...outputs][0];
}

test('FenceStripper removes a fence split across pieces', () => {
  assert.equal(streamed('```json\n{\n  "sentiment": "negative"\n}\n```'), '{\n  "sentiment": "negative"\n}');
  assert.equal(streamed('```\n{"a":"`x`"}\n```\n'), '{"a":"`x`"}');
});

test('FenceStripper passes unfenced text through unchanged', () => {
  assert.equal(streamed('{"a": 1}'), '{"a": 1}');
  assert.equal(streamed('  {"a": 1}  '), '  {"a": 1}  ');
  assert.equal(streamed('`code` is not a fence'), '`code` is not a fence');
});
