import { CheckCircle2, XCircle } from 'lucide-react';
import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { Dialog, DialogActions, Field, cn } from './ui';

type Kind = 'ok' | 'error';

interface Question {
  title: string;
  body: string;
  action: string;
  danger?: boolean;
  /** The word to type before the action opens. */
  typeToConfirm?: string;
}

interface Feedback {
  toast: (kind: Kind, message: string) => void;
  /** Resolves to true when the admin goes ahead. */
  confirm: (question: Question) => Promise<boolean>;
}

const FeedbackContext = createContext<Feedback>(null!);

export const useFeedback = () => useContext(FeedbackContext);

/** The message of a failed call, or a fallback when it has none. */
export const errorText = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Array<{ id: number; kind: Kind; message: string }>>([]);
  const [asked, setAsked] = useState<(Question & { answer: (yes: boolean) => void }) | null>(null);
  const nextId = useRef(0);

  const toast = useCallback((kind: Kind, message: string) => {
    const id = nextId.current++;
    setToasts((all) => [...all, { id, kind, message }]);
    // Errors stay longer: they need reading.
    setTimeout(() => setToasts((all) => all.filter((t) => t.id !== id)), kind === 'ok' ? 4000 : 8000);
  }, []);

  const confirm = useCallback(
    (question: Question) => new Promise<boolean>((answer) => setAsked({ ...question, answer })),
    [],
  );

  const reply = (yes: boolean) => {
    asked?.answer(yes);
    setAsked(null);
  };

  return (
    <FeedbackContext.Provider value={{ toast, confirm }}>
      {children}
      {asked && <ConfirmDialog question={asked} onReply={reply} />}
      <div aria-live="polite" className="pointer-events-none fixed bottom-20 right-5 z-50 flex w-80 max-w-[calc(100vw-2.5rem)] flex-col gap-2 md:bottom-5">
        {toasts.map(({ id, kind, message }) => {
          const Icon = kind === 'ok' ? CheckCircle2 : XCircle;
          return (
            <div key={id} role={kind === 'error' ? 'alert' : 'status'} className="flex items-start gap-2.5 rounded-lg border border-border bg-surface px-3.5 py-3 text-sm shadow-pop">
              <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', kind === 'ok' ? 'text-ok' : 'text-danger')} aria-hidden />
              <span className="min-w-0 break-words">{message}</span>
            </div>
          );
        })}
      </div>
    </FeedbackContext.Provider>
  );
}

function ConfirmDialog({ question, onReply }: { question: Question; onReply: (yes: boolean) => void }) {
  const [typed, setTyped] = useState('');
  const word = question.typeToConfirm;
  return (
    <Dialog title={question.title} description={question.body} onClose={() => onReply(false)}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          onReply(true);
        }}
      >
        {word && (
          <Field label={`Type ${word} to confirm`}>
            <input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          </Field>
        )}
        <DialogActions>
          <button type="button" className="btn" onClick={() => onReply(false)}>Cancel</button>
          <button type="submit" className={cn('btn', question.danger ? 'btn-danger' : 'btn-primary')} disabled={!!word && typed !== word}>
            {question.action}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
