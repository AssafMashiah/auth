import { Monitor, Moon, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';
import { errorText, useFeedback } from '../../components/feedback';
import { Card, EditableBy, Loading, Notice, Toggle, cn } from '../../components/ui';
import { api } from '../../lib/api';
import { useShell, type Theme } from '../../lib/shell';

interface SystemSettings {
  theme: Theme;
  keep_logs: boolean;
}

const THEMES = [
  { value: 'system', label: 'Like the device', icon: Monitor },
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
] as const;

export function GeneralTab() {
  const { onThemeChange } = useShell();
  const { toast } = useFeedback();
  const [settings, setSettings] = useState<SystemSettings | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api.getSettings()
      .then((response) => setSettings(response.data as SystemSettings))
      .catch((err) => setError(errorText(err, 'The settings did not load')));
  }, []);

  if (error) return <Notice>{error}</Notice>;
  if (!settings) return <Loading />;

  /** Saves at once, and goes back to what was there when the save is refused. */
  const change = async (next: SystemSettings) => {
    const before = settings;
    setSettings(next);
    onThemeChange(next.theme);
    try {
      await api.updateSettings(next);
      toast('ok', 'Settings saved');
    } catch (err) {
      setSettings(before);
      onThemeChange(before.theme);
      toast('error', errorText(err, 'The settings were not saved'));
    }
  };

  return (
    <EditableBy role="super_admin" className="max-w-2xl space-y-4">
      <Card title="Theme" hint="For every admin of this service">
        <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 gap-2">
          {THEMES.map(({ value, label, icon: Icon }) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={settings.theme === value}
              onClick={() => change({ ...settings, theme: value })}
              className={cn(
                'flex flex-col items-center gap-2 rounded border px-3 py-4 text-sm transition-colors disabled:pointer-events-none disabled:opacity-60',
                settings.theme === value ? 'border-accent bg-accent-soft font-medium text-accent' : 'border-border text-muted hover:bg-fg-soft hover:text-fg',
              )}
            >
              <Icon className="h-5 w-5" aria-hidden />
              {label}
            </button>
          ))}
        </div>
      </Card>
      <Card title="Audit log">
        <Toggle label="Keep the audit log for good" checked={settings.keep_logs} onChange={(keep_logs) => change({ ...settings, keep_logs })} />
      </Card>
    </EditableBy>
  );
}
