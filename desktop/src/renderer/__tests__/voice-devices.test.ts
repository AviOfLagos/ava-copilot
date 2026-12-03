import { describe, expect, it, vi } from 'vitest';
import { listDevices, micConstraints, openMic } from '../voice/devices';

const stream = {} as MediaStream;
const fail = (name: string) => Object.assign(new Error(name), { name });

describe('microphone and speaker choice', () => {
  it('asks for the chosen microphone exactly, always with the echo canceller', () => {
    expect(micConstraints('mic-2')).toEqual({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        deviceId: { exact: 'mic-2' },
      },
    });
    expect(micConstraints(null).audio).not.toHaveProperty('deviceId');
  });

  it('falls back to the Mac default when the chosen microphone is unplugged, but not when he said no', async () => {
    const unplugged = vi.fn(async (c: MediaStreamConstraints) => {
      if ((c.audio as MediaTrackConstraints).deviceId) throw fail('OverconstrainedError');
      return stream;
    });
    await expect(openMic(unplugged, 'headset')).resolves.toBe(stream);
    expect(unplugged).toHaveBeenCalledTimes(2);

    const refused = vi.fn(async () => {
      throw fail('NotAllowedError');
    });
    await expect(openMic(refused, 'headset')).rejects.toThrow('NotAllowedError');
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it('lists real devices only, with a name even before the microphone was allowed', () => {
    const device = (kind: MediaDeviceKind, deviceId: string, label = '') =>
      ({ kind, deviceId, label }) as MediaDeviceInfo;
    expect(
      listDevices(
        [
          device('audioinput', 'default', 'Default'),
          device('audioinput', 'a', 'MacBook Air Microphone'),
          device('audioinput', 'b'),
          device('audiooutput', 'c', 'AirPods'),
        ],
        'audioinput',
      ),
    ).toEqual([
      { id: 'a', label: 'MacBook Air Microphone' },
      { id: 'b', label: 'Microphone 2' },
    ]);
  });
});
