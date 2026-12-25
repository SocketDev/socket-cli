// In-memory tests wait for real frames but don't need a display's refresh cap.
// Leave process signals to the test runner. Removing OpenTUI's SIGPIPE
// handler on dispose can make a closed browser socket kill the worker.
export const testFrames = { exitSignals: [], targetFps: 1000, maxFps: 1000 }
export const leftClick = [0, { delayMs: 0 }] as const
