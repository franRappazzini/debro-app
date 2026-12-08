"use client";
import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";
export interface TabOption<T extends string> { value: T; label: ReactNode; content: ReactNode }
export interface TabsProps<T extends string> { label: string; options: readonly TabOption<T>[]; value: T; onChange: (value: T) => void; className?: string; keepMounted?: boolean }
export default function Tabs<T extends string>({ label, options, value, onChange, className, keepMounted = false }: TabsProps<T>) {
  const id = useId();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const strip = useRef<HTMLDivElement>(null);
  const selected = Math.max(0, options.findIndex(option => option.value === value));
  function reveal(index: number) {
    requestAnimationFrame(() => {
      const list = strip.current, tab = refs.current[index];
      if (!list || !tab) return;
      const listRect = list.getBoundingClientRect(), tabRect = tab.getBoundingClientRect();
      if (tabRect.left < listRect.left) list.scrollLeft -= listRect.left - tabRect.left + 2;
      else if (tabRect.right > listRect.right) list.scrollLeft += tabRect.right - listRect.right + 2;
    });
  }
  function key(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % options.length;
    else if (event.key === "ArrowLeft") next = (index + options.length - 1) % options.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = options.length - 1;
    else return;
    event.preventDefault(); onChange(options[next].value); refs.current[next]?.focus({ preventScroll: true }); reveal(next);
  }
  return <div className={className}><div ref={strip} className="ds-tabs" role="tablist" aria-label={label}>{options.map((option, index) => <button key={option.value} ref={element => { refs.current[index] = element; }} type="button" role="tab" id={`${id}-tab-${index}`} aria-controls={`${id}-panel-${index}`} aria-selected={index === selected} tabIndex={index === selected ? 0 : -1} onClick={() => { onChange(option.value); reveal(index); }} onKeyDown={event => key(event, index)}><span>{option.label}</span></button>)}</div>{options.map((option, index) => <div key={option.value} role="tabpanel" id={`${id}-panel-${index}`} aria-labelledby={`${id}-tab-${index}`} hidden={index !== selected}>{(keepMounted || index === selected) && option.content}</div>)}</div>;
}
