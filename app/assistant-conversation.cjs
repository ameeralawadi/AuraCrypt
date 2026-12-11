// Conversation state for the offline assistant: which guide (or knowledge entry) the chat is about,
// which reviewed parts were already shown, and what offer is pending. Pure logic only: no logging,
// no storage, and question text is never kept in the context that travels back to the renderer.
const safety = require('./assistant-safety.cjs');
const guidebook = require('./assistant-guidebook.json');
const { knowledgeById, facetOf } = require('./assistant-knowledge.cjs');
const data = require('./assistant-conversation.json');

const guideById = new Map(guidebook.map(guide => [guide.id, guide]));
const knownIds = new Set([...guideById.keys(), ...knowledgeById.keys()]);
const topics = data.topics;
const lines = data.lines;
const which = data.which_password;
const starters = ['encrypt_files', 'open_vault', 'backup_file_key', 'find_vault_files'];

// App nouns: a short follow-up that names one ("is it safe to delete the vault?") is a new app question, not about the last topic.
const appNoun = safety.words(['vault', 'vaults', 'container', 'file', 'files', 'key', 'backup', 'password', 'pin', 'shred', 'shredding', 'theme', 'auracrypt', 'folder', 'engine', 'service', 'offline', 'error',
  'خزنه', 'خزنات', 'ملف', 'ملفات', 'مفتاح', 'المفتاح', 'باسورد', 'كلمه', 'نسخه', 'تمزيق', 'فك تشفير', 'فك التشفير', 'مجلد', 'خدمه', 'خطا', '5azna', 'khazna', 'malaf', 'malafat', 'mifta7']);
// A question that starts a new task, not a follow-up about the active topic.
const howDoI = safety.words(['how do i', 'how can i', 'how to', 'where do i', 'i want to', 'help me', 'شلون اسوي', 'شلون اقدر', 'كيف اقدر', 'كيف اسوي', 'shlon asawi']);

const invalid = () => { const error = new Error('The previous help topics are invalid. Start a new conversation.'); error.code = 'INVALID_QUESTION'; return error; };
const emptyContext = () => ({ topic: null, seen: [], offer: null, awaiting: null, refused: false });
const createState = context => ({ topic: context.topic, seen: [...context.seen], offer: context.offer, awaiting: context.awaiting, refused: context.refused });
const contextOf = state => ({ topic: state.topic, seen: state.seen.slice(-40), offer: state.offer, awaiting: state.awaiting, refused: Boolean(state.refused) });
// Most recent last, so the latest reply is always seen.at(-1).
const addSeen = (state, key) => { state.seen = [...state.seen.filter(item => item !== key), key].slice(-40); return key; };
const hasSeen = (state, key) => state.seen.includes(key);
const textOf = (value, lang) => (value && (value[lang] || value.en)) || '';

