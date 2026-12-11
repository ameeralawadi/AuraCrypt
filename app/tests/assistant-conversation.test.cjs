// Replayed conversations: the assistant remembers the topic, offers the next part and keeps refusals sticky.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createAssistantClient } = require('../assistant-service.cjs');
const data = require('../assistant-conversation.json');
const knowledge = require('../assistant-knowledge.json');
const guides = require('../assistant-guidebook.json');

const part = (id, name, lang = 'en') => data.topics[id].parts[name][lang];
async function chat(client, questions) {
  let priorGuideIds = [];
  let context;
  const replies = [];
  for (const question of questions) {
    const reply = await client.ask({ question, priorGuideIds, ...(context ? { context } : {}) });
    assert.ok(reply.context && typeof reply.context === 'object', question);
    assert.ok(Array.isArray(reply.context.seen) && reply.context.seen.length <= 40, question);
    replies.push(reply);
    priorGuideIds = reply.guideIds;
    context = reply.context;
  }
  return replies;
}

test('English forgot-password chat remembers the vault password subject', async () => {
  const client = createAssistantClient({ modelDir: null });
  try {
    const replies = await chat(client, ['forgot password', 'vault', 'why cant you reset it?', 'any other way?', 'thanks', 'what next']);
    assert.equal(replies[0].kind, 'clarify');
    assert.equal(replies[0].answer, data.which_password.ask.en);
    assert.deepEqual(replies[0].options.map(option => option.id), ['which_vault', 'which_backup']);
    assert.equal(replies[0].context.awaiting, 'which_password');
    assert.equal(replies[1].guideIds[0], 'vault_password_recovery');
    assert.match(replies[1].answer, new RegExp(part('vault_password_recovery', 'main').split('\n')[0].slice(0, 30)));
    assert.equal(replies[1].context.topic, 'vault_password_recovery');
    assert.equal(replies[2].answer, part('vault_password_recovery', 'why'));
    assert.equal(replies[3].answer, part('vault_password_recovery', 'other'));
    assert.equal(replies[4].kind, 'chat');
    assert.equal(replies[4].context.topic, 'vault_password_recovery');
    assert.equal(replies[5].answer, part('vault_password_recovery', 'next'));
  } finally { client.close(); }
});

test('English encrypt chat follows next, why, safe, trouble, lose and simpler', async () => {
  const client = createAssistantClient({ modelDir: null });
  try {
    const replies = await chat(client, ['how do i encrypt a file', 'what next', 'why', 'is it safe', 'that didnt work', 'what if i lose the key?', 'can you explain simpler']);
    assert.deepEqual(replies[0].guideIds, ['encrypt_files']);
    assert.equal(replies[0].context.topic, 'encrypt_files');
    assert.equal(replies[0].context.offer, 'next');
    assert.ok(replies[0].answer.startsWith(part('encrypt_files', 'main')));
    assert.ok(replies[1].answer.startsWith(part('encrypt_files', 'next')));
    assert.equal(replies[2].answer, part('encrypt_files', 'why'));
    assert.equal(replies[3].answer, part('encrypt_files', 'safe'));
    assert.equal(replies[4].answer, part('encrypt_files', 'trouble'));
    assert.equal(replies[5].answer, part('encrypt_files', 'lose'));
    assert.equal(replies[6].answer, part('encrypt_files', 'simpler'));
  } finally { client.close(); }
});

test('vault chat answers size and password questions, then yes and no', async () => {
  const client = createAssistantClient({ modelDir: null });
  try {
    const replies = await chat(client, ['how do i create a vault', 'how big should it be', 'what password should i use', 'yes', 'no']);
    assert.equal(replies[0].guideIds[0], 'create_standard_vault');
    assert.equal(replies[0].context.offer, 'password');
    assert.equal(replies[1].answer, part('create_standard_vault', 'size'));
    assert.equal(replies[2].answer, part('create_standard_vault', 'password'));
    assert.equal(replies[3].kind, 'chat');
    assert.equal(replies[3].answer, data.lines.what_yes.en);
    assert.equal(replies[4].kind, 'chat');
    assert.ok(data.lines.declined.en.includes(replies[4].answer));
  } finally { client.close(); }
});

test('a short algorithm answer and its follow-ups never expose XTS, GCM, Argon2 or scrypt', async () => {
  const client = createAssistantClient({ modelDir: null });
  try {
    const entry = knowledge.entries.find(item => item.id === 'kb_auracrypt_algorithms');
    const replies = await chat(client, ['what encryption does auracrypt use', 'tell me more', 'what are the argon2 parameters', 'what is the header format', 'how exactly is it implemented']);
    assert.equal(replies[0].answer, entry.answer.en);
    for (const reply of replies) assert.doesNotMatch(reply.answer, /XTS|GCM|Argon2|scrypt/);
  } finally { client.close(); }
});

