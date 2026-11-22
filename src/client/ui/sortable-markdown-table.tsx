import { Children, cloneElement, isValidElement, useState, type ComponentPropsWithoutRef, type ReactElement, type ReactNode } from 'react';

type Element = ReactElement<{ children?: ReactNode; 'aria-sort'?: 'ascending' | 'descending' }>;
const elements = (children: ReactNode) => Children.toArray(children).filter((node): node is Element => isValidElement(node));
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function cellText(node: ReactNode): string {
  return Children.toArray(node).map((child) => {
    if (!isValidElement<{ children?: ReactNode; alt?: string }>(child)) return String(child);
    return child.props.alt ?? cellText(child.props.children);
  }).join('');
}

export function SortableMarkdownTable({ children, ...props }: ComponentPropsWithoutRef<'table'>) {
  const [sort, setSort] = useState<{ column: number; descending: boolean }>();
  return <table {...props}>{Children.map(children, (section) => {
    if (!isValidElement<Element['props']>(section)) return section;
    if (section.type === 'thead') return cloneElement(section, {}, elements(section.props.children).map((row) =>
      cloneElement(row, {}, elements(row.props.children).map((cell, column) => {
        const direction = sort?.column === column ? sort.descending ? 'descending' : 'ascending' : undefined;
        return cloneElement(cell, { 'aria-sort': direction }, <button type="button" className="cursor-pointer text-inherit focus-visible:underline hover:underline"
          onClick={() => setSort({ column, descending: direction === 'ascending' })}>
          {cell.props.children} <span aria-hidden="true">{direction === 'ascending' ? '↑' : direction === 'descending' ? '↓' : '↕'}</span>
        </button>);
      }))));
    if (section.type === 'tbody') {
      const rows = elements(section.props.children);
      if (!sort) return cloneElement(section, {}, rows);
      const keyed = rows.map((row) => ({ row, text: cellText(elements(row.props.children)[sort.column]?.props.children).trim() }));
      const allNumeric = keyed.every(({ text }) => text && Number.isFinite(Number(text)));
      keyed.sort((a, b) => (sort.descending ? -1 : 1) * (allNumeric ? Number(a.text) - Number(b.text) : collator.compare(a.text, b.text)));
      return cloneElement(section, {}, keyed.map(({ row }) => row));
    }
    return section;
  })}</table>;
}
