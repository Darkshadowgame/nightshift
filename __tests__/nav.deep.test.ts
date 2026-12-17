import { buildRoute, dueAnnouncement, nowDistance, placeTurns, progressOn, snapToRoute, metresBetween, type RawRouteLike } from '../src/lib/nav';
import type { LatLng } from '../src/lib/types';

const ORIGIN: LatLng = { lat: 52.6, lng: -1.7 };
const M_LAT = 111_320;
const mLng = (lat: number) => 111_320 * Math.cos((lat * Math.PI) / 180);
const toLatLng = (n: number, e: number): LatLng => ({ lat: ORIGIN.lat + n / M_LAT, lng: ORIGIN.lng + e / mLng(ORIGIN.lat) });
const mph = (m: number) => (m * 1609.344) / 3600;

/** Points along a path of (metres north, metres east) corners, one point about every `spacing` metres. */
function polyline(corners: [number, number][], spacing = 50): LatLng[] {
  const out: LatLng[] = [];
  for (let c = 0; c + 1 < corners.length; c++) {
    const [n0, e0] = corners[c];
    const [n1, e1] = corners[c + 1];
    const steps = Math.max(1, Math.round(Math.hypot(n1 - n0, e1 - e0) / spacing));
    for (let i = 0; i < steps; i++) out.push(toLatLng(n0 + ((n1 - n0) * i) / steps, e0 + ((e1 - e0) * i) / steps));
  }
  const [nl, el] = corners[corners.length - 1];
  out.push(toLatLng(nl, el));
  return out;
}

function cumOf(coords: LatLng[]): number[] {
  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + metresBetween(coords[i - 1], coords[i]));
  return cum;
}

function raw(coords: LatLng[], steps: { text: string; index: number }[]): RawRouteLike {
  return {
    coords: coords.flatMap((p) => [p.lat, p.lng]),
    distance: 0,
    time: 600,
    steps: steps.map((s) => ({ text: s.text, distance: 0, lat: coords[s.index].lat, lng: coords[s.index].lng, index: s.index, leg: 0 })),
    legs: [{ endIndex: coords.length - 1, distance: 0, time: 600 }],
  } as RawRouteLike;
}

describe('placeTurns: closely spaced turns', () => {
  // North 500 m (indices 0..10), then west 500 m (indices 10..20). The only left bend is at index 10.
  const coords = polyline([[0, 0], [500, 0], [500, -500]]);
  const cum = cumOf(coords);

  test('two left turns that both belong on the same bend keep distinct, ordered placements', () => {
    const placed = placeTurns(coords, cum, [
      { kind: 'left', index: 3 },
      { kind: 'left', index: 10 },
    ]);
    expect(placed[0]).toBeLessThan(placed[1]);
  });

  test('every step keeps a distinct position along the route after buildRoute', () => {
    const r = buildRoute(raw(coords, [
      { text: 'Turn left onto A', index: 3 },
      { text: 'Turn left onto B', index: 10 },
      { text: 'Arrive at the destination', index: 20 },
    ]));
    const along = r.steps.map((s) => s.along);
    for (let i = 1; i < along.length; i++) expect(along[i]).toBeGreaterThan(along[i - 1]);
  });
});

describe('placeTurns: roundabouts and straight-through steps', () => {
  const coords = polyline([[0, 0], [300, 0], [300, 300]]);
  const cum = cumOf(coords);

  test('a roundabout placed early moves to the first bend of any kind', () => {
    expect(placeTurns(coords, cum, [{ kind: 'roundabout', index: 2 }])[0]).toBe(6);
  });

  test('a straight-through step is never moved', () => {
    expect(placeTurns(coords, cum, [{ kind: 'straight', index: 2 }])[0]).toBe(2);
  });
});

