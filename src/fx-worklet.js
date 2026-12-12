// BunPad audio processors (run on the audio thread)
//  - bunpad-autotune: YIN pitch detection + snap to a key/scale + delay-line pitch shifter
//  - bunpad-crusher:  bit depth + sample-rate reduction (lo-fi / bitcrush)

const SCALES = {
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  major:     [0, 2, 4, 5, 7, 9, 11],
  minor:     [0, 2, 3, 5, 7, 8, 10],
  pentatonic:[0, 3, 5, 7, 10]          // minor pentatonic: very "autotune rap" sounding
};

class AutoTuneProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.sr = sampleRate;
    this.ds = 2;
    this.fs = this.sr / this.ds;
    this.win = 1024;
    this.det = new Float32Array(this.win);
    this.frame = new Float32Array(this.win);
    this.detPos = 0;
    this.hop = 192;
    this.hopCount = 0;
    this.lp1 = 0; this.lp2 = 0; this.accN = 0;
    this.lpA = 1 - Math.exp(-2 * Math.PI * 1100 / this.sr);   // focus detection on voice fundamentals
    this.minLag = Math.floor(this.fs / 1000);
    this.maxLag = Math.floor(this.fs / 70);
    this.diff = new Float32Array(this.maxLag + 2);

    this.size = 16384;
    this.buf = [new Float32Array(this.size), new Float32Array(this.size)];
    this.w = 0;
    this.grain = Math.round(this.sr * 0.03);
    this.phase = 0;
    this.ratio = 1;
    this.target = 1;
    this.hold = 0;

    // settings (changed from the app)
    this.key = 0;              // 0 = C ... 11 = B
    this.scale = SCALES.chromatic;
    this.strength = 1;         // 0..1
    this.setSpeed(0.9);
    const apply = (d) => {
      if (d.key != null) this.key = ((d.key | 0) % 12 + 12) % 12;
      if (d.scale && SCALES[d.scale]) this.scale = SCALES[d.scale];
      if (d.strength != null) this.strength = Math.max(0, Math.min(1, d.strength));
      if (d.speed != null) this.setSpeed(d.speed);
    };
    this.port.onmessage = (e) => apply(e.data || {});
    if (options && options.processorOptions) apply(options.processorOptions);
  }

  // speed 1 = instant robotic snap, 0 = slow natural glide
  setSpeed(s) {
    const ms = 1 + (1 - Math.max(0, Math.min(1, s))) * 60;
    this.smooth = 1 - Math.exp(-1 / (this.sr * ms / 1000));
  }

  detect() {
    const N = this.win, x = this.frame;
    for (let i = 0; i < N; i++) x[i] = this.det[(this.detPos + i) % N];
    let e = 0;
    for (let i = 0; i < N; i++) e += x[i] * x[i];
    if (e / N < 2e-6) return 0;
    const maxLag = this.maxLag, half = N - maxLag, d = this.diff;
    let run = 0;
    for (let tau = 1; tau <= maxLag; tau++) {
      let s = 0;
      for (let i = 0; i < half; i++) { const v = x[i] - x[i + tau]; s += v * v; }
      run += s;
      d[tau] = run > 0 ? s * tau / run : 1;
    }
    let best = -1, bestVal = 1;
    for (let tau = this.minLag; tau < maxLag; tau++) {
      if (d[tau] < 0.25) {                       // first clear dip
        while (tau + 1 < maxLag && d[tau + 1] < d[tau]) tau++;
        best = tau; break;
      }
      if (d[tau] < bestVal) { bestVal = d[tau]; best = tau; }
    }
    if (best < 0 || d[best] > 0.45) return 0;   // too noisy to trust
    const a = d[best - 1], b = d[best], c = d[best + 1];
    const den = a - 2 * b + c;
    const t = den !== 0 ? best + 0.5 * (a - c) / den : best;
    return this.fs / t;
  }

  nearestInScale(midi) {
    let best = midi, bestDist = 99;
    const base = Math.floor(midi) - 13;
    for (let n = base; n <= base + 26; n++) {
      const pc = ((n - this.key) % 12 + 12) % 12;
      if (!this.scale.includes(pc)) continue;
      const dist = Math.abs(n - midi);
      if (dist < bestDist) { bestDist = dist; best = n; }
    }
    return best;
  }

  update() {
    const f = this.detect();
    if (f > 0) {
      const midi = 69 + 12 * Math.log2(f / 440);
      const snapped = this.nearestInScale(midi);
      const r = Math.pow(2, (snapped - midi) * this.strength / 12);
      this.target = Math.min(1.26, Math.max(0.79, r));
      this.hold = 8;
    } else if (this.hold > 0) this.hold--;
    else this.target = 1;
  }

  read(ch, delay) {
    let p = this.w - delay;
    while (p < 0) p += this.size;
    const i = Math.floor(p), fr = p - i, b = this.buf[ch];
    return b[i % this.size] * (1 - fr) + b[(i + 1) % this.size] * fr;
  }

  process(inputs, outputs) {
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length) return true;
    const n = inp[0].length, L = inp[0], R = inp[1] || inp[0], g = this.grain;
    for (let i = 0; i < n; i++) {
      // 2-pole lowpass then downsample for the detector
      this.lp1 += ((L[i] + R[i]) * 0.5 - this.lp1) * this.lpA;
      this.lp2 += (this.lp1 - this.lp2) * this.lpA;
      if (++this.accN === this.ds) {
        this.accN = 0;
        this.det[this.detPos] = this.lp2;
        this.detPos = (this.detPos + 1) % this.win;
        if (++this.hopCount >= this.hop) { this.hopCount = 0; this.update(); }
      }
      this.ratio += (this.target - this.ratio) * this.smooth;
      this.buf[0][this.w] = L[i];
      this.buf[1][this.w] = R[i];
      this.phase += (1 - this.ratio) / g;
      if (this.phase >= 1) this.phase -= 1;
      if (this.phase < 0) this.phase += 1;
      const p1 = this.phase, p2 = (p1 + 0.5) % 1;
      const s1 = Math.sin(Math.PI * p1), s2 = Math.sin(Math.PI * p2);
      const g1 = s1 * s1, g2 = s2 * s2, d1 = p1 * g + 2, d2 = p2 * g + 2;
      for (let c = 0; c < out.length; c++) {
        const ch = c > 1 ? 1 : c;
        out[c][i] = this.read(ch, d1) * g1 + this.read(ch, d2) * g2;
      }
      this.w = (this.w + 1) % this.size;
    }
    return true;
  }
}

class CrusherProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'bits', defaultValue: 8, minValue: 1, maxValue: 16, automationRate: 'k-rate' },
      { name: 'down', defaultValue: 4, minValue: 1, maxValue: 40, automationRate: 'k-rate' }
    ];
  }
  constructor() { super(); this.hold = [0, 0]; this.count = 0; }
  process(inputs, outputs, params) {
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length) return true;
    const levels = Math.pow(2, params.bits[0] - 1), down = Math.max(1, Math.round(params.down[0]));
    for (let i = 0; i < inp[0].length; i++) {
      if (this.count++ % down === 0) {
        for (let c = 0; c < out.length; c++) {
          const x = (inp[c] || inp[0])[i];
          this.hold[c > 1 ? 1 : c] = Math.round(x * levels) / levels;
        }
      }
      for (let c = 0; c < out.length; c++) out[c][i] = this.hold[c > 1 ? 1 : c];
    }
    return true;
  }
}

registerProcessor('bunpad-autotune', AutoTuneProcessor);
registerProcessor('bunpad-crusher', CrusherProcessor);
