jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
import { defaultName, newScanId, reconcile, iconAngle, LEGACY_ID, type CarScanEntry } from '../src/lib/carScan';

const e = (id: string, name = id): CarScanEntry => ({ id, name, front: 0, createdAt: 1 });

describe('car scan list', () => {
  it('adopts the single scan made before the list existed', () => {
    const list = reconcile([], (id) => id === LEGACY_ID, 90, 5);
    expect(list).toEqual([{ id: LEGACY_ID, name: 'My car', front: 90, createdAt: 5 }]);
  });
  it('drops entries whose file is gone and does not re-adopt a removed legacy scan', () => {
    expect(reconcile([e('a'), e('b')], (id) => id === 'b')).toEqual([e('b')]);
    expect(reconcile([e(LEGACY_ID)], () => false)).toEqual([]);
  });
  it('names new vehicles without clashing', () => {
    expect(defaultName([])).toBe('Car 1');
    expect(defaultName([e('a', 'Car 2')])).toBe('Car 3');
  });
  it('makes folder-safe ids', () => {
    expect(newScanId(1, () => 0.5)).toMatch(/^s[a-z0-9]+$/);
    expect(iconAngle(0).pitch).toBe(35);
  });
});
