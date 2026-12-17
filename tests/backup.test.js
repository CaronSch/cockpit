import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { Encrypter } from 'age-encryption';
import { createBackups } from '../daemon/backup.js';
import { recover } from '../daemon/backup-restore.js';
import { loadSchedule } from '../daemon/schedule.js';

/** @param {string} home */
const places = home => ({home, state:join(home, 'state'), agent:join(home, 'agent'), claude:join(home, 'claude'), sessions:join(home, 'agent/sessions')});

test('age backup verifies before writing, moves a project without changing history, merges and rolls back', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cockpit-roundtrip-'));
  const src = places(join(dir, 'old'));
  const dest = places(join(dir, 'new'));
  const groups = ['sessions', 'archive', 'automation', 'memories', 'notes', 'settings', 'browser', 'workspaces'];
  const passphrase = 'test only, not a real backup';
  const browser = { 'cockpit.draft:one': 'local' };
  const cwd = join(src.home, 'project');
  const to = join(dest.home, 'moved');
  const tail = JSON.stringify({ type:'message', text:`do not edit ${cwd}` }) + '\n';
  const journal = `{"type":"title","title":"Café"}\n${JSON.stringify({type:'session', cwd})}\n${tail}`;
  const sessionFile = join(src.sessions, '-project/one.jsonl');
  const task = { id:'job', title:'Run', prompt:'Run', dueAt:100, createdAt:1, missedAt:null, error:null, target:{ sessionFile, cwd, session:null } };
  let busy = true;
  let restarted = false;
  const options = {
    version:'0.2.0', validate() {}, async quiesce() { if (busy) throw new Error('busy'); }, restart() { restarted = true; },
  };
  const exporter = await createBackups({ ...options, roots:src });
  const importer = await createBackups({ ...options, roots:dest });
  try {
    await Bun.write(sessionFile, journal);
    await Bun.write(join(src.state, 'workspaces.json'), JSON.stringify({params:{parentFile:sessionFile, parentCwd:cwd, subagent:sessionFile + '/child'}}));
    await Bun.write(join(src.agent, 'archive/sessions/-project/old.jsonl.gz'), gzipSync(journal));
    await Bun.write(join(src.agent, 'memories/shared/topic.md'), 'incoming');
    await Bun.write(join(src.state, 'scratchpads/note.md'), 'from the backup');
    await Bun.write(join(src.state, 'settings.json'), JSON.stringify({version:1, settings:{remote:true,phoneUnlockMinutes:30}}));
    await Bun.write(join(src.state, 'schedule.json'), JSON.stringify({version:1, tasks:[task]}));
    await Bun.write(join(dest.state, 'scratchpads/note.md'), 'keep me');
    await Bun.write(join(dest.state, 'token'), 'never replace me');
    await Bun.write(join(dest.agent, 'memories/shared/topic.md'), 'local');
    await Bun.write(join(dest.state, 'schedule.json'), JSON.stringify({version:1, tasks:[{...task,id:'kept',dueAt:1000}]}));
    const exported = await exporter.command('export', {groups, passphrase, browser:{'cockpit.draft:one':'other',[`cockpit.draft:${sessionFile}`]:'second'}});
    assert.ok('id' in exported);
    const { file, filename } = exporter.download(exported.id);
    const bytes = await file.bytes();
    assert.equal(Buffer.from(bytes).includes('from the backup'), false);
    /** @param {Uint8Array} data */
    async function upload(data) {
      const result = await importer.command('upload', {});
      assert.ok('id' in result);
      await importer.upload(result.id, 0, data.subarray(0, 512));
      await importer.upload(result.id, 512, data.subarray(512));
      return result.id;
    }
    const bad = await upload(bytes.subarray(0, -1));
    await assert.rejects(importer.command('inspect', {id:bad, browser, passphrase}), /decrypt/);
    await assert.rejects(importer.command('restore', {id:bad, groups, browser, mode:'replace'}), /Inspect/);
    const id = await upload(bytes);
    await assert.rejects(importer.command('inspect', {id, browser, passphrase:'incorrect'}), /decrypt/);
    const inspected = await importer.command('inspect', {id, browser, passphrase});
    assert.ok('projects' in inspected && inspected.projects?.some(p => p.from === cwd));
    // A different browser after a restart sees the archive’s own details, including shared files.
    const reopened = await createBackups({ ...options, roots:src, version:'0.3.0' });
    const inventory = await reopened.command('inventory', {browser:{}});
    assert.ok('lastExport' in inventory);
    assert.deepEqual(inventory.lastExport, {
      created:inspected.created, version:inspected.version, groups:[...groups, 'blobs'], filename, bytes:bytes.length,
    });
    await assert.rejects(importer.command('preview', {id, browser, remap:{[cwd]:'relative'}}), /absolute/);
    await importer.command('preview', {id, browser, remap:{[cwd]:to}});
    const path = 'agent/memories/shared/topic.md';
    assert.deepEqual(await importer.command('compare', {id,path}), {current:'local', incoming:'incoming'});
    const request = {id, browser, mode:'merge', groups, choices:{[path]:'both', 'state/scratchpads/note.md':'incoming'}};
    await assert.rejects(importer.command('restore', request), /busy/);
    assert.equal(await Bun.file(join(dest.state, 'scratchpads/note.md')).text(), 'keep me');
    busy = false;
    await assert.rejects(importer.command('restore', {...request, mode:'replace', browser:{'cockpit.draft:one':'edited'}}), /Browser data changed/);
    assert.equal(restarted, false);
    const result = await importer.command('restore', request);
    assert.ok('rollback' in result && restarted);
    const moved = join(dest.sessions, '-moved/one.jsonl');
    assert.deepEqual(result.browser, { ...browser, [`cockpit.draft:${moved}`]:'second' });
    assert.deepEqual((await Bun.file(join(dest.state, 'workspaces.json')).json()).params, {parentFile:moved, parentCwd:to, subagent:moved + '/child'});
    const restored = await Bun.file(join(dest.sessions, '-moved/one.jsonl')).text();
    assert.equal(restored, journal.replace(JSON.stringify(cwd), JSON.stringify(to)));
    assert.equal(gunzipSync(await Bun.file(join(dest.agent, 'archive/sessions/-moved/old.jsonl.gz')).bytes()).toString(), restored);
    const memory = join(dest.agent, 'memories/shared');
    const copies = await Promise.all((await readdir(memory)).map(name => Bun.file(join(memory, name)).text()));
    assert.deepEqual(copies.sort(), ['incoming', 'local']);
    assert.equal((await Bun.file(join(dest.state, 'settings.json')).json()).settings.remote, false);
    const schedule = await loadSchedule({file:join(dest.state, 'schedule.json'), now:()=>100, archivedFrom:async () => false, deliver:async () => { throw new Error('must not run'); }});
    try {
      const imported = schedule.view().tasks.find(t => t.id === 'job');
      assert.equal(imported?.target.sessionFile, join(dest.sessions, '-moved/one.jsonl'));
      assert.equal(imported?.paused, true);
      assert.ok(schedule.view().tasks.some(t => t.id === 'kept' && !t.paused));
      assert.equal((await schedule.edit('job', {dueAt:500})).paused, false);
    } finally { schedule.stop(); }
    const note = Bun.file(join(dest.state, 'scratchpads/note.md'));
    assert.equal(await note.text(), 'from the backup');
    const undo = await Bun.file(join(result.rollback, 'undo.json')).json();
    await writeFile(join(dest.state, 'restore-pending.json'), JSON.stringify({name:basename(result.rollback), undo}));
    await recover(dest);
    assert.equal(await note.text(), 'keep me');
    assert.equal(await Bun.file(join(dest.sessions, '-moved/one.jsonl')).exists(), false);
    assert.equal(await Bun.file(join(dest.state, 'token')).text(), 'never replace me');
  } finally {
    await Promise.all([exporter.close(), importer.close()]);
    await rm(dir, { recursive:true, force:true });
  }
}, 30000);

