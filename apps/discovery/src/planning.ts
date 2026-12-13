import type { DiscoveryDocument } from "./contract.ts";

export async function sendToPlanning(
  document: DiscoveryDocument,
  url: string | undefined = process.env.PLANNING_URL,
): Promise<{ sent: boolean; status?: number }> {
  if (!url) return { sent: false };
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(document),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new Error(
      `Planning request to ${url} failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
  if (!response.ok) {
    throw new Error(`Planning at ${url} responded with HTTP ${response.status}`);
  }
  return { sent: true, status: response.status };
}
