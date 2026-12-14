export function previewInspectorConfig(env: NodeJS.ProcessEnv) {
  if (!env.VERCEL || env.VERCEL_ENV !== "preview" || env.BOARD_INSPECTOR_ENABLED !== "true") {
    return undefined;
  }
  const password = env.BOARD_INSPECTOR_PASSWORD?.trim();
  if (!password || password.length < 20) {
    throw new Error("Set BOARD_INSPECTOR_PASSWORD to at least 20 characters for the Board preview");
  }
  return { password };
}
