// Shared Electron mock for desktop unit tests. Both the egress proxy and window
// appearance tests call mock.module("electron"), which is process-global in
// Bun. Keeping one mock object and one state container avoids whichever test
// file installs its mock last hiding the exports the other file needs.

export type MockLoginListener = (
  event: { preventDefault(): void },
  webContents: unknown,
  details: unknown,
  authInfo: { isProxy: boolean; host: string; port: number },
  callback: (username?: string, password?: string) => void,
) => void

export type MockWindow = {
  destroyed?: boolean
  sent?: Array<{ channel: string; value: unknown }>
  isDestroyed?(): boolean
  setBackgroundColor?(color: string): void
  invalidateShadow?(): void
  webContents?: { send(channel: string, value: unknown): void }
}

class MockNotification {
  static isSupported() {
    return true
  }
  readonly title: string
  readonly body: string
  shown = false
  readonly listeners = new Map<string, () => void>()
  constructor(options: { title?: string; body?: string }) {
    this.title = options.title ?? ""
    this.body = options.body ?? ""
    electronMockState.notifications.push(this)
  }
  on(event: string, listener: () => void) {
    this.listeners.set(event, listener)
  }
  show() {
    this.shown = true
  }
}

export const electronMockState = {
  windows: [] as MockWindow[],
  appListeners: new Map<string, Set<MockLoginListener>>(),
  ipcHandlers: new Map<string, (...args: unknown[]) => unknown>(),
  proxyCalls: [] as Array<Record<string, unknown>>,
  notifications: [] as MockNotification[],
  setProxyImpl: async (config: Record<string, unknown>) => {
    electronMockState.proxyCalls.push(config)
  },
  resolveProxyResult: "DIRECT",
  theme: { dark: true },
  stored: new Map<string, unknown>(),
  writes: [] as Array<[string, unknown]>,
}

const noop = () => undefined
const disposable = () => ({ dispose: noop })

export const electronMock = {
  app: {
    isPackaged: false,
    getAppPath: () => "/app",
    getPath: () => "/tmp/larpcode-test",
    dock: undefined,
    on: (event: string, listener: MockLoginListener) => {
      const set = electronMockState.appListeners.get(event) ?? new Set()
      set.add(listener)
      electronMockState.appListeners.set(event, set)
    },
    off: (event: string, listener: MockLoginListener) => {
      electronMockState.appListeners.get(event)?.delete(listener)
    },
  },
  BrowserWindow: {
    getAllWindows: () => electronMockState.windows,
  },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      electronMockState.ipcHandlers.set(channel, handler)
    },
    removeHandler: (channel: string) => {
      electronMockState.ipcHandlers.delete(channel)
    },
  },
  Notification: MockNotification,
  session: {
    defaultSession: {
      setProxy: (config: Record<string, unknown>) => electronMockState.setProxyImpl(config),
      resolveProxy: async () => electronMockState.resolveProxyResult,
    },
  },
  nativeImage: {
    createFromPath: () => ({ isEmpty: () => true }),
  },
  systemPreferences: {
    getColor: () => "#000000",
  },
  nativeTheme: {
    get shouldUseDarkColors() {
      return electronMockState.theme.dark
    },
    themeSource: "system",
  },
  shell: {
    openExternal: async () => undefined,
    openPath: async () => "",
    showItemInFolder: noop,
  },
  dialog: {
    showMessageBox: async () => ({ response: 0, checkboxChecked: false }),
    showMessageBoxSync: () => 0,
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true, filePath: undefined }),
  },
  clipboard: {
    writeText: noop,
    readText: () => "",
  },
  webContents: {
    getAllWebContents: () => [],
    fromId: () => undefined,
  },
  screen: {
    getPrimaryDisplay: () => ({ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 }),
    getAllDisplays: () => [],
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    getDisplayMatching: () => ({ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 }),
    on: noop,
    off: noop,
  },
  Menu: {
    buildFromTemplate: () => ({ popup: noop }),
    setApplicationMenu: noop,
  },
  crashReporter: {
    start: noop,
  },
  netLog: {
    startLogging: noop,
    stopLogging: async () => undefined,
  },
  powerMonitor: {
    on: noop,
    off: noop,
    getSystemIdleTime: () => 0,
  },
  MessageChannelMain: class {},
  protocol: {
    handle: noop,
    registerSchemesAsPrivileged: noop,
  },
  net: {
    fetch: async () => new Response(null),
  },
  contextBridge: {
    exposeInMainWorld: noop,
  },
  ipcRenderer: {
    invoke: async () => undefined,
    on: noop,
    off: noop,
    send: noop,
    addListener: noop,
    removeListener: noop,
  },
  webUtils: {
    getPathForFile: () => "",
  },
  BaseWindow: class {},
  View: class {},
  WebContentsView: class {},
  ImageView: class {},
  default: undefined as unknown,
}
electronMock.default = electronMock