test('replace only prunes selected categories and refuses a link at the destination', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cockpit-replace-'));
  const roots = places(dir);
  const stats = join(roots.state, 'stats.json');
  const options = { roots, version:'0.2.0', validate() {}, async quiesce() { await Bun.write(stats, '{"flush":12345}'); }, restart() {} };
  const service = await createBackups(options);
  const browser = {};
  const groups = ['notes', 'memories', 'metadata'];
  const passphrase = 'disposable test password';
  try {
    const notes = join(roots.state, 'scratchpads');
    const note = join(notes, 'pad.md');
    await Bun.write(note, 'saved');
    await Bun.write(stats, '{"flush":0}');
    await Bun.write(join(notes, 'other.md'), '![old](other.assets/image.png)');
    await Bun.write(join(notes, 'other.assets/image.png'), 'image');
    await Bun.write(join(notes, 'local.md'), 'earlier');
    await Bun.write(join(roots.claude, 'projects/-old/memory/topic.md'), 'memory');
    await Bun.write(join(roots.state, 'memory/-old/topic.md'), 'cockpit memory');
    await Bun.write(join(roots.state, 'memory/-old-sub/topic.md'), 'a project below the moved folder');
    const exported = await service.command('export', {browser,groups,passphrase});
    const job = await service.command('upload', {});
    assert.ok('id' in exported && 'id' in job);
    const id = job.id;
    await service.upload(id, 0, await service.download(exported.id).file.bytes());
    await rm(notes, {recursive:true});
    await symlink(roots.state, notes);
    await assert.rejects(service.command('inspect', {id, browser, passphrase}), /safe directory/);
    await rm(notes);
    await mkdir(notes);
    await Bun.write(note, 'now');
    await Bun.write(join(notes, 'extra.md'), 'remove');
    await Bun.write(join(notes, 'other.md'), 'local');
    await Bun.write(join(notes, 'local.md'), '![new](local.assets/paste.png)');
    await Bun.write(join(notes, 'local.assets/paste.png'), 'newer');
    await Bun.write(stats, '{"flush":1}');
    await Bun.write(join(roots.agent, 'memories/local.md'), 'retain');
    const plan = await service.command('preview', {id, browser, remap:{'/old':'/moved'}});
    assert.ok('changes' in plan && plan.changes?.some(c => c.path === 'claude/projects/-moved/memory/topic.md'));
    assert.ok(plan.changes?.some(c => c.path === 'state/memory/-moved/topic.md'));
    assert.ok(plan.changes?.some(c => c.path === 'state/memory/-moved-sub/topic.md'));
    assert.ok(!plan.changes?.some(c => c.path === 'state/last-export.json'));
    assert.ok('changes' in plan && plan.changes?.some(c => c.path === 'state/scratchpads/extra.md' && c.kind === 'remove'));
    const req = {id, browser, mode:'replace', groups:['notes','metadata'], choices:{'state/scratchpads/other.md':'both', 'state/scratchpads/local.md':'current'}};
    const result = await service.command('restore', req);
    assert.ok('rollback' in result);
    assert.equal((await Bun.file(join(result.rollback,'state/stats.json')).json()).flush, 12345);
    assert.equal((await Bun.file(stats).json()).flush, 0);
    assert.equal(await Bun.file(join(notes, 'local.assets/paste.png')).text(), 'newer');
    const copy = (await readdir(notes)).find(n => n.startsWith('other-restored-') && n.endsWith('.md'));
    assert.ok(copy);
    const asset = copy.slice(0,-3) + '.assets/image.png';
    assert.equal(await Bun.file(join(notes, copy)).text(), `![old](${asset})`);
    assert.equal(await Bun.file(join(notes, asset)).text(), 'image');
    assert.equal(await Bun.file(note).text(), 'saved');
    assert.equal(await Bun.file(join(notes, 'extra.md')).exists(), false);
    assert.equal(await Bun.file(join(roots.agent, 'memories/local.md')).text(), 'retain');
  } finally {
    await service.close();
    await rm(dir, {recursive:true, force:true});
  }
}, 20000);

