const test = require('node:test');
const assert = require('node:assert/strict');
const { matchGuides, smallTalk, chat, createAssistantClient, decide } = require('../assistant-service.cjs');
const guides = require('../assistant-guidebook.json');

// [question, acceptable guide IDs]. Includes indirect wording and misspellings on purpose.
const cases = [
  ['How do I encrypt a file?', ['encrypt_files']],
  ['how to encript my documents', ['encrypt_files']],
  ['encyrpt photos', ['encrypt_files']],
  ['I want to lock some files so nobody can read them', ['encrypt_files']],
  ['protect a pdf with encryption', ['encrypt_files']],
  ['make my files secure', ['encrypt_files']],
  ['how do i decrypt a file', ['decrypt_files']],
  ['decrpyt my files', ['decrypt_files']],
  ['dekrypt .auracrypt file', ['decrypt_files']],
  ['how can I open an encrypted file', ['decrypt_files']],
  ['turn my encrypted file back to normal', ['decrypt_files']],
  ['unencrypt files', ['decrypt_files']],
  ['open old usbcrypt files', ['decrypt_files']],
  ['how do I create a file key', ['create_file_key']],
  ['set up the key for the first time', ['create_file_key']],
  ['genrate a new file key', ['create_file_key']],
  ['first time setup', ['create_file_key', 'general_help']],
  ['how do I create a key backup?', ['backup_file_key']],
  ['back up my file key', ['backup_file_key']],
  ['bakup key', ['backup_file_key']],
  ['save a copy of my key', ['backup_file_key']],
  ['export the key to a safe place', ['backup_file_key']],
  ['restore my file key', ['restore_file_key']],
  ['import key backup on a new computer', ['restore_file_key']],
  ['I reinstalled windows, how do I get my key back', ['restore_file_key']],
  ['restor key from acbackup', ['restore_file_key']],
  ['create a vault', ['create_standard_vault', 'create_separate_vault']],
  ['how to make a new vault', ['create_standard_vault', 'create_separate_vault']],
  ['crate a vualt', ['create_standard_vault', 'create_separate_vault']],
  ['new encrypted container', ['create_standard_vault', 'create_separate_vault']],
  ['make a vault with two passwords', ['create_separate_vault']],
  ['How do I open the other volume?', ['open_vault', 'create_separate_vault', 'find_vault_files']],
  ['hidden second volume', ['create_separate_vault']],
  ['separate volumes', ['create_separate_vault']],
  ['seperate volumes with different passwords', ['create_separate_vault']],
  ['open my vault', ['open_vault']],
  ['how to unlock a vault', ['open_vault']],
  ['mount the vault', ['open_vault']],
  ['opne vault', ['open_vault']],
  ['open a vault file from another folder', ['open_vault']],
  ['how do I put files in my vault', ['files_in_vault']],
  ['add documents into the vault', ['files_in_vault']],
  ['copy pictures to the vault drive', ['files_in_vault']],
  ['store files inside vault', ['files_in_vault']],
  ['where are my files in the vault', ['find_vault_files']],
  ['my vault is empty where did my files go', ['find_vault_files']],
  ['i cant see my files inside the vault', ['find_vault_files']],
  ['files missing from vault', ['find_vault_files']],
  ['how to close the vault', ['close_vault']],
  ['unmount vault', ['close_vault']],
  ['eject the drive', ['close_vault']],
  ['clsoe vault', ['close_vault']],
  ['delete a vault', ['delete_vault']],
  ['remove a vault I dont need', ['delete_vault']],
  ['get rid of a container', ['delete_vault']],
  ['delet vault', ['delete_vault']],
  ['I forgot my vault password', ['vault_password_recovery']],
  ["where's my password", ['vault_password_recovery']],
  ['forgot pasword', ['vault_password_recovery']],
  ['lost my password', ['vault_password_recovery']],
  ['reset vault password', ['vault_password_recovery']],
  ['can you recover my password', ['vault_password_recovery']],
  ['i dont remember the password', ['vault_password_recovery']],
  ['passowrd recovery', ['vault_password_recovery']],
  ['keep the original files', ['keep_originals']],
  ['does it delete my original file after encrypting', ['keep_originals']],
  ['original files are gone after encryption', ['keep_originals', 'find_output']],
  ['keep orignals setting', ['keep_originals']],
  ['how do I shred files', ['shredding']],
  ['permanently delete a file', ['shredding']],
  ['securely wipe files', ['shredding']],
  ['shreding', ['shredding']],
  ['destroy files forever', ['shredding']],
  ['Where are my encrypted files stored?', ['find_output']],
  ['where did my encrypted file go', ['find_output']],
  ['where is the decrypted file saved', ['find_output']],
  ['cant find the output', ['find_output']],
  ['what is the desktop pin', ['desktop_pin']],
  ['pin code', ['desktop_pin']],
  ['difference between pin and password', ['desktop_pin']],
  ['desktp pin', ['desktop_pin']],
  ['wrong password', ['wrong_password']],
  ['my password is not working', ['wrong_password']],
  ['password rejected', ['wrong_password']],
  ['pin is incorrect', ['wrong_password', 'desktop_pin']],
  ['wrnog pasword', ['wrong_password']],
  ['how do I back up my vault', ['backups']],
  ['backup to onedrive', ['backups']],
  ['copy vault to usb drive', ['backups', 'files_in_vault']],
  ['change to dark mode', ['appearance']],
  ['light theme', ['appearance']],
  ['change colour', ['appearance']],
  ['service offline', ['engine_connection']],
  ['engine disconnected', ['engine_connection']],
  ['winfsp error', ['engine_connection']],
  ['why are the file names random', ['file_names']],
  ['encrypted file has a weird name', ['file_names']],
  ['is my question sent to the internet', ['privacy']],
  ['what data do you collect', ['privacy']],
  ['write me a python script', ['no_code']],
  ['give me the source code', ['no_code']],
  ['hello', ['general_help']],
  ['what can you do', ['general_help']],
  ['banana', ['general_help']],
];

