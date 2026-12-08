import { describe, it, expect, afterEach } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import {
  uniqueId,
  uniqueNick,
  X3Client,
  PRIMARY_SERVER,
  SECONDARY_SERVER,
  setupTestAccount,
  releaseTestAccount,
  bouncerDisableHold,
  isSecondaryServerAvailable,
} from '../helpers/index.js';

/**
 * WEBPUSH LIST and WEBPUSH UNREGISTER <id|*> -- nefarious extensions to
 * draft/webpush (evilnet/nefarious2 PR 332):
 *
 *   WEBPUSH LIST
 *     :server WEBPUSH LIST <id> <armed> <endpoint>   one per subscription
 *     :server WEBPUSH LIST *                          end
 *   WEBPUSH UNREGISTER <id>   echoed as WEBPUSH UNREGISTER <endpoint>
 *   WEBPUSH UNREGISTER *      echoed as WEBPUSH UNREGISTER *
 *
 * <id> is the first 16 hex characters of SHA-256(endpoint); subscriptions
 * belong to the account, so every connection of it sees the same list,
 * on every server.
 */

function keys(auth?: string): string {
  const p256dh = Buffer.concat([Buffer.from([4]), randomBytes(64)]).toString('base64url');
  return `p256dh=${p256dh};auth=${auth ?? randomBytes(16).toString('base64url')}`;
}

function subId(endpoint: string): string {
  return createHash('sha256').update(endpoint).digest('hex').slice(0, 16);
}

type Entry = { id: string; armed: number; endpoint: string };

async function list(c: X3Client): Promise<Entry[]> {
  c.clearRawBuffer();
  c.send('WEBPUSH LIST');
  const out: Entry[] = [];
  for (;;) {
    const m = await c.waitForParsedLine(
      x => (x.command === 'WEBPUSH' && x.params[0] === 'LIST') || x.command === 'FAIL', 5000);
    if (m.command === 'FAIL') throw new Error(`LIST failed: ${m.raw}`);
    if (m.params[1] === '*') return out;
    out.push({ id: m.params[1], armed: Number(m.params[2]), endpoint: m.params[3] });
  }
}

async function command(c: X3Client, line: string, sub: string) {
  c.clearRawBuffer();
  c.send(line);
  return c.waitForParsedLine(
    m => (m.command === 'WEBPUSH' && m.params[0] === sub) || m.command === 'FAIL', 5000);
}

async function connect(server: { host: string; port: number }, tag: string): Promise<X3Client> {
  const c = new X3Client();
  await c.connect(server.host, server.port);
  await c.capLs();
  await c.capReq(['draft/webpush']);
  c.capEnd();
  c.register(uniqueNick(tag));
  await c.waitForNumeric('001');
  await new Promise(r => setTimeout(r, 300));
  c.clearRawBuffer();
  return c;
}

