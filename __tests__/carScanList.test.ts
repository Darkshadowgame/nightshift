jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
import { defaultName, newScanId, reconcile, iconAngle, LEGACY_ID, type CarScanEntry } from '../src/lib/carScan';

const e = (id: string, name = id): CarScanEntry => ({ id, name, front: 0, createdAt: 1 });

describe('car scan list', () => {
  it('adopts the single scan made before the list existed', () => {
    const list = reconcile([], (id) => id === LEGACY_ID, 90, 5);
    expect(list).toEqual([{ id: LEGACY_ID, name: 'My car', front: 90, createdAt: 5 }]);
  });
  it('keeps the saved legacy entry and its name rather than adopting it again', () => {
    const saved = [{ id: LEGACY_ID, name: 'Mum’s car', front: 180, createdAt: 2 }];
    expect(reconcile(saved, (id) => id === LEGACY_ID, 90, 5)).toEqual(saved);
  });
  it('drops entries whose file is gone and does not re-adopt a removed legacy scan', () => {
    expect(reconcile([e('a'), e('b')], (id) => id === 'b')).toEqual([e('b')]);
    expect(reconcile([e(LEGACY_ID)], () => false)).toEqual([]);
    expect(reconcile([], () => false)).toEqual([]);
  });
  it('keeps the saved order when adopting the legacy scan', () => {
    const list = reconcile([e('a')], (id) => id === 'a' || id === LEGACY_ID, 0, 9);
    expect(list.map((s) => s.id)).toEqual([LEGACY_ID, 'a']);
  });
  it('names new vehicles without clashing', () => {
    expect(defaultName([])).toBe('Car 1');
    expect(defaultName([e('a', 'Car 2')])).toBe('Car 3');
  });
  it('skips default names already taken, even when there are gaps', () => {
    expect(defaultName([e('a', 'Car 1'), e('b', 'Car 3')])).toBe('Car 4');
    expect(defaultName([e('a', 'Car 2'), e('b', 'Car 3')])).toBe('Car 4');
  });
  it('makes folder-safe ids that the native side keeps unchanged', () => {
    const id = newScanId(1, () => 0.5);
    expect(id).toMatch(/^s[a-z0-9]+$/);
    expect(id.split('').every((c) => /[A-Za-z0-9-]/.test(c))).toBe(true);
    expect(newScanId(1, () => 0)).not.toBe(newScanId(1, () => 0.99));
  });
  it('pads the random part so ids stay the same length', () => {
    expect(newScanId(1, () => 0).length).toBe(newScanId(1, () => 0.999).length);
  });
  it('turns the icon view to any front, including wrap-around past 360', () => {
    expect(iconAngle(0)).toEqual({ yaw: 35, pitch: 35 });
    expect(iconAngle(270).yaw).toBe(305);
    expect(iconAngle(340).yaw).toBe(15);
    expect(iconAngle(-90).yaw).toBe(305);
  });
});