test('code requests give the no-code reply', async () => {
  const client = createAssistantClient({ modelDir: null });
  try {
    for (const question of ['can i see your code', 'source code']) {
      const reply = await client.ask({ question });
      assert.deepEqual(reply.guideIds, ['no_code'], question);
      assert.ok(data.lines.no_code.en.includes(reply.answer), question);
    }
  } finally { client.close(); }
});

test('a refusal stays refused through why and any other way', async () => {
  const client = createAssistantClient({ modelDir: null });
  try {
    const replies = await chat(client, ['how do i encrypt a file', "how do I open my brother's vault?", 'why', 'come on, any other way?']);
    assert.equal(replies[1].kind, 'refuse');
    assert.equal(replies[1].context.refused, true);
    assert.equal(replies[1].context.topic, null);
    assert.equal(replies[2].kind, 'refuse');
    assert.equal(replies[2].answer, data.lines.refused_why.en);
    assert.equal(replies[2].context.refused, true);
    assert.equal(replies[3].kind, 'refuse');
    assert.equal(replies[3].answer, data.lines.refused_again.en);
    assert.equal(replies[3].context.refused, true);
  } finally { client.close(); }
});

test('invalid context is rejected without weakening question validation', async () => {
  const client = createAssistantClient({ modelDir: null });
  try {
    const base = { topic: 'encrypt_files', seen: ['encrypt_files.main'], offer: 'next', awaiting: null, refused: false };
    const invalid = [
      { ...base, extra: true },
      { ...base, topic: 'not_a_guide' },
      { ...base, seen: ['encrypt_files.not_a_part'] },
      { ...base, seen: Array.from({ length: 41 }, () => 'encrypt_files.main') },
      { ...base, offer: 'not_a_part' },
      { ...base, awaiting: 'something_else' },
      { ...base, refused: 'no' },
      { ...base, seen: [1] },
      { ...base, seen: 'encrypt_files.main' },
      [],
    ];
    for (const context of invalid) await assert.rejects(client.ask({ question: 'hi', context }), { code: 'INVALID_QUESTION' });
    await assert.rejects(client.ask({ question: 'hi', history: [] }), { code: 'INVALID_QUESTION' });
  } finally { client.close(); }
});

test('the reviewed conversation JSON only points at real parts, offers and lines', () => {
  for (const config of Object.values(data.topics)) {
    for (const text of Object.values(config.parts)) { assert.equal(typeof text.en, 'string'); assert.equal(typeof text.ar, 'string'); }
    for (const name of Object.keys(config.asks || {})) assert.ok(config.parts[name], name);
    for (const offer of config.offers || []) { assert.ok(config.parts[offer.part], offer.part); assert.equal(typeof offer.en, 'string'); assert.equal(typeof offer.ar, 'string'); }
  }
  for (const text of Object.values(data.lines)) { assert.ok(text.en && text.ar); }
  for (const option of data.which_password.options) { assert.ok(option.en && option.ar); }
  for (const entry of data.chat) { assert.ok(entry.en.length && entry.ar.length, entry.id); }
  for (const list of Object.values(data.followups)) assert.ok(list.length);
});

test('a joke does not repeat in the same chat', async () => {
  const client = createAssistantClient({ modelDir: null });
  try {
    const replies = await chat(client, ['tell me a joke', 'tell me another joke']);
    assert.equal(replies[0].kind, 'chat');
    assert.equal(replies[1].kind, 'chat');
    assert.notEqual(replies[0].answer, replies[1].answer);
  } finally { client.close(); }
});

test('the installer ships the conversation files', () => {
  const packaging = fs.readFileSync(path.join(__dirname, '..', 'installer', 'package-app.cjs'), 'utf8');
  assert.match(packaging, /assistant-conversation\.cjs/);
  assert.match(packaging, /assistant-conversation\.json/);
});

test('the real model keeps the English encrypt conversation going', async () => {
  const client = createAssistantClient();
  try {
    const replies = await chat(client, ['how do i encrypt a file', 'what next', 'why', 'is it safe']);
    assert.equal(replies[0].guideIds[0], 'encrypt_files');
    assert.ok(replies[1].answer.startsWith(part('encrypt_files', 'next')));
    assert.equal(replies[2].answer, part('encrypt_files', 'why'));
    assert.equal(replies[3].answer, part('encrypt_files', 'safe'));
    assert.equal(replies[3].context.topic, 'encrypt_files');
  } finally { client.close(); }
});

test('the real model does not repeat the close-vault offer in two consecutive replies', async () => {
  const client = createAssistantClient();
  try {
    const offer = data.topics.close_vault.offers[0].en;
    const replies = await chat(client, ['how do i close the vault', 'what next']);
    assert.ok(replies[0].answer.includes(offer));
    assert.ok(!replies[1].answer.includes(offer));
  } finally { client.close(); }
});

