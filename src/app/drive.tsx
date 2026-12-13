import * as Location from 'expo-location';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, AppState, Platform, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  chime,
  navDirectionsAvailable,
  route as fetchRoute,
  speak,
  stopSpeaking,
  supportsAlternatives,
  voices as installedVoices,
  type RawRouteOption,
  type Voice,
} from '../../modules/nav-directions';
import { DriveMap, type DriveMapStop } from '../components/DriveMap';
import { GroupChip, GroupSheet } from '../components/GroupChip';
import { useStartGroupDrive } from '../components/GroupDrive';
import type { GroupDot } from '../components/GroupMarker';
import { demoMembers, isStale, shouldPostPosition, type SentPosition } from '../lib/groupLive';
import { useGroupDrive, useGroupPoll } from '../lib/groupDriveStore';
import { DEMO_ROAD_CREDIT, demoRoadTo } from '../data/demoRoads';
import { demoJunctionAt, withDemoJunctions } from '../data/demoLanes';
import { RoutePreview } from '../components/RoutePreview';
import { useDriveRep } from '../components/Rep';
import { LANES_FROM_M, LANES_LOOKUP_M, lanesAtJunction, matchLanes, parseTurnLanes, type LaneStrip } from '../lib/lanes';
import { useMapAppearance } from '../lib/mapAppearance';
import { photoUri } from '../lib/photos';
import { autoStartAllowed, autoStartDue, secondsLeft } from '../lib/autoStart';
import { defaultChoice, routeCards, troubleLines, type RouteOption } from '../lib/routeChoice';
import { spokenAfter, spokenInstruction } from '../lib/speech';
import { MAP_STYLE_LABELS, type MapStyleChoice } from '../lib/sun';
import { compactCredit } from '../lib/mapCredit';
import {
  AlertPill,
  CompassGlyph,
  DriveBanner,
  DriveBar,
  IconPickerSheet,
  MapButton,
  RecentreGlyph,
  ReportButton,
  NavIconChoices,
  SpeakerGlyph,
  SubLine,
} from '../components/DriveHud';
import { openDirections } from '../components/NavLaunch';
import { ReportAlert, ReportGrid, StillTherePrompt, UndoBar } from '../components/RoadReportControls';
import { Button, ChoiceGroup, DsText, EmptyState, Icon, ListRow, Sheet, SwitchRow } from '../components/ds';
import { VoicePicker } from '../components/VoicePicker';
import { appNow, clockOffset, realNowMs } from '../lib/appClock';
import { cameraIndex } from '../lib/cameraData';
import { CAMERA_CREDIT } from '../lib/cameras';
import { canCheckIn } from '../lib/events';
import { buzz } from '../lib/feel';
import { DEMO_NIGHT, demoDayTag } from '../lib/glossary';
import {
  arrivedByRoute,
  bannerFor,
  cameraHeading,
  canPan,
  isMoving,
  liveSpeed,
  nameLookupDue,
  navIconOf,
  overLimit,
  recentreDue,
  roadOnRoute,
  shownLimit,
  straightRoute,
  tripSummary,
  type MapOrientation,
} from '../lib/driveView';
import { compassHeading, driveFocus, pickHeading, smoothHeading } from '../lib/heading';
import { fetchRoads } from '../lib/roadLookup';
import { cellOf, LOOKUP_MIN_MS, lookupDue, OSM_CREDIT, pickWay, remember, roadInfo, type OsmWay, type RoadInfo } from '../lib/speedLimit';
import { currentPosition, streetAt } from '../lib/location';
import { useNavLiveActivity } from '../lib/liveActivity';
import { fixFromLocation, startNavBackground, stopNavBackground } from '../lib/navBackground';
import {
  activeLimit,
  ARROWS,
  buildRoute,
  cameraAnnouncement,
  camerasAhead,
  camerasOnRoute,
  checkOffRoute,
  dueAnnouncement,
  etaClock,
  formatDistance,
  formatDuration,
  isOver,
  metresBetween,
  mphOf,
  ON_ROUTE,
  pointAlong,
  progressOn,
  reachedStop,
  routeBox,
  routePoints,
  secondsBetween,
  routeAhead,
  snapToRoute,
  spokenDistance,
  stopAlongs,
  zoneAverageMph,
  ZONE_END_ANNOUNCEMENT,
  zonesOnRoute,
  zoneStartAnnouncement,
  zoneStatus,
  type Fix,
  type Limit,
  type NavRoute,
  type OffRouteState,
  type Progress,
  type RouteCamera,
  type RouteZone,
  type ZoneRun,
} from '../lib/nav';
import { planForEvent, planForPlace, planForSpot, targetFromParams, type NavPlan } from '../lib/navPlan';
import {
  alertText,
  closureAhead,
  detourCandidates,
  dropViaArrivals,
  reportAlertDue,
  reportsOnRoute,
  routeAvoids,
  ROAD_CLOSED_SPOKEN,
  ROAD_CLOSED_WARNING,
  ROAD_RULES,
  stillTherePrompt,
  VIA_REACHED_METRES,
  withVias,
  type RoadReport,
  type RoadReportKind,
  type RoadVote,
  type RouteReport,
  type Via,
} from '../lib/roadReports';
import { useRoadReports, useRoads } from '../lib/roadStore';
import { advanceRun, NEW_RUN, runExpired, driveMiles, simulatedRun, type DriveRun } from '../lib/spots';
import { useStore } from '../lib/store';
import { autoVoiceId, speechRate } from '../lib/voices';
import type { LatLng } from '../lib/types';
import type { GroupMember } from '../lib/groupLive';
import type { NavTarget } from '../lib/navPlan';
import { COLOR, RADII, SPACING, themedStyles } from '../theme';

/**
 * The driving view: turn-by-turn directions through an event's stops, a
 * drive's checkpoints or to one place. Full screen, dark, big text, voice,
 * and as little to touch as possible while moving.
 *
 * Safety (docs/SPEC.md, "Driving view"): foreground only, GPS stops when you
 * leave the screen or the app; your speed is shown live against a camera or
 * zone limit and never stored, scored or ranked; cameras are speed-limit
 * information only.
 *
 * Road reports (docs/SPEC.md, "Road reports"): REPORT then what, undo for 5 s;
 * reports ahead on the route are said and shown; "Still there?" after passing
 * one, gone after 8 s. This is the only screen that asks for police reports
 * ("Police / speed check", context 'driving'). Closures on the route are
 * driven round where MapKit finds a way that stays 100 m clear.
 */
export default function DriveScreen() {
  const params = useLocalSearchParams();
  const store = useStore();
  const [plan] = useState<NavPlan | null>(() => {
    const t = targetFromParams(params as Record<string, string | string[] | undefined>);
    if (!t) return null;
    if (t.kind === 'place') return planForPlace(t.name, { lat: t.lat, lng: t.lng });
    if (t.kind === 'spot') {
      const spot = store.spots.find((s) => s.id === t.id);
      return spot ? planForSpot(spot) : null;
    }
    const ev = store.events.find((e) => e.id === t.id);
    return ev ? planForEvent(ev, store.me, store.crews, appNow()) : null;
  });

  if (!plan) {
    // A bad or old link: the header's back (to Tonight with no history) and one way on. Never a dead end.
    return (
      <View style={[st.screen, { paddingHorizontal: SPACING.screen }]}>
        <BackHeader />
        <EmptyState
          glyph="destination"
          title="Nothing to navigate to"
          body="The meet point isn't shown to you yet, or the meet has gone."
          action={{ label: "See tonight's meets", onPress: () => router.replace('/') }}
        />
      </View>
    );
  }
  // The demo drives the route for you, so testers on the web preview see the driving view too (WP-E).
  if (Platform.OS !== 'ios' || !navDirectionsAvailable) return store.backend === 'local' ? <DriveSession plan={plan} /> : <NeedsApp plan={plan} />;
  return <DriveSession plan={plan} />;
}

/**
 * The driving view has no header of its own (it's full screen); its not-found and "needs the app"
 * pages show the header, so they get the root layout's one back button (4.2): back, or Tonight
 * when there's nothing behind (backFallback.ts).
 */
function BackHeader() {
  return (
    <Stack.Screen
      options={{
        headerShown: true,
        title: '',
        headerStyle: { backgroundColor: COLOR.surface.bg },
        headerShadowVisible: false,
      }}
    />
  );
}