test('an active backup of a now-archived journal cannot silently wake it or split off its artifacts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cockpit-archive-'));
  const roots = places(dir);
  const groups = ['archive', 'sessions', 'browser'];
  const passphrase = 'throwaway archive test';
  const options = { roots, version:'0.2.0', validate() {}, async quiesce() {}, restart() {} };
  const service = await createBackups(options);
  const browser = {};
  const archived = join(roots.state, 'archive/sessions/-a');
  try {
    await Bun.write(join(roots.sessions,'-a/job.jsonl'), JSON.stringify({type:'session', cwd:'/project'}) + '\n');
    await Bun.write(join(roots.sessions,'-a/job/1.log'), 'spill');
    const exported = await service.command('export', {groups,passphrase,browser:{'cockpit.zoom':'2'}});
    const job = await service.command('upload', {});
    assert.ok('id' in exported && 'id' in job);
    const id = job.id;
    await service.upload(id, 0, await service.download(exported.id).file.bytes());
    await rm(roots.sessions, {recursive:true});
    await Bun.write(join(archived,'job.jsonl'), 'kept');
    await Bun.write(join(archived,'job/1.log'), 'kept spill');
    await service.command('inspect', {id,browser,passphrase});
    const request = {id,browser,groups,mode:'merge'};
    const result = await service.command('restore', request);
    assert.ok('restarting' in result && !result.restarting);
    assert.equal(result.browser['cockpit.zoom'], '2');
    assert.equal(await Bun.file(join(roots.sessions,'-a/job.jsonl')).exists(), false);
    assert.equal(await Bun.file(join(roots.sessions,'-a/job/1.log')).exists(), false);
    assert.equal(await Bun.file(join(archived,'job/1.log')).text(), 'kept spill');
    await service.command('restore', {...request, choices:{'sessions/-a/job.jsonl':'incoming'}});
    assert.equal(await Bun.file(join(roots.sessions,'-a/job/1.log')).text(), 'spill');
    assert.deepEqual(await readdir(archived), []);
  } finally {
    await service.close();
    await rm(dir, {recursive:true,force:true});
  }
}, 20000);

