/**
 * Inside Claude: the FinPlan data and the legacy encrypted copies live on the website's FinPlan Cloud, reached as a Claude connector
 * (claude.ai → Settings → Connectors → Add custom connector → "FinPlan Cloud", https://finplan.bimabearing.cloud/mcp).
 * One account for FinPlan in Claude and on the website (server/server.mjs). Payloads move in parts of ≤150 000 characters per tool call.
 */
import type { CloudFile, CloudStore } from './claudeCloud';
import { connectorAvailable } from './market';

export const CONNECTOR = 'FinPlan Cloud';
/** Display names the connector may have in Claude (it's whatever the user typed when adding it). */
export const CONNECTOR_NAMES = [CONNECTOR, 'Finplan', 'FinPlan'];
let named = CONNECTOR_NAMES[0];
/** Call a connector tool under its display name: the last name that worked, then the others. */
export async function callNamed(mcp: any, tool: string, input: Record<string, unknown>, opts: unknown) {
  let last: any;
  for (const n of [named, ...CONNECTOR_NAMES.filter((x) => x !== named)]) {
    try { const r = await mcp.callTool(n, tool, input, opts); named = n; return r; }
    catch (e: any) { last = e; if (!/server_not_connected|not_granted|not_declared|unknown server|not_connected/i.test(`${e?.code} ${e?.message}`)) throw e; }
  }
  throw last;
}
export const CONNECTOR_URL = 'https://finplan.bimabearing.cloud/mcp';
const PART = 150_000;
const fresh = { cache: { staleTime: 0, gcTime: 0 } };

export class ConnectorMissing extends Error {
  constructor(m = `Add the ${CONNECTOR} connector in Claude (Settings → Connectors → Add custom connector, URL ${CONNECTOR_URL}) and allow FinPlan to use it.`) { super(m); this.name = 'ConnectorMissing'; }
}
const MISSING = /server_not_connected|not_granted|unauthori[sz]ed|auth|consent|revoked|not_connected|forbidden/i;

export async function call(tool: string, input: Record<string, unknown>): Promise<any> {
  const mcp = await connectorAvailable();
  if (!mcp) throw new ConnectorMissing();
  try {
    const r = await callNamed(mcp, tool, input, fresh);
    let p = r?.payload;
    if (typeof p === 'string') { try { p = JSON.parse(p); } catch { /* */ } }
    if (p?.content && !p.files && !p.data && !p.file && !p.upload_id) { // raw MCP result
      const t = p.content?.[0]?.text; if (p.isError) throw new Error(t || 'FinPlan Cloud error');
      try { p = JSON.parse(t); } catch { /* */ }
    }
    return p;
  } catch (e: any) {
    if (e instanceof ConnectorMissing) throw e;
    if (MISSING.test(String(e?.code || '')) || MISSING.test(String(e?.message || '')) && !/Wrong/.test(String(e?.message))) throw new ConnectorMissing();
    throw new Error(e?.message || 'FinPlan Cloud connector error');
  }
}

/** Read a payload the server serves in parts: `tool` takes {offset, length} and returns {size, data}. */
export async function readParts(tool: string, input: Record<string, unknown> = {}): Promise<string> {
  let out = '', off = 0, size = Infinity;
  while (off < size) {
    const r = await call(tool, { ...input, offset: off, length: PART });
    size = Number(r?.size) || 0; const d = String(r?.data ?? '');
    if (!d && off < size) throw new Error('FinPlan Cloud returned an empty part');
    out += d; off += d.length;
  }
  return out;
}
/** Send a string in parts of ≤150 000 characters; `last` is added to the final call. Returns the final answer. */
export async function writeParts(tool: string, body: string, last: Record<string, unknown> = {}): Promise<any> {
  let upload_id: string | undefined; let res: any;
  const n = Math.max(1, Math.ceil(body.length / PART));
  for (let i = 0; i < n; i++) {
    const done = i === n - 1;
    res = await call(tool, { ...(upload_id ? { upload_id } : {}), data: body.slice(i * PART, (i + 1) * PART), done, ...(done ? last : {}) });
    upload_id = res?.upload_id;
  }
  return res;
}

export const connectorStore: CloudStore = {
  async list(): Promise<CloudFile[]> { return ((await call('list_sync_copies', {}))?.files || []) as CloudFile[]; },
  download: (id) => readParts('read_sync_copy', { id }),
  async upload(body, meta, id) {
    const r = await writeParts('write_sync_copy', body, { ...(id ? { id } : {}), ...(meta.name ? { name: meta.name } : {}), appProperties: meta.appProperties });
    if (!r?.file?.id) throw new Error('FinPlan Cloud did not confirm the save');
    return r.file as CloudFile;
  },
  async remove(id) { await call('delete_sync_copy', { id }); },
};
