import { File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { carSnapshot, deleteCarModel } from '../../modules/plate-redactor/carScan';
import { findPlates } from './photos';
import { isStoredName } from './photoRefs';

/**
 * Your 3D scan. The model is one file in the documents folder (car-scan/car.usdz), made and kept on
 * this phone; nothing here uploads it. The plates are blurred in the scan photos before the model is
 * built (CarScanModule.swift), and every picture taken of the model is checked for plates again.
 */
const native = Platform.OS === 'ios';

export function modelUri(): string | null {
  if (!native) return null;
  const f = new File(Paths.document, 'car-scan', 'car.usdz');
  return f.exists ? f.uri : null;
}

export function removeModel(): void {
  deleteCarModel();
}

/** Turn the model to the front it faces (0, 90, 180 or 270). The icon is a three-quarter view from above. */
export function iconAngle(frontYaw: number): { yaw: number; pitch: number } {
  return { yaw: (((frontYaw + 35) % 360) + 360) % 360, pitch: 35 };
}

/**
 * A transparent PNG of the model for the map icon, as a stored photo name. Null if a plate can be read
 * in it (it is then not used) or the model is missing.
 */
export async function modelIcon(frontYaw: number, keepPng: (uri: string) => string): Promise<string | null> {
  const { yaw, pitch } = iconAngle(frontYaw);
  const uri = await carSnapshot(yaw, pitch, 1024);
  if (!uri) return null;
  const found = await findPlates(uri);
  if (!found || found.boxes.length > 0) return null;
  const ref = keepPng(uri);
  return isStoredName(ref) ? ref : null;
}
