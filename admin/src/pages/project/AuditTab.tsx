import { AuditLogList } from '../../components/AuditLogList';

export const AuditTab = ({ projectId }: { projectId: string }) => <AuditLogList projectId={projectId} />;
