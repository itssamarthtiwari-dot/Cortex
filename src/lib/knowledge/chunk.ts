export type ChunkOptions = {
  maxChars?: number;
  overlapChars?: number;
};

export const DEFAULT_MAX_CHUNK_CHARS = 800;
export const DEFAULT_OVERLAP_CHARS = 120;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function hardSplit(text: string, maxChars: number): string[] {
  const pieces: string[] = [];
  let remaining = text.trim();
  while (remaining.length > maxChars) {
    let cut = remaining.lastIndexOf(" ", maxChars);
    if (cut < Math.floor(maxChars * 0.5)) cut = maxChars;
    const piece = remaining.slice(0, cut).trim();
    if (piece) pieces.push(piece);
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) pieces.push(remaining);
  return pieces;
}

function overlapTail(text: string, overlapChars: number): string {
  if (overlapChars <= 0) return "";
  if (text.length <= overlapChars) return text.trim();
  const slice = text.slice(-overlapChars);
  // Start the overlap at a word boundary so chunks do not begin mid-word.
  const firstSpace = slice.search(/\s/);
  const tail = firstSpace >= 0 && firstSpace < slice.length - 1 ? slice.slice(firstSpace + 1) : slice;
  return tail.trim();
}

/**
 * Splits text into overlapping chunks sized for retrieval. Paragraph and
 * sentence boundaries are respected where possible; very long runs are
 * hard-split at word boundaries so a chunk never exceeds maxChars (before
 * overlap is prepended).
 */
export function chunkText(raw: string, options: ChunkOptions = {}): string[] {
  const maxChars = clamp(Math.floor(options.maxChars ?? DEFAULT_MAX_CHUNK_CHARS), 120, 4000);
  const overlapChars = clamp(
    Math.floor(options.overlapChars ?? DEFAULT_OVERLAP_CHARS),
    0,
    Math.floor(maxChars / 2),
  );

  const text = raw
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!text) return [];

  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  // 1. Break text into atomic units no longer than maxChars.
  const units: string[] = [];
  for (const paragraph of paragraphs) {
    if (paragraph.length <= maxChars) {
      units.push(paragraph);
      continue;
    }
    const sentences = paragraph
      .split(/(?<=[.!?。！？])\s+|\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
    let current = "";
    for (const sentence of sentences) {
      if (sentence.length > maxChars) {
        if (current) {
          units.push(current);
          current = "";
        }
        units.push(...hardSplit(sentence, maxChars));
        continue;
      }
      const candidate = current ? `${current} ${sentence}` : sentence;
      if (candidate.length <= maxChars) {
        current = candidate;
      } else {
        if (current) units.push(current);
        current = sentence;
      }
    }
    if (current) units.push(current);
  }

  // 2. Merge units into chunks with a small overlap tail for context.
  const chunks: string[] = [];
  let buffer = "";
  for (const unit of units) {
    if (!buffer) {
      buffer = unit;
      continue;
    }
    const candidate = `${buffer}\n\n${unit}`;
    if (candidate.length <= maxChars) {
      buffer = candidate;
    } else {
      chunks.push(buffer);
      const tail = overlapTail(buffer, overlapChars);
      buffer = tail ? `${tail}\n\n${unit}` : unit;
    }
  }
  if (buffer) chunks.push(buffer);

  return chunks;
}
