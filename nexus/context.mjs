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

// A tier belongs to the new branch. Pin indices address complete exchanges.
export const levels = [
  { name: "Standard", count: 16, bytes: 32768, cost: 0 },
  { name: "Extended", count: 32, bytes: 65536, cost: 3 },
  { name: "Ultra", count: 64, bytes: 131072, cost: 8 },
];
export function planContext(turns, pins, tier) {
  const choose = ({ count, bytes: cap }) => {
    const last = turns.length - 1,
      fixed = new Set(pins);
    if (
      pins.length !== fixed.size ||
      pins.some((i) => !Number.isInteger(i) || i < 0 || i > last)
    )
      return null;
    const mandatory = new Set([0, ...pins, last]);
    if (mandatory.size > count) return null;
    const sizes = turns.map(
      ([question, answer]) => bytes(question) + bytes(answer),
    );
    let space = cap;
    for (const i of fixed) space -= sizes[i];
    const flexible = [...mandatory]
      .filter((i) => !fixed.has(i))
      .flatMap((i) => turns[i].map((text, j) => ({ text, i, j })));
    if (
      space < flexible.reduce((sum, x) => sum + Math.min(6, bytes(x.text)), 0)
    )
      return null;
    const texts = turns.map((t) => [...t]);
    let clipped = false;
    flexible.sort((a, b) => bytes(a.text) - bytes(b.text));
    flexible.forEach(({ text, i, j }, k) => {
      const value = clip(text, Math.floor(space / (flexible.length - k)));
      clipped ||= text !== value;
      texts[i][j] = value;
      space -= bytes(value);
    });
    for (let i = last - 1; i > 0 && mandatory.size < count; i--) {
      if (mandatory.has(i)) continue;
      if (sizes[i] > space) break;
      mandatory.add(i);
      space -= sizes[i];
    }
    const indices = [...mandatory].sort((a, b) => a - b);
    return {
      indices,
      items: indices.flatMap((i) => texts[i]),
      clipped,
      used: cap - space,
    };
  };
  const shown = choose(levels[tier]);
  if (!shown) return null;
  // Preserve omitted full pairs up to Ultra, without duplicating already visible text.
  const archive = choose(levels[2]);
  const stored = [...new Set([...archive.indices, ...shown.indices])].sort(
    (a, b) => a - b,
  );
  const extra = [];
  for (const [pos, i] of stored.entries()) {
    const n = shown.indices.indexOf(i);
    const intact =
      n >= 0 && turns[i].every((text, j) => text === shown.items[n * 2 + j]);
    if (!intact) extra.push({ pos, i });
  }
  return {
    ...shown,
    extra,
    stored,
    storedPins: pins.map((i) => stored.indexOf(i)),
    visiblePins: pins.map((i) => shown.indices.indexOf(i)),
    trimmed: shown.clipped || shown.indices.length < turns.length,
  };
}
