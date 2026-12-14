import { requireOptionalNativeModule } from 'expo';
import { requireNativeViewManager } from 'expo-modules-core';
import type { ComponentType } from 'react';
import type { ViewProps } from 'react-native';

interface Native {
  isSupported(): boolean;
  capture(): Promise<{ folder: string }>;
  build(folder: string, id: string): Promise<{ uri: string; frames: number; framesWithPlates: number }>;
  snapshot(id: string, yaw: number, pitch: number, size: number): Promise<{ uri: string }>;
  deleteModel(id: string): void;
  addListener(name: 'onProgress', cb: (e: { stage: 'plates' | 'model' | 'check'; fraction: number }) => void): { remove(): void };
}

/** Null on web, in Expo Go, or in a build made before the 3D scan was added. */
const native = requireOptionalNativeModule<Native>('CarScan');

/** True on an iPhone build with the scan module, iOS 17 or later, and a LiDAR sensor. */
export function carScanAvailable(): boolean {
  try {
    return !!native?.isSupported();
  } catch {
    return false;
  }
}

export type ScanStage = 'plates' | 'model' | 'check';

/** Guided capture (Apple's Object Capture screen). Resolves with the temporary photo folder; rejects with code ERR_SCAN_CANCELLED if cancelled. */
export async function captureCar(): Promise<string | null> {
  if (!native) return null;
  return (await native.capture()).folder;
}

/** Blur plates in the photos, build the model for scan `id`, check it for plates. Throws if a plate can still be read. */
export async function buildCarModel(folder: string, id: string, onProgress?: (stage: ScanStage, fraction: number) => void): Promise<string | null> {
  if (!native) return null;
  const sub = onProgress ? native.addListener('onProgress', (e) => onProgress(e.stage, e.fraction)) : null;
  try {
    return (await native.build(folder, id)).uri;
  } finally {
    sub?.remove();
  }
}

/** A transparent PNG of saved scan `id` from `yaw` degrees round and `pitch` degrees above. */
export async function carSnapshot(id: string, yaw: number, pitch: number, size = 1024): Promise<string | null> {
  if (!native) return null;
  return (await native.snapshot(id, yaw, pitch, size)).uri;
}

export function deleteCarModel(id: string): void {
  native?.deleteModel(id);
}

export function isCancelled(e: unknown): boolean {
  return typeof e === 'object' && e != null && (e as { code?: string }).code === 'ERR_SCAN_CANCELLED';
}

/** The live turnable model. Null where the native view isn't in the build. */
export const CarModelView: ComponentType<ViewProps & { uri: string; yaw?: number }> | null = native
  ? requireNativeViewManager('CarScan')
  : null;
