// Sets: catalog products sold together at one price, in JMD cents. Each piece keeps its own stock; a set is never
// dearer than its pieces bought apart (a sale on them carries over). Changing a set is a commit.
export const BUNDLES = Object.freeze([
  { id: 'catastrophe-set', name: 'Catastrophe Set', era: 'catastrophe', parts: ['catastrophe-zip-hoodie', 'catastrophe-sweatpants'], priceCents: 1800000 },
  { id: 'reflection-set', name: 'Reflection Set', era: 'reflection', parts: ['reflection-track-jacket', 'reflection-track-pants'], priceCents: 1800000 },
]);
