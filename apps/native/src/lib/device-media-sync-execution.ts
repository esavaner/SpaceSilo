import { AppRegistry, AppState, Platform } from 'react-native';

type Stop = { token: string; cancel: boolean; at: number };
type NativeExecution = {
  claim(token: string, scheduled: boolean): Promise<boolean>;
  begin(token: string, channel: string, title: string, body: string, cancel: string): Promise<boolean>;
  progress(token: string, body: string): Promise<void>;
  release(token: string): Promise<void>;
  addListener(event: 'stop', callback: (event: Stop) => void): { remove(): void };
};

function nativeExecution() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { requireOptionalNativeModule } = require('expo') as typeof import('expo');
  return requireOptionalNativeModule<NativeExecution>('StowfinchMediaSync');
}

let claimed = false;
let registered = false;

// Only execution lifetime crosses the native boundary. A scheduled callback
// and a returning app must never independently start the same transfer.
export async function claimSyncExecution(
  token: string,
  scheduled: boolean,
  stop: (cancel: boolean, delayedMs: number) => void,
  native = nativeExecution()
) {
  if (claimed || (scheduled && !native)) return null;
  claimed = true;
  let closed = false;
  let stopped = false;
  let extended = false;
  const interrupt = (cancel: boolean, delayedMs = 0) => {
    if (closed || stopped) return;
    stopped = true;
    stop(cancel, delayedMs);
  };
  let subscription: { remove(): void } | undefined;
  let lifecycle: { remove(): void } | undefined;
  const release = async () => {
    if (closed) return;
    closed = true;
    lifecycle?.remove();
    subscription?.remove();
    try {
      await native?.release(token);
    } finally {
      claimed = false;
    }
  };
  try {
    subscription = native?.addListener('stop', (event) => {
      if (event.token === token) interrupt(event.cancel, Math.max(0, Date.now() - event.at));
    });
    if (native && !(await native.claim(token, scheduled))) {
      subscription?.remove();
      claimed = false;
      return null;
    }
    lifecycle = AppState.addEventListener('change', (state) => {
      if (scheduled ? state === 'active' : state === 'background' && !extended) interrupt(false);
    });
    if (!scheduled && AppState.currentState === 'background') interrupt(false);
    return {
      release,
      interrupt,
      async begin(channel: string, title: string, body: string, cancel: string) {
        if (!native || closed || stopped || scheduled) return false;
        if (Platform.OS === 'android' && !registered) {
          // Native release finishes this task. It keeps timers alive without
          // launching a second runner or creating another React context.
          AppRegistry.registerHeadlessTask('StowfinchBackupTimers', () => () => new Promise<void>(() => {}));
          registered = true;
        }
        extended = await native.begin(token, channel, title, body, cancel);
        return extended && !closed && !stopped;
      },
      async progress(body: string) {
        if (!closed && !stopped) await native?.progress(token, body);
      },
    };
  } catch (error) {
    await release();
    throw error;
  }
}

export type SyncExecution = NonNullable<Awaited<ReturnType<typeof claimSyncExecution>>>;
