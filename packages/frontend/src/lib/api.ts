import type { LanguageInfo, RunRequest, Trace } from "@codelens/core";

export class ApiError extends Error {}

export async function runProgram(req: RunRequest, signal?: AbortSignal): Promise<Trace> {
  let res: Response;
  try {
    res = await fetch("/api/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
      signal,
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError("Cannot reach the CodeLens server. Is it running on port 8000? (npm run dev)");
  }
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      if (typeof body.detail === "string") detail = body.detail;
      else if (Array.isArray(body.detail)) detail = body.detail.map((d: { msg: string }) => d.msg).join("; ");
    } catch {
      /* non-JSON error body */
    }
    throw new ApiError(`Server error: ${detail}`);
  }
  return (await res.json()) as Trace;
}

export async function fetchLanguages(): Promise<LanguageInfo[]> {
  const res = await fetch("/api/languages");
  if (!res.ok) throw new ApiError("Failed to load languages");
  return (await res.json()).languages as LanguageInfo[];
}