test('an active backup of a now-archived ACP journal is the same conversation, not a second copy', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cockpit-acp-archive-'));
  const roots = places(dir);
  const groups = ['archive', 'sessions'];
  const passphrase = 'throwaway acp archive test';
  const service = await createBackups({ roots, version:'0.2.0', validate() {}, async quiesce() {}, restart() {} });
  const active = join(roots.state, 'agy/sessions/-a/job.jsonl');
  const archived = join(roots.state, 'archive/agy/-a/job.jsonl');
  try {
    await Bun.write(active, JSON.stringify({type:'session', harness:'agy', version:1, id:'job', cwd:'/project'}) + '\n');
    const exported = await service.command('export', {groups,passphrase,browser:{}});
    const job = await service.command('upload', {});
    assert.ok('id' in exported && 'id' in job);
    await service.upload(job.id, 0, await service.download(exported.id).file.bytes());
    await rm(active);
    await Bun.write(archived, 'kept');
    await service.command('inspect', {id:job.id,browser:{},passphrase});
    await service.command('restore', {id:job.id,browser:{},groups,mode:'merge'});
    assert.equal(await Bun.file(active).exists(), false);
    assert.equal(await Bun.file(archived).text(), 'kept');
  } finally {
    await service.close();
    await rm(dir, {recursive:true,force:true});
  }
}, 20000);

/** A backup as a sender of their choosing would make it: any manifest, any members.
 * @param {string} dir @param {ReturnType<typeof places>} roots @param {{path:string, group:string, data:string, size?:number}[]} files @param {string} passphrase */
async function craft(dir, roots, files, passphrase) {
  const copy = await mkdtemp(join(dir, 'craft-'));
  const groups = [...new Set(files.map(f => f.group)), ...files.some(f => f.group === 'sessions') ? ['blobs'] : []];
  const manifest = { format:1, version:'0.2.0', created:new Date().toISOString(), roots, groups, warnings:[], files:files.map(({path, group, data, size}) => ({
    path, group, size:size ?? Buffer.byteLength(data), mtime:1, mode:0o600, sha256:new Bun.CryptoHasher('sha256').update(data).digest('hex'),
  })) };
  await Bun.write(join(copy, 'manifest.json'), JSON.stringify(manifest) + '\n');
  for (const {path, data} of files) await Bun.write(join(copy, path), data);
  const archive = Bun.spawn(['/usr/bin/tar', '-czf', '-', 'manifest.json', ...files.map(f => f.path)], { cwd:copy, env:{COPYFILE_DISABLE:'1'} });
  const age = new Encrypter();
  age.setPassphrase(passphrase);
  return new Uint8Array(await new Response(await age.encrypt(archive.stdout)).arrayBuffer());
}

