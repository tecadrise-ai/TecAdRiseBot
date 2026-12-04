/** Renderer webPreferences for the main window. sandbox stays false (preload needs Node). */
export const MAIN_WINDOW_WEB_PREFERENCES = {
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: false,
} as const;
