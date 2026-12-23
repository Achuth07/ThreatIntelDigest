import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileUp, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { apiRequest } from '@/lib/queryClient';
import { followErrorMessage, refreshFollows, useFollows } from '@/lib/follows';
import {
  IMPORT_FORMATS, IMPORT_MAX_BYTES, IMPORT_MAX_COMPRESSED, targetKey,
  type ImportMode, type ImportPreview, type ImportResult, type ImportTarget,
} from '@shared/tech-import';

// Settings > Following > Import from a file (WHA-89): upload an SBOM, CPE list or CSV, review what
// matched the catalog, then save. Nothing is followed before the review is confirmed.

const BY = { cpe: 'CPE', purl: 'package URL', name: 'name' } as const;
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** The file as base64, compressed first, since the server's host refuses large requests. */
async function encode(file: File): Promise<string> {
  if (file.size > IMPORT_MAX_BYTES) throw new Error(`The file is too large. The limit is ${IMPORT_MAX_BYTES / 1024 / 1024} MB.`);
  const zipped = typeof CompressionStream === 'undefined' ? file : await new Response(file.stream().pipeThrough(new CompressionStream('gzip'))).blob();
  if (zipped.size > IMPORT_MAX_COMPRESSED) throw new Error('The file is too large to upload. Split it into smaller files.');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('The file could not be read.'));
    reader.readAsDataURL(zipped);
  });
}

