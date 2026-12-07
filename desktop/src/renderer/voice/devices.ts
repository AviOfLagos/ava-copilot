import { useEffect, useState } from 'react';

/**
 * Which microphone and which speaker the app uses (docs/desktop-voice.md, "Microphone and speaker"). About this Mac,
 * so kept in the window like the Mac voice, not in the records shared with Chrome. Nothing chosen, or the chosen one
 * unplugged: the Mac's default, so voice never stops working because a headset is gone.
 */

export const MIC_KEY = 'ava.microphone';
export const SPEAKER_KEY = 'ava.speaker';

export type DeviceKind = 'audioinput' | 'audiooutput';
const KEYS: Record<DeviceKind, string> = { audioinput: MIC_KEY, audiooutput: SPEAKER_KEY };

export const chosenDevice = (kind: DeviceKind): string | null => localStorage.getItem(KEYS[kind]);
export const chooseDevice = (kind: DeviceKind, id: string | null) =>
  id ? localStorage.setItem(KEYS[kind], id) : localStorage.removeItem(KEYS[kind]);

// What every microphone in the app asks for: the echo canceller above all (src/renderer/voice/echo.ts)
const CLEANUP = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } as const;

export function micConstraints(deviceId: string | null): MediaStreamConstraints {
  return { audio: deviceId ? { ...CLEANUP, deviceId: { exact: deviceId } } : { ...CLEANUP } };
}

// Sent when a microphone opened: the device names can be read now (Chromium hides them until it is allowed)
export const DEVICES_EVENT = 'ava-devices';

type GetUserMedia = (constraints: MediaStreamConstraints) => Promise<MediaStream>;

/**
 * The microphone he chose, or the Mac's default when it is gone. A refusal (the microphone is off for Ava) is not
 * retried with another device: it is his answer.
 */
export async function openMic(
  get: GetUserMedia = constraints => navigator.mediaDevices.getUserMedia(constraints),
  chosen: string | null = chosenDevice('audioinput'),
): Promise<MediaStream> {
  const opened = await (async () => {
    if (!chosen) return get(micConstraints(null));
    try {
      return await get(micConstraints(chosen));
    } catch (error) {
      const name = (error as { name?: string } | null)?.name;
      if (name !== 'OverconstrainedError' && name !== 'NotFoundError') throw error;
      return get(micConstraints(null));
    }
  })();
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(DEVICES_EVENT));
  return opened;
}

export interface AudioDevice {
  id: string;
  label: string;
}

/** The devices of one kind, without the "default" and "communications" aliases (the empty choice is the default). */
export function listDevices(devices: readonly MediaDeviceInfo[], kind: DeviceKind): AudioDevice[] {
  return devices
    .filter(
      device => device.kind === kind && device.deviceId && !['default', 'communications'].includes(device.deviceId),
    )
    .map((device, index) => ({
      id: device.deviceId,
      label: device.label || (kind === 'audioinput' ? `Microphone ${index + 1}` : `Speaker ${index + 1}`),
    }));
}

/** The Mac's microphones and speakers, kept up to date as headsets come and go. */
export function useAudioDevices(): { inputs: AudioDevice[]; outputs: AudioDevice[] } {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    const media = navigator.mediaDevices;
    if (!media?.enumerateDevices) return;
    let live = true;
    const read = () =>
      void media
        .enumerateDevices()
        .then(list => live && setDevices(list))
        .catch(() => undefined);
    media.addEventListener('devicechange', read);
    window.addEventListener(DEVICES_EVENT, read);
    window.addEventListener('focus', read);
    read();
    return () => {
      live = false;
      media.removeEventListener('devicechange', read);
      window.removeEventListener(DEVICES_EVENT, read);
      window.removeEventListener('focus', read);
    };
  }, []);
  return { inputs: listDevices(devices, 'audioinput'), outputs: listDevices(devices, 'audiooutput') };
}
