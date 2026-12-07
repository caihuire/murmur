import { bench, describe } from 'vitest';
import type { AudioFrame } from '../../../shared/types.ts';
import { FlockSimulation } from '../flock.ts';

const audio: AudioFrame = {
  bass: 0.72,
  mid: 0.58,
  high: 0.44,
  energy: 0.68,
  beat: 0.85,
  isSilent: false,
  captureEpochMs: 0,
};

describe('FlockSimulation.step() performance', () => {
  const sim1500 = new FlockSimulation(3500);
  sim1500.setCount(1500);
  for (let i = 0; i < 30; i++) {
    sim1500.step(1 / 60, audio, 1.0, 'fade');
  }

  bench('1,500 birds step (target < 4 ms/frame)', () => {
    sim1500.step(1 / 60, audio, 1.0, 'fade');
  });

  const sim3500 = new FlockSimulation(3500);
  sim3500.setCount(3500);
  for (let i = 0; i < 30; i++) {
    sim3500.step(1 / 60, audio, 1.0, 'fade');
  }

  bench('3,500 birds step (target < 10 ms/frame)', () => {
    sim3500.step(1 / 60, audio, 1.0, 'fade');
  });
});
