import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { buildCarModel, captureCar, CarModelView, carScanAvailable, isCancelled, type ScanStage } from '../../modules/plate-redactor/carScan';
import { Button, Card, DsText, PAGE_WITH_BAR } from '../components/ds';
import { modelIcon, modelUri, removeModel } from '../lib/carScan';
import { navIconOf } from '../lib/driveView';
import { keep } from '../lib/photos';
import { useStore } from '../lib/store';
import { COLOR, SPACING } from '../theme';

const FRONT_KEY = 'car-scan-front-yaw';
const STAGE_TEXT: Record<ScanStage, string> = {
  plates: 'Blurring number plates in your photos',
  model: 'Building the 3D model',
  check: 'Checking the model for plates',
};

/**
 * Scan your own car in 3D (iPhone with LiDAR, iOS 17+). Walk round it with Apple's guided capture; the
 * plates are blurred in the photos before the model is built, the model is checked again for plates, and
 * it stays on this phone. Then it can be turned in your hand and used as your map icon.
 */
export default function CarScan() {
  const { settings, setSettings } = useStore();
  const supported = carScanAvailable();
  const [uri, setUri] = useState<string | null>(() => modelUri());
  const [front, setFront] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    AsyncStorage.getItem(FRONT_KEY).then((v) => v && setFront(Number(v) || 0)).catch(() => undefined);
  }, []);

  const turn = () => {
    const next = (front + 90) % 360;
    setFront(next);
    AsyncStorage.setItem(FRONT_KEY, String(next)).catch(() => undefined);
  };

  const scan = useCallback(async () => {
    setError(null);
    setNote(null);
    try {
      const folder = await captureCar();
      if (!folder) return;
      setBusy(STAGE_TEXT.plates);
      const built = await buildCarModel(folder, (stage, fraction) => setBusy(`${STAGE_TEXT[stage]} (${Math.round(fraction * 100)}%)`));
      setUri(built ?? modelUri());
    } catch (e) {
      if (!isCancelled(e)) setError(e instanceof Error ? e.message : "The scan didn't work. Try again in good light.");
    } finally {
      setBusy(null);
    }
  }, []);

  const useAsIcon = async () => {
    setError(null);
    setNote(null);
    setBusy('Making your icon');
    try {
      const ref = await modelIcon(front, (png) => keep(png, 'png'));
      if (!ref) {
        setError('A number plate was still readable in the icon, so it was not used. Scan again and keep the plates in view for part of the walk round, so they can be blurred.');
        return;
      }
      setSettings({ navIcon: { shape: 'photo', colour: navIconOf(settings.navIcon).colour, photo: ref } });
      setNote('Done. This is now your map icon.');
    } catch {
      setError("Couldn't make the icon.");
    } finally {
      setBusy(null);
    }
  };

  const remove = () => {
    removeModel();
    setUri(null);
    setNote(null);
  };

  return (
    <View style={{ flex: 1, backgroundColor: COLOR.surface.bg }}>
      <ScrollView contentContainerStyle={PAGE_WITH_BAR}>
        <DsText v="titleLg" accessibilityRole="header">
          Your car in 3D
        </DsText>
        {!supported ? (
          <Card>
            <DsText v="body">3D scanning needs an iPhone with LiDAR (Pro models) on iOS 17 or later, and the latest Slipstream build.</DsText>
          </Card>
        ) : uri && CarModelView ? (
          <>
            <View style={{ height: 320, borderRadius: 16, overflow: 'hidden', backgroundColor: COLOR.surface.card }}>
              <CarModelView uri={uri} yaw={front + 25} style={{ flex: 1 }} />
            </View>
            <DsText v="caption">Drag to turn it, pinch to zoom. If the front is on the wrong side, tap Turn the front.</DsText>
            <Button label="Turn the front" tier="secondary" size="sm" onPress={turn} />
          </>
        ) : (
          <Card>
            <DsText v="body">Walk slowly round your car with the phone and Slipstream builds a 3D model of it, on the phone. It takes a few minutes.</DsText>
            <DsText v="caption">Number plates are blurred in the photos before the model is built and the model is checked again afterwards. It is never uploaded.</DsText>
          </Card>
        )}
        {busy ? <DsText v="secondary">{busy}</DsText> : null}
        {error ? (
          <DsText v="caption" tone="danger">
            {error}
          </DsText>
        ) : null}
        {note ? <DsText v="caption">{note}</DsText> : null}
        {uri ? <Button label="Delete the scan" tier="secondary" size="sm" onPress={remove} /> : null}
      </ScrollView>
      {supported ? (
        <View style={{ padding: SPACING.screen, gap: SPACING.sm }}>
          {uri ? <Button label="Use as my map icon" busy={!!busy} onPress={useAsIcon} /> : null}
          <Button label={uri ? 'Scan again' : 'Start scanning'} tier={uri ? 'secondary' : 'primary'} busy={!!busy} onPress={scan} />
        </View>
      ) : null}
    </View>
  );
}