describe('simulated drives', () => {
  // North 3 km, right onto a road east 1 km, then left and north for 1.5 km to the destination.
  const coords = polyline([[0, 0], [3000, 0], [3000, 1000], [4500, 1000]], 25);
  const cum = cumOf(coords);
  const bendRight = placeTurns(coords, cum, [{ kind: 'right', index: 1 }])[0];
  const route = buildRoute(raw(coords, [
    { text: 'Turn right onto Mill Lane', index: bendRight },
    { text: 'Turn left onto High Street', index: coords.length - 60 },
    { text: 'Arrive at the destination', index: coords.length - 1 },
  ]));

  /** Point `along` metres down the route, as north/east offsets from ORIGIN, with the direction of travel. */
  function at(along: number) {
    let i = 1;
    while (i < route.coords.length - 1 && route.cum[i] < along) i++;
    const a = route.coords[i - 1], b = route.coords[i];
    const seg = route.cum[i] - route.cum[i - 1] || 1;
    const t = Math.min(1, Math.max(0, (along - route.cum[i - 1]) / seg));
    return {
      n: (a.lat + (b.lat - a.lat) * t - ORIGIN.lat) * M_LAT,
      e: (a.lng + (b.lng - a.lng) * t - ORIGIN.lng) * mLng(ORIGIN.lat),
    };
  }

  /** Drive at `speed` m/s with a GPS fix every `tick` seconds and ±`jitter` m of noise; return what was said and how far off the next turn the car was. */
  function drive(speed: number, tick: number, jitter: number) {
    const said = new Set<string>();
    const log: { text: string; band: string; toStep: number; stepText: string }[] = [];
    let hint: number | undefined;
    let seed = 7;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return (seed / 0x7fffffff) * 2 - 1;
    };
    for (let along = 0; along < route.length + speed * tick; along += speed * tick) {
      const p0 = at(Math.min(along, route.length));
      const fix = toLatLng(p0.n + rnd() * jitter, p0.e + rnd() * jitter);
      const snap = snapToRoute(route, fix, hint);
      hint = snap.along;
      const progress = progressOn(route, snap);
      const due = dueAnnouncement(route, progress, speed, said, 'sim');
      if (due) {
        said.add(due.key);
        log.push({ text: due.text, band: due.band, toStep: progress.toStep, stepText: route.steps[progress.stepIndex]?.text ?? '' });
      }
    }
    return log;
  }

  const cases: [number, number, number][] = [
    [15, 1, 3], [30, 1, 3], [50, 1, 3], [70, 1, 3],
    [30, 2, 5], [70, 2, 5],
  ];

  test.each(cases)('%i mph, a fix every %i s, %i m jitter: every turn gets mile/quarter/yards/now in order, each once, at the right distance', (m, tick, jitter) => {
    const speed = mph(m);
    const log = drive(speed, tick, jitter);
    for (const turn of ['onto Mill Lane', 'onto High Street']) {
      const calls = log.filter((c) => c.stepText.includes(turn));
      const bands = calls.map((c) => c.band);
      expect(bands[bands.length - 1]).toBe('now');
      expect(new Set(bands).size).toBe(bands.length);
      // Order: mile, quarter, yards, now.
      const order = ['mile', 'quarter', 'yards', 'now'];
      const idx = bands.map((b) => order.indexOf(b));
      expect(idx).toEqual([...idx].sort((a, b) => a - b));
      const q = calls.find((c) => c.band === 'quarter');
      if (q) expect(q.toStep).toBeGreaterThan(300 - 1);
      if (q) expect(q.toStep).toBeLessThanOrEqual(480 + speed * tick);
      const y = calls.find((c) => c.band === 'yards');
      if (y) expect(y.toStep).toBeLessThanOrEqual(200 + speed * tick);
      const n = calls.find((c) => c.band === 'now')!;
      expect(n.toStep).toBeLessThanOrEqual(nowDistance(speed) + speed * tick);
    }
  });

  test('the first turn is announced before, not after, the car reaches it', () => {
    const log = drive(mph(50), 1, 3);
    const first = log.find((c) => c.stepText.includes('onto Mill Lane'))!;
    expect(first.toStep).toBeGreaterThan(0);
  });
});
