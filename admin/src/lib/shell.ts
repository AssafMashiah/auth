import { useOutletContext } from 'react-router-dom';

export type Theme = 'system' | 'light' | 'dark';

export interface Project {
  id: string;
  name: string;
  description?: string | null;
  environment: string;
  enabled: boolean;
  jwtExpirySeconds: number;
  userTableName: string;
  siteUrl?: string | null;
  redirectUrls?: string[] | null;
  webOrigins?: string[] | null;
  createdAt: string;
  updatedAt: string;
}

/** What the shell shares with every page. */
export interface Shell {
  projects: Project[];
  reloadProjects: () => Promise<void>;
  openCreateProject: () => void;
  onThemeChange: (theme: Theme) => void;
}

export const useShell = () => useOutletContext<Shell>();
