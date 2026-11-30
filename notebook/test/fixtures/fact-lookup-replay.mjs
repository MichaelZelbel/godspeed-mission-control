import assert from 'node:assert/strict';
import {Session} from 'node:inspector/promises';
import {fact, factCounts, claims, lookup, lookupCount, valueFor} from './fact-lookup-workload.mjs';

async function replay() {
  let activeLookup;
  const guardTraversal = (prototype, method, limit = 0) => {
    const original = prototype[method];
    prototype[method] = function (...args) {
      if (activeLookup && (!limit || this.length > limit)) {
        assert.fail(`${activeLookup}: scanned a collection via ${String(method)}`);
      }
      return Reflect.apply(original, this, args);
    };
  };
  const iteratorPrototype = Object.getPrototypeOf(new Map().keys());
  for (const method of ['entries', 'values', 'keys', 'forEach', Symbol.iterator]) guardTraversal(Map.prototype, method);
  guardTraversal(iteratorPrototype, 'next');
  // Native searches can visit every element without executing any JavaScript per element.
  for (const method of ['indexOf', 'lastIndexOf', 'includes', 'find', 'findIndex', 'findLast', 'findLastIndex',
    'some', 'every', 'forEach', 'map', 'filter', 'flatMap', 'reduce', 'reduceRight']) {
    guardTraversal(Array.prototype, method, 16);
  }

  const inspector = new Session();
  inspector.connect();
  try {
    await inspector.post('Profiler.enable');
    await inspector.post('Profiler.startPreciseCoverage', {callCount: true, detailed: true});
    await checkLookups(inspector, match);
  } finally {
    inspector.disconnect();
  }

  function match(index, item, context) {
    activeLookup = context;
    try {
      return index.match(item);
    } finally {
      activeLookup = undefined;
    }
  }
}

async function checkLookups(inspector, match) {
  // Load the matcher and its helpers after starting coverage so even functions called during
  // initialization retain precise block counts. Each snapshot resets the counters.
  const matcherUrl = new URL('../../core/same-thing.mjs', import.meta.url).href;
  const repoUrl = new URL('../../../', import.meta.url).href;
  const {sameIndex: replayIndex} = await import(matcherUrl);
  const takeCoverage = () => inspector.post('Profiler.takePreciseCoverage');
  const blockPeak = ({result}) => {
    let peak = 0;
    let matcherRan = false;
    for (const {url, functions} of result) {
      if (!url.startsWith(repoUrl) || url === import.meta.url) continue;
      for (const {ranges} of functions) {
        for (const {count} of ranges) {
          peak = Math.max(peak, count);
          if (url === matcherUrl && count > 0) matcherRan = true;
        }
      }
    }
    assert.ok(matcherRan, 'The profiler must report matcher execution');
    return peak;
  };

  let probes = 0;
  let candidateReads = 0;
  const observe = index => {
    for (const {facts, values, kinds} of [index.known, index.suggested]) {
      for (const map of [facts, values, kinds]) {
        const get = map.get;
        map.get = key => {
          probes++;
          const entry = get.call(map, key);
          if (!Array.isArray(entry)) return entry;
          return new Proxy(entry, {
            get(target, property, receiver) {
              if (typeof property === 'string' && /^(0|[1-9][0-9]*)$/.test(property)) candidateReads++;
              return Reflect.get(target, property, receiver);
            },
          });
        };
      }
    }
    return index;
  };

  const peaks = [];
  for (const size of factCounts) {
    const index = observe(replayIndex({claims: claims(size)}));
    await takeCoverage();

    let peak = 0;
    let peakBlockCount = 0;
    for (let query = 0; query < lookupCount; query++) {
      const item = lookup(query);
      probes = 0;
      candidateReads = 0;
      const result = match(index, item, `${size} facts, lookup ${query}`);
      const blockCount = blockPeak(await takeCoverage());
      const work = probes + candidateReads;
      const number = query * 7;
      const context = `${size} facts, lookup ${query} (${work} work units)`;
      const hit = number < size;
      const exact = number % 50 === query % 50;
      if (hit) {
        assert.equal(result?.reason, 'known_fact', context);
        assert.equal(result.how, exact ? 'same' : 'related', context);
        assert.equal(result.thing.record.value, valueFor(number), context);
      } else {
        assert.equal(result, null, context);
      }
      const limit = !hit ? 4 : exact ? 1 : 3;
      assert.ok(work <= limit, `${context}: expected at most ${limit} work units`);
      assert.ok(blockCount > 0 && blockCount <= 16,
        `${context}: busiest lookup block ran ${blockCount} times, expected 1 to 16`);
      peak = Math.max(peak, work);
      peakBlockCount = Math.max(peakBlockCount, blockCount);
    }
    console.log(`${size} facts: peak lookup work ${peak}, peak executions of a lookup block ${peakBlockCount}`);
    peaks.push({work: peak, blocks: peakBlockCount});
  }
  const date = fact('2041-06-15', 'Agreed pension start date');
  const storedDate = fact(date.payload.value, 'Agreed retirement date');
  const calibration = observe(replayIndex({claims: [storedDate.payload]}));
  candidateReads = 0;
  const knownHit = match(calibration, date, 'Related date on the known shelf');
  assert.equal(knownHit?.reason, 'known_fact');
  assert.equal(knownHit.how, 'related');
  assert.equal(candidateReads, 1, 'A known related date must read one candidate');
  const suggested = replayIndex({});
  suggested.remember(storedDate);
  observe(suggested);
  candidateReads = 0;
  const suggestedHit = match(suggested, date, 'Related date on the suggested shelf');
  assert.equal(suggestedHit?.reason, 'already_suggested');
  assert.equal(suggestedHit.how, 'related');
  assert.equal(candidateReads, 1, 'A suggested related date must read one candidate');

  const [smallPeak, largePeak] = peaks;
  assert.ok(largePeak.work <= smallPeak.work, `Peak lookup work grew from ${smallPeak.work} to ${largePeak.work}`);
  assert.ok(largePeak.blocks <= smallPeak.blocks, `Peak block executions grew from ${smallPeak.blocks} to ${largePeak.blocks}`);
}

await replay();
