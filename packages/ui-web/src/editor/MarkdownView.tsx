import { parseMarkdown } from '@task-board/core';
import type { Nodes, Parents, Root } from 'mdast';
import { memo, useMemo, type ReactNode } from 'react';
import type { Changed, CodeRuns } from '../diff.ts';
import { attachmentId, fileLink } from '../files.ts';
import { platform } from '../platform/index.ts';
import { FileButton, Media, openCard } from './Media.tsx';

const open = (url: string, from: Element) => {
  const id = attachmentId(url);
  if (id) void fileLink(id).then((link) => openCard(link.file, from), () => {});
  else platform.openExternal(url);
};

interface Options {
  onTick?: ((line: number) => void) | undefined;
  /** Only what is new, without what it replaced. */
  added?: boolean | undefined;
  /** Inside a list, a table or a title, files are small. */
  small?: boolean;
  /** The ones that have a line for themselves. */
  large?: Set<unknown>;
}

/** The files of a paragraph that do not share their line with text. */
function alone(paragraph: Parents): Set<unknown> {
  const found = new Set<unknown>();
  let line: unknown[] = [];
  let text = false;
  const close = () => {
    if (!text) for (const node of line) found.add(node);
    line = [];
    text = false;
  };
  const walk = (nodes: readonly (Nodes | Changed | CodeRuns)[]) => {
    for (const node of nodes)
      if (node.type === 'changed') walk(node.children);
      else if (node.type === 'break') close();
      else if (node.type === 'image' || (node.type === 'link' && attachmentId(node.url))) line.push(node);
      else if (node.type !== 'text' || node.value.trim()) text = true;
  };
  walk(paragraph.children as Nodes[]);
  close();
  return found;
}

const kids = (node: Parents, options: Options, tight = false): ReactNode[] => node.children.map((child, i) => draw(child as Nodes, i, options, tight));

const change = (kind: 'same' | 'ins' | 'del', key: number, content: ReactNode, { added }: Options): ReactNode =>
  kind === 'same' ? (
    content
  ) : kind === 'ins' ? (
    <ins key={key}>{content}</ins>
  ) : added ? null : (
    <del key={key} className="old">
      {content}
    </del>
  );

function draw(node: Nodes | Changed | CodeRuns, key: number, options: Options, tight = false): ReactNode {
  switch (node.type) {
    case 'changed':
      return change(node.kind, key, node.children.map((child, i) => draw(child, i, options)), options);
    case 'codeRuns':
      return (
        <pre key={key}>
          <code>{node.runs.map((run, i) => change(run.kind, i, run.text, options))}</code>
        </pre>
      );
    case 'text':
      return node.value;
    case 'paragraph':
      return <p key={key}>{kids(node, options.small ? options : { ...options, large: alone(node) })}</p>;
    case 'heading': {
      const Tag = `h${Math.min(node.depth, 4)}` as 'h1';
      return <Tag key={key}>{kids(node, { ...options, small: true })}</Tag>;
    }
    case 'strong':
      return <strong key={key}>{kids(node, options)}</strong>;
    case 'emphasis':
      return <em key={key}>{kids(node, options)}</em>;
    case 'delete':
      return <del key={key}>{kids(node, options)}</del>;
    case 'inlineCode':
      return <code key={key}>{node.value}</code>;
    case 'break':
      return <br key={key} />;
    case 'thematicBreak':
      return <hr key={key} />;
    case 'blockquote':
      return <blockquote key={key}>{kids(node, options)}</blockquote>;
    case 'code':
      return (
        <pre key={key}>
          <code>{node.value}</code>
        </pre>
      );
    case 'list': {
      const Tag = node.ordered ? 'ol' : 'ul';
      return (
        <Tag key={key} start={node.ordered ? (node.start ?? 1) : undefined}>
          {kids(node, options, !node.spread)}
        </Tag>
      );
    }
    case 'listItem': {
      options = { ...options, small: true };
      if (node.checked == null) return <li key={key}>{kids(node, options, tight)}</li>;
      const line = node.position?.start.line ?? 0;
      return (
        <li key={key} data-item-type="task" data-checked={node.checked}>
          <input type="checkbox" className="milkdown-task-checkbox" checked={node.checked} disabled={!options.onTick} onChange={() => options.onTick?.(line)} />
          {kids(node, options, tight)}
        </li>
      );
    }
    case 'link':
      if (options.large?.has(node))
        return (
          <FileButton key={key} id={attachmentId(node.url)!}>
            {kids(node, options)}
          </FileButton>
        );
      return (
        <a
          key={key}
          href={attachmentId(node.url) ? '#' : node.url}
          rel="noopener noreferrer"
          onClick={(event) => {
            event.preventDefault();
            open(node.url, event.currentTarget);
          }}
        >
          {kids(node, options)}
        </a>
      );
    case 'image':
      return <Media key={key} id={attachmentId(node.url)} alt={node.alt ?? ''} chip={!options.large?.has(node)} />;
    case 'table': {
      options = { ...options, small: true };
      const [head, ...rows] = node.children;
      return (
        <div className="tb" key={key}>
          <table>
            <thead>
              <tr>
                {head!.children.map((cell, i) => (
                  <th key={i} style={{ textAlign: node.align?.[i] ?? undefined }}>
                    {kids(cell, options)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, r) => (
                <tr key={r}>
                  {row.children.map((cell, i) => (
                    <td key={i} style={{ textAlign: node.align?.[i] ?? undefined }}>
                      {kids(cell, options)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    default:
      return 'value' in node ? node.value : null;
  }
}

/** Ticks or clears the box written in one line of the text. */
export const tickLine = (body: string, line: number): string =>
  body
    .split('\n')
    .map((text, i) => (i === line - 1 ? text.replace(/\[([ xX])\]/, (_, mark: string) => (mark === ' ' ? '[x]' : '[ ]')) : text))
    .join('\n');

/** The same look as the editor, to read. Boxes can still be ticked. */
export const MarkdownView = memo(function MarkdownView({ value, onTick }: { value: string; onTick?: (next: string) => void }) {
  const tree = useMemo(() => parseMarkdown(value), [value]);
  return <div className="rich">{kids(tree, { onTick: onTick && ((line) => onTick(tickLine(value, line))) })}</div>;
});

/** A text with its changes drawn inside. */
export const TreeView = ({ tree, added }: { tree: Root; added?: boolean }) => <div className="rich">{kids(tree, { added })}</div>;
