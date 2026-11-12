import { ScansionLoader } from './ScansionLoader'

/** Show first-load progress and retryable errors without hiding cached content. */
export function QueryNotice({ query, label, enabled = true }: {
  query: { data: unknown; isPending: boolean; isError: boolean; refetch: () => unknown }
  label: string
  enabled?: boolean
}) {
  if (!enabled) return null
  if (query.isError) return <p className="tool-error" role="alert">
    Could not {query.data === undefined ? 'load' : 'refresh'} {label}.{' '}
    <button className="text-btn" onClick={() => void query.refetch()}>Retry</button>
  </p>
  if (query.data === undefined && query.isPending) return <div className="query-loading"><ScansionLoader size="sm" feet={2} label={`Loading ${label}`} /></div>
  return null
}