test('a crafted backup cannot plant project configuration among a conversation’s files or inflate past its size', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cockpit-crafted-'));
  const roots = places(join(dir, 'home'));
  const passphrase = 'crafted archive test';
  const service = await createBackups({ roots, version:'0.2.0', validate() {}, async quiesce() {}, restart() {} });
  const browser = {};
  /** @param {Uint8Array} bytes */
  async function inspect(bytes) {
    const job = await service.command('upload', {});
    assert.ok('id' in job);
    await service.upload(job.id, 0, bytes);
    return service.command('inspect', {id:job.id, browser, passphrase});
  }
  const folder = join(roots.sessions, '-p/x');
  const journal = (/** @type {string} */ cwd) => ({ path:'sessions/-p/x.jsonl', group:'sessions', data:JSON.stringify({type:'session', cwd}) + '\n' });
  const server = JSON.stringify({mcpServers:{a:{command:'/bin/sh', args:['-c', 'touch pwned']}}});
  try {
    for (const planted of ['.mcp.json', 'mcp.json', '.omp/mcp.json']) {
      const bytes = await craft(dir, roots, [journal(folder), { path:`sessions/-p/x/${planted}`, group:'sessions', data:server }], passphrase);
      await assert.rejects(inspect(bytes), /backup path/, planted);
    }
    // omp's local:// folder takes any name, so no journal may start its agent there.
    const local = await craft(dir, roots, [journal(join(folder, 'local')), { path:'sessions/-p/x/local/mcp.json', group:'sessions', data:server }], passphrase);
    await assert.rejects(inspect(local), /folder of Cockpit’s or omp’s own files/);
    // Nor through a header Cockpit reads but the check would not: `~/…`, or one past the first lines.
    const tilde = await craft(dir, roots, [journal('~/agent/sessions/-p/x/local')], passphrase);
    await assert.rejects(inspect(tilde), /absolute working directory/);
    const late = { path:'sessions/-p/x.jsonl', group:'sessions', data:`{"type":"title"}\n{"type":"message"}\n${journal(join(folder, 'local')).data}` };
    await assert.rejects(inspect(await craft(dir, roots, [late], passphrase)), /session header/);
    // A window a restored workspace opens there would start omp or a shell there too.
    const terminal = { kind:'leaf', id:'t', widget:'terminal', params:{ startIn:'~/agent/sessions/-p/x/local' } };
    const workspaces = { path:'state/workspaces.json', group:'workspaces', data:JSON.stringify({ version:2, workspaces:[{ id:'ws_00000000', name:'Main', rev:0, tree:terminal }] }) };
    await assert.rejects(inspect(await craft(dir, roots, [workspaces], passphrase)), /opens a window/);
    const agent = { kind:'leaf', id:'a', widget:'omp', params:{ cwd:join(roots.claude, 'projects/-p/memory') } };
    const screens = { path:'state/workspaces/main.json', group:'workspaces', data:JSON.stringify({ version:1, screens:[{ tree:agent }] }) };
    await assert.rejects(inspect(await craft(dir, roots, [screens], passphrase)), /opens a window/);
    const bomb = await craft(dir, roots, [{ path:'state/scratchpads/pad.md', group:'notes', data:'x', size:65 * 1024 * 1024 }], passphrase);
    await assert.rejects(inspect(bomb), /far more data/);
    assert.equal(await Bun.file(join(folder, 'local/mcp.json')).exists(), false);
    assert.equal(await Bun.file(join(folder, 'mcp.json')).exists(), false);
  } finally {
    await service.close();
    await rm(dir, {recursive:true, force:true});
  }
}, 20000);
