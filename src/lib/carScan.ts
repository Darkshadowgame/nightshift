import AsyncStorage from '@react-native-async-storage/async-storage';
import { File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { carSnapshot, deleteCarModel } from '../../modules/plate-redactor/carScan';
import { appNowMs } from './appClock';
import { findPlates, keep } from './photos';
import { isStoredName } from './photoRefs';

/**
 * Your 3D scans, one per vehicle. Each model is a file in the documents folder (car-scan/<id>/car.usdz),
 * made and kept on this phone; nothing here uploads it. The plates are blurred in the scan photos before
 * the model is built (CarScanModule.swift), and every picture taken of the model is checked for plates again.
 * The list of scans (name, which way the front faces) is kept in AsyncStorage.
 */
const native = Platform.OS === 'ios';
const INDEX_KEY = 'car-scans-v1';
/** The single scan kept before there was a list. */
export const LEGACY_ID = 'legacy';

export interface CarScanEntry {
  id: string;
  name: string;
  /** Degrees (0, 90, 180 or 270) the front of the model faces. */
  front: number;
  createdAt: number;
}

export function newScanId(now = appNowMs(), random: () => number = Math.random): string {
  return `s${now.toString(36)}${Math.floor(random() * 36 ** 4).toString(36).padStart(4, '0')}`;
}

export function modelUri(id: string): string | null {
  if (!native) return null;
  const f = id === LEGACY_ID ? new File(Paths.document, 'car-scan', 'car.usdz') : new File(Paths.document, 'car-scan', id, 'car.usdz');
  return f.exists ? f.uri : null;
}

/** Entries whose model file is gone are dropped; a scan made before the list existed is adopted. */
export function reconcile(saved: CarScanEntry[], hasFile: (id: string) => boolean, legacyFront = 0, now = appNowMs()): CarScanEntry[] {
  const list = saved.filter((e) => hasFile(e.id));
  if (!list.some((e) => e.id === LEGACY_ID) && !saved.some((e) => e.id === LEGACY_ID) && hasFile(LEGACY_ID)) {
    list.unshift({ id: LEGACY_ID, name: 'My car', front: legacyFront, createdAt: now });
  }
  return list;
}

export async function listScans(): Promise<CarScanEntry[]> {
  let saved: CarScanEntry[] = [];
  try {
    const raw = await AsyncStorage.getItem(INDEX_KEY);
    if (raw) saved = JSON.parse(raw) as CarScanEntry[];
  } catch {
    saved = [];
  }
  let legacyFront = 0;
  try {
    legacyFront = Number(await AsyncStorage.getItem('car-scan-front-yaw')) || 0;
  } catch {
    legacyFront = 0;
  }
  const list = reconcile(saved, (id) => !!modelUri(id), legacyFront);
  if (JSON.stringify(list) !== JSON.stringify(saved)) await saveScans(list);
  return list;
}

export async function saveScans(list: CarScanEntry[]): Promise<void> {
  await AsyncStorage.setItem(INDEX_KEY, JSON.stringify(list)).catch(() => undefined);
}

/** Next default name: "Car 1", "Car 2" and so on, skipping names already used. */
export function defaultName(existing: CarScanEntry[]): string {
  const used = new Set(existing.map((e) => e.name));
  let n = existing.length + 1;
  while (used.has(`Car ${n}`)) n += 1;
  return `Car ${n}`;
}

export function removeModel(entry: CarScanEntry): void {
  deleteCarModel(entry.id);
}

/** Turn the model to the front it faces (0, 90, 180 or 270). The icon is a three-quarter view from above. */
export function iconAngle(frontYaw: number): { yaw: number; pitch: number } {
  return { yaw: (((frontYaw + 35) % 360) + 360) % 360, pitch: 35 };
}

/**
 * A transparent PNG of the model for the map icon, as a stored photo name. Null if a plate can be read
 * in it (it is then not used) or the model is missing.
 */
export async function modelIcon(id: string, frontYaw: number, keepPng: (uri: string) => string = (u) => keep(u, 'png')): Promise<string | null> {
  const { yaw, pitch } = iconAngle(frontYaw);
  const uri = await carSnapshot(id, yaw, pitch, 1024);
  if (!uri) return null;
  const found = await findPlates(uri);
  if (!found || found.boxes.length > 0) return null;
  const ref = keepPng(uri);
  return isStoredName(ref) ? ref : null;
}
