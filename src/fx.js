/* BunPad effects: one effect chain per output device. Every sound goes through it,
   so toggling an effect changes sounds that are already playing too. */
'use strict';

const FX_DEFS = [
  { id: 'earrape',   label: 'Earrape',     icon: '💥', color: '#ff8fa8' },
  { id: 'travis',    label: 'Travis',      icon: '🌵', color: '#ffd59e', hint: 'Autotune + smooth reverb + a touch of echo' },
  { id: 'autotune',  label: 'Autotune',    icon: '🎤', color: '#c3a8ff', hint: 'Key, scale and strength are in Settings → Effects' },
  { id: 'echo',      label: 'Echo',        icon: '🌀', color: '#a8d4ff' },
  { id: 'reverb',    label: 'Reverb',      icon: '🏛️', color: '#9ee8d0' },
  { id: 'cave',      label: 'Cave',        icon: '🦇', color: '#b0a3c9' },
  { id: 'eightd',    label: '8D',          icon: '🎧', color: '#9ee3f5', hint: 'The sound circles around your head' },
  { id: 'slowed',    label: 'Slowed + Reverb', icon: '🌙', color: '#c3a8ff', group: 'rate', rate: 0.82 },
  { id: 'nightcore', label: 'Nightcore',   icon: '⚡', color: '#ffd59e', group: 'rate', rate: 1.28 },
  { id: 'chipmunk',  label: 'Chipmunk',    icon: '🐿️', color: '#ffb7a8', group: 'rate', rate: 1.45 },
  { id: 'demon',     label: 'Demon',       icon: '👹', color: '#e2a8ff', group: 'rate', rate: 0.72 },
  { id: 'robot',     label: 'Robot',       icon: '🤖', color: '#9ee3f5' },
  { id: 'alien',     label: 'Alien',       icon: '👽', color: '#b8f5a8' },
  { id: 'underwater',label: 'Underwater',  icon: '🫧', color: '#8ec5ff' },
  { id: 'megaphone', label: 'Megaphone',   icon: '📢', color: '#ffcf8a' },
  { id: 'radio',     label: 'Radio',       icon: '📻', color: '#d8f59e' },
  { id: 'lofi',      label: 'Lo-fi',       icon: '📼', color: '#f5c6a8' },
  { id: 'bitcrush',  label: 'Bitcrush',    icon: '👾', color: '#a8ffd8' },
  { id: 'vibrato',   label: 'Vibrato',     icon: '〰️', color: '#ffb3d9' },
  { id: 'chorus',    label: 'Chorus',      icon: '👯', color: '#e2a8ff' },
  { id: 'bass',      label: 'Bass boost',  icon: '🔊', color: '#f5a8ff' }
];
const fxRate = (active) => { const d = FX_DEFS.find(x => x.rate && active.has(x.id)); return d ? d.rate : 1; };

function makeImpulse(ctx, seconds, decay, dark, predelay = 0) {
  const rate = ctx.sampleRate, len = Math.floor(rate * seconds), pre = Math.floor(rate * predelay);
  const buf = ctx.createBuffer(2, len + pre, rate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      lp += ((Math.random() * 2 - 1) - lp) * dark;
      d[i + pre] = lp * Math.pow(1 - t, decay) * (i < rate * 0.006 ? i / (rate * 0.006) : 1);
    }
  }
  return buf;
}

function curve(fn, n = 4096) {
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) c[i] = fn((i / (n - 1)) * 2 - 1);
  return c;
}

class FxChain {
  constructor(ctx, autotuneSettings) {
    this.ctx = ctx;
    this.input = ctx.createGain();
    this.output = ctx.createGain();
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -2; this.limiter.knee.value = 0; this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.002; this.limiter.release.value = 0.12;
    this.output.connect(ctx.destination);
    this.mods = {};
    this.active = new Set();
    this.atSettings = autotuneSettings || {};
    this.build();
    ctx._bpWorklets = ctx._bpWorklets || ctx.audioWorklet.addModule('fx-worklet.js');   // once per context
    this.ready = ctx._bpWorklets
      .then(() => { this.buildWorklets(); this.apply(this.active); })
      .catch((e) => console.warn('worklets unavailable', e));
    this.apply(this.active);
  }

