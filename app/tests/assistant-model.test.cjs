// The offline intent model and the decisions built on it: answer, clarify, chat, refuse, Arabic replies, fallback.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAssistantClient, decide, language } = require('../assistant-service.cjs');
const guides = require('../assistant-guidebook.json');
const conversation = require('../assistant-conversation.json');
const guide = id => guides.find(g => g.id === id);
const top = (...pairs) => pairs.map(([label, p]) => ({ label, p }));

test('reply language follows the question: Arabic script and Arabizi get Arabic', () => {
  for (const text of ['كيف أشفر ملف', 'kef aftah el 5azna', 'ezay afok tashfeer', 'shlonak', 'abi ashaffer malafati']) assert.equal(language(text), 'ar', text);
  for (const text of ['how do I encrypt an mp3', 'aes256 encryption', 'hi', 'open vault 2', 'win7 support', 'el capitan mac',
    'open vault2', 'decrypt file2', 'usb3 support', 'is sha2 used', 'encrypt photo3']) assert.equal(language(text), 'en', text);
  assert.equal(language('5azna'), 'ar');
});

test('a confident guide answer carries the guide text and an action that opens the tool', () => {
  const reply = decide('x', [], top(['encrypt_files', 0.9], ['decrypt_files', 0.05]), 'en');
  assert.equal(reply.kind, 'answer');
  assert.deepEqual(reply.guideIds, ['encrypt_files']);
  assert.equal(reply.answer, guide('encrypt_files').text);
  assert.deepEqual(reply.action, { page: 'encrypt', section: null, label: 'Open Encrypt' });
  const arabic = decide('x', [], top(['backup_file_key', 0.9], ['restore_file_key', 0.05]), 'ar');
  assert.equal(arabic.answer, guide('backup_file_key').text_ar);
  assert.deepEqual(arabic.action, { page: 'settings', section: 'security', label: guide('backup_file_key').action.label_ar });
  assert.equal(decide('x', [], top(['privacy', 0.9], ['no_code', 0.05]), 'en').action, null);
});

test('close calls ask for clarification, unless exact words or the previous topic settle them', () => {
  const close = top(['backup_file_key', 0.42], ['restore_file_key', 0.38], ['backups', 0.1], ['greeting', 0.02]);
  const clarify = decide('qqq', [], close, 'en');
  assert.equal(clarify.kind, 'clarify');
  assert.deepEqual(clarify.options.map(o => o.id), ['backup_file_key', 'restore_file_key', 'backups']);
  assert.deepEqual(clarify.guideIds, []);
  assert.equal(decide('qqq', ['restore_file_key'], close, 'en').guideIds[0], 'restore_file_key');
  const engine = top(['appearance', 0.4], ['engine_connection', 0.38], ['general_help', 0.1]);
  assert.equal(decide('winfsp error', [], engine, 'en').guideIds[0], 'engine_connection');
  const lost = decide('qqq', [], top(['off_topic', 0.2], ['ack', 0.15], ['greeting', 0.1]), 'ar');
  assert.equal(lost.kind, 'clarify');
  assert.ok(lost.options.length >= 2 && lost.options.every(o => o.title === guide(o.id).title_ar));
});

test('chat, off-topic and unsafe requests get fixed replies, never guide text or free text', () => {
  const chat = decide('x', [], top(['greeting', 0.95], ['how_are_you', 0.02]), 'en');
  assert.equal(chat.kind, 'chat'); assert.deepEqual(chat.guideIds, []); assert.equal(chat.action, null);
  assert.match(decide('x', [], top(['thanks', 0.9]), 'ar').answer, /[؀-ۿ]/);
  const off = decide('x', [], top(['off_topic', 0.9]), 'en');
  assert.equal(off.kind, 'off_topic'); assert.ok(off.options.length >= 3);
  const refusal = decide('x', [], top(['unsafe', 0.9]), 'en');
  assert.equal(refusal.kind, 'refuse');
  assert.deepEqual(refusal.options.map(o => o.id), ['vault_password_recovery', 'restore_file_key']);
  assert.equal(decide('x', ['shredding'], top(['frustration', 0.9]), 'en').options[0].id, 'shredding');
});

test('the shipped model answers in the worker, in English and Arabic', async () => {
  const client = createAssistantClient();
  for (const [question, id, lang] of [['how do I encrypt a file', 'encrypt_files', 'en'], ['كيف أفتح الخزنة', 'open_vault', 'ar'], ['i forgot my vault password', 'vault_password_recovery', 'en']]) {
    const reply = await client.ask({ question });
    assert.deepEqual([reply.kind, reply.guideIds[0], reply.lang, reply.provider], ['answer', id, lang, 'local-model'], question);
  }
  assert.equal((await client.ask({ question: 'hello' })).kind, 'chat');
  assert.equal((await client.status()).model, 'ready');
  // A topic chip sends the exact title back, in either language.
  const chip = await client.ask({ question: guide('shredding').title_ar });
  assert.ok(chip.answer.startsWith(conversation.topics.shredding.parts.main.ar));
  assert.ok((await client.ask({ question: 'كل الخطوات', context: chip.context })).answer.includes(guide('shredding').text_ar));
  client.close();
});

test('a damaged or missing model falls back to keyword matching instead of failing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auracrypt-model-'));
  try {
    fs.copyFileSync(path.join(__dirname, '..', 'assistant-model', 'manifest.json'), path.join(dir, 'manifest.json'));
    fs.writeFileSync(path.join(dir, 'intent-model.bin'), Buffer.alloc(64));
    fs.writeFileSync(path.join(dir, 'tokenizer.json'), '{}');
    for (const modelDir of [dir, path.join(dir, 'missing')]) {
      const client = createAssistantClient({ modelDir });
      const reply = await client.ask({ question: 'how do I encrypt a file' });
      assert.deepEqual([reply.guideIds[0], reply.provider], ['encrypt_files', 'local']);
      assert.equal((await client.status()).model, 'unavailable');
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
