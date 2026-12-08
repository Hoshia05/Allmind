export const SOUND_NAMES = Object.freeze([
  "deal",
  "flip",
  "check",
  "call",
  "raise",
  "fold",
  "tick",
  "tickLast",
  "showdown",
  "winChat",
  "winStan",
  "split",
]);

const durations = {
  deal: 0.32,
  flip: 0.23,
  check: 0.22,
  call: 0.29,
  raise: 0.43,
  fold: 0.35,
  tick: 0.085,
  tickLast: 0.13,
  showdown: 1.2,
  winChat: 1.3,
  winStan: 1.1,
  split: 1.0,
};
const cache = new Map();

function randomGenerator() {
  let seed = 0x12345678;
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2147483648 - 1;
  };
}

function addTone(output, rate, start, duration, frequency, amplitude) {
  const first = Math.floor(start * rate);
  const last = Math.min(output.length, Math.floor((start + duration) * rate));
  for (let i = first; i < last; i++) {
    const t = (i - first) / rate;
    const envelope = Math.min(1, t * 150) * Math.exp((-t * 5) / duration);
    const phase = 2 * Math.PI * frequency * t;
    output[i] +=
      amplitude *
      envelope *
      (Math.sin(phase) +
        (frequency * 2 < 7000 ? 0.25 * Math.sin(2 * phase) : 0) +
        (frequency * 3 < 7000 ? 0.1 * Math.sin(3 * phase) : 0));
  }
}

// A filtered noise burst supplies the crisp paper or clay attack.
function addNoise(
  output,
  rate,
  start,
  duration,
  low,
  high,
  amplitude,
  random,
  sweep = false,
) {
  const first = Math.floor(start * rate);
  const last = Math.min(output.length, Math.floor((start + duration) * rate));
  let upper = 0;
  let lower = 0;
  for (let i = first; i < last; i++) {
    const t = (i - first) / rate;
    const progress = t / duration;
    const shift = sweep ? 1 - 0.65 * progress : 1;
    const noise = random();
    upper +=
      (1 -
        Math.exp((-2 * Math.PI * Math.min(high * shift, rate * 0.45)) / rate)) *
      (noise - upper);
    lower +=
      (1 - Math.exp((-2 * Math.PI * low * shift) / rate)) * (noise - lower);
    const envelope =
      Math.min(1, t * 1200) *
      (sweep ? Math.sin(Math.PI * progress) : Math.exp((-t * 5) / duration));
    output[i] += (upper - lower) * envelope * amplitude;
  }
}

function addCard(output, rate, start, random) {
  addNoise(output, rate, start, 0.075, 2000, 5000, 1, random);
  addNoise(output, rate, start, 0.08, 180, 950, 0.35, random);
}

function addChip(output, rate, start, random) {
  const offset = random() * 0.003;
  const pitch = 1 + random() * 0.04;
  const at = Math.max(0, start + offset);
  addNoise(output, rate, at, 0.025, 2200, 6500, 0.65, random);
  for (const frequency of [2600, 3910, 5530]) {
    addTone(output, rate, at, 0.08, frequency * pitch, 0.09);
  }
}