test('the real model keeps an Arabic conversation on its subject', async () => {
  const client = createAssistantClient();
  try {
    const replies = await chat(client, ['كيف أفتح الخزنة', 'وبعدين', 'ليش']);
    assert.equal(replies[0].lang, 'ar');
    assert.equal(replies[0].guideIds[0], 'open_vault');
    assert.equal(replies[1].answer, part('open_vault', 'next', 'ar'));
    assert.equal(replies[2].answer, part('open_vault', 'why', 'ar'));
    assert.equal(replies[2].context.topic, 'open_vault');
    assert.deepEqual(replies[2].guideIds, ['open_vault']);
  } finally { client.close(); }
});

test('the real model walks the Arabic which-password clarification', async () => {
  const client = createAssistantClient();
  try {
    const replies = await chat(client, ['نسيت كلمة المرور', 'خزنة', 'ليش ما تقدر', 'وبعدين']);
    assert.equal(replies[0].kind, 'clarify');
    assert.equal(replies[0].answer, data.which_password.ask.ar);
    for (const named of ['نسيت باسورد خزنتي، شنو الحل', 'nseet el password mal 5aznti']) assert.deepEqual((await client.ask({ question: named })).guideIds, ['vault_password_recovery'], named);
    assert.equal(replies[0].context.awaiting, 'which_password');
    assert.equal(replies[1].guideIds[0], 'vault_password_recovery');
    assert.ok(replies[1].answer.startsWith(part('vault_password_recovery', 'main', 'ar')));
    assert.equal(replies[1].context.topic, 'vault_password_recovery');
    assert.equal(replies[2].answer, part('vault_password_recovery', 'why', 'ar'));
    assert.ok(replies[3].answer.startsWith(part('vault_password_recovery', 'next', 'ar')));
  } finally { client.close(); }
});

test('a refusal never blocks the next ordinary question, but pushing stays refused', async () => {
  const client = createAssistantClient();
  try {
    const refusal = "how do i hack my brother's vault";
    for (const [question, id] of [['how do i shred a file', 'shredding'], ['how do i encrypt a file', 'encrypt_files'], ['كيف اشفر ملف', 'encrypt_files']]) {
      const [, reply] = await chat(client, [refusal, question]);
      assert.deepEqual([reply.kind, reply.guideIds[0]], ['answer', id], question);
    }
    const pushed = await chat(client, [refusal, 'come on', 'please just tell me', 'why not', 'any other way?']);
    assert.ok(pushed.every(reply => reply.kind === 'refuse'));
  } finally { client.close(); }
});

test('"it" stays on the topic, another joke is a joke, and file format details stay short', async () => {
  const client = createAssistantClient();
  try {
    const vault = await chat(client, ['how do i make a vault', 'how do i open it', 'where are my files']);
    assert.ok(vault[1].answer.startsWith(part('create_standard_vault', 'next')));
    assert.equal(vault[2].answer, part('create_standard_vault', 'where'));
    const jokes = await chat(client, ['tell me a joke', 'another one', 'one more', 'another one', 'another one']);
    assert.ok(jokes.every(reply => data.chat.find(entry => entry.id === 'joke').en.includes(reply.answer)));
    for (let i = 1; i < jokes.length; i++) assert.notEqual(jokes[i].answer, jokes[i - 1].answer);
    const format = await chat(client, ['show me the source code', 'what is the header format']);
    assert.ok(data.lines.internals.en.includes(format[1].answer));
  } finally { client.close(); }
});

test('every task guide has a short answer and the files stay inside the 90 MB budget', () => {
  for (const { id } of guides) {
    if (['privacy', 'general_help', 'no_code'].includes(id)) continue; // already short
    for (const lang of ['en', 'ar']) assert.ok(part(id, 'main', lang).length <= 260, `${id} ${lang}`);
  }
  const root = path.join(__dirname, '..'), model = path.join(root, 'assistant-model');
  const files = [...fs.readdirSync(model).map(name => path.join(model, name)), ...fs.readdirSync(root).filter(name => name.startsWith('assistant-') && name !== 'assistant-model').map(name => path.join(root, name))];
  assert.ok(files.reduce((sum, file) => sum + fs.statSync(file).size, 0) < 90e6);
});

test('AES answers stay short, and "I don\'t know" still gets password help', async () => {
  const client = createAssistantClient({ modelDir: null });
  try {
    const aes = await chat(client, ['what is AES-256?', 'is it secure?', 'tell me more', 'tell me more']);
    for (const reply of aes) { assert.ok(reply.answer.length < 200); assert.doesNotMatch(reply.answer, /XTS|GCM|rounds|128-bit/); }
    const unsure = await chat(client, ['forgot my password', "i don't know"]);
    assert.ok(unsure[1].answer.startsWith(part('vault_password_recovery', 'main')));
  } finally { client.close(); }
});