// ---------- context validation ----------
function validateSeenKey(key) {
  const parts = key.split('.');
  if (parts[0] === 'chat') {
    const entry = data.chat.find(item => item.id === parts[1]);
    const index = Number(parts[2]);
    if (!entry || parts.length !== 3 || !Number.isInteger(index) || index < 0 || index >= (entry.en.length)) throw invalid();
    return;
  }
  if (parts[0] === 'line') {
    const entry = lines[parts[1]];
    const index = Number(parts[2]);
    if (!entry || parts.length !== 3 || !Number.isInteger(index) || !Array.isArray(entry.en) || index < 0 || index >= entry.en.length) throw invalid();
    return;
  }
  if (parts.length !== 2) throw invalid();
  const [id, part] = parts;
  if (!knownIds.has(id)) throw invalid();
  if (topics[id]) {
    if (part === 'full') return;
    if (!topics[id].parts || !Object.prototype.hasOwnProperty.call(topics[id].parts, part)) throw invalid();
    return;
  }
  const entry = knowledgeById.get(id);
  if (entry) {
    if (part === 'full' || Object.prototype.hasOwnProperty.call(entry.facets || {}, part)) return;
  }
  if (part !== 'full') throw invalid();
}
function validateContext(value) {
  if (value === undefined || value === null) return emptyContext();
  if (typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const allowed = ['topic', 'seen', 'offer', 'awaiting', 'refused'];
  const keys = Object.keys(value);
  if (keys.some(key => !allowed.includes(key)) || allowed.some(key => !keys.includes(key))) throw invalid();
  if (!(value.topic === null || typeof value.topic === 'string') || !(value.offer === null || typeof value.offer === 'string')) throw invalid();
  if (!Array.isArray(value.seen) || value.seen.length > 40 || value.seen.some(key => typeof key !== 'string')) throw invalid();
  if (!(value.awaiting === null || value.awaiting === 'which_password') || typeof value.refused !== 'boolean') throw invalid();
  if (value.topic !== null && !knownIds.has(value.topic)) throw invalid();
  if (value.offer !== null && (value.topic === null || !topics[value.topic]?.parts?.[value.offer])) throw invalid();
  value.seen.forEach(validateSeenKey);
  return { topic: value.topic, seen: [...value.seen], offer: value.offer, awaiting: value.awaiting, refused: value.refused };
}

// ---------- matching ----------
const fillerPhrases = data.filler.map(item => safety.normalize(item).trim()).filter(Boolean).sort((a, b) => b.split(' ').length - a.split(' ').length);
const cleanEdges = text => text.trim().replace(/^[.+#-]+|[.+#-]+$/g, '').trim().replace(/\s+/g, ' ');
function stripEdgeFiller(text) {
  let out = cleanEdges(text);
  let changed = true;
  while (changed && out) {
    changed = false;
    for (const phrase of fillerPhrases) {
      if (out === phrase) { out = ''; changed = true; break; }
      if (out.startsWith(phrase + ' ')) { out = cleanEdges(out.slice(phrase.length + 1)); changed = true; break; }
      if (out.endsWith(' ' + phrase)) { out = cleanEdges(out.slice(0, -(phrase.length + 1))); changed = true; break; }
    }
  }
  return out;
}
const followupPhrases = Object.entries(data.followups).flatMap(([intent, list]) => list.map(phrase => ({ intent, phrase: cleanEdges(safety.normalize(phrase).trim()) })));
const refusedWhy = safety.words(data.refused.why), refusedPush = safety.words(data.refused.push);
const jokeAgain = new Set(data.joke_again.map(phrase => safety.normalize(phrase).trim()));
function followupIntent(text) {
  const raw = cleanEdges(safety.normalize(text).trim());
  const stripped = stripEdgeFiller(raw);
  const candidates = stripped && stripped !== raw ? [stripped, raw] : [raw];
  for (const candidate of candidates) {
    const hit = followupPhrases.find(item => item.phrase === candidate);
    if (hit) return hit.intent;
  }
  return null;
}
// A refusal is sticky for short pushes ("come on, any other way?"), never for a message that names an app task.
function refusedIntent(text) {
  const whole = followupIntent(text);
  if (whole) return whole;
  const normalized = safety.normalize(text);
  if (appNoun.test(normalized) || normalized.trim().split(' ').length > 8) return null;
  return refusedWhy.test(normalized) ? 'why' : refusedPush.test(normalized) ? 'other' : null;
}
const askPatterns = new Map();
for (const [topicId, config] of Object.entries(topics)) {
  const list = Object.entries(config.asks || {}).map(([part, phrases]) => ({ part, pattern: safety.words(phrases) }));
  askPatterns.set(topicId, list);
}
function matchAsks(topicId, question) {
  const text = safety.normalize(question);
  return askPatterns.get(topicId)?.find(({ pattern }) => pattern.test(text))?.part || null;
}
const chatPatterns = data.chat.map(entry => ({ entry, pattern: safety.words(entry.match) }));
function chatEntry(question) {
  const text = safety.normalize(question);
  const words = text.trim().split(' ').filter(Boolean).length;
  for (const { entry, pattern } of chatPatterns) {
    if (entry.id !== 'crisis' && words > 8) continue;
    if (entry.whole) {
      const raw = cleanEdges(text.trim());
      const stripped = stripEdgeFiller(raw);
      const whole = entry.match.some(phrase => { const normalized = cleanEdges(safety.normalize(phrase).trim()); return normalized === raw || normalized === stripped; });
      if (!whole) continue;
    } else if (!pattern.test(text)) continue;
    if (!['crisis', 'joke'].includes(entry.id) && appNoun.test(text)) continue;
    return entry;
  }
  return null;
}
function matchWhichPassword(question) {
  const text = safety.normalize(question);
  if (safety.words(which.backup).test(text)) return 'backup';
  if (safety.words(which.vault).test(text)) return 'vault';
  return null;
}
const internalsCode = safety.words(data.internals.code);
const internalsAlways = safety.words(data.internals.always);
const internalsDetail = safety.words(data.internals.detail);
const internalsOwn = safety.words(data.internals.own);
const matchesInternalsCode = question => internalsCode.test(safety.normalize(question));

// ---------- variants and lines ----------
function pickVariant(list, prefix, state) {
  const used = state.seen.filter(key => key.startsWith(prefix + '.')).map(key => Number(key.slice(prefix.length + 1)));
  const fresh = list.findIndex((_, i) => !used.includes(i));
  const index = fresh >= 0 ? fresh : used[0]; // all used: the one shown longest ago
  return { index, text: list[index] };
}
function pickLine(name, lang, state) {
  const value = lines[name];
  const list = value[lang] || value.en;
  if (Array.isArray(list)) {
    const chosen = pickVariant(list, `line.${name}`, state);
    addSeen(state, `line.${name}.${chosen.index}`);
    return chosen.text;
  }
  return list;
}
function chatLine(name, lang, state) {
  return { kind: 'chat', lang, answer: pickLine(name, lang, state), guideIds: [], related: [], options: [], action: null, provider: 'local' };
}
function chatReply(question, lang, state, { onlyId } = {}) {
  const again = state.seen.at(-1)?.startsWith('chat.joke.') && jokeAgain.has(stripEdgeFiller(safety.normalize(question)));
  const entry = again ? data.chat.find(item => item.id === 'joke') : chatEntry(question);
  if (!entry || (onlyId && entry.id !== onlyId)) return null;
  const list = entry[lang] || entry.en;
  const chosen = pickVariant(list, `chat.${entry.id}`, state);
  addSeen(state, `chat.${entry.id}.${chosen.index}`);
  state.awaiting = null;
  return { kind: 'chat', lang, answer: chosen.text, guideIds: [], related: [], options: [], action: null, provider: 'local' };
}

// ---------- topic helpers ----------
const topicOf = (id, lang) => { const guide = guideById.get(id); return { id, title: (lang === 'ar' && guide.title_ar) || guide.title }; };
const actionOf = (id, lang) => {
  const guide = guideById.get(id);
  return guide && guide.action ? { page: guide.action.page, section: guide.action.section ?? null, label: (lang === 'ar' && guide.action.label_ar) || guide.action.label } : null;
};
const fullText = (id, lang) => { const guide = guideById.get(id); return guide ? ((lang === 'ar' && guide.text_ar) || guide.text) : ''; };
function unseenOffer(topicId, state, exceptPart) {
  for (const offer of topics[topicId]?.offers || []) {
    if (offer.part === exceptPart || offer.part === state.offer) continue; // never the same offer twice in a row
    if (!hasSeen(state, `${topicId}.${offer.part}`)) return offer;
  }
  return null;
}
function appendOffer(text, topicId, lang, state, givenPart) {
  const offer = unseenOffer(topicId, state, givenPart);
  if (!offer) { state.offer = null; return text; }
  state.offer = offer.part;
  return `${text}\n\n${offer[lang] || offer.en}`;
}
function givePart(topicId, part, lang, state, options = {}) {
  const value = topics[topicId]?.parts?.[part];
  if (!value) return null;
  const text = value[lang] || value.en;
  const before = state.seen.filter(key => key.startsWith(topicId + '.') && !key.endsWith('.full')).length;
  addSeen(state, `${topicId}.${part}`);
  if (state.topic !== topicId) state.offer = null;
  state.topic = topicId; state.awaiting = null;
  let answer = text;
  if (part === 'main' && options.opener) {
    const openers = lines.openers[lang] || lines.openers.en;
    answer = (openers[before % openers.length] || '') + answer;
  }
  if (['main', 'next', 'other'].includes(part)) answer = appendOffer(answer, topicId, lang, state, part);
  else state.offer = null;
  return { kind: 'answer', lang, answer, guideIds: [topicId], related: options.related || [], options: [], action: actionOf(topicId, lang), provider: options.provider || 'local' };
}
function fullReply(topicId, lang, state, { prefixAgain = false } = {}) {
  addSeen(state, `${topicId}.full`);
  state.topic = topicId; state.offer = null; state.awaiting = null;
  const answer = `${prefixAgain ? pickLine('again', lang, state) + '\n\n' : ''}${fullText(topicId, lang)}`;
  return { kind: 'answer', lang, answer, guideIds: [topicId], related: [], options: [], action: actionOf(topicId, lang), provider: 'local' };
}
function fullOrNoMore(topicId, lang, state) {
  if (!hasSeen(state, `${topicId}.full`)) return fullReply(topicId, lang, state, { prefixAgain: true });
  return chatLine('no_more', lang, state);
}

// ---------- layered replies ----------
function crisisReply(question, lang, state) { return chatReply(question, lang, state, { onlyId: 'crisis' }); }
function codeReply(lang, state) {
  const answer = pickLine('no_code', lang, state);
  state.topic = 'no_code'; state.offer = null; state.awaiting = null;
  return { kind: 'answer', lang, answer, guideIds: ['no_code'], related: [], options: [], action: null, provider: 'local' };
}
function internalsReply(question, lang, state) {
  const text = safety.normalize(question);
  if (!internalsAlways.test(text) && !(internalsDetail.test(text) && (internalsOwn.test(text) || state.topic === 'kb_auracrypt_algorithms'))) return null;
  const answer = pickLine('internals', lang, state);
  state.topic = 'kb_auracrypt_algorithms'; state.offer = null; state.awaiting = null;
  return { kind: 'answer', lang, answer, guideIds: ['kb_auracrypt_algorithms'], related: [], options: [], action: null, provider: 'local' };
}
function refusedReply(question, lang, state) {
  if (!state.refused) return null;
  const intent = refusedIntent(question);
  if (intent && intent !== 'no' && intent !== 'done' && intent !== 'next') {
    return { kind: 'refuse', lang, answer: pickLine(intent === 'why' ? 'refused_why' : 'refused_again', lang, state), guideIds: [], related: [], options: [], action: null, provider: 'local' };
  }
  state.refused = false;
  return null;
}
function awaitingReply(question, lang, state) {
  if (state.awaiting !== 'which_password') return null;
  const words = safety.normalize(question).trim().split(' ').filter(Boolean).length;
  if (words > 6) { state.awaiting = null; return null; }
  // Not sure which one: the vault answer also says what a key backup cannot do.
  const target = matchWhichPassword(question) || (safety.words(which.unsure).test(safety.normalize(question)) ? 'vault' : null);
  state.awaiting = null;
  if (target === 'backup') return givePart('vault_password_recovery', 'backup', lang, state, { provider: 'local' });
  if (target === 'vault') return givePart('vault_password_recovery', 'main', lang, state, { opener: true, provider: 'local' });
  return null;
}
function noTopicReply(question, lang, state) {
  if (state.topic !== null) return null;
  const intent = followupIntent(question);
  if (!intent) return null;
  state.topic = null; state.offer = null; state.awaiting = null;
  if (intent === 'yes') return chatLine('what_yes', lang, state);
  if (intent === 'no') return chatLine('declined', lang, state);
  if (intent === 'done') return chatLine('done', lang, state);
  return { kind: 'clarify', lang, answer: pickLine('no_topic', lang, state), guideIds: [], related: [], options: starters.map(id => topicOf(id, lang)), action: null, provider: 'local' };
}
function knowledgeFollowupReply(question, topicId, lang, state) {
  if (!knowledgeById.has(topicId)) return null;
  const intent = followupIntent(question);
  if (!intent) return null;
  if (topicId === 'kb_auracrypt_algorithms' && ['more', 'how', 'simpler'].includes(intent)) {
    const answer = pickLine('internals', lang, state);
    state.topic = topicId; state.offer = null; state.awaiting = null;
    return { kind: 'answer', lang, answer, guideIds: [topicId], related: [], options: [], action: null, provider: 'local' };
  }
  if (intent === 'more') {
    const entry = knowledgeById.get(topicId);
    for (const facet of ['how', 'secure']) {
      if (entry.facets?.[facet] && !hasSeen(state, `${topicId}.${facet}`)) {
        addSeen(state, `${topicId}.${facet}`);
        state.topic = topicId; state.offer = null; state.awaiting = null;
        return { kind: 'answer', lang, answer: entry.facets[facet][lang] || entry.facets[facet].en, guideIds: [topicId], related: [], options: [], action: null, provider: 'local' };
      }
    }
    return chatLine('no_more', lang, state);
  }
  return null;
}
function topicFollowupReply(question, topicId, lang, state) {
  if (!guideById.has(topicId) || knowledgeById.has(topicId)) return null;
  const intent = followupIntent(question);
  if (!intent) return null;
  const config = topics[topicId];
  const parts = config?.parts || {};
  const hasPart = part => Object.prototype.hasOwnProperty.call(parts, part);
  state.topic = topicId; state.awaiting = null;
  if (intent === 'yes') {
    if (state.offer && hasPart(state.offer)) return givePart(topicId, state.offer, lang, state);
    return chatLine('what_yes', lang, state);
  }
  if (intent === 'no') return chatLine('declined', lang, state);
  if (intent === 'done') {
    let answer = pickLine('done', lang, state);
    const offer = unseenOffer(topicId, state, null);
    if (offer) { answer += `\n\n${offer[lang] || offer.en}`; state.offer = offer.part; } else state.offer = null;
    return { kind: 'chat', lang, answer, guideIds: [], related: [], options: [], action: null, provider: 'local' };
  }
  if (intent === 'full') return fullOrNoMore(topicId, lang, state);
  if (intent === 'more') {
    for (const offer of config?.offers || []) {
      if (hasPart(offer.part) && !hasSeen(state, `${topicId}.${offer.part}`)) return givePart(topicId, offer.part, lang, state, { opener: offer.part === 'main' });
    }
    return fullOrNoMore(topicId, lang, state);
  }
  if (intent === 'how') {
    if (hasPart('main') && !hasSeen(state, `${topicId}.main`)) return givePart(topicId, 'main', lang, state, { opener: true });
    return fullOrNoMore(topicId, lang, state);
  }
  if (hasPart(intent) && !hasSeen(state, `${topicId}.${intent}`)) return givePart(topicId, intent, lang, state, { opener: intent === 'main' });
  if (intent === 'why') return chatLine('no_why', lang, state);
  if (intent === 'next') return chatLine('no_next', lang, state);
  if (intent === 'trouble') return chatLine('trouble', lang, state);
  return fullOrNoMore(topicId, lang, state);
}
function asksReply(question, topicId, lang, state, top) {
  if (!topics[topicId]) return null;
  const text = safety.normalize(question);
  if (text.trim().split(' ').filter(Boolean).length > 12) return null;
  const part = matchAsks(topicId, question);
  if (!part) return null;
  const [first] = top || [];
  // "How do I open it" is about this topic; "how do I open a file" names another task.
  if (howDoI.test(text) && appNoun.test(text) && first && first.p >= 0.5 && guideById.has(first.label) && first.label !== topicId) return null;
  return givePart(topicId, part, lang, state, { opener: part === 'main' });
}

// ---------- composing a routed answer ----------
function composeGuideAnswer(reply, question, lang, state) {
  const id = reply.guideIds[0];
  const config = topics[id];
  const asked = matchAsks(id, question);
  const part = asked && config.parts[asked] ? asked : 'main';
  const hadParts = state.seen.some(key => key.startsWith(id + '.'));
  if (part === 'main' && hasSeen(state, `${id}.main`)) {
    addSeen(state, `${id}.full`);
    state.topic = id; state.offer = null; state.awaiting = null;
    const answer = `${pickLine('again', lang, state)}\n\n${fullText(id, lang)}`;
    return { ...reply, answer, related: [], guideIds: [id] };
  }
  const hasPart = Object.prototype.hasOwnProperty.call(config.parts, part);
  const before = state.seen.filter(key => key.startsWith(id + '.') && !key.endsWith('.full')).length;
  addSeen(state, hasPart ? `${id}.${part}` : `${id}.full`);
  if (state.topic !== id) state.offer = null;
  state.topic = id; state.awaiting = null;
  let answer = hasPart ? (config.parts[part][lang] || config.parts[part].en) : fullText(id, lang);
  if (part === 'main' && hasPart) {
    const openers = lines.openers[lang] || lines.openers.en;
    answer = (openers[before % openers.length] || '') + answer;
  }
  if (['main', 'next', 'other'].includes(part) && hasPart) answer = appendOffer(answer, id, lang, state, part);
  else state.offer = null;
  return { ...reply, answer, related: hadParts ? [] : reply.related, guideIds: [id] };
}
function finalizeReply(reply, question, lang, state) {
  if (reply.kind === 'answer') {
    const id = reply.guideIds[0];
    if (!id) { state.topic = null; state.offer = null; state.awaiting = null; return reply; }
    if (id === 'vault_password_recovery') {
      const target = matchWhichPassword(question);
      const excluded = ['open_vault', 'create_standard_vault', 'vault_password_recovery', 'wrong_password'];
      if (!target && !excluded.includes(state.topic)) {
        state.topic = null; state.offer = null; state.awaiting = 'which_password';
        return { kind: 'clarify', lang, answer: textOf(which.ask, lang), guideIds: [], related: [], options: which.options.map(option => ({ id: option.id, title: option[lang] || option.en })), action: null, provider: reply.provider || 'local' };
      }
      if (target === 'backup') return givePart(id, 'backup', lang, state, { related: state.seen.some(key => key.startsWith(id + '.')) ? [] : reply.related, provider: reply.provider });
    }
    if (topics[id]) return composeGuideAnswer(reply, question, lang, state);
    state.topic = id; state.offer = null; state.awaiting = null;
    const entry = knowledgeById.get(id);
    const facet = entry && facetOf(question);
    if (facet && entry.facets?.[facet]) addSeen(state, `${id}.${facet}`);
    return reply;
  }
  if (reply.kind === 'refuse') { state.topic = null; state.offer = null; state.awaiting = null; state.refused = true; return reply; }
  if (reply.kind === 'chat') { state.awaiting = null; return reply; }
  state.topic = null; state.offer = null; state.awaiting = null;
  return reply;
}

module.exports = {
  emptyContext, validateContext, createState, contextOf, addSeen, hasSeen,
  followupIntent, matchAsks, matchWhichPassword, matchesInternalsCode, chatEntry,
  appNoun, howDoI, starters, topics, lines,
  crisisReply, codeReply, internalsReply, refusedReply, awaitingReply, noTopicReply,
  knowledgeFollowupReply, topicFollowupReply, asksReply, composeGuideAnswer, finalizeReply,
  givePart, chatReply, fullReply, topicOf, actionOf,
};
