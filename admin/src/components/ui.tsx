import { X, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { may } from '../lib/session';
import type { Role } from '../lib/ui-logic';

export const cn = (...classes: Array<string | false | null | undefined>) => classes.filter(Boolean).join(' ');

/** The clay dot on paper, and the name. */
export function Brand({ className }: { className?: string }) {
  return (
    <span className={cn('flex items-center gap-2.5', className)}>
      <img src="/admin/icon.svg" alt="" className="h-8 w-8" />
      <span className="display text-xl leading-none text-fg">Auth</span>
    </span>
  );
}

/** The title of a page with its actions on the right. It names the browser tab too. */
export function PageHeader({ title, badges, description, actions }: {
  title: string;
  badges?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  useEffect(() => {
    document.title = `${title} · Auth`;
  }, [title]);

  return (
    <header className="flex flex-wrap items-start justify-between gap-4 pb-6">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="display break-words text-3xl leading-tight">{title}</h1>
          {badges}
        </div>
        {description && <p className="mt-1 max-w-2xl text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

/** Tabs that are links: each has its own address, and the back button works. */
export function Tabs({ label, tabs }: { label: string; tabs: Array<{ to: string; label: string }> }) {
  return (
    <nav aria-label={label} className="mb-6 flex gap-1 overflow-x-auto border-b border-border">
      {tabs.map((tab) => (
        <NavLink
          key={tab.to}
          to={tab.to}
          end
          className={({ isActive }) =>
            cn(
              'inline-flex h-10 items-center whitespace-nowrap border-b-2 px-3 text-sm',
              isActive ? 'border-accent font-medium text-fg' : 'border-transparent text-muted hover:text-fg',
            )
          }
        >
          {tab.label}
        </NavLink>
      ))}
    </nav>
  );
}

export function Card({ title, hint, action, flush = false, className, children }: {
  title?: string;
  hint?: ReactNode;
  action?: ReactNode;
  /** No padding: for a table that runs edge to edge. */
  flush?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn('card', flush && 'overflow-hidden', className)}>
      {title && (
        <div className="flex items-start justify-between gap-3 px-5 pt-4">
          <div>
            <h2 className="font-medium">{title}</h2>
            {hint && <p className="mt-0.5 text-xs text-muted">{hint}</p>}
          </div>
          {action}
        </div>
      )}
      <div className={flush ? cn('relative overflow-x-auto', title && 'pt-3') : 'p-5'}>{children}</div>
    </section>
  );
}

type Tone = 'neutral' | 'accent' | 'target' | 'ok' | 'warn' | 'danger';

const TONES: Record<Tone, string> = {
  neutral: 'bg-fg-soft text-muted',
  accent: 'bg-accent-soft text-accent',
  target: 'bg-target-soft text-target',
  ok: 'bg-ok-soft text-ok',
  warn: 'bg-warn-soft text-warn',
  danger: 'bg-danger-soft text-danger',
};

export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={cn('inline-flex h-6 items-center whitespace-nowrap rounded-full px-2.5 text-xs font-medium', TONES[tone])}>
      {children}
    </span>
  );
}

export function Notice({ tone = 'danger', className, children }: { tone?: Tone; className?: string; children: ReactNode }) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn('rounded px-4 py-3 text-sm', TONES[tone], className)}
    >
      {children}
    </div>
  );
}

/** A label, its control and a line of help. The label wraps the control, so a click on it focuses. */
export function Field({ label, hint, required, children }: {
  label: string;
  hint?: ReactNode;
  required?: boolean;
  children: ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[13px] font-medium">
        {label}
        {required && <span className="text-danger" aria-hidden> *</span>}
      </span>
      {children}
      {hint && <span className="mt-1.5 block text-xs text-muted">{hint}</span>}
    </label>
  );
}

export function Toggle({ label, hint, checked, disabled, onChange }: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4">
      <div>
        <label htmlFor={id} className="text-[13px] font-medium">{label}</label>
        {hint && <p className="text-xs text-muted">{hint}</p>}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-border transition-colors disabled:opacity-50',
          checked ? 'bg-accent' : 'bg-surface-2',
        )}
      >
        <span
          className={cn(
            'inline-block h-4 w-4 rounded-full transition-transform',
            checked ? 'translate-x-[22px] bg-accent-on' : 'translate-x-[3px] bg-muted',
          )}
        />
      </button>
    </div>
  );
}

export function EmptyState({ icon: Icon, title, body, action }: {
  icon: LucideIcon;
  title: string;
  body?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center">
      <span className="mb-4 flex h-11 w-11 items-center justify-center rounded-full bg-fg-soft text-muted">
        <Icon className="h-5 w-5" aria-hidden />
      </span>
      <p className="font-medium">{title}</p>
      {body && <p className="mt-1 max-w-sm text-sm text-muted">{body}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function Loading({ rows = 4 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Loading" className="space-y-3 p-5">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-5 animate-pulse rounded bg-fg-soft" />
      ))}
    </div>
  );
}

/** A modal. Escape and the X close it. A click beside it does not, so a half-filled form is safe. */
export function Dialog({ title, description, wide = false, keepOpen = false, onClose, children }: {
  title: string;
  description?: ReactNode;
  wide?: boolean;
  /** Only a button inside closes it: for something that is shown once. */
  keepOpen?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    // The browser focuses the first control, which is the X. Enter would then close the dialog.
    content.current!.querySelector<HTMLElement>('input, select, textarea, button')?.focus();
    return () => dialog.close();
  }, []);

  // On the document, because after a click on plain text the focus is outside the dialog.
  useEffect(() => {
    if (!keepOpen) return;
    const ignoreEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') event.preventDefault();
    };
    document.addEventListener('keydown', ignoreEscape);
    return () => document.removeEventListener('keydown', ignoreEscape);
  }, [keepOpen]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      className={cn('dialog', wide ? 'max-w-3xl' : 'max-w-lg')}
      onCancel={(event) => {
        event.preventDefault();
        if (!keepOpen) onClose();
      }}
      // A browser may close it all the same, such as with the back gesture on a phone. Then it comes back.
      onClose={() => {
        if (keepOpen && ref.current && !ref.current.open) ref.current.showModal();
      }}
    >
      <div className="flex items-start justify-between gap-4 px-5 pt-5">
        <div>
          <h2 id={id} className="text-base font-semibold">{title}</h2>
          {description && <p className="mt-1 text-sm text-muted">{description}</p>}
        </div>
        {!keepOpen && (
          <button type="button" aria-label="Close" onClick={onClose} className="btn btn-ghost btn-sm w-8 px-0">
            <X className="h-4 w-4" aria-hidden />
          </button>
        )}
      </div>
      <div ref={content} className="px-5 pb-5 pt-4">{children}</div>
    </dialog>
  );
}

export function DialogActions({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap justify-end gap-2 pt-2">{children}</div>;
}

/** Form fields that only some roles may change. Everybody else reads them. */
export function EditableBy({ role, className, children }: { role: Role; className?: string; children: ReactNode }) {
  return <fieldset disabled={!may(role)} className={cn('min-w-0', className)}>{children}</fieldset>;
}
