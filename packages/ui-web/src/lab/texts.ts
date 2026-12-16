import { canonicalMarkdown } from '@task-board/core';

/** Ten texts with everything the dialect allows, already in their stored form. */
export const texts = (picture: string): string[] =>
  [
    'Un párrafo con **negrita**, *cursiva*, ~~tachado~~ y `código`.',
    '## Título\n\nTexto.\n\n### Subtítulo\n\nMás texto.',
    '- uno\n- dos\n  - dentro\n  - otro\n- tres',
    '1. uno\n2. dos\n3. tres',
    '- [x] hecho\n- [ ] falta\n- [ ] también falta',
    '> Una cita con tildes: canción, ñandú, ¿qué?, ¡ya!\n>\n> Segundo párrafo.',
    '```ts\nconst a = 1;\n\nif (a) run();\n```',
    '| Nombre | Estado | Nota |\n| :-- | :-: | --: |\n| Uno | Listo | 1 |\n| Dos | Falta | 2 |',
    `Antes\n\n![Una foto](attachment:${picture})\n\nDespués con [enlace](https://example.com/a?b=1&c=2) y https://example.com`,
    'Línea uno\\\nlínea dos\n\n---\n\n1 * 2 * 3, a_b_c, 50% y \\[corchetes\\], #no-es-título y <3',
  ].map((text) => canonicalMarkdown(text).body);