/** Web preview and builds without the native module: say so, and offer other apps. */
function NeedsApp({ plan }: { plan: NavPlan }) {
  const to = plan.stops[0].at;
  return (
    <View style={[st.screen, { paddingTop: SPACING.lg, paddingHorizontal: SPACING.screen, gap: SPACING.md }]}>
      <BackHeader />
      <DsText v="eyebrow" tone="action">
        Navigation
      </DsText>
      <DsText v="titleLg" accessibilityRole="header">
        Turn by turn needs the iPhone app
      </DsText>
      <DsText v="secondary">
        {Platform.OS === 'web'
          ? 'The web preview has no directions or voice. Open Slipstream on the iPhone, or use another app for now.'
          : 'This install is older than the navigation update. Install the latest IPA, or use another app for now.'}
        {plan.driveId ? " Other apps don't count a drive: back on the drive's page, Start the drive does." : ''}
      </DsText>
      <DsText v="title">{plan.title}</DsText>
      <Button block label="Apple Maps" size="lg" onPress={() => openDirections('apple', to)} />
      <Button block label="Google Maps" tier="secondary" onPress={() => openDirections('google', to)} />
      <Button block label="Waze" tier="secondary" onPress={() => openDirections('waze', to)} />
    </View>
  );
}

interface Active {
  route: NavRoute;
  /** For each leg, which stop it ends at (-1: a detour point round a closure). */
  legStops: number[];
  /** Bumped on every new route, so announcements are said once per route. */
  gen: number;
  cameras: RouteCamera[];
  zones: RouteZone[];
  stopAlong: number[];
}

interface Hud {
  /** The route this progress was measured on (Active.gen): a new route makes older progress stale. */
  gen: number;
  progress: Progress;
  ahead: RouteCamera[];
  zone: { zone: RouteZone; inside: boolean; average: number | null } | null;
  limit: Limit | null;
  over: boolean;
}