function makeSamples(name, rate) {
  const key = `${name}:${rate}`;
  if (cache.has(key)) return cache.get(key);
  const output = new Float32Array(Math.floor(durations[name] * rate));
  const random = randomGenerator();
  if (name === "deal" || name === "flip") {
    for (const start of name === "deal"
      ? [0, 0.075, 0.15, 0.225]
      : [0, 0.06, 0.12])
      addCard(output, rate, start, random);
  } else if (name === "fold") {
    addNoise(output, rate, 0, 0.32, 1600, 6000, 0.8, random, true);
    addNoise(output, rate, 0, 0.28, 150, 850, 0.3, random, true);
  } else if (name === "call" || name === "raise") {
    const starts =
      name === "call"
        ? [0.005, 0.09, 0.18]
        : [0.005, 0.045, 0.085, 0.125, 0.165, 0.205, 0.245, 0.285];
    for (const start of starts) addChip(output, rate, start, random);
  } else if (name === "check") {
    // Paired wooden knocks: low resonant body and short click.
    for (const start of [0, 0.095]) {
      addTone(output, rate, start, 0.11, 195, 0.7);
      addNoise(output, rate, start, 0.025, 1600, 4700, 0.5, random);
    }
  } else if (name === "tick" || name === "tickLast") {
    addTone(output, rate, 0, durations[name], name === "tick" ? 520 : 660, 1);
  } else if (name === "showdown") {
    // Rising roll resolves into a chord, distinct from either win cue.
    for (let i = 0; i < 10; i++) {
      const start = i * 0.055;
      addNoise(
        output,
        rate,
        start,
        0.05,
        400,
        3000 + i * 220,
        0.12 + i * 0.025,
        random,
      );
      addTone(output, rate, start, 0.05, 160 + i * 28, 0.13);
    }
    for (const frequency of [392, 494, 587])
      addTone(output, rate, 0.55, 0.65, frequency, 0.45);
  } else {
    // Major arpeggio for chat, a playful descending figure for Stan, neutral chord for split.
    const notes =
      name === "winChat"
        ? [
            [0, 523],
            [0.14, 659],
            [0.28, 784],
            [0.44, 1047],
          ]
        : name === "winStan"
          ? [
              [0, 587],
              [0.18, 494],
              [0.36, 523],
            ]
          : [
              [0, 440],
              [0, 554],
              [0, 659],
            ];
    for (const [start, frequency] of notes)
      addTone(
        output,
        rate,
        start,
        name === "split" ? 0.9 : 0.65,
        frequency,
        0.5,
      );
  }
  let peak = 0;
  for (const value of output) peak = Math.max(peak, Math.abs(value));
  const target = name.startsWith("tick") ? 0.3 : 0.4;
  if (peak) for (let i = 0; i < output.length; i++) output[i] *= target / peak;
  cache.set(key, output);
  return output;
}

function build(context, name, volume, active) {
  const data = makeSamples(name, context.sampleRate);
  const buffer = context.createBuffer(1, data.length, context.sampleRate);
  buffer.copyToChannel(data, 0);
  const source = context.createBufferSource();
  const gain = context.createGain();
  source.buffer = buffer;
  gain.gain.value = volume;
  source.connect(gain);
  gain.connect(context.destination);
  if (active) {
    active.add(source);
    source.onended = () => {
      active.delete(source);
      source.disconnect();
      gain.disconnect();
    };
  }
  source.start();
}

export function createPokerSynth({
  AudioContextCtor = globalThis.AudioContext,
} = {}) {
  let context;
  let closed = false;
  const active = new Set();
  function stopAll() {
    for (const source of active) {
      try {
        source.stop();
      } catch {
        /* A source may have already ended. */
      }
    }
    active.clear();
  }
  return {
    async unlock() {
      if (closed) return false;
      context ||= new AudioContextCtor();
      try {
        if (context.state !== "running") await context.resume();
      } catch {
        return false;
      }
      return !closed && context.state === "running";
    },
    play(name, volume = 1) {
      if (closed || !Object.hasOwn(durations, name)) return;
      context ||= new AudioContextCtor();
      if (context.state !== "running") {
        try {
          Promise.resolve(context.resume()).catch(() => {});
        } catch {
          /* Resume may fail when autoplay is blocked or the context is closed. */
        }
        return;
      }
      build(
        context,
        name,
        Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 0)),
        active,
      );
    },
    stopAll,
    close() {
      if (closed) return;
      stopAll();
      closed = true;
      if (context) return context.close();
    },
  };
}

export async function renderSound(
  name,
  {
    sampleRate = 44100,
    OfflineAudioContextCtor = globalThis.OfflineAudioContext,
  } = {},
) {
  if (!Object.hasOwn(durations, name)) return new Float32Array(0);
  const context = new OfflineAudioContextCtor(
    1,
    Math.floor(durations[name] * sampleRate),
    sampleRate,
  );
  build(context, name, 1);
  return (await context.startRendering()).getChannelData(0);
}
