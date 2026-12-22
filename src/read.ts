/** Reads a body up to a limit. The declared length cannot be trusted, so the bytes are counted. Null means too large. */
export async function readCapped(res: Response, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(res.headers.get("content-length") ?? 0) > max) { await res.body?.cancel(); return null; }
  if (!res.body) return new Uint8Array();
  const parts: Uint8Array[] = [], reader = res.body.getReader();
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { await reader.cancel(); return null; }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

export async function readJson(res: Response, max: number): Promise<any> {
  const bytes = await readCapped(res, max);
  if (!bytes) throw new Error("too large");
  return JSON.parse(new TextDecoder().decode(bytes));
}
