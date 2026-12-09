// The support portal's store (TER-1281), driven over the real `HttpMobileApi` + `MockTransport` with an enrolled
// session, same as the other feature stores' tests.
import { enrol, setupSession } from '../../../../test/helpers/enrolled-session';
import { createSupportPortalStore, readyToSend } from './createSupportPortalStore';

const ACME = { id: 'o1', name: 'Acme', role: 'collaborator' as const, projects: [{ id: 'p1', name: 'App Acme' }] };

async function setup(orgs = [ACME], orgId = 'o1') {
  const ctx = setupSession();
  await enrol(ctx);
  ctx.controls.seedOrganizations(orgs, { portalOnly: true });
  const store = createSupportPortalStore({ api: ctx.api, session: () => ctx.store.getState(), orgId });
  return { ...ctx, portal: store };
}

const settle = () => jest.advanceTimersByTimeAsync(0);

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const photo = { uri: 'file:///tmp/tela.jpg', name: 'tela.jpg', mime: 'image/jpeg', bytes: 2048 };

it('loads the projects and picks the only one, and the person’s tickets', async () => {
  const { portal } = await setup();
  await portal.getState().load();
  const s = portal.getState();
  expect(s.projects).toEqual({ phase: 'ok', data: [{ id: 'p1', name: 'App Acme' }] });
  expect(s.projectId).toBe('p1');
  expect(s.tickets).toEqual({ phase: 'ok', data: [] });
});

it('uploads each file at once and sends the ticket with them, newest on top', async () => {
  const { portal } = await setup();
  await portal.getState().load();
  portal.getState().setTitle('Botão não salva');
  portal.getState().setDescription('Nada acontece ao tocar em Salvar');
  portal.getState().addFiles([photo, { uri: 'file:///tmp/a.m4a', name: 'audio.m4a', mime: 'audio/m4a', bytes: null }]);
  expect(readyToSend(portal.getState())).toBe(false); // still uploading
  await settle();
  expect(portal.getState().files.map((f) => [f.phase, f.attachment?.kind])).toEqual([
    ['uploaded', 'image'],
    ['uploaded', 'audio'],
  ]);
  expect(readyToSend(portal.getState())).toBe(true);

  await expect(portal.getState().submit()).resolves.toBe(true);
  const s = portal.getState();
  expect(s.sent).toMatch(/SUP-/);
  expect(s).toMatchObject({ title: '', description: '', files: [], projectId: 'p1' });
  expect(s.tickets.phase === 'ok' && s.tickets.data[0]).toMatchObject({ title: 'Botão não salva', status: 'open', attachments: [{ name: 'tela.jpg' }, { name: 'audio.m4a' }] });
});

it('takes at most 10 attachments and says so', async () => {
  const { portal } = await setup();
  await portal.getState().load();
  portal.getState().addFiles(Array.from({ length: 12 }, (_, i) => ({ ...photo, name: `f${i}.jpg` })));
  expect(portal.getState().files).toHaveLength(10);
  expect(portal.getState().error).toBe('No máximo 10 anexos por chamado');
  await settle();
});

it('a file removed while uploading is deleted on the server once its upload answers', async () => {
  const ctx = await setup();
  const del = jest.spyOn(ctx.api, 'deleteSupportAttachment');
  await ctx.portal.getState().load();
  ctx.portal.getState().addFiles([photo]);
  const [file] = ctx.portal.getState().files;
  ctx.portal.getState().removeFile(file!.key);
  await settle();
  expect(ctx.portal.getState().files).toEqual([]);
  expect(del).toHaveBeenCalledWith(expect.anything(), 'o1', expect.stringMatching(/^sa/));
});

it('an organization the person is not in reads as an error, nothing else', async () => {
  const { portal } = await setup([ACME], 'o2');
  await portal.getState().load();
  expect(portal.getState().projects.phase).toBe('error');
  expect(portal.getState().tickets.phase).toBe('error');
});

it('a refused send keeps the form and says why', async () => {
  const ctx = await setup();
  await ctx.portal.getState().load();
  ctx.portal.getState().setTitle('t');
  ctx.portal.getState().setDescription('d');
  ctx.controls.seedOrganizations([{ ...ACME, projects: [] }], { portalOnly: true }); // the project stopped taking tickets
  await expect(ctx.portal.getState().submit()).resolves.toBe(false);
  expect(ctx.portal.getState()).toMatchObject({ title: 't', description: 'd', sending: false, error: 'Este projeto não recebe chamados desta organização' });
});
