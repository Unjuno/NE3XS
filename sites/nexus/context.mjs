// Only complete question/selected-answer pairs are inherited. No sibling replies.
const encoder = new TextEncoder();
const bytes = (text) => encoder.encode(text).length;
const limit = 32768;
function clip(text, budget) {
  if (bytes(text) <= budget) return text;
  let result = "",
    remaining = budget - bytes("…");
  for (const ch of text) {
    remaining -= bytes(ch);
    if (remaining < 0) break;
    result += ch;
  }
  return result + "…";
}
export function windowFor(previous, question, answer, trimmed = false) {
  const entries = [...previous, question, answer];
  const pairs = Array.from({ length: entries.length / 2 }, (_, index) => index);
  const pairSize = (i) => bytes(entries[i * 2]) + bytes(entries[i * 2 + 1]);
  let size = pairs.reduce((sum, i) => sum + pairSize(i), 0);
  while (pairs.length > 2 && (pairs.length > 16 || size > limit)) {
    size -= pairSize(pairs.splice(1, 1)[0]);
    trimmed = true;
  }
  const items = pairs.flatMap((i) => entries.slice(i * 2, i * 2 + 2));
  // For unusually long endpoint pairs, share space fairly, retaining short texts intact.
  if (size > limit) {
    trimmed = true;
    let room = limit;
    const order = items
      .map((_, i) => i)
      .sort((a, b) => bytes(items[a]) - bytes(items[b]));
    for (const [pos, i] of order.entries()) {
      items[i] = clip(items[i], Math.floor(room / (items.length - pos)));
      room -= bytes(items[i]);
    }
  }
  return { items, pairs, trimmed };
}
