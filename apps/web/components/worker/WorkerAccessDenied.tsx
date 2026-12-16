/**
 * Shared ACCESS DENIED screen for worker pages (#450). Rendered server-side by
 * a page gate when the worker's assigned profile does not include the page's
 * `worker.<area>.view` key — typing an iframe URL cannot bypass a hidden tile.
 */
export function WorkerAccessDenied({ title }: { title: string }) {
  return (
    <div className="min-h-screen bg-black p-6">
      <h1 className="font-mono text-xl font-bold uppercase tracking-widest text-white">
        {title}
      </h1>
      <p className="mt-3 font-mono text-sm text-danger">
        ACCESS DENIED — YOUR WORKER PROFILE DOES NOT INCLUDE THIS AREA.
      </p>
      <p className="mt-1 font-mono text-xs text-grey-light">
        ASK A MANAGER TO UPDATE YOUR WORKER PROFILE.
      </p>
    </div>
  )
}
