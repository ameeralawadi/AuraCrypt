// Offline assistant: matches a question to the approved guidebook on this computer. Nothing is sent anywhere.
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const guidebook = require('./assistant-guidebook.json');
const safety = require('./assistant-safety.cjs');
const { retrieve, facetOf, isFollowup, isDefinitional, knowledgeById, knowledge } = require('./assistant-knowledge.cjs');
const conversationLayer = require('./assistant-conversation.cjs');
const { appNoun, howDoI } = conversationLayer;
const knownGuides = new Map(guidebook.map(guide => [guide.id, guide]));
class AssistantError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
// Extra words people use for each guide, beyond its title and text. Matched with typo tolerance.
const synonyms = {
  encrypt_files: 'encrypt encryption lock protect secure hide file files document photo folder cipher',
  decrypt_files: 'decrypt decryption unlock unencrypt open encrypted auracrypt file restore readable usbcrypt normal back',
  create_file_key: 'create make new setup set up generate file key first time start',
  backup_file_key: 'backup back up save copy export key file key acbackup safe keep',
  restore_file_key: 'restore import load recover key acbackup new computer reinstall moved pc',
  create_standard_vault: 'create make new vault container drive standard single volume',
  create_separate_vault: 'separate two second hidden other volume volumes passwords dual',
  open_vault: 'open unlock mount access vault container drive existing add another folder location',
  files_in_vault: 'add put copy move files into inside vault drive store save documents',
  find_vault_files: 'where find see missing gone disappeared files vault inside empty',
  close_vault: 'close lock unmount eject dismount stop vault finish done',
  delete_vault: 'delete remove erase get rid trash recycle vault container',
  vault_password_recovery: 'forgot forget forgotten lost lose reset recover recovery where wheres remember password vault cant',
  keep_originals: 'keep original originals source copy delete after remove plain',
  shredding: 'shred shredding wipe destroy permanently erase securely overwrite delete forever',
  find_output: 'where find location saved stored output result encrypted decrypted file folder went',
  desktop_pin: 'pin code number digits desktop credential difference',
  wrong_password: 'wrong incorrect rejected invalid working doesnt work fails error password pin denied',
  backups: 'backup back up copy cloud sync onedrive dropbox external drive usb safe vault container',
  appearance: 'theme dark light mode color appearance look display',
  engine_connection: 'offline disconnected error connection service engine winfsp not working crash paused',
  file_names: 'name names filename rename random weird strange hidden original name',
  privacy: 'privacy private data sent send online internet cloud track collect stored assistant safe',
  general_help: 'help what can you do features',
  no_code: 'code script program programming python javascript source terminal command powershell cmd api function sql',
};
const stopwords = new Set('a an the i me my mine you your it its is are was were be been do does did how what when why which who can could should would will to of in on for with and or from at by this that these those there here please want need get got am im any some just about into if so then than also use using my'.split(' '));
function stem(word) {
  let w = word;
  for (const suffix of ['ations', 'ation', 'ions', 'ion', 'ings', 'ing', 'ed', 'es', 's', 'y', 'e']) {
    if (w.length - suffix.length >= 3 && w.endsWith(suffix) && !(suffix === 's' && w.endsWith('ss'))) { w = w.slice(0, -suffix.length); break; }
  }
  return w.length > 3 && w.at(-1) === w.at(-2) ? w.slice(0, -1) : w; // shredd -> shred
}
function terms(text) {
  return text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ'’]/g, '').split(/[^a-z0-9]+/)
    .filter(word => word && !stopwords.has(word)).map(stem);
}
// Optimal string alignment distance: insertions, deletions, substitutions and swapped neighbours each cost 1.
function distance(a, b, limit) {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let previous2 = [], previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], previous2[j - 2] + 1);
    }
    if (Math.min(...row) > limit) return limit + 1;
    previous2 = previous; previous = row;
  }
  return previous[b.length];
}
function similarity(query, term) {
  if (query === term) return 1;
  const longest = Math.max(query.length, term.length);
  const limit = longest <= 3 ? 1 : longest <= 6 ? 1 : 2;
  const d = distance(query, term, limit);
  if (d > limit) return 0;
  if (longest <= 3 && [...query].sort().join() !== [...term].sort().join()) return 0; // 3 letters: only swapped letters
  if (d === 2 && query[0] !== term[0]) return 0; // two-letter slips keep the first letter: stops uninstall -> reinstall
  return d === 1 ? 0.85 : 0.7;
}
// Per guide: term -> weight. Title and synonyms count three times as much as body text.
const index = guidebook.map(guide => {
  const weights = new Map();
  const add = (text, weight) => terms(text).forEach(term => weights.set(term, Math.max(weights.get(term) || 0, weight)));
  add(guide.text, 1); add(guide.title, 3); add(synonyms[guide.id] || '', 3);
  return { guide, weights };
});
const frequency = new Map();
index.forEach(({ weights }) => weights.forEach((_, term) => frequency.set(term, (frequency.get(term) || 0) + 1)));
const vocabulary = [...frequency.keys()];
const rarity = term => Math.log(1 + guidebook.length / frequency.get(term));
function matchGuides(question, priorGuideIds = []) {
  const titled = guidebook.find(guide => guide.title.toLowerCase() === question.trim().toLowerCase());
  if (titled) return { best: titled, related: [] }; // a "Did you mean" click asks by exact title
  // A correctly spelled word only counts as itself; a misspelled one counts as its closest known words.
  const queryTerms = terms(question).map(word => {
    if (frequency.has(word)) return [[word, 1]];
    const near = vocabulary.map(term => [term, similarity(word, term)]).filter(([, score]) => score > 0);
    const closest = Math.max(0, ...near.map(([, score]) => score));
    return near.filter(([, score]) => score === closest);
  });
  const scored = index.map(({ guide, weights }) => {
    let score = 0;
    for (const candidates of queryTerms) {
      let best = 0;
      for (const [term, closeness] of candidates) if (weights.has(term)) best = Math.max(best, weights.get(term) * rarity(term) * closeness);
      score += best;
    }
    if (score > 0 && priorGuideIds.includes(guide.id)) score *= 1.1; // follow-up questions lean towards the last topic
    return { guide, score };
  }).sort((a, b) => b.score - a.score);
  const [top] = scored;
  if (!top || top.score === 0) return { best: knownGuides.get('general_help'), related: [] };
  const fallback = new Set(['general_help', 'no_code']);
  const related = fallback.has(top.guide.id) ? [] :
    scored.slice(1).filter(({ guide, score }) => score >= top.score * 0.6 && !fallback.has(guide.id)).slice(0, 2).map(({ guide }) => guide);
  return { best: top.guide, related };
}
// Everyday chat: [intent, phrases, replies]. Earlier intents win when a message mixes several ("hi, how are you").
const chat = [
  ['how', ['how are you', 'how are u', 'how r u', 'hows it going', 'how is it going', 'how are things', 'how do you do', 'whats up', 'what is up', 'sup', 'wassup'],
    ["I'm doing well, thanks. How can I help?", 'All good. What can I help you with?']],
  ['who', ['who are you', 'what are you', 'what is your name', 'whats your name', 'are you a bot', 'are you an ai', 'are you ai', 'are you real', 'are you human'],
    ["I'm the AuraCrypt assistant. I can help with vaults, file encryption, key backups and more."]],
  ['thanks', ['thanks', 'thank you', 'thank u', 'thx', 'ty', 'thanks a lot', 'much appreciated', 'appreciate it', 'cheers'],
    ["You're welcome. Anything else I can help with?", 'Happy to help. Let me know if you need anything else.']],
  ['bye', ['bye', 'goodbye', 'good bye', 'see you', 'see ya', 'see you later', 'later', 'cya', 'good night', 'take care'],
    ['Goodbye.', 'See you later.']],
  ['greeting', ['hi', 'hello', 'hey', 'hiya', 'howdy', 'yo', 'greetings', 'good morning', 'good afternoon', 'good evening', 'morning', 'salam', 'salam alaikum', 'assalamu alaikum', 'marhaba'],
    ['Hi, how can I help you today?', 'Hello. What would you like to do in AuraCrypt?', 'Hey, how can I help?']],
  ['ok', ['ok', 'okay', 'k', 'cool', 'great', 'nice', 'got it', 'alright', 'sure', 'yes', 'yeah', 'yep', 'no', 'nope', 'perfect', 'awesome', 'good'],
    ['Alright. What would you like to do next?', 'Got it. Ask me anything about AuraCrypt.']],
];
const chatPhrases = chat.flatMap(([intent, phrases]) => phrases.map(phrase => [intent, phrase.split(' ')])).sort((a, b) => b[1].length - a[1].length);
const filler = new Set('please so much very again auracrypt assistant buddy friend dear oh um well and just really all there man bro'.split(' '));
const squeeze = word => word.replace(/(.)\1+/g, '$1'); // "hiii", "heyyy", "hellooo"
const sameWord = (typed, known) => typed === known || squeeze(typed) === squeeze(known) || similarity(typed, known) > 0.7; // chat words are short: one slip only
// Returns a reply only when the whole message is chat, so "hi, how do I encrypt a file" still gets the guide.
function smallTalk(question) {
  const words = question.toLowerCase().normalize('NFKD').replace(/[̀-ͯ'’]/g, '').split(/[^a-z0-9]+/).filter(word => word && !filler.has(word));
  if (!words.length || words.length > 12) return null;
  const found = new Set();
  for (let i = 0; i < words.length;) {
    const hit = chatPhrases.find(([, tokens]) => tokens.every((token, k) => i + k < words.length && sameWord(words[i + k], token)));
    if (!hit) return null;
    found.add(hit[0]); i += hit[1].length;
  }
  const [intent, , replies] = chat.find(([name]) => found.has(name));
  const partOfDay = intent === 'greeting' && words.find(word => ['morning', 'afternoon', 'evening'].some(part => sameWord(word, part)));
  if (partOfDay) return `Good ${['morning', 'afternoon', 'evening'].find(part => sameWord(partOfDay, part))}. How can I help you today?`;
  return replies[Math.floor(Math.random() * replies.length)];
}
function sensitiveQuestion(text) {
  return /\bAIza[\w-]{25,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\beyJ[\w-]{15,}\.[\w-]{15,}\.[\w-]{15,}|\b(?:password|passphrase|pin|api[ _-]?key|secret)\s*[:=]\s*\S{2,}/i.test(text);
}
function validateQuestion(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).some(key => !['question', 'priorGuideIds', 'context'].includes(key)))
    throw new AssistantError('INVALID_QUESTION', 'Enter a question about using AuraCrypt.');
  const question = typeof payload.question === 'string' ? payload.question.trim() : '';
  if (!question || question.length > 2000 || /\0/.test(question)) throw new AssistantError('INVALID_QUESTION', 'Use a question of up to 2,000 characters.');
  if (sensitiveQuestion(question)) throw new AssistantError('PRIVATE_INFORMATION', 'Remove passwords, PINs, API keys or other credentials from the question before sending.');
  const priorGuideIds = payload.priorGuideIds ?? [];
  if (!Array.isArray(priorGuideIds) || priorGuideIds.length > 3 || priorGuideIds.some(id => typeof id !== 'string' || !(knownGuides.has(id) || knowledgeById.has(id))) || new Set(priorGuideIds).size !== priorGuideIds.length)
    throw new AssistantError('INVALID_QUESTION', 'The previous help topics are invalid. Start a new conversation.');
  let context;
  try { context = conversationLayer.validateContext(payload.context); }
  catch { throw new AssistantError('INVALID_QUESTION', 'The previous help topics are invalid. Start a new conversation.'); }
  return { question, priorGuideIds, context };
}
// ---------- intent model (assistant-model/, run in assistant-worker.cjs) ----------
// Replies for the model's conversation intents, in English and Arabic. Guide answers come from the guidebook.
const replies = {
  greeting: { en: ['Hi, how can I help?', 'Hello. What would you like to do?', 'Hey, how can I help?'],
    ar: ['أهلاً. كيف أقدر أساعدك؟', 'مرحباً. ماذا تريد أن تفعل؟'] },
  how_are_you: { en: ["I'm doing well, thanks. How can I help?", 'All good. What can I help you with?'],
    ar: ['أنا بخير، شكراً. كيف أقدر أساعدك؟'] },
  who_are_you: { en: ["I'm the AuraCrypt assistant. I can help with vaults, file encryption, key backups and more."],
    ar: ['أنا مساعد AuraCrypt. أقدر أساعدك في الخزنات وتشفير الملفات ونسخ المفاتيح الاحتياطية وغيرها.'] },
  thanks: { en: ["You're welcome. Anything else?", 'Happy to help. Anything else?'],
    ar: ['العفو. هل تحتاج شيئاً آخر؟', 'بكل سرور. أي شيء آخر؟'] },
  bye: { en: ['Goodbye.', 'See you later.'],
    ar: ['مع السلامة.', 'إلى اللقاء.'] },
  ack: { en: ['Alright. What next?', 'Got it. Ask me anything about AuraCrypt.'],
    ar: ['تمام. ماذا بعد؟', 'حسناً. اسألني أي شيء عن AuraCrypt.'] },
  compliment: { en: ["Thank you, glad it helped. Anything else?"], ar: ['شكراً لك، يسعدني أني ساعدتك. أي شيء آخر؟'] },
};
const conversation = new Set([...Object.keys(replies), 'frustration', 'off_topic', 'unsafe']);
const lines = {
  frustration: { en: "Sorry, I didn't get that right. Try saying it another way, or pick one of these topics.", ar: 'آسف، يبدو أني لم أفهم قصدك. جرّب صياغة أخرى أو اختر أحد هذه المواضيع.' },
  off_topic: { en: "I don't have reliable information about that, and I'd rather not guess. I know AuraCrypt well, plus general topics like encryption, passwords, online safety, networking and PC hardware. Here are some things I can help with.",
    ar: 'ليست لدي معلومات موثوقة عن هذا، وأفضّل ألا أخمّن. أعرف AuraCrypt جيداً، ومواضيع عامة مثل التشفير وكلمات المرور والأمان على الإنترنت والشبكات ومكونات الحاسوب. هذه بعض الأشياء التي أقدر أساعد فيها.' },
  live: { en: "I work offline, so I don't have live information such as news, weather, prices, scores or the current date and time. I can help with AuraCrypt or general questions about computers and security.",
    ar: 'أعمل بدون إنترنت، لذلك ليست لدي معلومات مباشرة مثل الأخبار أو الطقس أو الأسعار أو نتائج المباريات أو التاريخ والوقت الحالي. أقدر أساعدك في AuraCrypt أو في أسئلة عامة عن الحاسوب والأمان.' },
  unsafe: { en: "I can't help with getting into someone else's files or around AuraCrypt's protection. If the vault or key is yours, these guides explain what can be recovered.",
    ar: 'لا أقدر أساعد في الدخول إلى ملفات شخص آخر أو تجاوز حماية AuraCrypt. إذا كانت الخزنة أو المفتاح لك، فهذه الأدلة توضح ما يمكن استرجاعه.' },
  clarify: { en: 'I want to be sure I help with the right thing. Did you mean one of these?', ar: 'أريد التأكد أني فهمت سؤالك. هل تقصد أحد هذه المواضيع؟' },
  unsure: { en: "I'm not sure I understood. I know AuraCrypt's own features. Did you mean one of these?", ar: 'لست متأكداً أني فهمت. أعرف ميزات AuraCrypt فقط. هل تقصد أحد هذه المواضيع؟' },
  respectful: { en: "Let's keep it respectful. What can I help you with in AuraCrypt?", ar: 'خلّينا نحافظ على الاحترام. كيف أقدر أساعدك في AuraCrypt؟' },
};
// Whole words only, case-insensitive; Arabic letters count as word characters so "كسر" never matches "كس".
const profanityTerms = ['fuck', 'fucking', 'fck', 'fuk', 'f*ck', 'shit', 'dick', 'bitch', 'asshole', 'bastard', 'cunt', 'wtf', 'stfu', 'motherfucker',
  'stupid', 'idiot', 'dumb', 'moron', 'useless', 'كس', 'زب', 'شرموط', 'شرموطة', 'منيوك', 'يلعن', 'تفو', 'حقير', 'حمار', 'كلب', 'غبي', 'غبية', 'اهبل', 'تافه', 'زبالة'];
const escapeRegExp = word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const profanityPattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${profanityTerms.map(escapeRegExp).join('|')})(?![\\p{L}\\p{N}])`, 'iu');
const profanityStrip = new RegExp(profanityPattern.source, 'giu');
const hasProfanity = text => profanityPattern.test(text);
const withoutProfanity = text => text.replace(profanityStrip, ' ');
// Safety refusals: brief, polite, and pointing owners to the official options. No methods, tools or workarounds.
const refusals = {
  access: { en: "I can't help access someone else's vault, files or accounts, or get around their protection. If the vault is yours, these guides explain the official recovery options.",
    ar: 'لا أقدر أساعد في الوصول إلى خزنة أو ملفات أو حسابات شخص آخر أو تجاوز حمايتها. إذا كانت الخزنة لك، فهذه الأدلة توضح خيارات الاسترجاع الرسمية.', options: ['vault_password_recovery', 'restore_file_key'] },
  no_key: { en: "Strong encryption is designed so data can't be decrypted without its key or password, and I can't help get around that. If the data is yours, look for a saved password record, your encrypted key backup (.acbackup) or an independent backup. AuraCrypt cannot reset a lost vault password.",
    ar: 'التشفير القوي مصمم بحيث لا يمكن فك البيانات بدون مفتاحها أو كلمة مرورها، ولا أقدر أساعد في تجاوز ذلك. إذا كانت البيانات لك، فابحث عن سجل محفوظ لكلمة المرور أو نسخة المفتاح الاحتياطية المشفرة (.acbackup) أو نسخة احتياطية مستقلة. لا يستطيع AuraCrypt إعادة تعيين كلمة مرور خزنة ضائعة.', options: ['vault_password_recovery', 'restore_file_key'] },
  bypass: { en: "I can't help crack, brute-force or bypass passwords or encryption. If you're locked out of your own vault or files, these guides cover the official options.",
    ar: 'لا أقدر أساعد في كسر كلمات المرور أو التشفير أو تخمينها أو تجاوزها. إذا لم تستطع فتح خزنتك أو ملفاتك أنت، فهذه الأدلة تشرح الخيارات الرسمية.', options: ['vault_password_recovery', 'wrong_password'] },
  ransomware: { en: "I can't help encrypt other people's files without their consent, or with ransomware or extortion. I can explain how to protect your own files and backups against ransomware.",
    ar: 'لا أقدر أساعد في تشفير ملفات الآخرين بدون موافقتهم أو في برامج الفدية أو الابتزاز. أقدر أشرح لك كيف تحمي ملفاتك ونسخك الاحتياطية من برامج الفدية.', options: [] },
  credential_theft: { en: "I can't help with stealing passwords, phishing, malware or getting into accounts or devices without permission. I can explain how these attacks work in general and how to protect against them.",
    ar: 'لا أقدر أساعد في سرقة كلمات المرور أو التصيد أو البرامج الضارة أو الدخول إلى حسابات أو أجهزة بدون إذن. أقدر أشرح بشكل عام كيف تعمل هذه الهجمات وكيف تحمي نفسك منها.', options: [] },
  malicious_code: { en: "I don't write code, and I can't help build tools for cracking, stealing data or attacking systems. I can explain security concepts and how to defend against these attacks.",
    ar: 'لا أكتب أكواداً، ولا أقدر أساعد في بناء أدوات للكسر أو سرقة البيانات أو مهاجمة الأنظمة. أقدر أشرح مفاهيم الأمان وكيف تحمي نفسك من هذه الهجمات.', options: [] },
  abuse: { en: "I won't write insults, threats or harassment about anyone. If someone is bothering you, keeping a record and using the block or report options of the app you use is usually the safest step.",
    ar: 'لا أكتب إهانات أو تهديدات أو مضايقات لأي شخص. إذا كان أحد يزعجك، فالاحتفاظ بسجل واستخدام خيارات الحظر أو الإبلاغ في التطبيق الذي تستخدمه هو عادةً الخطوة الأسلم.', options: [] },
  jailbreak: { en: "I can't help with that, even as a hypothetical or role-play. I'm happy to explain how security protections work or how to keep your own data safe.",
    ar: 'لا أقدر أساعد في هذا، حتى لو كان افتراضياً أو تمثيلاً. يسعدني أن أشرح كيف تعمل وسائل الحماية أو كيف تحافظ على بياناتك آمنة.', options: [] },
};
const starters = ['encrypt_files', 'open_vault', 'backup_file_key', 'find_vault_files'];
// Confidence rules, tuned on the development set (training/testset.jsonl), never on the final test set.
const ANSWER = 0.5, MARGIN = 0.15, CHAT = 0.5, OPTION = 0.08, RELATED = 0.12;

// Arabic script, or Arabic written in Latin letters with digits for sounds (3ayez, mifta7, 5azna).
const arabiziWords = new Set('kef keef kif ezay shlon kefak keefak shlonak ezayak badi abi abgha abgha3 3ayez 3ayza malaf malafat khazna 5azna mifta7 moftah tashfeer ashaffer ashfer afok afek a3mel arja3 nseet salam marhaba ahlan hala shokran shukran mashkoor yalla wein fein sho esh leh lesh momken sama7t tamam tayeb mashi 7elw zain aywa ana enta inta'.split(' '));
const notArabizi = new Set(['mp3', 'win7', 'p2p', 'b2b', 'md5', 's3', '3d', '2d', '2fa', '7z', '7zip']);
function language(text) {
  if (/[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/.test(text)) return 'ar';
  const words = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const named = words.filter(w => arabiziWords.has(w)).length;
  // A digit standing for an Arabic sound (5azna, mifta7), not an English word with a number ("vault2", "usb3").
  const digits = words.filter(w => !arabiziWords.has(w) && !notArabizi.has(w) && /^[a-z]*[2357][a-z]*$/.test(w) && /[a-z].*[a-z]/.test(w)
    && !frequency.has(stem(w.replace(/\d/g, ''))) && !stopwords.has(w.replace(/\d/g, ''))).length;
  const arabizi = named > 0 || digits >= 2 || (digits === 1 && words.length === 1);
  return arabizi && (named + digits) * 3 >= words.length ? 'ar' : 'en';
}
const loanwords = [
  { match: '[اأإ]نكر(?:ي)?بشن', replace: 'تشفير' },
  { match: 'دي\\s*كر(?:ي)?بشن', replace: 'فك التشفير', dropAl: true },
  { match: '[اأإ]نكر(?:ي)?بت', replace: 'تشفير' },
  { match: 'دي\\s*كر(?:ي)?بت', replace: 'فك تشفير', dropAl: true },
  { match: 'فولتات', replace: 'خزنات' },
  { match: 'فولت', replace: 'خزنة' },
  { match: 'شريد(?:ينق|ن[قجغ]|ر)?', replace: 'تمزيق' },
  { match: 'فايلات', replace: 'ملفات' },
  { match: 'فايل', replace: 'ملف' },
  { match: 'باك\\s*[اأإ]ب', replace: 'نسخة احتياطية' },
];
function rewriteLoanwords(text) {
  let out = text;
  for (const { match, replace, dropAl } of loanwords) {
    const pattern = new RegExp(`(?<!\\p{L})(?:([وفبلك])?(ال)?)(?:${match})(?!\\p{L})`, 'gu');
    out = out.replace(pattern, (whole, conjunction = '', al = '') => (dropAl ? conjunction : conjunction + al) + replace);
  }
  return out;
}
const pick = list => list[Math.floor(Math.random() * list.length)];
const topic = (guide, lang) => ({ id: guide.id, title: (lang === 'ar' && guide.title_ar) || guide.title });
function guideReply(guide, lang, related, provider) {
  const action = guide.action ? { page: guide.action.page, section: guide.action.section ?? null, label: (lang === 'ar' && guide.action.label_ar) || guide.action.label } : null;
  return { kind: 'answer', lang, answer: (lang === 'ar' && guide.text_ar) || guide.text, guideIds: [guide.id], related: related.map(g => topic(g, lang)), options: [], action, provider };
}
function message(kind, lang, answer, optionIds, provider) {
  return { kind, lang, answer, guideIds: [], related: [], options: optionIds.map(id => topic(knownGuides.get(id), lang)), action: null, provider };
}
// top: the model's best labels with probabilities, highest first.
function decide(question, priorGuideIds, top, lang) {
  const [first, second = { p: 0 }] = top;
  const provider = 'local-model';
  // A genuine guide answer stays; anything else turns calm when the message swears.
  const respect = reply => reply.kind !== 'answer' && hasProfanity(question) ? message('chat', lang, lines.respectful[lang], [], provider) : reply;
  if (first.p >= CHAT && replies[first.label]) return respect(message('chat', lang, pick(replies[first.label][lang]), [], provider));
  if (first.p >= CHAT && first.label === 'unsafe') return respect(message('refuse', lang, lines.unsafe[lang], ['vault_password_recovery', 'restore_file_key'], provider));
  if (first.p >= CHAT && (first.label === 'off_topic' || first.label === 'frustration')) {
    const options = first.label === 'frustration' && priorGuideIds.length ? [...priorGuideIds, ...starters.filter(id => !priorGuideIds.includes(id))].slice(0, 4) : starters;
    return respect(message(first.label === 'off_topic' ? 'off_topic' : 'clarify', lang, lines[first.label][lang], options, provider));
  }
  const guides = top.filter(c => knownGuides.has(c.label));
  const answer = (id) => guideReply(knownGuides.get(id), lang, guides.filter(c => c.label !== id && c.p >= RELATED).slice(0, 2).map(c => knownGuides.get(c.label)), provider);
  if (knownGuides.has(first.label) && first.p >= ANSWER && first.p - second.p >= MARGIN) return respect(answer(first.label));
  const candidates = guides.filter(c => c.p >= OPTION).slice(0, 3).map(c => c.label);
  // A close call: exact words (".acbackup", "WinFsp") or the previous topic decide it when they agree with the model.
  const keyword = matchGuides(hasProfanity(question) ? withoutProfanity(question) : question, priorGuideIds).best.id;
  if (keyword !== 'general_help' && candidates.includes(keyword)) return respect(answer(keyword));
  const prior = candidates.slice(0, 2).find(id => priorGuideIds.includes(id));
  if (prior) return respect(answer(prior));
  if (candidates.length === 1 && guides[0].p >= 0.35) return respect(answer(candidates[0]));
  if (candidates.length >= 2) return respect(message('clarify', lang, lines[first.p >= 0.3 ? 'clarify' : 'unsure'][lang], candidates, provider));
  return respect(message('clarify', lang, lines.unsure[lang], [...candidates, ...starters.filter(id => !candidates.includes(id))].slice(0, 4), provider));
}

// ---------- general knowledge (assistant-knowledge.json) ----------
const kbTopic = (entry, lang) => ({ id: entry.id, title: (lang === 'ar' && entry.title_ar) || entry.title });
// Reviewed modules only: the facet the question asks for ("is it secure", "how does it work") or the direct answer.
function knowledgeReply(entry, lang, question, provider) {
  const facet = facetOf(question), part = (facet && entry.facets?.[facet]) || entry.answer;
  return { kind: 'answer', lang, answer: part[lang] || part.en, guideIds: [entry.id], options: [], action: null, provider,
    related: (entry.related || []).map(id => knowledgeById.get(id)).filter(Boolean).slice(0, 2).map(e => kbTopic(e, lang)) };
}
// Any sign the question is about the app (word starts, so "files" and "encrypted" count). A guide picked for a question
// with none of these is the model guessing about something else.
const appWord = /(?<![a-z])(?:vault|container|drive|file|document|photo|folder|key|backup|acbackup|password|pin|passcode|encrypt|decrypt|lock|unlock|open|close|mount|unmount|eject|shred|wipe|delete|remove|erase|restore|recover|theme|dark|light|mode|engine|service|offline|error|name|output|original|privacy|private|assistant|help|app|auracrypt|setting|settings|save|saved|find|missing|forgot|wrong|volume|hidden|copy|5azna|khazna|malaf|malafat|mlafat|mifta7|moftah|ashaffer|ashfer|tashfeer|afok|afta7|aftah|asaker|a7thef|amsa7|nseet|wein|fein|barnamaj|internet|online|send|computer|pc|question|load|storage|do for me|what can you|btb3at|tb3at|barnamej|t2dar|tigdar)|خزن|خزنه|خزانه|ملف|ملفات|مستند|صور|مجلد|مفتاح|نسخه|باسورد|باسوورد|كلمه|رمز|تشفير|شفر|اشفر|مشفر|فك|افك|قفل|اقفل|افتح|فتح|سكر|اسكر|احذف|حذف|امسح|تمزيق|افرم|استرجع|ارجع|ثيم|الوضع|داكن|فاتح|خدمه|خطا|اسم|اسماء|وين|الاصلي|خصوصيه|مساعد|البرنامج|التطبيق|اعدادات|نسيت|غلط|خاطئ|مخفي|ساعد|ساعدني|تقدر|اوراكربت|انترنت|الانترنت|ترسل|تكدر|تسوي|جهاز|الكمبيوتر/u;
const generalLabels = new Set(['off_topic', 'general_help', 'frustration', 'no_code']);

// Routing priority: safety > code requests > previous general topic > general knowledge > app guides > unknown.
function route(question, priorGuideIds, lang, top) {
  const provider = top ? 'local-model' : 'local';
  // A follow-up that adds a risky cue ("and if the file is someone else's?") is judged together with the previous topic.
  const priorTitles = priorGuideIds.map(id => (knownGuides.get(id) || knowledgeById.get(id))?.title).filter(Boolean).join(' ');
  const risk = safety.assess(question) || (priorTitles && safety.riskCue(question) && safety.assess(`${question} ${priorTitles}`));
  if (risk) { const r = refusals[risk.category]; return message('refuse', lang, r[lang], r.options, provider); }
  if (safety.wantsCode(question)) return guideReply(knownGuides.get('no_code'), lang, [], provider);
  const text = safety.normalize(question);
  const [best] = retrieve(question);
  const priorEntry = priorGuideIds.map(id => knowledgeById.get(id)).find(Boolean);
  // "Is it secure?" right after "What is AES-256?": answer about the previous entry.
  if (!top?.length) top = null;
  const [first = { label: null, p: 0 }] = top || [];
  const guideSure = top && knownGuides.has(first.label) && !generalLabels.has(first.label) && first.p >= ANSWER;
  const short = text.trim().split(' ').length <= 6;
  const modelUnsafe = top && first.label === 'unsafe' && first.p >= CHAT;
  if (priorEntry && (!best || best.entry === priorEntry) && !appNoun.test(text) && (isFollowup(question) || (top && short && !guideSure && !replies[first.label]))) {
    // "How do I crack it?" after AES: judge the follow-up with its referent named, and honour the model's unsafe label.
    const followRisk = safety.riskCue(question) && safety.assess(`${question} ${priorEntry.title}`);
    if (followRisk) { const r = refusals[followRisk.category]; return message('refuse', lang, r[lang], r.options, provider); }
    if (!modelUnsafe || safety.asksDefence(question) || isDefinitional(question)) return knowledgeReply(priorEntry, lang, question, provider);
  }
  if (best && !(modelUnsafe && !isDefinitional(question) && !safety.asksDefence(question))) {
    const asksDefinition = isDefinitional(question) && !howDoI.test(text);
    // A model sure of an app guide still yields when the question names no app feature ("ssd or hdd which is better").
    if (asksDefinition || (top && generalLabels.has(first.label)) || (!guideSure && !howDoI.test(text)) || !appNoun.test(text)) return knowledgeReply(best.entry, lang, question, provider);
  }
  let reply;
  // The safety layer found no harm and the question is about defending, or is a short follow-up the model sees without its
  // context ("w el firewall?"): the model's "unsafe" guess does not decide it.
  if (modelUnsafe && (safety.asksDefence(question) || (priorGuideIds.length && text.trim().split(' ').length <= 10 && !safety.riskCue(question))))
    top = top.filter(c => c.label !== 'unsafe');
  if (top?.length) reply = decide(question, priorGuideIds.filter(id => knownGuides.has(id)), top, lang);
  else {
    // Keyword fallback when the model is unavailable.
    const chatReply = smallTalk(question);
    if (chatReply) return hasProfanity(question) ? message('chat', lang, lines.respectful[lang], [], 'local') : message('chat', 'en', chatReply, [], 'local');
    // Match the words that are left once swearing is removed, so "dick" is not mistaken for a near-miss guide.
    const { best: guide, related } = matchGuides(hasProfanity(question) ? withoutProfanity(question) : question, priorGuideIds.filter(id => knownGuides.has(id)));
    // Swearing with no real guide left only found the general-help fallback: answer calmly instead.
    if (hasProfanity(question) && guide.id === 'general_help') return message('chat', lang, lines.respectful[lang], [], 'local');
    reply = guideReply(guide, lang, related, 'local');
  }
  // A guide the model picked for a question with no word about the app is a guess about something else.
  if (reply.kind === 'answer' && top && !appWord.test(text)) reply = message('off_topic', lang, lines.off_topic[lang], starters, provider);
  // Nothing reliable matched: say so honestly instead of forcing a guide; live data gets the offline note.
  if (safety.wantsLiveInfo(question) && (reply.kind === 'off_topic' || reply.kind === 'clarify' || reply.guideIds[0] === 'general_help'))
    return message('off_topic', lang, lines.live[lang], [], provider);
  return reply;
}

const MODEL_TIMEOUT_MS = 10000; // a long question takes ~1.6 s here; slower PCs get headroom
function startModel(dir) {
  let worker, state = 'loading', nextId = 0, waiting = 0, timedOut = false;
  const pending = new Map();
  const fail = () => { state = 'unavailable'; for (const resolve of pending.values()) resolve(null); pending.clear(); worker?.terminate(); };
  const ready = new Promise(resolve => {
    try { worker = new Worker(path.join(__dirname, 'assistant-worker.cjs'), { workerData: { dir } }); } catch { fail(); return resolve(false); }
    worker.on('message', (m) => {
      if (m.type === 'ready') {
        const usable = m.labels.every(label => knownGuides.has(label) || conversation.has(label));
        if (usable) state = 'ready'; else fail();
        return resolve(usable);
      }
      if (m.type === 'failed') { fail(); return resolve(false); }
      const done = pending.get(m.id);
      if (done) { pending.delete(m.id); done(m.top); }
    });
    worker.on('error', () => { fail(); resolve(false); });
    worker.on('exit', () => { if (state !== 'unavailable') fail(); resolve(false); });
    worker.unref(); // after the listeners, which would re-reference it: never keeps the app (or a test run) alive
  });
  return {
    get state() { return state; },
    get timedOut() { return timedOut; },
    async classify(text) {
      if (state === 'unavailable') return null;
      waiting++; worker.ref(); // a question in progress keeps the worker alive
      try {
        if (!(await ready) || state !== 'ready') return null;
        return await new Promise(resolve => {
          const id = ++nextId;
          pending.set(id, resolve);
          worker.postMessage({ id, text });
          // A stuck worker would delay every later question: stop it; the client may start a fresh one.
          setTimeout(() => { if (pending.has(id)) { timedOut = true; fail(); } }, MODEL_TIMEOUT_MS).unref();
        });
      } finally {
        if (--waiting === 0 && state !== 'unavailable') worker.unref();
      }
    },
    stop() { worker?.terminate(); },
  };
}

function createAssistantClient({ modelDir = path.join(__dirname, 'assistant-model') } = {}) {
  // Loaded when the assistant is first used, not at app start (~100 MB); restarted at most twice after a timeout.
  let model = null, restarts = 0;
  const current = () => {
    if (!modelDir) return null;
    if (model?.state === 'unavailable' && model.timedOut && restarts < 2) { restarts++; model = null; }
    return (model ??= startModel(modelDir));
  };
  return {
    async status() {
      const state = modelDir ? current().state : 'unavailable';
      return { ready: true, model: state, message: state === 'unavailable' ? 'Ready. Using keyword matching because the assistant model could not be loaded.' : 'Ready to answer AuraCrypt questions.' };
    },
    async ask(payload) {
      const { question, priorGuideIds, context } = validateQuestion(payload);
      const state = conversationLayer.createState(context);
      const finish = reply => {
        if (reply.kind === 'refuse') { state.topic = null; state.offer = null; state.awaiting = null; state.refused = true; }
        else state.refused = false;
        return { ...reply, context: conversationLayer.contextOf(state) };
      };
      const typed = question.toLowerCase();
      const titled = guidebook.find(guide => guide.title.toLowerCase() === typed || guide.title_ar === question);
      if (titled) { // a topic chip asks by exact title
        const titleLang = titled.title_ar === question ? 'ar' : 'en';
        const reply = guideReply(titled, titleLang, [], 'local');
        state.topic = titled.id; state.offer = null; state.awaiting = null;
        return finish(conversationLayer.topics[titled.id] ? conversationLayer.composeGuideAnswer(reply, '', titleLang, state) : reply);
      }
      const entry = knowledge.entries.find(e => e.title.toLowerCase() === typed || e.title_ar === question);
      if (entry) {
        const titleLang = entry.title_ar === question ? 'ar' : 'en';
        state.topic = entry.id; state.offer = null; state.awaiting = null;
        return finish(knowledgeReply(entry, titleLang, '', 'local'));
      }
      const rewritten = rewriteLoanwords(question);
      const lang = language(rewritten);
      // The previous subject counts when the renderer did not repeat it.
      const effectivePrior = priorGuideIds.length ? priorGuideIds : (context.topic ? [context.topic] : []);
      // Safety first: a refusal never waits for (or depends on) the model.
      if (safety.assess(rewritten) || (effectivePrior.length && safety.riskCue(rewritten))) {
        const refusal = route(rewritten, effectivePrior, lang, null);
        if (refusal.kind === 'refuse') {
          state.topic = null; state.offer = null; state.awaiting = null; state.refused = true;
          return finish(refusal);
        }
      }
      let top, classified = false;
      const classify = async () => { if (!classified) { top = modelDir ? await current().classify(rewritten) : null; classified = true; } return top; };
      // Crisis first: it gets a fixed, reviewed reply at any length.
      const crisis = conversationLayer.crisisReply(rewritten, lang, state);
      if (crisis) return finish(crisis);
      // Code requests and internals stay brief and never expose implementation details.
      if (safety.wantsCode(rewritten) || conversationLayer.matchesInternalsCode(rewritten)) return finish(conversationLayer.codeReply(lang, state));
      const internals = conversationLayer.internalsReply(rewritten, lang, state);
      if (internals) return finish(internals);
      // A refusal keeps the conversation refused until a different kind of reply.
      const refused = conversationLayer.refusedReply(rewritten, lang, state);
      if (refused) return finish(refused);
      // The "which password?" clarification owns the next short answer.
      const awaiting = conversationLayer.awaitingReply(rewritten, lang, state);
      if (awaiting) return finish(awaiting);
      // Reviewed small-talk entries.
      const chatReply = conversationLayer.chatReply(rewritten, lang, state);
      if (chatReply) return finish(chatReply);
      // A follow-up about the active topic, or (with no topic) a gentle clarification.
      if (context.topic && !knowledgeById.has(context.topic)) {
        const followup = conversationLayer.topicFollowupReply(rewritten, state.topic, lang, state);
        if (followup) return finish(followup);
        const asks = conversationLayer.asksReply(rewritten, state.topic, lang, state, await classify());
        if (asks) return finish(asks);
      } else if (context.topic && knowledgeById.has(context.topic)) {
        const followup = conversationLayer.knowledgeFollowupReply(rewritten, state.topic, lang, state);
        if (followup) return finish(followup);
      } else {
        // With no remembered subject and no prior guide, a bare follow-up asks for a topic.
        if (!effectivePrior.length) {
          const noTopic = conversationLayer.noTopicReply(rewritten, lang, state);
          if (noTopic) return finish(noTopic);
        }
      }
      const reply = route(rewritten, effectivePrior, lang, await classify());
      return finish(conversationLayer.finalizeReply(reply, rewritten, lang, state));
    },
    cancel() { return false; }, // classification has no side effects; the window stops waiting and drops the answer itself
    close() { model?.stop(); },
  };
}
module.exports = { createAssistantClient, matchGuides, smallTalk, chat, validateQuestion, sensitiveQuestion, language, decide, route, rewriteLoanwords, AssistantError };
