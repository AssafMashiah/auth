import { ChevronDown, Copy, Download } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useFeedback } from '../components/feedback';
import { Badge, PageHeader, cn } from '../components/ui';
import { apiEndpoints, generatePostmanCollection, type APIEndpoint } from '../lib/api-docs';
import { downloadFile } from '../lib/download';

const METHOD_TONE = { GET: 'target', POST: 'ok', PUT: 'warn', DELETE: 'danger' } as const;
const CATEGORIES = ['All', ...new Set(apiEndpoints.map((e) => e.category))];

export default function ApiDocs() {
  const [category, setCategory] = useState('All');
  const [query, setQuery] = useState('');
  const wanted = query.trim().toLowerCase();
  const shown = apiEndpoints.filter(
    (e) => (category === 'All' || e.category === category) && `${e.method} ${e.path} ${e.title}`.toLowerCase().includes(wanted),
  );

  return (
    <>
      <PageHeader
        title="API docs"
        description="Every route of this service, with examples."
        actions={
          <button
            type="button"
            className="btn"
            onClick={() => downloadFile('auth.postman_collection.json', 'application/json', JSON.stringify(generatePostmanCollection(window.location.origin), null, 2))}
          >
            <Download className="h-4 w-4" aria-hidden />
            Postman collection
          </button>
        }
      />
      <div className="mb-4 flex flex-wrap gap-2">
        <input type="search" aria-label="Find a route" placeholder="Find a route" value={query} onChange={(e) => setQuery(e.target.value)} className="input sm:max-w-xs" />
        <select aria-label="Group" value={category} onChange={(e) => setCategory(e.target.value)} className="input sm:w-56">
          {CATEGORIES.map((name) => <option key={name} value={name}>{name === 'All' ? 'All groups' : name}</option>)}
        </select>
      </div>
      <div className="card divide-y divide-border overflow-hidden">
        {shown.map((endpoint) => <Endpoint key={`${endpoint.method} ${endpoint.path}`} endpoint={endpoint} />)}
        {shown.length === 0 && <p className="p-10 text-center text-muted">No route matches</p>}
      </div>
    </>
  );
}

function Endpoint({ endpoint }: { endpoint: APIEndpoint }) {
  return (
    <details className="group">
      <summary className="flex list-none items-center gap-3 px-5 py-3 hover:bg-fg-soft [&::-webkit-details-marker]:hidden">
        <span className="w-[68px] shrink-0"><Badge tone={METHOD_TONE[endpoint.method]}>{endpoint.method}</Badge></span>
        <code className="mono min-w-0 flex-1 break-all">{endpoint.path}</code>
        <span className="hidden text-sm text-muted lg:block">{endpoint.title}</span>
        <ChevronDown className="h-4 w-4 shrink-0 text-muted transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <div className="space-y-5 border-t border-border bg-bg p-5">
        <div>
          <h2 className="font-medium">{endpoint.title}</h2>
          <p className="mt-1 text-sm text-muted">{endpoint.description}</p>
        </div>
        {endpoint.authentication && endpoint.authentication !== 'None' && (
          <Part title="Signed in with"><Badge tone="accent">{endpoint.authentication}</Badge></Part>
        )}
        {endpoint.headers && (
          <Part title="Headers"><Code text={Object.entries(endpoint.headers).map(([key, value]) => `${key}: ${value}`).join('\n')} /></Part>
        )}
        {endpoint.requestBody && (
          <Part title="Request body">
            {endpoint.requestBody.schema && (
              <dl className="mono mb-3 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1">
                {Object.entries(endpoint.requestBody.schema).map(([key, type]) => (
                  <div key={key} className="contents"><dt className="text-accent">{key}</dt><dd className="text-muted">{String(type)}</dd></div>
                ))}
              </dl>
            )}
            <Code text={JSON.stringify(endpoint.requestBody.example, null, 2)} />
          </Part>
        )}
        {endpoint.responses.map((response, i) => (
          <Part
            key={i}
            title={<span className={cn(response.status < 400 ? 'text-ok' : 'text-danger')}>{response.status} {response.description}</span>}
          >
            {response.example != null && <Code text={JSON.stringify(response.example, null, 2)} />}
          </Part>
        ))}
        <Part title="cURL"><Code text={generateCurlCommand(endpoint)} /></Part>
      </div>
    </details>
  );
}

function Part({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-1.5 text-xs font-medium text-muted">{title}</h3>
      {children}
    </section>
  );
}

function Code({ text }: { text: string }) {
  const { toast } = useFeedback();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast('ok', 'Copied');
    } catch {
      toast('error', 'This was not copied');
    }
  };
  return (
    <div className="relative">
      <pre className="mono overflow-x-auto rounded border border-border bg-surface p-4 pr-12">{text}</pre>
      <button type="button" aria-label="Copy" title="Copy" onClick={copy} className="btn btn-ghost btn-sm absolute right-2 top-2 w-8 bg-surface px-0">
        <Copy className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}

function generateCurlCommand(endpoint: APIEndpoint): string {
  const baseUrl = window.location.origin;
  const path = endpoint.path.replace(':projectId', 'YOUR_PROJECT_ID').replace(':provider', 'google');

  let curl = `curl -X ${endpoint.method} '${baseUrl}${path}'`;

  // Add headers
  if (endpoint.headers) {
    Object.entries(endpoint.headers).forEach(([key, value]) => {
      curl += ` \\\n  -H '${key}: ${value}'`;
    });
  }

  // Add content-type for POST/PUT
  if (endpoint.requestBody && (endpoint.method === 'POST' || endpoint.method === 'PUT')) {
    if (!endpoint.headers || !endpoint.headers['Content-Type']) {
      curl += ` \\\n  -H 'Content-Type: application/json'`;
    }
  }

  // Add request body
  if (endpoint.requestBody && endpoint.requestBody.type !== 'query') {
    curl += ` \\\n  -d '${JSON.stringify(endpoint.requestBody.example)}'`;
  }

  return curl;
}
