export function previewInspectorConfig(env: NodeJS.ProcessEnv) {
  if (!env.VERCEL || env.VERCEL_ENV !== "preview" || env.BOARD_INSPECTOR_ENABLED !== "true") {
    return undefined;
  }
  return true;
}