  gain(v) { const g = this.ctx.createGain(); g.gain.value = v; return g; }
  biquad(type, freq, q, gain) { const b = this.ctx.createBiquadFilter(); b.type = type; b.frequency.value = freq; if (q != null) b.Q.value = q; if (gain != null) b.gain.value = gain; return b; }
  osc(freq, type = 'sine') { const o = this.ctx.createOscillator(); o.type = type; o.frequency.value = freq; o.start(); return o; }
  series(...nodes) { for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]); return { in: nodes[0], out: nodes[nodes.length - 1] }; }

  // delay line whose time wobbles: vibrato / chorus / underwater building block
  modDelay(base, depth, rate) {
    const d = this.ctx.createDelay(0.2); d.delayTime.value = base;
    const lfo = this.osc(rate), amt = this.gain(depth);
    lfo.connect(amt).connect(d.delayTime);
    return d;
  }

  // dry + wet in parallel
  parallel(dryLevel, wetChain, wetLevel) {
    const inp = this.gain(1), out = this.gain(1);
    inp.connect(this.gain(dryLevel)).connect(out);
    inp.connect(wetChain.in); wetChain.out.connect(this.gain(wetLevel)).connect(out);
    return { in: inp, out };
  }

  echo(time, fb, wet, tone) {
    const del = this.ctx.createDelay(2), fbG = this.gain(fb), lp = this.biquad('lowpass', tone, 0.5);
    del.delayTime.value = time;
    del.connect(lp).connect(fbG).connect(del);
    return this.parallel(1, { in: del, out: del }, wet);
  }

  reverb(ir, wet, dry) {
    const conv = this.ctx.createConvolver(); conv.buffer = ir;
    return this.parallel(dry, { in: conv, out: conv }, wet);
  }

  build() {
    const ctx = this.ctx, m = this.mods;

    { // Earrape: huge gain into a hard clipper + extra bass
      const sh = ctx.createWaveShaper(); sh.curve = curve(x => Math.max(-1, Math.min(1, x * 1.4)));
      m.earrape = this.series(this.gain(28), sh, this.biquad('lowshelf', 120, null, 9), this.gain(0.75));
    }
    m.bass = this.series(this.gain(0.8), this.biquad('lowshelf', 110, null, 14), this.gain(1));
    { // Radio / phone
      const sh = ctx.createWaveShaper(); sh.curve = curve(x => Math.tanh(x * 3) / Math.tanh(3));
      m.radio = this.series(this.gain(1), this.biquad('highpass', 450, 0.8), this.biquad('lowpass', 3000, 0.8), sh, this.gain(1.3));
    }
    { // Megaphone: narrow, shouty, crunchy
      const sh = ctx.createWaveShaper(); sh.curve = curve(x => Math.tanh(x * 6) / Math.tanh(6));
      m.megaphone = this.series(this.gain(1.2), this.biquad('highpass', 700, 0.9), this.biquad('peaking', 1800, 1.2, 10), this.biquad('lowpass', 3800, 0.9), sh, this.gain(0.9));
    }
    { // Robot: ring modulator
      const inp = this.gain(1), ring = this.gain(0), out = this.gain(1.8);
      this.osc(60).connect(ring.gain);
      inp.connect(ring).connect(out);
      m.robot = { in: inp, out };
    }
    { // Alien: fast wobble + ring mod blend
      const inp = this.gain(1), out = this.gain(1);
      const ring = this.gain(0); this.osc(420).connect(ring.gain);
      const vib = this.modDelay(0.006, 0.003, 9);
      inp.connect(vib); vib.connect(this.gain(0.75)).connect(out);
      vib.connect(ring); ring.connect(this.gain(0.9)).connect(out);
      m.alien = { in: inp, out };
    }
    { // Underwater: muffled + slow wobble
      const vib = this.modDelay(0.012, 0.004, 1.3);
      m.underwater = this.series(this.gain(1.3), this.biquad('lowpass', 520, 1.2), vib, this.biquad('lowpass', 900, 0.6), this.gain(1.2));
    }
    m.vibrato = this.series(this.gain(1), this.modDelay(0.008, 0.0035, 6), this.gain(1));
    { // Chorus: three wobbly copies around the dry sound
      const inp = this.gain(1), out = this.gain(0.8);
      inp.connect(out);
      [[0.018, 0.004, 0.9], [0.024, 0.005, 1.3], [0.03, 0.003, 0.6]].forEach(([b, d, r]) => {
        const md = this.modDelay(b, d, r); inp.connect(md); md.connect(this.gain(0.45)).connect(out);
      });
      m.chorus = { in: inp, out };
    }
    { // 8D: sound circles around your head (HRTF panner moving on a circle)
      const p = ctx.createPanner();
      p.panningModel = 'HRTF'; p.distanceModel = 'inverse'; p.refDistance = 1;
      p.positionY.value = 0;
      const sinO = this.osc(0.13);
      const cosO = ctx.createOscillator(); cosO.setPeriodicWave(ctx.createPeriodicWave(new Float32Array([0, 1]), new Float32Array([0, 0]))); cosO.frequency.value = 0.13; cosO.start();
      p.positionX.value = 0; p.positionZ.value = 0;
      sinO.connect(this.gain(2)).connect(p.positionX);
      cosO.connect(this.gain(2)).connect(p.positionZ);
      m.eightd = this.series(this.gain(1.6), p, this.gain(1));
    }
    m.nightcoreTone = this.series(this.gain(1), this.biquad('highshelf', 5000, null, 4), this.biquad('lowshelf', 120, null, 3), this.gain(0.9));
    m.lofiTone = this.series(this.gain(1), this.biquad('highpass', 120, 0.7), this.biquad('lowpass', 3600, 0.7), this.modDelay(0.01, 0.0012, 0.6), this.gain(1.1));

    m.echo   = this.echo(0.3, 0.45, 0.5, 5000);
    m.echoT  = this.echo(0.24, 0.12, 0.14, 2800);          // Travis: just a hint
    m.echoC  = this.echo(0.42, 0.35, 0.35, 2200);          // Cave
    m.reverb  = this.reverb(makeImpulse(ctx, 2.6, 3, 0.55), 0.55, 0.9);
    m.reverbT = this.reverb(makeImpulse(ctx, 3.2, 2.6, 0.22, 0.02), 0.5, 0.9);   // Travis: smooth + dark
    m.reverbC = this.reverb(makeImpulse(ctx, 6.5, 1.8, 0.3, 0.04), 0.85, 0.7);   // Cave: huge
    m.reverbS = this.reverb(makeImpulse(ctx, 4.5, 2.2, 0.25, 0.03), 0.75, 0.75); // Slowed + reverb
  }

  buildWorklets() {
    const at = new AudioWorkletNode(this.ctx, 'bunpad-autotune', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: this.atMessage() });
    this.autotuneNode = at;
    this.mods.autotune = this.series(at, this.gain(1.3));   // the pitch shifter loses a little level
    this.sendAutotune();
    const crush = (bits, down) => {
      const n = new AudioWorkletNode(this.ctx, 'bunpad-crusher', { outputChannelCount: [2] });
      n.parameters.get('bits').value = bits; n.parameters.get('down').value = down;
      return n;
    };
    this.mods.bitcrush = this.series(crush(5, 7), this.gain(0.9));
    this.mods.lofiCrush = this.series(crush(10, 2), this.gain(1));
  }

  setAutotune(s) { this.atSettings = { ...this.atSettings, ...s }; this.sendAutotune(); }
  atMessage() {
    const s = this.atSettings, t = this.active.has('travis');
    return { key: s.key ?? 0, scale: s.scale || 'chromatic', strength: t ? 1 : (s.strength ?? 1), speed: t ? 1 : (s.speed ?? 0.9) };
  }
  sendAutotune() { if (this.autotuneNode) this.autotuneNode.port.postMessage(this.atMessage()); }

  // rewire: input -> [active effects in a fixed order] -> (limiter) -> output
  apply(active) {
    this.active = new Set(active);
    const a = this.active, m = this.mods, has = (k) => a.has(k);
    const order = [
      (has('autotune') || has('travis')) && m.autotune,
      has('robot') && m.robot,
      has('alien') && m.alien,
      has('radio') && m.radio,
      has('megaphone') && m.megaphone,
      has('underwater') && m.underwater,
      has('lofi') && m.lofiTone,
      has('lofi') && m.lofiCrush,
      has('bitcrush') && m.bitcrush,
      has('vibrato') && m.vibrato,
      has('chorus') && m.chorus,
      has('nightcore') && m.nightcoreTone,
      has('bass') && m.bass,
      has('earrape') && m.earrape,
      has('eightd') && m.eightd,
      has('cave') ? m.echoC : has('echo') ? m.echo : has('travis') ? m.echoT : null,
      has('cave') ? m.reverbC : has('travis') ? m.reverbT : has('slowed') ? m.reverbS : has('reverb') ? m.reverb : null
    ].filter(Boolean);

    try { this.input.disconnect(); } catch {}
    try { this.limiter.disconnect(); } catch {}
    for (const k in m) { try { m[k].out.disconnect(); } catch {} }

    let node = this.input;
    for (const mod of order) { node.connect(mod.in); node = mod.out; }
    if (order.length) { node.connect(this.limiter); this.limiter.connect(this.output); }
    else node.connect(this.output);
    this.sendAutotune();
  }

  close() { try { this.ctx.close(); } catch {} }
}