function DriveSession({ plan }: { plan: NavPlan }) {
  // Keep the screen on while driving. On web the wake lock can refuse or not be ready yet: never an error on screen.
  useEffect(() => {
    activateKeepAwakeAsync('drive').catch(() => undefined);
    return () => {
      Promise.resolve()
        .then(() => deactivateKeepAwake('drive'))
        .catch(() => undefined);
    };
  }, []);
  const insets = useSafeAreaInsets();
  const store = useStore();
  const { settings, setSettings } = store;
  const stops = plan.stops;
  /** No Apple directions in this build (the web preview): straight lines between the points, driven for you. */
  const noDirections = Platform.OS !== 'ios' || !navDirectionsAvailable;
  // The demo's simulated drive; signed in, the server judges real fixes only.
  const simulate = store.backend === 'local' && (settings.simulateGps || noDirections);
  const simulateRef = useRef(simulate);
  simulateRef.current = simulate;
  const cameraAlerts = settings.navCameraAlerts !== false;
  /** Road reports (Waze-style, the owner's decision 6): on unless turned off in this view's ··· menu. */
  const reportsOn = settings.roadReports !== false;
  const [menuOpen, setMenuOpen] = useState(false);

  const [phase, setPhase] = useState<'locating' | 'routing' | 'preview' | 'driving' | 'arrived' | 'error'>('locating');
  /**
   * The route preview before you start: Apple's options (up to three on build 15, else one), and
   * the one you picked (null: the default, the quickest without a closure).
   */
  const [preview, setPreview] = useState<{ options: RouteOption[]; legStops: number[] } | null>(null);
  const previewRef = useRef(preview);
  previewRef.current = preview;
  const [chosen, setChosen] = useState<number | null>(null);
  /** One route: Start counts down from 5 and starts by itself, until anything on the preview is touched. */
  const [autoFrom, setAutoFrom] = useState<number | null>(null);
  /** Allowed to count down, waiting for the route to be drawn (Review 18: never while it's still loading). */
  const autoArmed = useRef(false);
  const screenReader = useRef(false);
  useEffect(() => {
    // The web can't tell (react-native-web always answers yes): there, treat it as off.
    if (Platform.OS === 'web') return;
    AccessibilityInfo.isScreenReaderEnabled()
      .then((on) => (screenReader.current = on))
      .catch(() => undefined);
  }, []);
  const [legsDone, setLegsDone] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [active, setActive] = useState<Active | null>(null);
  const [fix, setFix] = useState<Fix | null>(null);
  const [hud, setHud] = useState<Hud | null>(null);
  const [next, setNext] = useState(0);
  const [muted, setMuted] = useState(settings.navVoice === false);
  const [checkInAt, setCheckInAt] = useState<number | null>(null);
  const [checkedIn, setCheckedIn] = useState<string[]>([]);
  const [driveNote, setDriveNote] = useState<string | null>(null);
  /** Ticks every second: the ETA, "stopped" once fixes dry up, and recentring after a look round. */
  const [nowMs, setNowMs] = useState(() => realNowMs());
  const orientation: MapOrientation = settings.navMap === 'north' ? 'north' : 'heading';
  const icon = useMemo(() => {
    const i = navIconOf(settings.navIcon);
    return { ...i, photo: i.shape === 'photo' && i.photo ? photoUri(i.photo) : null };
  }, [settings.navIcon]);
  /** When you last panned the map (stopped only); null while it follows you. */
  const [pannedAt, setPannedAt] = useState<number | null>(null);
  const [iconOpen, setIconOpen] = useState(false);
  /** The road you're on from OpenStreetMap (name and limit), and the street from the phone's geocoder off the route. */
  const [osmRoad, setOsmRoad] = useState<RoadInfo | null>(null);
  const [geoStreet, setGeoStreet] = useState<string | null>(null);
  const roadCache = useRef(new Map<string, OsmWay[]>());
  const roadLookupAt = useRef(0);
  const roadLoading = useRef(false);
  const nameLookup = useRef<{ at: LatLng; t: number } | null>(null);

  const activeRef = useRef<Active | null>(null);
  const nextRef = useRef(0);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const fixRef = useRef<Fix | null>(null);
  /** When the last fix arrived (phone clock): an old fix's course says nothing about now. */
  const fixAt = useRef(0);
  /** The compass (degrees), for which way to face when GPS course is no good (slow or stopped). */
  const compassRef = useRef<number | null>(null);
  /** Where you are on the route, for the heading's last resort. */
  const snapRef = useRef<{ bearing: number; off: number } | null>(null);
  const [heading, setHeading] = useState(0);
  const said = useRef(new Set<string>());
  const camSaid = useRef(new Map<string, number>());
  const hint = useRef<number | undefined>(undefined);
  const offState = useRef<OffRouteState>(ON_ROUTE);
  const zoneRun = useRef<ZoneRun | null>(null);
  const routing = useRef(false);
  const lastRoute = useRef(0);
  const overRef = useRef(false);
  const lastChime = useRef(0);
  const closed = useRef(false);
  const run = useRef<DriveRun>(NEW_RUN);
  const runDone = useRef(false);
  /** Navigation and report rep (navRep.ts): the trip, and the toast when it pays. */
  const driveRep = useDriveRep();

  // Road reports: read around you (re-read every couple of km, every minute and on any change).
  const roads = useRoads();
  const [reportCentre, setReportCentre] = useState<LatLng | null>(null);
  const { reports: roadReports } = useRoadReports({ centre: reportCentre, radiusMi: 15, context: 'driving', enabled: reportsOn, refreshMs: 60_000 });
  const routeReports = useRef<RouteReport[]>([]);
  const announced = useRef(new Set<string>());
  const asked = useRef(new Set<string>());
  const closuresTried = useRef(new Set<string>());
  const vias = useRef<Via[]>([]);
  const detouring = useRef(false);
  const [gridOpen, setGridOpen] = useState(false);
  const [pending, setPending] = useState<{ kind: RoadReportKind; at: LatLng; heading: number | null; until: number } | null>(null);
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const [undoLeft, setUndoLeft] = useState(0);
  const [prompt, setPrompt] = useState<RoadReport | null>(null);
  const promptRef = useRef<RoadReport | null>(null);
  const [alert, setAlert] = useState<string | null>(null);

  // The voice and speed picked in Settings (read when speaking, so a change applies straight away).
  // Not picked: the best British voice installed when it's Enhanced or Premium (voices.ts).
  const [installed, setInstalled] = useState<Voice[]>([]);
  useEffect(() => {
    installedVoices().then(setInstalled).catch(() => undefined);
  }, []);
  const voiceRef = useRef({ voice: autoVoiceId(installed, settings.navVoiceId), rate: speechRate(settings.navVoiceRate) });
  voiceRef.current = { voice: autoVoiceId(installed, settings.navVoiceId), rate: speechRate(settings.navVoiceRate) };
  const say = useCallback((text: string) => {
    if (!mutedRef.current) speak(text, voiceRef.current).catch(() => undefined);
  }, []);
  // A turn instruction is said once the screen showing it has been drawn, never before it: onFix queues
  // the words, and this runs after the render that carries the same fix's banner.
  const sayAfterRender = useRef<string | null>(null);
  useEffect(() => {
    const text = sayAfterRender.current;
    if (!text) return;
    sayAfterRender.current = null;
    say(text);
  }, [hud, say]);

  /** Drive this route: cameras and zones on it, where each stop is, and the first instruction said. */
  const activate = useCallback(
    (r: NavRoute, legStops: number[], reason: 'start' | 'reroute' | 'detour') => {
      const box = routeBox(r);
      const idx = cameraAlerts ? cameraIndex() : null;
      const fresh: Active = {
        route: r,
        legStops,
        gen: (activeRef.current?.gen ?? 0) + 1,
        cameras: idx ? camerasOnRoute(r, idx.inBox(box)) : [],
        zones: idx ? zonesOnRoute(r, idx.zonesIn(box)) : [],
        stopAlong: stopAlongs(r, stops, nextRef.current),
      };
      activeRef.current = fresh;
      hint.current = undefined;
      offState.current = ON_ROUTE;
      zoneRun.current = null;
      setActive(fresh);
      setNotice(null);
      setPhase((p) => (p === 'arrived' ? p : 'driving'));
      const first = r.steps[0];
      if (reason === 'start') {
        const target = stops[nextRef.current];
        const firstSaid = !first ? '' : first.along < 40 ? ` ${spokenInstruction(first.text)}.` : ` In ${spokenDistance(first.along)}, ${spokenAfter(first.text)}.`;
        say(`Starting route to ${target.name}.${firstSaid}`);
      } else {
        say(reason === 'detour' ? 'Road closed ahead. Taking a way round.' : 'Route updated.');
      }
    },
    [stops, say, cameraAlerts],
  );

  const doRoute = useCallback(
    async (from: LatLng, reason: 'start' | 'reroute' | 'detour') => {
      if (routing.current || closed.current) return;
      const base = routePoints(from, stops, nextRef.current);
      if (base.points.length < 2) return;
      // Detour points round a closure go in before the next stop.
      const { points, legStops } = withVias(base.points, base.legStops, vias.current.map((v) => v.at));
      routing.current = true;
      if (reason === 'start') setPhase('routing');
      else if (reason === 'detour') setNotice('Road closed ahead. Taking a way round…');
      else setNotice('Off the route. Finding a new way…');
      setLegsDone({ done: 0, total: points.length - 1 });
      try {
        const names = legStops.map((i) => (i >= 0 ? stops[i].name : ''));
        let options: RouteOption[];
        if (noDirections) {
          // The demo's baked roads, with their junctions' real lane markings (demoLanes.ts).
          const raw = withDemoJunctions(straightRoute(points, names, 60, (_from, to) => demoRoadTo(to)));
          options = [{ route: dropViaArrivals(buildRoute(raw, names), legStops), name: '', time: raw.time, distance: raw.distance, advisories: [] }];
        } else {
          // Alternatives (build 15 on) for the preview of a one-stop route; older builds get one route.
          const wantOptions = reason === 'start' && points.length === 2 && supportsAlternatives();
          const raw = await fetchRoute(points, { onProgress: (done, total) => setLegsDone({ done, total }), alternatives: wantOptions });
          if (!raw || closed.current) return;
          const list: (typeof raw & Partial<RawRouteOption>)[] = 'routes' in raw && Array.isArray(raw.routes) && raw.routes.length > 0 ? raw.routes : [raw];
          options = list.slice(0, 3).map((o) => ({
            route: dropViaArrivals(buildRoute(o, names), legStops),
            name: typeof o.name === 'string' ? o.name : '',
            time: o.time,
            distance: o.distance,
            advisories: Array.isArray(o.advisoryNotices) ? o.advisoryNotices.filter((x) => typeof x === 'string' && x.trim()) : [],
            ...(typeof o.hasTolls === 'boolean' ? { hasTolls: o.hasTolls } : {}),
            ...(typeof o.hasHighways === 'boolean' ? { hasHighways: o.hasHighways } : {}),
          }));
        }
        if (closed.current || options.length === 0) return;
        if (reason === 'start') {
          // Show the whole route (and any others) first; Start drives it.
          setChosen(null);
          autoArmed.current = autoStartAllowed({ routes: options.length, screenReader: screenReader.current, touched: false });
          setAutoFrom(null);
          setPreview({ options, legStops });
          setPhase('preview');
          return;
        }
        activate(options[0].route, legStops, reason);
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Couldn't plan the route.";
        if (reason === 'start' && !activeRef.current) {
          setError(msg);
          setPhase('error');
        } else {
          setNotice("Couldn't find a new route. Keep to the line, or end and try again.");
        }
      } finally {
        routing.current = false;
        lastRoute.current = realNowMs();
        setLegsDone(null);
      }
    },
    [stops, activate, noDirections],
  );

  /**
   * A closure on this leg: MapKit can't avoid a road, so try a detour point to
   * each side of it (near, then further out) and keep the first route that
   * stays 100 m clear. Otherwise say so and leave the route as it is.
   */
  const detour = useCallback(
    async (x: RouteReport, from: LatLng) => {
      const a = activeRef.current;
      const target = stops[nextRef.current];
      if (!a || !target || detouring.current) return;
      detouring.current = true;
      setNotice('Road closed ahead. Looking for a way round…');
      try {
        for (const wp of detourCandidates(a.route, x.along).slice(0, 4)) {
          if (closed.current) return;
          const raw = await fetchRoute([from, wp, target.at]).catch(() => null);
          if (!raw) continue;
          if (routeAvoids(buildRoute(raw).coords, x.report)) {
            vias.current = [{ closureId: x.report.id, at: wp }];
            detouring.current = false;
            await doRoute(fixRef.current?.at ?? from, 'detour');
            return;
          }
        }
        setNotice(ROAD_CLOSED_WARNING);
        say(ROAD_CLOSED_SPOKEN);
      } finally {
        detouring.current = false;
      }
    },
    [stops, doRoute, say],
  );

  const arrive = useCallback(
    (i: number) => {
      const point = stops[i];
      nextRef.current = i + 1;
      setNext(i + 1);
      const total = stops.length;
      const last = i === total - 1;
      if (point.role === 'checkpoint') {
        say(i === 0 ? "You're at the start. Follow the line through the checkpoints." : last ? `Finish. That's the end of ${plan.title}.` : `Checkpoint ${i + 1} of ${total}.`);
      } else if (last) {
        say(`You've arrived at ${point.name}.`);
      } else {
        say(`You've reached ${point.name}.${point.checkIn ? ' Check in once you have parked.' : ''}`);
      }
      if (point.checkIn) setCheckInAt(i);
      if (last) {
        setPhase('arrived');
        buzz('success');
        driveRep.arrived();
        // The demo's drive, driven for you: count it at a legal pace (the same check as on the road).
        if (plan.driveId && simulate && !runDone.current) {
          const spot = store.spots.find((s) => s.id === plan.driveId);
          if (spot?.path?.length) {
            runDone.current = true;
            store
              .finishDrive(spot.id, simulatedRun(spot.path, driveMiles(spot), realNowMs()))
              .then((verdict) => setDriveNote(verdict.ok ? 'Drive complete: every checkpoint passed. It counts.' : verdict.reason))
              .catch((e) => setDriveNote(e instanceof Error ? e.message : "Couldn't record the drive."));
          }
        }
      }
    },
    [stops, say, plan.title, plan.driveId, simulate, store, driveRep],
  );

  /**
   * The road you're on from OpenStreetMap: the roads round each ~200 m square are
   * asked for once (Overpass, at most every 4 s) and kept; each fix picks yours from
   * them. Any failure just leaves the name and roundel as they were.
   */
  const lookUpRoad = useCallback((f: Fix) => {
    const cell = cellOf(f.at);
    const ways = roadCache.current.get(cell.key);
    if (ways) {
      const w = pickWay(ways, f.at, f.course ?? compassRef.current);
      const info = w ? roadInfo(w) : null;
      setOsmRoad((prev) => (prev?.wayId === info?.wayId ? prev : info));
      return;
    }
    // The demo drive is driven for you on a baked road: no live road lookups (a busy Overpass
    // answers 429/502, a console error in the preview; Review 15).
    if (simulateRef.current) return;
    if (roadLoading.current || !lookupDue(false, roadLookupAt.current, realNowMs())) return;
    roadLoading.current = true;
    roadLookupAt.current = realNowMs();
    fetchRoads(cell.centre)
      .then((list) => {
        if (list) remember(roadCache.current, cell.key, list);
      })
      .finally(() => {
        roadLoading.current = false;
      });
  }, []);

  const onFix = useCallback(
    (f: Fix) => {
      if (closed.current) return;
      fixRef.current = f;
      fixAt.current = realNowMs();
      setFix(f);
      setReportCentre((c) => (!c || metresBetween(c, f.at) > 1500 ? f.at : c));
      lookUpRoad(f);
      if (vias.current.length) vias.current = vias.current.filter((v) => metresBetween(f.at, v.at) > VIA_REACHED_METRES);

      // Navigating a drive counts it: every checkpoint, in order (the same check as "Count without directions" on the drive's page).
      if (plan.driveId && !simulate && !runDone.current) {
        const spot = store.spots.find((s) => s.id === plan.driveId);
        if (spot?.path) {
          if (runExpired(run.current, driveMiles(spot), f.t)) {
            run.current = NEW_RUN;
          } else {
            run.current = advanceRun(run.current, spot.path, f.at, f.t);
            if (run.current.passed >= spot.path.length) {
              runDone.current = true;
              store
                .finishDrive(spot.id, run.current)
                .then((verdict) => {
                  if (verdict.ok) buzz('success');
                  setDriveNote(verdict.ok ? 'Drive complete: every checkpoint passed. It counts.' : verdict.reason);
                })
                .catch((e) => setDriveNote(e instanceof Error ? e.message : "Couldn't record the drive."));
            }
          }
        }
      }

      const a = activeRef.current;
      if (!a) {
        // Looking at the preview: nothing to follow or say until Start.
        if (previewRef.current) return;
        if (!routing.current && realNowMs() - lastRoute.current > 15_000) doRoute(f.at, 'start');
        return;
      }
      driveRep.fix(f.at, f.t, f.accuracy);

      const snap = snapToRoute(a.route, f.at, hint.current, f.course);
      hint.current = snap.along;
      snapRef.current = { bearing: snap.bearing, off: snap.off };
      const progress = progressOn(a.route, snap);

      let reached = nextRef.current < stops.length ? reachedStop(stops, nextRef.current, f.at) : -1;
      // An address set back from the road: you reach the end of the route before you're within 80 m of the pin.
      if (reached < 0 && nextRef.current < stops.length && arrivedByRoute(a.stopAlong[nextRef.current], snap.along, snap.off, f.at, stops[nextRef.current])) {
        reached = nextRef.current;
      }
      if (reached >= 0) arrive(reached);

      const off = checkOffRoute(offState.current, snap, f);
      offState.current = off.state;
      if (off.off && nextRef.current < stops.length && !routing.current && realNowMs() - lastRoute.current > 20_000) {
        say(off.state.reason === 'wrongWay' ? 'Turn around when it is safe, or wait for a new route.' : 'Finding a new route.');
        // Off a detour too: start again from here, closures included.
        vias.current = [];
        closuresTried.current.clear();
        doRoute(f.at, 'reroute');
      }

      let spoke = false;
      if (snap.off < 60 && nextRef.current < stops.length) {
        const due = dueAnnouncement(a.route, progress, f.speed, said.current, `g${a.gen}`);
        if (due) {
          said.current.add(due.key);
          sayAfterRender.current = due.text;
          spoke = true;
        }
      }

      // Road reports ahead: said once each (after any turn instruction), shown for a few seconds.
      if (snap.off < 60) {
        const nowDate = appNow();
        const ahead = spoke ? null : reportAlertDue(routeReports.current, snap.along, announced.current);
        if (ahead) {
          announced.current.add(ahead.report.id);
          const t = alertText(ahead, snap.along);
          setAlert(t.banner);
          say(t.spoken);
        }
        // Just passed someone's report: still there?
        if (!promptRef.current) {
          const ask = stillTherePrompt(routeReports.current, snap.along, asked.current, nowDate);
          if (ask) {
            asked.current.add(ask.id);
            promptRef.current = ask;
            setPrompt(ask);
            buzz('tap');
          }
        }
        // A closure on this leg: find a way round, once per closure.
        if (!routing.current && !detouring.current && nextRef.current < stops.length) {
          const legEnd = Number.isFinite(a.stopAlong[nextRef.current]) ? a.stopAlong[nextRef.current] : a.route.length;
          const blocked = closureAhead(routeReports.current, snap.along, legEnd, nowDate);
          if (blocked && !closuresTried.current.has(blocked.report.id)) {
            closuresTried.current.add(blocked.report.id);
            detour(blocked, f.at);
          }
        }
      }

      const ahead = cameraAlerts ? camerasAhead(a.cameras, snap.along) : [];
      const zs = zoneStatus(a.zones, snap.along);
      if (cameraAlerts) {
        // Each camera once per pass: a new route doesn't repeat it, but driving past it again later does.
        const cam = ahead[0];
        if (cam && !zs.inside && f.t - (camSaid.current.get(cam.id) ?? -Infinity) > 180_000) {
          camSaid.current.set(cam.id, f.t);
          say(cameraAnnouncement(cam));
        }
        if (zs.inside && zoneRun.current?.zoneId !== zs.inside.id) {
          zoneRun.current = { zoneId: zs.inside.id, enteredAlong: snap.along, enteredAt: f.t };
          say(zoneStartAnnouncement(zs.inside));
        } else if (!zs.inside && zoneRun.current) {
          zoneRun.current = null;
          say(ZONE_END_ANNOUNCEMENT);
        }
      }

      const limit = activeLimit(zs, ahead);
      const over = isOver(f.speed, limit);
      if (over && !overRef.current && realNowMs() - lastChime.current > 10_000) {
        lastChime.current = realNowMs();
        chime();
        buzz('warning');
      }
      overRef.current = over;

      const zoneShown = zs.inside ?? zs.ahead;
      setHud({
        gen: a.gen,
        progress,
        ahead,
        zone: zoneShown
          ? {
              zone: zoneShown,
              inside: !!zs.inside,
              average: zs.inside && zoneRun.current ? zoneAverageMph(zoneRun.current, snap.along, f.t) : null,
            }
          : null,
        limit,
        over,
      });
    },
    [arrive, cameraAlerts, doRoute, detour, lookUpRoad, plan.driveId, say, simulate, stops, store, driveRep],
  );
  const onFixRef = useRef(onFix);

  // Reports on the route: worked out again for each new route and each new read.
  const [onRouteReports, setOnRouteReports] = useState<RouteReport[]>([]);
  useEffect(() => {
    const on = active ? reportsOnRoute(active.route, roadReports) : [];
    routeReports.current = on;
    setOnRouteReports(on);
  }, [active, roadReports]);

  // The alert strip goes after 10 s; "Still there?" after 8 s (ignoring it is fine).
  useEffect(() => {
    if (!alert) return;
    const t = setTimeout(() => setAlert(null), 10_000);
    return () => clearTimeout(t);
  }, [alert]);
  useEffect(() => {
    if (!prompt) return;
    const t = setTimeout(() => {
      promptRef.current = null;
      setPrompt(null);
    }, ROAD_RULES.promptMs);
    return () => clearTimeout(t);
  }, [prompt]);

  // A report waits 5 s for UNDO, then goes.
  const sendReport = useCallback(
    (p: { kind: RoadReportKind; at: LatLng; heading: number | null }) => {
      roads
        .report(p.kind, p.at, p.heading, fixRef.current?.at ?? p.at)
        .then((res) => driveRep.reported(res.rep))
        .catch((e) => setNotice(e instanceof Error ? e.message : "Couldn't send the report."));
    },
    [roads, driveRep],
  );
  const sendRef = useRef(sendReport);
  sendRef.current = sendReport;
  useEffect(() => {
    if (!pending) return;
    let sent = false;
    const tick = () => {
      if (sent) return;
      const left = pending.until - realNowMs();
      if (left <= 0) {
        sent = true;
        pendingRef.current = null;
        setPending(null);
        sendRef.current(pending);
      } else setUndoLeft(Math.ceil(left / 1000));
    };
    tick();
    const t = setInterval(tick, 250);
    return () => clearInterval(t);
  }, [pending]);
  // Leaving inside the 5 s still sends it.
  useEffect(
    () => () => {
      const p = pendingRef.current;
      if (p) sendRef.current(p);
    },
    [],
  );

  function openReport() {
    if (!fixRef.current) {
      setNotice('Waiting for your location before you can report.');
      return;
    }
    buzz('tap');
    setGridOpen(true);
  }

  function pickReport(kind: RoadReportKind) {
    setGridOpen(false);
    const f = fixRef.current;
    if (!f) return;
    buzz('success');
    setPending({ kind, at: f.at, heading: f.course, until: realNowMs() + ROAD_RULES.undoMs });
    say('Thanks, reported.');
  }

  function undoReport() {
    pendingRef.current = null;
    setPending(null);
    buzz('tap');
    say('Report cancelled.');
  }

  function answerPrompt(vote: RoadVote) {
    const r = promptRef.current;
    promptRef.current = null;
    setPrompt(null);
    if (!r) return;
    buzz('tap');
    roads.answer(r.id, vote, fixRef.current?.at ?? null).catch((e) => setNotice(e instanceof Error ? e.message : "Couldn't send that."));
  }
  onFixRef.current = onFix;

  // Which way the map faces: GPS course when moving, else the compass, else the route (heading.ts), eased.
  useEffect(() => {
    let shown: number | null = null;
    // The first real direction of travel (GPS course or the route) is taken at once, not eased in
    // from where the map started: otherwise the route leaves the arrow sideways (Review 15 problem 13).
    let travelling = false;
    const t = setInterval(() => {
      const f = fixRef.current;
      const fresh = f && realNowMs() - fixAt.current < 3000;
      const pick = pickHeading({
        course: fresh ? f.course : null,
        speed: fresh ? f.speed : null,
        compass: compassRef.current,
        route: snapRef.current,
      });
      const real = pick.source === 'gps' || pick.source === 'route';
      const next = smoothHeading(real && !travelling ? null : shown, pick.heading);
      if (real) travelling = true;
      if (next != null && next !== shown) {
        shown = next;
        setHeading(next);
      }
    }, 400);
    return () => clearInterval(t);
  }, []);

  /** Real navigation is under way and background location is running: the phone can lock. */
  const inBackground = useRef(false);
  useEffect(() => {
    if (phase !== 'driving') return;
    let live = true;
    // The demo's simulated drive ignores real fixes, but still keeps the app alive so the lock screen updates.
    startNavBackground((f) => { if (!simulateRef.current) onFixRef.current(f); }).then((on) => {
      if (live) inBackground.current = on;
      else if (on) stopNavBackground();
    });
    return () => {
      live = false;
      inBackground.current = false;
      stopNavBackground();
    };
  }, [phase]);

  // GPS while this screen is open and the app is in front; in the background only while navigating (above).
  useEffect(() => {
    closed.current = false;
    let sub: Location.LocationSubscription | null = null;
    let compass: Location.LocationSubscription | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let starting = false;

    async function startReal() {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (!perm.granted) {
        setError('Navigation needs your location while the app is open. Allow it for Slipstream in Settings.');
        setPhase('error');
        return;
      }
      const s = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.BestForNavigation, distanceInterval: 0, timeInterval: 1000 },
        (loc) => onFixRef.current(fixFromLocation(loc)),
      );
      if (closed.current || AppState.currentState !== 'active') s.remove();
      else sub = s;
      await startCompass();
    }

    /** The compass, for facing the right way while slow or stopped. No compass (or it fails): GPS and the route only. */
    async function startCompass() {
      if (compass) return;
      try {
        const c = await Location.watchHeadingAsync((h) => {
          compassRef.current = compassHeading(h);
        });
        if (closed.current || AppState.currentState !== 'active') c.remove();
        else compass = c;
      } catch {
        compassRef.current = null;
      }
    }

    /** Demo: skip the GPS check (Me) drives the route for you, four times faster than life, at Apple's pace for each leg. */
    async function startSim() {
      // The web preview starts just short of the first point, wherever the browser is.
      const here = noDirections ? null : await currentPosition(true);
      // Closed (or sent to the background) while finding you: don't start a timer nothing will stop.
      if (closed.current || AppState.currentState !== 'active') return;
      // The demo night's meets have a baked road from home (demoRoads.ts): start where it starts.
      const road = noDirections ? demoRoadTo(stops[0].at) : null;
      let origin: LatLng = here?.ok ? here.at : road ? road[0] : { lat: stops[0].at.lat - 0.01, lng: stops[0].at.lng };
      let along = 0;
      let gen = 0;
      let t = realNowMs();
      timer = setInterval(() => {
        const a = activeRef.current;
        if (!a) {
          onFixRef.current({ at: origin, speed: 0, course: null, accuracy: 5, t });
          return;
        }
        if (a.gen !== gen) {
          gen = a.gen;
          along = 0;
        }
        const leg = a.route.legs.find((l) => l.endAlong > along) ?? a.route.legs[a.route.legs.length - 1];
        const v = leg && leg.time > 0 ? Math.min(31, Math.max(6, (leg.length / leg.time) * 1.05)) : 13;
        along = Math.min(a.route.length, along + v);
        t += 1000;
        const p = pointAlong(a.route, along);
        origin = p.at;
        onFixRef.current({ at: p.at, speed: along >= a.route.length ? 0 : v, course: p.bearing, accuracy: 5, t });
      }, 250);
      await startCompass();
    }

    function stop() {
      sub?.remove();
      sub = null;
      compass?.remove();
      compass = null;
      compassRef.current = null;
      if (timer) clearInterval(timer);
      timer = null;
    }

    async function start() {
      if (starting || sub || timer) return;
      starting = true;
      try {
        if (simulate) await startSim();
        else await startReal();
      } catch {
        setError("Couldn't read your location. Try again with a clear view of the sky.");
        setPhase('error');
      } finally {
        starting = false;
      }
    }

    start();
    const app = AppState.addEventListener('change', (state) => {
      if (state === 'active') start();
      // Navigating: carry on in the background (location, voice, lock screen). Otherwise pause as before.
      else if (!inBackground.current) {
        stop();
        stopSpeaking();
      }
    });
    return () => {
      closed.current = true;
      stop();
      app.remove();
      stopSpeaking();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function end() {
    closed.current = true;
    stopSpeaking();
    // Opened from a link with nothing behind: back to the event, else Tonight.
    if (router.canGoBack()) router.back();
    else router.replace(plan.eventId ? { pathname: '/event/[id]', params: { id: plan.eventId } } : '/');
  }

  function retry() {
    setError(null);
    setPhase('locating');
    lastRoute.current = 0;
    const f = fixRef.current;
    if (f) doRoute(f.at, 'start');
  }

  async function doCheckIn(i: number) {
    const point = stops[i];
    const ev = store.events.find((e) => e.id === plan.eventId);
    if (!ev || point.eventStop === undefined) return;
    // "Skip the GPS check" is the demo's only: signed in, the server always checks the distance.
    const skip = simulate;
    const at = fixRef.current?.at ?? null;
    const res = canCheckIn(ev, point.eventStop, store.me, store.crews, appNow(), at, skip);
    if (!res.ok) {
      setNotice(res.reason);
      return;
    }
    try {
      await store.checkIn(ev.id, point.eventStop, undefined, at);
      buzz('success');
      setCheckedIn((c) => [...c, point.id]);
      setCheckInAt(null);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Couldn't check in.");
    }
  }

  // ---------------------------------------------------------------------------
  // Drawing
  // ---------------------------------------------------------------------------

  // The clock: ETA, "stopped" once fixes dry up, and going back to following you after a look round.
  useEffect(() => {
    const t = setInterval(() => setNowMs(realNowMs()), 1000);
    return () => clearInterval(t);
  }, []);

  const fixAge = fix ? nowMs - fixAt.current : Infinity;
  const speedNow = fix ? liveSpeed(fix.speed, fixAge) : null;
  const moving = isMoving(speedNow);
  const panOk = canPan(speedNow);

  useEffect(() => {
    if (recentreDue(pannedAt, nowMs, speedNow)) setPannedAt(null);
  }, [pannedAt, nowMs, speedNow]);

  const route = active?.route;
  // Progress measured on an earlier route (just rerouted, before the next fix) has step numbers that don't
  // fit the new route: using it crashed the page. Wait for the first fix on the new route.
  const hudNow = hud && hud.gen === active?.gen ? hud : null;
  const progress = hudNow?.progress;

  // Day or night map (Auto: by the sun where you are; the demo's Friday night stays dark).
  const look = useMapAppearance(fix?.at ?? stops[0]?.at ?? null);

  // The preview: the cards, the one picked, and what's on it.
  const previewCards = useMemo(() => (preview ? routeCards(preview.options, roadReports, appNow()) : []), [preview, roadReports]);
  const picked = preview ? (chosen ?? defaultChoice(previewCards, preview.options)) : 0;
  const pickedOption = preview?.options[picked] ?? null;
  const overview = useMemo(
    () => (preview ? { routes: preview.options.map((o) => o.route.coords), selected: picked, onSelect: (i: number) => {
      autoArmed.current = false;
      setAutoFrom(null);
      setChosen(i);
    }, onShown: () => {
      // The route is on screen: now the 5 seconds start.
      if (!autoArmed.current) return;
      autoArmed.current = false;
      setAutoFrom(realNowMs());
    } } : null),
    [preview, picked],
  );
  const startDriving = () => {
    const p = previewRef.current;
    if (!p) return;
    const option = p.options[picked] ?? p.options[0];
    previewRef.current = null;
    setPreview(null);
    autoArmed.current = false;
    setAutoFrom(null);
    lastRoute.current = realNowMs();
    activate(option.route, p.legStops, 'start');
  };

  const stopAuto = useCallback(() => {
    autoArmed.current = false;
    setAutoFrom(null);
  }, []);
  // Start by itself once the 5 seconds are up (ticks four times a second while counting).
  const [autoNow, setAutoNow] = useState(0);
  useEffect(() => {
    if (autoFrom == null) return;
    const t = setInterval(() => setAutoNow(realNowMs()), 250);
    return () => clearInterval(t);
  }, [autoFrom]);
  useEffect(() => {
    if (autoFrom != null && previewRef.current && autoStartDue(autoFrom, realNowMs())) startDriving();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoNow, autoFrom]);
  const countdown = autoFrom != null && preview ? secondsLeft(autoFrom, Math.max(autoNow, autoFrom)) : null;

  // Lane guidance for the next manoeuvre: OpenStreetMap's lane tags at its junction, looked up
  // once per junction as it comes within a mile (lanes.ts); the demo uses its baked junctions.
  const laneCache = useRef(new Map<string, LaneStrip | null>());
  const laneFails = useRef(new Map<string, number>());
  const laneLookupAt = useRef(0);
  const laneLoading = useRef(false);
  const [, setLaneTick] = useState(0);
  const stepIdx = phase === 'driving' && progress ? progress.stepIndex : -1;
  const nextStep = route && stepIdx >= 0 ? route.steps[stepIdx] : null;
  const laneKey = nextStep ? `${active?.gen}:${stepIdx}` : '';
  const laneNear = !!progress && progress.toStep <= LANES_LOOKUP_M;
  useEffect(() => {
    if (!route || !nextStep || !laneNear || nextStep.kind === 'arrive' || laneCache.current.has(laneKey)) return;
    if (noDirections) {
      const j = demoJunctionAt(nextStep.at);
      laneCache.current.set(laneKey, j ? matchLanes(parseTurnLanes(j.turnLanes), nextStep.kind, nextStep.text) : null);
      setLaneTick((t) => t + 1);
      return;
    }
    if (laneLoading.current || realNowMs() - laneLookupAt.current < LOOKUP_MIN_MS) return;
    laneLoading.current = true;
    laneLookupAt.current = realNowMs();
    const key = laneKey;
    const step = nextStep;
    const approach = pointAlong(route, Math.max(0, step.along - 35));
    fetchRoads(step.at, 80)
      .then((ways) => {
        if (ways) laneCache.current.set(key, lanesAtJunction(ways, step.at, approach, step.kind, step.text));
        else {
          // Overpass busy or offline: try again on a later fix, twice at most.
          const n = (laneFails.current.get(key) ?? 0) + 1;
          laneFails.current.set(key, n);
          if (n >= 2) laneCache.current.set(key, null);
        }
        setLaneTick((t) => t + 1);
      })
      .finally(() => {
        laneLoading.current = false;
      });
    // A new fix re-checks (the nowMs tick), so a lookup held back by the rate limit runs soon after.
  }, [route, nextStep, laneKey, laneNear, noDirections, nowMs]);
  const laneStrip = nextStep && progress && progress.toStep <= LANES_FROM_M ? laneCache.current.get(laneKey) ?? null : null;
  const routeRoad = route && progress ? roadOnRoute(route, progress) : null;

  // Off the route with no name from OpenStreetMap: the phone's geocoder, every 15 s or 150 m at most.
  useEffect(() => {
    if (!fix || routeRoad || osmRoad?.name) return;
    const now = realNowMs();
    if (!nameLookupDue(nameLookup.current, fix.at, now)) return;
    nameLookup.current = { at: fix.at, t: now };
    let live = true;
    streetAt(fix.at).then((name) => live && setGeoStreet(name));
    return () => {
      live = false;
    };
  }, [fix, routeRoad, osmRoad]);

  // ---------------------------------------------------------------------------
  // Drawing
  // ---------------------------------------------------------------------------

  const mapStops = useMemo<DriveMapStop[]>(
    () =>
      stops.map((s, i) => ({
        id: s.id,
        at: s.at,
        glyph: s.role === 'checkpoint' ? 'drive' : plan.eventId ? 'cruise' : 'destination',
        colour: i < next ? COLOR.text.secondary : i === next ? (plan.eventId ? COLOR.layer.event : COLOR.layer.drive) : COLOR.text.primary,
      })),
    [stops, next, plan.eventId],
  );
  // Less on the map: cameras only on the route ahead (within 2 miles), reports on the route and the few nearest you.
  const along = progress?.snap.along ?? 0;
  const alongBucket = Math.floor(along / 250);
  // Only the way ahead is drawn (Review 15 problem 13), redrawn every 20 m.
  const aheadStep = Math.floor(along / 20);
  const routeLine = useMemo(() => (route ? routeAhead(route, aheadStep * 20) : []), [route, aheadStep]);
  const mapCameras = useMemo(
    () =>
      active
        ? active.cameras.filter((c) => c.along >= alongBucket * 250 - 50 && c.along - alongBucket * 250 <= 3200).map((c) => ({ id: `${c.id}:${Math.round(c.along)}`, at: c.at }))
        : [],
    [active, alongBucket],
  );
  const reportCentreKey = fix ? `${fix.at.lat.toFixed(2)},${fix.at.lng.toFixed(2)}` : '';
  const mapReports = useMemo(() => {
    const ids = new Set(onRouteReports.map((x) => x.report.id));
    const here = fixRef.current?.at;
    const near = here
      ? roadReports
          .filter((r) => !ids.has(r.id) && metresBetween(here, r.at) <= 1500)
          .slice(0, 10)
      : [];
    return [
      ...onRouteReports.map((x) => ({ id: x.report.id, at: x.report.at, glyph: x.report.kind, onRoute: true })),
      ...near.map((r) => ({ id: r.id, at: r.at, glyph: r.kind, onRoute: false })),
    ];
    // Re-read when you've moved about a kilometre, not on every fix.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onRouteReports, roadReports, reportCentreKey]);

  const nextStop = next < stops.length ? stops[next] : null;
  const toNextStop =
    active && progress && nextStop && Number.isFinite(active.stopAlong[next]) ? Math.max(0, active.stopAlong[next] - progress.snap.along) : progress?.toLegEnd;
  const secsToNextStop =
    active && progress && nextStop && Number.isFinite(active.stopAlong[next])
      ? secondsBetween(active.route, progress.snap.along, active.stopAlong[next])
      : progress?.secondsToLegEnd;
  // On you; on the route only when you're moving along it and within a few metres (heading.ts).
  const focus = driveFocus(fix, progress?.snap);
  const mapHeading = cameraHeading(orientation, heading);
  const checkInStop = checkInAt !== null ? stops[checkInAt] : null;

  // Group drive (groupLive.ts): the others on the map, your own position sent while you navigate in the group.
  const gd = useGroupDrive();
  useGroupPoll(true);
  const [groupOpen, setGroupOpen] = useState(false);
  const groupNow = Math.floor(nowMs / 2000) * 2000;
  const myAlong = progress?.snap.along ?? 0;
  const groupMembers = useMemo<GroupMember[]>(
    () => (gd.group?.demo ? demoMembers(route ?? null, myAlong, groupNow) : gd.members),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gd.group, gd.members, route, groupNow],
  );
  const groupDots = useMemo<GroupDot[]>(
    () => groupMembers.filter((m) => m.at).map((m) => ({ member: m, stale: isStale(m.updatedAt, groupNow) })),
    [groupMembers, groupNow],
  );
  const groupTarget: NavTarget | null = plan.eventId ? { kind: 'event', id: plan.eventId } : plan.driveId ? { kind: 'spot', id: plan.driveId } : null;
  const together = useStartGroupDrive(groupTarget, plan.title);
  const sendingGroup = phase === 'driving' && !!gd.group && !gd.group.demo;
  const groupId = gd.group?.id;
  const postPosition = gd.post;
  const lastSent = useRef<SentPosition | null>(null);
  useEffect(() => {
    if (!sendingGroup) return;
    lastSent.current = null;
    const timer = setInterval(() => {
      const f = fixRef.current;
      const t = realNowMs();
      if (!f || t - fixAt.current > 15000) return;
      const here = { at: f.at, t };
      if (!shouldPostPosition(lastSent.current, here)) return;
      lastSent.current = here;
      void postPosition(f.at, f.course, f.speed);
    }, 1000);
    return () => {
      clearInterval(timer);
      // Navigation ended, you left, or it ended: nobody keeps seeing your last position.
      void postPosition(null, null, null);
    };
  }, [sendingGroup, groupId, postPosition]);

  const banner = phase === 'driving' && route && progress ? bannerFor(route, progress) : null;
  let status: { arrow: string; title: string; distance?: string } | null = null;
  const finish = stops[stops.length - 1].name;
  if (phase === 'arrived') status = { arrow: ARROWS.arrive, title: `You've arrived at ${finish}` };
  else if (phase === 'routing')
    status = { arrow: '…', title: legsDone && legsDone.total > 1 ? `Planning the route… ${legsDone.done} of ${legsDone.total} legs` : 'Planning the route…' };
  else if (phase === 'error') status = { arrow: '!', title: "Couldn't start navigation" };
  else if (phase === 'locating') status = { arrow: '…', title: 'Finding you…' };
  // The route preview is a detail screen: no header title (4.1, Review 21 break 1). The place is said
  // once, in the summary under the map: "2.9 mi drive to Leisure park car park" (C5, Review 19).
  else if (phase === 'preview') status = { arrow: ARROWS.arrive, title: '' };
  else if (!banner && route && progress) status = { arrow: ARROWS.straight, title: 'Follow the route', distance: formatDistance(progress.toEnd) };

  const roadName = routeRoad ?? osmRoad?.name ?? geoStreet;
  const limit = shownLimit(hudNow?.limit ?? null, osmRoad?.limit ?? null);
  const speedMph = mphOf(speedNow);
  const over = overLimit(speedNow, limit);
  // Arrival times read the app's clock (the demo night's 21:10, not the phone's), so both demo runs match.
  const clockNowMs = nowMs + clockOffset();
  const trip = phase === 'driving' && progress ? tripSummary(clockNowMs, progress.toEnd, progress.secondsToEnd) : null;

  // Lock screen and Dynamic Island directions (src/lib/liveActivity.ts); the demo drive shows them too.
  useNavLiveActivity(settings.lockScreenDirections !== false, { phase, banner, trip, destination: finish });

  // One alert at a time over the map: the zone you're in or coming to, else the next camera.
  let alertPill: string | null = null;
  if (hudNow?.zone) {
    alertPill = hudNow.zone.inside
      ? `AVG ZONE${hudNow.zone.zone.mph ? ` ${hudNow.zone.zone.mph}` : ''} · YOURS ${hudNow.zone.average ?? '–'} · ${formatDistance(hudNow.zone.zone.endAlong - along)} LEFT`
      : `AVG ZONE IN ${formatDistance(hudNow.zone.zone.startAlong - along)}${hudNow.zone.zone.mph ? ` · ${hudNow.zone.zone.mph} MPH` : ''}`;
  } else if (hudNow?.ahead[0]) {
    alertPill = `CAMERA IN ${formatDistance(hudNow.ahead[0].along - along)}${hudNow.ahead[0].mph ? ` · ${hudNow.ahead[0].mph} MPH` : ''}`;
  }
  const bakedRoad = noDirections && stops.some((x) => demoRoadTo(x.at));
  const credits = [osmRoad ? OSM_CREDIT : bakedRoad ? DEMO_ROAD_CREDIT : null, cameraAlerts && mapCameras.length > 0 ? CAMERA_CREDIT : null].filter(Boolean).join(' · ');

  const toggleOrientation = () => {
    buzz('tap');
    setSettings({ navMap: orientation === 'north' ? 'heading' : 'north' });
  };
  const toggleVoice = () => {
    const m = !muted;
    setMuted(m);
    if (m) stopSpeaking();
  };
  const onUserPan = useCallback(() => setPannedAt(realNowMs()), []);
  const onPressYou = useCallback(() => {
    if (canPan(fixRef.current && realNowMs() - fixAt.current < 4000 ? fixRef.current.speed : 0)) setIconOpen(true);
  }, []);
  const onLongPress = useCallback((at: LatLng) => {
    const you = fixRef.current?.at;
    if (you && metresBetween(you, at) <= 80) setIconOpen(true);
  }, []);

  const subLines = (
    <>
      {nextStop && stops.length - next > 1 && toNextStop !== undefined && secsToNextStop !== undefined && phase === 'driving' ? (
        <SubLine>
          Next: {nextStop.name} · {formatDistance(toNextStop)} · {etaClock(clockNowMs, secsToNextStop)}
        </SubLine>
      ) : null}
      {plan.driveId ? (
        <SubLine colour={driveNote?.startsWith('Drive complete') ? COLOR.state.success : undefined}>
          {driveNote ??
            (simulate ? 'Demo drive: it counts when you reach the finish.' : 'Pass every checkpoint in order and the drive counts.')}
        </SubLine>
      ) : null}
      {simulate ? <SubLine>{`${DEMO_NIGHT.tag}: Friday's clock · 4× speed`}</SubLine> : null}
    </>
  );

  return (
    <View style={st.screen}>
      <DriveBanner
        top={insets.top}
        banner={banner}
        status={status}
        danger={over}
        lanes={laneStrip}
        onBack={
          preview && pickedOption
            ? () => {
                stopAuto();
                end();
              }
            : undefined
        }
      />
      {alert ? <ReportAlert text={alert} /> : null}

      <View style={{ flex: 1 }} onTouchStart={preview ? stopAuto : undefined} {...(Platform.OS === 'web' && preview ? { onPointerDown: stopAuto } : {})}>
        <DriveMap
          route={pickedOption ? pickedOption.route.coords : routeLine}
          overview={overview}
          appearance={look}
          stops={mapStops}
          cameras={cameraAlerts ? mapCameras : []}
          reports={mapReports}
          focus={focus}
          orientation={orientation}
          mapHeading={mapHeading}
          heading={heading}
          speed={speedNow}
          you={fix ? focus ?? fix.at : null}
          icon={icon}
          following={pannedAt == null && !preview}
          panEnabled={panOk}
          onUserPan={onUserPan}
          onPressYou={onPressYou}
          onLongPress={onLongPress}
          demoAround={store.backend === 'local' && settings.busyNight ? (store.users.find((u) => u.id === store.me)?.home ?? null) : null}
          group={groupDots}
          credit={credits || undefined}
        />
        <View pointerEvents="box-none" style={st.overlayTop}>
          {/* On web the map's tile credit sits top left (WP-E), so alerts start under it; the demo label is in the bottom bar. */}
          <View pointerEvents="box-none" style={{ flex: 1, gap: SPACING.xs, alignItems: 'flex-start', paddingTop: Platform.OS === 'web' ? SPACING.xl : 0 }}>
            {alertPill ? (
              <View pointerEvents="none">
                <AlertPill text={alertPill} />
              </View>
            ) : null}
            {gd.group && !preview ? <GroupChip count={groupMembers.length + 1} onPress={() => setGroupOpen(true)} /> : null}
          </View>
          <View style={{ gap: SPACING.sm }}>
            <MapButton
              onPress={toggleOrientation}
              label={orientation === 'north' ? 'North up. Switch to heading up' : 'Heading up. Switch to north up'}
            >
              <CompassGlyph mapHeading={mapHeading} mode={orientation} />
            </MapButton>
            <MapButton onPress={toggleVoice} label={muted ? 'Voice off. Turn voice on' : 'Voice on. Mute'} active={muted}>
              <SpeakerGlyph muted={muted} />
            </MapButton>
            <MapButton onPress={() => setMenuOpen(true)} label="Driving options">
              <View aria-hidden>
                <Icon name="more" size={28} />
              </View>
            </MapButton>
            {pannedAt != null ? (
              <MapButton onPress={() => setPannedAt(null)} label="Recentre on me" active>
                <RecentreGlyph />
              </MapButton>
            ) : null}
          </View>
        </View>
        <View pointerEvents="box-none" style={st.overlayBottom}>
          {reportsOn && !preview ? <ReportButton onPress={openReport} /> : <View />}
          {/* On web the map's own chip carries these too (one chip per map, Review 19). */}
          {credits && Platform.OS !== 'web' ? (
            <View pointerEvents="none" style={st.credit} accessible accessibilityLabel={credits}>
              {/* One short line, every holder once ("© OSM, OSRM"), so it never grows into a block at 1.3x (Review 15). */}
              <DsText v="tag" tone="secondary" numberOfLines={1} style={{ textAlign: 'right', textTransform: 'none' }}>
                {compactCredit(credits)}
              </DsText>
            </View>
          ) : null}
        </View>
        {notice ? (
          <View style={st.notice}>
            <DsText v="driveBody">{notice}</DsText>
          </View>
        ) : null}
      </View>

      {phase === 'error' ? (
        <View style={st.panel}>
          <DsText v="driveBody" accessibilityLiveRegion="polite">
            {error}
          </DsText>
          <Button block label="Try again" size="lg" onPress={retry} />
          <View style={{ flexDirection: 'row', gap: SPACING.sm }}>
            <Button block label="Apple Maps" tier="secondary" style={{ flex: 1 }} onPress={() => openDirections('apple', stops[nextRef.current]?.at ?? stops[0].at)} />
            <Button block label="Google Maps" tier="secondary" style={{ flex: 1 }} onPress={() => openDirections('google', stops[nextRef.current]?.at ?? stops[0].at)} />
            <Button block label="Waze" tier="secondary" style={{ flex: 1 }} onPress={() => openDirections('waze', stops[nextRef.current]?.at ?? stops[0].at)} />
          </View>
        </View>
      ) : null}

      {pending ? (
        <UndoBar kind={pending.kind} secondsLeft={Math.max(1, undoLeft)} onUndo={undoReport} />
      ) : prompt ? (
        <StillTherePrompt
          report={prompt}
          onAnswer={answerPrompt}
          onDismiss={() => {
            promptRef.current = null;
            setPrompt(null);
          }}
        />
      ) : null}

      {checkInStop && !moving && !checkedIn.includes(checkInStop.id) ? (
        <View style={[st.panel, { borderTopColor: COLOR.state.success }]}>
          <DsText v="driveBody">You're at {checkInStop.name}.</DsText>
          <Button block label={`Check in at ${checkInStop.name}`} size="lg" onPress={() => doCheckIn(checkInAt!)} />
          <Button block label="Not now" tier="secondary" size="lg" onPress={() => setCheckInAt(null)} />
        </View>
      ) : null}

      {preview && pickedOption ? (
        <RoutePreview
          time={formatDuration(pickedOption.time)}
          distance={formatDistance(pickedOption.distance || pickedOption.route.length)}
          eta={etaClock(clockNowMs, pickedOption.time)}
          place={finish}
          trafficNote={
            noDirections
              ? // The demo's baked road starts at home, not at the phone (Review 20 gap 24): say so.
                bakedRoad
                ? 'Demo: a sample route from home, with real lane markings. Live traffic is on the iPhone app.'
                : 'Demo: a sample route with real lane markings. Live traffic is on the iPhone app.'
              : supportsAlternatives()
                ? 'Times include live traffic. Traffic is shown on the map.'
                : 'Traffic is shown on the map in red and amber.'
          }
          cards={previewCards}
          chosen={picked}
          onChoose={(i) => {
            stopAuto();
            setChosen(i);
          }}
          countdown={countdown}
          onTouch={stopAuto}
          clockTag={store.backend === 'local' ? demoDayTag(new Date(clockNowMs)) : undefined}
          troubles={troubleLines(pickedOption.route, roadReports, appNow())}
          advisories={pickedOption.advisories}
          onStart={startDriving}
        />
      ) : (
        <DriveBar bottom={insets.bottom} road={roadName} speedMph={speedMph} over={over} limit={limit} trip={trip} sub={subLines} onEnd={end} />
      )}
      {gridOpen ? <ReportGrid onPick={pickReport} onClose={() => setGridOpen(false)} bottom={insets.bottom} /> : null}
      <Sheet visible={menuOpen} title="Driving options" onClose={() => setMenuOpen(false)}>
        <View style={{ gap: SPACING.lg }}>
          <ChoiceGroup
            label="The map"
            value={orientation}
            onChange={(o) => setSettings({ navMap: o })}
            options={[
              { key: 'heading', label: 'Heading up' },
              { key: 'north', label: 'North up' },
            ]}
          />
          <ChoiceGroup
            label="Map style"
            value={settings.mapStyle ?? 'auto'}
            onChange={(v: MapStyleChoice) => setSettings({ mapStyle: v })}
            options={(['auto', 'day', 'night'] as MapStyleChoice[]).map((k) => ({ key: k, label: MAP_STYLE_LABELS[k] }))}
          />
          <View style={{ gap: SPACING.sm }}>
            <DsText v="label">Your icon on the map</DsText>
            <NavIconChoices value={settings.navIcon} onChange={(v) => setSettings({ navIcon: v })} />
          </View>
          <SwitchRow
            label="Spoken directions"
            value={!muted}
            onValueChange={(on) => {
              setSettings({ navVoice: on });
              setMuted(!on);
              if (!on) stopSpeaking();
            }}
          />
          {!muted ? <VoicePicker /> : null}
          {!gd.group && gd.available !== false ? (
            <ListRow
              leading={{ icon: 'pin' }}
              title="Drive together"
              subtitle="Share your live location with a group"
              onPress={() => {
                setMenuOpen(false);
                together.start();
              }}
            />
          ) : null}
          <SwitchRow label="Speed camera alerts" hint="Fixed and average speed cameras on your route" value={cameraAlerts} onValueChange={(on) => setSettings({ navCameraAlerts: on })} />
          <SwitchRow label="Road reports" hint="Police, hazards and closures from other drivers" value={reportsOn} onValueChange={(on) => setSettings({ roadReports: on })} />
        </View>
      </Sheet>
      {together.sheet}
      {gd.group ? (
        <GroupSheet
          visible={groupOpen}
          group={gd.group}
          members={groupMembers}
          me={fix?.at ?? null}
          route={route ?? null}
          nowMs={groupNow}
          leading={gd.leading}
          onLeave={() => {
            setGroupOpen(false);
            void gd.leave();
          }}
          onEnd={() => {
            setGroupOpen(false);
            void gd.end().catch(() => undefined);
          }}
          onClose={() => setGroupOpen(false)}
        />
      ) : null}
      <IconPickerSheet
        visible={iconOpen}
        value={settings.navIcon}
        onChange={(v) => setSettings({ navIcon: v })}
        onClose={() => setIconOpen(false)}
        bottom={insets.bottom}
      />
    </View>
  );
}

const st = themedStyles(() => StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLOR.surface.bg },
  panel: { backgroundColor: COLOR.surface.card, paddingHorizontal: SPACING.lg, paddingVertical: SPACING.md, gap: SPACING.sm, borderTopWidth: 1, borderTopColor: COLOR.surface.border },
  overlayTop: { position: 'absolute', top: SPACING.sm, left: SPACING.sm, right: SPACING.sm, flexDirection: 'row', alignItems: 'flex-start', gap: SPACING.sm },
  overlayBottom: { position: 'absolute', left: SPACING.sm, right: SPACING.sm, bottom: SPACING.sm, flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: SPACING.sm },
  credit: { flexShrink: 1, backgroundColor: COLOR.surface.glass, borderRadius: RADII.tag, paddingHorizontal: SPACING.xs, paddingVertical: SPACING.xxs, marginLeft: 'auto' },
  notice: { position: 'absolute', left: SPACING.md, right: SPACING.md, bottom: 80, backgroundColor: COLOR.surface.glassRaised, borderRadius: RADII.card, padding: SPACING.md, borderWidth: 1, borderColor: COLOR.surface.borderStrong },
}));
