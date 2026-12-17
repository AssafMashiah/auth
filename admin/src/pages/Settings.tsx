import { Navigate, useParams } from 'react-router-dom';
import { PageHeader, Tabs } from '../components/ui';
import { EmailProvidersTab } from './settings/EmailProvidersTab';
import { EmailTemplatesTab } from './settings/EmailTemplatesTab';
import { GeneralTab } from './settings/GeneralTab';

const TABS = [
  { to: '/dashboard/settings', label: 'General' },
  { to: '/dashboard/settings/email', label: 'Email delivery' },
  { to: '/dashboard/settings/templates', label: 'Email templates' },
];

export default function Settings() {
  const { tab = 'general' } = useParams();
  return (
    <>
      <PageHeader title="Settings" description="These apply to the whole service, not to one project." />
      <Tabs label="Settings" tabs={TABS} />
      {tab === 'general' ? <GeneralTab />
        : tab === 'email' ? <EmailProvidersTab />
        : tab === 'templates' ? <EmailTemplatesTab />
        : <Navigate to="/dashboard/settings" replace />}
    </>
  );
}
