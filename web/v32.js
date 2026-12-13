/* Browser challenger. Load the float32 weights only when selected. */
(function (root) {
  "use strict";
  const clip = x => Math.min(1, Math.max(-1, x));
  const H = 384;
  class Challenger {
    constructor(buffer, math) {
      this.math = math;
      const weights = new Float32Array(buffer);
      let offset = 0;
      const take = n => { const a = weights.subarray(offset, offset + n); offset += n; return a; };
      const linear = (input, output) => {
        const w = take(input * output), b = take(output);
        return (x, count) => math.linear(x, count, input, w, b, output);
      };
      const norm = () => {
        const w = take(H), b = take(H);
        return (x, count) => math.layerNorm(x, count, H, w, b);
      };
      this.seat1 = linear(12, 64);
      this.seat2 = linear(64, 64);
      this.project = linear(408, H);
      this.blocks = Array.from({length: 4}, () => [norm(), linear(H, H), linear(H, H)]);
      this.norm = norm();
      this.heads = Array.from({length: 2}, () => [linear(H, 192), linear(192, 6)]);
      this.adapter = [linear(H, 64), linear(64, H)];
      if (offset !== weights.length) throw new Error("V32 weight count mismatch");
    }

    values(states) {
      const B = states.length;
      if (!B) return [];
      const seats = new Float32Array(B * 6 * 12);
      const inputs = new Float32Array(B * 408);
      states.forEach((s, i) => {
        const me = s.scores[0], total = me + s.pot, final = s.trigger >= 0;
        const high = Math.max(...s.scores.slice(1, s.n));
        for (let k = 0; k < s.n; k++) {
          const sc = s.scores[k], diff = total - sc;
          seats.set([1, k === 0, s.entered[k], s.trigger === k, final && k < s.final_rem,
            sc / 10000, (10000 - sc) / 10000, (sc - me) / 10000, diff / 10000,
            clip(diff / 500), diff === 0, diff > 0], (i * 6 + k) * 12);
        }
        const offset = i * 408 + 384;
        inputs.set([s.bonus, s.entered[0], s.pot / 10000, Math.sqrt(s.pot / 10000),
          clip((s.pot - 1000) / 500), s.entered[0] || s.pot >= 1000, total / 10000,
          clip((total - 10000) / 500), total >= 10000, (total - high) / 10000,
          total === high, final, s.final_rem / 5], offset);
        inputs[offset + 13 + s.ndice - 1] = 1;
        inputs[offset + 19 + s.n - 2] = 1;
      });
      const { silu } = this.math;
      const encoded = this.seat2(silu(this.seat1(seats, B * 6)), B * 6);
      states.forEach((s, i) => inputs.set(encoded.subarray(i * H, i * H + s.n * 64), i * 408));
      const h = this.project(inputs, B);
      for (const [norm, first, second] of this.blocks) {
        const update = second(silu(first(norm(h, B), B)), B);
        for (let j = 0; j < h.length; j++) h[j] += update[j];
      }
      const z = this.norm(h, B);
      if (states.some(s => s.n >= 5)) {
        const [down, up] = this.adapter;
        const adjustment = up(silu(down(z, B)), B);
        states.forEach((s, i) => {
          if (s.n >= 5) for (let j = i * H; j < (i + 1) * H; j++) z[j] += adjustment[j];
        });
      }
      return states.map((s, i) => {
        const [first, second] = this.heads[Number(s.trigger >= 0)];
        const logits = Array.from(second(silu(first(z.subarray(i * H, (i + 1) * H), 1)), 1).subarray(0, s.n));
        const max = Math.max(...logits);
        const exps = logits.map(x => Math.exp(x - max));
        const sum = exps.reduce((a, b) => a + b, 0);
        return exps.map(x => x / sum);
      });
    }
  }

  root.V32Web = {
    Challenger,
    persona: { id: "v32", name: "Siv", title: "The Socialite", strength: 5, accent: "#2799a0",
      kind: "value", source: "v32_siv_77500", model: "V32 · 77,500 updates",
      blurb: "Siv always brings an extra chair. This silver fox loves a full table and keeps an eye on every score.",
      style: "Specializes in five- and six-player games" }
  };
})(globalThis);
