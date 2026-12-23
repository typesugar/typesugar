// One request per question, nothing cached on our side (what 7.1's own objects keep still counts).
module.exports = (b) => { b.cache = { has: () => false, get() {}, set() {} }; return { ask: (_b, _k, _gen, sync) => sync() }; };
