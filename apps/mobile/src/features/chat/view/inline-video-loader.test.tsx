// An older binary takes this bundle over the air (ota-runtimes.js): the player must not be required there.
const mockLookup = jest.fn();
jest.mock('expo', () => ({ requireOptionalNativeModule: (name: string) => mockLookup(name) }));
const mockRequired = jest.fn();
jest.mock('./inline-video', () => {
  mockRequired();
  return { InlineVideo: 'InlineVideo' };
});

const load = () => {
  let found: unknown;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    found = (require('./inline-video-loader') as typeof import('./inline-video-loader')).inlineVideo();
  });
  return found;
};

beforeEach(() => jest.clearAllMocks());

it('without the native module there is no player, and expo-video is never imported', () => {
  mockLookup.mockReturnValue(null);
  expect(load()).toBeNull();
  expect(mockLookup).toHaveBeenCalledWith('ExpoVideo');
  expect(mockRequired).not.toHaveBeenCalled();
});

it('with it, the player is loaded', () => {
  mockLookup.mockReturnValue({});
  expect(load()).toBe('InlineVideo');
});