export function TechnologyImport() {
  const { project, projectId } = useFollows();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  // The project the file was reviewed for; switching projects in another tab must not redirect it.
  const [target, setTarget] = useState<{ id?: string; name?: string }>({});
  const [mode, setMode] = useState<ImportMode>('add');
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [error, setError] = useState('');

  const reset = () => { setPreview(null); setMode('add'); setChosen(new Set()); setAnswers({}); setError(''); };

  const read = useMutation({
    mutationFn: async (file: File) => {
      const id = projectId;
      const data = await (await apiRequest('POST', '/api/follows/import', { project: id, file: await encode(file) })).json() as ImportPreview;
      return { data, id };
    },
    onMutate: () => setError(''),
    onSuccess: ({ data, id }) => {
      // Matches come ordered by CVE count. Start with as many as fit beside what is followed now.
      const current = new Set(data.current.map(targetKey));
      let room = data.slots - current.size;
      setChosen(new Set(data.matched.map(targetKey).filter(key => current.has(key) || room-- > 0)));
      setTarget({ id, name: project?.name });
      setPreview(data);
    },
    onError: async (e) => setError(await followErrorMessage(e)),
  });

  const current = useMemo(() => new Set(preview?.current.map(targetKey)), [preview]);
  const selected = useMemo(() => new Set([...chosen, ...Object.values(answers).filter(Boolean)]), [chosen, answers]);
  const added = [...selected].filter(key => !current.has(key)).length;
  const removed = mode === 'replace' ? [...current].filter(key => !selected.has(key)).length : 0;
  const total = current.size + added - removed;
  const over = preview ? total - preview.slots : 0;
  const blocked = !selected.size || (over > 0 && added > 0);

  const save = useMutation({
    mutationFn: async () => {
      const targets: ImportTarget[] = [...selected].map(key => { const [type, id] = key.split(':'); return { type: type as ImportTarget['type'], id: Number(id) }; });
      return (await apiRequest('POST', '/api/follows/import/apply', { project: target.id, mode, targets })).json() as Promise<ImportResult>;
    },
    onMutate: () => setError(''),
    onSuccess: (result) => {
      refreshFollows(queryClient);
      setOpen(false);
      toast({ title: `Following ${plural(result.total, 'vendor or product', 'vendors and products')}`, description: `${result.added} added, ${result.removed} removed.` });
    },
    onError: async (e) => setError(await followErrorMessage(e)),
  });

  const toggle = (key: string) => setChosen(was => { const next = new Set(was); if (!next.delete(key)) next.add(key); return next; });

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => { reset(); setOpen(true); }}>
        <FileUp className="mr-1 h-4 w-4" /> Import from a file
      </Button>
      <Dialog open={open} onOpenChange={(next) => { if (!save.isPending) setOpen(next); }}>
        <DialogContent className="flex max-h-[calc(100dvh-12rem)] flex-col border-slate-800 bg-slate-900 sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="text-slate-100">{preview ? 'Review what to follow' : 'Import vendors and products'}</DialogTitle>
            <DialogDescription className="text-slate-400">
              {preview
                ? `${IMPORT_FORMATS[preview.format]}, ${plural(preview.components, 'component')}. Nothing is followed until you save${target.name ? ` to the ${target.name} project` : ''}.`
                : 'Upload a CycloneDX or SPDX SBOM (JSON), a list of CPE names, or a CSV with vendor and product columns. You review the matches before anything is followed.'}
            </DialogDescription>
          </DialogHeader>

          {!preview && (
            <div className="space-y-2">
              <label
                className="flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed border-slate-700 p-8 text-center text-sm text-slate-300 focus-within:border-cyan-500 hover:border-cyan-600"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => { e.preventDefault(); const file = e.dataTransfer.files[0]; if (file && !read.isPending) read.mutate(file); }}
              >
                {read.isPending ? <Loader2 className="h-6 w-6 animate-spin text-cyan-400" /> : <FileUp className="h-6 w-6 text-cyan-400" />}
                <span aria-live="polite">{read.isPending ? 'Matching against the catalog…' : 'Choose a file, or drop it here'}</span>
                <span className="text-xs text-slate-500">Up to {IMPORT_MAX_BYTES / 1024 / 1024} MB. The file is not kept.</span>
                <input
                  type="file"
                  className="sr-only"
                  disabled={read.isPending}
                  accept=".json,.csv,.txt,.tsv,.cdx,.spdx"
                  onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) read.mutate(file); }}
                />
              </label>
            </div>
          )}

          {preview && (
            <div className="-mr-2 min-h-0 flex-1 space-y-6 overflow-y-auto pr-2">
              <section className="space-y-2">
                <h3 className="text-sm font-medium text-slate-200">Matched ({preview.matched.length})</h3>
                {preview.matched.length === 0 && <p className="text-sm text-slate-500">Nothing matched the catalog for certain.</p>}
                <ul className="divide-y divide-slate-800 rounded-lg border border-slate-800 empty:hidden">
                  {preview.matched.map((m) => {
                    const key = targetKey(m);
                    return (
                      <li key={key}>
                        <label className="flex cursor-pointer items-start gap-3 px-3 py-2">
                          <Checkbox className="mt-0.5" checked={selected.has(key)} onCheckedChange={() => toggle(key)} aria-label={`Follow ${m.label}`} />
                          <span className="min-w-0 text-sm">
                            <span className="text-slate-200">{m.label}</span>
                            <span className="ml-2 text-xs text-slate-500">{m.type} · {plural(m.cves, 'CVE')}{current.has(key) ? ' · following' : ''}</span>
                            <span className="block break-words text-xs text-slate-500">
                              By {BY[m.by]}: {m.components.slice(0, 3).join(', ')}{m.components.length > 3 && ` and ${m.components.length - 3} more`}
                            </span>
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </section>

              {preview.unsure.length > 0 && (
                <section className="space-y-2">
                  <h3 className="text-sm font-medium text-slate-200">Unsure ({preview.unsure.length})</h3>
                  <p className="text-xs text-slate-500">These share a name with something in the catalog, but may not be the same product. They are skipped unless you pick one.</p>
                  <ul className="divide-y divide-slate-800 rounded-lg border border-slate-800">
                    {preview.unsure.map((u) => (
                      <li key={u.component} className="flex flex-col gap-1 px-3 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                        <span className="min-w-0 break-words text-sm text-slate-200">{u.component}</span>
                        <select
                          aria-label={`Match for ${u.component}`}
                          value={answers[u.component] ?? ''}
                          onChange={(e) => setAnswers({ ...answers, [u.component]: e.target.value })}
                          className="h-9 w-full shrink-0 rounded-md border border-slate-700 bg-slate-950 px-2 text-sm text-slate-200 sm:w-72"
                        >
                          <option value="">Skip</option>
                          {u.candidates.map((c) => <option key={targetKey(c)} value={targetKey(c)}>{c.label} ({plural(c.cves, 'CVE')})</option>)}
                        </select>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {preview.unmatched.length > 0 && (
                <details className="rounded-lg border border-slate-800 px-3 py-2">
                  <summary className="cursor-pointer text-sm font-medium text-slate-200">Not in the catalog ({preview.unmatched.length})</summary>
                  <p className="mt-2 text-xs text-slate-500">The catalog only lists products NVD has named in a CVE, so most small libraries are not in it.</p>
                  <p className="mt-2 max-h-40 overflow-y-auto break-words text-xs text-slate-400">{preview.unmatched.join(', ')}</p>
                </details>
              )}

              {current.size > 0 && (
                <fieldset className="space-y-2">
                  <legend className="text-sm font-medium text-slate-200">What you already follow in this project</legend>
                  {([['add', 'Keep it and add these'], ['replace', 'Replace its vendors and products with these']] as const).map(([value, label]) => (
                    <label key={value} className="flex items-center gap-2 text-sm text-slate-300">
                      <input type="radio" name="import-mode" value={value} checked={mode === value} onChange={() => setMode(value)} className="accent-cyan-500" /> {label}
                    </label>
                  ))}
                  {removed > 0 && (
                    <p className="text-xs text-amber-400">
                      Unfollows {plural(removed, 'vendor or product', 'vendors and products')}: {preview.current.filter(c => !selected.has(targetKey(c))).slice(0, 5).map(c => c.label).join(', ')}{removed > 5 && ` and ${removed - 5} more`}. Actors, KEV and topics stay.
                    </p>
                  )}
                </fieldset>
              )}
            </div>
          )}

          {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
          {preview && (
            <DialogFooter className="items-center gap-2 sm:justify-between">
              <span className={`text-sm ${over > 0 ? 'text-amber-400' : 'text-slate-400'}`} aria-live="polite">
                {total} of {preview.slots} vendors and products{over > 0 && `. Clear ${over} to save.`}
              </span>
              <span className="flex gap-2">
                <Button variant="ghost" onClick={reset} disabled={save.isPending}>Choose another file</Button>
                <Button onClick={() => save.mutate()} disabled={blocked || save.isPending} className="bg-cyan-600 text-white hover:bg-cyan-500">
                  {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{mode === 'replace' ? 'Replace' : `Follow ${added}`}
                </Button>
              </span>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
