import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type MenuSelectOption = { value: string; label: string };

type Props = {
  value: string;
  options: MenuSelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  'aria-label'?: string;
};

export function MenuSelect({ value, options, onChange, disabled, 'aria-label': ariaLabel }: Props) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [box, setBox] = useState({ top: 0, left: 0, width: 0, maxHeight: 280 });
  const listId = useId();
  const label = options.find((o) => o.value === value)?.label || value || 'Select';

  function place() {
    const el = btnRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const gap = 6;
    const below = window.innerHeight - r.bottom - gap;
    if (below < 160) {
      el.scrollIntoView({ block: 'center' });
    }
    const r2 = el.getBoundingClientRect();
    const maxHeight = Math.max(120, Math.min(320, window.innerHeight - r2.bottom - gap));
    setBox({ top: r2.bottom + 2, left: r2.left, width: Math.max(r2.width, 180), maxHeight });
  }

  useEffect(() => {
    if (!open) return;
    place();
    const close = (e: MouseEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || listRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onReposition = () => place();
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const selected = listRef.current?.querySelector('[aria-selected="true"]');
    selected?.scrollIntoView({ block: 'nearest' });
  }, [open, value]);

  return (
    <div className="menu-select">
      <button
        ref={btnRef}
        type="button"
        className="menu-select-btn"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        onClick={() => {
          if (disabled) return;
          setOpen((v) => !v);
        }}
      >
        {label}
      </button>
      {open
        ? createPortal(
            <ul
              ref={listRef}
              id={listId}
              className="menu-select-list"
              role="listbox"
              style={{ top: box.top, left: box.left, width: box.width, maxHeight: box.maxHeight }}
            >
              {options.map((o) => (
                <li
                  key={o.value || 'empty'}
                  role="option"
                  aria-selected={o.value === value}
                  className={o.value === value ? 'selected' : ''}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onChange(o.value);
                    setOpen(false);
                  }}
                >
                  {o.label}
                </li>
              ))}
            </ul>,
            document.body
          )
        : null}
    </div>
  );
}
