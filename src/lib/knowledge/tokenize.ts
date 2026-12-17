const STOPWORDS = new Set([
  "a", "about", "after", "again", "all", "also", "am", "an", "and", "any", "are", "as", "at",
  "be", "because", "been", "before", "being", "between", "both", "but", "by",
  "can", "could", "did", "do", "does", "doing", "done", "down", "during",
  "each", "few", "for", "from", "further", "had", "has", "have", "having", "he", "her", "here",
  "hers", "herself", "him", "himself", "his", "how",
  "i", "if", "in", "into", "is", "it", "its", "itself", "just",
  "me", "more", "most", "my", "myself", "no", "nor", "not", "now",
  "of", "off", "on", "once", "only", "or", "other", "our", "ours", "ourselves", "out", "over", "own",
  "please", "same", "she", "should", "so", "some", "such",
  "than", "that", "the", "their", "theirs", "them", "themselves", "then", "there", "these", "they",
  "this", "those", "through", "to", "too", "under", "until", "up", "very",
  "was", "we", "were", "what", "when", "where", "which", "while", "who", "whom", "why", "will",
  "with", "would", "you", "your", "yours", "yourself", "yourselves",
  "hello", "hi", "hey", "thanks", "thank",
]);

export function normalizeForSearch(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}

/**
 * Splits text into lowercase word tokens, dropping stop words and
 * single-character tokens. Works for any Unicode script; the stop-word list
 * only affects English filler words.
 */
export function tokenize(text: string): string[] {
  // \p{M} keeps combining marks (Devanagari matras, Arabic harakat, …) attached.
  const matches = normalizeForSearch(text).match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
  const tokens: string[] = [];
  for (const raw of matches) {
    if (raw.length < 2) continue;
    if (STOPWORDS.has(raw)) continue;
    tokens.push(raw);
  }
  return tokens;
}
