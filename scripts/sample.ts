/** Fills a new data folder with an invented board: node scripts/sample.ts <folder>. Prints a code to connect. */
import { mock } from 'node:test';
import { createClient, type Input } from '../packages/core/src/index.ts';
import { initialize, startServer } from '../apps/server/src/index.ts';

const data = process.argv[2];
if (!data) throw new Error('node scripts/sample.ts <folder>');
const DAY = 86_400_000;
const today = Date.now();
mock.timers.enable({ apis: ['Date'], now: today - 40 * DAY });
/** Everything after this happened `days` ago. */
const ago = (days: number) => mock.timers.setTime(today - days * DAY);

const { code } = initialize(data, 'Ana');
const server = await startServer({ data, port: 0 });
const { token } = await createClient({ url: server.url }).pair({ code, device_name: 'Muestra' });
const ana = createClient({ url: server.url, token });
const robot = createClient({ url: server.url, token: (await ana.createToken({ kind: 'agent', name: 'Robot' })).token });
const spaces = await ana.spaces();
const personal = spaces.find((x) => x.agents_can_read)!.id;
const work = spaces.find((x) => x.id !== personal)!.id;

const picture = (a: string, b: string, word: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 440" width="800" height="440"><rect width="800" height="440" fill="${a}"/><path d="M0 340q200-90 400 0t400 0v100H0z" fill="${b}"/><circle cx="620" cy="120" r="54" fill="#fff" opacity=".85"/><text x="60" y="120" font-family="sans-serif" font-size="46" font-weight="700" fill="#fff">${word}</text></svg>`;
const frame = `<!doctype html><style>body{font:16px system-ui;margin:0;padding:24px;background:#f4f7f5;color:#173}section{background:#fff;border-radius:12px;padding:18px;margin-bottom:12px}b{font-size:30px}</style><section>Visitas de hoy<br><b>1 284</b></section><section>Reservas<br><b>37</b></section>`;
const upload = (body: string, type: string, name: string, alt: string) => ana.upload(new Blob([body], { type }), { space: personal, name, alt });

const project = (key: string, name: string, emoji: string, more: Partial<Input<'createProject'>> = {}) =>
  ana.createProject({ key, name, space: personal, ...more }).then(async (p) => {
    await ana.setIcon(p.id, { emoji });
    return p;
  });
const faro = await project('FARO', 'El Faro', '🗼', { summary: 'Visitas guiadas a faros, con reserva en línea.', goal: 'Cien visitas reservadas antes de marzo.', audience: 'Familias que pasan el fin de semana en la costa.', page: '## Cómo funciona\n\nCada faro tiene su página con horarios y cupos.\n\n- [x] Tres faros cargados\n- [ ] Fotos nuevas del faro norte\n\n> La luz se enciende a las siete.' });
const huerto = await project('HUER', 'Huerto en casa', '🌱', { summary: 'Qué sembrar cada mes, según tu ciudad.' });
const viajes = await project('VIAJ', 'Libreta de viajes', '🧭', { summary: 'Un diario de viaje que se escribe solo con fotos.', status: 'live' });
await project('TAZA', 'Taza', '☕', { status: 'paused' });
const club = await project('CLUB', 'Club de lectura', '📚', { space: work, summary: 'Reuniones, votaciones y lecturas del mes.' });
const make = (input: Input<'createTask'>) => ana.createTask(input);

await ana.doneTask((await make({ project: viajes.id, title: 'Exportar el diario a PDF' })).id);
ago(24);
await make({ project: club.id, title: 'Votar el libro de enero', labels: ['idea'] });
await make({ project: viajes.id, title: 'Compartir un viaje con un enlace', note: 'Falta decidir si el enlace vence.' });
ago(12);
const photo = await upload(picture('#24606b', '#e0a43a', 'Faro norte'), 'image/svg+xml', 'faro-norte.svg', 'El faro norte al atardecer');
const numbers = await upload(frame, 'text/html', 'panel.html', 'Panel de visitas');
const form = await make({
  project: faro.id,
  title: 'Formulario de reserva con cupos por horario',
  for_launch: true,
  labels: ['diseño'],
  description: `## Qué debe pasar\n\nLa persona elige **faro**, *día* y hora. Si no hay cupo, ve el siguiente horario libre.\n\n- [x] Elegir el día\n- [ ] Mostrar cupos\n- [ ] Confirmar por correo\n\n![El faro norte al atardecer](attachment:${photo.id})\n\n![Panel de visitas](attachment:${numbers.id})\n\n\`\`\`ts\nconst free = seats - booked;\n\`\`\``,
});
const subs = [];
for (const title of ['Diseñar el calendario', 'Guardar la reserva', 'Avisar cuando no hay cupo', 'Correo de confirmación']) subs.push(await make({ parent: form.id, title }));
const pay = await make({ project: faro.id, title: 'Cobro con tarjeta', for_launch: true });
const domain = await make({ project: faro.id, title: 'Comprar el dominio', for_launch: true });
const legal = await make({ project: faro.id, title: 'Página de condiciones', for_launch: true });
await make({ project: faro.id, title: 'Mapa con los tres faros', labels: ['idea'] });
await make({ project: faro.id, title: 'Revisar los textos en el teléfono' });
const calendar = await make({ project: huerto.id, title: 'Calendario de siembra por clima', for_launch: true });
await make({ project: huerto.id, title: 'Recordatorio de riego', due_date: new Date(today + 3 * DAY).toISOString().slice(0, 10) });
await make({ project: huerto.id, title: 'Lista de plantas para balcón' });
ago(6);
await ana.doneTask(domain.id, { evidence: 'Comprado por un año, a nombre de Ana.' });
await ana.blockTask(pay.id, { reason: 'El banco todavía no aprueba la cuenta.' });
await ana.moveTask(calendar.id, { status: 'doing', note: 'Listo el clima frío. Sigue el templado.' });
await ana.setReadMark({ entity_type: 'board', seq: (await ana.me()).seq });
ago(1);
await robot.startTask(form.id);
await robot.doneTask(subs[0]!.id);
await robot.doneTask(subs[1]!.id, { evidence: '12 pruebas pasan.' });
await robot.startTask(subs[2]!.id);
await robot.noteTask(form.id, 'El calendario ya muestra los cupos. Sigue el aviso cuando no queda ninguno.');
await robot.addComment({ target_type: 'task', target: form.id, body: `Así quedó el calendario:\n\n![El faro norte al atardecer](attachment:${photo.id})` });
await ana.addComment({ target_type: 'task', target: form.id, body: 'Me gusta. Que los días sin cupo se vean más suaves.' });
await robot.moveTask(legal.id, { status: 'done', evidence: 'Publicada en /condiciones.' });
await ana.createPage(faro.id, { title: 'Ideas de temporada', body: 'Visitas nocturnas en verano, con chocolate caliente.' });
ago(0);
console.log((await ana.pairingCode()).code);
await server.close();
