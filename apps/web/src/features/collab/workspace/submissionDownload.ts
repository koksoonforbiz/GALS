/** Download a milestone submission's HTML file (authenticated fetch, then save). */
export async function downloadSubmission(id: string, filename: string) {
  const res = await fetch(`/api/collab/submissions/${id}/html`, {
    headers: { Authorization: `Bearer ${localStorage.getItem('token') ?? ''}` },
  });
  if (!res.ok) throw new Error('Download failed');
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
