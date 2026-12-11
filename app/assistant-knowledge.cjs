// Offline general knowledge for the assistant: finds the reviewed entry in assistant-knowledge.json that a
// question is about. Retrieval is by each entry's distinctive terms (multilingual, Arabic-prefix tolerant),
// with its example questions breaking ties. Answers are only ever reviewed text from the file.
const { normalize, words } = require('./assistant-safety.cjs');
const knowledge = require('./assistant-knowledge.json');

const entries = knowledge.entries.map(entry => ({
  entry,
  terms: entry.terms.map(term => ({ term, pattern: words([normalize(term).trim()]), weight: term.trim().split(/\s+/).length })),
  questionWords: new Set(entry.questions.flatMap(q => normalize(q).split(' ')).filter(w => w.length > 2)),
}));
const byId = new Map(knowledge.entries.map(entry => [entry.id, entry]));

// Best entries for a question, highest first; each has at least one of its own terms in the question.
function retrieve(question) {
  const text = normalize(question), tokens = text.split(' ').filter(w => w.length > 2);
  return entries.map(({ entry, terms, questionWords }) => {
    const hits = terms.filter(({ pattern }) => pattern.test(text));
    if (!hits.length) return null;
    const overlap = tokens.filter(w => questionWords.has(w)).length / Math.max(1, tokens.length);
    return { entry, score: Math.max(...hits.map(h => h.weight)) + hits.length * 0.25 + overlap, hits: hits.map(h => h.term) };
  }).filter(Boolean).sort((a, b) => b.score - a.score);
}

// Which reviewed part of an entry the question asks for.
const facetPatterns = {
  secure: words(['secure', 'safe', 'strong', 'crackable', 'be cracked', 'be broken', 'break it', 'trust', 'trustworthy', 'reliable', 'good enough',
    'امن', 'آمن', 'امان', 'قوي', 'يحمي', 'يحميني', 'تحمي', 'enough', 'protect me', 'protects', 'كافي', 'يكفي', 'ينكسر', 'ينكسر', 'ينخترق', 'موثوق', 'زين', 'aman', 'amin', 'qawi', 'gawi', 'yinkiser']),
  how: words(['how does', 'how do they', 'how does it work', 'how it works', 'work', 'works', 'working', 'mechanism',
    'يشتغل', 'تشتغل', 'يعمل', 'تعمل', 'شلون يشتغل', 'كيف يعمل', 'طريقه عمل', 'yeshtaghel', 'yshtghel', 'yishtighil', 'ya3mal']),
};
const facetOf = question => { const t = normalize(question); return Object.keys(facetPatterns).find(name => facetPatterns[name].test(t)) || null; };

// A short message that leans on the previous topic: "is it secure?", "how does it work", "وهل هو آمن؟".
const followupCue = words(['it', 'its', "it's", 'that', 'this', 'they', 'them', 'those', 'one', 'and', 'also', 'what about', 'how about', 'more', 'explain more', 'tell me more', 'example',
  'هو', 'هي', 'هذا', 'هذي', 'هاي', 'هاذا', 'ذا', 'هم', 'وهل', 'طيب', 'زين', 'يعني', 'اكثر', 'وضح', 'مثال',
  'howa', 'hiya', 'hatha', 'hathi', 'hay', 'tayeb', 'zain', 'ya3ni', 'aktar']);
function isFollowup(question) {
  const t = normalize(question);
  return t.trim().split(' ').length <= 10 && (followupCue.test(t) || facetOf(question) !== null);
}
// Definitions and explanations, as opposed to "how do I ... in the app".
const definitional = words(['what is', "what's", 'whats', 'what are', 'what does', 'what do', 'meaning', 'define', 'explain', 'how does', 'difference between', 'difference', ' vs ', 'versus',
  'is it secure', 'secure', 'safe', 'tell me about', 'what kind', 'which algorithm', 'which encryption', 'what encryption', 'what cipher', 'should i use', 'do i need', 'how much', 'how long should',
  'شلون يشتغل', 'كيف يعمل', 'كيف يشتغل', 'which is better', 'better', 'احسن', 'افضل', 'شنو', 'شو', 'ما هو', 'ما هي', 'ماهو', 'ماهي', 'ايش', 'وش', 'ايه هو', 'ايه هي', 'يعني ايه', 'معنى', 'تعريف', 'اشرح', 'الفرق', 'فرق', 'هل', 'شكد', 'منو',
  'shu', 'shno', 'shnu', 'sho', 'eish', 'wesh', 'ma howa', 'ma hiya', 'ya3ni', 'el far2', 'el fara2', 'farq', 'far2']);
const isDefinitional = question => definitional.test(normalize(question));

module.exports = { retrieve, facetOf, isFollowup, isDefinitional, knowledgeById: byId, knowledge };
