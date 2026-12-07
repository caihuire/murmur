import { describe, test } from 'vitest';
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

function warmedSim(count: number): FlockSimulation {
  const sim = new FlockSimulation(3500);
  sim.setCount(count);
  for (let i = 0; i < 30; i++) {
    sim.step(1 / 60, audio, 1.0, 'fade');
  }
  return sim;
}

describe('FlockSimulation.step() performance', () => {
  test('1,500 birds step (target < 4 ms/frame)', async ({ bench }) => {
    const sim = warmedSim(1500);
    await bench('1,500 birds step', () => {
      sim.step(1 / 60, audio, 1.0, 'fade');
    }).run();
  });

  test('3,500 birds step (target < 10 ms/frame)', async ({ bench }) => {
    const sim = warmedSim(3500);
    await bench('3,500 birds step', () => {
      sim.step(1 / 60, audio, 1.0, 'fade');
    }).run();
  });
});
