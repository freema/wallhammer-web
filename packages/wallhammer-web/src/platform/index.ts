// Layer 1, platform: the only place that touches the browser. Canvas size, raw input, the frame loop and real time,
// workers and the keyed share across them, stores that outlive the page, the page's global object and address for a
// script interface (`exposeGlobal`, `addressHash`), the page's parameters (`pageParams`), keys bound to actions
// (`bindKeys`), and the marks panel, a developer tool (marks/).

export { canvasPixelRatio, observeCanvasSize, resizeCanvas, syncCanvasSize } from './canvas.ts';
export type { Canvas, CanvasSizeTarget } from './canvas.ts';
export { bindPixelSize } from './pixel-canvas.ts';
export type { PixelSizeBinding, PixelSizeOptions } from './pixel-canvas.ts';
export { bindCameraInput, bindOrbitInput } from './input.ts';
export type { CameraInputOptions, OrbitControl, OrbitInputOptions, PointerPlace, PointerTool, ToolGesture, ViewChangeKind, ViewControl } from './input.ts';
export { FrameLoop, pageHidden } from './loop.ts';
export type { FrameLoopOptions, LoopClock } from './loop.ts';
export { WorkerPool, fetchBytes, hardwareThreads, serveWorker, workersAvailable } from './worker.ts';
export type { WorkerAnswer, WorkerJob, WorkerPoolShare, WorkerThreadStats } from './worker.ts';
export { KeyedShare, serveShareBuilder } from './share.ts';
export type { KeyedShareOptions, KeyedShareStats, ShareCodec, SharedKeyStats } from './share.ts';
export { forgetSharedValue, hasSharedValue, provideShared, sharedValue, threadShareTotals } from './share-thread.ts';
export { trackHeldKeys } from './keys.ts';
export type { HeldKeys } from './keys.ts';
export { bindPresses } from './press-input.ts';
export type { PressOptions, PressZone, Presses } from './press-input.ts';
export { liveText } from './live-text.ts';
export { FloatingTexts, PinnedLabels } from './map-overlay.ts';
export type { FloatingTextOptions, LabelForm, FloatingTextsOptions, OverlayView, PinnedLabel, PinnedLabelOptions, PinnedLabelsOptions } from './map-overlay.ts';
export { TouchDeck } from './touch-deck.ts';
export type { DeckLayout, DeckPad, DeckPadOptions, TouchDeckOptions } from './touch-deck.ts';
export { Haptics, keepAwake } from './handheld.ts';
export { SoundDesk } from './sound.ts';
export type { Drone, DroneOptions, NoiseOptions, SoundBus, StepClock, ToneOptions } from './sound.ts';
export { bindKeys } from './bind-keys.ts';
export type { BindKeysOptions } from './bind-keys.ts';
export { pageParams } from './page-params.ts';
export type { PageParams, PageParamsOptions, PageParamValue } from './page-params.ts';
export { DEFAULT_FREE_KEYS, bindFreeInput } from './free-input.ts';
export type { FreeControl, FreeInput, FreeInputOptions, FreeKeys } from './free-input.ts';
export { openByteStore } from './byte-store.ts';
export type { ByteStore } from './byte-store.ts';
export type { KeptStore, KeptStoreOptions, KeptStoreStats } from './kept-store.ts';
export { fileStoreAvailable, openFileStore } from './file-store.ts';
export { memoryShelf, openMemoryStore } from './memory-store.ts';
export type { MemoryShelf } from './memory-store.ts';
export { watchContextLoss } from './context-loss.ts';
export type { ContextLossHandlers } from './context-loss.ts';
export { DEFAULT_WALK_KEYS, bindWalkInput } from './walk-input.ts';
export type { WalkInput, WalkInputOptions, WalkInputState, WalkKeys, WalkView } from './walk-input.ts';
export { addressHash, exposeGlobal } from './page-global.ts';
export { installMarking } from './marks/ui.ts';
export type { MarkingApi } from './marks/ui.ts';
export type { MarkHost, MarkingOptions } from './marks/host.ts';
export { MARK_STATUS_COLOURS } from './marks/pins.ts';
export { captureCanvas } from './marks/capture.ts';
export type { CanvasCapture } from './marks/capture.ts';
export { markStore } from './marks/store.ts';
export type { MarkStore } from './marks/store.ts';
export { hashParam, pageMarking } from './marks/page.ts';
export type { PageMarking } from './marks/page.ts';
