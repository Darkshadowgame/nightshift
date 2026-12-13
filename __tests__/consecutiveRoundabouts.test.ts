import { buildRoute, dueAnnouncement, progressOn, snapToRoute, type RawRouteLike } from '../src/lib/nav';

/** A straight road north, a point every 10 m, with two roundabouts close together (like a retail park). */
const M_PER_DEG = 111_194.9;
function road(length: number, steps: [number, string][]): RawRouteLike {
  const coords: number[] = [];
  for (let d = 0; d <= length; d += 10) coords.push(52 + d / M_PER_DEG, -1.7);
  const at = (d: number) => ({ lat: 52 + d / M_PER_DEG, lng: -1.7, index: d / 10 });
  const all = [[0, 'Head north'] as [number, string], ...steps, [length, 'Arrive at your destination'] as [number, string]];
  return {
    coords,
    distance: length,
    time: length / 13,
    steps: all.map(([d, text], i) => ({ text, distance: (all[i + 1]?.[0] ?? length) - d, leg: 0, ...at(d) })),
    legs: [{ endIndex: length / 10, distance: length, time: length / 13 }],
  };
}

/** Drive it at 13 m/s (about 30 mph), one fix a second, as drive.tsx does, and record what is said and shown. */
function drive(raw: RawRouteLike) {
  const route = buildRoute(raw, ['Finish']);
  const said = new Set<string>();
  const log: { along: number; shown: string; spoken: string }[] = [];
  let hint: number | undefined;
  for (let d = 0; d < route.length; d += 13) {
    const p = { lat: 52 + d / M_PER_DEG, lng: -1.7 };
    const snap = snapToRoute(route, p, hint, 0);
    hint = snap.along;
    const progress = progressOn(route, snap);
    const due = dueAnnouncement(route, progress, 13, said, 'g1');
    if (due) said.add(due.key);
    log.push({ along: Math.round(snap.along), shown: route.steps[progress.stepIndex]?.text ?? '', spoken: due?.text ?? '' });
  }
  return log;
}

describe('two roundabouts close together', () => {
  const log = drive(road(1200, [[400, 'At the roundabout, take the 2nd exit onto A5'], [520, 'At the roundabout, take the 1st exit onto B4']]));

  test('nothing is said about the second roundabout until the first is behind you', () => {
    for (const l of log.filter((x) => x.spoken)) {
      const aboutSecond = /first exit|1st exit/i.test(l.spoken);
      if (aboutSecond) expect(l.along).toBeGreaterThan(400 + 30);
    }
  });
  test('what is said is about the instruction on the screen', () => {
    for (const l of log.filter((x) => x.spoken && !/then/.test(x.spoken))) {
      const shownExit = /(\w+) exit/i.exec(l.shown)?.[1]?.toLowerCase();
      const wordOf: Record<string, string> = { '1st': 'first', '2nd': 'second' };
      const spokenExit = /(first|second) exit/i.exec(l.spoken)?.[1]?.toLowerCase();
      if (shownExit && spokenExit) expect(spokenExit).toBe(wordOf[shownExit] ?? shownExit);
    }
  });
  test('the first roundabout stays on the screen while you go round it', () => {
    const during = log.filter((x) => x.along > 400 && x.along <= 430);
    expect(during.length).toBeGreaterThan(0);
    for (const l of during) expect(l.shown).toMatch(/2nd exit/);
  });
});
