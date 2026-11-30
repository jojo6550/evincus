// Sets: catalog products sold together at one price, in JMD cents. Each piece keeps its own stock; a set is never
// dearer than its pieces bought apart (a sale on them carries over). `images` are the set's own photos in its era's img
// folder; without them it shows its pieces' photos. Changing a set is a commit.
export const BUNDLES = Object.freeze([
  { id: 'catastrophe-set', name: 'Catastrophe Set', era: 'catastrophe', parts: ['catastrophe-zip-hoodie', 'catastrophe-sweatpants'], priceCents: 1800000,
    images: ['catastrophe-set-black-front.jpg', 'catastrophe-set-black-back.jpg', 'catastrophe-set-brown-front.jpg', 'catastrophe-set-brown-back.jpg'] },
  { id: 'reflection-set', name: 'Reflection Set', era: 'reflection', parts: ['reflection-track-jacket', 'reflection-track-pants'], priceCents: 1800000,
    images: ['reflection-set-black.jpg', 'reflection-set-red.jpg', 'reflection-set-dark-gray.jpg'] },
]);
