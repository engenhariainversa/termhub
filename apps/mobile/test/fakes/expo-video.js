/* global jest */
// `expo-video` under jest: no native player. `VideoView` is a plain view; a test sets the status.
const React = require('react');
const { View } = require('react-native');

const listeners = new Set();
const player = {
  status: 'loading',
  play: jest.fn(),
  addListener: (_event, fn) => {
    listeners.add(fn);
    return { remove: () => listeners.delete(fn) };
  },
};

module.exports = {
  useVideoPlayer: (uri, setup) => {
    React.useState(() => setup?.(player));
    player.uri = uri;
    return player;
  },
  VideoView: ({ accessibilityLabel }) => React.createElement(View, { accessibilityLabel }),
  __player: player,
  __setStatus(status) {
    listeners.forEach((fn) => fn({ status }));
  },
};
