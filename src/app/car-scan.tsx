import { useCallback, useEffect, useState } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { buildCarModel, captureCar, CarModelView, carScanAvailable, isCancelled, type ScanStage } from '../../modules/plate-redactor/carScan';
import { Button, Card, Chip, DsText, PAGE_WITH_BAR } from '../components/ds';
import { defaultName, listScans, modelIcon, modelUri, newScanId, removeModel, saveScans, type CarScanEntry } from '../lib/carScan';
import { navIconOf } from '../lib/driveView';
import { useStore } from '../lib/store';
import { COLOR, SPACING } from '../theme';

const STAGE_TEXT: Record<ScanStage, string> = {
  plates: 'Blurring number plates in your photos',
  model: 'Building the 3D model',
  check: 'Checking the model for plates',
};

/**
 * Scan your own cars in 3D (iPhone with LiDAR, iOS 17+). Walk round one with Apple's guided capture; the
 * plates are blurred in the photos before the model is built, the model is checked again for plates, and
 * it stays on this phone. Each vehicle keeps its own scan. Any of them can be turned in your hand and used as your map icon.
 */
export default function CarScan() {
  const { settings, setSettings } = useStore();
  const supported = carScanAvailable();
  const [scans, setScans] = useState<CarScanEntry[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    listScans().then((list) => {
      setScans(list);
      setSelected((cur) => cur ?? list[0]?.id ?? null);
    });
  }, []);

  const current = scans.find((s) => s.id === selected) ?? null;
  const uri = current ? modelUri(current.id) : null;

  const update = (next: CarScanEntry[]) => {
    setScans(next);
    saveScans(next);
  };

  const turn = () => {
    if (!current) return;
    update(scans.map((s) => (s.id === current.id ? { ...s, front: (s.front + 90) % 360 } : s)));
  };

  const scan = useCallback(
    async (replace?: CarScanEntry) => {
      setError(null);
      setNote(null);
      try {
        const folder = await captureCar();
        if (!folder) return;
        const id = replace?.id ?? newScanId();
        setBusy(STAGE_TEXT.plates);
        await buildCarModel(folder, id, (stage, fraction) => setBusy(`${STAGE_TEXT[stage]} (${Math.round(fraction * 100)}%)`));
        if (!modelUri(id)) throw new Error("The scan didn't finish. Try again in good light.");
        const next = replace ? scans : [...scans, { id, name: defaultName(scans), front: 0, createdAt: Date.now() }];
        update(next);
        setSelected(id);
      } catch (e) {
        if (!isCancelled(e)) setError(e instanceof Error ? e.message : "The scan didn't work. Try again in good light.");
      } finally {
        setBusy(null);
      }
    },
    [scans],
  );

  const useAsIcon = async () => {
    if (!current) return;
    setError(null);
    setNote(null);
    setBusy('Making your icon');
    try {
      const ref = await modelIcon(current.id, current.front);
      if (!ref) {
        setError('A number plate was still readable in the icon, so it was not used. Scan again and keep the plates in view for part of the walk round, so they can be blurred.');
        return;
      }
      setSettings({ navIcon: { shape: 'photo', colour: navIconOf(settings.navIcon).colour, photo: ref } });
      setNote(`Done. ${current.name} is now your map icon.`);
    } catch {
      setError("Couldn't make the icon.");
    } finally {
      setBusy(null);
    }
  };

  const rename = () => {
    if (!current) return;
    Alert.prompt('Name this vehicle', undefined, (text) => {
      const name = text?.trim();
      if (name) update(scans.map((s) => (s.id === current.id ? { ...s, name: name.slice(0, 40) } : s)));
    }, 'plain-text', current.name);
  };

  const remove = () => {
    if (!current) return;
    Alert.alert(`Delete ${current.name}?`, 'The 3D model is removed from this phone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          removeModel(current);
          const next = scans.filter((s) => s.id !== current.id);
          update(next);
          setSelected(next[0]?.id ?? null);
          setNote(null);
        },
      },
    ]);
  };

  return (
    <View style={{ flex: 1, backgroundColor: COLOR.surface.bg }}>
      <ScrollView contentContainerStyle={PAGE_WITH_BAR}>
        <DsText v="titleLg" accessibilityRole="header">
          Your cars in 3D
        </DsText>
        {!supported ? (
          <Card>
            <DsText v="body">3D scanning needs an iPhone with LiDAR (Pro models) on iOS 17 or later, and the latest Slipstream build.</DsText>
          </Card>
        ) : (
          <>
            {scans.length > 1 ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.sm }}>
                {scans.map((s) => (
                  <Chip key={s.id} label={s.name} raw on={s.id === selected} role="radio" onPress={() => setSelected(s.id)} />
                ))}
              </View>
            ) : null}
            {current && uri && CarModelView ? (
              <>
                <View style={{ height: 320, borderRadius: 16, overflow: 'hidden', backgroundColor: COLOR.surface.card }}>
                  <CarModelView uri={uri} yaw={current.front + 25} style={{ flex: 1 }} />
                </View>
                <DsText v="caption">{current.name}. Drag to turn it, pinch to zoom. If the front is on the wrong side, tap Turn the front.</DsText>
                <View style={{ flexDirection: 'row', gap: SPACING.sm }}>
                  <Button label="Turn the front" tier="secondary" size="sm" onPress={turn} />
                  <Button label="Rename" tier="secondary" size="sm" onPress={rename} />
                </View>
              </>
            ) : (
              <Card>
                <DsText v="body">Walk slowly round your car with the phone and Slipstream builds a 3D model of it, on the phone. It takes a few minutes. You can scan more than one vehicle.</DsText>
                <DsText v="caption">Number plates are blurred in the photos before the model is built and the model is checked again afterwards. It is never uploaded.</DsText>
              </Card>
            )}
          </>
        )}
        {busy ? <DsText v="secondary">{busy}</DsText> : null}
        {error ? (
          <DsText v="caption" tone="danger">
            {error}
          </DsText>
        ) : null}
        {note ? <DsText v="caption">{note}</DsText> : null}
        {current ? (
          <View style={{ flexDirection: 'row', gap: SPACING.sm }}>
            <Button label="Scan this car again" tier="secondary" size="sm" busy={!!busy} onPress={() => scan(current)} />
            <Button label="Delete the scan" tier="secondary" size="sm" onPress={remove} />
          </View>
        ) : null}
      </ScrollView>
      {supported ? (
        <View style={{ padding: SPACING.screen, gap: SPACING.sm }}>
          {current ? <Button label="Use as my map icon" busy={!!busy} onPress={useAsIcon} /> : null}
          <Button label={current ? 'Scan another vehicle' : 'Start scanning'} tier={current ? 'secondary' : 'primary'} busy={!!busy} onPress={() => scan()} />
        </View>
      ) : null}
    </View>
  );
}
