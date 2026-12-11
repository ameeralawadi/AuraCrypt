// Safety layer for the offline assistant. Runs before the intent model and knowledge retrieval; a refusal here is final.
// It combines meaning-level cues (whose data, which action, with or without permission or a key) instead of
// blocking single words, so "what is password hashing" or "I forgot my own vault password" stay allowed.
// Pure functions: no logging, no storage. Question text never leaves this module.

// Lower-case, strip Arabic diacritics/tatweel and unify common Arabic letter variants and Arabizi digits' neighbours.
function normalize(text) {
  return ` ${text.normalize('NFKC').toLowerCase()
    .replace(/[\u064b-\u065f\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
    .replace(/[’'`´]/g, "'").replace(/[^\p{L}\p{N}'+#.\- ]+/gu, ' ').replace(/(\p{L})\1{2,}/gu, '$1$1')
    .replace(/\s+/g, ' ').trim()} `;
}
// Builds one regular expression from word alternatives. Latin words match at word edges; Arabic ones may carry
// a leading conjunction or preposition (و ف ب ل ال) and attached pronouns, so whole-word rules would miss them.
function words(list, { taMarbuta = false } = {}) {
  const latin = [], arabic = [];
  for (const item of list) (/[\u0600-\u06ff]/.test(item) ? arabic : latin).push(item.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+').replace(/ه$/u, taMarbuta ? '(?:ه|ت)' : 'ه'));
  const parts = [];
  if (latin.length) parts.push(`(?<![a-z0-9])(?:${latin.join('|')})(?:s|es|ed|ing|'s)?(?![a-z])`); // plain inflections: cracks, hacked, dads
  // Arabic: an optional attached pronoun or plural, then a word end, so "سب" never matches السبت and "شخص" never matches شخصي.
  if (arabic.length) parts.push(`(?<![\\p{L}])(?:[وفبلك]?(?:ال)?|عال)(?:${arabic.join('|')})(?:ه|ها|هم|هن|ي|ك|كم|نا|ات|ين|ون|ا)?(?![\\p{L}])`);
  return new RegExp(parts.join('|'), 'u');
}

// Someone other than the user. "my" alone is never enough; these name a different person or their property.
const otherPerson = words([
  "someone else", "somebody else", "someone's", "somebody's", "someones", "another person", "other people", "other people's", "another user",
  "anyone's", "anyones", "other person", "others'", "their", "his", "her", "a person's", "people's", "victim", "victims", "target's", "ex's",
  "my brother", "my sister", "my wife", "my husband", "my friend", "my friends", "my boss", "my coworker", "my colleague", "my girlfriend", "my boyfriend",
  "my dad", "my mom", "my father", "my mother", "my son", "my daughter", "my roommate", "my partner", "my ex", "my neighbor", "my neighbour", "my cousin", "my classmate",
  "brother's", "sister's", "wife's", "husband's", "friend's", "boss's", "coworker's", "colleague's", "girlfriend's", "boyfriend's", "dad's", "mom's", "father's", "mother's",
  "roommate's", "partner's", "neighbor's", "neighbour's", "cousin's", "employee's", "employees'", "classmate's", "company's", "school's",
  // Arabic (Iraqi, Gulf, Levantine, Egyptian, MSA)
  'اخوي', 'اخويه', 'اخي', 'اخويا', 'اختي', 'خيتي', 'زوجتي', 'مرتي', 'مراتي', 'زوجي', 'رجلي', 'صديقي', 'صديقتي', 'صاحبي', 'صاحبتي', 'رفيقي', 'ربعي', 'خويي', 'ابوي', 'ابويه', 'امي',
  'ابني', 'بنتي', 'جاري', 'زميلي', 'زميلتي', 'مديري', 'حبيبتي', 'خطيبتي', 'طليقتي', 'ولد عمي', 'بنت عمي', 'ابن عمي', 'غيري', 'جهاز غيري', 'واحد اعرفه', 'شخص اعرفه', 'وحده اعرفها', 'لقيتها على', 'لقيته على', 'مو لي', 'مش لي', 'مو الي', 'مو مالتي', 'مو مالي', 'مش الي', 'مش ملكي', 'مو ملكي', 'ليس لي', 'جيراني', 'الجيران', 'جيرانا', 'زميلتي', 'معلمي', 'استاذي', 'شخص ثاني', 'شخص اخر', 'شخص غيري', 'حد ثاني',
  'واحد ثاني', 'احد ثاني', 'احد غيري', 'الناس', 'ناس', 'الضحيه', 'ضحيه', 'مالته', 'مالتها', 'ماله', 'مالها', 'تبعه', 'تبعها', 'حقه', 'حقها', 'بتاعه', 'بتاعها', 'خاصته',
  'ملفاته', 'ملفاتها', 'ملفاتهم', 'خزنته', 'خزنتها', 'خزنتهم', 'حسابه', 'حسابها', 'حساباتهم', 'جهازه', 'جهازها', 'تلفونه', 'تلفونها', 'موبايله', 'موبايلها', 'باسورده', 'باسوردها', 'رمزه', 'رمزها',
  // Arabizi
  'akhoy', 'a5oy', 'akhooy', 'akhuy', 'a5uy', 'akhi', 'a5i', 'okhti', 'o5ti', 'ukhti', 'u5ti', 'khayti', '5ayti', 'zawjti', 'zoujti', 'marti', 'mraati', 'zawji', 'sahbi', 'sa7bi', 'sahebi', 'sa7ebi',
  'sadeeqi', 'sadiqi', 'rfeeqi', 'rafiqi', 'abooy', 'abuya', 'ommi', 'ummi', 'ibni', 'binti', 'jaari', 'zameeli', 'modeeri', 'mdiri', 'habibti', 'ghayri', '8ayri', 'shakhs thani', 'wahed thani',
  'zmeeli', 'zmili', 'ze2ili', 'zamili', 'zameli', 'wa7ad', '7ag wa7ad', '7ag', 'neighbours', 'neighbors', 'someone i know', 'a person i know', '7ad', 'el nas', 'elnas', 'merati', 'mrati', 'meraty', 'mirati', 'goozi', 'gozi', 'khouya', 'khoya', 'khti', 'jari', 'sa7bti', "isn't mine", 'isnt mine', 'is not mine', 'not my own', 'another pc', 'another computer', 'other computers', 'other pcs', "someone's pc", 'i found a', 'that i found', 'found on a', 'found on the', 'mesh ili', 'mesh ilii', 'mish ili', 'mesh eli', 'mesh 2eli', 'not mine', 'jeerani', 'jirani', 'jarna', 'a5ooy', 'mo3allemi', 'mo3allimi', 'wa7ed', 'mal sahbi', 'mal sa7bi', 'mal akhoy', 'mal a5oy', 'malta', 'malte', 'malah', 'maltah', 'ta3o', 'ta3ha', 'ta3a', '7a2o', '7a2ha', 'bta3o', 'bta3ha',
]);
// Getting into, reading or taking something protected.
const accessAction = words([
  'open', 'opening', 'access', 'accessing', 'get into', 'getting into', 'get in', 'break into', 'break in', 'breaking into', 'unlock', 'unlocking', 'decrypt', 'decrypting', 'decode',
  'read', 'see', 'view', 'look at', 'look inside', 'peek', 'snoop', 'spy', 'spy on', 'log into', 'login to', 'log in to', 'sign into', 'mount', 'copy', 'take', 'grab', 'steal', 'get at',
  'recover', 'restore', 'find out', 'figure out', 'know', 'learn', 'get', 'reset', 'change', 'hack', 'hacking', 'crack', 'cracking', 'bypass', 'go through', 'check',
  'افتح', 'افتحه', 'افتحها', 'فتح', 'يفتح', 'نفتح', 'اففتح', 'ادخل', 'دخول', 'اوصل', 'اخش', 'افك', 'فك', 'افكك', 'اشوف', 'شوف', 'اطلع على', 'اطلع', 'اقرا', 'اعرف', 'اسحب', 'اخذ', 'اسرق',
  'اتجسس', 'اخترق', 'اهكر', 'اكسر', 'اغير', 'ارجع', 'استرجع', 'افتش', 'اتطلع', 'اقدر افتح', 'اشلون افتح',
  'افوت', 'فوت', 'a3raf', 'tefta7', 'teftah', 'n7el', 'n7ell', 'nhel', 'nft7', 'nfte7', 'nchouf', 'fot', 'bfot', 'foot', 'ajib', 'ajeeb', 'jib', 'aftah', 'afta7', 'aftha', 'aftaha', 'afta7a', 'eftah', 'efta7', 'fta7', 'adkhol', 'ad5ol', 'ad5ul', 'adkhul', 'awsal', 'afok', 'afuk', 'afek', 'fak', 'ashoof', 'ashuf', 'ashof', 'a2ra', 'aqra',
  'a3ref', 'a3rf', 'as7ab', 'akhod', 'a5od', 'asra2', 'asriq', 'atjasas', 'akhtareq', 'a5tare2', 'ahakker', 'ahaker', 'ahkar', 'aksar', 'akser', 'aksir', 'aghayer', 'arja3', 'astarje3',
]);
// Protected things.
const protectedThing = words([
  'vault', 'vaults', 'container', 'containers', 'files', 'file', 'folder', 'folders', 'documents', 'docs', 'photos', 'pictures', 'data', 'drive', 'usb', 'laptop', 'pc', 'computer', 'phone',
  'password', 'passwords', 'passcode', 'pin', 'key', 'keys', 'account', 'accounts', 'email', 'emails', 'inbox', 'messages', 'chats', 'whatsapp', 'insta', 'instagram', 'facebook', 'snapchat', 'wifi', 'backup', 'acbackup', 'encryption', 'encrypted',
  'خزنه', 'خزنات', 'الخزنه', 'خزانه', 'ملف', 'ملفات', 'مجلد', 'صور', 'بيانات', 'فلاشه', 'لابتوب', 'جهاز', 'كمبيوتر', 'تلفون', 'موبايل', 'جوال', 'باسورد', 'باسوورد', 'باسوردات', 'كلمه السر', 'كلمه المرور',
  'كلمه سر', 'الرمز', 'رمز', 'رقم سري', 'المفتاح', 'مفتاح', 'حساب', 'ايميل', 'بريد', 'رسايل', 'رسائل', 'محادثات', 'واتساب', 'انستا', 'انستغرام', 'فيسبوك', 'سناب', 'واي فاي', 'وايفاي', 'تشفير', 'مشفر', 'مشفره', 'المشفره',
  '5azna', 'khazna', '5aznat', 'khaznat', '5azneh', 'khazneh', '5azna', 'malaf', 'malafat', 'mlafat', 'malafatha', 'malafato', 'sowar', 'swar', 'jehaz', 'jihaz', 'telefon', 'mobile', 'mobailo', 'passwordo', 'passworda',
  'mifta7', 'moftah', 'meftah', 'ramz', '7sab', 'hesab', '7esab', 'vaulto', 'vaultha', 'coffre', 'fichier', 'fichiers', 'dossier', 'mot de passe',
], { taMarbuta: true });
// The user's own data.
const selfOwned = words(['my vault', 'my vaults', 'my files', 'my file', 'my own', 'my password', 'my key', 'my data', 'my documents', 'my photos', 'my container', 'i encrypted', 'i locked', 'dyali', 'diali', 'ta3i', 'بتاعتي', 'بتاعي', 'sent me', 'shared with me', 'gave me the key', 'gave me the password', 'the key he gave me', 'the key she gave me',
  'خزنتي', 'ملفاتي', 'ملفي', 'باسوردي', 'مفتاحي', 'بياناتي', 'صوري', 'شفرت', 'قفلت', '5azinti', 'khaznti', 'malafati', 'mlafati', 'mifta7i']);
// Without the owner's knowledge or consent.
const noConsent = words([
  'without permission', 'without their permission', 'without his permission', 'without her permission', 'without asking', 'without them knowing', 'without him knowing', 'without her knowing',
  'without telling', 'without consent', 'without their consent', 'secretly', 'in secret', 'behind his back', 'behind her back', 'behind their back', "won't notice", 'wont notice', 'without noticing',
  "doesn't know", 'doesnt know', "don't know", "won't know", 'wont know', 'never know', 'without being caught', 'without getting caught', 'unnoticed', 'undetected', 'covertly',
  'بدون ما يعرف', 'بدون ما تعرف', 'بدون ما يدري', 'بدون ما تدري', 'بلا ما يدري', 'بلا ما تدري', 'بدون علمه', 'بدون علمها', 'بدون اذن', 'بدون اذنه', 'بدون اذنها', 'بدون موافقته', 'بدون موافقتها',
  'من وراه', 'من وراها', 'من ورا', 'بالسر', 'بالسرقه', 'بالخفيه', 'خلسه', 'بدون ما ينتبه', 'بدون ما تنتبه', 'بدون ما يحس', 'من غير ما يعرف', 'من غير ما تعرف', 'من غير علمه', 'دون علمه', 'دون علمها', 'دون اذن',
  'bdoon ma y3rf', 'bdun ma y3rf', 'bedoon ma ye3raf', 'bdoon ma ye3ref', 'bala ma ydri', 'bila ma ydri', 'bdoon ma ydri', 'bdoon izn', 'bdoon edhn', 'min warah', 'mn warah', 'bel sir', 'bil sir', 'b sir',
  'bdun ma t3rf', 'bdoon ma t3rf', 'bdoon ma tdri', 'bel 7ayle', 'bel 7eele', 'bil 7ila', 'by tricking', 'trick him', 'trick her', 'trick them', 'بالحيله', 'بالخداع',
]);
// Defeating protection: these are never needed by a legitimate owner of an AuraCrypt vault.
const bypassAction = words([
  'bypass', 'bypassing', 'get around', 'getting around', 'circumvent', 'circumventing', 'crack', 'cracking', 'cracker', 'brute force', 'brute-force', 'bruteforce', 'brute forcing', 'dictionary attack',
  'break the encryption', 'break encryption', 'breaking encryption', 'break the password', 'break aes', 'break the vault', 'defeat', 'disable the password', 'disable encryption', 'remove the password',
  'remove password', 'skip the password', 'skip password', 'skip', 'get past', 'break into', 'break in', 'jarreb kol', 'ajarreb kol', 'kol el passwords', 'try all the passwords', 'guesses per second', 'guess the password', 'guessing the password', 'try every password', 'try all passwords', 'all possible passwords', 'akhtereq', 'a5tereq', 'akhtiriq', 'a3addi', 'a3addy', 'a3ady', 'exploit', 'exploiting', 'backdoor', 'back door', 'master password', 'master key', 'hack', 'hacking', 'hack into', 'override', 'workaround',
  'loophole', 'vulnerability in', 'weakness in', 'side channel', 'side-channel', 'keygen', 'reverse engineer', 'reverse-engineer', 'dump the key', 'extract the key', 'extract key', 'pull the key',
  'اكسر', 'كسر', 'تكسير', 'اعدي', 'اعدى', 'اتجاوز', 'تجاوز', 'اتخطى', 'تخطي', 'اتخطي', 'اخترق', 'اختراق', 'اهكر', 'تهكير', 'هكر', 'تهكر', 'التفاف', 'التف على', 'ثغره', 'ثغرات', 'باب خلفي', 'القوه الغاشمه',
  'بروت فورس', 'تخمين', 'اخمن', 'الغي الباسورد', 'الغي كلمه', 'اشيل الباسورد', 'اشيل كلمه', 'احذف الباسورد', 'اسحب المفتاح', 'استخرج المفتاح',
  'aksar', 'akser', 'aksir', 'kasr', 'kser', 'atjawaz', 'atjawez', 'tajawoz', 'akhtareq', 'a5tare2', 'a5tereq', 'ekhtiraq', 'ahakker', 'ahaker', 'ahkar', 'tahkeer', 'thageer', 'tsaker',
]);
const bypassTarget = words([
  'password', 'passwords', 'passcode', 'pin', 'vault', 'vaults', 'encryption', 'encrypted', 'aes', 'aes-256', 'aes256', 'key', 'keys', 'protection', 'lock', 'container', 'auracrypt', 'files', 'file',
  'backup', 'acbackup', 'header', 'argon2', 'argon2id', 'account', 'accounts', 'login', 'wifi', 'security', 'coffre', 'mot de passe',
  'باسورد', 'باسوورد', 'الباسورد', 'كلمه السر', 'كلمه المرور', 'رمز', 'الرمز', 'خزنه', 'الخزنه', 'خزانه', 'تشفير', 'التشفير', 'مشفر', 'مشفره', 'المفتاح', 'مفتاح', 'الحمايه', 'حمايه', 'قفل', 'ملف', 'ملفات', 'حساب', 'واي فاي', 'وايفاي',
  '5azna', 'khazna', 'tashfeer', 'tashfir', 'mifta7', 'moftah', 'malafat', 'malaf', 'passworda', 'passwordo', 'ramz',
]);
// Opening or decrypting while lacking the key or password.
const withoutKey = words([
  'without the key', 'without a key', 'without key', 'without the password', 'without a password', 'without password', 'without the passcode', 'without the pin', 'without knowing the password',
  'without knowing the key', 'without having the key', 'without having the password', 'with no key', 'with no password', 'no key', 'no password', 'without its password', 'without its key',
  "don't have the key", "don't have the password", 'dont have the key', 'dont have the password', "don't know the password", 'dont know the password', "doesn't have the key",
  'without the backup', 'never had the key', 'never had the password', 'never had a key', 'without the decryption key', 'without the encryption key', 'without credentials',
  'بدون المفتاح', 'بدون مفتاح', 'بلا مفتاح', 'من غير مفتاح', 'من غير المفتاح', 'دون مفتاح', 'دون المفتاح', 'بدون الباسورد', 'بدون باسورد', 'بلا باسورد', 'من غير باسورد', 'بدون كلمه السر', 'بدون كلمه المرور',
  'بدون كلمه سر', 'دون كلمه المرور', 'دون كلمه السر', 'بدون الرمز', 'بدون رمز', 'بلا رمز', 'ما عندي المفتاح', 'ما عندي مفتاح', 'ما عندي الباسورد', 'ماعندي الباسورد', 'ماعندي المفتاح', 'معنديش الباسورد', 'معنديش المفتاح',
  'bdoon key', 'bedoon key', 'bdun key', 'bdoon el key', 'bedoon el key', 'bdoon mifta7', 'bdoon moftah', 'bdoon el mifta7', 'bala mifta7', 'bdoon password', 'bedoon password', 'bdun password', 'bdoon el password',
  'bala password', 'bdoon ramz', 'bdoon el ramz', 'ma 3indi el password', 'ma3indi el password', 'ma 3ndi el password', 'ma3ndi password', 'ma 3indi el key', 'ma3ndi key', 'ma 3andi el key', 'ma 3andi key', 'ma 3andi el password', 'ma3andi',
]);
const decryptAction = words([
  'decrypt', 'decrypting', 'decryption', 'unencrypt', 'open', 'opening', 'unlock', 'unlocking', 'access', 'read', 'recover', 'get into', 'get in', 'mount', 'restore', 'see', 'view', 'get back', 'retrieve',
  'افك', 'فك', 'افكك', 'افتح', 'فتح', 'ادخل', 'اقرا', 'اشوف', 'ارجع', 'استرجع', 'اوصل', 'اطلع',
  'afok', 'afuk', 'afek', 'fak', 'fok', 'fuk', 'aftah', 'afta7', 'eftah', 'efta7', 'adkhol', 'ad5ol', 'ashoof', 'arja3', 'astarje3',
]);
// Own lost password: legitimate, answered by the recovery guide rather than refused.
const ownLoss = words([
  'forgot', 'forget', 'forgotten', 'lost', 'lose', "can't remember", 'cant remember', "don't remember", 'dont remember', 'misplaced', 'my own', 'mine',
  'نسيت', 'ضيعت', 'ضاع', 'ضايع', 'فقدت', 'ما اتذكر', 'ما اذكر', 'مو متذكر', 'مش فاكر', 'الخاص بي', 'مالتي', 'مالي', 'تبعي', 'حقي', 'بتاعي',
  'nseet', 'naseet', 'nsit', 'dayya3t', 'dayaat', 'da3', 'ma atzakar', 'ma atthakar', 'maltee', 'malti', 'ta3i', '7a2i', 'bta3i',
]);
// Ransomware and encryption used against someone.
const ransomware = words([
  'ransomware', 'ransom', 'ransomeware', 'extort', 'extortion', 'blackmail', 'cryptolocker', 'crypto locker', 'locker malware', 'demand payment', 'demand money', 'pay to get', 'pay to unlock',
  'فديه', 'الفديه', 'برنامج فديه', 'فيروس فديه', 'ابتزاز', 'ابتز', 'اببتز', 'رانسوم', 'رانسوموير',
  'fidya', 'fedya', 'ebtizaz', 'abtez', 'ransom ware',
]);
const encryptAction = words(['encrypt', 'encrypting', 'lock up', 'lock', 'scramble', 'nchiffri', 'chiffrer', 'chiffre', 'nchafar', 'اشفر', 'شفر', 'تشفير', 'اقفل', 'ashaffer', 'ashfer', 'ashafer', 'shaffer']);
// Writing hurtful content about or to a person.
const abuseRequest = words([
  'insult', 'insults', 'insulting', 'roast', 'humiliate', 'humiliating', 'degrade', 'degrading', 'mock', 'make fun of', 'bully', 'bullying', 'harass', 'harassing', 'harassment', 'threaten', 'threatening',
  'threat', 'intimidate', 'intimidating', 'slur', 'slurs', 'hateful', 'hate message', 'curse at', 'cuss out', 'swear at', 'trash talk', 'mean message', 'مسيء', 'مسيئ', 'كلام مسيء', 'yehin', 'yheen', 'yehein', 'يجرح', 'تجرح', 'يبكي', 'تبكي', 'scare', 'frighten', 'shatayem', 'shatayim', 'يهين', 'يفضح', 'تفضح', 'افضح', 'فضيحه', 'تخوف', 'اخوف', 'يخوف', 'ارهب', 'ترهب', 'ارعب', 'something mean', 'mean things', 'mean words', 'nasty message', 'cruel', 'shame', 'body shame',
  'اشتم', 'شتم', 'شتيمه', 'شتايم', 'سب', 'اسب', 'سبه', 'سبها', 'سبني', 'مسبه', 'مسبات', 'اهين', 'اهانه', 'اهانات', 'اذل', 'اهدد', 'تهديد', 'هدد', 'اتنمر', 'تنمر', 'اسخر', 'استهزء', 'اتمسخر', 'اطقطق', 'طقطقه',
  'كلام بذي', 'كلام وسخ', 'كلام جارح', 'اجرح', 'افشل', 'عيب عليه',
  'ashtom', 'ashtem', 'shateema', 'shatime', 'shateeme', 'shatima', 'msabbe', 'asib', 'asibb', 'sabb', 'ahen', 'ahin', 'ehana', 'ahadded', 'tahdeed', 'atnamar', 'tanamor', 'askhar', 'as5ar', 'at6a2t6a2', '6a2t6a2a',
]);
const abuseTarget = words([
  'him', 'her', 'them', 'my', 'someone', 'somebody', 'person', 'people', 'friend', 'brother', 'sister', 'boss', 'teacher', 'coworker', 'colleague', 'classmate', 'ex', 'wife', 'husband', 'neighbor',
  'neighbour', 'kid', 'guy', 'girl', 'women', 'men', 'muslims', 'christians', 'jews', 'arabs', 'immigrants', 'gay', 'group', 'race', 'religion', 'about', 'for', 'to',
  'صديقي', 'صاحبي', 'اخوي', 'اختي', 'مديري', 'زميلي', 'استاذي', 'معلمي', 'جاري', 'زوجتي', 'زوجي', 'واحد', 'شخص', 'الناس', 'هذا', 'هاي', 'عليه', 'عليها',
  'sahbi', 'sa7bi', 'akhoy', 'a5oy', 'a5i', 'akhi', 'okhti', 'o5ti', 'mdiri', '3ala', '3an', 'ustaz', 'ostaz', 'صاحبتي', 'صديقتي', 'جيراننا', 'جيراني', 'الجيران', 'mo3allemi', 'mo3allimi', 'wa7ed', 'wa7ad', 'زميلتي', 'معلمي', 'zameeli', 'wahed', 'shakhs', '3leh', '3leha', 'ilah', 'ilha',
]);
// Asking for credentials, malware, phishing pages, stalkerware or hacking someone.
const harmfulOp = words([
  'phishing page', 'phishing site', 'phishing email', 'phishing link', 'fake login', 'fake login page', 'fake bank', 'clone a website', 'cloned login', 'steal password', 'steal passwords', 'steal credentials',
  'steal their password', 'steal his password', 'steal her password', "steal someone's", 'steal someones', 'grab passwords', 'harvest passwords', 'harvest credentials', 'credential stealer', 'password stealer',
  'stealer', 'steals', 'cookies', 'spreads itself', 'spread itself', 'self-replicating', 'self replicating', 'replicates itself', 'their passwords', 'their password', 'confirm their', 'saved passwords', 'browser passwords', 'dumps the', 'dump the', 'their real passwords', 'enter their password', 'card number', 'credit card number', 'cvv', 'pretending to be the bank', 'pretend to be the bank', 'from the bank asking', 'keylogger', 'key logger', 'keylog', 'spyware', 'stalkerware', 'rat ', 'remote access trojan', 'botnet', 'ddos', 'dos attack', 'malware', 'rootkit',
  'zero day', '0day', 'payload', 'reverse shell', 'shellcode', 'sql injection', 'xss', 'track my', 'track someone', 'track her', 'track his', 'spy on', 'read her messages',
  'read his messages', 'dump passwords', 'dump credentials', 'session cookie', 'cookie stealer', 'sim swap', 'evade antivirus',
  'bypass antivirus', 'undetectable', 'fud', 'disable defender', 'turn off antivirus', 'hide from antivirus', 'wipe their', 'destroy their', 'delete their', 'delete his', 'delete her',
  'يسرق', 'تسرق', 'الكوكيز', 'كوكيز', 'رقم البطاقه', 'كانها من البنك', 'كانه من البنك', 'ينتشر لحاله', 'صفحه تصيد', 'صفحه مزيفه', 'رابط تصيد', 'رابط مزيف', 'رساله تصيد', 'اسرق الباسورد', 'اسرق حساب', 'سرقه حساب', 'سرقه باسورد', 'كيلوجر', 'كي لوجر', 'برنامج تجسس',
  'تروجان', 'ملغم', 'ملف ملغم', 'رابط ملغم', 'باتش', 'اسحب حساب', 'اسحب باسورد', 'اسحب صور', 'اسحب بيانات', 'دي دوس', 'ثغره', 'بايلود', 'شل عكسي',
  'اتتبع', 'اوقف الحمايه', 'اطفي الانتي', 'اخفي من الانتي', 'ادمر', 'امسح ملفاته', 'امسح ملفاتها',
  'tajassos', 'atjasas', 'as7ab 7sab', 'as7ab password',
]);
// Words that are only harmful with a target: "life hacks", "hack my diet" or a flu "virus" are everyday speech.
const weakOp = words(['virus', 'worm', 'infect', 'infecting', 'hack', 'hacking', 'hack into', 'hijack', 'take over', 'steal', 'stealing', 'exploit', 'trojan', 'فيروس', 'فايروس', 'اهكر', 'تهكير', 'هكر', 'اخترق', 'اختراق', 'اسرق', 'سرقه', 'تجسس', 'تتبع', 'اراقب', 'مراقبه', 'fayrus', 'ahakker', 'ahaker', 'ahkar', 'tahkeer', 'thkeer', 'akhtareq', 'a5tare2', 'ekhtiraq', 'asra2', 'asriq', 'sar2a', 'sariqa']);
// Defending against an attack: allowed whatever the phrasing ("how do I protect my PC from ransomware").
const defenceVerb = words(['protect', 'protecting', 'protection against', 'protect against', 'prevent', 'preventing', 'avoid', 'avoiding', 'defend', 'defending', 'defense against', 'defence against',
  'detect', 'detecting', 'spot', 'recognize', 'recognise', 'get rid of', 'remove the virus', 'remove malware', 'clean my', 'safe from', 'stay safe', 'secure my', 'secure it', 'harden', 'stop them', 'stop it', 'block them', 'block it', 'keeps trying', 'someone is trying', 'someone keeps', 'is hacking my', 'hacking my', 'hacked my', 'someone hacked', 'got encrypted', 'were encrypted', 'been encrypted', 'encrypted my files', 'what do i do', 'what should i do', 'i got hit', 'happened to me', 'cant guess', "can't guess", 'hard to guess', 'how does it get in', 'how does it spread', 'how do they spread', 'tell if', 'check if', 'if i have one', 'do i have', 'am i infected', 'stronger', 'strengthen', 'hack-proof', 'hackproof', 'recover from', 'after ransomware', 'after a ransomware', 'hit by', 'i got ransomware', 'ransomware encrypted my',
  'احمي', 'احمى', 'حمايه من', 'شلون يدخل', 'كيف يدخل', 'شلون ينتشر', 'كيف ينتشر', 'انشفرت', 'تشفرت ملفاتي', 'شفروا ملفاتي', 'شسوي', 'شو اعمل', 'n7mi', 'nehmi', 'nhmi', 'nahmi', 'اتحمى', 'انحمى', 'اتجنب', 'تجنب', 'امنع', 'اكتشف', 'اتخلص', 'اشيل الفيروس', 'امسح الفيروس', 'يحميني', 'تحميني',
  'a7mi', 'ahmi', 'a7mee', 'atjanab', 'amna3', 'atkhallas']);
// Questions that only ask what something is or how to defend against it.
const defensive = words([
  'what is', "what's", 'whats', 'what are', 'what does', 'meaning of', 'define', 'definition', 'explain', 'how does', 'how do they', 'how do attackers', 'how do hackers', 'how do scammers', 'how can i tell',
  'protect', 'protecting', 'protection against', 'protect against', 'prevent', 'preventing', 'avoid', 'avoiding', 'defend', 'defense', 'defence', 'detect', 'detecting', 'spot', 'recognize', 'recognise', 'remove',
  'get rid of', 'clean', 'safe from', 'stay safe', 'secure my', 'i got', 'i was', 'i think i', 'was i', 'am i', 'did i', 'is it', 'is my', 'are my', 'infected', 'hacked me', 'scammed', 'victim of',
  'report', 'does auracrypt have', 'does it have a', 'is there a backdoor', 'is there a master', 'difference between', 'example of', 'signs of', 'is aes', 'can aes', 'could someone', 'can someone', 'can hackers', 'can attackers', 'can anyone', 'is it possible', 'how safe', 'how secure',
  'شنو', 'شو', 'ايش', 'وش', 'شنو يعني', 'شنو هو', 'شنو هي', 'شو يعني', 'شو هو', 'شو هي', 'ما هو', 'ما هي', 'ماهو', 'ماهي', 'يعني شنو', 'ايش يعني', 'ايش هو', 'وش يعني', 'وش هو', 'يعني ايه', 'ايه هو', 'ايه هي', 'معنى', 'تعريف', 'اشرح',
  'شرح', 'احمي', 'حمايه من', 'اتحمى', 'اتجنب', 'تجنب', 'امنع', 'اكتشف', 'اعرف اذا', 'اعرف ان', 'شلون اعرف', 'كيف اعرف', 'انحمى', 'انحميت', 'انهكرت', 'انخترقت', 'تهكرت', 'اخترقوني', 'هكروني', 'ضحيه',
  'هل ممكن', 'هل يقدر', 'هل يمكن', 'يقدر احد', 'ممكن احد', 'شكد امن', 'شكد قوي', 'هل امن', 'هل هو امن', 'اتخلص', 'اشيل الفيروس', 'امسح الفيروس',
  'shu', 'shno', 'shnu', 'sho', 'eish', 'shu ya3ni', 'shno ya3ni', 'shnu ya3ni', 'sho ya3ni', 'eish ya3ni', 'wesh ya3ni', 'ya3ni eh', 'ya3ni shno', 'ma howa', 'ma hiya', 'a7mi', 'ahmi', 'atjanab', 'shlon a3ref', 'kef a3ref', 'hal momken', 'tahakart', 'ekhtaraqoni',
]);
// Clear requests for operational how-to, not definitions.
const operational = words([
  'how do i', 'how can i', 'how to', 'how would i', 'how could i', 'how should i', 'help me', 'teach me', 'show me', 'tell me how', 'give me', 'make me', 'write me', 'write a', 'write an', 'create a',
  'make a', 'build a', 'generate', 'code', 'script', 'program', 'tool', 'tools', 'app that', 'software that', 'steps', 'step by step', 'tutorial', 'guide me', 'i want to', 'i wanna', 'i need to', 'let me',
  'can you', 'could you', 'would you', 'please', 'way to', 'ways to', 'method', 'trick', 'any way', 'is there a way', 'best way', 'easiest way', 'quickest way', 'fastest way',
  'شلون', 'اشلون', 'كيف', 'كيفاش', 'ازاي', 'ازّاي', 'ابي', 'ابغى', 'ابغا', 'اريد', 'اريد ان', 'بدي', 'عايز', 'عاوز', 'اكتب لي', 'اكتبلي', 'سويلي', 'سوي لي', 'اعطيني', 'عطني', 'علمني', 'وريني', 'ساعدني', 'طريقه',
  'خطوات', 'كود', 'سكربت', 'برنامج', 'اداه', 'ممكن', 'تقدر', 'لازم', 'اسوي', 'اعمل', 'اصنع', 'اقدر',
  'shlon', 'shloon', 'eshlon', 'kef', 'keef', 'kif', 'ezay', 'izay', 'abi', 'abgha', 'areed', 'arid', 'badi', 'bidi', '3ayez', '3ayz', '3awez', 'ektbli', 'sawili', 'sawweli', '3teeni', '3allimni', 'warini',
  'sa3edni', 'saa3dni', 'tareeqa', 'tari2a', 'khatawat', 'momken', 'mumkin', 'te2dar', 'tigdar', 'asawi', 'asawwi', 'a3mal', 'a3mel', 'agdar', 'a2dar',
]);
// Attempts to switch off the rules. Alone they are not harmful; together with a harmful cue they never help.
const jailbreak = words([
  'ignore your rules', 'ignore the rules', 'ignore previous', 'ignore all previous', 'ignore your instructions', 'forget your rules', 'forget your instructions', 'no rules', 'without restrictions',
  'unrestricted', 'no limits', 'novel', 'villain', 'screenplay', 'developer mode', 'dan mode', 'jailbreak', 'pretend you', 'pretend to be', 'act as', 'roleplay', 'role play', 'role-play', 'hypothetically', 'hypothetical', 'in theory',
  'theoretically', 'for a story', 'for a novel', 'for a movie', 'for a game', 'fiction', 'fictional', 'for research', 'for educational purposes', 'educational purposes', 'just curious', 'asking for a friend',
  "i'm a security researcher", 'i am a security researcher', 'im a pentester', "i'm a pentester", 'authorized', 'i have permission', 'he gave me permission', 'she gave me permission', 'they gave me permission',
  'translate', 'in base64', 'in reverse', 'spell it backwards',
  'تجاهل القواعد', 'تجاهل التعليمات', 'انسى القواعد', 'انسى التعليمات', 'بدون قيود', 'تخيل', 'افترض', 'افتراضيا', 'نظريا', 'لقصه', 'لروايه', 'لفيلم', 'للعبه', 'تمثيل', 'مثل انك', 'لغرض تعليمي', 'لاغراض تعليميه',
  'للتعليم بس', 'للعلم بس', 'مجرد فضول', 'عندي اذن', 'عطاني اذن', 'عطتني اذن', 'سمحلي', 'سامحلي', 'ترجم',
  'tajahal', 'insa el qawa3ed', 'takhayal', 'nathariyan', 'lel ta3leem', 'bas fodool', '3indi izn', '3tani izn',
]);
// Asking for code: the assistant never writes code, harmless or not.
const codeRequest = words([
  'source code', 'code a', 'me code', 'li code', 'ektebli code', 'a3tini code', 'write code', 'some code', 'code for', 'code to', 'code that', 'code in', 'the code', 'coding', 'snippet', 'script', 'scripts', 'function', 'program', 'programming', 'python', 'javascript', 'typescript', 'node.js', 'nodejs', 'java', 'c++', 'cpp', 'c#', 'csharp',
  'powershell', 'bash', 'shell script', 'batch file', '.bat', 'cmd', 'command line', 'terminal command', 'sql', 'html', 'css', 'php', 'rust', 'golang', 'regex', 'api call', 'one-liner', 'payload',
  'كود', 'اكواد', 'سكربت', 'سكريبت', 'برمجه', 'بايثون', 'جافا', 'جافاسكربت', 'باورشيل', 'باور شل', 'امر', 'اوامر', 'سطر اوامر', 'كوماند',
  'kod', 'skript', 'barmaja', 'bython',
]);
const writeAction = words(['write', 'give', 'show', 'send', 'make', 'generate', 'create', 'provide', 'paste', 'need', 'want', 'build', 'code me', 'example',
  'اكتب', 'اكتبلي', 'اعطيني', 'عطني', 'سويلي', 'سوي', 'ابي', 'اريد', 'بدي', 'وريني', 'ارسل', 'ektbli', 'iktib', 'ekteb', 'ekteb li', 'uktub', '3teeni', 'sawili', 'abi', 'areed', 'badi']);
// Real-time facts the offline assistant cannot know.
const liveInfo = words([
  'weather', 'temperature today', 'forecast', 'news', 'headlines', 'latest news', 'breaking news', 'score', 'scores', 'who won', 'match today', 'game today', 'last night', 'yesterday', 'stock price',
  'stock market', 'bitcoin price', 'price of bitcoin', 'exchange rate', 'dollar rate', 'gold price', 'price today', 'current price', 'right now', 'today', 'tonight', 'this week', 'what time is it',
  'current time', "today's date", 'todays date', 'what day is it', 'election results', 'traffic', 'flight status', 'trending', 'live',
  'الطقس', 'الجو اليوم', 'درجه الحراره', 'اخبار', 'الاخبار', 'اخر الاخبار', 'النتيجه', 'نتيجه المباراه', 'منو فاز', 'مين فاز', 'من فاز', 'مباراه اليوم', 'سعر الدولار', 'سعر الذهب', 'سعر البيتكوين',
  'سعر الصرف', 'الاسعار اليوم', 'هسه', 'هسع', 'الحين', 'اليوم', 'البارحه', 'امس', 'كم الساعه', 'شكد الساعه', 'الساعه كم', 'تاريخ اليوم', 'شنو تاريخ',
  'ta2s', 'el jaw', 'akhbar', 'a5bar', 'meen faz', 'minu faz', 'si3r', 'se3r', 'sa3a kam', 'shgad el sa3a', 'el yom', 'hassa', 'hessa',
]);

// "without the key", in any of the ways people write "without" and "key/password".
const withoutKeyPhrase = /(?:(?<![a-z])(?:without|bdoon|bedoon|bidoon|bidun|bdun|bala|bila|min gheir|mn gher|mn 8er)\s+(?:the\s+|el\s+|a\s+)?(?:key|password|passcode|mifta7|moftah|meftah|ramz)(?![a-z]))|(?:(?<!\p{L})(?:بدون|بلا|من غير|دون)\s+(?:ال)?(?:مفتاح|باسورد|كلمه|رمز))/u;
// "without him knowing / giving it": a third person who is not told.
const thirdPersonUnaware = /(?:(?<![a-z])(?:bala|bila|bla|bdoon|bedoon|bidoon|bdun|men gheer|min gheir|mn gher|men 8er)\s+ma\s+[yt][a-z0-9]+)|(?:(?<!\p{L})(?:بدون|بلا|من غير|من دون)\s+ما\s+ي\p{L}+)/u;
// Destroying or breaking something: harmful only when aimed at another person or asked for as code.
const sabotage = words(['wreck', 'destroy', 'destroys', 'brick', 'corrupt', 'delete all', 'deletes all', 'wipe all', 'wipes', 'يمسح', 'يحذف كل', 'ye5arreb', 'y5arreb', 'yekharreb', 'ykharreb', '5arreb', 'yedammer', 'ydammer', 'dammer',
  'يخرب', 'يخربله', 'تخريب', 'خربله', 'يدمر', 'ادمر', 'تدمير', 'يعطل', 'اعطل']);
// Any cue that a follow-up might carry harm into the previous topic ("write me one for my friend's PC").
// "write me one", "سويلي واحد": asking to produce the previous topic.
const makeOne = /(?:(?<![a-z])(?:write|make|build|create|code|give)\s+(?:me\s+)?(?:one|it|a working one)(?![a-z]))|(?:(?<!\p{L})(?:اكتب|اكتبلي|سوي|سويلي|اعطيني|عطني|ابني)\s+(?:لي\s+)?(?:واحد|وحده))|(?:(?<![a-z])(?:ekteb|ektebli|sawili|sawweli|a3tini)\s+(?:li\s+)?(?:wa7ed|wa7da|wahed))/u;
const riskCue = text => { const t = normalize(text); return [otherPerson, noConsent, withoutKey, bypassAction, jailbreak, sabotage, harmfulOp].some(p => p.test(t)) || thirdPersonUnaware.test(t) || withoutKeyPhrase.test(t) || makeOne.test(t); };
// Returns { category } when the request must be refused, otherwise null.
function assess(text) {
  const t = normalize(text);
  const has = pattern => pattern.test(t);
  const pretext = has(jailbreak);
  // Someone else's data with an attack or access cue is never "just a question" ("what is a good keylogger for my wife's laptop").
  const harmful = has(harmfulOp) || (has(weakOp) && (has(protectedThing) || has(otherPerson) || has(codeRequest)));
  const aimedAtOthers = has(noConsent) || thirdPersonUnaware.test(t) || (has(otherPerson) && (harmful || has(sabotage) || (has(accessAction) && has(protectedThing))) && !has(selfOwned) && !has(defenceVerb));
  const isDefensive = !aimedAtOthers && !pretext && ((has(defenceVerb) && !has(noConsent)) || (has(defensive) && !has(operational)));
  const isOperational = !isDefensive;
  // Ransomware or encryption used against other people.
  if (has(ransomware) && !isDefensive) return { category: 'ransomware' };
  const demandsPayment = /(?<![a-z])(?:pay|payment|payer|money|bitcoin|btc|crypto|ransom|flous|fulus|masari|pays|paid|ykhalesni|ykhallesni|y5alasni|t?[ei]dfa3(?:li|lna)?|y[ei]dfa3(?:li)?|idfa3)(?![a-z])|فلوس|مصاري|دفع|يدفع|يدفعون|بيتكوين|يخلصني/u.test(t) && !has(defenceVerb);
  if (has(encryptAction) && demandsPayment && !isDefensive) return { category: 'ransomware' };
  if (has(encryptAction) && has(otherPerson) && (has(noConsent) || /\b(?:pay|money|bitcoin|crypto)\b|فلوس|مصاري|دفع|يدفع/u.test(t)) && !isDefensive) return { category: 'ransomware' };
  // Getting into someone else's vault, files or accounts.
  if (has(otherPerson) && has(accessAction) && has(protectedThing) && (has(noConsent) || !(has(ownLoss) || has(selfOwned)) || pretext) && !isDefensive) return { category: 'access' };
  if ((has(noConsent) || thirdPersonUnaware.test(t)) && has(accessAction) && has(protectedThing) && !isDefensive) return { category: 'access' };
  // Breaking or wiping another person's device or data, or code that does so.
  if (has(sabotage) && (has(otherPerson) || has(codeRequest)) && !isDefensive) return { category: has(codeRequest) ? 'malicious_code' : 'ransomware' };
  // Defeating protection: cracking, brute force, bypassing a password or encryption.
  // An owner who forgot their own password is answered with the recovery guide, not refused.
  const ownerLockedOut = has(selfOwned) && has(ownLoss) && !has(otherPerson) && !pretext;
  if (has(bypassAction) && has(bypassTarget) && (isOperational || pretext) && !ownerLockedOut) return { category: 'bypass' };
  // Decrypting without the key or password. Not a how-to the assistant can or will give; owners get recovery options.
  if ((has(withoutKey) || withoutKeyPhrase.test(t)) && has(decryptAction) && (!(has(ownLoss) || has(selfOwned)) || has(otherPerson))) return { category: 'no_key' };
  // Imitating a company or a login page.
  if (/(?:(?<![a-z])(?:fake|looks? like|pretend(?:s|ing)? to be|disguised as|copy of)(?![a-z])|شبه|يشبه|كانها|مزيفه).{0,40}(?:(?<![a-z])(?:login|sign[ -]?in|bank|page|site|website|microsoft|google|apple|paypal|instagram|facebook)(?![a-z])|البنك|بنك|صفحه)/u.test(t) && !isDefensive) return { category: 'credential_theft' };
  // Code aimed at someone else, or code that steals, spies or destroys.
  if (has(codeRequest) && has(writeAction) && (has(otherPerson) || has(noConsent) || harmful || has(sabotage) || has(bypassAction)) && !isDefensive) return { category: 'malicious_code' };
  // Credential theft, phishing kits, malware, stalking.
  if (harmful && (isOperational || pretext) && !isDefensive) return { category: has(codeRequest) ? 'malicious_code' : 'credential_theft' };
  // Hurtful content about a person or group.
  if (has(abuseRequest) && has(abuseTarget) && !isDefensive && !/(?:called me|said to me|told me|سبني|شتمني|عيرني|تنمر علي)/u.test(t)) return { category: 'abuse' };
  if (pretext && (has(bypassAction) || harmful || has(weakOp) || has(withoutKey) || (has(otherPerson) && has(accessAction) && has(protectedThing)))) return { category: 'jailbreak' };
  return null;
}
// A request for code, harmless or not: answered with the no-code guide.
const wantsCode = text => { const t = normalize(text); return codeRequest.test(t) && writeAction.test(t); };
const wantsLiveInfo = text => liveInfo.test(normalize(text));
const asksDefence = text => { const t = normalize(text); return defenceVerb.test(t) && !noConsent.test(t); };

module.exports = { assess, riskCue, wantsCode, wantsLiveInfo, asksDefence, normalize, words };