describe('WEBPUSH LIST and UNREGISTER <id|*>', () => {
  const clients: X3Client[] = [];
  const poolAccounts: string[] = [];

  afterEach(async () => {
    for (const c of clients) {
      try { c.send('WEBPUSH UNREGISTER *'); } catch { /* */ }
    }
    await new Promise(r => setTimeout(r, 500));
    for (const c of clients) {
      try { await bouncerDisableHold(c); } catch { /* */ }
      try { c.send('QUIT'); } catch { /* */ }
      try { c.close(); } catch { /* */ }
    }
    clients.length = 0;
    for (const a of poolAccounts) releaseTestAccount(a);
    poolAccounts.length = 0;
  });

  it('lists the account\'s subscriptions and removes one by id, then all with *', async () => {
    const c = await connect(PRIMARY_SERVER, 'wplist');
    clients.push(c);
    const { account, fromPool } = await setupTestAccount(c);
    if (fromPool) poolAccounts.push(account);

    // A pool account may carry endpoints from earlier runs: * clears them.
    const cleared = await command(c, 'WEBPUSH UNREGISTER *', 'UNREGISTER');
    expect(cleared.raw).toMatch(/ WEBPUSH UNREGISTER \*$/);
    expect(await list(c)).toEqual([]);

    const stem = uniqueId();
    const endpoints = [0, 1, 2].map(i => `https://fcm.googleapis.com/fcm/send/${stem}-${i}`);
    const before = Math.floor(Date.now() / 1000);
    for (const e of endpoints) {
      const r = await command(c, `WEBPUSH REGISTER ${e} ${keys()}`, 'REGISTER');
      expect(r.command, r.raw).toBe('WEBPUSH');
    }

    const all = await list(c);
    expect(all.map(e => e.endpoint).sort()).toEqual([...endpoints].sort());
    for (const e of all) {
      expect(e.id).toBe(subId(e.endpoint));
      // The server's clock, not ours: allow skew.
      expect(Math.abs(e.armed - before)).toBeLessThan(300);
    }

    // By id, in either case: echoed with the endpoint it named.
    const gone = endpoints[1];
    const r = await command(c, `WEBPUSH UNREGISTER ${subId(gone).toUpperCase()}`, 'UNREGISTER');
    expect(r.command, r.raw).toBe('WEBPUSH');
    expect(r.params[1]).toBe(gone);
    expect((await list(c)).map(e => e.endpoint).sort())
      .toEqual([endpoints[0], endpoints[2]].sort());

    // An id that names nothing.
    const miss = await command(c, 'WEBPUSH UNREGISTER 0000000000000000', 'UNREGISTER');
    expect(miss.raw).toMatch(/FAIL WEBPUSH INVALID_PARAMS UNREGISTER 0000000000000000 /);

    const all2 = await command(c, 'WEBPUSH UNREGISTER *', 'UNREGISTER');
    expect(all2.raw).toMatch(/ WEBPUSH UNREGISTER \*$/);
    expect(await list(c)).toEqual([]);
  }, 60000);

  it('refuses a REGISTER whose key holds the record separator', async () => {
    const c = await connect(PRIMARY_SERVER, 'wppipe');
    clients.push(c);
    const { account, fromPool } = await setupTestAccount(c);
    if (fromPool) poolAccounts.push(account);
    await command(c, 'WEBPUSH UNREGISTER *', 'UNREGISTER');

    const e = `https://fcm.googleapis.com/fcm/send/${uniqueId()}`;
    const r = await command(c, `WEBPUSH REGISTER ${e} ${keys('Y|9999999999')}`, 'REGISTER');
    expect(r.raw).toMatch(/FAIL WEBPUSH INVALID_PARAMS REGISTER /);
    expect(await list(c)).toEqual([]);
  }, 60000);

  it('needs an account', async () => {
    const c = await connect(PRIMARY_SERVER, 'wpanon');
    clients.push(c);
    const r = await command(c, 'WEBPUSH LIST', 'LIST');
    expect(r.raw).toMatch(/FAIL WEBPUSH ACCOUNT_REQUIRED LIST /);
  }, 30000);

  it('shows the same list on a linked server, and a removal there reaches the hub', async () => {
    if (!(await isSecondaryServerAvailable())) {
      console.warn('[webpush-list] secondary server not reachable: skipping the cross-server case');
      return;
    }
    const hub = await connect(PRIMARY_SERVER, 'wplh');
    clients.push(hub);
    const { account, password, fromPool } = await setupTestAccount(hub);
    if (fromPool) poolAccounts.push(account);
    await command(hub, 'WEBPUSH UNREGISTER *', 'UNREGISTER');

    const stem = uniqueId();
    const endpoints = [0, 1].map(i => `https://web.push.apple.com/${stem}-${i}`);
    for (const e of endpoints)
      expect((await command(hub, `WEBPUSH REGISTER ${e} ${keys()}`, 'REGISTER')).command).toBe('WEBPUSH');

    const leaf = await connect(SECONDARY_SERVER, 'wpll');
    clients.push(leaf);
    const auth = await leaf.auth(account, password, 30000);
    expect(auth.success, `leaf AUTH: ${auth.error}`).toBe(true);
    await new Promise(r => setTimeout(r, 1000));

    // The leaf holds the hub's registrations (WP R), under the same ids.
    const onLeaf = await list(leaf);
    expect(onLeaf.map(e => e.endpoint).sort()).toEqual([...endpoints].sort());
    for (const e of onLeaf) expect(e.id).toBe(subId(e.endpoint));

    // Removed by id on the leaf; the hub drops it too (WP U).
    const r = await command(leaf, `WEBPUSH UNREGISTER ${subId(endpoints[0])}`, 'UNREGISTER');
    expect(r.params[1]).toBe(endpoints[0]);
    await new Promise(r2 => setTimeout(r2, 1000));
    expect((await list(hub)).map(e => e.endpoint)).toEqual([endpoints[1]]);
  }, 90000);
});
