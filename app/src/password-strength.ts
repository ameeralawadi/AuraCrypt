export type PasswordRating = {
  level: "empty" | "weak" | "fair" | "strong";
  label: "Not rated" | "Weak" | "Fair" | "Strong";
  score: 0 | 1 | 2 | 3;
};

export type PasswordFeedback = {
  rating: PasswordRating;
  message: string;
  guidance: string;
};

const ratings: Record<PasswordRating["level"], PasswordRating> = {
  empty: { level: "empty", label: "Not rated", score: 0 },
  weak: { level: "weak", label: "Weak", score: 1 },
  fair: { level: "fair", label: "Fair", score: 2 },
  strong: { level: "strong", label: "Strong", score: 3 },
};
const commonWords = [
  "password", "passwd", "qwerty", "qwertz", "azerty", "letmein", "welcome",
  "admin", "administrator", "iloveyou", "changeme", "login", "default",
  "secret", "monkey", "dragon", "football", "baseball", "princess",
  "sunshine", "trustnoone", "master", "hello", "auracrypt", "summer", "winter",
];
const knownPhrases = ["correcthorsebatterystaple", "letmein", "iloveyou", "opensesame"];
const sequences = [
  "0123456789", "1234567890", "abcdefghijklmnopqrstuvwxyz",
  "qwertyuiopasdfghjklzxcvbnm", "azertyuiop", "qwertzuiop",
].flatMap((sequence) => [sequence, Array.from(sequence).reverse().join("")]);

function feedback(level: PasswordRating["level"], message: string, guidance: string): PasswordFeedback {
  return { rating: { ...ratings[level] }, message, guidance };
}

function hasCommonPattern(normalized: string): boolean {
  const letters = normalized.replace(/[^\p{L}]/gu, "");
  if (knownPhrases.includes(letters)) return true;
  // Substitution preserves positions, so decorations can be checked against the
  // original normalized text. A common word inside a longer phrase is not enough.
  const folded = normalized.replace(/[@4]/g, "a").replace(/0/g, "o")
    .replace(/3/g, "e").replace(/[$5]/g, "s").replace(/[1!|]/g, "i")
    .replace(/7/g, "t");
  if (knownPhrases.includes(folded.replace(/[^\p{L}]/gu, ""))) return true;
  return commonWords.some((word) => {
    const index = folded.indexOf(word);
    return index >= 0 && !/\p{L}/u.test(normalized.slice(0, index) + normalized.slice(index + word.length));
  });
}

function hasRepeatedPattern(characters: string[]): boolean {
  if (characters.length >= 4 && new Set(characters).size <= 3) return true;
  // Fixed-size periods keep this linear even for pasted, very long Unicode text.
  // Recognize repeated units with small cosmetic additions as well as exact repeats.
  for (let period = 1; period <= 8 && period * 2 <= characters.length; period++) {
    let matches = 0;
    for (let index = period; index < characters.length; index++) {
      if (characters[index] === characters[index % period]) matches++;
    }
    const compared = characters.length - period;
    if (matches === compared || (characters.length >= period * 3 && matches / compared >= 0.9)) return true;
  }
  let longest = 1, run = 1;
  for (let index = 1; index < characters.length; index++) {
    run = characters[index] === characters[index - 1] ? run + 1 : 1;
    longest = Math.max(longest, run);
  }
  return longest >= 4 && longest >= characters.length / 2;
}

function hasSequence(compact: string, letterOrNumberCount: number): boolean {
  if (compact.length < 4) return false;
  return sequences.some((sequence) => {
    let previous = -1, run = 0, longest = 0;
    for (const character of compact) {
      const position = sequence.indexOf(character);
      run = position >= 0 ? (previous >= 0 && position === previous + 1 ? run + 1 : 1) : 0;
      previous = position;
      longest = Math.max(longest, run);
    }
    return longest >= 4 && longest >= letterOrNumberCount * 0.6;
  });
}

// Local pattern guidance only: not an entropy estimate, breach check or acceptance
// rule. Normalization is for analysis only; callers retain the exact input. Never
// log, retain or send the supplied password from this helper.
export function passwordFeedback(value: string): PasswordFeedback {
  if (!value) return feedback("empty", "Choose a password used only here.", "Several unrelated words can be easier to remember.");
  const normalized = value.normalize("NFKC").toLowerCase();
  const characters = Array.from(value);
  const normalizedCharacters = Array.from(normalized);
  let start = 0, end = normalizedCharacters.length;
  while (start < end && !/[\p{L}\p{N}]/u.test(normalizedCharacters[start])) start++;
  while (end > start && !/[\p{L}\p{N}]/u.test(normalizedCharacters[end - 1])) end--;
  const core = normalizedCharacters.slice(start, end);
  const words = normalized.match(/[\p{L}\p{N}]+/gu) || [];
  const distinctWords = new Set(words).size;
  const compact = normalized.replace(/[^a-z0-9]/g, "");

  if (hasCommonPattern(normalized))
    return feedback("weak", "Common password pattern.", "Replace it with unrelated words; extra digits or symbols add little here.");
  if (hasRepeatedPattern(normalizedCharacters) || (core.length > 0 && hasRepeatedPattern(core)) ||
      (words.length >= 2 && distinctWords <= words.length / 2))
    return feedback("weak", "Repeated characters or words are predictable.", "Add different, unrelated words instead of repeating a pattern.");
  const letterOrNumberCount = words.reduce((total, word) => total + Array.from(word).length, 0);
  if (hasSequence(compact, letterOrNumberCount))
    return feedback("weak", "Alphabet, number or keyboard sequence detected.", "Use unrelated words or a generated password instead.");
  if (characters.length < 8)
    return feedback("weak", "Very short passwords are easier to guess.", "Make it longer, for example with several unrelated words.");

  const unique = new Set(normalizedCharacters).size;
  const phrase = words.length >= 4 && distinctWords >= 4 && characters.length >= 20;
  if (characters.length >= 16 && unique >= 8) {
    return phrase
      ? feedback("strong", "Good length with several different words.", "Choose words unrelated to each other and to you; avoid familiar quotations.")
      : feedback("strong", "Good length; no obvious pattern found.", "Keep it unique. A generated password or unrelated words can help.");
  }
  return feedback("fair", "A useful start; more length would help.", "Add another unrelated word rather than a predictable ending.");
}

// Preserve the existing rating-only API for callers that do not need the advice.
export function passwordStrength(value: string): PasswordRating {
  return passwordFeedback(value).rating;
}
