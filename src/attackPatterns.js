const PATTERNS = ['boneRain', 'gasterBlaster', 'blueGravity'];

function createRng(seed) {
  let value = seed >>> 0;
  return function rng() {
    value += 0x6d2b79f5;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randRange(rng, min, max) {
  return min + rng() * (max - min);
}

function randInt(rng, min, max) {
  return Math.floor(randRange(rng, min, max + 1));
}

function generateSeed() {
  return Math.floor(Math.random() * 0xffffffff);
}

function pickPattern() {
  return PATTERNS[Math.floor(Math.random() * PATTERNS.length)];
}

function nextDelayMs() {
  return randInt(Math.random, 5000, 8000);
}

function generatePatternPayload(pattern, seed) {
  const rng = createRng(seed);

  if (pattern === 'boneRain') {
    const bones = Array.from({ length: randInt(rng, 8, 12) }, (_, index) => {
      const vertical = rng() > 0.5;
      return {
        x: randRange(rng, 10, 284),
        y: -60 - index * 18,
        delay: index * 300,
        width: vertical ? 6 : 40,
        height: vertical ? 40 : 6,
        speed: randRange(rng, 150, 190)
      };
    });

    return { pattern, seed, duration: 4200, bones };
  }

  if (pattern === 'gasterBlaster') {
    const laserY = randRange(rng, 58, 242);
    const laserX = randRange(rng, 58, 242);
    const horizontalSide = rng() > 0.5 ? 'left' : 'right';
    return {
      pattern,
      seed,
      warningMs: 1500,
      fireMs: 1000,
      laserThickness: 34,
      beams: [
        { side: horizontalSide, axis: 'horizontal', laserY },
        { side: 'top', axis: 'vertical', laserX },
        { side: 'bottom', axis: 'vertical', laserX }
      ]
    };
  }

  const platforms = Array.from({ length: 3 }, (_, index) => ({
    x: randRange(rng, 20, 216),
    y: 310 + index * 96,
    width: 64,
    height: 8,
    speed: randRange(rng, 70, 95)
  }));

  return { pattern: 'blueGravity', seed, duration: 5000, gravity: 360, platforms };
}

module.exports = {
  PATTERNS,
  createRng,
  generateSeed,
  pickPattern,
  nextDelayMs,
  generatePatternPayload
};