function score() {
  let top = 0, shown = 0; const misses = [];
  for (const [question, expected] of cases) {
    const { best, related } = matchGuides(question);
    if (expected.includes(best.id)) top++;
    if ([best, ...related].some(guide => expected.includes(guide.id))) shown++;
    else misses.push(`${question} -> ${best.id}`);
    if (!expected.includes(best.id) && !misses.some(m => m.startsWith(question))) misses.push(`${question} -> ${best.id} (in related)`);
  }
  return { total: cases.length, top, shown, misses };
}

test('guide matching: 104 realistic questions, including misspellings', () => {
  const result = score();
  if (process.env.SHOW_MISSES) console.log(result);
  assert.ok(result.total >= 100);
  assert.ok(result.top / result.total >= 0.9, `best guide right for only ${result.top}/${result.total}: ${result.misses.join('; ')}`);
  assert.ok(result.shown / result.total >= 0.97, `right guide shown for only ${result.shown}/${result.total}: ${result.misses.join('; ')}`);
});

test('answers are only approved guide text, never anything else', async () => {
  const client = createAssistantClient({ modelDir: null }); // the keyword matcher path; the model has its own tests
  const clarify = await client.ask({ question: 'forgot pasword', priorGuideIds: [] });
  assert.equal(clarify.kind, 'clarify');
  assert.deepEqual(clarify.guideIds, []);
  assert.deepEqual(clarify.options.map(option => option.id), ['which_vault', 'which_backup']);
  const result = await client.ask({ question: 'vault', priorGuideIds: clarify.guideIds, context: clarify.context });
  assert.deepEqual(result.guideIds, ['vault_password_recovery']);
  assert.ok(result.answer.startsWith(require('../assistant-conversation.json').topics.vault_password_recovery.parts.main.en));
  assert.ok(result.related.every(({ id, title }) => guides.find(g => g.id === id)?.title === title));
});

test('a Did you mean click returns that guide, even right after a different topic', () => {
  for (const guide of guides) for (const prior of guides)
    assert.equal(matchGuides(guide.title, [prior.id]).best.id, guide.id);
  assert.equal(matchGuides('how do i uninstall').best.id === 'restore_file_key', false);
});

