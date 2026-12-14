import { randomInt } from 'node:crypto';
import fc from 'fast-check';

export async function checkCases(meta, generate, verify) {
  const seed = process.env.FC_SEED === undefined ? randomInt(0, 2147483647) : Number(process.env.FC_SEED);
  if (!Number.isSafeInteger(seed)) throw new Error('invalid FC_SEED');
  console.log(JSON.stringify({ suite: meta.name, seed }));
  let tests = 0;
  await fc.assert(
    fc.asyncProperty(generate, async (sample) => {
      await verify(sample, tests);
      tests++;
    }),
    { seed, numRuns: meta.min_tests, endOnFailure: false },
  );
  return { tests, seed, skips: 0 };
}
