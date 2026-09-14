/** Shareable links: program + stdin compressed into the URL hash. */

interface Shared {
  code: string;
  stdin?: string;
  language?: string;
}

const toBase64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const fromBase64Url = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

export async function encodeShare(data: Shared): Promise<string> {
  const raw = new TextEncoder().encode(JSON.stringify(data));
  if (typeof CompressionStream === "undefined") return "j=" + toBase64Url(raw);
  return "z=" + toBase64Url(await pipe(raw, new CompressionStream("deflate-raw")));
}

export async function decodeShare(hash: string): Promise<Shared | null> {
  const h = hash.replace(/^#/, "");
  try {
    if (h.startsWith("z=")) {
      const bytes = await pipe(fromBase64Url(h.slice(2)), new DecompressionStream("deflate-raw"));
      return JSON.parse(new TextDecoder().decode(bytes));
    }
    if (h.startsWith("j=")) return JSON.parse(new TextDecoder().decode(fromBase64Url(h.slice(2))));
  } catch {
    /* malformed link */
  }
  return null;
}

export async function shareUrl(data: Shared): Promise<string> {
  const url = new URL(window.location.href);
  url.hash = await encodeShare(data);
  return url.toString();
}