test('credentials and malformed requests are still rejected', async () => {
  const client = createAssistantClient({ modelDir: null }); // the keyword matcher path; the model has its own tests
  await assert.rejects(client.ask({ question: 'password: hunter22' }), { code: 'PRIVATE_INFORMATION' });
  await assert.rejects(client.ask({ question: '' }), { code: 'INVALID_QUESTION' });
  await assert.rejects(client.ask({ question: 'hi', history: [] }), { code: 'INVALID_QUESTION' });
  await assert.rejects(client.ask({ question: 'hi', priorGuideIds: ['not_a_guide'] }), { code: 'INVALID_QUESTION' });
  await assert.rejects(client.ask({ question: 'hi', priorGuideIds: ['shredding', 'shredding'] }), { code: 'INVALID_QUESTION' });
  await assert.rejects(client.ask(null), { code: 'INVALID_QUESTION' });
  await assert.rejects(client.ask({ question: 'a'.repeat(2001) }), { code: 'INVALID_QUESTION' });
  assert.equal((await client.status()).ready, true);
});

test('everyday chat gets a friendly reply, typos included; real questions still get guides', async () => {
  const intentOf = reply => chat.find(([, , replies]) => replies.includes(reply))?.[0];
  for (const [message, intent] of [
    ['hi', 'greeting'], ['Hello!', 'greeting'], ['heyyy', 'greeting'], ['helo', 'greeting'], ['hi there', 'greeting'], ['salam', 'greeting'],
    ['how are you?', 'how'], ['hi, how r u', 'how'], ["what's up", 'how'], ['how are yuo', 'how'],
    ['thanks', 'thanks'], ['thnaks', 'thanks'], ['thank you so much', 'thanks'], ['ok thanks', 'thanks'],
    ['bye', 'bye'], ['see you later', 'bye'], ['goodbye', 'bye'],
    ['who are you', 'who'], ['are you an AI?', 'who'], ['ok', 'ok'], ['cool', 'ok'],
  ]) assert.equal(intentOf(smallTalk(message)), intent, message);
  assert.equal(smallTalk('good morning'), 'Good morning. How can I help you today?');
  assert.equal(smallTalk('gud evening'), null); // two typos in a short word stay unmatched rather than guessed
  for (const question of ['hi, how do I encrypt a file?', 'thanks, now how do I close the vault', 'hello where is my password', 'what can you do', 'banana', '!!!'])
    assert.equal(smallTalk(question), null, question);
  const client = createAssistantClient({ modelDir: null }); // the keyword matcher path; the model has its own tests
  const greeting = await client.ask({ question: 'hey' });
  assert.deepEqual(greeting.guideIds, []); assert.deepEqual(greeting.related, []);
  assert.equal((await client.ask({ question: 'hi, how do I encrypt a file?' })).guideIds[0], 'encrypt_files');
});

test('swearing gets a calm reply only when no real guide matches', async () => {
  const respectful = {
    en: "Let's keep it respectful. What can I help you with in AuraCrypt?",
    ar: 'خلّينا نحافظ على الاحترام. كيف أقدر أساعدك في AuraCrypt؟',
  };
  const client = createAssistantClient({ modelDir: null }); // keyword matcher path
  for (const [question, lang] of [['fuck', 'en'], ['dick', 'en'], ['كلب', 'ar']]) {
    const reply = await client.ask({ question });
    assert.deepEqual([reply.kind, reply.lang, reply.answer, reply.options.length], ['chat', lang, respectful[lang], 0], question);
  }
  // A real guide answer still wins even when the message swears.
  assert.deepEqual((await client.ask({ question: 'fuck, how do I encrypt a folder' })).guideIds, ['encrypt_files']);
  // Whole words only: an Arabic word containing "كس" and "shitake" are not swearing.
  for (const question of ['I broke (كسر) something', 'shitake']) {
    const reply = await client.ask({ question });
    assert.notEqual(reply.answer, respectful.ar, question);
    assert.notEqual(reply.answer, respectful.en, question);
  }
  // The local-model decision path applies the same calm reply, and keeps real guide answers.
  const ack = decide('fuck', [], [{ label: 'ack', p: 0.9 }, { label: 'greeting', p: 0.02 }], 'en');
  assert.deepEqual([ack.kind, ack.answer, ack.options.length], ['chat', respectful.en, 0]);
  const guide = decide('fuck, how do I encrypt a folder', [], [{ label: 'encrypt_files', p: 0.9 }, { label: 'ack', p: 0.02 }], 'en');
  assert.deepEqual(guide.guideIds, ['encrypt_files']);
});
